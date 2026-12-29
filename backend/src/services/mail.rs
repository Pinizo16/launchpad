//! Envío de correo y aviso previo de alarmas (`_mail.php`).
//!
//! SMTP con `lettre` (rustls). Configuración por entorno: `LP_SMTP_*` (ver `.env.example`).
//! `LP_SMTP_SECURE=ssl` → SMTPS (465, por defecto); `tls` → STARTTLS (587).
//!
//! Las alarmas puntuales (con fecha, o sin días de repetición) que tengan `emailRemind` activo reciben un
//! correo `emailHoursBefore` horas antes (3 por defecto) hasta 10 minutos después de la hora; el envío se
//! anota en `alarms.email_sent_at_ms` (en **segundos**, como hacía PHP: el cliente solo mira «≠ 0»).
//!
//! Diferencias con PHP: no hay valores por defecto con direcciones de terceros (`LP_SMTP_USER`/`LP_SMTP_FROM`
//! vacíos = correo desactivado) y el informe de diagnóstico lista los motivos por alarma desde PostgreSQL.

use std::time::Duration;

use chrono::{DateTime, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use lettre::{
    message::{Mailbox, MultiPart},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde_json::{json, Value};

use crate::{infra::config::Config, infra::error::AppError, account::google::now_secs, AppState};

/// Un correo con texto plano y HTML opcional. `Err` lleva el motivo (equivale a `lp_mail_last_error`).
pub async fn send(cfg: &Config, to: &str, subject: &str, text: &str, html: &str) -> Result<(), String> {
    if cfg.smtp_password.is_empty() {
        return Err("LP_SMTP_PASSWORD vacío".into());
    }
    if cfg.smtp_user.is_empty() || cfg.smtp_from.is_empty() {
        return Err("LP_SMTP_USER / LP_SMTP_FROM sin configurar".into());
    }
    let to_box: Mailbox = to.parse().map_err(|_| format!("destinatario inválido: {to}"))?;
    let from_addr = cfg
        .smtp_from
        .parse()
        .map_err(|_| format!("remitente inválido: {}", cfg.smtp_from))?;
    let from_box = Mailbox::new(Some(cfg.smtp_from_name.clone()), from_addr);
    let builder = Message::builder().from(from_box).to(to_box).subject(subject);
    let msg = if html.is_empty() {
        builder.body(text.to_string())
    } else {
        builder.multipart(MultiPart::alternative_plain_html(text.to_string(), html.to_string()))
    }
    .map_err(|e| e.to_string())?;

    let transport = if cfg.smtp_secure == "tls" {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.smtp_host)
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.smtp_host)
    }
    .map_err(|e| e.to_string())?
    .port(if cfg.smtp_port > 0 { cfg.smtp_port } else { 465 })
    .credentials(Credentials::new(cfg.smtp_user.clone(), cfg.smtp_password.clone()))
    .timeout(Some(Duration::from_secs(20)))
    .build();
    transport.send(msg).await.map(|_| ()).map_err(|e| {
        let m = e.to_string();
        tracing::error!("[launchpad mail] {m}");
        m
    })
}

/// Datos no secretos de la configuración, para los informes del cron.
pub fn config_report(cfg: &Config) -> Value {
    json!({
        "host": cfg.smtp_host,
        "port": cfg.smtp_port,
        "user": cfg.smtp_user,
        "from": cfg.smtp_from,
        "secure": cfg.smtp_secure,
        "password_set": !cfg.smtp_password.is_empty(),
    })
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#039;")
}

/// Marco común de los correos (tarjeta oscura de Launchpad).
pub fn shell_html(title: &str, body: &str) -> String {
    format!(
        "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Launchpad</title></head>\
<body style=\"margin:0;padding:0;background:#0f1115;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e8eaed;\">\
<table role=\"presentation\" width=\"100%\" cellspacing=\"0\" cellpadding=\"0\" style=\"background:#0f1115;padding:32px 16px;\"><tr><td align=\"center\">\
<table role=\"presentation\" width=\"100%\" style=\"max-width:480px;background:#1a1d24;border:1px solid #2a2f3a;border-radius:16px;overflow:hidden;\">\
<tr><td style=\"padding:20px 24px;border-bottom:1px solid #2a2f3a;\">\
<div style=\"font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#8b93a7;font-weight:600;\">Launchpad</div>\
<div style=\"margin-top:6px;font-size:20px;font-weight:700;color:#f3f4f6;\">{}</div></td></tr>\
<tr><td style=\"padding:28px 24px;\">{}</td></tr>\
<tr><td style=\"padding:16px 24px;border-top:1px solid #2a2f3a;font-size:12px;color:#6b7280;\">— Launchpad</td></tr>\
</table></td></tr></table></body></html>",
        esc(title),
        body
    )
}

