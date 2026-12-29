//! IAs, bloque D (extensión `_x_ai.php` de main): adjuntos de Drive leídos en el servidor, consumo de
//! tokens, preferencias de la pestaña y herramienta «news». Se coloca DELANTE de `ai::route`: atiende lo
//! suyo y para el resto delega, igual que `lp_ext_dispatch` antes de `lp_ai_route` en PHP.
//!
//!   POST ai/chat            expande los adjuntos de Drive (`⟦lpd:ID.FIRMA⟧`) y registra el consumo; el chat en
//!                           sí lo hace `ai::route` (mismos saneadores y mismo streaming)
//!   POST ai/news            herramienta «news» (hasta 20 noticias del feed personalizado)
//!   GET|POST ai/x/prefs     preferencias
//!   POST ai/x/attach        valida archivos de Drive y devuelve una referencia firmada y el coste aproximado
//!   GET  ai/x/usage         consumo por mes, proveedor y modelo
//!   POST ai/x/usage-reset   borra el registro de consumo (`{confirm:true}`)
//!
//! Seguridad (igual que en PHP): el contenido de los archivos NO pasa por el navegador ni se guarda; solo
//! viaja una referencia firmada con HMAC-SHA256 y ligada al usuario (sub de Google) y al archivo, así que un
//! texto externo (página web, resultado de herramienta) no puede hacer que el servidor lea un archivo.
//!
//! Diferencias: el PDF sin lectura nativa necesita `pdftotext` (como en PHP); docx/odt se leen con un
//! extractor propio de XML (PHP usaba el motor de `_convert_docs.php`); el límite de uso es en memoria.

use std::{
    collections::HashMap,
    io::{Cursor, Read},
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    http::header,
    response::Response,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio_stream::StreamExt;

use crate::{
    ai,
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google,
    infra::util::{clean_id, clean_str, clean_text, is_container, numeric_f64, php_bool, random_hex, values},
    AppState,
};

const MAX_ATTACH: usize = 5; // archivos de Drive por mensaje
const MAX_BYTES: usize = 10_485_760; // 10 MB por archivo
const FILE_CHARS: usize = 150_000; // texto máximo por archivo
const REQ_CHARS: usize = 360_000; // texto máximo de adjuntos por solicitud
const PDF_NATIVE: usize = 3_145_728; // PDF enviado tal cual al proveedor
const READ_SECONDS: u64 = 9; // presupuesto de lectura de Drive por solicitud
const API: &str = "https://www.googleapis.com/drive/v3/";
const TEXT_EXT: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "xml", "html", "htm", "css", "scss", "js", "mjs", "ts",
    "jsx", "tsx", "py", "java", "c", "cpp", "h", "hpp", "cs", "go", "rs", "php", "rb", "sh", "bash",
    "sql", "yaml", "yml", "toml", "ini", "log", "tex", "srt", "vtt", "conf", "swift", "kt", "dart",
    "lua", "r",
];

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
        body,
    )
}

fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

fn rate_limited() -> AppError {
    err(
        429,
        json!({ "error": "Demasiadas operaciones seguidas. Espera unos minutos.", "code": "rate_limited" }),
    )
}

fn model_ok(s: &str) -> bool {
    (1..=120).contains(&s.len())
        && s.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'/' | b'@' | b'+' | b'-')
        })
}

// ------------------------------------------------------------------ preferencias

struct Prefs {
    quick_prefix: bool,
    voice: bool,
    news: bool,
    currency: String,
    prices: Map<String, Value>,
}

fn prefs_default() -> Prefs {
    Prefs {
        quick_prefix: true,
        voice: true,
        news: true,
        currency: "$".to_string(),
        prices: Map::new(),
    }
}

/// Lista blanca: claves conocidas, booleanos, moneda corta y precios («proveedor|modelo» → {in,out}).
fn prefs_clean(d: &Value) -> Prefs {
    let mut out = prefs_default();
    if !is_container(d) {
        return out;
    }
    let flag = |k: &str, def: bool| d.get(k).map_or(def, php_bool);
    out.quick_prefix = flag("quickPrefix", true);
    out.voice = flag("voice", true);
    out.news = flag("news", true);
    let cur = d.get("currency").map_or_else(|| "$".to_string(), |c| clean_text(c, 4));
    out.currency = if cur.is_empty() { "$".to_string() } else { cur };
    if let Some(Value::Object(prices)) = d.get("prices") {
        for (key, p) in prices.iter().take(300) {
            let Some((prov, model)) = key.split_once('|') else {
                continue;
            };
            if prov.is_empty()
                || clean_id(Some(&Value::String(prov.to_string()))) != prov
                || !model_ok(model)
                || !is_container(p)
            {
                continue;
            }
            let mut row = Map::new();
            let mut any = false;
            for f in ["in", "out"] {
                let v = p
                    .get(f)
                    .and_then(numeric_f64)
                    .filter(|x| *x >= 0.0)
                    .map(|x| (x.min(1_000_000.0) * 1e6).round() / 1e6);
                any |= v.is_some();
                row.insert(f.to_string(), v.map_or(Value::Null, |x| json!(x)));
            }
            if any {
                out.prices.insert(key.clone(), Value::Object(row));
            }
        }
    }
    out
}

fn prefs_json(p: &Prefs) -> Value {
    json!({
        "quickPrefix": p.quick_prefix,
        "voice": p.voice,
        "news": p.news,
        "currency": p.currency,
        "prices": p.prices,
    })
}

