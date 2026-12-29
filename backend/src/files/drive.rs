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
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google,
    infra::util::{clean_str, is_container, php_bool, text_of, random_hex},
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
    if action == "storage-connect" {
        return crate::account::auth::link_start(state, &ctx.headers).await;
    }
    const OWN: &[&str] = &["list","content","upload","mkdir","rename","delete","move","star","search","trash","restore","purge","empty-trash","folder-size","large","share","meta","zip"];
    // `scope=ai`: la biblioteca y los archivos de la IA viven siempre en el Google Drive de la cuenta, con sus IDs reales,
    // aunque «Archivos» use el almacenamiento propio o varias cuentas.
    let ai_scope = ctx.query.get("scope").map(String::as_str) == Some("ai") && matches!(action, "list" | "content" | "upload");
    if action.starts_with("storage") || (!ai_scope && OWN.contains(&action) && is_virtual(state, &user.id).await?) {
        return db_route(state, user, ctx, action).await;
    }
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

// Almacenamiento propio (50 MB) para quien no tiene Drive conectado.
pub const DB_QUOTA: i64 = 50 * 1024 * 1024;

async fn db_insert(state: &AppState, uid: &str, parent: &str, name: &str, mime: &str, data: Option<Vec<u8>>) -> Result<String, AppError> {
    let size = data.as_ref().map_or(0, |d| d.len() as i64);
    let mut tx = state.pool.begin().await?;
    // Bloquea al usuario para que dos subidas no superen la cuota a la vez.
    sqlx::query("SELECT 1 FROM users WHERE id=$1::uuid FOR UPDATE").bind(uid).execute(&mut *tx).await?;
    let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size),0)::bigint FROM db_files WHERE user_id=$1::uuid AND account_id IS NULL").bind(uid).fetch_one(&mut *tx).await?;
    if used + chat_bytes(state, uid, "").await? + size > DB_QUOTA {
        return Err(AppError::BadRequest("Has superado los 50 MB gratuitos".to_string()));
    }
    let id: String = sqlx::query_scalar("INSERT INTO db_files (user_id,parent_id,name,mime,data,size) SELECT $1::uuid, NULLIF($2,'root')::uuid, $3, $4, $5, $6 WHERE $2='root' OR EXISTS (SELECT 1 FROM db_files WHERE id::text=$2 AND user_id=$1::uuid) RETURNING id::text")
        .bind(uid).bind(parent).bind(name).bind(mime).bind(data).bind(size).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(id)
}

async fn db_route(state: &AppState, user: &CurrentUser, ctx: &mut Ctx, action: &str) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    let q = |k: &str| ctx.query.get(k).cloned().filter(|v| !v.is_empty());
    match action {
        "list" => {
            let folder = q("folderId").unwrap_or_else(|| "root".into());
            let ps = parts(state, uid, &folder).await?;
            if !ps.is_empty() {
                let mut files = children(state, ps).await;
                if in_launchpad(state, uid, &folder).await? { own_by_launchpad(&mut files); }
                return Ok(json_ok(json!({"files":files,"folderId":folder,"nextPageToken":null})));
            }
            let mut files = items(state, uid, "trashed_at IS NULL AND COALESCE(parent_id::text,'root')=$2 ORDER BY (mime='application/vnd.google-apps.folder') DESC, name", &folder).await?;
            if folder != "root" && in_launchpad(state, uid, &folder).await? { own_by_launchpad(&mut files); }
            if folder == "root" {
                let roots: Vec<String> = sqlx::query_scalar("SELECT id::text FROM drive_accounts WHERE user_id=$1::uuid ORDER BY created_at").bind(uid).fetch_all(&state.pool).await?;
                files.extend(children(state, roots.into_iter().map(|a| (a, "root".to_string())).collect()).await);
            }
            Ok(json_ok(json!({"files":files,"folderId":folder,"nextPageToken":null,"source":"database"})))
        }
        "content" => {
            let id = q("id").unwrap_or_default();
            let (mime, data, acc, rid): (String, Option<Vec<u8>>, Option<String>, Option<String>) = match own(state, uid, &id).await? {
                Some((a, r)) => {
                    let m = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &[("fields", "mimeType")], None).await?;
                    let mut mime = m["mimeType"].as_str().unwrap_or("application/octet-stream").to_string();
                    let mut url = format!("https://www.googleapis.com/drive/v3/files/{r}?alt=media");
                    if mime.starts_with("application/vnd.google-apps.") {
                        url = format!("https://www.googleapis.com/drive/v3/files/{r}/export?mimeType=application/pdf");
                        mime = "application/pdf".into();
                    }
                    (mime, Some(remote(state, &a, reqwest::Method::GET, &url, None).await?), None, None)
                }
                None => sqlx::query_as("SELECT mime,data,account_id::text,remote_id FROM db_files WHERE id::text=$1 AND user_id=$2::uuid")
                .bind(id.as_str()).bind(uid).fetch_one(&state.pool).await?,
            };
            let data = match (acc, rid) {
                (Some(a), Some(r)) => remote(state, &a, reqwest::Method::GET, &format!("https://www.googleapis.com/drive/v3/files/{r}?alt=media"), None).await?,
                _ => data.unwrap_or_default(),
            };
            // Solo tipos que no ejecutan código se abren dentro del navegador.
            let safe = ["image/png","image/jpeg","image/gif","image/webp","application/pdf","text/plain"].contains(&mime.as_str()) || mime.starts_with("video/") || mime.starts_with("audio/");
            let disposition: String = if safe { "inline".into() } else { "attachment".into() };
            Ok(axum::response::IntoResponse::into_response(([("content-type", mime), ("content-disposition", disposition), ("x-content-type-options", "nosniff".into())], data)))
        }
        "upload" => {
            let req = ctx.take_request().ok_or_else(|| AppError::BadRequest("No files".into()))?;
            let mut mp = Multipart::from_request(req, &()).await.map_err(bad)?;
            let mut tmp = TempFiles(Vec::new());
            let (mut parent, mut files, mut ids) = (String::from("root"), Vec::new(), Vec::new());
            while let Some(part) = next_part(&mut mp, DB_QUOTA as u64).await? {
                match part {
                    Part::Text { name, value } if name == "parentId" && !value.is_empty() => parent = value,
                    Part::TooBig { .. } => return Err(AppError::BadRequest("Archivo de más de 50 MB".into())),
                    Part::File { filename, ctype, path, .. } => { tmp.0.push(path.clone()); files.push((filename, ctype, path)); }
                    _ => {}
                }
            }
            for (name, mime, path) in files {
                let data = tokio::fs::read(&path).await.map_err(|_| AppError::Internal)?;
                let base = name.rsplit(['/', '\\']).next().unwrap_or(&name);
                ids.push(store(state, uid, &parent, base, &mime, data).await?);
            }
            Ok(json_ok(json!({"ok":true,"uploaded":ids})))
        }
        "mkdir" | "rename" | "delete" => {
            let body: Value = serde_json::from_slice(&ctx.json_body().await?).unwrap_or(Value::Null);
            let s = |k: &str| body.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            if action == "mkdir" {
                let parent = Some(s("parentId")).filter(|p| !p.is_empty()).unwrap_or_else(|| "root".into());
                let id = match own(state, uid, &parent).await? {
                    Some((a, r)) => format!("gd_{a}_{}", gapi(state, &a, reqwest::Method::POST, "files", &[], Some(json!({"name":s("name"),"mimeType":FOLDER,"parents":[r]}))).await?["id"].as_str().unwrap_or("")),
                    None => db_insert(state, uid, &parent, &s("name"), FOLDER_MIME, None).await?,
                };
                return Ok(json_ok(json!({"ok":true,"folder":{"id":id,"name":s("name")}})));
            }
            if action == "rename" {
                for (a, r) in parts(state, uid, &s("id")).await? {
                    gapi(state, &a, reqwest::Method::PATCH, &format!("files/{r}"), &[], Some(json!({"name":s("name")}))).await?;
                }
                sqlx::query("UPDATE db_files SET name=$1, modified=now() WHERE id::text=$2 AND user_id=$3::uuid").bind(s("name")).bind(s("id")).bind(uid).execute(&state.pool).await?;
                return Ok(json_ok(json!({"ok":true,"id":s("id")})));
            }
            let ids: Vec<&str> = body["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            for id in &ids {
                for (a, r) in parts(state, uid, id).await? {
                    // Lo de otra persona no se puede tirar: se oculta.
                    let m = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &[("fields", "ownedByMe"), ("supportsAllDrives", "true")], None).await?;
                    if m["ownedByMe"] == false {
                        hide(state, uid, id).await?;
                    } else {
                        gapi(state, &a, reqwest::Method::PATCH, &format!("files/{r}"), &[], Some(json!({"trashed":true}))).await?;
                    }
                }
                sqlx::query(&format!("{TREE}UPDATE db_files SET trashed_at=now() WHERE id IN (SELECT id FROM t) AND trashed_at IS NULL")).bind(*id).bind(uid).execute(&state.pool).await?;
            }
            Ok(json_ok(json!({"ok":true,"trashed":true,"results":ids.iter().map(|i| json!({"id":i,"ok":true})).collect::<Vec<_>>()})))
        }
        "storage-info" => {
            let (mode, db_first) = settings(state, uid).await?;
            let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size),0)::bigint FROM db_files WHERE user_id=$1::uuid AND account_id IS NULL").bind(uid).fetch_one(&state.pool).await?;
            let accounts: Vec<Value> = accounts(state, uid).await?.into_iter().map(|a| json!({"id":a.0,"email":a.1,"used":a.2,"free":a.3})).collect();
            auto_purge(state, uid).await?;
            let extra: String = sqlx::query_scalar("SELECT json_build_object(
                'account', (SELECT coalesce(json_object_agg(id, json_build_object('paused',paused,'reserve',reserve_gb,'alias',alias,'email',email)),'{}') FROM drive_accounts WHERE user_id=$1::uuid),
                'types', (SELECT coalesce(json_agg(json_build_array(k,s)),'[]') FROM (SELECT CASE split_part(mime,'/',1) WHEN 'image' THEN 'Imágenes' WHEN 'video' THEN 'Vídeos' WHEN 'audio' THEN 'Audio' ELSE 'Documentos y otros' END k, sum(size) s FROM db_files WHERE user_id=$1::uuid AND size>0 GROUP BY 1) x),
                'folders', (SELECT coalesce(json_agg(json_build_object('id',id,'name',name,'pin',pin) ORDER BY name),'[]') FROM db_files WHERE user_id=$1::uuid AND trashed_at IS NULL AND mime='application/vnd.google-apps.folder'),
                'purgeDays', coalesce((SELECT purge_days FROM storage_settings WHERE user_id=$1::uuid),0))::text").bind(uid).fetch_one(&state.pool).await?;
            let mut out: Value = serde_json::from_str(&extra).map_err(|_| AppError::Internal)?;
            let app = chat_bytes(state, uid, "").await?;
            let keys: Vec<(String, String)> = sqlx::query_as("SELECT id::text,payload_enc FROM drive_accounts WHERE user_id=$1::uuid").bind(uid).fetch_all(&state.pool).await?;
            for (id, enc) in keys {
                let t = crate::account::google::decrypt_tokens(state.config.token_key.as_deref().unwrap_or(""), &enc).unwrap_or(Value::Null);
                out["account"][id.as_str()]["full"] = json!(t["scope"].as_str().unwrap_or("").split(' ').any(|s| s.ends_with("/auth/drive")));
            }
            out["app"] = json!(app);
            out["drive"] = json!(all_items(state, uid, &format!("trashed=false and 'me' in owners and mimeType!='{FOLDER}'"), "quotaBytesUsed desc").await?);
            let accs: Vec<(String, String)> = sqlx::query_as("SELECT id::text, CASE WHEN alias='' THEN split_part(email,'@',1) ELSE alias END FROM drive_accounts WHERE user_id=$1::uuid ORDER BY created_at").bind(uid).fetch_all(&state.pool).await?;
            let (mut tops, mut shared) = (Vec::new(), Vec::new());
            for (a, account) in accs {
                for f in acc_list(state, &a, &format!("'root' in parents and trashed=false and mimeType='{FOLDER}' and 'me' in owners"), "name").await {
                    tops.push(json!({"name":f["name"],"size":f["size"],"account":account}));
                }
                shared.extend(acc_list(state, &a, "'me' in owners and trashed=false and visibility='anyoneWithLink'", "name").await);
            }
            out["tops"] = json!(tops);
            out["shared"] = json!(shared);
            out["mode"] = json!(mode); out["dbFirst"] = json!(db_first); out["dbUsed"] = json!(used); out["dbQuota"] = json!(DB_QUOTA); out["accounts"] = json!(accounts);
            Ok(json_ok(out))
        }
        "storage-mode" | "storage-remove" => {
            let b: Value = serde_json::from_slice(&ctx.json_body().await?).unwrap_or(Value::Null);
            if action == "storage-mode" {
                sqlx::query("INSERT INTO storage_settings VALUES ($1::uuid,$2,$3) ON CONFLICT (user_id) DO UPDATE SET mode=$2, db_first=$3").bind(uid).bind(b["mode"].as_str().unwrap_or("folder")).bind(b["dbFirst"].as_bool().unwrap_or(true)).execute(&state.pool).await?;
            } else {
                let id = b["id"].as_str().unwrap_or("");
                let fs: Vec<(String, i64)> = sqlx::query_as("SELECT id::text,size FROM db_files WHERE account_id::text=$1 AND user_id=$2::uuid").bind(id).bind(uid).fetch_all(&state.pool).await?;
                for (f, size) in fs {
                    let dest = accounts(state, uid).await?.into_iter().filter(|a| a.0 != id && a.3 >= size).max_by_key(|a| a.3).map(|a| a.0);
                    transfer(state, uid, &f, dest).await?;
                }
                sqlx::query("DELETE FROM drive_accounts WHERE id::text=$1 AND user_id=$2::uuid").bind(id).bind(uid).execute(&state.pool).await?;
            }
            Ok(json_ok(json!({"ok":true})))
        }
        "storage-balance" => {
            if job(uid)["running"] != true {
                set_job(uid, json!({"running":true,"moved":0,"bytes":0}));
                let (state, uid) = (state.clone(), uid.to_string());
                tokio::spawn(async move {
                    let out = balance(&state, &uid).await.unwrap_or_else(|_| json!({"running":false,"moved":0,"error":"No se pudo terminar de ordenar"}));
                    set_job(&uid, out);
                });
            }
            Ok(json_ok(json!({"ok":true})))
        }
        "storage-job" => Ok(json_ok(job(uid))),
        _ => db_extra(state, uid, ctx, action).await,
    }
}

