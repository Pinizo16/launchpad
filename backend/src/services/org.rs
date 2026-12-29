//! Organización (extensión `_x_org.php` de main): Pomodoro con registro de sesiones y zonas horarias.
//!
//!   GET  focus          preferencias, hoy, últimos 7 días, últimos 90 días por día y sesiones recientes
//!   POST focus/log      registra una sesión {at, plannedMin, actualSec, completed, label}
//!   POST focus/prefs    duraciones y opciones del Pomodoro
//!   POST focus/clear    borra el historial de sesiones
//!   GET  zones          zonas horarias del reloj
//!   POST zones          guarda la lista (máx. 8, validada contra las zonas IANA de PostgreSQL)
//!
//! Las sesiones se guardan una a una (máx. 2 000 y 90 días); lo más antiguo se agrega por día en
//! `focus_daily` (máx. 800 días), como hacía `lp_focus_clean`. La zona horaria del usuario sale de
//! `config.clockPrefs.timezone` y, si no hay, de `LP_TIMEZONE` (por defecto Europe/Madrid).

use std::time::Duration;

use axum::{body::Bytes, response::Response};
use serde_json::{json, Map, Value};

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    infra::util::{clean_text, is_container, php_bool, php_int, text_of, values},
    AppState,
};

const LOG_MAX: i64 = 2000;
const KEEP_DAYS: i64 = 90;
const DAILY_MAX: i64 = 800;
const ZONES_MAX: usize = 8;

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
        body,
    )
}

fn too_many() -> AppError {
    err(429, json!({ "error": "Demasiadas peticiones" }))
}

fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

// ------------------------------------------------------------------ zona horaria

async fn tz_exists(state: &AppState, tz: &str) -> bool {
    sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1)")
        .bind(tz)
        .fetch_one(&state.pool)
        .await
        .unwrap_or(false)
}

/// Zona del usuario: `config.clockPrefs.timezone`, o `LP_TIMEZONE`, o Europe/Madrid.
async fn user_tz(state: &AppState, uid: &str) -> String {
    let own = sqlx::query_scalar::<_, Option<String>>(
        "SELECT clock_prefs->>'timezone' FROM user_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
    .flatten()
    .filter(|t| !t.is_empty());
    if let Some(t) = own {
        if tz_exists(state, &t).await {
            return t;
        }
    }
    let env = std::env::var("LP_TIMEZONE").ok().filter(|t| !t.trim().is_empty());
    if let Some(t) = env {
        if tz_exists(state, t.trim()).await {
            return t.trim().to_string();
        }
    }
    "Europe/Madrid".to_string()
}

// ------------------------------------------------------------------ preferencias

struct Prefs {
    focus: i32,
    short: i32,
    long: i32,
    cycles: i32,
    auto: bool,
    sound: bool,
}

fn prefs_default() -> Prefs {
    Prefs { focus: 25, short: 5, long: 15, cycles: 4, auto: false, sound: true }
}

fn prefs_clean(d: &Value) -> Prefs {
    let mut p = prefs_default();
    if !is_container(d) {
        return p;
    }
    let rng = |k: &str, lo: i64, hi: i64, cur: i32| -> i32 {
        match d.get(k).filter(|v| !v.is_null()) {
            Some(v) => php_int(v).clamp(lo, hi) as i32,
            None => cur,
        }
    };
    p.focus = rng("focus", 1, 180, p.focus);
    p.short = rng("short", 1, 60, p.short);
    p.long = rng("long", 1, 90, p.long);
    p.cycles = rng("cycles", 2, 8, p.cycles);
    if let Some(v) = d.get("auto") {
        p.auto = php_bool(v);
    }
    if let Some(v) = d.get("sound") {
        p.sound = php_bool(v);
    }
    p
}

fn prefs_json(p: &Prefs) -> Value {
    json!({
        "focus": p.focus, "short": p.short, "long": p.long, "cycles": p.cycles,
        "auto": p.auto, "sound": p.sound,
    })
}

async fn prefs_load(state: &AppState, uid: &str) -> Result<Prefs, AppError> {
    let row = sqlx::query_as::<_, (i32, i32, i32, i32, bool, bool)>(
        "SELECT focus_min, short_min, long_min, cycles, auto_next, sound FROM focus_prefs WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    Ok(row.map_or_else(prefs_default, |(focus, short, long, cycles, auto, sound)| Prefs {
        focus, short, long, cycles, auto, sound,
    }))
}

