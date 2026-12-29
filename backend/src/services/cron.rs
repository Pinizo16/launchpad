//! Cron (`cron/*` en `index.php`) y estado de salud (`lp_cron_health_*`).
//!
//! Protegido por `LP_CRON_SECRET` (`?secret=`); tras 20 secretos erróneos en 5 min responde 429.
//! Pensado para ejecutarse **cada minuto**:
//!   `GET /app/api/index.php?path=cron/admin&secret=XXXX[&debug=1][&force=1][&budget=N]`
//!
//!   cron/admin (o vacío)  correos de alarmas + avisos del planificador + IA + noticias + mantenimiento
//!   cron/reminders        solo correos (alarmas y planificador)
//!   cron/test-mail        `?to=correo` envía un correo de prueba
//!   cron/housekeeping     solo mantenimiento
//!   cron/news             refresco de feeds y cálculo diario de noticias
//!   cron/news-check       comprobador de feeds del catálogo
//!
//! Limpieza de ZIP y de conversiones: en Rust ya corre sola en segundo plano (`zip::spawn_cleanup`,
//! `convert`), por lo que no hay paso de cron para ellas. Los pasos aún no migrados responden
//! `{ok:true, skipped:…}` y **no** anotan salud, para que `/health` no aparente que se ejecutan.

use std::time::{Duration, Instant};

use axum::response::Response;
use serde_json::{json, Value};

use crate::{
    ai::ai_rec,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    services::mail, services::news, services::notify,
    AppState,
};

const SESSION_ABSOLUTE_SECS: i64 = 60 * 60 * 24 * 14;
const SESSION_IDLE_SECS: i64 = 60 * 60 * 24 * 7;
const SESSION_ANON_SECS: i64 = 3600;

fn json_status(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_REQUEST),
        body,
    )
}

/// Comparación sin atajos por longitud/contenido (equivale a `hash_equals`).
fn secret_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = (a.len() ^ b.len()) as u8;
    for i in 0..a.len().max(b.len()) {
        diff |= a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0);
    }
    diff == 0
}

fn flag(ctx: &Ctx, name: &str) -> bool {
    ctx.query.contains_key(name)
}

pub async fn health_record(state: &AppState, module: &str, ok: bool, error: Option<&str>, ms: i32) {
    let err: Option<String> = error.map(|e| e.chars().take(300).collect());
    let r = sqlx::query(
        "INSERT INTO cron_health (module, last_run, ok, error, ms) VALUES ($1, now(), $2, $3, $4) \
         ON CONFLICT (module) DO UPDATE SET last_run = now(), ok = EXCLUDED.ok, error = EXCLUDED.error, ms = EXCLUDED.ms",
    )
    .bind(module)
    .bind(ok)
    .bind(err)
    .bind(ms)
    .execute(&state.pool)
    .await;
    if let Err(e) = r {
        tracing::error!("[launchpad cron-health] {e}");
    }
}