pub async fn access(state: &AppState, acc: &str) -> Result<String, AppError> {
    let fail = || AppError::BadRequest("Error con la cuenta de Drive; vuelve a conectarla".into());
    let cfg = &state.config;
    let enc: String = sqlx::query_scalar("SELECT payload_enc FROM drive_accounts WHERE id::text=$1").bind(acc).fetch_one(&state.pool).await?;
    let saved = crate::account::google::decrypt_tokens(cfg.token_key.as_deref().unwrap_or(""), &enc).ok_or_else(fail)?;
    let cached = TOKENS.lock().ok().and_then(|c| c.get(&enc).filter(|t| t.1.elapsed().as_secs() < 3000).map(|t| t.0.clone()));
    let token = match cached {
        Some(t) => t,
        None => {
    let form = [("client_id", cfg.google_client_id.as_deref().unwrap_or("")), ("client_secret", cfg.google_client_secret.as_deref().unwrap_or("")), ("refresh_token", saved["refresh_token"].as_str().unwrap_or("")), ("grant_type", "refresh_token")];
    let t: Value = state.http.post("https://oauth2.googleapis.com/token").form(&form).send().await.map_err(|_| fail())?.json().await.map_err(|_| fail())?;
            let token = t["access_token"].as_str().ok_or_else(fail)?.to_string();
            if let Ok(mut c) = TOKENS.lock() { c.insert(enc.clone(), (token.clone(), std::time::Instant::now())); }
            token
        }
    };
    Ok(token)
}

async fn remote(state: &AppState, acc: &str, method: reqwest::Method, url: &str, body: Option<(String, Vec<u8>)>) -> Result<Vec<u8>, AppError> {
    let fail = || AppError::BadRequest("Error con la cuenta de Drive; vuelve a conectarla".into());
    let mut req = state.stream_http.request(method, url).bearer_auth(access(state, acc).await?);
    if let Some((ct, b)) = body {
        req = req.header("content-type", ct).body(b);
    }
    let res = req.send().await.map_err(|_| fail())?;
    if matches!(res.status().as_u16(), 403 | 404) {
        return Err(AppError::BadRequest("No tienes permiso para hacer esto: es de otra persona".into()));
    }
    let res = res.error_for_status().map_err(|_| fail())?;
    Ok(res.bytes().await.map_err(|_| fail())?.to_vec())
}

/// (id, email, usado, libre) de cada cuenta, por antigüedad.
async fn accounts(state: &AppState, uid: &str) -> Result<Vec<(String, String, i64, i64)>, AppError> {
    let rows: Vec<(String, String, bool, i32)> = sqlx::query_as("SELECT id::text, CASE WHEN alias='' THEN email ELSE alias END, paused, reserve_gb FROM drive_accounts WHERE user_id=$1::uuid ORDER BY created_at").bind(uid).fetch_all(&state.pool).await?;
    let mut out = Vec::new();
    for (id, email, paused, reserve) in rows {
        // Una cuenta caducada se muestra sin espacio, así no bloquea a las demás.
        let v: Value = match remote(state, &id, reqwest::Method::GET, "https://www.googleapis.com/drive/v3/about?fields=storageQuota", None).await {
            Ok(raw) => serde_json::from_slice(&raw).unwrap_or(Value::Null),
            Err(_) => Value::Null,
        };
        let n = |k: &str| v["storageQuota"][k].as_str().and_then(|s| s.parse::<i64>().ok());
        let used = if v.is_null() { -1 } else { n("usage").unwrap_or(0) };
        // libre = -1: en pausa o sesión caducada, no recibe archivos.
        let free = if v.is_null() || paused { -1 } else { n("limit").map_or(i64::MAX / 2, |l| l - used).saturating_sub((reserve as i64) << 30).max(0) };
        out.push((id, email, used, free));
    }
    Ok(out)
}

async fn settings(state: &AppState, uid: &str) -> Result<(String, bool), AppError> {
    let s: Option<(String, bool)> = sqlx::query_as("SELECT mode,db_first FROM storage_settings WHERE user_id=$1::uuid").bind(uid).fetch_optional(&state.pool).await?;
    Ok(s.unwrap_or_else(|| ("folder".into(), true)))
}

const FOLDER: &str = "application/vnd.google-apps.folder";
async fn put_remote(state: &AppState, acc: &str, name: &str, mime: &str, data: &[u8], parent: &str, lp: bool) -> Result<String, AppError> {
    let b = format!("lp{}", crate::account::google::now_secs());
    let mut meta = json!({"name":name,"mimeType":mime,"parents":[parent]});
    if lp { meta["appProperties"] = json!({"lp":"1"}); }
    let mut body = format!("--{b}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{b}\r\ncontent-type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{b}--").as_bytes());
    let raw = remote(state, acc, reqwest::Method::POST, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", Some((format!("multipart/related; boundary={b}"), body))).await?;
    let v: Value = serde_json::from_slice(&raw).map_err(|_| AppError::Internal)?;
    v["id"].as_str().map(str::to_string).ok_or(AppError::Internal)
}

