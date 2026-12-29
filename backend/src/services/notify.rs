//! Avisos del planificador por correo (`_notify.php`): presencia, motor del planificador y cron.
//!
//! El navegador envía un «latido» (`POST presence`) mientras Launchpad está abierto y visible, junto con
//! los avisos que ya mostró (`ack`). El cron solo envía correo si no hay latido reciente y el aviso no
//! se mostró ya en pantalla.
//!
//! Estado en PostgreSQL (`user_presence`) en lugar de `presence.json`.

use std::{collections::HashMap, sync::OnceLock};

use axum::response::Response;
use chrono::{Datelike, Days, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{json, Value};

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google::now_secs,
    services::mail,
    infra::util::{clean_text, is_container},
    AppState,
};

/// Latido más reciente que esto = «Launchpad abierto».
pub const PRESENCE_ACTIVE_SEC: i64 = 150;
/// Vigencia de un aviso ya mostrado (y de los avisos enviados por correo).
pub const MAIL_TTL: i64 = 3 * 86_400;
const MAIL_MAX_ATTEMPTS: i32 = 3;
const MAIL_RETRY_SEC: i64 = 240;
/// Pasado el inicio del bloque ya no tiene sentido avisar.
const MAIL_GRACE_SEC: i64 = 300;

/// Claves válidas de aviso del planificador: `pl:YYYY-MM-DD:<idBloque>:<minutos>` (máx. 200, sin repetir).
pub fn clean_acks(v: &Value) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^pl:\d{4}-\d{2}-\d{2}:[A-Za-z0-9_\-]{1,40}:\d{1,4}$").expect("regex válida")
    });
    let mut out: Vec<String> = Vec::new();
    for k in v.as_array().into_iter().flatten() {
        if let Some(s) = k.as_str().filter(|s| re.is_match(s)) {
            if !out.iter().any(|o| o == s) {
                out.push(s.to_string());
            }
        }
        if out.len() >= 200 {
            break;
        }
    }
    out
}

/// Registra el latido (`last_seen = ahora`) y fusiona los avisos mostrados, descartando los caducados.
pub async fn presence_touch(state: &AppState, uid: &str, acks: &[String]) -> Result<(), AppError> {
    let mut tx = state.pool.begin().await?;
    sqlx::query("INSERT INTO user_presence (user_id) VALUES ($1::uuid) ON CONFLICT (user_id) DO NOTHING")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    let cur: String = sqlx::query_scalar("SELECT acks::text FROM user_presence WHERE user_id = $1::uuid FOR UPDATE")
        .bind(uid)
        .fetch_one(&mut *tx)
        .await?;
    let now = now_secs();
    let mut map: HashMap<String, i64> = serde_json::from_str::<Value>(&cur)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .map(|o| o.into_iter().filter_map(|(k, v)| v.as_i64().map(|t| (k, t))).collect())
        .unwrap_or_default();
    for k in acks {
        map.insert(k.clone(), now);
    }
    map.retain(|_, ts| now - *ts <= MAIL_TTL);
    sqlx::query("UPDATE user_presence SET last_seen = now(), acks = $2::jsonb WHERE user_id = $1::uuid")
        .bind(uid)
        .bind(json!(map).to_string())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// `(última vez visto en epoch, avisos mostrados)`; `(0, {})` si nunca hubo latido.
pub async fn presence_load(state: &AppState, uid: &str) -> Result<(i64, HashMap<String, i64>), AppError> {
    let row = sqlx::query_as::<_, (i64, String)>(
        "SELECT EXTRACT(EPOCH FROM last_seen)::bigint, acks::text FROM user_presence WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    Ok(match row {
        None => (0, HashMap::new()),
        Some((seen, acks)) => (
            seen,
            serde_json::from_str::<Value>(&acks)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .map(|o| o.into_iter().filter_map(|(k, v)| v.as_i64().map(|t| (k, t))).collect())
                .unwrap_or_default(),
        ),
    })
}

/// `POST presence {ack?: [...]}` → `{ok:true}`.
pub async fn presence_route(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let raw = ctx.json_body().await?;
    let body: Value = serde_json::from_slice(&raw).ok().filter(is_container).unwrap_or(Value::Null);
    let acks = clean_acks(body.get("ack").unwrap_or(&Value::Null));
    presence_touch(state, &user.id, &acks).await?;
    Ok(json_ok(json!({ "ok": true })))
}


