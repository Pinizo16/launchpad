//! Rutas de Google Drive (`/api/drive/*`). Port de `_drive.php`: listado, renombrar, papelera, metadatos,
//! iconos de enlaces, subida, nueva carpeta, contenido en streaming, tamaño de carpeta y mover.
//! Conversión y trabajos ZIP (`convert/*`, `zip-job/*`) se migran en una fase posterior.
//!
//! Desviaciones respecto a PHP: el tipo MIME de las subidas es el que declara el cliente (PHP lo
//! detectaba por contenido, salvo en los iconos, que sí se comprueban por firma); la carpeta
//! «Link Icons» no migra la antigua «iconosaccesos» (no hay instalaciones previas que migrar).

use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    extract::{FromRequest, Multipart},
    http::{header, StatusCode},
    response::Response,
};
use reqwest::Method;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{
    auth::CurrentUser,
    ctx::Ctx,
    data_routes::json_ok,
    error::AppError,
    google,
    util::{clean_str, is_container, php_bool, text_of, random_hex},
    AppState,
};

const DRIVE_FILES: &str = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";

// ------------------------------------------------------------------ utilidades

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
        body,
    )
}

fn http_status(code: u16) -> u16 {
    if code >= 500 {
        502
    } else {
        code
    }
}

/// `rawurlencode` de PHP.
pub fn rawurlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `lp_drive_id`: `root` o 10-128 caracteres `[A-Za-z0-9_-]`.
fn drive_id(v: &str) -> Option<String> {
    if v == "root" {
        return Some(v.to_string());
    }
    if (10..=128).contains(&v.len())
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(v.to_string())
    } else {
        None
    }
}

pub(crate) fn need_id(v: Option<&str>, allow_root: bool) -> Result<String, AppError> {
    match v.and_then(drive_id) {
        Some(id) if allow_root || id != "root" => Ok(id),
        _ => Err(AppError::BadRequest(
            "Identificador de Drive no válido".to_string(),
        )),
    }
}

/// `lp_drive_page_token`.
fn page_token_ok(v: &str) -> bool {
    !v.is_empty() && v.len() <= 2048 && v.bytes().all(|b| b.is_ascii_graphic())
}

fn drive_error(raw: &str, fallback: &str) -> String {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| {
            v.get("error")?
                .get("message")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or_else(|| fallback.to_string())
}

fn files_url(params: &[(&str, String)]) -> Result<String, AppError> {
    reqwest::Url::parse_with_params(DRIVE_FILES, params)
        .map(|u| u.to_string())
        .map_err(|_| AppError::Internal)
}

pub(crate) fn file_url(id: &str, suffix: &str) -> String {
    format!("{DRIVE_FILES}/{}{suffix}", rawurlencode(id))
}

fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

pub(crate) fn parse(raw: &str) -> Value {
    serde_json::from_str::<Value>(raw).unwrap_or(Value::Null)
}

pub(crate) async fn call(
    state: &AppState,
    user: &CurrentUser,
    method: Method,
    url: &str,
    body: Option<Value>,
) -> Result<(u16, String), AppError> {
    google::drive_call(state, &user.id, method, url, body.as_ref()).await
}

/// `lp_disposition`: nombre ASCII de respaldo y `filename*` en UTF-8.
fn content_disposition(kind: &str, name: &str) -> String {
    let mut ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if ascii.is_empty() {
        ascii = "file".to_string();
    }
    format!(
        "{kind}; filename=\"{ascii}\"; filename*=UTF-8''{}",
        rawurlencode(name)
    )
}

// ------------------------------------------------------------------ enrutado

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let action = segments.get(1).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    match (action, method.as_str()) {
        ("list", "GET") => list(state, user, ctx).await,
        ("rename", "POST") => rename(state, user, ctx).await,
        ("delete", "POST") => delete(state, user, ctx).await,
        ("meta", "GET") => meta(state, user, ctx, segments).await,
        ("icon-delete", "POST") => icon_delete(state, user, ctx).await,
        ("icon-upload", "POST") => icon_upload(state, user, ctx).await,
        ("background-upload", "POST") => background_upload(state, user, ctx).await,
        ("upload", "POST") => upload(state, user, ctx).await,
        ("mkdir", "POST") => mkdir(state, user, ctx).await,
        ("content", "GET") => content(state, user, ctx).await,
        ("folder-size", "GET") => folder_size(state, user, ctx).await,
        ("move", "POST") => move_items(state, user, ctx).await,
        // convert-caps, convert/*, zip-job/* los maneja routes.rs antes de llegar aquí
        _ => Err(AppError::NotMigrated(format!("drive/{action}"))),
    }
}

// ------------------------------------------------------------------ listado y metadatos