async fn gapi(state: &AppState, acc: &str, method: reqwest::Method, path: &str, params: &[(&str, &str)], body: Option<Value>) -> Result<Value, AppError> {
    let mut url = reqwest::Url::parse(&format!("https://www.googleapis.com/drive/v3/{path}")).map_err(|_| AppError::Internal)?;
    if !params.is_empty() { url.query_pairs_mut().extend_pairs(params); }
    let raw = remote(state, acc, method, url.as_str(), body.map(|b| ("application/json".into(), b.to_string().into_bytes()))).await?;
    Ok(serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

/// `gd_<cuenta>_<id de Drive>`; solo vale si la cuenta es del usuario.
async fn own(state: &AppState, uid: &str, id: &str) -> Result<Option<(String, String)>, AppError> {
    let id = id.split('.').next().unwrap_or(id);
    let (Some("gd_"), Some(acc), Some(rid)) = (id.get(..3), id.get(3..39), id.get(40..)) else { return Ok(None) };
    if !rid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { return Ok(None) }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM drive_accounts WHERE id::text=$1 AND user_id=$2::uuid").bind(acc).bind(uid).fetch_one(&state.pool).await?;
    Ok((n > 0).then(|| (acc.to_string(), rid.to_string())))
}

fn esc(s: &str) -> String { s.replace('\\', "\\\\").replace('\'', "\\'") }

async fn acc_list(state: &AppState, acc: &str, query: &str, order: &str) -> Vec<Value> {
    let label: String = sqlx::query_scalar("SELECT CASE WHEN alias='' THEN split_part(email,'@',1) ELSE alias END FROM drive_accounts WHERE id::text=$1").bind(acc).fetch_one(&state.pool).await.unwrap_or_default();
    let managed: std::collections::HashSet<String> = sqlx::query_scalar::<_, String>("SELECT remote_id FROM db_files WHERE account_id::text=$1 AND remote_id IS NOT NULL").bind(acc).fetch_all(&state.pool).await.unwrap_or_default().into_iter().collect();
    let mut all: Vec<Value> = Vec::new();
    let mut page = String::new();
    loop {
        let mut p = vec![("q", query), ("orderBy", order), ("pageSize", "1000"), ("supportsAllDrives", "true"), ("includeItemsFromAllDrives", "true"), ("fields", "nextPageToken,files(id,name,mimeType,size,modifiedTime,starred,appProperties,explicitlyTrashed,owners(me,displayName),capabilities(canEdit))")];
        if !page.is_empty() { p.push(("pageToken", page.as_str())); }
        let Ok(v) = gapi(state, acc, reqwest::Method::GET, "files", &p, None).await else { break };
        all.extend(v["files"].as_array().cloned().unwrap_or_default());
        match v["nextPageToken"].as_str() {
            Some(t) if all.len() < 10_000 => page = t.to_string(),
            _ => break,
        }
    }
    let sizes = if all.iter().any(|f| f["mimeType"] == FOLDER) { folder_sizes(state, acc).await } else { Default::default() };
    all.iter().filter(|f| if query.contains("trashed=true") { f["explicitlyTrashed"] != false } else if f["mimeType"] == FOLDER { f["appProperties"]["lp"].is_null() } else { !managed.contains(f["id"].as_str().unwrap_or("")) }).map(|f| {
        json!({"id":format!("gd_{acc}_{}", f["id"].as_str().unwrap_or("")),"name":f["name"],"mime":f["mimeType"],"type":if f["mimeType"] == FOLDER {"folder"} else {"file"},
            "size":f["size"].as_str().and_then(|s| s.parse::<i64>().ok()).unwrap_or_else(|| sizes.get(f["id"].as_str().unwrap_or("")).copied().unwrap_or(0)),"hasSize":true,"starred":f["starred"],"owner":if f["owners"][0]["me"] == false { f["owners"][0]["displayName"].clone() } else if query.starts_with("'root'") && f["name"] == "Launchpad" && f["mimeType"] == FOLDER { json!("Launchpad") } else { json!(label) },"foreign":f["owners"][0]["me"] == false,"canEdit":f["capabilities"]["canEdit"] != false,"modified":f["modifiedTime"],"trashedTime":""})
    }).collect()
}

async fn all_items(state: &AppState, uid: &str, query: &str, order: &str) -> Result<Vec<Value>, AppError> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT id::text FROM drive_accounts WHERE user_id=$1::uuid").bind(uid).fetch_all(&state.pool).await?;
    let mut out = Vec::new();
    for a in ids { out.extend(acc_list(state, &a, query, order).await); }
    let hidden: Vec<String> = sqlx::query_scalar("SELECT file_id FROM hidden_files WHERE user_id=$1::uuid").bind(uid).fetch_all(&state.pool).await?;
    out.retain(|f| !hidden.iter().any(|h| f["id"].as_str() == Some(h.as_str())));
    Ok(out)
}

/// Carpeta `Launchpad/<ruta>` dentro de la cuenta, creándola si falta.
async fn lp_folder(state: &AppState, acc: &str, uid: &str, parent: &str) -> Result<String, AppError> {
    let mut path: Vec<String> = sqlx::query_scalar("WITH RECURSIVE p AS (SELECT name,parent_id,1 d FROM db_files WHERE id::text=$1 AND user_id=$2::uuid UNION ALL SELECT f.name,f.parent_id,p.d+1 FROM db_files f JOIN p ON f.id=p.parent_id) SELECT name FROM p ORDER BY d DESC").bind(parent).bind(uid).fetch_all(&state.pool).await?;
    path.insert(0, "Launchpad".into());
    ensure(state, acc, path, true).await
}

async fn ensure(state: &AppState, acc: &str, path: Vec<String>, lp: bool) -> Result<String, AppError> {
    let mut cur = String::from("root");
    for name in path {
        let q = format!("name='{}' and '{cur}' in parents and mimeType='{FOLDER}' and trashed=false{}", esc(&name), if lp { " and appProperties has { key='lp' and value='1' }" } else { "" });
        let found = gapi(state, acc, reqwest::Method::GET, "files", &[("q", q.as_str())], None).await?;
        cur = match found["files"][0]["id"].as_str() {
            Some(id) => id.to_string(),
            None => {
                let mut meta = json!({"name":name,"mimeType":FOLDER,"parents":[cur]});
                if lp { meta["appProperties"] = json!({"lp":"1"}); }
                gapi(state, acc, reqwest::Method::POST, "files", &[], Some(meta)).await?["id"].as_str().ok_or(AppError::Internal)?.to_string()
            }
        };
    }
    Ok(cur)
}

async fn choose(state: &AppState, uid: &str, parent: &str, mime: &str, size: i64) -> Result<String, AppError> {
    let (mode, _) = settings(state, uid).await?;
    let fit: Vec<_> = accounts(state, uid).await?.into_iter().filter(|a| a.3 >= size).collect();
    let pin: Option<String> = sqlx::query_scalar::<_, Option<String>>("SELECT pin::text FROM db_files WHERE id::text=$1 AND user_id=$2::uuid").bind(parent).bind(uid).fetch_optional(&state.pool).await?.flatten();
    let same: Option<String> = match mode.as_str() {
        "priority" => fit.first().map(|a| a.0.clone()),
        "folder" => sqlx::query_scalar("SELECT account_id::text FROM db_files WHERE user_id=$1::uuid AND account_id IS NOT NULL AND COALESCE(parent_id::text,'root')=$2 LIMIT 1").bind(uid).bind(parent).fetch_optional(&state.pool).await?,
        "type" => sqlx::query_scalar("SELECT account_id::text FROM db_files WHERE user_id=$1::uuid AND account_id IS NOT NULL AND split_part(mime,'/',1)=split_part($2,'/',1) LIMIT 1").bind(uid).bind(mime).fetch_optional(&state.pool).await?,
        _ => None,
    };
    pin.or(same).filter(|s| fit.iter().any(|a| &a.0 == s)).or_else(|| fit.iter().max_by_key(|a| a.3).map(|a| a.0.clone())).ok_or_else(|| AppError::BadRequest("No queda espacio: añade una cuenta en Gestión".into()))
}

pub(crate) async fn store(state: &AppState, uid: &str, parent: &str, name: &str, mime: &str, data: Vec<u8>) -> Result<String, AppError> {
    let ps = parts(state, uid, parent).await?;
    if !ps.is_empty() {
        // Carpeta repartida: el archivo va a la cuenta con más sitio.
        let accs = accounts(state, uid).await?;
        let (a, r) = ps.into_iter().max_by_key(|p| accs.iter().find(|a| a.0 == p.0).map_or(-1, |a| a.3)).ok_or(AppError::Internal)?;
        let rid = put_remote(state, &a, name, mime, &data, &r, false).await?;
        return Ok(format!("gd_{a}_{rid}"));
    }
    let linked: i64 = sqlx::query_scalar("SELECT count(*) FROM drive_accounts WHERE user_id=$1::uuid").bind(uid).fetch_one(&state.pool).await?;
    if linked == 0 {
        return db_insert(state, uid, parent, name, mime, Some(data)).await;
    }
    let size = data.len() as i64;
    let acc = choose(state, uid, parent, mime, size).await?;
    let folder = lp_folder(state, &acc, uid, parent).await?;
    let rid = put_remote(state, &acc, name, mime, &data, &folder, true).await?;
    Ok(sqlx::query_scalar("INSERT INTO db_files (user_id,parent_id,name,mime,size,account_id,remote_id) SELECT $1::uuid, NULLIF($2,'root')::uuid,$3,$4,$5,$6::uuid,$7 WHERE $2='root' OR EXISTS (SELECT 1 FROM db_files WHERE id::text=$2 AND user_id=$1::uuid) RETURNING id::text").bind(uid).bind(parent).bind(name).bind(mime).bind(size).bind(acc).bind(rid).fetch_one(&state.pool).await?)
}

/// Saca de la base de datos los archivos del usuario y los reparte por sus cuentas.
pub async fn organize(state: &AppState, uid: &str) -> Result<(), AppError> {
    // Sin cuentas conectadas no hay a dónde mover nada.
    if accounts(state, uid).await?.is_empty() {
        return Ok(());
    }
    let fs: Vec<(String, String, String, String, i64)> = sqlx::query_as("SELECT id::text,COALESCE(parent_id::text,'root'),name,mime,size FROM db_files WHERE user_id=$1::uuid AND account_id IS NULL AND data IS NOT NULL").bind(uid).fetch_all(&state.pool).await?;
    for (id, parent, name, mime, size) in fs {
        let data: Vec<u8> = sqlx::query_scalar("SELECT data FROM db_files WHERE id::text=$1").bind(id.as_str()).fetch_one(&state.pool).await?;
        let acc = choose(state, uid, &parent, &mime, size).await?;
        let folder = lp_folder(state, &acc, uid, &parent).await?;
        let rid = put_remote(state, &acc, &name, &mime, &data, &folder, true).await?;
        sqlx::query("UPDATE db_files SET account_id=$1::uuid, remote_id=$2, data=NULL WHERE id::text=$3").bind(acc).bind(rid).bind(id).execute(&state.pool).await?;
    }
    Ok(())
}

/// Mueve un archivo a otra cuenta, o a la base de datos si no hay destino y cabe.
async fn transfer(state: &AppState, uid: &str, id: &str, dest: Option<String>) -> Result<(), AppError> {
    let (name, mime, size, acc, rid): (String, String, i64, String, String) = sqlx::query_as("SELECT name,mime,size,account_id::text,remote_id FROM db_files WHERE id::text=$1 AND user_id=$2::uuid").bind(id).bind(uid).fetch_one(&state.pool).await?;
    let url = format!("https://www.googleapis.com/drive/v3/files/{rid}");
    let data = remote(state, &acc, reqwest::Method::GET, &format!("{url}?alt=media"), None).await?;
    let (new_rid, blob) = match &dest {
        Some(d) => {
            let parent: String = sqlx::query_scalar("SELECT COALESCE(parent_id::text,'root') FROM db_files WHERE id::text=$1").bind(id).fetch_one(&state.pool).await?;
            let folder = lp_folder(state, d, uid, &parent).await?;
            (Some(put_remote(state, d, &name, &mime, &data, &folder, true).await?), None)
        }
        None => {
            let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size),0)::bigint FROM db_files WHERE user_id=$1::uuid AND account_id IS NULL").bind(uid).fetch_one(&state.pool).await?;
            if used + size > DB_QUOTA {
                return Err(AppError::BadRequest("No hay espacio para mover los archivos".into()));
            }
            (None, Some(data))
        }
    };
    sqlx::query("UPDATE db_files SET account_id=$1::uuid, remote_id=$2, data=$3 WHERE id::text=$4").bind(dest).bind(new_rid).bind(blob).bind(id).execute(&state.pool).await?;
    remote(state, &acc, reqwest::Method::DELETE, &url, None).await?;
    Ok(())
}