async fn prefs_load(state: &AppState, uid: &str) -> Result<Prefs, AppError> {
    let row = sqlx::query_as::<_, (bool, bool, bool, String, String)>(
        "SELECT quick_prefix, voice, news, currency, prices::text FROM ai_ext_prefs WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    Ok(match row {
        Some((q, v, n, c, p)) => Prefs {
            quick_prefix: q,
            voice: v,
            news: n,
            currency: c,
            prices: serde_json::from_str::<Value>(&p)
                .ok()
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default(),
        },
        None => prefs_default(),
    })
}

async fn prefs(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    if ctx.method == axum::http::Method::GET {
        return Ok(json_ok(prefs_json(&prefs_load(state, uid).await?)));
    }
    let b = body_json(&ctx.json_body().await?);
    if !is_container(&b) {
        return Err(AppError::BadRequest("Invalid JSON".to_string()));
    }
    if !state
        .limiter
        .allow("ai_prefs", uid, 120, Duration::from_secs(600))
    {
        return Err(rate_limited());
    }
    let p = prefs_clean(&b);
    sqlx::query(
        "INSERT INTO ai_ext_prefs (user_id, quick_prefix, voice, news, currency, prices) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb) \
         ON CONFLICT (user_id) DO UPDATE SET quick_prefix = EXCLUDED.quick_prefix, voice = EXCLUDED.voice, \
             news = EXCLUDED.news, currency = EXCLUDED.currency, prices = EXCLUDED.prices",
    )
    .bind(uid)
    .bind(p.quick_prefix)
    .bind(p.voice)
    .bind(p.news)
    .bind(p.currency.as_str())
    .bind(Value::Object(p.prices.clone()).to_string())
    .execute(&state.pool)
    .await?;
    Ok(json_ok(prefs_json(&p)))
}

// ------------------------------------------------------------------ consumo

/// Suma el consumo de UNA petición hecha con la clave del usuario a través de `ai/chat`.
async fn usage_add(
    state: &AppState,
    uid: &str,
    provider_id: &str,
    model: &str,
    tin: i64,
    tout: i64,
    est: bool,
    aux: bool,
) {
    if tin <= 0 && tout <= 0 {
        return;
    }
    let tz = std::env::var("LP_TIMEZONE")
        .ok()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| "Europe/Madrid".to_string());
    let run = |tz: String| {
        sqlx::query(
            "INSERT INTO ai_usage (user_id, month, provider_id, model, tokens_in, tokens_out, n, est, aux) \
             VALUES ($1::uuid, to_char(now() AT TIME ZONE $2, 'YYYY-MM'), $3, $4, $5, $6, 1, $7, $8) \
             ON CONFLICT (user_id, month, provider_id, model) DO UPDATE SET \
                 tokens_in = ai_usage.tokens_in + EXCLUDED.tokens_in, \
                 tokens_out = ai_usage.tokens_out + EXCLUDED.tokens_out, \
                 n = ai_usage.n + 1, est = ai_usage.est + EXCLUDED.est, aux = ai_usage.aux + EXCLUDED.aux",
        )
        .bind(uid.to_string())
        .bind(tz)
        .bind(provider_id.to_string())
        .bind(model.to_string())
        .bind(tin)
        .bind(tout)
        .bind(i32::from(est))
        .bind(if aux { tin + tout } else { 0 })
    };
    let first = run(tz).execute(&state.pool).await;
    if first.is_err() {
        // zona horaria no válida: se usa UTC
        if let Err(e) = run("UTC".to_string()).execute(&state.pool).await {
            tracing::warn!(error = %e, "no se pudo anotar el consumo de IA");
            return;
        }
    }
    // Acotado: 24 meses y 150 combinaciones por mes
    let _ = sqlx::query(
        "DELETE FROM ai_usage WHERE user_id = $1::uuid AND month NOT IN ( \
             SELECT DISTINCT month FROM ai_usage WHERE user_id = $1::uuid ORDER BY month DESC LIMIT 24)",
    )
    .bind(uid)
    .execute(&state.pool)
    .await;
    let _ = sqlx::query(
        "DELETE FROM ai_usage u WHERE u.user_id = $1::uuid AND ( \
             SELECT count(*) FROM ai_usage v WHERE v.user_id = u.user_id AND v.month = u.month \
                AND (v.tokens_in + v.tokens_out > u.tokens_in + u.tokens_out \
                     OR (v.tokens_in + v.tokens_out = u.tokens_in + u.tokens_out \
                         AND (v.provider_id, v.model) < (u.provider_id, u.model)))) >= 150",
    )
    .bind(uid)
    .execute(&state.pool)
    .await;
}

async fn usage_get(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    let rows = sqlx::query_as::<_, (String, String, String, i64, i64, i32, i32, i64)>(
        "SELECT month, provider_id, model, tokens_in, tokens_out, n, est, aux FROM ai_usage \
         WHERE user_id = $1::uuid ORDER BY month DESC, provider_id, model",
    )
    .bind(user.id.as_str())
    .fetch_all(&state.pool)
    .await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|(month, pid, model, i, o, n, est, aux)| {
            json!({ "month": month, "providerId": pid, "model": model, "in": i, "out": o, "n": n, "est": est, "aux": aux })
        })
        .collect();
    Ok(json_ok(json!({ "rows": list })))
}

