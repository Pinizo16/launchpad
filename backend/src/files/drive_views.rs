//! Archivos, bloque C (extensión `_x_drive_views.php` de main): papelera, archivos grandes, almacenamiento,
//! búsqueda con filtros y enlaces para compartir. Se atiende ANTES que `drive::route` (como
//! `lp_ext_dispatch` en PHP); si la acción o el método no son de este módulo, devuelve `None` y sigue el núcleo.
//!
//!   GET  drive/trash         papelera (solo lo enviado a la papelera de forma explícita)
//!   POST drive/restore       { ids }
//!   POST drive/purge         { ids }   borra definitivamente, solo si ya está en la papelera
//!   POST drive/empty-trash   { confirm: true }
//!   GET  drive/large         archivos propios por espacio real (quotaBytesUsed desc)
//!   GET  drive/storage       cuota de Drive y ámbito OAuth
//!   GET  drive/search        nombre/contenido, tipos, fechas, tamaño y ámbito (con pageToken)
//!   GET  drive/share?id=     estado de compartición por enlace
//!   POST drive/share         { id, level: restricted|view|comment|edit, confirmEdit? }
//!
//! Seguridad (igual que en PHP): las consultas de Drive se construyen con una lista blanca (los textos del
//! usuario van escapados; el cliente solo envía claves de tipo, nunca fragmentos de consulta); un cambio de
//! compartición se vuelve a leer de Google y solo se da por bueno si el estado real coincide; límite de uso
//! por usuario (en memoria) en lugar del fichero `driverl.json`.

use std::time::{Duration, Instant};

use axum::response::Response;
use reqwest::Method;
use serde_json::{json, Value};

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google,
    infra::util::{clean_str, is_container, php_bool, safe_http_url, text_of, valid_date},
    AppState,
};

const FIELDS: &str = "id,name,mimeType,modifiedTime,trashedTime,size,quotaBytesUsed,iconLink,webViewLink,parents,explicitlyTrashed,starred";
const API: &str = "https://www.googleapis.com/drive/v3/";
const ACTIONS: [&str; 9] = ["trash", "restore", "purge", "empty-trash", "large", "storage", "search", "share", "star"];
const FOLDER: &str = "application/vnd.google-apps.folder";

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
        body,
    )
}

fn bad(msg: &str) -> AppError {
    AppError::BadRequest(msg.to_string())
}