pub async fn is_virtual(state: &AppState, uid: &str) -> Result<bool, AppError> {
    let linked: i64 = sqlx::query_scalar("SELECT count(*) FROM drive_accounts WHERE user_id=$1::uuid").bind(uid).fetch_one(&state.pool).await?;
    Ok(linked > 0 || crate::account::google::valid_access_token(state, uid).await?.is_none())
}

const TREE: &str = "WITH RECURSIVE t AS (SELECT * FROM db_files WHERE id::text=$1 AND user_id=$2::uuid UNION ALL SELECT f.* FROM db_files f JOIN t ON f.parent_id=t.id) ";

async fn items(state: &AppState, uid: &str, cond: &str, arg: &str) -> Result<Vec<Value>, AppError> {
    let sql = format!("SELECT json_build_object('id',id,'name',name,'mime',mime,'type',CASE WHEN mime='application/vnd.google-apps.folder' THEN 'folder' ELSE 'file' END,'size',size,'hasSize',true,'starred',starred,'modified',to_char(modified AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),'trashedTime',coalesce(to_char(trashed_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),''),'iconLink','','owner',CASE WHEN name='Launchpad' AND parent_id IS NULL AND mime='application/vnd.google-apps.folder' THEN 'Launchpad' ELSE COALESCE(CASE WHEN mime='application/vnd.google-apps.folder' THEN (WITH RECURSIVE o AS (SELECT c.id,c.account_id FROM db_files c WHERE c.id=db_files.id UNION ALL SELECT f.id,f.account_id FROM db_files f JOIN o ON f.parent_id=o.id) SELECT string_agg(DISTINCT CASE WHEN a.alias='' THEN split_part(a.email,'@',1) ELSE a.alias END, ', ') FROM o JOIN drive_accounts a ON a.id=o.account_id) ELSE (SELECT CASE WHEN a.alias='' THEN split_part(a.email,'@',1) ELSE a.alias END FROM drive_accounts a WHERE a.id=db_files.account_id) END, CASE WHEN mime='application/vnd.google-apps.folder' AND EXISTS(SELECT 1 FROM drive_accounts d WHERE d.user_id=db_files.user_id) THEN '—' ELSE 'Launchpad' END) END)::text FROM db_files WHERE user_id=$1::uuid AND $2::text IS NOT NULL AND {cond}");
    let rows: Vec<String> = sqlx::query_scalar(&sql).bind(uid).bind(arg).fetch_all(&state.pool).await?;
    Ok(rows.iter().filter_map(|r| serde_json::from_str(r).ok()).collect())
}

async fn purge(state: &AppState, uid: &str, id: &str) -> Result<(), AppError> {
    let rs: Vec<(String, String)> = sqlx::query_as(&format!("{TREE}SELECT account_id::text,remote_id FROM t WHERE account_id IS NOT NULL")).bind(id).bind(uid).fetch_all(&state.pool).await?;
    for (a, r) in rs {
        // Si ya no existe en Drive, no impide borrarlo aquí.
        let _ = remote(state, &a, reqwest::Method::DELETE, &format!("https://www.googleapis.com/drive/v3/files/{r}"), None).await;
    }
    sqlx::query("DELETE FROM db_files WHERE id::text=$1 AND user_id=$2::uuid").bind(id).bind(uid).execute(&state.pool).await?;
    Ok(())
}

async fn auto_purge(state: &AppState, uid: &str) -> Result<(), AppError> {
    let old: Vec<String> = sqlx::query_scalar("SELECT id::text FROM db_files WHERE user_id=$1::uuid AND trashed_at < now() - make_interval(days => (SELECT purge_days FROM storage_settings WHERE user_id=$1::uuid AND purge_days>0))").bind(uid).fetch_all(&state.pool).await?;
    for id in old {
        purge(state, uid, &id).await?;
    }
    Ok(())
}