/// Un elemento de `drive/list` tal y como lo recibe la UI.
fn list_item(f: &Value, folder: &str) -> Value {
    let is_folder = f.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME);
    let size = f
        .get("size")
        .and_then(|s| s.as_str().and_then(|x| x.parse::<i64>().ok()).or(s.as_i64()))
        .unwrap_or(0);
    let text = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    json!({
        "id": f.get("id").cloned().unwrap_or(Value::Null),
        "name": text("name"),
        "type": if is_folder { "folder" } else { "file" },
        "mime": text("mimeType"),
        "size": size,
        "modified": text("modifiedTime"),
        "iconLink": text("iconLink"),
        "webViewLink": text("webViewLink"),
        "starred": f.get("starred").and_then(Value::as_bool).unwrap_or(false),
        "parentId": if folder == "root" { Value::Null } else { json!(folder) },
    })
}

async fn list(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let folder = need_id(
        Some(ctx.query.get("folderId").map_or("root", String::as_str)),
        true,
    )?;
    let mut params: Vec<(&str, String)> = vec![
        ("q", format!("'{folder}' in parents and trashed = false")),
        ("pageSize", "50".to_string()),
        (
            "fields",
            "nextPageToken,files(id,name,mimeType,modifiedTime,size,iconLink,webViewLink,parents,starred)"
                .to_string(),
        ),
        ("orderBy", "folder,name".to_string()),
    ];
    if let Some(pt) = ctx.query.get("pageToken").filter(|s| !s.is_empty()) {
        if !page_token_ok(pt) {
            return Err(AppError::BadRequest("pageToken no válido".to_string()));
        }
        params.push(("pageToken", pt.clone()));
    }
    let url = files_url(&params)?;
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    if code >= 400 {
        let msg = drive_error(&raw, &format!("Drive API error {code}"));
        if code == 403 || msg.to_lowercase().contains("insufficient") {
            return Err(err(
                403,
                json!({
                    "error": msg,
                    "code": "drive_permission",
                    "hint": "El scope drive.file solo ve archivos creados/abiertos por Launchpad. Para listar todo el Drive hace falta el scope drive o drive.readonly (ver config)."
                }),
            ));
        }
        return Err(err(
            http_status(code),
            json!({ "error": msg, "code": "drive_error" }),
        ));
    }
    let data = parse(&raw);
    let files: Vec<Value> = data
        .get("files")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|f| list_item(f, &folder)).collect())
        .unwrap_or_default();
    Ok(json_ok(json!({
        "files": files,
        "folderId": folder,
        "nextPageToken": data.get("nextPageToken").cloned().unwrap_or(Value::Null),
        "source": "google_drive",
    })))
}

async fn meta(
    state: &AppState,
    user: &CurrentUser,
    ctx: &Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let raw_id = ctx
        .query
        .get("id")
        .map(String::as_str)
        .or_else(|| segments.get(2).copied());
    let id = need_id(raw_id, true)?;
    if id == "root" {
        return Ok(json_ok(json!({ "id": "root", "name": "Mi unidad", "parents": [] })));
    }
    let url = file_url(&id, "?fields=id,name,parents,mimeType");
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    if code >= 400 {
        return Err(err(
            400,
            json!({ "error": "No se pudo obtener metadatos", "code": code }),
        ));
    }
    let v = parse(&raw);
    Ok(json_ok(if v.is_null() { json!({}) } else { v }))
}

// ------------------------------------------------------------------ renombrar, papelera, carpeta, mover

async fn rename(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = need_id(b.get("id").and_then(Value::as_str), false)?;
    let name = text_of(b.get("name"), 255);
    if name.is_empty() {
        return Err(AppError::BadRequest("id y name requeridos".to_string()));
    }
    let (code, raw) = call(
        state,
        user,
        Method::PATCH,
        &file_url(&id, ""),
        Some(json!({ "name": name })),
    )
    .await?;
    if code >= 400 {
        let status = if code >= 500 { 502 } else { 400 };
        return Err(err(
            status,
            json!({ "error": drive_error(&raw, &format!("Error {code}")), "code": "drive_rename" }),
        ));
    }
    Ok(json_ok(json!({ "ok": true, "file": parse(&raw) })))
}

async fn delete(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let mut ids: Vec<Value> = b
        .get("ids")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if ids.is_empty() {
        if let Some(one) = b.get("id").filter(|x| php_bool(x)) {
            ids.push(one.clone());
        }
    }
    if ids.is_empty() {
        return Err(AppError::BadRequest("ids requeridos".to_string()));
    }
    if ids.len() > 100 {
        return Err(AppError::BadRequest("Máximo 100 elementos".to_string()));
    }
    let mut checked: Vec<String> = Vec::new();
    for raw in &ids {
        checked.push(need_id(raw.as_str(), false)?);
    }
    let mut results = Vec::new();
    for id in checked {
        let (code, _) = call(
            state,
            user,
            Method::PATCH,
            &file_url(&id, ""),
            Some(json!({ "trashed": true })),
        )
        .await?;
        results.push(json!({ "id": id, "ok": code == 200, "code": code, "trashed": code == 200 }));
    }
    Ok(json_ok(json!({ "ok": true, "trashed": true, "results": results })))
}