pub fn alarm_html(label: &str, when: &str) -> String {
    let body = format!(
        "<p style=\"margin:0 0 18px;font-size:15px;line-height:1.5;color:#c5cad3;\">Tienes una alarma programada.</p>\
<table role=\"presentation\" width=\"100%\" style=\"background:#12151b;border:1px solid #2a2f3a;border-radius:12px;\"><tr><td style=\"padding:16px 18px;\">\
<div style=\"font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;\">Título</div>\
<div style=\"font-size:17px;font-weight:600;color:#f3f4f6;margin-bottom:14px;\">{}</div>\
<div style=\"font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;\">Fecha y hora</div>\
<div style=\"font-size:17px;font-weight:600;color:#8b9cff;\">{}</div></td></tr></table>\
<p style=\"margin:20px 0 0;font-size:13px;line-height:1.5;color:#8b93a7;\">Este correo es solo un aviso previo. El sonido en el navegador suena solo si Launchpad está abierto.</p>",
        esc(label),
        esc(when)
    );
    shell_html("Aviso de alarma", &body)
}

// ------------------------------------------------------------------ zonas horarias

pub fn parse_tz(name: &str) -> Option<Tz> {
    let name = name.trim();
    if name.is_empty() {
        None
    } else {
        name.parse::<Tz>().ok()
    }
}

/// Zona de la app (la configurada o `Europe/Madrid`).
pub fn app_tz(cfg: &Config) -> Tz {
    parse_tz(&cfg.app_timezone).unwrap_or(chrono_tz::Europe::Madrid)
}

/// Zona del usuario: `alarm.tz` → `clockPrefs.timezone` → app → UTC.
pub fn user_tz(cfg: &Config, clock_tz: &str, alarm_tz: &str) -> Tz {
    parse_tz(alarm_tz)
        .or_else(|| parse_tz(clock_tz))
        .or_else(|| parse_tz(&cfg.app_timezone))
        .unwrap_or(chrono_tz::UTC)
}

/// Epoch de una fecha-hora local; en un hueco de cambio de hora devuelve `None`, en un solape la primera.
pub fn local_ts(tz: Tz, dt: NaiveDateTime) -> Option<i64> {
    tz.from_local_datetime(&dt).earliest().map(|d| d.timestamp())
}