async fn db_extra(state: &AppState, uid: &str, ctx: &mut Ctx, action: &str) -> Result<Response, AppError> {
    let q = |k: &str| ctx.query.get(k).cloned().unwrap_or_default();
    if ctx.method.as_str() == "GET" {
        let (cond, arg) = match (action, q("scope").as_str()) {
            ("search", "starred") => ("starred AND trashed_at IS NULL ORDER BY name", String::new()),
            ("search", "recent") => ("mime<>'application/vnd.google-apps.folder' AND trashed_at IS NULL ORDER BY modified DESC LIMIT 50", String::new()),
            ("search", "shared") => ("false AND $2=''", String::new()),
            ("search", _) => ("trashed_at IS NULL AND strpos(lower(name),lower($2))>0 ORDER BY name LIMIT 200", q("q")),
            ("large", _) => ("trashed_at IS NULL AND size>0 ORDER BY size DESC LIMIT 50", String::new()),
            // La app pide los metadatos antes de descargar un archivo.
            ("zip", _) => return zip_download(state, uid, &q("ids")).await,
            ("meta", _) => {
                if let Some((a, r)) = own(state, uid, &q("id")).await? {
                    let mut v = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &[("fields", "name,mimeType,size")], None).await?;
                    v["id"] = json!(q("id"));
                    return Ok(json_ok(v));
                }
                if q("id") == "root" {
                    return Ok(json_ok(json!({"id":"root","name":"Mi unidad","parents":[]})));
                }
                let mut v = items(state, uid, "id::text=$2", &q("id")).await?.pop().ok_or_else(|| AppError::BadRequest("El archivo no existe".into()))?;
                v["mimeType"] = v["mime"].clone();
                return Ok(json_ok(v));
            }
            ("trash", _) => {
                auto_purge(state, uid).await?;
                ("trashed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM db_files p WHERE p.id=db_files.parent_id AND p.trashed_at IS NOT NULL) ORDER BY trashed_at DESC", String::new())
            }
            ("folder-size", _) => {
                let ps = parts(state, uid, &q("id")).await?;
                let mut size: i64 = 0;
                if ps.is_empty() {
                    size = sqlx::query_scalar(&format!("{TREE}SELECT COALESCE(SUM(size),0)::bigint FROM t")).bind(q("id")).bind(uid).fetch_one(&state.pool).await?;
                }
                for (a, r) in ps {
                    size += match folder_sizes(state, &a).await.get(&r) {
                        Some(s) => *s,
                        // Las carpetas de otros no salen en el índice: se recorren.
                        None => walk(state, &a, &r).await?.iter().filter_map(|f| f["size"].as_str()?.parse::<i64>().ok()).sum(),
                    };
                }
                return Ok(json_ok(json!({"size":size,"partial":false})));
            }
            ("storage", _) => {
                let used: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size),0)::bigint FROM db_files WHERE user_id=$1::uuid").bind(uid).fetch_one(&state.pool).await?;
                let free: i64 = accounts(state, uid).await?.iter().map(|a| a.3.clamp(0, 1 << 50)).sum();
                return Ok(json_ok(json!({"limit":DB_QUOTA + free,"usage":used,"usageInDrive":used,"usageInTrash":0,"scope":"drive.file"})));
            }
            _ => return Err(AppError::BadRequest("Compartir todavía necesita Drive".into())),
        };
        let mut files = items(state, uid, cond, &arg).await?;
        match (action, q("scope").as_str()) {
            ("search", "starred") => files.extend(all_items(state, uid, "starred=true and trashed=false", "name").await?),
            ("search", "recent") => files.extend(all_items(state, uid, &format!("trashed=false and mimeType!='{FOLDER}'"), "modifiedTime desc").await?.into_iter().take(50)),
            ("search", "shared") => files.extend(all_items(state, uid, "sharedWithMe=true and trashed=false", "folder,name").await?),
            ("search", _) => files.extend(all_items(state, uid, &format!("name contains '{}' and trashed=false", esc(&q("q"))), "name").await?),
            ("trash", _) => {
                files.extend(all_items(state, uid, "trashed=true and 'me' in owners", "modifiedTime desc").await?);
                files.extend(hidden_items(state, uid).await?);
            }
            _ => {}
        }
        return Ok(json_ok(json!({"files":files,"nextPageToken":null,"source":"database"})));
    }
    let b: Value = serde_json::from_slice(&ctx.json_body().await?).unwrap_or(Value::Null);
    let s = |k: &str| b[k].as_str().unwrap_or("").to_string();
    let mut ids: Vec<String> = b["ids"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
    let asked = ids.clone();
    if action == "restore" {
        // Restaurar algo oculto es volver a mostrarlo; no se toca el Drive de su dueño.
        let back: Vec<String> = sqlx::query_scalar("DELETE FROM hidden_files WHERE user_id=$1::uuid AND file_id = ANY($2) RETURNING file_id").bind(uid).bind(&ids).fetch_all(&state.pool).await?;
        ids.retain(|i| !back.contains(i));
    }
    if action == "purge" {
        let others: Vec<String> = sqlx::query_scalar("SELECT file_id FROM hidden_files WHERE user_id=$1::uuid AND file_id = ANY($2)").bind(uid).bind(&ids).fetch_all(&state.pool).await?;
        ids.retain(|i| !others.contains(i));
        if ids.is_empty() && !others.is_empty() {
            return Err(AppError::BadRequest("Es de otra persona: solo se puede restaurar".into()));
        }
    }
    if matches!(action, "move" | "star" | "restore" | "purge") {
        for id in &ids {
            for (a, r) in parts(state, uid, id).await? {
                let path = format!("files/{r}");
                match action {
                    "star" => { gapi(state, &a, reqwest::Method::PATCH, &path, &[], Some(json!({"starred":b["starred"].as_bool().unwrap_or(true)}))).await?; }
                    "restore" => { gapi(state, &a, reqwest::Method::PATCH, &path, &[], Some(json!({"trashed":false,"appProperties":{"lp":null}}))).await?; }
                    "purge" => { gapi(state, &a, reqwest::Method::DELETE, &path, &[], None).await?; }
                    _ => {
                        let dest = if s("folderId") == "root" { vec![(a.clone(), "root".to_string())] } else { parts(state, uid, &s("folderId")).await? };
                        let bad = || AppError::BadRequest("No se puede mover ahí".into());
                        if let Some(t) = dest.iter().find(|t| t.0 == a) {
                            let old = gapi(state, &a, reqwest::Method::GET, &path, &[("fields", "parents")], None).await?;
                            gapi(state, &a, reqwest::Method::PATCH, &path, &[("addParents", t.1.as_str()), ("removeParents", old["parents"][0].as_str().unwrap_or(""))], Some(json!({}))).await?;
                        } else {
                            let t = dest.first().ok_or_else(bad)?;
                            if !relocate(state, &a, &r, &t.0, &t.1).await? { return Err(bad()); }
                        }
                    }
                }
            }
        }
    }
    match action {
        "move" => for id in &ids {
            sqlx::query(&format!("{TREE}UPDATE db_files SET parent_id=NULLIF($3,'root')::uuid WHERE id::text=$1 AND user_id=$2::uuid AND ($3='root' OR EXISTS (SELECT 1 FROM db_files d WHERE d.id::text=$3 AND d.user_id=$2::uuid AND d.mime='application/vnd.google-apps.folder' AND d.id NOT IN (SELECT id FROM t)))")).bind(id.as_str()).bind(uid).bind(s("folderId")).execute(&state.pool).await?;
        },
        "star" => for id in &ids {
            sqlx::query("UPDATE db_files SET starred=$1 WHERE id::text=$2 AND user_id=$3::uuid").bind(b["starred"].as_bool().unwrap_or(true)).bind(id.as_str()).bind(uid).execute(&state.pool).await?;
        },
        "restore" => for id in &ids {
            sqlx::query(&format!("{TREE}UPDATE db_files SET trashed_at=NULL WHERE id IN (SELECT id FROM t) AND trashed_at=(SELECT trashed_at FROM db_files WHERE id::text=$1)")).bind(id.as_str()).bind(uid).execute(&state.pool).await?;
        },
        "purge" | "empty-trash" => {
            if action == "empty-trash" {
                ids = sqlx::query_scalar("SELECT id::text FROM db_files WHERE user_id=$1::uuid AND trashed_at IS NOT NULL").bind(uid).fetch_all(&state.pool).await?;
            }
            for id in &ids {
                purge(state, uid, id).await?;
            }
        }
        "storage-unshare" => for id in &ids {
            for (a, r) in parts(state, uid, id).await? {
                gapi(state, &a, reqwest::Method::DELETE, &format!("files/{r}/permissions/anyoneWithLink"), &[], None).await?;
            }
        },
        "storage-hide" => for id in &ids {
            hide(state, uid, id).await?;
        },
        "storage-unhide" => {
            sqlx::query("DELETE FROM hidden_files WHERE user_id=$1::uuid").bind(uid).execute(&state.pool).await?;
        }
        "storage-update" => match s("kind").as_str() {
            "account" => {
                sqlx::query("UPDATE drive_accounts SET alias=$3, paused=$4, reserve_gb=$5 WHERE id::text=$1 AND user_id=$2::uuid").bind(s("id")).bind(uid).bind(s("alias")).bind(b["paused"].as_bool().unwrap_or(false)).bind(b["reserve"].as_i64().unwrap_or(0).clamp(0, 10000) as i32).execute(&state.pool).await?;
            }
            "purge" => {
                sqlx::query("INSERT INTO storage_settings (user_id,purge_days) VALUES ($1::uuid,$2) ON CONFLICT (user_id) DO UPDATE SET purge_days=$2").bind(uid).bind(b["days"].as_i64().unwrap_or(0).clamp(0, 365) as i32).execute(&state.pool).await?;
            }
            "dedupe" => {
                sqlx::query("UPDATE db_files SET trashed_at=now() WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY name,size ORDER BY modified) n FROM db_files WHERE user_id=$1::uuid AND trashed_at IS NULL AND mime<>'application/vnd.google-apps.folder') x WHERE n>1)").bind(uid).execute(&state.pool).await?;
            }
            "pin" => {
                sqlx::query("UPDATE db_files SET pin=(SELECT id FROM drive_accounts WHERE id::text=$3 AND user_id=$2::uuid) WHERE id::text=$1 AND user_id=$2::uuid").bind(s("id")).bind(uid).bind(s("account")).execute(&state.pool).await?;
                let fs: Vec<String> = sqlx::query_scalar("SELECT f.id::text FROM db_files f JOIN db_files d ON f.parent_id=d.id WHERE d.id::text=$1 AND f.user_id=$2::uuid AND f.account_id IS NOT NULL AND f.account_id<>d.pin").bind(s("id")).bind(uid).fetch_all(&state.pool).await?;
                for f in fs {
                    transfer(state, uid, &f, Some(s("account"))).await?;
                }
            }
            _ => {}
        },
        _ => return Err(AppError::BadRequest("Compartir todavía necesita Drive".into())),
    }
    let results: Vec<Value> = asked.iter().map(|i| json!({"id":i,"ok":true})).collect();
    Ok(json_ok(json!({"ok":true,"results":results})))
}

async fn parts(state: &AppState, uid: &str, id: &str) -> Result<Vec<(String, String)>, AppError> {
    let mut out = Vec::new();
    for p in id.split('.') {
        out.extend(own(state, uid, p).await?);
    }
    Ok(out)
}

/// Contenido de una carpeta repartida: las carpetas del mismo nombre se ven como una.
async fn children(state: &AppState, parts: Vec<(String, String)>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for (a, r) in parts {
        for f in acc_list(state, &a, &format!("'{r}' in parents and trashed=false"), "folder,name").await {
            match out.iter_mut().find(|o| f["type"] == "folder" && o["type"] == "folder" && o["name"] == f["name"]) {
                Some(o) => {
                    let (had, more) = (o["owner"].as_str().unwrap_or("").to_string(), f["owner"].as_str().unwrap_or(""));
                    if had != "Launchpad" && !had.split(", ").any(|n| n == more) { o["owner"] = json!(format!("{had}, {more}")); }
                    o["size"] = json!(o["size"].as_i64().unwrap_or(0) + f["size"].as_i64().unwrap_or(0)); o["id"] = json!(format!("{}.{}", o["id"].as_str().unwrap_or(""), f["id"].as_str().unwrap_or(""))); }
                None => out.push(f),
            }
        }
    }
    out
}

/// Copia a otra cuenta y deja el original en su papelera, oculto (30 días para recuperarlo).
async fn relocate(state: &AppState, src: &str, rid: &str, dst: &str, parent: &str) -> Result<bool, AppError> {
    let path = format!("files/{rid}");
    let m = gapi(state, src, reqwest::Method::GET, &path, &[("fields", "name,mimeType,shared")], None).await?;
    let mime = m["mimeType"].as_str().unwrap_or("");
    // Los documentos de Google y lo compartido no se mueven: se perderían enlaces o formato.
    if mime.is_empty() || mime.starts_with("application/vnd.google-apps.") || m["shared"] == true {
        return Ok(false);
    }
    let data = remote(state, src, reqwest::Method::GET, &format!("https://www.googleapis.com/drive/v3/files/{rid}?alt=media"), None).await?;
    put_remote(state, dst, m["name"].as_str().unwrap_or("archivo"), mime, &data, parent, false).await?;
    gapi(state, src, reqwest::Method::PATCH, &path, &[], Some(json!({"trashed":true}))).await?;
    Ok(true)
}