async fn icon_delete(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = need_id(b.get("id").and_then(Value::as_str), false)?;
    let (code, raw) = call(
        state,
        user,
        Method::PATCH,
        &file_url(&id, ""),
        Some(json!({ "trashed": true })),
    )
    .await?;
    if code != 200 && code != 404 {
        return Err(err(
            400,
            json!({ "error": drive_error(&raw, &format!("Error {code}")), "code": code }),
        ));
    }
    Ok(json_ok(json!({ "ok": true, "id": id })))
}

async fn mkdir(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let name = text_of(b.get("name"), 255);
    let parent_raw = b.get("parentId").and_then(Value::as_str).unwrap_or("");
    let parent = need_id(
        Some(if parent_raw.is_empty() { "root" } else { parent_raw }),
        true,
    )?;
    if name.is_empty() {
        return Err(AppError::BadRequest("Nombre requerido".to_string()));
    }
    let (code, raw) = call(
        state,
        user,
        Method::POST,
        DRIVE_FILES,
        Some(json!({ "name": name, "mimeType": FOLDER_MIME, "parents": [parent] })),
    )
    .await?;
    if code >= 400 {
        return Err(err(
            400,
            json!({ "error": drive_error(&raw, "No se pudo crear la carpeta"), "code": code }),
        ));
    }
    Ok(json_ok(json!({ "ok": true, "folder": parse(&raw) })))
}

async fn move_items(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let target = need_id(b.get("folderId").and_then(Value::as_str), false)?;
    let ids = b
        .get("ids")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if ids.is_empty() {
        return Err(AppError::BadRequest("ids requeridos".to_string()));
    }
    if ids.len() > 100 {
        return Err(AppError::BadRequest("Máximo 100 elementos".to_string()));
    }
    let mut results = Vec::new();
    for raw in &ids {
        let id = need_id(raw.as_str(), false)?;
        if id == target {
            results.push(json!({ "id": id, "ok": false, "error": "destino inválido" }));
            continue;
        }
        let (gcode, graw) = call(
            state,
            user,
            Method::GET,
            &file_url(&id, "?fields=id,parents"),
            None,
        )
        .await?;
        if gcode >= 400 {
            results.push(json!({ "id": id, "ok": false, "error": "no legible" }));
            continue;
        }
        let mut parents: Vec<String> = parse(&graw)
            .get("parents")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|p| p.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        if parents.is_empty() {
            parents.push("root".to_string());
        }
        let url = format!(
            "{}?addParents={}&removeParents={}&fields=id,parents",
            file_url(&id, ""),
            rawurlencode(&target),
            rawurlencode(&parents.join(",")),
        );
        let (code, _) = call(state, user, Method::PATCH, &url, None).await?;
        results.push(json!({ "id": id, "ok": code < 400, "code": code }));
    }
    // El tamaño de las carpetas cambia al mover: se invalida la caché
    sqlx::query("DELETE FROM folder_size_cache WHERE user_id = $1::uuid")
        .bind(user.id.as_str())
        .execute(&state.pool)
        .await?;
    Ok(json_ok(json!({ "ok": true, "results": results })))
}

// ------------------------------------------------------------------ contenido (streaming)

fn valid_range(r: &str) -> bool {
    r.strip_prefix("bytes=")
        .and_then(|x| x.split_once('-'))
        .is_some_and(|(a, b)| {
            a.bytes().all(|c| c.is_ascii_digit()) && b.bytes().all(|c| c.is_ascii_digit())
        })
}

const INLINE_OK: [&str; 25] = [
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/x-icon",
    "image/vnd.microsoft.icon",
    "image/avif",
    "image/svg+xml",
    "video/mp4",
    "video/webm",
    "video/ogg",
    "audio/mpeg",
    "audio/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/mp4",
    "audio/aac",
    "audio/flac",
    "audio/opus",
    "audio/webm",
    "text/plain",
    "text/csv",
    "audio/x-m4a",
];

/// Tipos multimedia que el visor puede pedir con `?as=` cuando Drive etiqueta mal el archivo (.mov, .mkv, .m4a…).
/// Solo contenedores de audio/vídeo y solo si Drive lo declara audio/vídeo/binario: nunca HTML, SVG ni scripts.
const MEDIA_AS: [&str; 16] = [
    "video/mp4", "video/webm", "video/ogg", "video/quicktime", "video/x-matroska", "video/mpeg", "video/3gpp",
    "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/flac", "audio/aac", "audio/opus", "audio/webm", "audio/x-m4a",
];

fn media_as(drive_mime: &str, want: Option<&str>) -> Option<&'static str> {
    let want = want?;
    let ok_source = drive_mime.starts_with("video/") || drive_mime.starts_with("audio/") || drive_mime == "application/octet-stream" || drive_mime == "application/mp4";
    if !ok_source {
        return None;
    }
    MEDIA_AS.iter().copied().find(|m| *m == want)
}