fn drive_id(v: &str) -> Option<String> {
    if v == "root" {
        return Some(v.to_string());
    }
    ((10..=128).contains(&v.len())
        && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    .then(|| v.to_string())
}

fn need_id(v: Option<&str>) -> Result<String, AppError> {
    match v.and_then(drive_id) {
        Some(id) if id != "root" => Ok(id),
        _ => Err(bad("Identificador de Drive no válido")),
    }
}

/// El token es opaco (Google puede usar `!`, `:`, etc.). Se admite ASCII imprimible sin espacios; al reenviarlo
/// se codifica siempre como parámetro de consulta, así que no hay inyección posible.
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

fn url_with(base: &str, params: &[(&str, String)]) -> Result<String, AppError> {
    reqwest::Url::parse_with_params(base, params)
        .map(|u| u.to_string())
        .map_err(|_| AppError::Internal)
}

fn body_json(b: &axum::body::Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

// ------------------------------------------------------------------ ámbito y límites

/// Nombre corto del ámbito OAuth: drive | drive.file | drive.readonly.
fn scope_name(state: &AppState) -> String {
    state
        .config
        .drive_scope
        .strip_prefix("https://www.googleapis.com/auth/")
        .unwrap_or(&state.config.drive_scope)
        .to_string()
}

fn need_write(state: &AppState) -> Result<(), AppError> {
    if scope_name(state) == "drive.readonly" {
        return Err(err(
            403,
            json!({
                "error": "El acceso a Drive es de solo lectura (scope drive.readonly): no se pueden hacer cambios.",
                "code": "drive_readonly"
            }),
        ));
    }
    Ok(())
}

fn need_rate(state: &AppState, user: &CurrentUser, bucket: &str, limit: u32) -> Result<(), AppError> {
    if state
        .limiter
        .allow(&format!("dv:{bucket}"), &user.id, limit, Duration::from_secs(600))
    {
        Ok(())
    } else {
        Err(err(
            429,
            json!({ "error": "Demasiadas operaciones seguidas. Espera unos minutos.", "code": "rate_limited" }),
        ))
    }
}

/// Traduce un error de la API de Drive a una respuesta con un código estable que el cliente convierte en texto.
fn fail(state: &AppState, code: u16, raw: &str, fallback: &str, share: bool) -> AppError {
    let parsed: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    let msg = drive_error(raw, fallback);
    let reason = parsed
        .pointer("/error/errors/0/reason")
        .and_then(Value::as_str)
        .or_else(|| parsed.pointer("/error/status").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let scope = scope_name(state);
    let r = reason.as_str();

    if code == 401 {
        return err(401, json!({ "error": msg, "code": "drive_auth" }));
    }
    if code == 429 || ["rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded"].contains(&r) {
        let c = if r == "sharingRateLimitExceeded" { "share_rate" } else { "drive_rate" };
        return err(429, json!({ "error": msg, "code": c }));
    }
    if code == 403 || code == 400 {
        if share
            && [
                "shareOutNotPermitted",
                "domainPolicy",
                "publishOutNotPermitted",
                "cannotShareTeamDriveTopFolderWithAnyoneOrDomains",
                "shareInNotPermitted",
            ]
            .contains(&r)
        {
            return err(403, json!({ "error": msg, "code": "share_policy" }));
        }
        if share && r == "invalidSharingRequest" {
            return err(400, json!({ "error": msg, "code": "share_invalid" }));
        }
        if [
            "insufficientPermissions",
            "insufficientScopes",
            "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
            "appNotAuthorizedToFile",
            "insufficientFilePermissions",
            "forbidden",
        ]
        .contains(&r)
            || msg.to_lowercase().contains("insufficient")
        {
            let c = if scope == "drive.file" {
                "drive_permission"
            } else if share {
                "share_forbidden"
            } else {
                "drive_permission"
            };
            return err(403, json!({ "error": msg, "code": c, "scope": scope }));
        }
        if code == 403 {
            let c = if share { "share_forbidden" } else { "drive_permission" };
            return err(403, json!({ "error": msg, "code": c, "scope": scope }));
        }
    }
    if code == 404 {
        return err(404, json!({ "error": msg, "code": "drive_not_found" }));
    }
    if code >= 500 {
        err(502, json!({ "error": msg, "code": "drive_error" }))
    } else {
        err(400, json!({ "error": msg, "code": "drive_bad_request" }))
    }
}

async fn call(
    state: &AppState,
    user: &CurrentUser,
    method: Method,
    url: &str,
    body: Option<Value>,
) -> Result<(u16, String), AppError> {
    // Archivos de una cuenta conectada: se usa el token de esa cuenta.
    if let Some(rest) = url.split("files/").nth(1) {
        let id = rest.split(['/', '?']).next().unwrap_or("");
        if let Some((acc, rid)) = crate::files::drive::target(state, &user.id, id).await? {
            return crate::files::drive::raw_call(state, &acc, method, &url.replacen(id, &rid, 1), body).await;
        }
    }
    google::drive_call(state, &user.id, method, url, body.as_ref()).await
}

/// Elemento de Drive en el formato de `drive/list`, con tamaño real y papelera.
fn file_json(f: &Value) -> Option<Value> {
    let id = f.get("id").and_then(Value::as_str).and_then(drive_id)?;
    if id == "root" {
        return None;
    }
    let is_folder = f.get("mimeType").and_then(Value::as_str) == Some(FOLDER);
    let num = |k: &str| -> Option<i64> {
        f.get(k)
            .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or(v.as_i64()))
    };
    let size = num("size");
    let parent = f
        .get("parents")
        .and_then(|p| p.get(0))
        .and_then(Value::as_str)
        .and_then(drive_id);
    let text = |k: &str, max: usize| text_of(f.get(k), max);
    let kind = if is_folder { "folder" } else { "file" };
    Some(json!({
        "id": id,
        "name": text("name", 255),
        "type": kind,
        "mime": text("mimeType", 120),
        "size": size.unwrap_or(0),
        "hasSize": size.is_some(),
        "quotaBytes": num("quotaBytesUsed"),
        "modified": text("modifiedTime", 40),
        "trashedTime": text("trashedTime", 40),
        "iconLink": safe_http_url(f.get("iconLink"), 2048).unwrap_or_default(),
        "webViewLink": safe_http_url(f.get("webViewLink"), 2048).unwrap_or_default(),
        "parentId": parent,
        "starred": f.get("starred").is_some_and(php_bool),
    }))
}

fn in_page_token(ctx: &Ctx) -> Result<String, AppError> {
    match ctx.query.get("pageToken").filter(|t| !t.is_empty()) {
        None => Ok(String::new()),
        Some(t) if page_token_ok(t) => Ok(t.clone()),
        Some(_) => Err(bad("pageToken no válido")),
    }
}

fn out_page_token(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .filter(|t| page_token_ok(t))
        .map(str::to_string)
}

/// Lista de ids del cuerpo (máx. 100), validados y sin repetir.
fn body_ids(b: &Value) -> Result<Vec<String>, AppError> {
    let mut raw: Vec<Value> = b
        .get("ids")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if raw.is_empty() {
        if let Some(one) = b.get("id").filter(|x| php_bool(x)) {
            raw.push(one.clone());
        }
    }
    if raw.is_empty() {
        return Err(bad("ids requeridos"));
    }
    if raw.len() > 100 {
        return Err(bad("Máximo 100 elementos"));
    }
    let mut out: Vec<String> = Vec::new();
    for r in &raw {
        let id = need_id(r.as_str())?;
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

async fn clear_size_cache(state: &AppState, user: &CurrentUser) {
    let _ = sqlx::query("DELETE FROM folder_size_cache WHERE user_id = $1::uuid")
        .bind(user.id.as_str())
        .execute(&state.pool)
        .await;
}

// ------------------------------------------------------------------ búsqueda (lista blanca)

/// Escapa un literal de la consulta de Drive: primero `\` y después `'`.
fn q_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

/// Tipos permitidos → condiciones de la consulta (se unen con OR). Lista cerrada.
fn type_conds(k: &str) -> Option<Vec<String>> {
    let g = "application/vnd.google-apps.";
    let o = "application/vnd.openxmlformats-officedocument.";
    let eq = |m: String| format!("mimeType = '{m}'");
    Some(match k {
        "folder" => vec![eq(format!("{g}folder"))],
        "document" => vec![
            eq(format!("{g}document")),
            eq(format!("{o}wordprocessingml.document")),
            eq("application/msword".into()),
        ],
        "spreadsheet" => vec![
            eq(format!("{g}spreadsheet")),
            eq(format!("{o}spreadsheetml.sheet")),
            eq("application/vnd.ms-excel".into()),
        ],
        "presentation" => vec![
            eq(format!("{g}presentation")),
            eq(format!("{o}presentationml.presentation")),
            eq("application/vnd.ms-powerpoint".into()),
        ],
        "pdf" => vec![eq("application/pdf".into())],
        "image" => vec!["mimeType contains 'image/'".to_string()],
        "video" => vec!["mimeType contains 'video/'".to_string()],
        "audio" => vec!["mimeType contains 'audio/'".to_string()],
        "archive" => [
            "application/zip",
            "application/x-zip-compressed",
            "application/vnd.rar",
            "application/x-rar-compressed",
            "application/x-7z-compressed",
            "application/gzip",
            "application/x-gzip",
            "application/x-tar",
            "application/x-bzip2",
        ]
        .iter()
        .map(|m| eq((*m).to_string()))
        .collect(),
        _ => return None,
    })
}

/// `YYYY-MM-DD` real con año entre 1990 y 2100.
fn search_date(s: &str) -> bool {
    valid_date(s) && (1990..=2100).contains(&s[0..4].parse::<i32>().unwrap_or(0))
}

/// Día siguiente de una fecha válida (`YYYY-MM-DD`).
fn next_day(s: &str) -> String {
    let y: i32 = s[0..4].parse().unwrap_or(2000);
    let m: u32 = s[5..7].parse().unwrap_or(1);
    let d: u32 = s[8..10].parse().unwrap_or(1);
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let dim = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if leap {
                29
            } else {
                28
            }
        }
    };
    if d < dim {
        format!("{y:04}-{m:02}-{:02}", d + 1)
    } else if m < 12 {
        format!("{y:04}-{:02}-01", m + 1)
    } else {
        format!("{:04}-01-01", y + 1)
    }
}

struct Search {
    q: String,
    size: Option<(Option<i64>, Option<i64>)>,
    has_text: bool,
}

fn bytes_param(v: &str) -> Option<Option<i64>> {
    if v.is_empty() {
        return Some(None);
    }
    (v.len() <= 13 && v.bytes().all(|b| b.is_ascii_digit())).then(|| v.parse::<i64>().ok())
}

/// Valida los filtros y construye la consulta de Drive.
fn build_search(query: &std::collections::HashMap<String, String>) -> Result<Search, String> {
    let get = |k: &str| query.get(k).map_or("", String::as_str);
    let mut parts: Vec<String> = vec!["trashed = false".to_string()];
    // Secciones «Destacados» y «Recientes» (se pintan en la misma tabla que la búsqueda)
    match get("scope") {
        "starred" => parts.push("starred = true".to_string()),
        "recent" => {
            // Decisión: «Recientes» = archivos (no carpetas) ordenados por modifiedTime desc. Las carpetas
            // «cambian» cada vez que se toca su contenido y llenarían la lista de ruido. El `or` va entre
            // paréntesis: sin ellos Drive lo evalúa como (A and B and C) or D y devolvería también papelera y carpetas.
            parts.push(format!("mimeType != '{FOLDER}'"));
            parts.push("('me' in owners or sharedWithMe = true)".to_string());
        }
        _ => {}
    }
    let text = clean_str(get("q"), 100);
    let mode = match get("in") {
        m @ ("name" | "content") => m,
        _ => "both",
    };
    if !text.is_empty() {
        let e = q_escape(&text);
        parts.push(match mode {
            "name" => format!("name contains '{e}'"),
            "content" => format!("fullText contains '{e}'"),
            _ => format!("(name contains '{e}' or fullText contains '{e}')"),
        });
    }

    let mut chosen: Vec<&str> = Vec::new();
    for k in get("types").split(',').map(str::trim).filter(|k| !k.is_empty()) {
        if type_conds(k).is_none() {
            return Err("Tipo de archivo no válido".to_string());
        }
        if !chosen.contains(&k) {
            chosen.push(k);
        }
    }

    let (from, to) = (get("from"), get("to"));
    if (!from.is_empty() && !search_date(from)) || (!to.is_empty() && !search_date(to)) {
        return Err("Fecha no válida (usa AAAA-MM-DD)".to_string());
    }
    if !from.is_empty() && !to.is_empty() && from > to {
        return Err("La fecha inicial es posterior a la final".to_string());
    }
    if !from.is_empty() {
        parts.push(format!("modifiedTime >= '{from}T00:00:00Z'"));
    }
    if !to.is_empty() {
        parts.push(format!("modifiedTime < '{}T00:00:00Z'", next_day(to)));
    }

    let (min, max) = match (bytes_param(get("minSize")), bytes_param(get("maxSize"))) {
        (Some(a), Some(b)) => (a, b),
        _ => return Err("Tamaño no válido".to_string()),
    };
    if let (Some(a), Some(b)) = (min, max) {
        if a > b {
            return Err("El tamaño mínimo es mayor que el máximo".to_string());
        }
    }
    let size = (min.is_some() || max.is_some()).then_some((min, max));
    if size.is_some() {
        if chosen == ["folder"] {
            return Err("Las carpetas no tienen tamaño: quita el filtro de tamaño o el de carpetas".to_string());
        }
        parts.push(format!("mimeType != '{FOLDER}'"));
    }

    if !chosen.is_empty() {
        let conds: Vec<String> = chosen
            .iter()
            .flat_map(|k| type_conds(k).unwrap_or_default())
            .collect();
        parts.push(format!("({})", conds.join(" or ")));
    }

    // Ámbito: carpeta actual (hijos directos; Drive no busca de forma recursiva) o todo Drive
    if get("scope") == "folder" {
        let fid = drive_id(if get("folderId").is_empty() { "root" } else { get("folderId") })
            .ok_or_else(|| "Carpeta no válida".to_string())?;
        parts.push(format!("'{fid}' in parents"));
    }

    // «Destacados» y «Recientes» ya son un criterio por sí mismos
    let fixed_scope = matches!(get("scope"), "starred" | "recent");
    if !fixed_scope && text.is_empty() && chosen.is_empty() && from.is_empty() && to.is_empty() && size.is_none() {
        return Err("Indica al menos un criterio de búsqueda".to_string());
    }
    Ok(Search {
        q: parts.join(" and "),
        size,
        has_text: !text.is_empty(),
    })
}

// ------------------------------------------------------------------ compartir por enlace

fn role_to_level(role: &str) -> &'static str {
    match role {
        "reader" => "view",
        "commenter" => "comment",
        "writer" | "fileOrganizer" | "organizer" => "edit",
        _ => "unknown",
    }
}

fn level_to_role(level: &str) -> &'static str {
    match level {
        "view" => "reader",
        "comment" => "commenter",
        "edit" => "writer",
        _ => "",
    }
}