// ------------------------------------------------------------------ planificador: qué toca un día
// Port de js/planner-engine.js (resolveDay). Mantener ambos en sincronía.

fn weekday(d: NaiveDate) -> i64 {
    d.weekday().number_from_monday() as i64 // lunes = 1 … domingo = 7
}

fn monday(d: NaiveDate) -> NaiveDate {
    d - Days::new(d.weekday().num_days_from_monday() as u64)
}

fn plan_date(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().filter(|d| d.format("%Y-%m-%d").to_string() == s)
}

fn anchor(p: &Value, today: NaiveDate) -> NaiveDate {
    let a = p.get("anchor").and_then(Value::as_str).and_then(plan_date).unwrap_or(today);
    monday(a)
}

fn fortnight_offset(p: &Value, s: NaiveDate, today: NaiveDate) -> i64 {
    (s - anchor(p, today)).num_days().rem_euclid(14)
}

fn exception_key(p: &Value, scope: &str, s: NaiveDate, today: NaiveDate) -> NaiveDate {
    match scope {
        "day" => s,
        "week" => monday(s),
        _ => s - Days::new(fortnight_offset(p, s, today) as u64),
    }
}

/// Bloques (JSON del planificador) que toca el día `s`.
pub fn resolve_day(p: &Value, s: NaiveDate, today: NaiveDate) -> Vec<Value> {
    let empty = Vec::new();
    let exceptions = p.get("exceptions").and_then(Value::as_array).unwrap_or(&empty);
    for scope in ["day", "week", "fortnight"] {
        let key = exception_key(p, scope, s, today).format("%Y-%m-%d").to_string();
        let Some(found) = exceptions.iter().find(|e| {
            is_container(e)
                && e.get("scope").and_then(Value::as_str) == Some(scope)
                && e.get("key").and_then(Value::as_str) == Some(key.as_str())
        }) else {
            continue;
        };
        let wd: Vec<i64> = found
            .get("weekdays")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_i64).collect())
            .unwrap_or_default();
        let has_wd = found.get("weekdays").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        if scope != "day" && has_wd && !wd.contains(&weekday(s)) {
            continue;
        }
        if found.get("off").and_then(Value::as_bool).unwrap_or(false) {
            return Vec::new();
        }
        return found.get("blocks").and_then(Value::as_array).cloned().unwrap_or_default();
    }
    let base = p.get("base").filter(|b| is_container(b)).cloned().unwrap_or(Value::Null);
    let mode = if base.get("mode").and_then(Value::as_str) == Some("fortnight") { "fortnight" } else { "week" };
    let k = if mode == "week" { weekday(s) } else { fortnight_offset(p, s, today) };
    base.get(mode)
        .and_then(|m| m.get(k.to_string()))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn hhmm_to_min(t: &str) -> i64 {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^(\d{1,2}):(\d{2})$").expect("regex válida"));
    match re.captures(t) {
        Some(m) => (m[1].parse::<i64>().unwrap_or(0) * 60 + m[2].parse::<i64>().unwrap_or(0)).min(1439),
        None => 0,
    }
}

/// Un aviso cuyo momento ya llegó y cuyo bloque aún no ha empezado (+ margen).
pub struct Due {
    pub key: String,
    pub block: Value,
    pub offset: i64,
    pub start_ts: i64,
}