async fn content(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let id = need_id(ctx.query.get("id").map(String::as_str), false)?;
    let as_download = ctx.query.contains_key("download");

    let (code, raw) = call(
        state,
        user,
        Method::GET,
        &file_url(&id, "?fields=id,name,mimeType,size"),
        None,
    )
    .await?;
    if code >= 400 {
        return Err(err(
            400,
            json!({ "error": "No se pudo leer el archivo", "code": code }),
        ));
    }
    let meta = parse(&raw);
    let mut mime = meta
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("application/octet-stream")
        .to_string();
    let mut name = meta
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("file")
        .to_string();
    if mime == FOLDER_MIME {
        return Err(AppError::BadRequest("Es una carpeta".to_string()));
    }

    let format = ctx
        .query
        .get("format")
        .map(|s| s.to_lowercase())
        .unwrap_or_default();
    let workspace_default = match mime.as_str() {
        "application/vnd.google-apps.document" | "application/vnd.google-apps.spreadsheet" => {
            Some("html")
        }
        "application/vnd.google-apps.presentation" => Some("pdf"),
        _ => None,
    };
    let mut html_preview = false;
    let url: String;
    if let Some(default_fmt) = workspace_default {
        let fmt = if ["html", "pdf", "csv", "txt"].contains(&format.as_str()) {
            format.clone()
        } else {
            default_fmt.to_string()
        };
        let (export_mime, ext) =
            if mime == "application/vnd.google-apps.spreadsheet" && fmt == "csv" {
                ("text/csv", "csv")
            } else if fmt == "html" {
                html_preview = !as_download;
                ("text/html", "html")
            } else if fmt == "txt" {
                ("text/plain", "txt")
            } else {
                ("application/pdf", "pdf")
            };
        url = format!(
            "{}/export?mimeType={}",
            file_url(&id, ""),
            rawurlencode(export_mime)
        );
        if !name.to_lowercase().ends_with(&format!(".{ext}")) {
            name.push('.');
            name.push_str(ext);
        }
        mime = export_mime.to_string();
    } else if mime.starts_with("application/vnd.google-apps.") {
        return Err(err(
            415,
            json!({ "error": "Tipo de archivo de Google no previsualizable" }),
        ));
    } else {
        url = format!("{}?alt=media", file_url(&id, ""));
    }

    // Solo estos tipos pueden mostrarse en línea; el resto siempre se descarga.
    let mut csp = "default-src 'none'; sandbox".to_string();
    let ctype: String;
    let disposition: String;
    if html_preview {
        ctype = "text/html; charset=utf-8".to_string();
        disposition = content_disposition("inline", &name);
        csp = "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; sandbox"
            .to_string();
    } else {
        let media = media_as(&mime, ctx.query.get("as").map(String::as_str));
        let listed = INLINE_OK.contains(&mime.as_str()) || media.is_some();
        let is_inline = !as_download && listed;
        let mut c = if let Some(m) = media {
            m.to_string()
        } else if listed {
            mime.clone()
        } else {
            "application/octet-stream".to_string()
        };
        if c.starts_with("text/") {
            c.push_str("; charset=utf-8");
        }
        ctype = c;
        disposition = content_disposition(if is_inline { "inline" } else { "attachment" }, &name);
        if mime == "application/pdf" {
            csp.clear(); // el visor de PDF del navegador no funciona con "sandbox"
        }
    }

    let range: Option<String> = if url.contains("alt=media") {
        ctx.headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .filter(|r| valid_range(r))
            .map(str::to_string)
    } else {
        None
    };

    let token = google::valid_access_token(state, &user.id)
        .await?
        .ok_or(AppError::TokenMissing)?;
    let mut resp = stream_get(state, &url, &token, range.as_deref()).await;
    if matches!(&resp, Ok(r) if r.status().as_u16() == 401) {
        if let Some(t) = google::refresh_access_token(state, &user.id, false).await? {
            resp = stream_get(state, &url, &t, range.as_deref()).await;
        }
    }
    let resp = match resp {
        Ok(r) if r.status().as_u16() < 400 => r,
        Ok(r) => {
            return Err(err(
                502,
                json!({ "error": "No se pudo descargar el contenido", "code": r.status().as_u16() }),
            ))
        }
        Err(_) => {
            return Err(err(
                502,
                json!({ "error": "No se pudo descargar el contenido", "code": 0 }),
            ))
        }
    };

    let status = if resp.status().as_u16() == 206 { 206 } else { 200 };
    let content_length = resp.headers().get(header::CONTENT_LENGTH).cloned();
    let content_range = resp.headers().get(header::CONTENT_RANGE).cloned();
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, ctype)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=60");
    if !csp.is_empty() {
        builder = builder.header(header::CONTENT_SECURITY_POLICY, csp);
    }
    if let Some(v) = content_length {
        builder = builder.header(header::CONTENT_LENGTH, v);
    }
    if let Some(v) = content_range {
        builder = builder.header(header::CONTENT_RANGE, v);
    }
    builder
        .body(Body::from_stream(resp.bytes_stream()))
        .map_err(|_| AppError::Internal)
}

pub(crate) async fn stream_get(
    state: &AppState,
    url: &str,
    token: &str,
    range: Option<&str>,
) -> Result<reqwest::Response, reqwest::Error> {
    let mut req = state
        .stream_http
        .get(url)
        .bearer_auth(token)
        .timeout(Duration::from_secs(300));
    if let Some(r) = range {
        req = req.header(header::RANGE, r);
    }
    req.send().await
}