/// `files/{id}` con permisos. Devuelve (código, datos, cuerpo sin procesar).
async fn share_fetch(
    state: &AppState,
    user: &CurrentUser,
    file_id: &str,
) -> Result<(u16, Option<Value>, String), AppError> {
    let fields = "id,name,mimeType,webViewLink,shared,capabilities/canShare,permissions(id,type,role,allowFileDiscovery)";
    let url = format!(
        "{API}files/{}?supportsAllDrives=true&fields={}",
        crate::files::drive::rawurlencode(file_id),
        crate::files::drive::rawurlencode(fields)
    );
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    let data = (code < 400).then(|| serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null));
    Ok((code, data, raw))
}

struct SharePub {
    level: String,
    discoverable: bool,
    permission_id: String,
    can_share: Option<bool>,
    json: Value,
}

/// Estado público (sin correos ni nombres de otras personas).
fn share_public(d: &Value) -> SharePub {
    let perms = d.get("permissions").and_then(Value::as_array);
    let visible = perms.is_some();
    let mut anyone: Option<&Value> = None;
    let mut people = 0;
    let mut domain = false;
    for p in perms.map(Vec::as_slice).unwrap_or_default() {
        if !is_container(p) {
            continue;
        }
        match p.get("type").and_then(Value::as_str).unwrap_or("") {
            "anyone" if anyone.is_none() => anyone = Some(p),
            "domain" => domain = true,
            "user" | "group" if p.get("role").and_then(Value::as_str) != Some("owner") => people += 1,
            _ => {}
        }
    }
    let level = if let Some(a) = anyone {
        role_to_level(a.get("role").and_then(Value::as_str).unwrap_or("")).to_string()
    } else if !visible {
        "unknown".to_string() // sin permiso para ver la lista: no se puede afirmar que esté restringido
    } else {
        "restricted".to_string()
    };
    let discoverable = anyone
        .and_then(|a| a.get("allowFileDiscovery"))
        .is_some_and(php_bool);
    let permission_id = anyone
        .and_then(|a| a.get("id"))
        .and_then(Value::as_str)
        .filter(|i| (1..=128).contains(&i.len()) && i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
        .unwrap_or("")
        .to_string();
    let can_share = d
        .get("capabilities")
        .and_then(|c| c.get("canShare"))
        .map(php_bool);
    let json = json!({
        "id": d.get("id").and_then(Value::as_str).unwrap_or(""),
        "name": text_of(d.get("name"), 255),
        "webViewLink": safe_http_url(d.get("webViewLink"), 2048).unwrap_or_default(),
        "level": level,
        "discoverable": discoverable,
        "permissionId": permission_id,
        "sharedWithPeople": people,
        "domainAccess": domain,
        "canShare": can_share,
        "permissionsVisible": visible,
    });
    SharePub { level, discoverable, permission_id, can_share, json }
}

// ------------------------------------------------------------------ rutas

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Option<Response>, AppError> {
    let action = segments.get(1).copied().unwrap_or("");
    if !ACTIONS.contains(&action) {
        return Ok(None); // no es de este módulo: sigue el núcleo de Drive
    }
    if !segments.contains(&"share") && crate::files::drive::is_virtual(state, &user.id).await? {
        return Ok(None); // sin Drive: lo sirve el almacenamiento propio
    }
    let method = ctx.method.as_str().to_string();
    let res = match (action, method.as_str()) {
        ("trash", "GET") => trash(state, user, ctx).await?,
        ("restore", "POST") => restore(state, user, ctx).await?,
        ("purge", "POST") => purge(state, user, ctx).await?,
        ("empty-trash", "POST") => empty_trash(state, user, ctx).await?,
        ("large", "GET") => large(state, user, ctx).await?,
        ("storage", "GET") => storage(state, user).await?,
        ("search", "GET") => search(state, user, ctx).await?,
        ("share", "GET") => share_get(state, user, ctx).await?,
        ("share", "POST") => share_set(state, user, ctx).await?,
        ("star", "POST") => star(state, user, ctx).await?,
        _ => return Ok(None),
    };
    Ok(Some(res))
}

async fn trash(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    need_rate(state, user, "view", 120)?;
    let mut params: Vec<(&str, String)> = vec![
        ("q", "trashed = true".to_string()),
        ("pageSize", "100".to_string()),
        ("orderBy", "modifiedTime desc".to_string()),
        ("fields", format!("nextPageToken,files({FIELDS})")),
    ];
    let pt = in_page_token(ctx)?;
    if !pt.is_empty() {
        params.push(("pageToken", pt));
    }
    let url = url_with(&format!("{API}files"), &params)?;
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    if code >= 400 {
        return Err(fail(state, code, &raw, "No se pudo leer la papelera", false));
    }
    let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let mut files = Vec::new();
    for f in data.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
        // Los hijos de una carpeta en la papelera también salen como trashed: solo se muestra lo que el usuario envió
        if f.get("explicitlyTrashed") == Some(&Value::Bool(false)) {
            continue;
        }
        if let Some(o) = file_json(f) {
            files.push(o);
        }
    }
    Ok(json_ok(json!({
        "files": files,
        "nextPageToken": out_page_token(data.get("nextPageToken")),
        "source": "google_drive",
    })))
}