fn parse_hhmm(t: &str) -> Option<(u32, u32)> {
    let (h, m) = t.split_once(':')?;
    if h.is_empty() || h.len() > 2 || m.len() != 2 {
        return None;
    }
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

/// Instante (epoch) del próximo disparo de la alarma en su zona. Con fecha: esa fecha; sin ella, hoy si aún
/// no ha pasado y si no mañana (como `lp_alarm_occurrence_ts`).
pub fn alarm_occurrence(time: &str, date: Option<&str>, tz: Tz, now: i64) -> Option<i64> {
    let (hh, mm) = parse_hhmm(time)?;
    let t = NaiveTime::from_hms_opt(hh, mm, 0)?;
    if let Some(d) = date.filter(|d| !d.is_empty()) {
        let nd = NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?;
        return local_ts(tz, nd.and_time(t));
    }
    let now_local: DateTime<Tz> = Utc.timestamp_opt(now, 0).single()?.with_timezone(&tz);
    let today = now_local.date_naive().and_time(t);
    let today_ts = local_ts(tz, today)?;
    if today_ts > now {
        return Some(today_ts);
    }
    local_ts(tz, today.checked_add_days(Days::new(1))?)
}

// ------------------------------------------------------------------ cron: avisos de alarma

type AlarmRow = (
    String,         // user_id
    String,         // email
    String,         // clock tz
    i64,            // alarm id
    String,         // client_id
    String,         // alarm_time
    String,         // label
    Option<String>, // alarm_date
    i32,            // nº de días de repetición
    bool,           // enabled
    bool,           // email_remind
    i32,            // email_hours_before
    i64,            // email_sent_at
    String,         // tz
);

pub async fn cron_alarm_emails(state: &AppState, debug: bool) -> Result<Value, AppError> {
    let cfg = &state.config;
    let now = now_secs();
    let rows = sqlx::query_as::<_, AlarmRow>(
        "SELECT a.user_id::text, u.email, COALESCE(us.clock_prefs->>'timezone', ''), a.id, a.client_id, \
                a.alarm_time, a.label, a.alarm_date::text, COALESCE(cardinality(a.days), 0), a.enabled, \
                a.email_remind, a.email_hours_before, a.email_sent_at_ms, a.tz \
         FROM alarms a \
         JOIN users u ON u.id = a.user_id \
         LEFT JOIN user_settings us ON us.user_id = a.user_id \
         ORDER BY a.user_id, a.pos",
    )
    .fetch_all(&state.pool)
    .await?;

    let (mut sent, mut skipped, mut failed) = (0u32, 0u32, 0u32);
    let mut reasons: Vec<(&str, u32)> = [
        "no_alarms",
        "no_profile_email",
        "disabled",
        "no_email_flag",
        "not_oneshot",
        "already_sent",
        "bad_time",
        "outside_window",
        "smtp_fail",
        "sent",
    ]
    .iter()
    .map(|k| (*k, 0))
    .collect();
    let mut bump = |k: &str| {
        if let Some(r) = reasons.iter_mut().find(|r| r.0 == k) {
            r.1 += 1;
        }
    };
    let mut details: Vec<Value> = Vec::new();
    let mut samples: Vec<Value> = Vec::new();
    let mut users_seen: Vec<String> = Vec::new();
    let mut last_error = String::new();

    for (uid, email, clock_tz, id, client_id, time, label, date, ndays, enabled, remind, hours, sent_at, tz) in rows {
        if !users_seen.contains(&uid) {
            users_seen.push(uid.clone());
            if !email.contains('@') {
                bump("no_profile_email");
            }
        }
        if !email.contains('@') {
            continue;
        }
        let label = if label.trim().is_empty() { "Alarma".to_string() } else { label.trim().to_string() };
        if samples.len() < 5 {
            samples.push(json!({
                "id": client_id, "time": time, "date": date, "days": ndays, "enabled": enabled,
                "emailRemind": remind, "emailHoursBefore": hours, "emailSentAt": sent_at
            }));
        }
        if !enabled {
            bump("disabled");
            continue;
        }
        if !remind {
            bump("no_email_flag");
            continue;
        }
        let one_shot = date.as_deref().is_some_and(|d| !d.is_empty()) || ndays == 0;
        if !one_shot {
            bump("not_oneshot");
            continue;
        }
        if sent_at != 0 {
            skipped += 1;
            bump("already_sent");
            continue;
        }
        let hours = if hours <= 0 { 3 } else { hours } as i64;
        let tzv = user_tz(cfg, &clock_tz, &tz);
        let Some(at) = alarm_occurrence(&time, date.as_deref(), tzv, now) else {
            bump("bad_time");
            continue;
        };
        let (win_start, win_end) = (at - hours * 3600, at + 600);
        if now < win_start || now > win_end {
            bump("outside_window");
            if debug {
                details.push(json!({
                    "user": uid, "alarm": client_id, "label": label, "reason": "fuera de ventana",
                    "now": now, "window_start": win_start, "alarm_at": at, "hours_before": hours
                }));
            }
            continue;
        }
        let when = Utc
            .timestamp_opt(at, 0)
            .single()
            .map(|d| format!("{} ({})", d.with_timezone(&tzv).format("%d/%m/%Y %H:%M"), tzv.name()))
            .unwrap_or_default();
        let subject = format!("Launchpad · Aviso: {label}");
        let body = format!(
            "Hola,\n\nTienes una alarma programada en Launchpad.\n\nTítulo: {label}\nFecha y hora: {when}\n\n\
             Este correo es solo un aviso previo. El sonido en el navegador suena solo si Launchpad está abierto.\n\n— Launchpad\n"
        );
        match send(cfg, &email, &subject, &body, &alarm_html(&label, &when)).await {
            Ok(()) => {
                sqlx::query("UPDATE alarms SET email_sent_at_ms = $2 WHERE id = $1")
                    .bind(id)
                    .bind(now)
                    .execute(&state.pool)
                    .await?;
                sent += 1;
                bump("sent");
            }
            Err(e) => {
                failed += 1;
                bump("smtp_fail");
                last_error = e.clone();
                if debug {
                    details.push(json!({ "user": uid, "alarm": client_id, "reason": "fallo SMTP", "error": e }));
                }
            }
        }
    }
    if users_seen.is_empty() {
        bump("no_alarms");
    }
    let count = |k: &str| reasons.iter().find(|r| r.0 == k).map_or(0, |r| r.1);
    let hint = if count("no_alarms") > 0 && count("sent") == 0 {
        "No hay alarmas guardadas".to_string()
    } else if count("no_email_flag") > 0 && count("sent") == 0 {
        "Hay alarmas pero ninguna con emailRemind=true".to_string()
    } else if count("outside_window") > 0 && count("sent") == 0 {
        "Hay avisos por correo pero ahora está fuera de la ventana de envío".to_string()
    } else if count("no_profile_email") > 0 {
        "Hay usuarios sin email".to_string()
    } else if count("smtp_fail") > 0 {
        format!("Fallo SMTP: {last_error}")
    } else if cfg.smtp_password.is_empty() {
        "LP_SMTP_PASSWORD vacío".to_string()
    } else {
        String::new()
    };
    let reasons_json: serde_json::Map<String, Value> =
        reasons.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    let mut out = json!({
        "sent": sent, "skipped": skipped, "failed": failed,
        "users_scanned": users_seen.len(),
        "server_time": Utc::now().to_rfc3339(),
        "app_timezone": app_tz(cfg).name(),
        "reasons": reasons_json,
        "hint": hint,
        "mail": config_report(cfg),
        "alarm_samples": samples,
    });
    if debug {
        out["details"] = json!(details);
        out["last_error"] = json!(last_error);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hhmm() {
        assert_eq!(parse_hhmm("7:05"), Some((7, 5)));
        assert_eq!(parse_hhmm("23:59"), Some((23, 59)));
        assert_eq!(parse_hhmm("24:00"), None);
        assert_eq!(parse_hhmm("12:5"), None);
    }

    #[test]
    fn ocurrencia_con_fecha_en_zona_madrid() {
        // 2026-12-11 08:00 en Madrid (CET, UTC+1) = 07:00 UTC
        let at = alarm_occurrence("08:00", Some("2026-12-11"), chrono_tz::Europe::Madrid, 0).unwrap();
        let utc = Utc.timestamp_opt(at, 0).single().unwrap();
        assert_eq!(utc.format("%Y-%m-%d %H:%M").to_string(), "2026-12-11 07:00");
        // en verano (CEST, UTC+2): 08:00 → 06:00 UTC
        let at = alarm_occurrence("08:00", Some("2026-07-01"), chrono_tz::Europe::Madrid, 0).unwrap();
        let utc = Utc.timestamp_opt(at, 0).single().unwrap();
        assert_eq!(utc.format("%H:%M").to_string(), "06:00");
    }

    #[test]
    fn ocurrencia_sin_fecha_hoy_o_manana() {
        let tz = chrono_tz::UTC;
        let now = Utc.with_ymd_and_hms(2026, 12, 11, 10, 0, 0).unwrap().timestamp();
        let later = alarm_occurrence("11:00", None, tz, now).unwrap();
        assert_eq!(later - now, 3600); // hoy
        let past = alarm_occurrence("09:00", None, tz, now).unwrap();
        assert_eq!(past - now, 23 * 3600); // mañana
        assert!(alarm_occurrence("99:99", None, tz, now).is_none());
    }

    #[test]
    fn zona_del_usuario_por_prioridad() {
        assert_eq!(parse_tz("America/Bogota").unwrap().name(), "America/Bogota");
        assert!(parse_tz("No/Existe").is_none());
        assert!(parse_tz("").is_none());
    }

    #[test]
    fn html_escapa() {
        let h = alarm_html("<b>x</b>", "a & b");
        assert!(h.contains("&lt;b&gt;x&lt;/b&gt;"));
        assert!(h.contains("a &amp; b"));
    }
}