// ------------------------------------------------------------------ tamaño de carpeta

async fn folder_size(
    state: &AppState,
    user: &CurrentUser,
    ctx: &Ctx,
) -> Result<Response, AppError> {
    let id = need_id(ctx.query.get("id").map(String::as_str), false)?;
    let uid = user.id.as_str();

    let cached = sqlx::query_as::<_, (i64, i32, i32)>(
        "SELECT size_bytes, file_count, unknown_count FROM folder_size_cache \
         WHERE user_id = $1::uuid AND folder_id = $2 AND cached_at > now() - interval '10 minutes'",
    )
    .bind(uid)
    .bind(id.as_str())
    .fetch_optional(&state.pool)
    .await?;
    if let Some((size, count, unknown)) = cached {
        return Ok(json_ok(json!({
            "id": id, "size": size, "fileCount": count, "unknownSizeCount": unknown, "cached": true
        })));
    }

    let deadline = Instant::now() + Duration::from_secs(15);
    let mut total: i64 = 0;
    let mut count: i32 = 0;
    let mut unknown: i32 = 0;
    let mut queue: VecDeque<String> = VecDeque::from([id.clone()]);
    let mut guard = 0;
    let mut complete = true;
    let mut page_token = String::new();

    'outer: while !queue.is_empty() && guard < 60 && Instant::now() < deadline {
        guard += 1;
        let Some(folder) = queue.pop_front() else {
            break;
        };
        page_token.clear();
        loop {
            let mut params: Vec<(&str, String)> = vec![
                ("q", format!("'{folder}' in parents and trashed = false")),
                ("fields", "nextPageToken,files(id,mimeType,size)".to_string()),
                ("pageSize", "200".to_string()),
            ];
            if !page_token.is_empty() {
                params.push(("pageToken", page_token.clone()));
            }
            let url = files_url(&params)?;
            let (code, raw) = call(state, user, Method::GET, &url, None).await?;
            if code >= 400 {
                complete = false;
                break 'outer;
            }
            let data = parse(&raw);
            for f in data
                .get("files")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
            {
                if f.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME) {
                    if let Some(sub) = f.get("id").and_then(Value::as_str).and_then(drive_id) {
                        queue.push_back(sub);
                    }
                } else if let Some(size) = f.get("size") {
                    total += size
                        .as_str()
                        .and_then(|s| s.parse::<i64>().ok())
                        .or(size.as_i64())
                        .unwrap_or(0);
                    count += 1;
                } else {
                    unknown += 1;
                }
            }
            page_token = data
                .get("nextPageToken")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if !page_token.is_empty() && !page_token_ok(&page_token) {
                page_token.clear();
            }
            if page_token.is_empty() || Instant::now() >= deadline {
                break;
            }
        }
    }

    // Recorrido a medias (tiempo, 60 carpetas o error de Drive): total parcial, marcado y sin caché.
    if !queue.is_empty() || !complete || !page_token.is_empty() {
        return Ok(json_ok(json!({
            "id": id, "size": total, "fileCount": count, "unknownSizeCount": unknown, "partial": true
        })));
    }

    sqlx::query(
        "INSERT INTO folder_size_cache (user_id, folder_id, size_bytes, file_count, unknown_count, cached_at) \
         VALUES ($1::uuid, $2, $3, $4, $5, now()) \
         ON CONFLICT (user_id, folder_id) DO UPDATE SET \
             size_bytes = EXCLUDED.size_bytes, file_count = EXCLUDED.file_count, \
             unknown_count = EXCLUDED.unknown_count, cached_at = now()",
    )
    .bind(uid)
    .bind(id.as_str())
    .bind(total)
    .bind(count)
    .bind(unknown)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "DELETE FROM folder_size_cache WHERE user_id = $1::uuid AND folder_id IN ( \
             SELECT folder_id FROM folder_size_cache WHERE user_id = $1::uuid \
             ORDER BY cached_at DESC OFFSET 200)",
    )
    .bind(uid)
    .execute(&state.pool)
    .await?;
    Ok(json_ok(json!({
        "id": id, "size": total, "fileCount": count, "unknownSizeCount": unknown
    })))
}

// ------------------------------------------------------------------ subidas (multipart)

/// Borra los temporales al terminar, pase lo que pase.
struct TempFiles(Vec<PathBuf>);

impl Drop for TempFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

enum Part {
    Text {
        name: String,
        value: String,
    },
    File {
        field: String,
        filename: String,
        ctype: String,
        path: PathBuf,
        size: u64,
    },
    TooBig {
        field: String,
    },
}

fn bad<E>(_: E) -> AppError {
    AppError::BadRequest("Formulario multipart no válido".to_string())
}