/// Resultado de un elemento de `star`: `ok` solo con 200; si falla lleva el mensaje de Drive (sin datos de terceros).
fn star_item(id: &str, code: u16, raw: &str) -> Value {
    if code == 200 {
        json!({ "id": id, "ok": true, "code": code })
    } else {
        json!({ "id": id, "ok": false, "code": code, "error": drive_error(raw, "No se pudo cambiar el destacado") })
    }
}

/// Destaca o quita la estrella de varios elementos: `{ids:[…], starred:true|false}` (máx. 100, sin repetir).
/// Un fallo en un elemento no aborta el resto: cada uno devuelve su propio resultado. Si se agota el tiempo o la
/// llamada falla a mitad, los que quedan se devuelven como no procesados para que el cliente los revierta.
async fn star(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    need_write(state)?;
    need_rate(state, user, "star", 120)?; // cubeta propia: antes compartía la de papelera (60) y se agotaba al alternar estrellas
    let body = body_json(&ctx.json_body().await?);
    let starred = body.get("starred").map_or(true, php_bool);
    let ids = body_ids(&body)?;
    let deadline = Instant::now() + Duration::from_secs(25);
    let mut results: Vec<Value> = Vec::new();
    let mut stopped = false;
    for id in ids {
        if stopped || Instant::now() >= deadline {
            results.push(json!({ "id": id, "ok": false, "code": 0, "error": "No procesado" }));
            continue;
        }
        let url = format!(
            "{API}files/{}?supportsAllDrives=true&fields=id,starred",
            crate::files::drive::rawurlencode(&id)
        );
        match call(state, user, Method::PATCH, &url, Some(json!({ "starred": starred }))).await {
            Ok((code, raw)) => results.push(star_item(&id, code, &raw)),
            Err(e) if results.is_empty() => return Err(e), // credenciales/Drive caído: error global, nada cambió
            Err(_) => {
                stopped = true;
                results.push(json!({ "id": id, "ok": false, "code": 0, "error": "No procesado" }));
            }
        }
    }
    Ok(json_ok(json!({ "ok": true, "starred": starred, "results": results })))
}