/// Bytes de los chats de IA, sin contar `except`.
async fn chat_bytes(state: &AppState, uid: &str, except: &str) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar("SELECT COALESCE(SUM(pg_column_size(m.*)),0)::bigint FROM ai_messages m JOIN ai_chats c ON c.id=m.chat_pk WHERE c.user_id=$1::uuid AND c.chat_id<>$2").bind(uid).bind(except).fetch_one(&state.pool).await?)
}

/// Lo que ocupa el usuario en los 50 MB.
pub async fn used_bytes(state: &AppState, uid: &str, except_chat: &str) -> Result<i64, AppError> {
    let files: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(size),0)::bigint FROM db_files WHERE user_id=$1::uuid AND account_id IS NULL").bind(uid).fetch_one(&state.pool).await?;
    Ok(files + chat_bytes(state, uid, except_chat).await?)
}

/// Estado de la tarea de ordenar de cada usuario (se pierde al reiniciar el servidor).
static JOBS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Value>>> = std::sync::LazyLock::new(Default::default);
/// Tokens de acceso ya pedidos: evita renovar en cada llamada a Drive.
static TOKENS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (String, std::time::Instant)>>> = std::sync::LazyLock::new(Default::default);

fn job(uid: &str) -> Value {
    JOBS.lock().ok().and_then(|j| j.get(uid).cloned()).unwrap_or_else(|| json!({"running":false}))
}
fn set_job(uid: &str, v: Value) {
    if let Ok(mut j) = JOBS.lock() { j.insert(uid.to_string(), v); }
}

/// Todas las páginas de una búsqueda. Un fallo se propaga: con datos a medias no se mueve nada.
async fn pages(state: &AppState, acc: &str, query: &str) -> Result<Vec<Value>, AppError> {
    let (mut all, mut page): (Vec<Value>, String) = (Vec::new(), String::new());
    loop {
        let mut p = vec![("q", query), ("pageSize", "1000"), ("fields", "nextPageToken,files(id,name,mimeType,size,md5Checksum,ownedByMe,appProperties,permissions(type,emailAddress))")];
        if !page.is_empty() { p.push(("pageToken", page.as_str())); }
        let v = gapi(state, acc, reqwest::Method::GET, "files", &p, None).await?;
        all.extend(v["files"].as_array().cloned().unwrap_or_default());
        match v["nextPageToken"].as_str() { Some(t) => page = t.to_string(), None => return Ok(all) }
    }
}

/// Todo lo que hay dentro de una carpeta, con los padres antes que los hijos.
async fn walk(state: &AppState, acc: &str, root: &str) -> Result<Vec<Value>, AppError> {
    let (mut out, mut queue) = (Vec::new(), vec![root.to_string()]);
    while let Some(dir) = queue.pop() {
        for mut f in pages(state, acc, &format!("'{dir}' in parents and trashed=false")).await? {
            f["dir"] = json!(dir);
            if f["mimeType"] == FOLDER { queue.push(f["id"].as_str().unwrap_or("").to_string()); }
            out.push(f);
        }
    }
    Ok(out)
}

async fn child_folder(state: &AppState, acc: &str, parent: &str, name: &str, created: &mut Vec<String>) -> Result<String, AppError> {
    let q = format!("name='{}' and '{parent}' in parents and mimeType='{FOLDER}' and trashed=false and 'me' in owners", esc(name));
    if let Some(id) = pages(state, acc, &q).await?.first().and_then(|f| f["id"].as_str().map(str::to_string)) {
        return Ok(id);
    }
    let v = gapi(state, acc, reqwest::Method::POST, "files", &[], Some(json!({"name":name,"mimeType":FOLDER,"parents":[parent]}))).await?;
    let id = v["id"].as_str().ok_or(AppError::Internal)?.to_string();
    created.push(id.clone());
    Ok(id)
}

/// Copia el árbol dentro de Google (sin descargarlo) y comprueba cada archivo.
async fn copy_tree(state: &AppState, dst: &str, name: &str, root: &str, tree: &[Value], created: &mut Vec<String>) -> Result<(), AppError> {
    let mut map = std::collections::HashMap::new();
    let mut have: std::collections::HashMap<String, Vec<Value>> = Default::default();
    map.insert(root.to_string(), child_folder(state, dst, "root", name, created).await?);
    for f in tree {
        let parent = map.get(f["dir"].as_str().unwrap_or("")).cloned().ok_or(AppError::Internal)?;
        let (id, fname) = (f["id"].as_str().unwrap_or(""), f["name"].as_str().unwrap_or(""));
        if f["mimeType"] == FOLDER {
            map.insert(id.to_string(), child_folder(state, dst, &parent, fname, created).await?);
            continue;
        }
        if !have.contains_key(&parent) {
            let list = pages(state, dst, &format!("'{parent}' in parents and trashed=false")).await?;
            have.insert(parent.clone(), list);
        }
        // Si ya está igual en el destino, no se duplica.
        if f["md5Checksum"].is_string() && have[&parent].iter().any(|h| h["name"] == f["name"] && h["md5Checksum"] == f["md5Checksum"]) { continue; }
        let c = gapi(state, dst, reqwest::Method::POST, &format!("files/{id}/copy"), &[("fields", "id,md5Checksum")], Some(json!({"name":fname,"parents":[parent]}))).await?;
        created.push(c["id"].as_str().ok_or(AppError::Internal)?.to_string());
        if f["md5Checksum"].is_string() && c["md5Checksum"] != f["md5Checksum"] { return Err(AppError::Internal); }
    }
    Ok(())
}

/// Lleva una carpeta a otra cuenta; el original solo va a la papelera si todo se ha copiado.
async fn move_folder(state: &AppState, src: &str, dst: &str, dst_email: &str, top: &Value, tree: &[Value]) -> Result<(), AppError> {
    let id = top["id"].as_str().unwrap_or("");
    let had = top["permissions"].as_array().into_iter().flatten().any(|p| p["emailAddress"] == dst_email);
    let perm = gapi(state, src, reqwest::Method::POST, &format!("files/{id}/permissions"), &[("sendNotificationEmail", "false"), ("fields", "id")], Some(json!({"type":"user","role":"reader","emailAddress":dst_email}))).await?;
    let mut created = Vec::new();
    let copied = copy_tree(state, dst, top["name"].as_str().unwrap_or(""), id, tree, &mut created).await;
    if !had {
        let _ = gapi(state, src, reqwest::Method::DELETE, &format!("files/{id}/permissions/{}", perm["id"].as_str().unwrap_or("")), &[], None).await;
    }
    if let Err(e) = copied {
        // Se retiran solo las copias recién hechas.
        for c in created.iter().rev() { let _ = gapi(state, dst, reqwest::Method::DELETE, &format!("files/{c}"), &[], None).await; }
        return Err(e);
    }
    gapi(state, src, reqwest::Method::PATCH, &format!("files/{id}"), &[], Some(json!({"trashed":true}))).await?;
    Ok(())
}

struct Slice { acc: String, size: i64, fixed: bool, top: Value, tree: Vec<Value>, db: Vec<(String, Option<String>)> }