pub fn due_reminders(planner: &Value, tz: Tz, now: i64) -> Vec<Due> {
    let Some(now_local) = Utc.timestamp_opt(now, 0).single().map(|d| d.with_timezone(&tz)) else {
        return Vec::new();
    };
    let day = now_local.date_naive();
    let day_s = day.format("%Y-%m-%d").to_string();
    let mut out = Vec::new();
    for b in resolve_day(planner, day, day) {
        let Some(start) = b.get("start").and_then(Value::as_str) else { continue };
        let start_min = hhmm_to_min(start);
        let Some(start_dt) = day.and_hms_opt((start_min / 60) as u32, (start_min % 60) as u32, 0) else { continue };
        let Some(start_ts) = mail::local_ts(tz, start_dt) else { continue };
        for off in b.get("remind").and_then(Value::as_array).into_iter().flatten() {
            let Some(off) = off.as_i64().or_else(|| off.as_f64().map(|f| f as i64)) else { continue };
            // como en el cliente: los avisos no cruzan la medianoche
            if !(0..=1440).contains(&off) || start_min - off < 0 {
                continue;
            }
            let fire_ts = start_ts - off * 60;
            if now < fire_ts || now > start_ts + MAIL_GRACE_SEC {
                continue;
            }
            let id = b.get("id").and_then(Value::as_str).unwrap_or("");
            if id.is_empty() {
                continue;
            }
            out.push(Due {
                key: format!("pl:{day_s}:{id}:{off}"),
                block: b.clone(),
                offset: off,
                start_ts,
            });
        }
    }
    out
}

/// `(asunto, texto, html)` del aviso.
pub fn mail_content(r: &Due, tz: Tz) -> (String, String, String) {
    let b = &r.block;
    let raw = clean_text(b.get("title").unwrap_or(&Value::Null), 120);
    let mut title = raw.split(['\r', '\n']).collect::<Vec<_>>().join(" ").trim().to_string();
    let is_break = b.get("type").and_then(Value::as_str) == Some("break");
    if title.is_empty() {
        title = if is_break { "Descanso" } else { "Acción sin título" }.to_string();
    }
    let start = Utc
        .timestamp_opt(r.start_ts, 0)
        .single()
        .map(|d| d.with_timezone(&tz))
        .unwrap_or_else(|| Utc::now().with_timezone(&tz));
    let mut range = start.format("%H:%M").to_string();
    let date_txt = start.format("%d/%m/%Y").to_string();
    if is_break {
        let mins = b.get("minutes").and_then(Value::as_i64).unwrap_or(15).max(1);
        range.push_str(&format!(" · {mins} min"));
    } else if let Some(end) = b.get("end").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        range.push_str(&format!("–{end}"));
    }
    let when = if r.offset == 0 { "Empieza ahora".to_string() } else { format!("Empieza en {} min", r.offset) };
    let subject = format!(
        "Launchpad · {title} — {}",
        if r.offset == 0 { "ahora".to_string() } else { format!("en {} min", r.offset) }
    );
    let why = "Recibes este correo porque tienes activado el aviso por correo en Organización y Launchpad no estaba abierto. Puedes desactivarlo en Organización › Inicio.";
    let text = format!(
        "Hola,\n\nAviso de tu planificador de Launchpad.\n\nAcción: {title}\n{when} · {range} ({date_txt}, {})\n\n{why}\n\n— Launchpad\n",
        tz.name()
    );
    let body = format!(
        "<table role=\"presentation\" width=\"100%\" style=\"background:#12151b;border:1px solid #2a2f3a;border-radius:12px;\"><tr><td style=\"padding:16px 18px;\">\
<div style=\"font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;\">Acción</div>\
<div style=\"font-size:17px;font-weight:600;color:#f3f4f6;margin-bottom:14px;\">{}</div>\
<div style=\"font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;\">{}</div>\
<div style=\"font-size:17px;font-weight:600;color:#8b9cff;\">{} · {}</div></td></tr></table>\
<p style=\"margin:20px 0 0;font-size:13px;line-height:1.5;color:#8b93a7;\">{}</p>",
        mail::esc(&title),
        mail::esc(&when),
        mail::esc(&range),
        mail::esc(&date_txt),
        mail::esc(why)
    );
    (subject, text, mail::shell_html("Aviso del planificador", &body))
}

// ------------------------------------------------------------------ cron: avisos del planificador