async fn restore(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    need_write(state)?;
    need_rate(state, user, "trashwrite", 60)?;
    let ids = body_ids(&body_json(&ctx.json_body().await?))?;
    let mut results = Vec::new();
    for id in ids {
        let url = format!(
            "{API}files/{}?supportsAllDrives=true&fields=id,trashed",
            crate::files::drive::rawurlencode(&id)
        );
        let (code, _) = call(state, user, Method::PATCH, &url, Some(json!({ "trashed": false }))).await?;
        let ok = code == 200;
        results.push(json!({ "id": id, "ok": ok, "code": code }));
    }
    clear_size_cache(state, user).await;
    Ok(json_ok(json!({ "ok": true, "restored": true, "results": results })))
}

/// Borra definitivamente, y solo lo que ya está en la papelera.
async fn purge(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    need_write(state)?;
    need_rate(state, user, "trashwrite", 60)?;
    let ids = body_ids(&body_json(&ctx.json_body().await?))?;
    let mut results = Vec::new();
    for id in ids {
        let enc = crate::files::drive::rawurlencode(&id);
        let (gc, graw) = call(
            state,
            user,
            Method::GET,
            &format!("{API}files/{enc}?supportsAllDrives=true&fields=id,trashed"),
            None,
        )
        .await?;
        if gc >= 400 {
            let gone = gc == 404;
            results.push(json!({ "id": id, "ok": gone, "code": gc, "gone": gone }));
            continue;
        }
        let g: Value = serde_json::from_str(&graw).unwrap_or(Value::Null);
        if !g.get("trashed").is_some_and(php_bool) {
            results.push(json!({ "id": id, "ok": false, "code": 409, "error": "not_trashed" }));
            continue;
        }
        let (code, _) = call(
            state,
            user,
            Method::DELETE,
            &format!("{API}files/{enc}?supportsAllDrives=true"),
            None,
        )
        .await?;
        // 204 y 200: borrado; 404: ya no existía
        let ok = matches!(code, 200 | 204 | 404);
        results.push(json!({ "id": id, "ok": ok, "code": code }));
    }
    clear_size_cache(state, user).await;
    Ok(json_ok(json!({ "ok": true, "purged": true, "results": results })))
}