/// Siguiente campo del formulario. Los archivos se guardan en un temporal (no en memoria);
/// si superan `max` bytes se descartan y se informa como `TooBig`.
async fn next_part(mp: &mut Multipart, max: u64) -> Result<Option<Part>, AppError> {
    let Some(mut field) = mp.next_field().await.map_err(bad)? else {
        return Ok(None);
    };
    let name = field.name().unwrap_or("").to_string();
    let filename = field.file_name().map(str::to_string);
    let ctype = field
        .content_type()
        .map(|c| c.split(';').next().unwrap_or("").trim().to_string())
        .unwrap_or_default();
    match filename {
        None => {
            let value = field.text().await.map_err(bad)?;
            Ok(Some(Part::Text { name, value }))
        }
        Some(filename) => {
            let path = std::env::temp_dir().join(format!("lp-upload-{}", random_hex(12)));
            let mut file = tokio::fs::File::create(&path)
                .await
                .map_err(|_| AppError::Internal)?;
            let mut size: u64 = 0;
            let mut too_big = false;
            while let Some(chunk) = field.chunk().await.map_err(bad)? {
                size += chunk.len() as u64;
                if size > max {
                    too_big = true; // se sigue leyendo para vaciar el campo, pero no se escribe
                    continue;
                }
                file.write_all(&chunk)
                    .await
                    .map_err(|_| AppError::Internal)?;
            }
            let _ = file.flush().await;
            drop(file);
            if too_big {
                let _ = tokio::fs::remove_file(&path).await;
                return Ok(Some(Part::TooBig { field: name }));
            }
            Ok(Some(Part::File {
                field: name,
                filename,
                ctype,
                path,
                size,
            }))
        }
    }
}

fn valid_mime(m: &str) -> bool {
    let ok = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
    };
    m.split_once('/').is_some_and(|(a, b)| ok(a) && ok(b))
}

fn basename(s: &str) -> &str {
    s.rsplit(['/', '\\']).next().unwrap_or("")
}

/// Subida reanudable de Drive en streaming desde un fichero temporal.
async fn upload_file(
    state: &AppState,
    uid: &str,
    path: &Path,
    size: u64,
    name: &str,
    mime: &str,
    parent: &str,
) -> Result<Option<Value>, AppError> {
    let mut token = google::valid_access_token(state, uid)
        .await?
        .ok_or(AppError::TokenMissing)?;
    let meta = json!({ "name": name, "parents": [parent] });
    let init_url = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable\
                    &fields=id%2Cname%2CmimeType%2Csize%2CmodifiedTime%2CwebViewLink%2CiconLink%2Cparents";

    let mut location: Option<String> = None;
    for attempt in 0..2 {
        let resp = state
            .http
            .post(init_url)
            .bearer_auth(&token)
            .header("X-Upload-Content-Type", mime)
            .header("X-Upload-Content-Length", size.to_string())
            .header(header::CONTENT_TYPE, "application/json; charset=UTF-8")
            .body(meta.to_string())
            .send()
            .await;
        match resp {
            Ok(r) if r.status().as_u16() == 401 && attempt == 0 => {
                match google::refresh_access_token(state, uid, false).await? {
                    Some(t) => {
                        token = t;
                        continue;
                    }
                    None => break,
                }
            }
            Ok(r) if r.status().is_success() => {
                location = r
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                break;
            }
            _ => break,
        }
    }
    // El token solo se envía a Google
    let Some(location) = location.filter(|l| l.starts_with("https://www.googleapis.com/")) else {
        return Ok(None);
    };

    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| AppError::Internal)?;
    let resp = state
        .stream_http
        .put(&location)
        .bearer_auth(&token)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .timeout(Duration::from_secs(900))
        .body(reqwest::Body::from(file))
        .send()
        .await;
    match resp {
        Ok(r) if r.status().is_success() => Ok(r.json::<Value>().await.ok()),
        _ => Ok(None),
    }
}

fn is_file_field(f: &str) -> bool {
    matches!(f, "files" | "files[]" | "file")
}

/// POST `drive/upload`: hasta 20 archivos a la carpeta `parentId`.
async fn upload(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let max = u64::from(state.config.upload_max_mb) * 1024 * 1024;
    let Some(req) = ctx.take_request() else {
        return Err(AppError::BadRequest("No files".to_string()));
    };
    let mut mp = Multipart::from_request(req, &()).await.map_err(bad)?;

    let mut tmp = TempFiles(Vec::new());
    let mut parent_raw = String::new();
    let mut files: Vec<(String, String, PathBuf, u64)> = Vec::new();
    let mut too_big: u32 = 0;
    while let Some(part) = next_part(&mut mp, max).await? {
        match part {
            Part::Text { name, value } => {
                if name == "parentId" {
                    parent_raw = value;
                }
            }
            Part::TooBig { field } => {
                if is_file_field(&field) {
                    too_big += 1;
                }
            }
            Part::File {
                field,
                filename,
                ctype,
                path,
                size,
            } => {
                tmp.0.push(path.clone());
                if is_file_field(&field) && files.len() < 20 {
                    files.push((filename, ctype, path, size));
                }
            }
        }
    }

    let parent = need_id(
        Some(if parent_raw.is_empty() { "root" } else { parent_raw.as_str() }),
        true,
    )?;
    if files.is_empty() && too_big == 0 {
        return Err(AppError::BadRequest("No files".to_string()));
    }
    if google::valid_access_token(state, &user.id).await?.is_none() {
        return Err(AppError::TokenMissing);
    }

    let mut uploaded: Vec<Value> = Vec::new();
    for (filename, ctype, path, size) in &files {
        let mut name = clean_str(basename(filename), 200);
        if name.is_empty() {
            name = "file".to_string();
        }
        let mime = if valid_mime(ctype) {
            ctype.clone()
        } else {
            "application/octet-stream".to_string()
        };
        if let Some(v) = upload_file(state, &user.id, path, *size, &name, &mime, &parent).await? {
            uploaded.push(v);
        }
    }
    let count = uploaded.len();
    Ok(json_ok(json!({
        "ok": true, "uploaded": uploaded, "count": count, "tooLarge": too_big
    })))
}