// ------------------------------------------------------------------ resumen y compactación

fn session_json(r: (i64, i32, i32, bool, String)) -> Value {
    json!({ "at": r.0, "p": r.1, "s": r.2, "ok": i32::from(r.3), "l": r.4 })
}

/// Agrega por día lo más antiguo de 90 días y lo que exceda las 2 000 sesiones; acota los días.
async fn compact(state: &AppState, uid: &str, tz: &str) -> Result<(), sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    // Sesiones a plegar: más antiguas que el corte o las que sobran del tope
    let fold = "WITH old AS ( \
            SELECT id, at_ms, actual_sec, completed FROM focus_sessions \
            WHERE user_id = $1::uuid AND ( \
                at_ms < (extract(epoch FROM now()) * 1000)::bigint - $3::bigint * 86400000 \
                OR id IN (SELECT id FROM focus_sessions WHERE user_id = $1::uuid \
                          ORDER BY at_ms DESC OFFSET $4::int)) \
        ), agg AS ( \
            SELECT (to_timestamp(at_ms / 1000.0) AT TIME ZONE $2)::date AS day, \
                   sum(actual_sec)::int AS s, count(*)::int AS n, sum(CASE WHEN completed THEN 1 ELSE 0 END)::int AS ok \
            FROM old GROUP BY 1 \
        ), ins AS ( \
            INSERT INTO focus_daily (user_id, day, secs, n, ok) \
            SELECT $1::uuid, day, LEAST(s, 432000), LEAST(n, 1000), LEAST(ok, 1000) FROM agg \
            ON CONFLICT (user_id, day) DO UPDATE SET \
                secs = LEAST(432000, focus_daily.secs + EXCLUDED.secs), \
                n = LEAST(1000, focus_daily.n + EXCLUDED.n), \
                ok = LEAST(1000, focus_daily.ok + EXCLUDED.ok) \
            RETURNING 1 \
        ) \
        DELETE FROM focus_sessions WHERE id IN (SELECT id FROM old)";
    sqlx::query(fold)
        .bind(uid)
        .bind(tz)
        .bind(KEEP_DAYS)
        .bind(LOG_MAX as i32)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "DELETE FROM focus_daily WHERE user_id = $1::uuid AND day NOT IN ( \
             SELECT day FROM focus_daily WHERE user_id = $1::uuid ORDER BY day DESC LIMIT $2)",
    )
    .bind(uid)
    .bind(DAILY_MAX)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// Totales por día de los últimos 90 días (agregados + sesiones), hoy, semana y sesiones recientes.