async fn empty_trash(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    need_write(state)?;
    need_rate(state, user, "emptytrash", 5)?;
    let b = body_json(&ctx.json_body().await?);
    if b.get("confirm") != Some(&Value::Bool(true)) {
        return Err(err(
            400,
            json!({ "error": "Falta la confirmación", "code": "confirm_required" }),
        ));
    }
    let (code, raw) = call(state, user, Method::DELETE, &format!("{API}files/trash"), None).await?;
    if code >= 400 {
        return Err(fail(state, code, &raw, "No se pudo vaciar la papelera", false));
    }
    clear_size_cache(state, user).await;
    Ok(json_ok(json!({ "ok": true, "emptied": true })))
}

/// Archivos propios por espacio real, de mayor a menor (las carpetas no ocupan espacio por sí mismas).
async fn large(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    need_rate(state, user, "view", 120)?;
    let mut params: Vec<(&str, String)> = vec![
        (
            "q",
            format!("'me' in owners and trashed = false and mimeType != '{FOLDER}'"),
        ),
        ("pageSize", "50".to_string()),
        ("orderBy", "quotaBytesUsed desc".to_string()),
        ("fields", format!("nextPageToken,files({FIELDS})")),
    ];
    let pt = in_page_token(ctx)?;
    if !pt.is_empty() {
        params.push(("pageToken", pt));
    }
    let url = url_with(&format!("{API}files"), &params)?;
    let (code, raw) = call(state, user, Method::GET, &url, None).await?;
    if code >= 400 {
        return Err(fail(state, code, &raw, "No se pudieron leer los archivos", false));
    }
    let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let files: Vec<Value> = data
        .get("files")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(file_json).collect())
        .unwrap_or_default();
    Ok(json_ok(json!({
        "files": files,
        "nextPageToken": out_page_token(data.get("nextPageToken")),
        "source": "google_drive",
    })))
}

async fn storage(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    need_rate(state, user, "view", 120)?;
    let (code, raw) = call(state, user, Method::GET, &format!("{API}about?fields=storageQuota"), None).await?;
    if code >= 400 {
        return Err(fail(state, code, &raw, "No se pudo leer el almacenamiento", false));
    }
    let j: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let q = j.get("storageQuota").cloned().unwrap_or(Value::Null);
    let n = |k: &str| -> Value {
        q.get(k)
            .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or(v.as_i64()))
            .map_or(Value::Null, |x| json!(x))
    };
    Ok(json_ok(json!({
        "limit": n("limit"), // null = sin límite (Workspace con espacio compartido)
        "usage": n("usage"),
        "usageInDrive": n("usageInDrive"),
        "usageInTrash": n("usageInDriveTrash"),
        "scope": scope_name(state),
    })))
}