/// Tipo de imagen por firma de bytes (PNG, JPEG, GIF, WebP).
fn sniff_image(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        Some("image/png")
    } else if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if head.starts_with(b"GIF8") {
        Some("image/gif")
    } else if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Busca (o crea) una carpeta por nombre dentro de `parent`.
async fn ensure_folder(
    state: &AppState,
    user: &CurrentUser,
    name: &str,
    parent: &str,
) -> Result<String, AppError> {
    let fail = |raw: &str| {
        err(
            403,
            json!({
                "error": drive_error(raw, "No se pudo preparar la carpeta Link Icons"),
                "code": "drive_folder"
            }),
        )
    };
    let q = format!(
        "name = '{name}' and mimeType = '{FOLDER_MIME}' and '{parent}' in parents and trashed = false"
    );
    let url = files_url(&[
        ("q", q),
        ("fields", "files(id)".to_string()),
        ("pageSize", "1".to_string()),
    ])?;
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    if code >= 400 {
        return Err(fail(&raw));
    }
    if let Some(id) = parse(&raw)
        .get("files")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|f| f.get("id"))
        .and_then(Value::as_str)
        .and_then(drive_id)
    {
        return Ok(id);
    }
    let (code, raw) = call(
        state,
        user,
        Method::POST,
        DRIVE_FILES,
        Some(json!({ "name": name, "mimeType": FOLDER_MIME, "parents": [parent] })),
    )
    .await?;
    if code >= 400 {
        return Err(fail(&raw));
    }
    parse(&raw)
        .get("id")
        .and_then(Value::as_str)
        .and_then(drive_id)
        .ok_or_else(|| fail(&raw))
}

/// POST `drive/icon-upload`: icono personalizado (PNG/JPEG/GIF/WebP ≤ 2 MB) a «Launchpad/Link Icons».
async fn icon_upload(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    const MAX: u64 = 2 * 1024 * 1024;
    let no_image = || AppError::BadRequest("No se recibió imagen válida".to_string());
    let Some(req) = ctx.take_request() else {
        return Err(no_image());
    };
    let mut mp = Multipart::from_request(req, &()).await.map_err(bad)?;

    let mut tmp = TempFiles(Vec::new());
    let mut found: Option<(String, PathBuf, u64)> = None;
    let mut too_big = false;
    while let Some(part) = next_part(&mut mp, MAX).await? {
        match part {
            Part::TooBig { field } if field == "icon" || field == "file" => too_big = true,
            Part::File {
                field,
                filename,
                path,
                size,
                ..
            } => {
                tmp.0.push(path.clone());
                if (field == "icon" || field == "file") && found.is_none() {
                    found = Some((filename, path, size));
                }
            }
            _ => {}
        }
    }
    if too_big {
        return Err(AppError::BadRequest("Máximo 2 MB".to_string()));
    }
    let Some((filename, path, size)) = found else {
        return Err(no_image());
    };

    let mut head = [0u8; 16];
    let n = {
        let mut f = tokio::fs::File::open(&path)
            .await
            .map_err(|_| AppError::Internal)?;
        f.read(&mut head).await.map_err(|_| AppError::Internal)?
    };
    let Some(mime) = sniff_image(&head[..n]) else {
        return Err(AppError::BadRequest(
            "Solo imágenes PNG, JPEG, GIF o WebP".to_string(),
        ));
    };

    let launchpad = ensure_folder(state, user, "Launchpad", "root").await?;
    let icons = ensure_folder(state, user, "Link Icons", &launchpad).await?;

    let safe: String = basename(&filename)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .take(100)
        .collect();
    let safe = if safe.is_empty() { "icon.png".to_string() } else { safe };
    let stamp = sqlx::query_scalar::<_, String>(
        "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')",
    )
    .fetch_one(&state.pool)
    .await?;
    let upload_name = format!("{stamp}_{safe}");

    let Some(file) = upload_file(state, &user.id, &path, size, &upload_name, mime, &icons).await?
    else {
        return Err(err(
            502,
            json!({ "error": "No se pudo subir el icono a Drive", "code": "drive_upload" }),
        ));
    };
    let Some(fid) = file.get("id").and_then(Value::as_str).and_then(drive_id) else {
        return Err(err(502, json!({ "error": "Subida sin id" })));
    };
    let url = format!(
        "api/index.php?path={}&id={}",
        rawurlencode("drive/content"),
        rawurlencode(&fid)
    );
    Ok(json_ok(json!({
        "ok": true,
        "id": fid,
        "name": file.get("name").cloned().unwrap_or(json!(upload_name)),
        "iconUrl": url,
        "url": url,
        "folder": "Launchpad/Link Icons",
    })))
}