/// Deja cada carpeta de «Mis archivos» entera en una cuenta, repartiendo el peso.
async fn balance(state: &AppState, uid: &str) -> Result<Value, AppError> {
    organize(state, uid).await?;
    let accs: Vec<(String, String)> = sqlx::query_as("SELECT id::text,email FROM drive_accounts WHERE user_id=$1::uuid ORDER BY created_at").bind(uid).fetch_all(&state.pool).await?;
    let free: std::collections::HashMap<String, i64> = accounts(state, uid).await?.into_iter().map(|a| (a.0, a.3)).collect();
    let targets: Vec<&String> = accs.iter().map(|a| &a.0).filter(|a| free.get(*a).copied().unwrap_or(-1) >= 0).collect();
    if targets.len() < 2 {
        return Ok(json!({"running":false,"moved":0,"error":"Hacen falta dos cuentas disponibles"}));
    }
    let mine: Vec<&str> = accs.iter().map(|a| a.1.as_str()).collect();
    let outside = |f: &Value| f["ownedByMe"] == false || f["permissions"].as_array().into_iter().flatten().any(|p| !mine.iter().any(|m| p["emailAddress"] == *m));
    let mut groups: std::collections::BTreeMap<String, Vec<Slice>> = Default::default();
    for (a, _) in &accs {
        for top in pages(state, a, &format!("'root' in parents and trashed=false and mimeType='{FOLDER}' and 'me' in owners")).await? {
            let name = top["name"].as_str().unwrap_or("").to_string();
            // «Launchpad» guarda datos de la app que se buscan por su identificador.
            if name == "Launchpad" || !top["appProperties"]["lp"].is_null() { continue; }
            let tree = walk(state, a, top["id"].as_str().unwrap_or("")).await?;
            let size = tree.iter().filter_map(|f| f["size"].as_str()?.parse::<i64>().ok()).sum();
            let fixed = outside(&top) || tree.iter().any(|f| outside(f));
            groups.entry(name).or_default().push(Slice { acc: a.clone(), size, fixed, top, tree, db: Vec::new() });
        }
    }
    // Carpetas creadas en Launchpad: sus archivos también van juntos.
    let dirs: Vec<(String, String)> = sqlx::query_as("SELECT id::text,name FROM db_files WHERE user_id=$1::uuid AND parent_id IS NULL AND mime=$2 AND trashed_at IS NULL").bind(uid).bind(FOLDER).fetch_all(&state.pool).await?;
    for (id, name) in dirs {
        let fs: Vec<(String, Option<String>, i64)> = sqlx::query_as(&format!("{TREE}SELECT id::text,account_id::text,size FROM t WHERE mime<>'{FOLDER}'")).bind(id).bind(uid).fetch_all(&state.pool).await?;
        let Some(holder) = fs.iter().max_by_key(|f| f.2).and_then(|f| f.1.clone()) else { continue };
        let size = fs.iter().map(|f| f.2).sum();
        let db = fs.into_iter().map(|f| (f.0, f.1)).collect();
        groups.entry(format!("{name}\u{1}")).or_default().push(Slice { acc: holder, size, fixed: false, top: Value::Null, tree: Vec::new(), db });
    }
    let mut load: std::collections::HashMap<String, i64> = targets.iter().map(|a| ((*a).clone(), 0)).collect();
    let (mut free_groups, mut skipped) = (Vec::new(), Vec::new());
    for (name, parts) in groups {
        if parts.iter().any(|p| p.fixed) {
            for p in &parts { if let Some(l) = load.get_mut(&p.acc) { *l += p.size + 1; } }
            skipped.push(name);
        } else {
            free_groups.push((name, parts));
        }
    }
    // De mayor a menor, a la cuenta con menos peso; a igualdad se queda donde está.
    free_groups.sort_by_key(|g| (-g.1.iter().map(|p| p.size).sum::<i64>(), g.0.clone()));
    let mut plan = Vec::new();
    for (name, parts) in free_groups {
        let size: i64 = parts.iter().map(|p| p.size).sum();
        let holder = parts.iter().max_by_key(|p| p.size).map(|p| p.acc.clone()).unwrap_or_default();
        let min = load.values().copied().min().unwrap_or(0);
        let dst = if load.get(&holder) == Some(&min) { holder } else {
            targets.iter().filter(|a| load[a.as_str()] == min && free[a.as_str()] >= size).next().map(|a| (*a).clone()).unwrap_or(holder)
        };
        *load.entry(dst.clone()).or_default() += size + 1;
        for p in parts {
            if p.acc != dst || p.db.iter().any(|f| f.1.as_deref().is_some_and(|a| a != dst)) { plan.push((name.trim_end_matches('\u{1}').to_string(), dst.clone(), p)); }
        }
    }
    let (total, mut moved, mut failed) = (plan.len(), 0, Vec::new());
    for (n, (name, dst, p)) in plan.into_iter().enumerate() {
        set_job(uid, json!({"running":true,"done":n + 1,"total":total,"current":name}));
        let email = accs.iter().find(|a| a.0 == dst).map(|a| a.1.clone()).unwrap_or_default();
        let result = if p.top.is_null() {
            let mut r = Ok(());
            for (f, a) in &p.db {
                if a.as_deref().is_some_and(|a| a != dst) && r.is_ok() { r = transfer(state, uid, f, Some(dst.clone())).await; }
            }
            r
        } else {
            move_folder(state, &p.acc, &dst, &email, &p.top, &p.tree).await
        };
        match result { Ok(()) => moved += 1, Err(_) => failed.push(name) }
    }
    if let Ok(mut c) = SIZES.lock() { c.clear(); }
    let skipped: Vec<&str> = skipped.iter().map(|n| n.trim_end_matches('\u{1}')).collect();
    Ok(json!({"running":false,"moved":moved,"skipped":skipped,"failed":failed}))
}

async fn hide(state: &AppState, uid: &str, id: &str) -> Result<(), AppError> {
    sqlx::query("INSERT INTO hidden_files (user_id,file_id) VALUES ($1::uuid,$2) ON CONFLICT DO NOTHING").bind(uid).bind(id).execute(&state.pool).await?;
    Ok(())
}

/// Cuenta e id de Drive de un archivo, propio de la cuenta (gd_) o subido desde Launchpad.
pub async fn target(state: &AppState, uid: &str, id: &str) -> Result<Option<(String, String)>, AppError> {
    if let Some(t) = own(state, uid, id).await? {
        return Ok(Some(t));
    }
    Ok(sqlx::query_as("SELECT account_id::text,remote_id FROM db_files WHERE id::text=$1 AND user_id=$2::uuid AND account_id IS NOT NULL").bind(id).bind(uid).fetch_optional(&state.pool).await?)
}

pub async fn raw_call(state: &AppState, acc: &str, method: reqwest::Method, url: &str, body: Option<Value>) -> Result<(u16, String), AppError> {
    let mut req = state.stream_http.request(method, url).bearer_auth(access(state, acc).await?);
    if let Some(b) = body {
        req = req.header("content-type", "application/json").body(b.to_string());
    }
    let res = req.send().await.map_err(|_| AppError::Internal)?;
    let code = res.status().as_u16();
    Ok((code, res.text().await.unwrap_or_default()))
}

type Sizes = std::collections::HashMap<String, i64>;
static SIZES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, Sizes)>>> = std::sync::LazyLock::new(Default::default);

/// Tamaño de cada carpeta de la cuenta (Drive no lo da): se suman sus archivos.
async fn folder_sizes(state: &AppState, acc: &str) -> Sizes {
    if let Some(s) = SIZES.lock().ok().and_then(|c| c.get(acc).filter(|e| e.0.elapsed().as_secs() < 120).map(|e| e.1.clone())) {
        return s;
    }
    let (mut all, mut page): (Vec<Value>, String) = (Vec::new(), String::new());
    loop {
        let mut p = vec![("q", "trashed=false"), ("pageSize", "1000"), ("fields", "nextPageToken,files(id,parents,size)")];
        if !page.is_empty() { p.push(("pageToken", page.as_str())); }
        let Ok(v) = gapi(state, acc, reqwest::Method::GET, "files", &p, None).await else { break };
        all.extend(v["files"].as_array().cloned().unwrap_or_default());
        match v["nextPageToken"].as_str() {
            Some(t) if all.len() < 100_000 => page = t.to_string(),
            _ => break,
        }
    }
    let parent: std::collections::HashMap<&str, &str> = all.iter().filter_map(|f| Some((f["id"].as_str()?, f["parents"][0].as_str()?))).collect();
    let mut sizes = Sizes::new();
    for f in &all {
        let Some(size) = f["size"].as_str().and_then(|s| s.parse::<i64>().ok()) else { continue };
        let mut cur = f["id"].as_str().and_then(|i| parent.get(i)).copied();
        for _ in 0..50 {
            let Some(p) = cur else { break };
            *sizes.entry(p.to_string()).or_default() += size;
            cur = parent.get(p).copied();
        }
    }
    if let Ok(mut c) = SIZES.lock() { c.insert(acc.to_string(), (std::time::Instant::now(), sizes.clone())); }
    sizes
}

async fn zip_download(state: &AppState, uid: &str, ids: &str) -> Result<Response, AppError> {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let mut stack: Vec<(String, String)> = ids.split(',').map(|i| (String::new(), i.to_string())).collect();
    let mut total = 0usize;
    while let Some((dir, id)) = stack.pop() {
        let ps = parts(state, uid, &id).await?;
        let (name, data) = if let Some((a, r)) = ps.first().cloned() {
            let m = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &[("fields", "name,mimeType"), ("supportsAllDrives", "true")], None).await?;
            let mut name = m["name"].as_str().unwrap_or("archivo").replace(['/', '\\'], "_");
            let mime = m["mimeType"].as_str().unwrap_or("");
            if mime == FOLDER {
                for k in children(state, ps).await {
                    stack.push((format!("{dir}{name}/"), k["id"].as_str().unwrap_or("").to_string()));
                }
                continue;
            }
            let mut url = format!("https://www.googleapis.com/drive/v3/files/{r}?alt=media&supportsAllDrives=true");
            if mime.starts_with("application/vnd.google-apps.") {
                url = format!("https://www.googleapis.com/drive/v3/files/{r}/export?mimeType=application/pdf");
                name.push_str(".pdf");
            }
            (name, remote(state, &a, reqwest::Method::GET, &url, None).await)
        } else {
            let (name, mime, data, acc, rid): (String, String, Option<Vec<u8>>, Option<String>, Option<String>) = sqlx::query_as("SELECT name,mime,data,account_id::text,remote_id FROM db_files WHERE id::text=$1 AND user_id=$2::uuid").bind(id.as_str()).bind(uid).fetch_one(&state.pool).await?;
            let name = name.replace(['/', '\\'], "_");
            if mime == FOLDER {
                let kids: Vec<String> = sqlx::query_scalar("SELECT id::text FROM db_files WHERE parent_id::text=$1 AND user_id=$2::uuid AND trashed_at IS NULL").bind(id.as_str()).bind(uid).fetch_all(&state.pool).await?;
                stack.extend(kids.into_iter().map(|k| (format!("{dir}{name}/"), k)));
                continue;
            }
            let data = match (acc, rid) {
                (Some(a), Some(r)) => remote(state, &a, reqwest::Method::GET, &format!("https://www.googleapis.com/drive/v3/files/{r}?alt=media"), None).await,
                _ => Ok(data.unwrap_or_default()),
            };
            (name, data)
        };
        // Lo que Drive no deja descargar se anota dentro del ZIP en vez de perderse en silencio.
        let (name, data) = match data {
            Ok(d) => (name, d),
            Err(_) => (format!("{name}.NO-DESCARGADO.txt"), Vec::new()),
        };
        total += data.len();
        if total > 1 << 30 {
            return Err(AppError::BadRequest("El ZIP supera 1 GB: descarga menos a la vez".into()));
        }
        zip.start_file(format!("{dir}{name}"), zip::write::FileOptions::default()).map_err(|_| AppError::Internal)?;
        zip.write_all(&data).map_err(|_| AppError::Internal)?;
    }
    let bytes = zip.finish().map_err(|_| AppError::Internal)?.into_inner();
    Ok(axum::response::IntoResponse::into_response(([("content-type", "application/zip"), ("content-disposition", "attachment; filename=\"launchpad.zip\"")], bytes)))
}