async fn search(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    need_rate(state, user, "search", 90)?;
    let s = build_search(&ctx.query).map_err(|m| err(400, json!({ "error": m, "code": "bad_filter" })))?;
    let mut page_token = in_page_token(ctx)?;
    let mut matched: Vec<Value> = Vec::new();
    let mut skipped = 0;
    let mut loops = 0;
    let page_size = if s.size.is_some() { "100" } else { "50" };
    let deadline = Instant::now() + Duration::from_secs(10);
    let next: Option<String> = loop {
        let mut params: Vec<(&str, String)> = vec![
            ("q", s.q.clone()),
            ("pageSize", page_size.to_string()),
            ("fields", format!("nextPageToken,files({FIELDS})")),
        ];
        if !s.has_text {
            params.push(("orderBy", "modifiedTime desc".to_string())); // con texto, el orden por relevancia de Drive
        }
        if !page_token.is_empty() {
            params.push(("pageToken", page_token.clone()));
        }
        let url = url_with(&format!("{API}files"), &params)?;
        let (code, raw) = call(state, user, Method::GET, &url, None).await?;
        if code >= 400 {
            return Err(fail(state, code, &raw, "No se pudo buscar en Drive", false));
        }
        let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        for f in data.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            let Some(o) = file_json(f) else {
                continue;
            };
            if let Some((min, max)) = s.size {
                // El tamaño solo se evalúa en archivos que lo tienen; el resto (p. ej. Documentos de Google) no puede
                // cumplir un rango y se descarta, contando cuántos para avisar al usuario.
                if o["hasSize"] != Value::Bool(true) {
                    skipped += 1;
                    continue;
                }
                let sz = o["size"].as_i64().unwrap_or(0);
                if min.is_some_and(|m| sz < m) || max.is_some_and(|m| sz > m) {
                    continue;
                }
            }
            matched.push(o);
        }
        let next = out_page_token(data.get("nextPageToken"));
        page_token = next.clone().unwrap_or_default();
        loops += 1;
        // Con filtro de tamaño una página puede quedar casi vacía: se encadenan hasta llenar o agotar el tiempo
        let again = s.size.is_some() && next.is_some() && matched.len() < 50 && loops < 5 && Instant::now() < deadline;
        if !again {
            break next;
        }
    };
    Ok(json_ok(json!({
        "files": matched,
        "nextPageToken": next,
        "noSizeSkipped": skipped,
        "scope": scope_name(state),
        "source": "google_drive",
    })))
}

async fn share_get(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    need_rate(state, user, "share", 60)?;
    let id = need_id(ctx.query.get("id").map(String::as_str))?;
    let (code, d, raw) = share_fetch(state, user, &id).await?;
    let Some(d) = d else {
        return Err(fail(state, code, &raw, "No se pudo leer el estado de compartición", true));
    };
    Ok(json_ok(json!({ "ok": true, "share": share_public(&d).json })))
}