async fn usage_reset(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    if b.get("confirm") != Some(&Value::Bool(true)) {
        return Err(err(
            400,
            json!({ "error": "Falta la confirmación", "code": "confirm_required" }),
        ));
    }
    sqlx::query("DELETE FROM ai_usage WHERE user_id = $1::uuid")
        .bind(user.id.as_str())
        .execute(&state.pool)
        .await?;
    Ok(json_ok(json!({ "ok": true })))
}

/// «Restablecer datos»: borra preferencias y consumo (gancho `wipe` del módulo en PHP).
pub async fn wipe(state: &AppState, user: &CurrentUser) {
    for table in ["ai_ext_prefs", "ai_usage"] {
        let _ = sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1::uuid"))
            .bind(user.id.as_str())
            .execute(&state.pool)
            .await;
    }
}

// ------------------------------------------------------------------ referencias firmadas

fn secret(state: &AppState) -> Option<&str> {
    state.config.token_key.as_deref().filter(|k| !k.is_empty())
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let ih = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(ih);
    outer.finalize().into()
}

/// Primeros 32 caracteres hexadecimales del HMAC de `aix1|sub|archivo`.
fn sign(secret: &str, sub: &str, file_id: &str) -> String {
    let mac = hmac_sha256(secret.as_bytes(), format!("aix1|{sub}|{file_id}").as_bytes());
    mac[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn mark(secret: &str, sub: &str, file_id: &str) -> String {
    format!("\u{27E6}lpd:{file_id}.{}\u{27E7}", sign(secret, sub, file_id))
}

fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn valid_id(s: &str) -> bool {
    (10..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

// ------------------------------------------------------------------ lectura de archivos de Drive

/// Clasifica un archivo: gdoc | gsheet | gslides | pdf | text | docx | odt | pptx | xlsx | "" (no soportado).
fn kind_of(name: &str, mime: &str) -> &'static str {
    let g = "application/vnd.google-apps.";
    match mime.strip_prefix(g) {
        Some("document") => return "gdoc",
        Some("spreadsheet") => return "gsheet",
        Some("presentation") => return "gslides",
        _ => {}
    }
    if mime == "application/pdf" {
        return "pdf";
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "docx" => return "docx",
        "odt" => return "odt",
        "pptx" => return "pptx",
        "xlsx" => return "xlsx",
        "pdf" => return "pdf",
        _ => {}
    }
    if mime.starts_with("text/")
        || mime == "application/json"
        || mime == "application/xml"
        || TEXT_EXT.contains(&ext.as_str())
    {
        return "text";
    }
    ""
}

fn error_text(code: &str) -> &'static str {
    match code {
        "unsupported" => "unsupported file type",
        "too_large" => "larger than 10 MB",
        "not_found" => "not found or in the trash",
        "forbidden" => "no permission to read it",
        "scope_file" => "Launchpad has no access to this file with the current Google Drive permission (drive.file only allows files created or opened with Launchpad)",
        "export_limit" => "Google could not export it (limit of 10 MB or no permission)",
        "pdf_no_text" => "a PDF that this provider cannot read natively needs pdftotext on the server, which is not available",
        "no_text" => "no text could be extracted",
        "time" => "skipped: read time limit reached",
        "drive_error" => "Google Drive returned an error",
        "bad_ref" => "invalid reference",
        _ => "error",
    }
}

/// Metadatos de Drive: (metadatos, código de error).
async fn drive_meta(state: &AppState, uid: &str, id: &str) -> (Option<Value>, &'static str) {
    // Almacenamiento propio o cuentas añadidas: el id no existe en el Drive de la cuenta.
    match crate::files::drive::file_meta(state, uid, id).await {
        Ok(Some(m)) if m.get("trashed").is_some_and(php_bool) => return (None, "not_found"),
        Ok(Some(m)) => return (Some(m), ""),
        Ok(None) => {}
        Err(_) => return (None, "drive_error"),
    }
    let url = format!(
        "{API}files/{}?supportsAllDrives=true&fields={}",
        crate::files::drive::rawurlencode(id),
        crate::files::drive::rawurlencode("id,name,mimeType,size,trashed")
    );
    let Ok((code, raw)) = google::drive_call(state, uid, reqwest::Method::GET, &url, None).await else {
        return (None, "drive_error");
    };
    if code >= 400 {
        let limited = state.config.drive_scope.ends_with("drive.file");
        let e = match code {
            404 => {
                if limited {
                    "scope_file"
                } else {
                    "not_found"
                }
            }
            403 => {
                if limited {
                    "scope_file"
                } else {
                    "forbidden"
                }
            }
            _ => "drive_error",
        };
        return (None, e);
    }
    let m: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    if m.get("id").is_none() || m.get("trashed").is_some_and(php_bool) {
        return (None, "not_found");
    }
    (Some(m), "")
}

/// Descarga el contenido (exportación o `alt=media`) en memoria, con tope.
async fn fetch_bytes(
    state: &AppState,
    uid: &str,
    id: &str,
    export_mime: &str,
) -> Result<Vec<u8>, &'static str> {
    match crate::files::drive::read(state, uid, id, export_mime).await {
        Ok(Some(d)) if d.len() > MAX_BYTES => return Err("too_large"),
        Ok(Some(d)) => return Ok(d),
        Ok(None) => {}
        Err(_) => return Err("drive_error"),
    }
    let url = if export_mime.is_empty() {
        format!("{API}files/{}?alt=media&supportsAllDrives=true", crate::files::drive::rawurlencode(id))
    } else {
        format!(
            "{API}files/{}/export?mimeType={}",
            crate::files::drive::rawurlencode(id),
            crate::files::drive::rawurlencode(export_mime)
        )
    };
    let mut token = google::valid_access_token(state, uid)
        .await
        .map_err(|_| "drive_error")?
        .ok_or("drive_error")?;
    let mut resp = None;
    for attempt in 0..2 {
        let r = state
            .stream_http
            .get(&url)
            .bearer_auth(&token)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|_| "drive_error")?;
        if r.status().as_u16() == 401 && attempt == 0 {
            if let Ok(Some(t)) = google::refresh_access_token(state, uid, false).await {
                token = t;
                continue;
            }
        }
        resp = Some(r);
        break;
    }
    let mut r = resp.ok_or("drive_error")?;
    let code = r.status().as_u16();
    if code >= 400 {
        return Err(if code == 403 {
            if export_mime.is_empty() {
                "forbidden"
            } else {
                "export_limit"
            }
        } else {
            "drive_error"
        });
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "drive_error")? {
        if buf.len() + chunk.len() > MAX_BYTES {
            return Err("too_large");
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Texto limpio: sin BOM, UTF-8 (o Windows-1252 si no lo es), saltos LF y sin caracteres de control.
fn utf8_clean(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let s = match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        Err(_) => {
            const CP: [char; 32] = [
                '\u{20AC}', '\0', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
                '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\0', '\u{017D}', '\0', '\0',
                '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
                '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\0', '\u{017E}', '\u{0178}',
            ];
            b.iter()
                .map(|&c| if (0x80..0xA0).contains(&c) { CP[(c - 0x80) as usize] } else { c as char })
                .collect()
        }
    };
    s.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| !matches!(*c, '\u{0}'..='\u{8}' | '\u{B}' | '\u{C}' | '\u{E}'..='\u{1F}' | '\u{7F}'))
        .collect()
}

fn xml_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|e| *e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            e if e.starts_with("#x") || e.starts_with("#X") => {
                u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32)
            }
            e if e.starts_with('#') => e[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Texto de los elementos `<tag>…</tag>` (no confunde `a:t` con `a:tbl`).
fn tag_texts(xml: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = xml[pos..].find(&open) {
        let start = pos + i + open.len();
        let next = xml[start..].chars().next();
        if !matches!(next, Some('>') | Some(' ') | Some('/') | Some('\t') | Some('\n')) {
            pos = start;
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        if xml[start..start + gt].ends_with('/') {
            pos = start + gt;
            continue;
        }
        let body_start = start + gt + 1;
        let Some(end) = xml[body_start..].find(&close) else {
            break;
        };
        out.push(xml_unescape(&xml[body_start..body_start + end]));
        pos = body_start + end + close.len();
    }
    out
}

/// Texto de un documento XML recorriendo las etiquetas (párrafos → salto de línea, tabuladores, saltos).
fn xml_flow(xml: &str, para_close: &[&str], tab: &[&str], br: &[&str]) -> String {
    let mut out = String::new();
    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        let text = &rest[..lt];
        if !text.trim().is_empty() || out.ends_with(' ') {
            out.push_str(&xml_unescape(text));
        }
        let Some(gt) = rest[lt..].find('>') else {
            return out;
        };
        let tag = &rest[lt + 1..lt + gt];
        let name = tag.trim_end_matches('/').split_whitespace().next().unwrap_or("");
        if para_close.iter().any(|p| tag == format!("/{p}")) {
            out.push('\n');
        } else if tab.contains(&name) {
            out.push('\t');
        } else if br.contains(&name) {
            out.push('\n');
        }
        rest = &rest[lt + gt + 1..];
    }
    out
}

fn zip_entry(z: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str, max: u64) -> Option<String> {
    let mut f = z.by_name(name).ok()?;
    if f.size() > max {
        return None;
    }
    let mut buf = Vec::new();
    f.by_ref().take(max).read_to_end(&mut buf).ok()?;
    let s = String::from_utf8_lossy(&buf).to_string();
    if s.contains("<!ENTITY") {
        return None; // sin entidades externas
    }
    Some(s)
}

fn col_index(col: &str) -> usize {
    col.bytes().fold(0usize, |a, c| a * 26 + (c.to_ascii_uppercase() - b'@') as usize)
}

fn xlsx_csv(z: &mut zip::ZipArchive<Cursor<&[u8]>>) -> Option<String> {
    let shared: Vec<String> = match zip_entry(z, "xl/sharedStrings.xml", 8_000_000) {
        Some(x) => {
            let mut v = Vec::new();
            let mut pos = 0;
            while let Some(i) = x[pos..].find("<si>") {
                let s = pos + i + 4;
                let Some(e) = x[s..].find("</si>") else { break };
                v.push(tag_texts(&x[s..s + e], "t").join(""));
                pos = s + e + 5;
            }
            v
        }
        None => Vec::new(),
    };
    let sheet = zip_entry(z, "xl/worksheets/sheet1.xml", 15_000_000)?;
    let mut rows: Vec<String> = Vec::new();
    let mut pos = 0;
    while rows.len() < 5000 {
        let Some(i) = sheet[pos..].find("<row") else { break };
        let start = pos + i;
        let Some(end) = sheet[start..].find("</row>") else { break };
        let row = &sheet[start..start + end];
        pos = start + end + 6;
        let mut cells: HashMap<usize, String> = HashMap::new();
        let mut cpos = 0;
        while let Some(ci) = row[cpos..].find("<c") {
            let cs = cpos + ci + 2;
            if !matches!(row[cs..].chars().next(), Some(' ') | Some('>')) {
                cpos = cs;
                continue;
            }
            let Some(gt) = row[cs..].find('>') else { break };
            let attrs = &row[cs..cs + gt];
            if attrs.ends_with('/') {
                cpos = cs + gt;
                continue;
            }
            let inner_start = cs + gt + 1;
            let Some(ce) = row[inner_start..].find("</c>") else { break };
            let inner = &row[inner_start..inner_start + ce];
            cpos = inner_start + ce + 4;
            let attr = |name: &str| -> Option<String> {
                let pat = format!(" {name}=\"");
                let s = attrs.find(&pat)? + pat.len();
                let e = attrs[s..].find('"')?;
                Some(attrs[s..s + e].to_string())
            };
            let col: String = attr("r")
                .unwrap_or_default()
                .chars()
                .take_while(|c| c.is_ascii_alphabetic())
                .collect();
            let idx = col_index(&col);
            let raw = tag_texts(inner, "v")
                .into_iter()
                .next()
                .or_else(|| tag_texts(inner, "t").into_iter().next())
                .unwrap_or_default();
            let val = if attr("t").as_deref() == Some("s") {
                raw.trim().parse::<usize>().ok().and_then(|n| shared.get(n).cloned()).unwrap_or_default()
            } else {
                raw
            };
            if idx > 0 && idx <= 200 {
                cells.insert(idx - 1, format!("\"{}\"", val.replace('"', "\"\"")));
            }
        }
        if let Some(max) = cells.keys().max().copied() {
            let line: Vec<String> = (0..=max).map(|i| cells.remove(&i).unwrap_or_default()).collect();
            rows.push(line.join(","));
        }
    }
    Some(rows.join("\n"))
}

/// docx / odt / pptx / xlsx → texto (solo lectura del XML; no se ejecuta nada).
fn office_text(bin: &[u8], kind: &str) -> Option<String> {
    let mut z = zip::ZipArchive::new(Cursor::new(bin)).ok()?;
    match kind {
        "docx" => {
            let x = zip_entry(&mut z, "word/document.xml", 20_000_000)?;
            Some(xml_flow(&x, &["w:p"], &["w:tab"], &["w:br", "w:cr"]))
        }
        "odt" => {
            let x = zip_entry(&mut z, "content.xml", 20_000_000)?;
            Some(xml_flow(
                &x,
                &["text:p", "text:h"],
                &["text:tab"],
                &["text:line-break"],
            ))
        }
        "pptx" => {
            let mut slides: Vec<(u32, String)> = z
                .file_names()
                .filter_map(|n| {
                    let num = n.strip_prefix("ppt/slides/slide")?.strip_suffix(".xml")?;
                    Some((num.parse::<u32>().ok()?, n.to_string()))
                })
                .collect();
            slides.sort();
            let mut parts = Vec::new();
            for (num, name) in slides.into_iter().take(200) {
                let Some(x) = zip_entry(&mut z, &name, 5_000_000) else { continue };
                let t = tag_texts(&x, "a:t").join(" ");
                if !t.trim().is_empty() {
                    parts.push(format!("## Slide {num}\n{}", t.trim()));
                }
            }
            Some(parts.join("\n\n"))
        }
        "xlsx" => xlsx_csv(&mut z),
        _ => None,
    }
}

fn find_pdftotext() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("LP_BIN_PDFTOTEXT") {
        let p = PathBuf::from(p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(d) = std::env::var("LP_BIN_DIR") {
        dirs.push(PathBuf::from(d.trim()));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    for d in ["/usr/local/bin", "/usr/bin", "/bin"] {
        dirs.push(PathBuf::from(d));
    }
    dirs.into_iter()
        .flat_map(|d| [d.join("pdftotext"), d.join("pdftotext.exe")])
        .find(|p| p.is_file())
}

async fn pdf_text(bin: &[u8]) -> Option<String> {
    let exe = find_pdftotext()?;
    let path = std::env::temp_dir().join(format!("lp-aix-{}.pdf", random_hex(8)));
    tokio::fs::write(&path, bin).await.ok()?;
    let run = tokio::process::Command::new(exe)
        .args(["-enc", "UTF-8", "-nopgbrk"])
        .arg(&path)
        .arg("-")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(20), run).await;
    let _ = tokio::fs::remove_file(&path).await;
    let out = out.ok()?.ok()?;
    let t = String::from_utf8_lossy(&out.stdout).to_string();
    (!t.trim().is_empty()).then_some(t)
}

struct ReadRes {
    ok: bool,
    text: String,
    doc: Option<(String, String)>, // (base64, nombre) de un PDF nativo
    note: &'static str,
    chars: usize,
    error: &'static str,
}

fn read_fail(error: &'static str) -> ReadRes {
    ReadRes {
        ok: false,
        text: String::new(),
        doc: None,
        note: "",
        chars: 0,
        error,
    }
}

/// Lee un archivo de Drive y lo deja listo para el modelo.
async fn read_file(state: &AppState, uid: &str, meta: &Value, prov_kind: &str) -> ReadRes {
    let id = meta.get("id").and_then(Value::as_str).unwrap_or("");
    let name = meta.get("name").and_then(Value::as_str).unwrap_or("archivo");
    let mime = meta.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let size = meta
        .get("size")
        .and_then(|s| s.as_str().and_then(|x| x.parse::<usize>().ok()).or(s.as_u64().map(|n| n as usize)))
        .unwrap_or(0);
    let kind = kind_of(name, mime);
    if kind.is_empty() {
        return read_fail("unsupported");
    }
    if size > MAX_BYTES {
        return read_fail("too_large");
    }
    let export = match kind {
        "gdoc" | "gslides" => "text/plain",
        "gsheet" => "text/csv",
        _ => "",
    };
    let bin = match fetch_bytes(state, uid, id, export).await {
        Ok(b) => b,
        Err(e) => return read_fail(e),
    };
    let mut note = "";
    let text: Option<String> = match kind {
        "gdoc" | "gsheet" | "gslides" | "text" => {
            if kind == "gsheet" {
                note = "first_sheet";
            }
            Some(utf8_clean(&bin))
        }
        "pdf" => {
            let native = matches!(prov_kind, "anthropic" | "gemini") && bin.len() <= PDF_NATIVE;
            if native {
                return ReadRes {
                    ok: true,
                    text: String::new(),
                    doc: Some((STANDARD.encode(&bin), clean_str(name, 120))),
                    note: "native_pdf",
                    chars: (bin.len() as f64 / 5.0).round() as usize,
                    error: "",
                };
            }
            match pdf_text(&bin).await {
                Some(t) => Some(utf8_clean(t.as_bytes())),
                None => return read_fail("pdf_no_text"),
            }
        }
        _ => {
            if kind == "xlsx" {
                note = "first_sheet";
            }
            let k = kind.to_string();
            tokio::task::spawn_blocking(move || office_text(&bin, &k))
                .await
                .ok()
                .flatten()
        }
    };
    let Some(mut text) = text.filter(|t| !t.trim().is_empty()) else {
        return read_fail("no_text");
    };
    let chars = text.chars().count();
    if chars > FILE_CHARS {
        text = text.chars().take(FILE_CHARS).collect();
        note = "truncated";
    }
    ReadRes {
        ok: true,
        text,
        doc: None,
        note,
        chars,
        error: "",
    }
}

/// Sustituye en los mensajes de usuario cada referencia firmada por el contenido del archivo (leído aquí,
/// en el servidor). Las referencias no válidas o de otro usuario no se expanden. Devuelve cuántos
/// archivos se leyeron.
async fn expand_messages(
    state: &AppState,
    user: &CurrentUser,
    prov_kind: &str,
    messages: &mut Value,
) -> usize {
    let Some(secret) = secret(state) else {
        return 0;
    };
    let Some(arr) = messages.as_array_mut() else {
        return 0;
    };
    let deadline = Instant::now() + Duration::from_secs(READ_SECONDS);
    let mut cache: HashMap<String, Result<ReadRes, &'static str>> = HashMap::new();
    let mut budget = REQ_CHARS as i64;
    let mut reads = 0usize;
    const OPEN: &str = "\u{27E6}lpd:";
    const CLOSE: char = '\u{27E7}';

    for m in arr.iter_mut() {
        let role_user = m.get("role").and_then(Value::as_str) == Some("user");
        let Some(text) = m.get("text").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if !role_user || !text.contains(OPEN) || text.contains("<tool_result") {
            continue; // los resultados de herramientas nunca expanden referencias
        }
        let mut docs: Vec<Value> = m
            .get("docs")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut out = String::new();
        let mut rest = text.as_str();
        while let Some(i) = rest.find(OPEN) {
            out.push_str(&rest[..i]);
            let after = &rest[i + OPEN.len()..];
            let Some(end) = after.find(CLOSE) else {
                out.push_str(&rest[i..]);
                rest = "";
                break;
            };
            let inner = &after[..end];
            let whole_len = OPEN.len() + end + CLOSE.len_utf8();
            let parsed = inner.split_once('.').filter(|(id, sig)| {
                valid_id(id) && sig.len() == 32 && sig.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            });
            let Some((id, sig)) = parsed else {
                out.push_str(&rest[i..i + whole_len]); // no es una referencia: se deja tal cual
                rest = &rest[i + whole_len..];
                continue;
            };
            rest = &rest[i + whole_len..];
            if !ct_eq(&sign(secret, &user.sub, id), sig) {
                out.push_str(&format!("[Drive file: {}]", error_text("bad_ref")));
                continue;
            }
            if !cache.contains_key(id) {
                let entry = if Instant::now() > deadline || reads >= 12 {
                    Err("time")
                } else {
                    reads += 1;
                    match drive_meta(state, &user.id, id).await {
                        (Some(meta), _) => Ok(read_file(state, &user.id, &meta, prov_kind).await),
                        (None, e) => Err(e),
                    }
                };
                cache.insert(id.to_string(), entry);
            }
            match cache.get(id) {
                Some(Ok(r)) if r.ok => {
                    if let Some((data, name)) = &r.doc {
                        if docs.len() < 3 {
                            docs.push(json!({ "mime": "application/pdf", "data": data, "name": name }));
                            out.push_str("[PDF attached to this message as a document]");
                        } else {
                            out.push_str("[PDF omitted: too many documents in this message]");
                        }
                    } else {
                        let mut t = r.text.clone();
                        let mut truncated = r.note == "truncated";
                        if t.chars().count() as i64 > budget {
                            t = t.chars().take(budget.max(0) as usize).collect();
                            truncated = true;
                        }
                        budget -= t.chars().count() as i64;
                        out.push_str(&t);
                        if truncated {
                            out.push_str("\n[…content truncated]");
                        } else if r.note == "first_sheet" {
                            out.push_str("\n[only the first sheet is included]");
                        }
                    }
                }
                Some(Ok(r)) => out.push_str(&format!("[Drive file could not be read: {}]", error_text(r.error))),
                Some(Err(e)) => out.push_str(&format!("[Drive file could not be read: {}]", error_text(e))),
                None => {}
            }
        }
        out.push_str(rest);
        m["text"] = Value::String(out);
        if !docs.is_empty() {
            m["docs"] = Value::Array(docs);
        }
    }
    reads
}

// ------------------------------------------------------------------ attach (POST ai/x/attach)

async fn attach(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let Some(secret) = secret(state) else {
        return Err(err(
            503,
            json!({
                "error": "El servidor no tiene configurada la clave (LP_TOKEN_KEY) para firmar referencias de Drive.",
                "code": "secret_missing"
            }),
        ));
    };
    if !state
        .limiter
        .allow("ai_attach", &user.id, 40, Duration::from_secs(600))
    {
        return Err(rate_limited());
    }
    let b = body_json(&ctx.json_body().await?);
    let ids: Vec<&Value> = b
        .get("ids")
        .map(values)
        .unwrap_or_default()
        .into_iter()
        .take(MAX_ATTACH)
        .collect();
    if ids.is_empty() {
        return Err(AppError::BadRequest("ids requeridos".to_string()));
    }
    let prov_kind = match b.get("providerType").and_then(Value::as_str) {
        Some(k @ ("openai" | "anthropic" | "gemini" | "custom")) => k,
        _ => "",
    };
    let mut items: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for raw in ids {
        let Some(id) = raw.as_str().filter(|s| valid_id(s)) else {
            continue;
        };
        if seen.iter().any(|s| s == id) {
            continue;
        }
        seen.push(id.to_string());
        let (meta, e) = drive_meta(state, &user.id, id).await;
        let Some(meta) = meta else {
            items.push(json!({ "id": id, "ok": false, "error": e, "message": error_text(e) }));
            continue;
        };
        let mut name = clean_str(meta.get("name").and_then(Value::as_str).unwrap_or("archivo"), 160);
        if name.is_empty() {
            name = "archivo".to_string();
        }
        let mime = meta.get("mimeType").and_then(Value::as_str).unwrap_or("");
        let size = meta
            .get("size")
            .and_then(|s| s.as_str().and_then(|x| x.parse::<usize>().ok()))
            .unwrap_or(0);
        let kind = kind_of(&name, mime);
        if kind.is_empty() || size > MAX_BYTES {
            let e = if kind.is_empty() { "unsupported" } else { "too_large" };
            items.push(json!({ "id": id, "name": name, "ok": false, "error": e, "message": error_text(e) }));
            continue;
        }
        // Lectura de comprobación: el texto se mide y se descarta; nunca se devuelve al navegador
        let r = read_file(state, &user.id, &meta, prov_kind).await;
        if !r.ok {
            items.push(json!({
                "id": id, "name": name, "ok": false, "error": r.error, "message": error_text(r.error)
            }));
            continue;
        }
        let tokens = if r.note == "native_pdf" {
            r.chars
        } else {
            (r.chars as f64 / 4.0).ceil() as usize
        };
        let approx = r.note == "native_pdf";
        items.push(json!({
            "id": id, "name": name, "ok": true, "kind": kind, "size": size,
            "mime": clean_str(mime, 120),
            "ref": mark(secret, &user.sub, id),
            "tokens": tokens,
            "approx": approx,
            "note": r.note,
        }));
    }
    Ok(json_ok(json!({ "ok": true, "items": items, "max": MAX_ATTACH })))
}

// ------------------------------------------------------------------ chat: adjuntos + consumo

/// Anota el consumo cuando termina (o se corta) la respuesta: al soltarse el último trozo del flujo.
struct Tap {
    state: AppState,
    uid: String,
    pid: String,
    model: String,
    in_chars: usize,
    aux: bool,
    usage: Option<(i64, i64)>,
    out_chars: usize,
    buf: Vec<u8>,
}

impl Tap {
    fn feed(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
        while let Some(pos) = self.buf.windows(2).position(|w| w == b"\n\n") {
            let ev: Vec<u8> = self.buf.drain(..pos + 2).collect();
            let text = String::from_utf8_lossy(&ev[..pos]).to_string();
            for line in text.split('\n') {
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let Ok(j) = serde_json::from_str::<Value>(data.trim_start()) else {
                    continue;
                };
                match j.get("t").and_then(Value::as_str) {
                    Some("usage") => {
                        self.usage = Some((
                            j.get("in").and_then(Value::as_i64).unwrap_or(0),
                            j.get("out").and_then(Value::as_i64).unwrap_or(0),
                        ));
                    }
                    Some("delta") => {
                        self.out_chars += j.get("text").and_then(Value::as_str).map_or(0, |t| t.chars().count());
                    }
                    _ => {}
                }
            }
        }
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let (state, uid, pid, model) = (self.state.clone(), self.uid.clone(), self.pid.clone(), self.model.clone());
        let (usage, in_chars, out_chars, aux) = (self.usage, self.in_chars, self.out_chars, self.aux);
        handle.spawn(async move {
            match usage {
                Some((i, o)) => usage_add(&state, &uid, &pid, &model, i, o, false, aux).await,
                None if out_chars > 0 => {
                    usage_add(
                        &state,
                        &uid,
                        &pid,
                        &model,
                        (in_chars as f64 / 4.0).ceil() as i64,
                        (out_chars as f64 / 4.0).ceil() as i64,
                        true,
                        aux,
                    )
                    .await
                }
                None => {}
            }
        });
    }
}

async fn chat(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let bytes = ctx.json_body().await?;
    let mut b = body_json(&bytes);
    if !is_container(&b) {
        ctx.set_body(bytes);
        return ai::route(state, user, ctx, segments).await; // el núcleo responde «Solicitud no válida»
    }
    let pid = clean_id(b.get("providerId"));
    let model = b
        .get("model")
        .and_then(Value::as_str)
        .map(|m| m.trim().to_string())
        .filter(|m| model_ok(m))
        .unwrap_or_default();
    let kind = sqlx::query_scalar::<_, String>(
        "SELECT kind FROM ai_providers WHERE user_id = $1::uuid AND client_id = $2",
    )
    .bind(user.id.as_str())
    .bind(pid.as_str())
    .fetch_optional(&state.pool)
    .await?
    .unwrap_or_default();
    if !kind.is_empty() {
        if let Some(msgs) = b.get_mut("messages") {
            expand_messages(state, user, &kind, msgs).await;
        }
    }
    let stream = b.get("stream") != Some(&Value::Bool(false));
    // Estimación de la entrada por si el proveedor no informa del uso
    let mut in_chars = b.get("system").and_then(Value::as_str).map_or(0, |s| s.chars().count().min(12_000));
    for m in b.get("messages").map(values).unwrap_or_default() {
        in_chars += m.get("text").and_then(Value::as_str).map_or(0, |t| t.chars().count());
    }
    ctx.set_body(Bytes::from(b.to_string()));

    let res = ai::route(state, user, ctx, segments).await?;
    if pid.is_empty() || model.is_empty() {
        return Ok(res);
    }
    let (parts, body) = res.into_parts();
    let is_sse = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"));
    let tap = Tap {
        state: state.clone(),
        uid: user.id.clone(),
        pid,
        model,
        in_chars,
        aux: !stream,
        usage: None,
        out_chars: 0,
        buf: Vec::new(),
    };
    if is_sse {
        let shared = Arc::new(Mutex::new(tap));
        let mapped = body.into_data_stream().map(move |chunk| {
            if let Ok(c) = &chunk {
                shared.lock().unwrap_or_else(|e| e.into_inner()).feed(c);
            }
            chunk
        });
        return Ok(Response::from_parts(parts, Body::from_stream(mapped)));
    }
    // Sin streaming: el uso viene en el JSON de respuesta
    let data = axum::body::to_bytes(body, 8 * 1024 * 1024)
        .await
        .map_err(|_| AppError::Internal)?;
    let mut tap = tap;
    if let Ok(j) = serde_json::from_slice::<Value>(&data) {
        if let Some(u) = j.get("usage").filter(|u| is_container(u)) {
            tap.usage = Some((
                u.get("in").and_then(Value::as_i64).unwrap_or(0),
                u.get("out").and_then(Value::as_i64).unwrap_or(0),
            ));
        }
        tap.out_chars = j.get("text").and_then(Value::as_str).map_or(0, |t| t.chars().count());
    }
    drop(tap); // al soltarse, anota el consumo
    Ok(Response::from_parts(parts, Body::from(data)))
}

// ------------------------------------------------------------------ herramienta news

/// POST `ai/news`: hasta 20 noticias del feed personalizado.
async fn news(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    let p = prefs_load(state, &user.id).await?;
    if !p.news {
        return Ok(json_ok(json!({
            "ok": false,
            "text": "Error: the news tool is disabled in the user's AI settings."
        })));
    }
    if !state
        .limiter
        .allow("ai_news", &user.id, 30, Duration::from_secs(600))
    {
        return Err(rate_limited());
    }
    let (ok, text) = crate::services::news::ai_news_tool(state, &user.id).await?;
    Ok(json_ok(json!({ "ok": ok, "text": text })))
}

// ------------------------------------------------------------------ enrutado

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let action = segments.get(1).copied().unwrap_or("");
    let sub = segments.get(2).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    match (action, sub, method.as_str()) {
        ("chat", _, "POST") => chat(state, user, ctx, segments).await,
        ("news", _, "POST") => news(state, user).await,
        ("x", "prefs", "GET" | "POST") => prefs(state, user, ctx).await,
        ("x", "attach", "POST") => attach(state, user, ctx).await,
        ("x", "usage", "GET") => usage_get(state, user).await,
        ("x", "usage-reset", "POST") => usage_reset(state, user, ctx).await,
        ("x", _, _) => Err(AppError::NotFound),
        _ => ai::route(state, user, ctx, segments).await,
    }
}