async fn hidden_items(state: &AppState, uid: &str) -> Result<Vec<Value>, AppError> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT file_id FROM hidden_files WHERE user_id=$1::uuid").bind(uid).fetch_all(&state.pool).await?;
    let mut out = Vec::new();
    for id in ids {
        let Some((a, r)) = own(state, uid, &id).await? else { continue };
        let Ok(f) = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &[("fields", "name,mimeType,size,modifiedTime,owners(displayName)"), ("supportsAllDrives", "true")], None).await else { continue };
        out.push(json!({"id":id,"name":f["name"],"mime":f["mimeType"],"type":if f["mimeType"] == FOLDER {"folder"} else {"file"},"size":f["size"].as_str().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0),
            "hasSize":true,"starred":false,"hidden":true,"modified":f["modifiedTime"],"trashedTime":"","owner":f["owners"][0]["displayName"]}));
    }
    Ok(out)
}

fn own_by_launchpad(files: &mut [Value]) {
    for f in files.iter_mut().filter(|f| f["foreign"] != true) { f["owner"] = json!("Launchpad"); }
}

/// ¿La carpeta es «Launchpad» (la de los chats) o está dentro de ella?
async fn in_launchpad(state: &AppState, uid: &str, id: &str) -> Result<bool, AppError> {
    let Some((a, mut cur)) = parts(state, uid, id).await?.into_iter().next() else {
        return Ok(sqlx::query_scalar("WITH RECURSIVE up AS (SELECT name,parent_id FROM db_files WHERE id::text=$1 AND user_id=$2::uuid UNION ALL SELECT f.name,f.parent_id FROM db_files f JOIN up ON f.id=up.parent_id) SELECT EXISTS(SELECT 1 FROM up WHERE parent_id IS NULL AND name='Launchpad')").bind(id).bind(uid).fetch_one(&state.pool).await?);
    };
    let mut below = String::new();
    for _ in 0..20 {
        let v = gapi(state, &a, reqwest::Method::GET, &format!("files/{cur}"), &[("fields", "name,parents")], None).await.unwrap_or(Value::Null);
        let Some(up) = v["parents"][0].as_str() else { break };
        below = v["name"].as_str().unwrap_or("").to_string();
        cur = up.to_string();
    }
    Ok(below == "Launchpad")
}

// ------------------------------------------------------------------ «Archivos» esté donde esté
// La conversión y los adjuntos de la IA trabajan con los mismos IDs que ve «Archivos»: almacenamiento propio
// (db_files) y cuentas de Drive añadidas (gd_…). Lo que no es ninguna de las dos cosas va al Drive de la cuenta.

/// Metadatos con la forma de la API de Drive. `None`: el id no es del almacenamiento propio ni de una cuenta añadida.
pub async fn file_meta(state: &AppState, uid: &str, id: &str) -> Result<Option<Value>, AppError> {
    const FIELDS: &str = "id,name,mimeType,size,parents,trashed,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height,durationMillis)";
    let params = [("fields", FIELDS), ("supportsAllDrives", "true")];
    if let Some((a, r)) = own(state, uid, id).await? {
        let mut m = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &params, None).await?;
        if let Some(p) = m["parents"][0].as_str().map(str::to_string) {
            m["parents"] = json!([format!("gd_{a}_{p}")]);
        }
        m["id"] = json!(id);
        return Ok(Some(m));
    }
    let row: Option<(String, String, i64, String, bool)> = sqlx::query_as("SELECT name,mime,size,COALESCE(parent_id::text,'root'),trashed_at IS NOT NULL FROM db_files WHERE id::text=$1 AND user_id=$2::uuid")
        .bind(id).bind(uid).fetch_optional(&state.pool).await?;
    let Some((name, mime, size, parent, trashed)) = row else { return Ok(None) };
    let mut m = json!({"id":id,"name":name,"mimeType":mime,"size":size.to_string(),"parents":[parent]});
    if trashed {
        m["trashed"] = json!(true);
    }
    // Las dimensiones solo las calcula Drive (archivos repartidos en una cuenta).
    if let Some((a, r)) = target(state, uid, id).await? {
        if let Ok(x) = gapi(state, &a, reqwest::Method::GET, &format!("files/{r}"), &params, None).await {
            for k in ["imageMediaMetadata", "videoMediaMetadata"] {
                if x.get(k).is_some() {
                    m[k] = x[k].clone();
                }
            }
        }
    }
    Ok(Some(m))
}

/// Dónde está el contenido de un archivo.
pub enum Origin {
    Account(String, String),
    Local(Vec<u8>),
}

pub async fn origin(state: &AppState, uid: &str, id: &str) -> Result<Option<Origin>, AppError> {
    if let Some((a, r)) = target(state, uid, id).await? {
        return Ok(Some(Origin::Account(a, r)));
    }
    let data: Option<Option<Vec<u8>>> = sqlx::query_scalar("SELECT data FROM db_files WHERE id::text=$1 AND user_id=$2::uuid")
        .bind(id).bind(uid).fetch_optional(&state.pool).await?;
    Ok(data.map(|d| Origin::Local(d.unwrap_or_default())))
}

/// Contenido completo (o exportado) de un archivo de una cuenta añadida o del almacenamiento propio.
pub async fn read(state: &AppState, uid: &str, id: &str, export_mime: &str) -> Result<Option<Vec<u8>>, AppError> {
    Ok(match origin(state, uid, id).await? {
        None => None,
        Some(Origin::Local(d)) => Some(d),
        Some(Origin::Account(a, r)) => {
            let url = if export_mime.is_empty() {
                format!("https://www.googleapis.com/drive/v3/files/{r}?alt=media&supportsAllDrives=true")
            } else {
                format!("https://www.googleapis.com/drive/v3/files/{r}/export?mimeType={}", rawurlencode(export_mime))
            };
            Some(remote(state, &a, reqwest::Method::GET, &url, None).await?)
        }
    })
}

/// Dónde se guarda un archivo nuevo (mismo reparto que una subida normal, ver `store`).
pub enum Dest {
    Local,
    Account { acc: String, folder: String, managed: bool },
}

pub async fn destination(state: &AppState, uid: &str, parent: &str, mime: &str, size: i64) -> Result<Dest, AppError> {
    let ps = parts(state, uid, parent).await?;
    if !ps.is_empty() {
        let accs = accounts(state, uid).await?;
        let (acc, folder) = ps.into_iter().max_by_key(|p| accs.iter().find(|a| a.0 == p.0).map_or(-1, |a| a.3)).ok_or(AppError::Internal)?;
        return Ok(Dest::Account { acc, folder, managed: false });
    }
    let linked: i64 = sqlx::query_scalar("SELECT count(*) FROM drive_accounts WHERE user_id=$1::uuid").bind(uid).fetch_one(&state.pool).await?;
    if linked == 0 {
        return Ok(Dest::Local);
    }
    let acc = choose(state, uid, parent, mime, size).await?;
    let folder = lp_folder(state, &acc, uid, parent).await?;
    Ok(Dest::Account { acc, folder, managed: true })
}

/// Guarda en el almacenamiento propio (respeta la cuota) y devuelve el id.
pub async fn save_local(state: &AppState, uid: &str, parent: &str, name: &str, mime: &str, data: Vec<u8>) -> Result<String, AppError> {
    db_insert(state, uid, parent, name, mime, Some(data)).await
}

/// Id de «Archivos» de algo ya subido a una cuenta.
pub async fn register(state: &AppState, uid: &str, parent: &str, name: &str, mime: &str, size: i64, acc: &str, rid: &str, managed: bool) -> Result<String, AppError> {
    if !managed {
        return Ok(format!("gd_{acc}_{rid}"));
    }
    Ok(sqlx::query_scalar("INSERT INTO db_files (user_id,parent_id,name,mime,size,account_id,remote_id) SELECT $1::uuid, NULLIF($2,'root')::uuid,$3,$4,$5,$6::uuid,$7 WHERE $2='root' OR EXISTS (SELECT 1 FROM db_files WHERE id::text=$2 AND user_id=$1::uuid) RETURNING id::text")
        .bind(uid).bind(parent).bind(name).bind(mime).bind(size).bind(acc).bind(rid).fetch_one(&state.pool).await?)
}

pub async fn make_folder(state: &AppState, uid: &str, parent: &str, name: &str) -> Result<String, AppError> {
    Ok(match own(state, uid, parent).await? {
        Some((a, r)) => {
            let v = gapi(state, &a, reqwest::Method::POST, "files", &[], Some(json!({"name":name,"mimeType":FOLDER,"parents":[r]}))).await?;
            format!("gd_{a}_{}", v["id"].as_str().ok_or(AppError::Internal)?)
        }
        None => db_insert(state, uid, parent, name, FOLDER_MIME, None).await?,
    })
}

/// Hijos de una carpeta con la forma `{id,name,mimeType,size}`.
pub async fn list_folder(state: &AppState, uid: &str, folder: &str) -> Result<Vec<Value>, AppError> {
    let ps = parts(state, uid, folder).await?;
    let found = if !ps.is_empty() {
        children(state, ps).await
    } else {
        let mut files = items(state, uid, "trashed_at IS NULL AND COALESCE(parent_id::text,'root')=$2 ORDER BY name", folder).await?;
        if folder == "root" {
            let roots: Vec<String> = sqlx::query_scalar("SELECT id::text FROM drive_accounts WHERE user_id=$1::uuid ORDER BY created_at").bind(uid).fetch_all(&state.pool).await?;
            files.extend(children(state, roots.into_iter().map(|a| (a, "root".to_string())).collect()).await);
        }
        files
    };
    Ok(found.iter().map(|f| {
        let mime = f.get("mime").or_else(|| f.get("mimeType")).cloned().unwrap_or(Value::Null);
        json!({"id":f["id"],"name":f["name"],"mimeType":mime,"size":f["size"]})
    }).collect())
}