/// Cambia el nivel de acceso por enlace. Nada se da por hecho: se vuelve a leer de Google y solo se
/// responde ok si el estado real coincide con lo pedido.
async fn share_set(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    need_write(state)?;
    need_rate(state, user, "share", 60)?;
    let b = body_json(&ctx.json_body().await?);
    let id = need_id(b.get("id").and_then(Value::as_str))?;
    let level = b.get("level").and_then(Value::as_str).unwrap_or("").to_string();
    if !["restricted", "view", "comment", "edit"].contains(&level.as_str()) {
        return Err(err(
            400,
            json!({ "error": "Nivel de acceso no válido", "code": "bad_level" }),
        ));
    }
    if level == "edit" && b.get("confirmEdit") != Some(&Value::Bool(true)) {
        return Err(err(
            400,
            json!({ "error": "Falta confirmar el permiso de edición", "code": "edit_confirm_required" }),
        ));
    }
    let (code, d, raw) = share_fetch(state, user, &id).await?;
    let Some(d) = d else {
        return Err(fail(state, code, &raw, "No se pudo leer el estado de compartición", true));
    };
    let cur = share_public(&d);
    if cur.can_share == Some(false) {
        return Err(err(
            403,
            json!({
                "error": "No tienes permiso para cambiar cómo se comparte este archivo.",
                "code": "share_forbidden",
                "share": cur.json
            }),
        ));
    }
    if cur.level == "unknown" {
        return Err(err(
            409,
            json!({
                "error": "No se pueden leer los permisos de este archivo, así que no se puede cambiar su enlace con seguridad.",
                "code": "share_unknown",
                "share": cur.json
            }),
        ));
    }

    let base = format!("{API}files/{}/permissions", crate::files::drive::rawurlencode(&id));
    let pid = cur.permission_id.clone();
    let role = level_to_role(&level);
    let unchanged = cur.level == level && (level == "restricted" || !cur.discoverable);
    if !unchanged {
        let fail_share = |c: u16, r: &str, m: &str| fail(state, c, r, m, true);
        if level == "restricted" {
            // Quita solo el acceso público por enlace; los permisos de personas concretas no se tocan
            let url = format!("{base}/{}?supportsAllDrives=true", crate::files::drive::rawurlencode(&pid));
            let (c2, r2) = call(state, user, Method::DELETE, &url, None).await?;
            if c2 >= 400 && c2 != 404 {
                return Err(fail_share(c2, &r2, "No se pudo dejar de compartir"));
            }
        } else if !pid.is_empty() && !cur.discoverable {
            let url = format!("{base}/{}?supportsAllDrives=true", crate::files::drive::rawurlencode(&pid));
            let (c2, r2) = call(state, user, Method::PATCH, &url, Some(json!({ "role": role }))).await?;
            if c2 >= 400 {
                return Err(fail_share(c2, &r2, "No se pudo cambiar el permiso"));
            }
        } else {
            if !pid.is_empty() {
                // Estaba visible en búsquedas: se recrea con allowFileDiscovery=false
                let url = format!("{base}/{}?supportsAllDrives=true", crate::files::drive::rawurlencode(&pid));
                let (c1, r1) = call(state, user, Method::DELETE, &url, None).await?;
                if c1 >= 400 && c1 != 404 {
                    return Err(fail_share(c1, &r1, "No se pudo cambiar el permiso"));
                }
            }
            let (c2, r2) = call(
                state,
                user,
                Method::POST,
                &format!("{base}?supportsAllDrives=true"),
                Some(json!({ "type": "anyone", "role": role, "allowFileDiscovery": false })),
            )
            .await?;
            if c2 >= 400 {
                return Err(fail_share(c2, &r2, "No se pudo compartir"));
            }
        }
    }

    let (c3, d3, r3) = share_fetch(state, user, &id).await?;
    let Some(d3) = d3 else {
        return Err(fail(state, c3, &r3, "No se pudo comprobar el resultado", true));
    };
    let after = share_public(&d3);
    if after.level != level {
        return Err(err(
            502,
            json!({
                "error": "Google no ha aplicado el cambio. El estado real del archivo es otro.",
                "code": "share_unconfirmed",
                "share": after.json
            }),
        ));
    }
    Ok(json_ok(json!({ "ok": true, "share": after.json })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn destacados_sin_otros_filtros_es_valido() {
        let s = build_search(&q(&[("scope", "starred")])).expect("starred debe ser válido");
        assert_eq!(s.q, "trashed = false and starred = true");
    }

    #[test]
    fn recientes_sin_otros_filtros_es_valido_y_agrupa_el_or() {
        let s = build_search(&q(&[("scope", "recent")])).expect("recent debe ser válido");
        assert!(s.q.contains("('me' in owners or sharedWithMe = true)"), "{}", s.q);
        assert!(s.q.starts_with("trashed = false and "), "{}", s.q);
    }

    #[test]
    fn recientes_nunca_deja_un_or_suelto_al_nivel_superior() {
        let s = build_search(&q(&[("scope", "recent"), ("q", "informe")])).unwrap();
        let mut depth = 0i32;
        let mut it = s.q.chars().peekable();
        let mut in_str = false;
        let mut top_or = false;
        let mut buf = String::new();
        while let Some(c) = it.next() {
            if c == '\'' {
                in_str = !in_str;
            }
            if in_str {
                continue;
            }
            match c {
                '(' => depth += 1,
                ')' => depth -= 1,
                _ => {}
            }
            buf.push(c);
            if depth == 0 && buf.ends_with(" or ") {
                top_or = true;
            }
        }
        assert!(!top_or, "or sin paréntesis en: {}", s.q);
    }

    #[test]
    fn busqueda_sin_criterio_sigue_rechazada() {
        assert!(build_search(&q(&[])).is_err());
        assert!(build_search(&q(&[("scope", "all")])).is_err());
        assert!(build_search(&q(&[("scope", "folder")])).is_err());
    }

    #[test]
    fn page_token_acepta_formato_opaco_de_google() {
        assert!(page_token_ok("~!!~AI9FV7QqXw_1-2=3+4/5.6"));
        assert!(page_token_ok("abc%3D"));
        assert!(!page_token_ok(""));
        assert!(!page_token_ok("con espacio"));
        assert!(!page_token_ok("salto\nlinea"));
        assert!(!page_token_ok(&"a".repeat(2049)));
    }

    #[test]
    fn star_item_ok_y_error_por_elemento() {
        assert_eq!(star_item("a", 200, "{}")["ok"], json!(true));
        let r = star_item("b", 404, r#"{"error":{"code":404,"message":"File not found: b."}}"#);
        assert_eq!(r["ok"], json!(false));
        assert_eq!(r["code"], json!(404));
        assert!(r["error"].as_str().unwrap().contains("File not found"));
        let r = star_item("c", 500, "no es json");
        assert_eq!(r["ok"], json!(false));
        assert!(!r["error"].as_str().unwrap().is_empty());
    }
}