static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn set_state(
    state: &AppState,
    uid: &str,
    key: &str,
    status: &str,
    attempts: i32,
    t: i64,
    error: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO planner_mail_state (user_id, key, status, attempts, t, error) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6) \
         ON CONFLICT (user_id, key) DO UPDATE SET status = EXCLUDED.status, attempts = EXCLUDED.attempts, \
             t = EXCLUDED.t, error = EXCLUDED.error",
    )
    .bind(uid)
    .bind(key)
    .bind(status)
    .bind(attempts)
    .bind(t)
    .bind(error)
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// Avisos por correo del planificador. Un fallo aquí no debe romper el resto del cron (el llamador lo aísla).
pub async fn cron_planner_emails(state: &AppState, debug: bool) -> Result<Value, AppError> {
    let Ok(_guard) = RUNNING.try_lock() else {
        return Ok(json!({ "ok": true, "skipped": "ya hay una ejecución en curso" }));
    };
    let cfg = &state.config;
    let now = now_secs();
    let (mut sent, mut failed, mut skipped_ack, mut skipped_active, mut retry_wait, mut already, mut scanned) =
        (0u32, 0u32, 0u32, 0u32, 0u32, 0u32, 0u32);
    let mut details: Vec<Value> = Vec::new();

    let users = sqlx::query_as::<_, (String, String, String)>(
        "SELECT ps.user_id::text, u.email, COALESCE(us.clock_prefs->>'timezone', '') \
         FROM planner_settings ps \
         JOIN users u ON u.id = ps.user_id \
         LEFT JOIN user_settings us ON us.user_id = ps.user_id \
         WHERE ps.notify_email",
    )
    .fetch_all(&state.pool)
    .await?;

    for (uid, email, clock_tz) in users {
        scanned += 1;
        if !email.contains('@') {
            if debug {
                details.push(json!({ "user": uid, "reason": "sin email" }));
            }
            continue;
        }
        let planner = crate::account::repo::load_planner(&state.pool, &uid).await?;
        let tz = mail::user_tz(cfg, &clock_tz, "");
        let due = due_reminders(&planner, tz, now);
        if due.is_empty() {
            continue;
        }
        let (last_seen, acks) = presence_load(state, &uid).await?;
        let active = now - last_seen < PRESENCE_ACTIVE_SEC;
        sqlx::query("DELETE FROM planner_mail_state WHERE user_id = $1::uuid AND t < $2")
            .bind(&uid)
            .bind(now - MAIL_TTL)
            .execute(&state.pool)
            .await?;
        let known: HashMap<String, (String, i32, i64)> = sqlx::query_as::<_, (String, String, i32, i64)>(
            "SELECT key, status, attempts, t FROM planner_mail_state WHERE user_id = $1::uuid",
        )
        .bind(&uid)
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .map(|(k, st, a, t)| (k, (st, a, t)))
        .collect();
        for r in due {
            let st = known.get(&r.key);
            if st.is_some_and(|(s, _, _)| s == "sent" || s == "skipped_ack") {
                already += 1;
                continue;
            }
            if acks.contains_key(&r.key) {
                set_state(state, &uid, &r.key, "skipped_ack", 0, now, None).await?;
                skipped_ack += 1;
                continue;
            }
            if active {
                skipped_active += 1; // se reevalúa en el siguiente ciclo del cron
                continue;
            }
            let attempts = st.map_or(0, |s| s.1);
            if let Some((status, _, t)) = st {
                if status == "failed" {
                    if attempts >= MAIL_MAX_ATTEMPTS {
                        already += 1;
                        continue;
                    }
                    if now - *t < MAIL_RETRY_SEC {
                        retry_wait += 1;
                        continue;
                    }
                }
            }
            // Marca el intento ANTES de enviar: si el proceso muere a mitad, no se reenvía en bucle
            set_state(state, &uid, &r.key, "failed", attempts + 1, now, Some("intento en curso")).await?;
            let (subject, text, html) = mail_content(&r, tz);
            match mail::send(cfg, &email, &subject, &text, &html).await {
                Ok(()) => {
                    set_state(state, &uid, &r.key, "sent", attempts + 1, now, None).await?;
                    sent += 1;
                }
                Err(e) => {
                    let short: String = e.chars().take(200).collect();
                    set_state(state, &uid, &r.key, "failed", attempts + 1, now, Some(&short)).await?;
                    failed += 1;
                    if debug {
                        details.push(json!({ "user": uid, "key": r.key, "error": e }));
                    }
                }
            }
        }
    }
    let mut out = json!({
        "sent": sent, "failed": failed, "skipped_ack": skipped_ack, "skipped_active": skipped_active,
        "retry_wait": retry_wait, "already": already, "users_scanned": scanned
    });
    if debug {
        out["details"] = json!(details);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acks_validos_unicos_y_limitados() {
        let v = json!([
            "pl:2026-12-11:bloque_1:10",
            "pl:2026-12-11:bloque_1:10",
            "pl:2026-12-11:x:99999",
            "cualquier cosa",
            5,
            "pl:2026-1-1:a:1"
        ]);
        assert_eq!(clean_acks(&v), vec!["pl:2026-12-11:bloque_1:10"]);
        assert!(clean_acks(&json!("no es lista")).is_empty());
    }

    fn d(s: &str) -> NaiveDate {
        plan_date(s).unwrap()
    }

    fn planner() -> Value {
        json!({
            "anchor": "2026-12-07", // lunes
            "base": { "mode": "week", "week": {
                "5": [ { "id": "b1", "type": "action", "title": "Standup", "start": "10:00", "end": "10:15", "remind": [10, 0] } ]
            }, "fortnight": {} },
            "exceptions": [
                { "scope": "day", "key": "2026-12-12", "off": true, "weekdays": [], "blocks": [] },
                { "scope": "week", "key": "2026-12-14", "off": false, "weekdays": [1],
                  "blocks": [ { "id": "x", "type": "break", "start": "09:00", "minutes": 20, "remind": [5] } ] }
            ]
        })
    }

    #[test]
    fn base_semanal_y_excepciones() {
        let p = planner();
        // viernes 2026-12-11: patrón base (weekday 5)
        let v = resolve_day(&p, d("2026-12-11"), d("2026-12-11"));
        assert_eq!(v.len(), 1);
        assert_eq!(v[0]["id"], "b1");
        // sábado 12: excepción de día «libre»
        assert!(resolve_day(&p, d("2026-12-12"), d("2026-12-12")).is_empty());
        // lunes 14: excepción semanal filtrada a weekdays [1]
        let v = resolve_day(&p, d("2026-12-14"), d("2026-12-14"));
        assert_eq!(v[0]["id"], "x");
        // martes 15: la semanal no aplica (weekdays [1]) y no hay base → vacío
        assert!(resolve_day(&p, d("2026-12-15"), d("2026-12-15")).is_empty());
    }

    #[test]
    fn quincena_usa_el_ancla() {
        let p = json!({ "anchor": "2026-12-07", "base": { "mode": "fortnight", "fortnight": {
            "0": [ { "id": "a" } ], "7": [ { "id": "b" } ] } }, "exceptions": [] });
        assert_eq!(resolve_day(&p, d("2026-12-07"), d("2026-12-07"))[0]["id"], "a");
        assert_eq!(resolve_day(&p, d("2026-12-14"), d("2026-12-14"))[0]["id"], "b");
        assert_eq!(resolve_day(&p, d("2026-12-21"), d("2026-12-21"))[0]["id"], "a");
    }

    #[test]
    fn recordatorios_vencidos() {
        let tz = chrono_tz::UTC;
        let p = planner();
        let at = |h, m| Utc.with_ymd_and_hms(2026, 12, 11, h, m, 0).unwrap().timestamp();
        // 09:49 → aún no toca el aviso de -10
        assert!(due_reminders(&p, tz, at(9, 49)).is_empty());
        // 09:51 → toca el de 10 min
        let due = due_reminders(&p, tz, at(9, 51));
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].key, "pl:2026-12-11:b1:10");
        // 10:02 → los dos avisos (10 y 0) siguen dentro de margen
        assert_eq!(due_reminders(&p, tz, at(10, 2)).len(), 2);
        // 10:06 → pasado el margen de 5 min tras el inicio
        assert!(due_reminders(&p, tz, at(10, 6)).is_empty());
    }

    #[test]
    fn contenido_del_correo() {
        let tz = chrono_tz::UTC;
        let p = planner();
        let at = Utc.with_ymd_and_hms(2026, 12, 11, 9, 55, 0).unwrap().timestamp();
        let due = due_reminders(&p, tz, at);
        let (subject, text, html) = mail_content(&due[0], tz);
        assert_eq!(subject, "Launchpad · Standup — en 10 min");
        assert!(text.contains("Empieza en 10 min · 10:00–10:15 (11/12/2026, UTC)"));
        assert!(html.contains("Aviso del planificador"));
    }
}