/// POST `drive/background-upload`: imagen de fondo de la interfaz (PNG/JPEG/GIF/WebP ≤ 8 MB) a «Launchpad/Backgrounds».
async fn background_upload(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    const MAX: u64 = 8 * 1024 * 1024;
    let no_image = || AppError::BadRequest("No se recibió imagen válida".to_string());
    let Some(req) = ctx.take_request() else {
        return Err(no_image());
    };
    let mut mp = Multipart::from_request(req, &()).await.map_err(bad)?;

    let mut tmp = TempFiles(Vec::new());
    let mut found: Option<(String, PathBuf, u64)> = None;
    let mut too_big = false;
    while let Some(part) = next_part(&mut mp, MAX).await? {
        match part {
            Part::TooBig { field } if field == "file" => too_big = true,
            Part::File {
                field,
                filename,
                path,
                size,
                ..
            } => {
                tmp.0.push(path.clone());
                if (field == "file") && found.is_none() {
                    found = Some((filename, path, size));
                }
            }
            _ => {}
        }
    }
    if too_big {
        return Err(AppError::BadRequest("Máximo 8 MB".to_string()));
    }
    let Some((filename, path, size)) = found else {
        return Err(no_image());
    };

    let mut head = [0u8; 16];
    let n = {
        let mut f = tokio::fs::File::open(&path)
            .await
            .map_err(|_| AppError::Internal)?;
        f.read(&mut head).await.map_err(|_| AppError::Internal)?
    };
    let Some(mime) = sniff_image(&head[..n]) else {
        return Err(AppError::BadRequest(
            "Solo imágenes PNG, JPEG, GIF o WebP".to_string(),
        ));
    };

    let launchpad = ensure_folder(state, user, "Launchpad", "root").await?;
    let folder = ensure_folder(state, user, "Backgrounds", &launchpad).await?;

    let _ = &filename; // el nombre original no se usa: se guarda como fondo_<fecha>.<ext>
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        _ => "webp",
    };
    let stamp = sqlx::query_scalar::<_, String>(
        "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')",
    )
    .fetch_one(&state.pool)
    .await?;
    let upload_name = format!("fondo_{stamp}.{ext}");

    let Some(file) = upload_file(state, &user.id, &path, size, &upload_name, mime, &folder).await?
    else {
        return Err(err(
            502,
            json!({ "error": "No se pudo subir la imagen a Drive", "code": "drive_upload" }),
        ));
    };
    let Some(fid) = file.get("id").and_then(Value::as_str).and_then(drive_id) else {
        return Err(err(502, json!({ "error": "Subida sin id" })));
    };
    Ok(json_ok(json!({
        "ok": true,
        "id": fid,
        "name": file.get("name").cloned().unwrap_or(json!(upload_name)),
        "folder": "Launchpad/Backgrounds",
    })))
}

#[cfg(test)]
mod tests_list {
    use super::*;

    #[test]
    fn list_item_conserva_starred() {
        let f = json!({"id":"a","name":"x","mimeType":"text/plain","starred":true});
        assert_eq!(list_item(&f, "root")["starred"], json!(true));
        let f = json!({"id":"b","name":"y","mimeType":"application/vnd.google-apps.folder","starred":false});
        let o = list_item(&f, "carpeta1");
        assert_eq!(o["starred"], json!(false));
        assert_eq!(o["type"], json!("folder"));
    }

    #[test]
    fn list_item_sin_starred_es_false() {
        let f = json!({"id":"a","name":"x","mimeType":"text/plain"});
        assert_eq!(list_item(&f, "root")["starred"], json!(false));
    }
}

#[cfg(test)]
mod tests_media {
    use super::media_as;

    #[test]
    fn media_as_solo_para_audio_video_o_binario_y_lista_blanca() {
        assert_eq!(media_as("application/octet-stream", Some("video/quicktime")), Some("video/quicktime"));
        assert_eq!(media_as("video/x-matroska", Some("video/webm")), Some("video/webm"));
        assert_eq!(media_as("audio/x-flac", Some("audio/flac")), Some("audio/flac"));
        assert_eq!(media_as("application/octet-stream", None), None);
        assert_eq!(media_as("application/octet-stream", Some("text/html")), None, "nunca HTML");
        assert_eq!(media_as("application/octet-stream", Some("image/svg+xml")), None, "nunca SVG");
        assert_eq!(media_as("text/html", Some("video/mp4")), None, "un HTML no se hace pasar por vídeo");
        assert_eq!(media_as("application/pdf", Some("audio/mpeg")), None);
    }
}