/// Estado del cron para `/health`; los mensajes de error y los tiempos solo con el secreto correcto.
pub async fn health_json(state: &AppState, with_errors: bool) -> Value {
    let rows = sqlx::query_as::<_, (String, String, i64, bool, Option<String>, i32)>(
        "SELECT module, to_char(last_run AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"+00:00\"'), \
                GREATEST(0, EXTRACT(EPOCH FROM now() - last_run))::bigint, ok, error, ms \
         FROM cron_health ORDER BY module",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let mut out = serde_json::Map::new();
    for (module, last_run, age, ok, error, ms) in rows {
        let mut row = json!({ "last_run": last_run, "age_sec": age, "ok": ok });
        if with_errors {
            row["error"] = json!(error);
            row["ms"] = json!(ms);
        }
        out.insert(module, row);
    }
    Value::Object(out)
}

/// Ejecuta un módulo, anota cuándo corrió y si falló, y devuelve su resultado (un fallo no frena al resto).
async fn step<F>(state: &AppState, module: &str, fut: F) -> Value
where
    F: std::future::Future<Output = Result<Value, AppError>>,
{
    let t0 = Instant::now();
    let (res, ok, err) = match fut.await {
        Ok(mut v) => {
            if !v.is_object() {
                v = json!({ "ok": true, "result": v });
            }
            let ok = v.get("ok").and_then(Value::as_bool).unwrap_or(true);
            let err = (!ok).then(|| {
                v.get("error").and_then(Value::as_str).unwrap_or("fallo sin detalle").to_string()
            });
            (v, ok, err)
        }
        Err(e) => {
            tracing::error!("[launchpad cron:{module}] {e:?}");
            (
                json!({ "ok": false, "error": "excepción (ver log del servidor)" }),
                false,
                Some(format!("{e:?}")),
            )
        }
    };
    if res.get("skipped").is_none() {
        health_record(state, module, ok, err.as_deref(), t0.elapsed().as_millis().min(i32::MAX as u128) as i32).await;
    }
    res
}

// ------------------------------------------------------------------ mantenimiento

/// Sesiones y estados caducados. En PHP era limpieza de ficheros (inodos); aquí son filas de PostgreSQL.
pub async fn housekeeping(state: &AppState) -> Result<Value, AppError> {
    let sessions = sqlx::query(
        "DELETE FROM sessions WHERE \
            (user_id IS NULL AND created_at < now() - make_interval(secs => $1)) \
         OR (user_id IS NOT NULL AND (created_at < now() - make_interval(secs => $2) \
                                    OR last_seen_at < now() - make_interval(secs => $3)))",
    )
    .bind(SESSION_ANON_SECS as f64)
    .bind(SESSION_ABSOLUTE_SECS as f64)
    .bind(SESSION_IDLE_SECS as f64)
    .execute(&state.pool)
    .await?
    .rows_affected();
    let mail_state = sqlx::query(
        "DELETE FROM planner_mail_state WHERE t < EXTRACT(EPOCH FROM now())::bigint - $1",
    )
    .bind(notify::MAIL_TTL)
    .execute(&state.pool)
    .await?
    .rows_affected();
    let folder_cache = sqlx::query("DELETE FROM folder_size_cache WHERE cached_at < now() - interval '1 day'")
        .execute(&state.pool)
        .await?
        .rows_affected();
    let news_hk = news::housekeeping(state).await?;
    Ok(json!({
        "ok": true,
        "sessions": { "removed": sessions, "complete": true },
        "planner_mail_state": { "removed": mail_state, "complete": true },
        "folder_size_cache": { "removed": folder_cache, "complete": true },
        "news": news_hk,
    }))
}

// ------------------------------------------------------------------ ruta

pub async fn route(state: &AppState, ctx: &Ctx, segments: &[&str]) -> Result<Response, AppError> {
    let expected = state.config.cron_secret.as_deref().unwrap_or("");
    let given = ctx.query.get("secret").map(String::as_str).unwrap_or("");
    if expected.is_empty() || !secret_eq(expected, given) {
        // Freno a la fuerza bruta sobre el secreto: tras 20 fallos en 5 min, 429
        if !state.limiter.allow("cron-auth", &ctx.ip, 20, Duration::from_secs(300)) {
            return Err(json_status(429, json!({ "error": "Demasiados intentos. Espera unos minutos." })));
        }
        return Err(json_status(
            403,
            json!({ "error": "No autorizado", "hint": "Define LP_CRON_SECRET y pásalo como ?secret=" }),
        ));
    }
    let debug = flag(ctx, "debug");
    let force = flag(ctx, "force");
    match segments.get(1).copied().unwrap_or("") {
        "test-mail" => {
            let to = ctx.query.get("to").map(|s| s.trim().to_lowercase()).unwrap_or_default();
            if !to.contains('@') || to.contains(char::is_whitespace) {
                return Err(json_status(400, json!({ "error": "Indica ?to=email@valido.com" })));
            }
            let r = mail::send(
                &state.config,
                &to,
                "Launchpad · Prueba de correo",
                "Hola,\n\nSi recibes este mensaje, el SMTP de Launchpad está configurado correctamente.\n\n— Launchpad\n",
                "",
            )
            .await;
            let ok = r.is_ok();
            let body = json!({
                "ok": ok, "to": to, "error": r.err(), "mail": mail::config_report(&state.config)
            });
            if ok {
                Ok(json_ok(body))
            } else {
                Err(json_status(500, body))
            }
        }
        "reminders" => {
            let mut res = mail::cron_alarm_emails(state, debug).await?;
            res["planner"] = match notify::cron_planner_emails(state, debug).await {
                Ok(v) => v,
                Err(e) => {
                    tracing::error!("[launchpad planner-mail] {e:?}");
                    json!({ "ok": false, "error": "excepción en avisos del planificador (ver log del servidor)" })
                }
            };
            res["ok"] = json!(true);
            Ok(json_ok(res))
        }
        "news" => Ok(json_ok(news::cron_news(state, debug, force).await?)),
        "news-check" => Ok(json_ok(news::check_feeds(8).await)),
        "housekeeping" => {
            let hk = housekeeping(state).await?;
            Ok(json_ok(json!({ "ok": true, "housekeeping": hk })))
        }
        "admin" | "" => {
            let mail_res = step(state, "mail", mail::cron_alarm_emails(state, debug)).await;
            let planner = step(state, "planner_mail", notify::cron_planner_emails(state, debug)).await;
            let ai = step(state, "ai_recommendations", ai_rec::cron_ai_recommendations(state, debug, force)).await;
            let news_res = step(state, "news", news::cron_news(state, debug, force)).await;
            let hk = step(state, "housekeeping", housekeeping(state)).await;
            health_record(state, "cron_admin", true, None, 0).await;
            Ok(json_ok(json!({
                "ok": true,
                "housekeeping": hk,
                "mail": mail_res,
                "planner_mail": planner,
                "ai_recommendations": ai,
                "news": news_res,
                "server_time": chrono::Utc::now().to_rfc3339(),
                "app_timezone": mail::app_tz(&state.config).name(),
            })))
        }
        _ => Err(json_status(
            404,
            json!({
                "error": "Acción de cron desconocida",
                "use": ["cron/admin", "cron/housekeeping", "cron/news", "cron/news-check", "cron/reminders", "cron/test-mail"]
            }),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::secret_eq;

    #[test]
    fn comparacion_de_secretos() {
        assert!(secret_eq("abc", "abc"));
        assert!(!secret_eq("abc", "abd"));
        assert!(!secret_eq("abc", "abcd"));
        assert!(!secret_eq("", "x"));
    }
}