async fn summary(state: &AppState, uid: &str, tz: &str) -> Result<Value, AppError> {
    let today = sqlx::query_scalar::<_, String>("SELECT (now() AT TIME ZONE $1)::date::text")
        .bind(tz)
        .fetch_one(&state.pool)
        .await?;
    let rows = sqlx::query_as::<_, (String, i64, i64, i64)>(
        "SELECT d::text, sum(s)::bigint, sum(n)::bigint, sum(ok)::bigint FROM ( \
             SELECT day AS d, secs AS s, n, ok FROM focus_daily WHERE user_id = $1::uuid \
             UNION ALL \
             SELECT (to_timestamp(at_ms / 1000.0) AT TIME ZONE $2)::date, actual_sec, 1, \
                    CASE WHEN completed THEN 1 ELSE 0 END \
             FROM focus_sessions WHERE user_id = $1::uuid) x \
         WHERE d >= $3::date - 89 AND d <= $3::date \
         GROUP BY d ORDER BY d",
    )
    .bind(uid)
    .bind(tz)
    .bind(today.as_str())
    .fetch_all(&state.pool)
    .await?;
    let week_days = sqlx::query_scalar::<_, String>(
        "SELECT to_char(g::date, 'YYYY-MM-DD') FROM generate_series($1::date - 6, $1::date, interval '1 day') g ORDER BY 1",
    )
    .bind(today.as_str())
    .fetch_all(&state.pool)
    .await?;
    let recent = sqlx::query_as::<_, (i64, i32, i32, bool, String)>(
        "SELECT at_ms, planned_min, actual_sec, completed, label FROM focus_sessions \
         WHERE user_id = $1::uuid ORDER BY at_ms DESC LIMIT 12",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    let total = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM focus_sessions WHERE user_id = $1::uuid")
        .bind(uid)
        .fetch_one(&state.pool)
        .await?;

    let mut days = Map::new();
    for (d, s, n, ok) in &rows {
        days.insert(d.clone(), json!({ "s": s, "n": n, "ok": ok }));
    }
    let get = |d: &str| -> (i64, i64, i64) {
        rows.iter()
            .find(|r| r.0 == d)
            .map_or((0, 0, 0), |r| (r.1, r.2, r.3))
    };
    let (ts, tn, tok) = get(&today);
    let week: Vec<Value> = week_days
        .iter()
        .map(|d| {
            let (s, n, _) = get(d);
            json!({ "day": d, "s": s, "n": n })
        })
        .collect();
    let prefs = prefs_load(state, uid).await?;
    Ok(json!({
        "prefs": prefs_json(&prefs),
        "today": { "s": ts, "n": tn, "ok": tok },
        "week": week,
        "days": days,
        "recent": recent.into_iter().map(session_json).collect::<Vec<_>>(),
        "total": total,
    }))
}

async fn recent_only(state: &AppState, uid: &str) -> Result<Vec<Value>, AppError> {
    let recent = sqlx::query_as::<_, (i64, i32, i32, bool, String)>(
        "SELECT at_ms, planned_min, actual_sec, completed, label FROM focus_sessions \
         WHERE user_id = $1::uuid ORDER BY at_ms DESC LIMIT 12",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    Ok(recent.into_iter().map(session_json).collect())
}

// ------------------------------------------------------------------ enfoque

pub async fn focus(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    let action = segments.get(1).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    let allow = |bucket: &str, limit: u32| {
        state
            .limiter
            .allow(bucket, uid, limit, Duration::from_secs(60))
    };

    match (action, method.as_str()) {
        ("", "GET") => {
            if !allow("focus-read", 120) {
                return Err(too_many());
            }
            let tz = user_tz(state, uid).await;
            Ok(json_ok(summary(state, uid, &tz).await?))
        }
        ("log", "POST") => {
            if !allow("focus-log", 60) {
                return Err(too_many());
            }
            let b = body_json(&ctx.json_body().await?);
            let int = |k: &str| b.get(k).map_or(0, php_int);
            let (at, planned, sec) = (int("at"), int("plannedMin"), int("actualSec"));
            if at <= 0 || !(1..=180).contains(&planned) || sec < 0 {
                return Err(err(400, json!({ "error": "Sesión no válida" })));
            }
            let now = crate::infra::util::unix_ms();
            if at > now + 60_000 || at < now - 3 * 86_400_000 {
                return Err(err(400, json!({ "error": "Fecha de sesión fuera de rango" })));
            }
            let completed = b.get("completed").is_some_and(php_bool);
            let sec = sec.min(planned * 60 + 300); // una sesión no puede durar mucho más que lo previsto
            if !completed && sec < 60 {
                // las interrumpidas de menos de un minuto no se registran
                return Ok(json_ok(json!({ "ok": true, "skipped": true })));
            }
            let label = text_of(b.get("label"), 40);
            let tz = user_tz(state, uid).await;
            // Idempotente: dos pestañas no duplican la misma sesión (clave única usuario + instante)
            let inserted = sqlx::query(
                "INSERT INTO focus_sessions (user_id, at_ms, planned_min, actual_sec, completed, label) \
                 VALUES ($1::uuid, $2, $3, $4, $5, $6) ON CONFLICT (user_id, at_ms) DO NOTHING",
            )
            .bind(uid)
            .bind(at)
            .bind(planned as i32)
            .bind(sec.min(36_000) as i32)
            .bind(completed)
            .bind(label)
            .execute(&state.pool)
            .await?
            .rows_affected()
                == 1;
            compact(state, uid, &tz).await?;
            let s = summary(state, uid, &tz).await?;
            Ok(json_ok(json!({
                "ok": true,
                "duplicate": !inserted,
                "today": s["today"],
                "week": s["week"],
                "recent": recent_only(state, uid).await?,
            })))
        }
        ("prefs", "POST") => {
            if !allow("focus-write", 60) {
                return Err(too_many());
            }
            let b = body_json(&ctx.json_body().await?);
            let p = prefs_clean(&b);
            sqlx::query(
                "INSERT INTO focus_prefs (user_id, focus_min, short_min, long_min, cycles, auto_next, sound) \
                 VALUES ($1::uuid, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (user_id) DO UPDATE SET focus_min = EXCLUDED.focus_min, short_min = EXCLUDED.short_min, \
                     long_min = EXCLUDED.long_min, cycles = EXCLUDED.cycles, auto_next = EXCLUDED.auto_next, \
                     sound = EXCLUDED.sound",
            )
            .bind(uid)
            .bind(p.focus)
            .bind(p.short)
            .bind(p.long)
            .bind(p.cycles)
            .bind(p.auto)
            .bind(p.sound)
            .execute(&state.pool)
            .await?;
            Ok(json_ok(json!({ "ok": true, "prefs": prefs_json(&p) })))
        }
        ("clear", "POST") => {
            if !allow("focus-write", 60) {
                return Err(too_many());
            }
            for table in ["focus_sessions", "focus_daily"] {
                sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
                    .bind(uid)
                    .execute(&state.pool)
                    .await?;
            }
            Ok(json_ok(json!({ "ok": true })))
        }
        _ => Err(err(
            404,
            json!({
                "error": "Ruta de enfoque desconocida",
                "use": ["focus", "focus/log", "focus/prefs", "focus/clear"]
            }),
        )),
    }
}

// ------------------------------------------------------------------ zonas horarias

/// Lista de zonas: máx. 8, sin repetidas, solo identificadores IANA válidos.
async fn clean_zones(state: &AppState, data: &Value) -> Vec<(String, String)> {
    let mut cand: Vec<(String, String)> = Vec::new();
    for z in values(data) {
        let (tz, label) = match z {
            Value::String(s) => (s.clone(), String::new()),
            Value::Object(_) | Value::Array(_) => (
                z.get("tz").and_then(Value::as_str).unwrap_or("").to_string(),
                z.get("label").map_or_else(String::new, |l| clean_text(l, 30)),
            ),
            _ => continue,
        };
        if !tz.is_empty() && !cand.iter().any(|c| c.0 == tz) {
            cand.push((tz, label));
        }
    }
    let names: Vec<String> = cand.iter().map(|c| c.0.clone()).collect();
    let valid: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT name FROM pg_timezone_names WHERE name = ANY($1)",
    )
    .bind(names)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    cand.into_iter()
        .filter(|c| valid.contains(&c.0))
        .take(ZONES_MAX)
        .collect()
}

fn zones_json(list: &[(String, String)]) -> Value {
    Value::Array(list.iter().map(|(tz, l)| json!({ "tz": tz, "label": l })).collect())
}

pub async fn zones(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    let allow = |bucket: &str| state.limiter.allow(bucket, uid, 120, Duration::from_secs(60));
    if ctx.method == axum::http::Method::GET {
        if !allow("zones-read") {
            return Err(too_many());
        }
        let rows = sqlx::query_as::<_, (String, String)>(
            "SELECT tz, label FROM user_zones WHERE user_id = $1::uuid ORDER BY pos",
        )
        .bind(uid)
        .fetch_all(&state.pool)
        .await?;
        return Ok(json_ok(json!({ "list": zones_json(&rows), "max": ZONES_MAX })));
    }
    if ctx.method != axum::http::Method::POST {
        return Err(err(405, json!({ "error": "Método no permitido" })));
    }
    if !state.limiter.allow("zones-write", uid, 60, Duration::from_secs(60)) {
        return Err(too_many());
    }
    let b = body_json(&ctx.json_body().await?);
    let list = clean_zones(state, b.get("list").unwrap_or(&crate::infra::util::NULL)).await;
    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM user_zones WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    for (i, (tz, label)) in list.iter().enumerate() {
        sqlx::query("INSERT INTO user_zones (user_id, pos, tz, label) VALUES ($1::uuid, $2, $3, $4)")
            .bind(uid)
            .bind(i as i16)
            .bind(tz)
            .bind(label)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(json_ok(json!({ "ok": true, "list": zones_json(&list) })))
}

/// «Restablecer datos»: borra el enfoque y las zonas (gancho `wipe` del módulo en PHP).
pub async fn wipe(state: &AppState, user: &CurrentUser) {
    for table in ["focus_sessions", "focus_daily", "focus_prefs", "user_zones"] {
        let _ = sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
            .bind(user.id.as_str())
            .execute(&state.pool)
            .await;
    }
}
