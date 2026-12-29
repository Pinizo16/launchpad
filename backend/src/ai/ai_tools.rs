//! Herramientas de servidor de la IA (`_ai_tools.php`): `ai/wikidata`, `ai/files` (archivos de la conversación
//! en Drive) y `ai/memory` (memoria global en Drive).
//!
//! Reglas comunes (como en PHP):
//!  - El servidor NO guarda archivos ni memorias: solo hace de proxy hacia Google Drive con el OAuth del usuario.
//!  - El modelo nunca elige IDs de Drive, rutas absolutas ni carpetas raíz: todo se resuelve aquí.
//!  - Respuesta JSON `{ok, text}`, texto plano y corto; plazo de 8 s por operación de Drive.
//!
//! Los bloqueos por usuario son en memoria (un solo proceso). La memoria se escribe con comprobación de
//! versión de Drive: si otra conversación la cambió, se relee y se reaplica la operación.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use axum::{extract::{FromRequest, Multipart}, response::Response};
use reqwest::Method;
use serde_json::{json, Map, Value};
use tokio::sync::OwnedMutexGuard;

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    files::drive::{self, rawurlencode},
    infra::error::AppError,
    account::google,
    infra::util::{clean_text, is_container, php_bool, random_hex, values},
    AppState,
};

const PARENT_NAME: &str = "Launchpad";
const ROOT_NAME: &str = "AI";
const ICONS_NAME: &str = "Link Icons";
const OLD_ROOT_NAME: &str = "Launchpad AI";
const OLD_ICONS_NAME: &str = "iconosaccesos";
const MEMORY_NAME: &str = "memory.json";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const CHAT_QUOTA: i64 = 10_485_760; // 10 MB por carpeta de chat
const READ_MAX: usize = 30_720; // 30 KB al leer
const MEMORY_MAX: usize = 102_400;
const OUT_MAX: usize = 4000;
const WD_OUT_MAX: usize = 2000;
const TOOL_TIMEOUT: u64 = 8;
const MEM_CATS: [&str; 5] = ["preferences", "projects", "knowledge", "instructions", "other"];
const FIELDS: &str = "id,name,mimeType,size,modifiedTime,parents,trashed,appProperties,version";
const API: &str = "https://www.googleapis.com/drive/v3/";

/// Error de herramienta: se devuelve al modelo como `{ok:false, text:"Error: …"}`.
struct TErr(String);

type TRes<T> = Result<T, TErr>;

fn terr<T>(m: impl Into<String>) -> TRes<T> {
    Err(TErr(m.into()))
}

fn drive_id(v: &str) -> Option<String> {
    ((10..=128).contains(&v.len())
        && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    .then(|| v.to_string())
}

/// Corta por bytes sin partir un carácter UTF-8.
fn cut_utf8(s: &str, max: usize) -> &str {
    let mut n = max.min(s.len());
    while n > 0 && !s.is_char_boundary(n) {
        n -= 1;
    }
    &s[..n]
}

fn tool_out(ok: bool, text: &str, max: usize) -> Response {
    let t = if text.len() > max {
        format!("{}\n…[truncated]", cut_utf8(text, max))
    } else {
        text.to_string()
    };
    json_ok(json!({ "ok": ok, "text": t }))
}

fn rate(state: &AppState, user: &CurrentUser, bucket: &str, limit: u32) -> bool {
    state
        .limiter
        .allow(&format!("aitool:{bucket}"), &user.id, limit, Duration::from_secs(60))
}

fn body_json(b: &axum::body::Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

// ------------------------------------------------------------------ bloqueos por usuario

async fn user_lock(uid: &str, name: &str) -> OwnedMutexGuard<()> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let m = LOCKS.get_or_init(Default::default);
    let lock = {
        let mut map = m.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 5000 {
            map.retain(|_, l| Arc::strong_count(l) > 1);
        }
        map.entry(format!("{uid}|{name}")).or_default().clone()
    };
    lock.lock_owned().await
}

// ------------------------------------------------------------------ plazo y acceso a Drive

struct Deadline(Instant);

impl Deadline {
    fn new(secs: u64) -> Self {
        Self(Instant::now() + Duration::from_secs(secs))
    }
    fn left(&self) -> TRes<u64> {
        let left = self.0.saturating_duration_since(Instant::now());
        if left.as_secs_f64() <= 0.4 {
            return terr("Timed out (8 s). The result is unknown: check the current state before repeating a write.");
        }
        Ok(left.as_secs_f64().ceil().max(1.0) as u64)
    }
}

struct Dv<'a> {
    state: &'a AppState,
    uid: &'a str,
    dl: Deadline,
}

enum Body {
    None,
    Json(Value),
    Raw(Vec<u8>, String),
}

impl<'a> Dv<'a> {
    fn new(state: &'a AppState, uid: &'a str) -> Self {
        Self { state, uid, dl: Deadline::new(TOOL_TIMEOUT) }
    }

    async fn send(
        &self,
        method: &Method,
        url: &str,
        token: &str,
        body: &Body,
        extra: &[(&str, String)],
    ) -> TRes<(u16, String)> {
        let mut rb = self
            .state
            .http
            .request(method.clone(), url)
            .bearer_auth(token)
            .timeout(Duration::from_secs(self.dl.left()?));
        for (k, v) in extra {
            rb = rb.header(*k, v.as_str());
        }
        match body {
            Body::None => {}
            Body::Json(j) => {
                rb = rb
                    .header(reqwest::header::CONTENT_TYPE, "application/json; charset=UTF-8")
                    .body(j.to_string());
            }
            Body::Raw(b, ct) => {
                rb = rb.header(reqwest::header::CONTENT_TYPE, ct.as_str()).body(b.clone());
            }
        }
        match rb.send().await {
            Ok(r) => {
                let code = r.status().as_u16();
                match r.text().await {
                    Ok(t) => Ok((code, t)),
                    Err(_) => terr("Google Drive did not answer in time. The result is unknown: check the current state before repeating a write."),
                }
            }
            Err(_) => terr("Google Drive did not answer in time. The result is unknown: check the current state before repeating a write."),
        }
    }

    /// Llamada cruda a Drive; renueva el token una vez ante un 401.
    async fn raw(&self, method: Method, url: &str, body: Body, extra: &[(&str, String)]) -> TRes<(u16, String)> {
        let token = match google::valid_access_token(self.state, self.uid).await {
            Ok(Some(t)) => t,
            _ => return terr("Google Drive is not connected. Sign in with Google again."),
        };
        let (mut code, mut text) = self.send(&method, url, &token, &body, extra).await?;
        if code == 401 {
            match google::refresh_access_token(self.state, self.uid, false).await {
                Ok(Some(t)) => {
                    let again = self.send(&method, url, &t, &body, extra).await?;
                    code = again.0;
                    text = again.1;
                }
                _ => return terr("Google Drive authorization expired. Sign in with Google again."),
            }
        }
        Ok((code, text))
    }

    fn fail<T>(code: u16, body: &str) -> TRes<T> {
        match code {
            403 => terr("Google Drive denied the operation (missing permission or quota). Reconnect Google with Drive access."),
            404 => terr("Not found in Google Drive."),
            429 => terr("Google Drive rate limit reached. Try again shortly."),
            _ => {
                let m = serde_json::from_str::<Value>(body)
                    .ok()
                    .and_then(|v| v.get("error")?.get("message")?.as_str().map(|s| s.chars().take(160).collect::<String>()))
                    .unwrap_or_else(|| format!("HTTP {code}"));
                terr(format!("Google Drive error: {m}"))
            }
        }
    }

    async fn json(&self, method: Method, url: &str, body: Option<Value>) -> TRes<Value> {
        let b = body.map_or(Body::None, Body::Json);
        let (code, text) = self.raw(method, url, b, &[]).await?;
        if code >= 400 {
            return Self::fail(code, &text);
        }
        Ok(serde_json::from_str::<Value>(&text)
            .ok()
            .filter(is_container)
            .unwrap_or_else(|| json!({})))
    }

    async fn find(&self, parent: &str, name: &str, folder: bool, prop: Option<(&str, &str)>) -> TRes<Option<Value>> {
        let mut q = format!("name = '{}' and '{parent}' in parents and trashed = false", q_esc(name));
        if folder {
            q.push_str(&format!(" and mimeType = '{FOLDER_MIME}'"));
        }
        if let Some((k, v)) = prop {
            q.push_str(&format!(" and appProperties has {{ key='{k}' and value='{}' }}", q_esc(v)));
        }
        let url = reqwest::Url::parse_with_params(
            &format!("{API}files"),
            &[
                ("q", q),
                ("pageSize", "5".to_string()),
                ("fields", format!("files({FIELDS})")),
                ("orderBy", "createdTime".to_string()),
            ],
        )
        .map_err(|_| TErr("Internal error".into()))?
        .to_string();
        let d = self.json(Method::GET, &url, None).await?;
        Ok(d.get("files").and_then(|f| f.get(0)).filter(|f| is_container(f)).cloned())
    }

    async fn mkfolder(&self, parent: &str, name: &str, props: Option<(&str, &str)>) -> TRes<Value> {
        let mut meta = json!({ "name": name, "mimeType": FOLDER_MIME, "parents": [parent] });
        if let Some((k, v)) = props {
            meta["appProperties"] = json!({ k: v });
        }
        let f = self
            .json(Method::POST, &format!("{API}files?fields={}", rawurlencode(FIELDS)), Some(meta))
            .await?;
        if f.get("id").is_none() {
            return terr("Could not create the folder in Google Drive.");
        }
        Ok(f)
    }

    /// Carpeta guardada y todavía viva (no en la papelera), con sus datos; `None` si no existe.
    async fn folder_check(&self, id: &str) -> TRes<Option<Value>> {
        if id.is_empty() || drive_id(id).is_none() {
            return Ok(None);
        }
        let (code, body) = self
            .raw(
                Method::GET,
                &format!("{API}files/{id}?fields=id,name,trashed,mimeType,parents"),
                Body::None,
                &[],
            )
            .await?;
        let f: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        if code < 400
            && is_container(&f)
            && !f.get("trashed").is_some_and(php_bool)
            && f.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME)
        {
            return Ok(Some(f));
        }
        if code >= 400 && code != 404 {
            return Self::fail(code, &body);
        }
        Ok(None)
    }

    /// Mueve una carpeta existente dentro de `parent` y le pone `name` (mismo contenido y mismos IDs).
    async fn adopt(&self, f: &Value, parent: &str, name: &str) -> TRes<()> {
        let cur: Vec<String> = f
            .get("parents")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|p| p.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let mv = !cur.iter().any(|p| p == parent);
        let rn = f.get("name").and_then(Value::as_str) != Some(name);
        if !mv && !rn {
            return Ok(());
        }
        let id = f.get("id").and_then(Value::as_str).unwrap_or("");
        let mut url = format!("{API}files/{id}?fields=id");
        if mv {
            url.push_str(&format!("&addParents={}", rawurlencode(parent)));
            let remove: Vec<&str> = cur.iter().map(String::as_str).filter(|p| *p != parent).collect();
            if !remove.is_empty() {
                url.push_str(&format!("&removeParents={}", rawurlencode(&remove.join(","))));
            }
        }
        self.json(Method::PATCH, &url, Some(if rn { json!({ "name": name }) } else { json!({}) }))
            .await?;
        Ok(())
    }
}

/// Escapa un literal de la consulta de Drive.
fn q_esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}

fn sql_err(e: sqlx::Error) -> TErr {
    tracing::error!(error = %e, "error de base de datos en una herramienta de IA");
    TErr("the operation failed.".into())
}

// ------------------------------------------------------------------ estado de carpetas

#[derive(Default, Clone)]
struct DState {
    parent: String,
    root: String,
    chats: String,
    memory: String,
    icons: String,
}

async fn load_state(state: &AppState, uid: &str) -> TRes<DState> {
    let row = sqlx::query_as::<_, (String, String, String, String, String)>(
        "SELECT parent_id, root_id, chats_id, memory_id, icons_id FROM ai_drive_state WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(sql_err)?;
    Ok(row.map_or_else(DState::default, |(parent, root, chats, memory, icons)| DState {
        parent, root, chats, memory, icons,
    }))
}

/// Guarda una columna del estado (lista blanca de nombres).
async fn set_state(state: &AppState, uid: &str, col: &str, val: &str) -> TRes<()> {
    let col = match col {
        "parent_id" | "root_id" | "chats_id" | "memory_id" | "icons_id" => col,
        _ => return terr("invalid state column"),
    };
    sqlx::query(&format!(
        "INSERT INTO ai_drive_state (user_id, {col}) VALUES ($1::uuid, $2) \
         ON CONFLICT (user_id) DO UPDATE SET {col} = EXCLUDED.{col}"
    ))
    .bind(uid)
    .bind(val)
    .execute(&state.pool)
    .await
    .map_err(sql_err)?;
    Ok(())
}

/// Carpeta «Launchpad» (raíz de Drive; contiene «AI» y «Link Icons»).
async fn parent_folder(dv: &Dv<'_>, create: bool) -> TRes<Option<String>> {
    let s = load_state(dv.state, dv.uid).await?;
    if dv.folder_check(&s.parent).await?.is_some() {
        return Ok(Some(s.parent));
    }
    let _g = user_lock(dv.uid, "ai-drive").await;
    let f = match dv.find("root", PARENT_NAME, true, None).await? {
        Some(f) => f,
        None => {
            if !create {
                return Ok(None);
            }
            dv.mkfolder("root", PARENT_NAME, None).await?
        }
    };
    let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    set_state(dv.state, dv.uid, "parent_id", &id).await?;
    Ok(Some(id))
}

/// Carpeta «Launchpad/AI». Si existe la antigua «Launchpad AI» (raíz de Drive) se mueve y se renombra.
async fn root_folder(dv: &Dv<'_>, create: bool) -> TRes<Option<String>> {
    let Some(parent) = parent_folder(dv, create).await? else {
        return Ok(None);
    };
    let s = load_state(dv.state, dv.uid).await?;
    if let Some(f) = dv.folder_check(&s.root).await? {
        let in_parent = f
            .get("parents")
            .and_then(Value::as_array)
            .is_some_and(|a| a.iter().any(|p| p.as_str() == Some(parent.as_str())));
        if f.get("name").and_then(Value::as_str) == Some(ROOT_NAME) && in_parent {
            return Ok(Some(s.root));
        }
        let _g = user_lock(dv.uid, "ai-drive").await;
        dv.adopt(&f, &parent, ROOT_NAME).await?;
        return Ok(Some(s.root));
    }
    let _g = user_lock(dv.uid, "ai-drive").await;
    let mut f = dv.find(&parent, ROOT_NAME, true, None).await?;
    if f.is_none() {
        if let Some(old) = dv.find("root", OLD_ROOT_NAME, true, None).await? {
            dv.adopt(&old, &parent, ROOT_NAME).await?;
            f = Some(old);
        }
    }
    let f = match f {
        Some(f) => f,
        None => {
            if !create {
                return Ok(None);
            }
            dv.mkfolder(&parent, ROOT_NAME, None).await?
        }
    };
    let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let cur = load_state(dv.state, dv.uid).await?;
    if cur.root != id {
        // otra carpeta raíz: lo asociado a la anterior ya no vale
        sqlx::query("UPDATE ai_drive_state SET chats_id = '', memory_id = '' WHERE user_id = $1::uuid")
            .bind(dv.uid)
            .execute(&dv.state.pool)
            .await
            .map_err(sql_err)?;
        sqlx::query("DELETE FROM ai_chat_folders WHERE user_id = $1::uuid")
            .bind(dv.uid)
            .execute(&dv.state.pool)
            .await
            .map_err(sql_err)?;
    }
    set_state(dv.state, dv.uid, "root_id", &id).await?;
    Ok(Some(id))
}

async fn chats_folder(dv: &Dv<'_>) -> TRes<String> {
    let Some(root) = root_folder(dv, true).await? else {
        return terr("Could not create the AI folder in Google Drive.");
    };
    let s = load_state(dv.state, dv.uid).await?;
    if !s.chats.is_empty() && drive_id(&s.chats).is_some() {
        return Ok(s.chats);
    }
    let _g = user_lock(dv.uid, "ai-drive").await;
    let f = match dv.find(&root, "chats", true, None).await? {
        Some(f) => f,
        None => dv.mkfolder(&root, "chats", None).await?,
    };
    let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    set_state(dv.state, dv.uid, "chats_id", &id).await?;
    Ok(id)
}

/// Nombre de carpeta a partir del título: letras, números y `._+-`, máx. 50 caracteres.
fn slug(t: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for c in t.trim().chars() {
        if c.is_alphanumeric() || matches!(c, '.' | '_' | '+' | '-') {
            out.push(c);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches(|c| matches!(c, '-' | '.' | '_')).chars().take(50).collect()
}

/// Carpeta del chat actual: (id, nombre). La asociación chat ↔ carpeta es estable (`appProperties.lp_chat`).
async fn chat_folder(dv: &Dv<'_>, chat_id: &str, hint: &str) -> TRes<(String, String)> {
    let chats = chats_folder(dv).await?;
    let stored = sqlx::query_scalar::<_, String>(
        "SELECT folder_id FROM ai_chat_folders WHERE user_id = $1::uuid AND chat_id = $2",
    )
    .bind(dv.uid)
    .bind(chat_id)
    .fetch_optional(&dv.state.pool)
    .await
    .map_err(sql_err)?;
    if let Some(fid) = stored.filter(|f| drive_id(f).is_some()) {
        let (code, body) = dv
            .raw(
                Method::GET,
                &format!("{API}files/{fid}?fields={}", rawurlencode("id,name,trashed,parents,appProperties")),
                Body::None,
                &[],
            )
            .await?;
        let f: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        if code < 400
            && is_container(&f)
            && !f.get("trashed").is_some_and(php_bool)
            && f.get("parents").and_then(Value::as_array).is_some_and(|a| a.iter().any(|p| p.as_str() == Some(chats.as_str())))
            && f.pointer("/appProperties/lp_chat").and_then(Value::as_str) == Some(chat_id)
        {
            let mut name = f.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            // La carpeta sigue al nombre del chat (salvo que ya lo use otra)
            let want = slug(&chat_title(dv, chat_id).await?);
            if !want.is_empty() && name != want && !name.starts_with(&format!("{want}-")) && dv.find(&chats, &want, true, None).await?.is_none() {
                dv.json(Method::PATCH, &format!("{API}files/{fid}?fields=id"), Some(json!({ "name": want }))).await?;
                name = want;
            }
            return Ok((fid, name));
        }
        if code >= 400 && code != 404 {
            return Self_fail(code, &body);
        }
    }
    let _g = user_lock(dv.uid, "ai-drive").await;
    let mut f = dv.find(&chats, "", true, Some(("lp_chat", chat_id))).await.ok().flatten();
    // La búsqueda por propiedad no lleva nombre: se hace con una consulta propia
    if f.is_none() {
        let q = format!(
            "'{chats}' in parents and trashed = false and appProperties has {{ key='lp_chat' and value='{}' }}",
            q_esc(chat_id)
        );
        let url = reqwest::Url::parse_with_params(
            &format!("{API}files"),
            &[("q", q), ("pageSize", "1".to_string()), ("fields", format!("files({FIELDS})"))],
        )
        .map_err(|_| TErr("Internal error".into()))?
        .to_string();
        let d = dv.json(Method::GET, &url, None).await?;
        f = d.get("files").and_then(|a| a.get(0)).filter(|x| is_container(x)).cloned();
    }
    let f = match f {
        Some(f) => f,
        None => {
            let mut title = chat_title(dv, chat_id).await?;
            if title.is_empty() {
                title = hint.to_string(); // chat aún sin guardar
            }
            let mut name = slug(&title);
            if name.is_empty() {
                name = chat_id.to_string();
            }
            if dv.find(&chats, &name, true, None).await?.is_some() {
                use sha2::{Digest, Sha256};
                let h: String = Sha256::digest(chat_id.as_bytes()).iter().take(3).map(|b| format!("{b:02x}")).collect();
                name = format!("{name}-{h}");
            }
            dv.mkfolder(&chats, &name, Some(("lp_chat", chat_id))).await?
        }
    };
    let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let name = f.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    sqlx::query(
        "INSERT INTO ai_chat_folders (user_id, chat_id, folder_id) VALUES ($1::uuid, $2, $3) \
         ON CONFLICT (user_id, chat_id) DO UPDATE SET folder_id = EXCLUDED.folder_id",
    )
    .bind(dv.uid)
    .bind(chat_id)
    .bind(id.as_str())
    .execute(&dv.state.pool)
    .await
    .map_err(sql_err)?;
    // Acotado: máx. 800 asociaciones (se conservan las 400 más recientes)
    let _ = sqlx::query(
        "DELETE FROM ai_chat_folders WHERE user_id = $1::uuid AND (SELECT count(*) FROM ai_chat_folders WHERE user_id = $1::uuid) > 800 \
           AND chat_id NOT IN (SELECT chat_id FROM ai_chat_folders WHERE user_id = $1::uuid ORDER BY created_at DESC LIMIT 400)",
    )
    .bind(dv.uid)
    .execute(&dv.state.pool)
    .await;
    Ok((id, name))
}

#[allow(non_snake_case)]
fn Self_fail<T>(code: u16, body: &str) -> TRes<T> {
    Dv::fail(code, body)
}

// ------------------------------------------------------------------ files

/// Ruta relativa segura → segmentos.
fn fs_path(p: Option<&Value>, allow_empty: bool) -> TRes<Vec<String>> {
    let p = match p {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) => s.trim(),
        Some(_) => return terr("Invalid path: must be a string."),
    };
    if p.is_empty() || p == "." || p == "./" {
        return if allow_empty { Ok(Vec::new()) } else { terr("Invalid path: a path is required.") };
    }
    if p.len() > 300 || p.chars().any(|c| c <= '\u{1F}' || c == '\u{7F}' || c == '\\') {
        return terr("Invalid path: forbidden characters.");
    }
    let bytes = p.as_bytes();
    if p.starts_with('/') || p.starts_with('~') || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':') {
        return terr("Invalid path: absolute paths are not allowed.");
    }
    let p = p.trim_end_matches('/');
    let seg: Vec<&str> = p.split('/').collect();
    if seg.len() > 8 {
        return terr("Invalid path: too deep (max 8 levels).");
    }
    let mut out = Vec::new();
    for (i, s) in seg.iter().enumerate() {
        if s.is_empty() || *s == "." || *s == ".." {
            if *s == "." && i == 0 && seg.len() > 1 {
                continue;
            }
            return terr(format!("Invalid path: \"{s}\" is not allowed."));
        }
        if s.len() > 100 || s.chars().any(|c| "<>:\"|?*".contains(c)) {
            return terr(format!(
                "Invalid path: unsupported characters in \"{}\".",
                s.chars().take(30).collect::<String>()
            ));
        }
        out.push(s.to_string());
    }
    Ok(out)
}

fn is_folder(f: &Value) -> bool {
    f.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME)
}

fn fid(f: &Value) -> String {
    f.get("id").and_then(Value::as_str).unwrap_or("").to_string()
}

fn fsize(f: &Value) -> i64 {
    f.get("size")
        .and_then(|s| s.as_str().and_then(|x| x.parse::<i64>().ok()).or(s.as_i64()))
        .unwrap_or(0)
}

/// Resuelve (o crea) los directorios padre. Devuelve (id del padre, último segmento).
async fn fs_locate(dv: &Dv<'_>, root: &str, seg: &[String], create: bool) -> TRes<Option<(String, String)>> {
    let mut parent = root.to_string();
    for s in &seg[..seg.len() - 1] {
        let f = dv.find(&parent, s, false, None).await?;
        let f = match f {
            Some(f) if !is_folder(&f) => return terr(format!("\"{s}\" is a file, not a directory.")),
            Some(f) => f,
            None => {
                if !create {
                    return Ok(None);
                }
                dv.mkfolder(&parent, s, None).await?
            }
        };
        parent = fid(&f);
    }
    Ok(Some((parent, seg[seg.len() - 1].clone())))
}

async fn fs_entry(dv: &Dv<'_>, root: &str, seg: &[String]) -> TRes<Option<Value>> {
    if seg.is_empty() {
        return Ok(Some(json!({ "id": root, "mimeType": FOLDER_MIME, "name": "", "size": 0 })));
    }
    let Some((parent, name)) = fs_locate(dv, root, seg, false).await? else {
        return Ok(None);
    };
    dv.find(&parent, &name, false, None).await
}

async fn fs_usage(dv: &Dv<'_>, root: &str) -> TRes<i64> {
    let mut total = 0i64;
    let mut queue: std::collections::VecDeque<String> = [root.to_string()].into();
    let mut seen = 0;
    while let Some(dir) = queue.pop_front() {
        if seen >= 60 {
            break;
        }
        seen += 1;
        let url = reqwest::Url::parse_with_params(
            &format!("{API}files"),
            &[
                ("q", format!("'{dir}' in parents and trashed = false")),
                ("pageSize", "1000".to_string()),
                ("fields", "files(id,mimeType,size,appProperties)".to_string()),
            ],
        )
        .map_err(|_| TErr("Internal error".into()))?
        .to_string();
        let d = dv.json(Method::GET, &url, None).await?;
        for f in d.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            if is_folder(f) {
                queue.push_back(fid(f));
            } else if f.pointer("/appProperties/lp_user").is_none() {
                // Lo que sube la persona no gasta el límite de escritura de la IA
                total += fsize(f);
            }
        }
    }
    Ok(total)
}

fn mime_for(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).as_deref() {
        Some("json") => "application/json",
        Some("md") => "text/markdown",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("csv") => "text/csv",
        Some("js") => "text/javascript",
        Some("xml") => "application/xml",
        _ => "text/plain",
    }
}

/// Crea o sustituye un archivo de texto. Devuelve `true` si lo creó.
async fn fs_put(dv: &Dv<'_>, existing: Option<&Value>, parent: &str, name: &str, content: &str) -> TRes<bool> {
    let mime = mime_for(name);
    if let Some(e) = existing {
        let (code, body) = dv
            .raw(
                Method::PATCH,
                &format!("https://www.googleapis.com/upload/drive/v3/files/{}?uploadType=media&fields=id", fid(e)),
                Body::Raw(content.as_bytes().to_vec(), format!("{mime}; charset=UTF-8")),
                &[],
            )
            .await?;
        if code >= 400 {
            return Dv::fail(code, &body);
        }
        return Ok(false);
    }
    let boundary = format!("lp_{}", random_hex(8));
    let meta = json!({ "name": name, "parents": [parent], "mimeType": mime }).to_string();
    let payload = format!(
        "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\nContent-Type: {mime}; charset=UTF-8\r\n\r\n{content}\r\n--{boundary}--"
    );
    let (code, body) = dv
        .raw(
            Method::POST,
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
            Body::Raw(payload.into_bytes(), format!("multipart/related; boundary={boundary}")),
            &[],
        )
        .await?;
    if code >= 400 {
        return Dv::fail(code, &body);
    }
    Ok(true)
}

async fn fs_download(dv: &Dv<'_>, id: &str, max_bytes: Option<usize>) -> TRes<String> {
    let extra: Vec<(&str, String)> = max_bytes
        .map(|m| vec![("Range", format!("bytes=0-{}", m - 1))])
        .unwrap_or_default();
    let (code, body) = dv
        .raw(Method::GET, &format!("{API}files/{id}?alt=media"), Body::None, &extra)
        .await?;
    if code >= 400 && code != 416 {
        return Dv::fail(code, &body);
    }
    Ok(if code == 416 { String::new() } else { body })
}

fn show_path(base: &str, seg: &[String]) -> String {
    if seg.is_empty() {
        base.to_string()
    } else {
        format!("{base}/{}", seg.join("/"))
    }
}

/// Las rutas son relativas a la carpeta del chat. Si el modelo repite delante «Launchpad/AI/chats/<este chat>/»
/// (lo ve en los resultados), se quita para no crear carpetas anidadas. Otros chats siguen sin ser accesibles.
fn in_chat(path: &str, folder: &str) -> String {
    let mut seg: Vec<&str> = path.trim().split('/').collect();
    while seg.first() == Some(&".") {
        seg.remove(0);
    }
    let same = |a: &str, b: &str| mem_norm(a) == mem_norm(b);
    while seg.len() >= 4 && same(seg[0], PARENT_NAME) && same(seg[1], ROOT_NAME) && same(seg[2], "chats") && same(seg[3], folder) {
        seg.drain(..4);
    }
    seg.join("/")
}

#[cfg(test)]
mod tests_in_chat {
    use super::in_chat;

    #[test]
    fn quita_el_prefijo_del_propio_chat_y_solo_ese() {
        let f = "problemas-de-la-aplicación";
        assert_eq!(in_chat("problemas.md", f), "problemas.md");
        assert_eq!(in_chat("launchpad/ai/chats/problemas-de-la-aplicacion/a.md", f), "a.md");
        assert_eq!(in_chat("Launchpad/AI/chats/problemas-de-la-aplicación/Launchpad/AI/chats/problemas-de-la-aplicación/a/b", f), "a/b");
        assert_eq!(in_chat("Launchpad/AI/chats/problemas-de-la-aplicación", f), "");
        assert_eq!(in_chat("Launchpad/AI/chats/otro/a.md", f), "Launchpad/AI/chats/otro/a.md");
    }
}

async fn files_run(dv: &Dv<'_>, chat_id: &str, a: &Value) -> TRes<String> {
    let action = a.get("action").and_then(Value::as_str).unwrap_or("");
    const VALID: [&str; 9] = ["to_drive", "list", "read", "write", "append", "mkdir", "delete", "rename", "exists"];
    if !VALID.contains(&action) {
        return terr(format!("Invalid action. Use one of: {}.", VALID.join(", ")));
    }
    let (root, folder_name) = chat_folder(dv, chat_id, "").await?;
    let base = format!("{PARENT_NAME}/{ROOT_NAME}/chats/{folder_name}");
    let mut a = a.clone();
    for key in ["path", "to"] {
        if let Some(rel) = a.get(key).and_then(Value::as_str).map(|p| in_chat(p, &folder_name)) {
            a[key] = json!(rel);
        }
    }
    let a = &a;

    match action {
        "to_drive" => to_drive(dv, &root, &folder_name, a).await,
        "list" => {
            let seg = fs_path(a.get("path"), true)?;
            let Some(e) = fs_entry(dv, &root, &seg).await? else {
                return terr(format!("Path not found: {}", seg.join("/")));
            };
            if !is_folder(&e) {
                return terr(format!("Not a directory: {}", seg.join("/")));
            }
            let url = reqwest::Url::parse_with_params(
                &format!("{API}files"),
                &[
                    ("q", format!("'{}' in parents and trashed = false", fid(&e))),
                    ("pageSize", "200".to_string()),
                    ("orderBy", "folder,name".to_string()),
                    ("fields", "files(name,mimeType,size)".to_string()),
                ],
            )
            .map_err(|_| TErr("Internal error".into()))?
            .to_string();
            let d = dv.json(Method::GET, &url, None).await?;
            let files = d.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
            let mut lines = vec![format!("Path: {}", show_path(&base, &seg))];
            for f in &files {
                let n = f.get("name").and_then(Value::as_str).unwrap_or("");
                lines.push(if is_folder(f) {
                    format!("[dir]  {n}/")
                } else {
                    format!("[file] {n} ({} B)", fsize(f))
                });
            }
            if files.is_empty() {
                lines.push("(empty)".to_string());
            }
            Ok(lines.join("\n"))
        }
        "exists" => {
            let seg = fs_path(a.get("path"), true)?;
            Ok(match fs_entry(dv, &root, &seg).await? {
                None => "exists: false".to_string(),
                Some(e) => format!("exists: true\ntype: {}", if is_folder(&e) { "directory" } else { "file" }),
            })
        }
        "read" => {
            let seg = fs_path(a.get("path"), false)?;
            let Some(e) = fs_entry(dv, &root, &seg).await? else {
                return terr(format!("File not found: {}", seg.join("/")));
            };
            if is_folder(&e) {
                return terr("Is a directory: use list.");
            }
            if e.get("mimeType").and_then(Value::as_str).unwrap_or("").starts_with("application/vnd.google-apps.") {
                return terr("Unsupported file type (not plain text).");
            }
            let size = fsize(&e) as usize;
            let text = if size > READ_MAX {
                fs_download(dv, &fid(&e), Some(READ_MAX)).await?
            } else {
                fs_download(dv, &fid(&e), None).await?
            };
            let mut text = cut_utf8(&text, READ_MAX).to_string();
            if size > READ_MAX {
                text.push_str(&format!(
                    "\n…[truncated: the file has {size} bytes, only the first {READ_MAX} are shown]"
                ));
            }
            Ok(if text.is_empty() { "(empty file)".to_string() } else { text })
        }
        _ => {
            // Operaciones que escriben: bloqueo por conversación
            let _g = user_lock(dv.uid, &format!("aifiles-{chat_id}")).await;
            files_write(dv, &root, &base, action, a).await
        }
    }
}

async fn chat_title(dv: &Dv<'_>, chat_id: &str) -> TRes<String> {
    Ok(sqlx::query_scalar::<_, String>("SELECT title FROM ai_chats WHERE user_id = $1::uuid AND chat_id = $2")
        .bind(dv.uid)
        .bind(chat_id)
        .fetch_optional(&dv.state.pool)
        .await
        .map_err(sql_err)?
        .unwrap_or_default())
}

async fn children(dv: &Dv<'_>, dir: &str) -> TRes<Vec<Value>> {
    let url = reqwest::Url::parse_with_params(
        &format!("{API}files"),
        &[("q", format!("'{dir}' in parents and trashed = false")), ("pageSize", "200".to_string()), ("fields", "files(id,name,mimeType,size)".to_string())],
    )
    .map_err(|_| TErr("Internal error".into()))?
    .to_string();
    Ok(dv.json(Method::GET, &url, None).await?.get("files").and_then(Value::as_array).cloned().unwrap_or_default())
}

const COPY_FILES: usize = 100;
const COPY_BYTES: i64 = 50 * 1024 * 1024;

async fn bytes_of(dv: &Dv<'_>, id: &str) -> TRes<Vec<u8>> {
    let fail = || TErr("Could not download a file from Google Drive.".into());
    let token = google::valid_access_token(dv.state, dv.uid).await.ok().flatten().ok_or_else(fail)?;
    let r = dv.state.stream_http.get(format!("{API}files/{id}?alt=media")).bearer_auth(token).send().await.map_err(|_| fail())?;
    if !r.status().is_success() {
        return Err(fail());
    }
    Ok(r.bytes().await.map_err(|_| fail())?.to_vec())
}

/// Carpeta de «Archivos» con ese nombre dentro de `parent`; la crea si no está.
async fn unit_folder(dv: &Dv<'_>, virt: bool, parent: &str, name: &str) -> TRes<String> {
    if !virt {
        return Ok(match dv.find(parent, name, true, None).await? {
            Some(f) => fid(&f),
            None => fid(&dv.mkfolder(parent, name, None).await?),
        });
    }
    let fail = |_| TErr("Could not create the folder in your drive.".into());
    let found = drive::list_folder(dv.state, dv.uid, parent).await.map_err(fail)?;
    if let Some(id) = found
        .iter()
        .find(|f| f["name"].as_str() == Some(name) && f["mimeType"].as_str().is_some_and(|m| m.ends_with("folder")))
        .and_then(|f| f["id"].as_str())
    {
        return Ok(id.to_string());
    }
    drive::make_folder(dv.state, dv.uid, parent, name).await.map_err(fail)
}

/// Copia la carpeta del chat (o una parte) a «Archivos», tal cual o en un ZIP.
async fn to_drive(dv: &Dv<'_>, root: &str, folder: &str, a: &Value) -> TRes<String> {
    let seg = fs_path(a.get("path"), true)?;
    let Some(start) = fs_entry(dv, root, &seg).await? else {
        return terr(format!("Path not found: {}", seg.join("/")));
    };
    let mut found: Vec<(String, Value)> = Vec::new();
    let mut total = 0i64;
    let mut queue = vec![(seg.join("/"), start)];
    while let Some((path, e)) = queue.pop() {
        if is_folder(&e) || path.is_empty() {
            for c in children(dv, &fid(&e)).await? {
                let n = c["name"].as_str().unwrap_or("file").replace('/', "_");
                queue.push((if path.is_empty() { n } else { format!("{path}/{n}") }, c));
            }
        } else if !e["mimeType"].as_str().unwrap_or("").starts_with("application/vnd.google-apps.") {
            total += fsize(&e);
            found.push((path, e));
        }
        if found.len() + queue.len() > COPY_FILES || total > COPY_BYTES {
            return terr("Too much to copy at once (100 files or 50 MB): choose a subfolder.");
        }
    }
    if found.is_empty() {
        return terr("There are no files to copy.");
    }
    let virt = drive::is_virtual(dv.state, dv.uid).await.map_err(|_| TErr("Could not reach your drive.".into()))?;
    if a.get("zip").and_then(Value::as_bool).unwrap_or(false) {
        let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated).compression_level(Some(9));
        let bad = || TErr("Could not create the ZIP.".into());
        for (path, e) in &found {
            let data = bytes_of(dv, &fid(e)).await?;
            zw.start_file(path.as_str(), opts).map_err(|_| bad())?;
            std::io::Write::write_all(&mut zw, &data).map_err(|_| bad())?;
        }
        let data = zw.finish().map_err(|_| bad())?.into_inner();
        let size = data.len();
        unit_put(dv, virt, "root", &format!("{folder}.zip"), "application/zip", data).await?;
        return Ok(format!("Saved to your drive: {folder}.zip ({} files, {total} B -> {size} B).", found.len()));
    }
    let base = unit_folder(dv, virt, "root", folder).await?;
    let mut dirs: HashMap<String, String> = HashMap::new();
    for (path, e) in &found {
        let mut parent = base.clone();
        let mut parts: Vec<&str> = path.split('/').collect();
        let name = parts.pop().unwrap_or("file");
        let mut key = String::new();
        for p in parts {
            key = format!("{key}/{p}");
            parent = match dirs.get(&key) {
                Some(id) => id.clone(),
                None => {
                    let id = unit_folder(dv, virt, &parent, p).await?;
                    dirs.insert(key.clone(), id.clone());
                    id
                }
            };
        }
        let data = bytes_of(dv, &fid(e)).await?;
        let mime = e["mimeType"].as_str().unwrap_or("application/octet-stream");
        unit_put(dv, virt, &parent, name, mime, data).await?;
    }
    Ok(format!("Saved to your drive: folder {folder}/ ({} files).", found.len()))
}

const USER_MAX: usize = 10 * 1024 * 1024;

/// POST `ai/upload` (multipart: chatId, title, file): guarda un adjunto en `<chat>/user/`.
async fn upload_user(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let bad = || AppError::BadRequest("Invalid upload".to_string());
    if !rate(state, user, "files", 150) {
        return Ok(tool_out(false, "Error: too many file operations, wait a moment.", OUT_MAX));
    }
    let req = ctx.take_request().ok_or_else(bad)?;
    let mut mp = Multipart::from_request(req, &()).await.map_err(|_| bad())?;
    let (mut chat_id, mut title, mut file) = (String::new(), String::new(), None);
    while let Some(field) = mp.next_field().await.map_err(|_| bad())? {
        match field.name().unwrap_or("") {
            "chatId" => chat_id = field.text().await.map_err(|_| bad())?,
            "title" => title = field.text().await.map_err(|_| bad())?,
            "file" => {
                let name = field.file_name().unwrap_or("file").replace(['/', '\\'], "_");
                let mime = field.content_type().unwrap_or("application/octet-stream").to_string();
                file = Some((name, mime, field.bytes().await.map_err(|_| bad())?));
            }
            _ => {}
        }
    }
    let (name, mime, data) = file.ok_or_else(bad)?;
    if !(6..=64).contains(&chat_id.len()) || !chat_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') || data.len() > USER_MAX {
        return Err(bad());
    }
    let dv = Dv::new(state, &user.id);
    Ok(match put_user(&dv, &chat_id, &title, &name, &mime, &data).await {
        Ok(t) => tool_out(true, &t, OUT_MAX),
        Err(TErr(m)) => tool_out(false, &format!("Error: {m}"), OUT_MAX),
    })
}

async fn put_user(dv: &Dv<'_>, chat_id: &str, title: &str, name: &str, mime: &str, data: &[u8]) -> TRes<String> {
    let (root, _) = chat_folder(dv, chat_id, title).await?;
    let _g = user_lock(dv.uid, &format!("aifiles-{chat_id}")).await;
    let dir = match dv.find(&root, "user", true, None).await? {
        Some(f) => fid(&f),
        None => fid(&dv.mkfolder(&root, "user", None).await?),
    };
    // Nunca se pisa un archivo anterior: «foto (2).jpg»
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    let mut free = name.to_string();
    let mut n = 1;
    while dv.find(&dir, &free, false, None).await?.is_some() && n < 50 {
        n += 1;
        free = format!("{stem} ({n}){ext}");
    }
    let meta = json!({ "name": free, "parents": [dir], "appProperties": { "lp_user": "1" } });
    upload_bytes(dv, meta, mime, data).await?;
    Ok(format!("user/{free}"))
}

async fn upload_bytes(dv: &Dv<'_>, meta: Value, mime: &str, data: &[u8]) -> TRes<()> {
    let boundary = format!("lp_{}", random_hex(12));
    let mut body = format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--").as_bytes());
    let (code, text) = dv
        .raw(
            Method::POST,
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
            Body::Raw(body, format!("multipart/related; boundary={boundary}")),
            &[],
        )
        .await?;
    if code >= 400 {
        return Dv::fail(code, &text);
    }
    Ok(())
}

/// Guarda donde mira «Mi unidad»: el almacenamiento de Launchpad si es el que se muestra (`virt`), si no el Google Drive.
async fn unit_put(dv: &Dv<'_>, virt: bool, parent: &str, name: &str, mime: &str, data: Vec<u8>) -> TRes<()> {
    if !virt {
        return upload_bytes(dv, json!({ "name": name, "parents": [parent] }), mime, &data).await;
    }
    match drive::store(dv.state, dv.uid, parent, name, mime, data).await {
        Ok(_) => Ok(()),
        Err(AppError::BadRequest(m)) => Err(TErr(m)),
        Err(_) => terr("Could not save to your drive."),
    }
}

async fn files_write(dv: &Dv<'_>, root: &str, base: &str, action: &str, a: &Value) -> TRes<String> {
    match action {
        "write" | "append" => {
            let seg = fs_path(a.get("path"), false)?;
            let content = match a.get("content") {
                Some(Value::String(s)) => s.as_str(),
                _ => return terr("\"content\" is required and must be a string."),
            };
            if content.contains('\0') {
                return terr("Binary content is not supported.");
            }
            let (parent, name) = fs_locate(dv, root, &seg, true).await?.ok_or_else(|| TErr("Invalid path".into()))?;
            let e = dv.find(&parent, &name, false, None).await?;
            if e.as_ref().is_some_and(is_folder) {
                return terr("A directory with that name already exists.");
            }
            let mut old = String::new();
            let mut old_size = 0i64;
            if let Some(ex) = &e {
                old_size = fsize(ex);
                if action == "append" {
                    old = fs_download(dv, &fid(ex), None).await?;
                }
            }
            let fin = format!("{old}{content}");
            if fs_usage(dv, root).await? - old_size + fin.len() as i64 > CHAT_QUOTA {
                return terr("Chat storage limit reached (10 MB). Delete files first.");
            }
            let created = fs_put(dv, e.as_ref(), &parent, &name, &fin).await?;
            let msg = match (action, created) {
                ("append", true) => "File created successfully.",
                ("append", false) => "Content appended successfully.",
                (_, true) => "File created successfully.",
                (_, false) => "File updated successfully.",
            };
            Ok(format!("{msg}\nPath: {}", show_path(base, &seg)))
        }
        "mkdir" => {
            let seg = fs_path(a.get("path"), false)?;
            let mut parent = root.to_string();
            let mut made = false;
            for name in &seg {
                let f = match dv.find(&parent, name, false, None).await? {
                    Some(f) if !is_folder(&f) => return terr(format!("\"{name}\" is a file, not a directory.")),
                    Some(f) => f,
                    None => {
                        made = true;
                        dv.mkfolder(&parent, name, None).await?
                    }
                };
                parent = fid(&f);
            }
            Ok(format!(
                "{}\nPath: {}",
                if made { "Directory created successfully." } else { "Directory already exists." },
                show_path(base, &seg)
            ))
        }
        "delete" => {
            let seg = fs_path(a.get("path"), false)?;
            let Some(e) = fs_entry(dv, root, &seg).await? else {
                return terr(format!("Path not found: {}", seg.join("/")));
            };
            if is_folder(&e) {
                let url = reqwest::Url::parse_with_params(
                    &format!("{API}files"),
                    &[
                        ("q", format!("'{}' in parents and trashed = false", fid(&e))),
                        ("pageSize", "1".to_string()),
                        ("fields", "files(id)".to_string()),
                    ],
                )
                .map_err(|_| TErr("Internal error".into()))?
                .to_string();
                let d = dv.json(Method::GET, &url, None).await?;
                if d.get("files").and_then(Value::as_array).is_some_and(|f| !f.is_empty()) {
                    return terr("Directory is not empty: delete its contents first.");
                }
            }
            dv.json(
                Method::PATCH,
                &format!("{API}files/{}?fields=id", fid(&e)),
                Some(json!({ "trashed": true })),
            )
            .await?;
            Ok(format!("Deleted successfully.\nPath: {}", show_path(base, &seg)))
        }
        "rename" => {
            let from = fs_path(a.get("path"), false)?;
            let to = fs_path(a.get("to"), false)?;
            if to.len() >= from.len() && to[..from.len()] == from[..] {
                return terr("Cannot move a path into itself.");
            }
            let Some(e) = fs_entry(dv, root, &from).await? else {
                return terr(format!("Path not found: {}", from.join("/")));
            };
            if fs_entry(dv, root, &to).await?.is_some() {
                return terr(format!("Destination already exists: {}", to.join("/")));
            }
            let loc_from = fs_locate(dv, root, &from, false).await?.ok_or_else(|| TErr("Invalid path".into()))?;
            let loc_to = fs_locate(dv, root, &to, true).await?.ok_or_else(|| TErr("Invalid path".into()))?;
            let mut url = format!("{API}files/{}?fields=id", fid(&e));
            if loc_to.0 != loc_from.0 {
                url.push_str(&format!("&addParents={}&removeParents={}", loc_to.0, loc_from.0));
            }
            dv.json(Method::PATCH, &url, Some(json!({ "name": loc_to.1 }))).await?;
            Ok(format!(
                "Renamed successfully.\nFrom: {}\nTo: {}",
                show_path(base, &from),
                show_path(base, &to)
            ))
        }
        _ => terr("Invalid action."),
    }
}

async fn files(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    if !rate(state, user, "files", 150) {
        return Ok(tool_out(false, "Error: too many file operations, wait a moment.", OUT_MAX));
    }
    let b = body_json(&ctx.json_body().await?);
    let chat_id = match b.get("chatId").and_then(Value::as_str) {
        Some(s) if (6..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') => s.to_string(),
        _ => return Ok(tool_out(false, "Error: no active chat for the files tool.", OUT_MAX)),
    };
    let args = b.get("args").filter(|a| is_container(a)).cloned().unwrap_or_else(|| json!({}));
    let dv = Dv::new(state, &user.id);
    Ok(match files_run(&dv, &chat_id, &args).await {
        Ok(t) => tool_out(true, &t, 31_000),
        Err(TErr(m)) => tool_out(false, &format!("Error: {m}"), 31_000),
    })
}

// ------------------------------------------------------------------ memory

fn fold_char(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        'ý' | 'ÿ' => 'y',
        o => o,
    }
}

/// minúsculas, sin tildes y con todo lo que no sea letra o número convertido en un espacio.
fn mem_norm(s: &str) -> String {
    let mut out = String::new();
    let mut gap = true;
    for c in s.to_lowercase().chars().map(fold_char) {
        if c.is_alphanumeric() {
            out.push(c);
            gap = false;
        } else if !gap {
            out.push(' ');
            gap = true;
        }
    }
    out.trim().to_string()
}

fn mem_tokens(s: &str) -> Vec<String> {
    const STOP: [&str; 45] = [
        "de", "la", "el", "en", "un", "una", "los", "las", "que", "por", "con", "para", "del", "al", "es", "se",
        "lo", "mi", "me", "tu", "the", "and", "for", "with", "that", "this", "you", "are", "was", "how", "what",
        "can", "puedes", "quiero", "como", "unos", "muy", "mas", "pero", "hay", "sobre", "ayuda", "hola", "tus", "sus",
    ];
    let mut out: Vec<String> = Vec::new();
    for t in mem_norm(s).split(' ') {
        if t.len() >= 3 && !STOP.contains(&t) && !out.iter().any(|x| x == t) {
            out.push(t.to_string());
        }
    }
    out.truncate(24);
    out
}

fn mem_score(m: &Value, tokens: &[String], phrase: &str) -> i32 {
    let get = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let title = mem_norm(get("title"));
    let content = mem_norm(get("content"));
    let tags = mem_norm(
        &m.get("tags")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
            .unwrap_or_default(),
    );
    let mut score = 0;
    for t in tokens {
        if title.contains(t.as_str()) {
            score += 3;
        }
        if tags.contains(t.as_str()) {
            score += 2;
        }
        if content.contains(t.as_str()) {
            score += 1;
        }
    }
    if !phrase.is_empty() && (title.contains(phrase) || content.contains(phrase)) {
        score += 4;
    }
    score
}

fn mem_id_ok(id: &str) -> bool {
    id.strip_prefix("mem_")
        .is_some_and(|d| (3..=9).contains(&d.len()) && d.bytes().all(|b| b.is_ascii_digit()))
}

fn mem_valid(d: &Value) -> bool {
    d.get("version").is_some()
        && d.get("memories")
            .and_then(Value::as_array)
            .is_some_and(|a| {
                a.iter().all(|m| {
                    is_container(m)
                        && m.get("id").and_then(Value::as_str).is_some_and(mem_id_ok)
                        && m.get("title").is_some_and(Value::is_string)
                        && m.get("content").is_some_and(Value::is_string)
                })
            })
}

fn days_to_civil(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `2026-12-09T10:20:30Z`
fn mem_now() -> String {
    let t = google::now_secs();
    let (y, m, d) = days_to_civil(t.div_euclid(86_400));
    let s = t.rem_euclid(86_400);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", s / 3600, (s % 3600) / 60, s % 60)
}

async fn mem_file(dv: &Dv<'_>, create: bool) -> TRes<Option<String>> {
    let s = load_state(dv.state, dv.uid).await?;
    if !s.memory.is_empty() && drive_id(&s.memory).is_some() {
        return Ok(Some(s.memory));
    }
    let Some(root) = root_folder(dv, create).await? else {
        return Ok(None);
    };
    let _g = user_lock(dv.uid, "ai-drive").await;
    let f = match dv.find(&root, MEMORY_NAME, false, None).await? {
        Some(f) => f,
        None => {
            if !create {
                return Ok(None);
            }
            let init = json!({ "version": 1, "updated_at": mem_now(), "memories": [] }).to_string();
            let boundary = format!("lp_{}", random_hex(8));
            let meta = json!({ "name": MEMORY_NAME, "parents": [root], "mimeType": "application/json" }).to_string();
            let payload = format!(
                "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{init}\r\n--{boundary}--"
            );
            let (code, body) = dv
                .raw(
                    Method::POST,
                    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
                    Body::Raw(payload.into_bytes(), format!("multipart/related; boundary={boundary}")),
                    &[],
                )
                .await?;
            if code >= 400 {
                return Dv::fail(code, &body);
            }
            let f: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            if f.get("id").is_none() {
                return terr("Could not create memory.json.");
            }
            f
        }
    };
    let id = fid(&f);
    set_state(dv.state, dv.uid, "memory_id", &id).await?;
    Ok(Some(id))
}

/// Lee memory.json: (datos, versión, id vigente).
async fn mem_read(dv: &Dv<'_>, fid0: &str) -> TRes<(Value, String, String)> {
    let mut file_id = fid0.to_string();
    let mut meta: Option<Value> = None;
    for _ in 0..2 {
        let (code, body) = dv
            .raw(
                Method::GET,
                &format!("{API}files/{file_id}?fields=id,version,size,trashed"),
                Body::None,
                &[],
            )
            .await?;
        if code == 404 {
            // el archivo ya no existe: se olvida el ID y se vuelve a localizar
            set_state(dv.state, dv.uid, "memory_id", "").await?;
            match mem_file(dv, true).await? {
                Some(nf) if nf != file_id => {
                    file_id = nf;
                    continue;
                }
                _ => return terr("memory.json not found."),
            }
        }
        if code >= 400 {
            return Dv::fail(code, &body);
        }
        meta = serde_json::from_str(&body).ok();
        break;
    }
    let Some(meta) = meta.filter(|m| is_container(m) && !m.get("trashed").is_some_and(php_bool)) else {
        return terr("memory.json is not available.");
    };
    let raw = fs_download(dv, &file_id, None).await?;
    let raw = raw.trim();
    let data = if raw.is_empty() {
        json!({ "version": 1, "updated_at": mem_now(), "memories": [] })
    } else {
        match serde_json::from_str::<Value>(raw) {
            Ok(d) if is_container(&d) && mem_valid(&d) => d,
            _ => return terr("Invalid memory format."),
        }
    };
    let ver = meta
        .get("version")
        .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_string))
        .unwrap_or_default();
    Ok((data, ver, file_id))
}

async fn mem_version(dv: &Dv<'_>, id: &str) -> TRes<String> {
    let d = dv
        .json(Method::GET, &format!("{API}files/{id}?fields=version"), None)
        .await?;
    Ok(d.get("version")
        .map(|v| v.as_str().map_or_else(|| v.to_string(), str::to_string))
        .unwrap_or_default())
}

async fn mem_write(dv: &Dv<'_>, id: &str, mut data: Value) -> TRes<()> {
    data["version"] = json!(1);
    data["updated_at"] = json!(mem_now());
    let json = serde_json::to_string_pretty(&data).map_err(|_| TErr("Invalid memory format.".into()))?;
    if !mem_valid(&data) {
        return terr("Invalid memory format.");
    }
    if json.len() > MEMORY_MAX {
        return terr("Memory is full (100 KB limit). Delete or shorten some memories first.");
    }
    let (code, body) = dv
        .raw(
            Method::PATCH,
            &format!("https://www.googleapis.com/upload/drive/v3/files/{id}?uploadType=media&fields=id"),
            Body::Raw(json.into_bytes(), "application/json; charset=UTF-8".to_string()),
            &[],
        )
        .await?;
    if code >= 400 {
        return Dv::fail(code, &body);
    }
    Ok(())
}

fn mem_line(m: &Value) -> String {
    let g = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let tags = m
        .get("tags")
        .and_then(Value::as_array)
        .filter(|t| !t.is_empty())
        .map(|t| format!(" #{}", t.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" #")))
        .unwrap_or_default();
    let cat = m.get("category").and_then(Value::as_str).unwrap_or("other");
    format!("{} [{cat}] {}: {}{tags}", g("id"), g("title"), g("content"))
}

/// Contenido que parece una credencial: no se guarda en la memoria.
fn mem_secret(s: &str) -> bool {
    // prefijo + longitud mínima de caracteres de una clase
    let run = |prefix: &str, min: usize, ok: &dyn Fn(char) -> bool| -> bool {
        let mut from = 0;
        while let Some(i) = s[from..].find(prefix) {
            let after = &s[from + i + prefix.len()..];
            if after.chars().take_while(|c| ok(*c)).count() >= min {
                return true;
            }
            from += i + prefix.len();
        }
        false
    };
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    if run("sk-", 20, &word)
        || run("AIza", 30, &word)
        || run("ghp_", 30, &|c| c.is_ascii_alphanumeric())
        || run("AKIA", 16, &|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        || run("xoxa-", 10, &|c| c.is_ascii_alphanumeric() || c == '-')
        || run("xoxb-", 10, &|c| c.is_ascii_alphanumeric() || c == '-')
        || run("xoxp-", 10, &|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return true;
    }
    let up = s.to_uppercase();
    if up.contains("-----BEGIN ") && up.contains("PRIVATE KEY") {
        return true;
    }
    // eyJ….…. (JWT)
    if let Some(i) = s.find("eyJ") {
        let t = &s[i..];
        let seg = |x: &str| x.chars().take_while(|c| word(*c)).count();
        let a = seg(t);
        if a >= 15 && t[a..].starts_with('.') {
            let b = seg(&t[a + 1..]);
            if b >= 15 && t[a + 1 + b..].starts_with('.') {
                return true;
            }
        }
    }
    // contraseña/clave/token seguidos de «es», «:» o «=» y un valor de 6+ caracteres
    let low = s.to_lowercase();
    for kw in ["password", "contraseña", "contrasena", "passwd", "api_key", "api-key", "api key", "apikey", "secret", "token"] {
        let mut from = 0;
        while let Some(i) = low[from..].find(kw) {
            let rest = low[from + i + kw.len()..].trim_start();
            let after = rest
                .strip_prefix("is")
                .or_else(|| rest.strip_prefix("es"))
                .or_else(|| rest.strip_prefix(':'))
                .or_else(|| rest.strip_prefix('='));
            if let Some(v) = after {
                if v.trim_start().chars().take_while(|c| !c.is_whitespace()).count() >= 6 {
                    return true;
                }
            }
            from += i + kw.len();
        }
    }
    false
}

fn mem_tags(t: Option<&Value>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in t.map(values).unwrap_or_default().into_iter().take(10) {
        let x = clean_text(x, 24);
        if !x.is_empty() && !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// Algoritmo de `similar_text` de PHP: longitud de coincidencia (suma de subcadenas comunes más largas).
fn similar(a: &[char], b: &[char]) -> usize {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    let (mut max, mut pa, mut pb) = (0, 0, 0);
    for i in 0..a.len() {
        for j in 0..b.len() {
            let mut k = 0;
            while i + k < a.len() && j + k < b.len() && a[i + k] == b[j + k] {
                k += 1;
            }
            if k > max {
                max = k;
                pa = i;
                pb = j;
            }
        }
    }
    if max == 0 {
        return 0;
    }
    max + similar(&a[..pa], &b[..pb]) + similar(&a[pa + max..], &b[pb + max..])
}

fn similarity_pct(a: &str, b: &str) -> f64 {
    let (x, y): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if x.is_empty() && y.is_empty() {
        return 0.0;
    }
    similar(&x, &y) as f64 * 2.0 * 100.0 / (x.len() + y.len()) as f64
}

/// Aplica una operación a la memoria ya leída. Devuelve (mensaje, datos modificados, ok).
fn mem_apply(data: &Value, action: &str, a: &Value, confirmed: bool) -> TRes<(String, Option<Value>, bool)> {
    let mut list: Vec<Value> = data.get("memories").and_then(Value::as_array).cloned().unwrap_or_default();
    let cat: Option<String> = match a.get("category").filter(|c| !c.is_null()) {
        None => None,
        Some(Value::String(c)) if MEM_CATS.contains(&c.as_str()) => Some(c.clone()),
        Some(_) => return terr(format!("Invalid category. Use: {}.", MEM_CATS.join(", "))),
    };
    let id = a.get("id").map_or(String::new(), |v| v.as_str().map_or_else(|| v.to_string(), str::to_string));
    if (action == "update" || action == "delete") && !mem_id_ok(&id) {
        return terr("Invalid id (expected format mem_001).");
    }
    let cat_of = |m: &Value| m.get("category").and_then(Value::as_str).unwrap_or("other").to_string();

    match action {
        "list" => {
            let items: Vec<&Value> = list.iter().filter(|m| cat.as_ref().map_or(true, |c| &cat_of(m) == c)).collect();
            let head = format!("Memory loaded successfully.\nMemories found: {}.", items.len());
            let mut lines: Vec<String> = items.iter().take(50).map(|m| mem_line(m)).collect();
            if items.len() > 50 {
                lines.push(format!("…(showing 50 of {}; use search to narrow down)", items.len()));
            }
            Ok((format!("{head}{}", if lines.is_empty() { String::new() } else { format!("\n{}", lines.join("\n")) }), None, true))
        }
        "search" => {
            let q = a.get("query").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if q.is_empty() || q.len() > 300 {
                return terr("\"query\" is required (max 300 characters).");
            }
            let tokens = mem_tokens(&q);
            let phrase = mem_norm(&q);
            let min = a.get("_min").and_then(Value::as_i64).unwrap_or(1).max(1) as i32;
            let mut scored: Vec<(i32, &Value)> = Vec::new();
            for m in &list {
                if cat.as_ref().is_some_and(|c| &cat_of(m) != c) {
                    continue;
                }
                let sc = mem_score(m, &tokens, &phrase);
                if sc >= min {
                    scored.push((sc, m));
                }
            }
            scored.sort_by(|x, y| y.0.cmp(&x.0));
            scored.truncate(8);
            let lines: Vec<String> = scored.iter().map(|(_, m)| mem_line(m)).collect();
            Ok((
                format!(
                    "Memory loaded successfully.\nMemories found: {}.{}",
                    scored.len(),
                    if lines.is_empty() { String::new() } else { format!("\n{}", lines.join("\n")) }
                ),
                None,
                true,
            ))
        }
        "add" => {
            let title = a.get("title").map_or(String::new(), |t| clean_text(t, 120));
            let content = a.get("content").map_or(String::new(), |t| clean_text(t, 2000));
            if title.is_empty() || content.is_empty() {
                return terr("\"title\" and \"content\" are required.");
            }
            if mem_secret(&format!("{title} {content}")) {
                return terr("Refused: do not store passwords, tokens or API keys in memory.");
            }
            if list.len() >= 500 {
                return terr("Memory is full (500 entries). Delete some first.");
            }
            let (nt, nc) = (mem_norm(&title), mem_norm(&content));
            for m in &list {
                let g = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
                let (mt, mc) = (mem_norm(g("title")), mem_norm(g("content")));
                let same_cat = cat.as_ref().map_or(true, |c| &cat_of(m) == c);
                if nc == mc || (nt == mt && same_cat) || similarity_pct(&nc, &mc) >= 88.0 {
                    return Ok((format!("Memory already exists.\nID: {}\nUse update to change it.", g("id")), None, true));
                }
            }
            let max = list
                .iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str).and_then(|i| i[4..].parse::<u64>().ok()))
                .max()
                .unwrap_or(0);
            let new_id = format!("mem_{:03}", max + 1);
            let now = mem_now();
            list.push(json!({
                "id": new_id, "category": cat.clone().unwrap_or_else(|| "other".into()),
                "title": title, "content": content, "tags": mem_tags(a.get("tags")),
                "created_at": now, "updated_at": now,
            }));
            let mut d = data.clone();
            d["memories"] = Value::Array(list);
            Ok((format!("Memory added successfully.\nID: {new_id}"), Some(d), true))
        }
        "update" => {
            for i in 0..list.len() {
                if list[i].get("id").and_then(Value::as_str) != Some(id.as_str()) {
                    continue;
                }
                let mut m = list[i].clone();
                let mut changed = false;
                if let Some(t) = a.get("title") {
                    let t = clean_text(t, 120);
                    if t.is_empty() {
                        return terr("\"title\" cannot be empty.");
                    }
                    m["title"] = json!(t);
                    changed = true;
                }
                if let Some(c) = a.get("content") {
                    let c = clean_text(c, 2000);
                    if c.is_empty() {
                        return terr("\"content\" cannot be empty.");
                    }
                    m["content"] = json!(c);
                    changed = true;
                }
                if let Some(c) = &cat {
                    m["category"] = json!(c);
                    changed = true;
                }
                if a.get("tags").is_some() {
                    m["tags"] = json!(mem_tags(a.get("tags")));
                    changed = true;
                }
                if !changed {
                    return terr("Nothing to update: provide title, content, category or tags.");
                }
                let tc = format!(
                    "{} {}",
                    m.get("title").and_then(Value::as_str).unwrap_or(""),
                    m.get("content").and_then(Value::as_str).unwrap_or("")
                );
                if mem_secret(&tc) {
                    return terr("Refused: do not store passwords, tokens or API keys in memory.");
                }
                m["updated_at"] = json!(mem_now());
                list[i] = m;
                let mut d = data.clone();
                d["memories"] = Value::Array(list);
                return Ok((format!("Memory updated successfully.\nID: {id}"), Some(d), true));
            }
            Ok(("Memory not found.".to_string(), None, false))
        }
        "delete" => {
            if let Some(i) = list.iter().position(|m| m.get("id").and_then(Value::as_str) == Some(id.as_str())) {
                list.remove(i);
                let mut d = data.clone();
                d["memories"] = Value::Array(list);
                return Ok((format!("Memory deleted successfully.\nID: {id}"), Some(d), true));
            }
            Ok(("Memory not found.".to_string(), None, false))
        }
        "clear" => {
            if !confirmed {
                return terr("clear requires explicit confirmation from the user and was not confirmed.");
            }
            let n = list.len();
            let mut d = data.clone();
            d["memories"] = json!([]);
            Ok((format!("Memory cleared successfully.\nRemoved: {n}"), Some(d), true))
        }
        _ => terr("Invalid action. Use one of: list, search, add, update, delete, clear."),
    }
}

/// Memoria compacta para cada prompt: (texto, mostradas, total). Prioriza instrucciones y preferencias.
async fn mem_snapshot(dv: &Dv<'_>, budget: usize) -> TRes<(String, usize, usize)> {
    let Some(file) = mem_file(dv, false).await? else {
        return Ok((String::new(), 0, 0));
    };
    let (data, _, _) = mem_read(dv, &file).await?;
    let mut list: Vec<Value> = data.get("memories").and_then(Value::as_array).cloned().unwrap_or_default();
    let rank = |m: &Value| match m.get("category").and_then(Value::as_str).unwrap_or("other") {
        "instructions" => 0,
        "preferences" => 1,
        "projects" => 2,
        "knowledge" => 3,
        _ => 4,
    };
    list.sort_by(|a, b| {
        rank(a).cmp(&rank(b)).then_with(|| {
            let u = |m: &Value| m.get("updated_at").and_then(Value::as_str).unwrap_or("").to_string();
            u(b).cmp(&u(a))
        })
    });
    let mut lines: Vec<String> = Vec::new();
    let mut used = 0;
    for m in &list {
        let g = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
        let tags = m
            .get("tags")
            .and_then(Value::as_array)
            .filter(|t| !t.is_empty())
            .map(|t| format!(" #{}", t.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" #")))
            .unwrap_or_default();
        let l = format!(
            "- [{} · {}] {}: {}{tags}",
            g("id"),
            m.get("category").and_then(Value::as_str).unwrap_or("other"),
            g("title"),
            g("content")
        );
        if used + l.len() + 1 > budget {
            break;
        }
        used += l.len() + 1;
        lines.push(l);
    }
    Ok((lines.join("\n"), lines.len(), list.len()))
}

async fn memory(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    if !rate(state, user, "memory", 150) {
        return Ok(tool_out(false, "Error: too many memory operations, wait a moment.", OUT_MAX));
    }
    let b = body_json(&ctx.json_body().await?);
    let mut a = b.get("args").filter(|a| is_container(a)).cloned().unwrap_or_else(|| json!({}));
    let action = a.get("action").and_then(Value::as_str).unwrap_or("").to_string();
    let confirmed = b.get("confirmed") == Some(&Value::Bool(true));
    let recall = b.get("recall") == Some(&Value::Bool(true));
    let dv = Dv::new(state, &user.id);

    if action == "snapshot" {
        return Ok(match mem_snapshot(&dv, 6000).await {
            Ok((txt, shown, total)) => json_ok(json!({ "ok": true, "text": txt, "shown": shown, "total": total })),
            Err(TErr(m)) => json_ok(json!({ "ok": false, "text": format!("Error: {m}") })),
        });
    }
    if recall && action == "search" {
        a["_min"] = json!(3); // recuperación automática: solo coincidencias claras
    }
    let res: TRes<(bool, String)> = async {
        if !["list", "search", "add", "update", "delete", "clear"].contains(&action.as_str()) {
            return terr("Invalid action. Use one of: list, search, add, update, delete, clear.");
        }
        let Some(file) = mem_file(&dv, !recall).await? else {
            return Ok((true, "Memory loaded successfully.\nMemories found: 0.".to_string()));
        };
        if action == "list" || action == "search" {
            let (data, _, _) = mem_read(&dv, &file).await?;
            let (msg, _, ok) = mem_apply(&data, &action, &a, false)?;
            return Ok((ok, msg));
        }
        // Escritura: bloqueo + comprobación de versión en Drive; si cambió, se relee y se reaplica
        let _g = user_lock(&user.id, "ai-memory").await;
        for _ in 0..3 {
            let (data, ver, file2) = mem_read(&dv, &file).await?;
            let (msg, new, ok) = mem_apply(&data, &action, &a, confirmed)?;
            let Some(new) = new else {
                return Ok((ok, msg));
            };
            if mem_version(&dv, &file2).await? != ver {
                continue; // otra conversación modificó el archivo
            }
            mem_write(&dv, &file2, new).await?;
            return Ok((true, msg));
        }
        terr("memory.json is being modified by another conversation. Try again.")
    }
    .await;
    Ok(match res {
        Ok((ok, text)) => tool_out(ok, &text, OUT_MAX),
        Err(TErr(m)) => tool_out(
            false,
            &format!("{}{m}", if m == "Invalid memory format." { "" } else { "Error: " }),
            OUT_MAX,
        ),
    })
}

// ------------------------------------------------------------------ wikidata

fn wd_cache() -> &'static Mutex<HashMap<String, (Instant, Value)>> {
    static C: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

async fn wd_api(state: &AppState, deadline: &Instant, params: &[(&str, String)]) -> Option<Value> {
    if Instant::now() > *deadline {
        return None;
    }
    let mut p: Vec<(&str, String)> = params.to_vec();
    p.push(("format", "json".into()));
    p.push(("formatversion", "2".into()));
    let url = reqwest::Url::parse_with_params("https://www.wikidata.org/w/api.php", &p).ok()?.to_string();
    {
        let c = wd_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((t, v)) = c.get(&url) {
            if t.elapsed() < Duration::from_secs(3600) {
                return Some(v.clone());
            }
        }
    }
    let r = state
        .http
        .get(&url)
        .header("Accept", "application/json")
        .header("User-Agent", "Launchpad/1.0 (personal start page; read-only Wikidata lookup)")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if r.status().as_u16() != 200 {
        return None;
    }
    let j: Value = r.json().await.ok().filter(is_container)?;
    let mut c = wd_cache().lock().unwrap_or_else(|e| e.into_inner());
    if c.len() > 300 {
        c.retain(|_, (t, _)| t.elapsed() < Duration::from_secs(3600));
    }
    c.insert(url, (Instant::now(), j.clone()));
    Some(j)
}

/// Un valor de Wikidata como texto; los identificadores Q/P se rellenan después con su etiqueta.
fn wd_snak(snak: Option<&Value>, need: &mut HashSet<String>) -> String {
    let Some(s) = snak.filter(|s| s.get("snaktype").and_then(Value::as_str) == Some("value")) else {
        return String::new();
    };
    let dv = s.get("datavalue");
    let v = dv.and_then(|d| d.get("value"));
    let ty = dv.and_then(|d| d.get("type")).and_then(Value::as_str).unwrap_or("");
    let is_qp = |q: &str| q.len() >= 2 && matches!(q.as_bytes()[0], b'Q' | b'P') && q[1..].bytes().all(|b| b.is_ascii_digit());
    match ty {
        "string" => v.and_then(Value::as_str).unwrap_or("").to_string(),
        "wikibase-entityid" => {
            let q = v.and_then(|x| x.get("id")).and_then(Value::as_str).unwrap_or("");
            if is_qp(q) {
                need.insert(q.to_string());
                format!("{{{q}}}")
            } else {
                String::new()
            }
        }
        "time" => {
            let tm = v.and_then(|x| x.get("time")).and_then(Value::as_str).unwrap_or("");
            let prec = v.and_then(|x| x.get("precision")).and_then(Value::as_i64).unwrap_or(11);
            let sign = tm.chars().next().filter(|c| *c == '+' || *c == '-');
            let body = tm.get(1..).unwrap_or("");
            let parts: Vec<&str> = body.splitn(3, '-').collect();
            if sign.is_some() && parts.len() == 3 && parts[0].bytes().all(|b| b.is_ascii_digit()) && parts[2].len() >= 2 {
                let y = parts[0].trim_start_matches('0');
                let y = format!("{:0>4}", if y.is_empty() { "0" } else { y });
                let neg = if sign == Some('-') { "-" } else { "" };
                let day = &parts[2][..2];
                if prec >= 11 {
                    format!("{neg}{y}-{}-{day}", parts[1])
                } else if prec == 10 {
                    format!("{neg}{y}-{}", parts[1])
                } else {
                    format!("{neg}{y}")
                }
            } else {
                tm.to_string()
            }
        }
        "quantity" => {
            let a = v
                .and_then(|x| x.get("amount"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim_start_matches('+')
                .to_string();
            let u = v.and_then(|x| x.get("unit")).and_then(Value::as_str).unwrap_or("");
            match u.rsplit_once('/') {
                Some((_, q)) if is_qp(q) && q.starts_with('Q') => {
                    need.insert(q.to_string());
                    format!("{a} {{{q}}}")
                }
                _ => a,
            }
        }
        "monolingualtext" => v.and_then(|x| x.get("text")).and_then(Value::as_str).unwrap_or("").to_string(),
        "globecoordinate" => {
            let f = |k: &str| (v.and_then(|x| x.get(k)).and_then(Value::as_f64).unwrap_or(0.0) * 1e5).round() / 1e5;
            format!("{}, {}", f("latitude"), f("longitude"))
        }
        _ => String::new(),
    }
}

async fn wikidata(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let out = |ok: bool, t: &str| Ok(tool_out(ok, t, WD_OUT_MAX));
    if !rate(state, user, "wikidata", 40) {
        return out(false, "Error: too many wikidata requests, wait a moment.");
    }
    let b = body_json(&ctx.json_body().await?);
    let query = b
        .get("query")
        .or_else(|| b.get("entity"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let lang = if b.get("language").and_then(Value::as_str) == Some("es") { "es" } else { "en" };
    if b.get("properties").is_some_and(|p| !p.is_null() && !p.is_array()) {
        return out(false, "Error: \"properties\" must be an array of strings.");
    }
    let asked: Vec<String> = b
        .get("properties")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .take(8)
                .filter_map(|p| p.as_str().map(|s| s.trim().to_string()))
                .filter(|p| !p.is_empty() && p.len() <= 80)
                .collect()
        })
        .unwrap_or_default();
    if query.is_empty() || query.len() > 200 {
        return out(false, "Error: \"query\" is required (max 200 characters).");
    }
    let langs = if lang == "en" { "en".to_string() } else { format!("{lang}|en") };
    let deadline = Instant::now() + Duration::from_secs(TOOL_TIMEOUT + 4);
    let norm = |s: &str| s.trim().to_lowercase();
    let is_q = |s: &str| s.len() >= 2 && s.len() <= 13 && s.as_bytes()[0].eq_ignore_ascii_case(&b'Q') && s[1..].bytes().all(|c| c.is_ascii_digit());

    // 1) Entidad: Q-id directo o búsqueda (3 mejores)
    let id: String;
    if is_q(&query) {
        id = query.to_uppercase();
    } else {
        let Some(r) = wd_api(
            state,
            &deadline,
            &[
                ("action", "wbsearchentities".into()),
                ("search", query.clone()),
                ("language", lang.into()),
                ("uselang", lang.into()),
                ("type", "item".into()),
                ("limit", "3".into()),
            ],
        )
        .await
        else {
            return out(false, "Error: Wikidata is not reachable right now.");
        };
        let found: Vec<Value> = r.get("search").and_then(Value::as_array).map(|a| a.iter().take(3).cloned().collect()).unwrap_or_default();
        if found.is_empty() {
            return out(false, "no entity found");
        }
        // 2) Ambigüedad: el mejor resultado comparte etiqueta con otro candidato
        let label_of = |f: &Value| norm(f.get("label").and_then(Value::as_str).unwrap_or(""));
        let top = label_of(&found[0]);
        if found.iter().skip(1).any(|f| label_of(f) == top) {
            let mut lines = vec![format!("Ambiguous: several entities match \"{query}\". Call again with the Q-id as \"query\":")];
            for f in &found {
                let g = |k: &str| f.get(k).and_then(Value::as_str);
                lines.push(format!(
                    "- {} | {} | {}",
                    g("id").unwrap_or("?"),
                    g("label").unwrap_or(""),
                    g("description").unwrap_or("(no description)")
                ));
            }
            return out(true, &lines.join("\n"));
        }
        id = found[0].get("id").and_then(Value::as_str).unwrap_or("").to_string();
    }
    if !(id.len() >= 2 && id.starts_with('Q') && id[1..].bytes().all(|c| c.is_ascii_digit())) {
        return out(false, "no entity found");
    }

    // 3) Propiedades pedidas → P-id
    let mut pids: Vec<(String, String)> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for name in &asked {
        let up = name.to_uppercase();
        if up.len() >= 2 && up.len() <= 7 && up.starts_with('P') && up[1..].bytes().all(|c| c.is_ascii_digit()) {
            if !pids.iter().any(|(p, _)| *p == up) {
                pids.push((up, name.clone()));
            }
            continue;
        }
        let r = wd_api(
            state,
            &deadline,
            &[
                ("action", "wbsearchentities".into()),
                ("search", name.clone()),
                ("language", lang.into()),
                ("uselang", lang.into()),
                ("type", "property".into()),
                ("limit", "1".into()),
            ],
        )
        .await;
        let pid = r
            .as_ref()
            .and_then(|r| r.pointer("/search/0/id"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if pid.len() >= 2 && pid.starts_with('P') && pid[1..].bytes().all(|c| c.is_ascii_digit()) {
            if !pids.iter().any(|(p, _)| p == pid) {
                pids.push((pid.to_string(), name.clone()));
            }
        } else {
            missing.push(name.clone());
        }
    }

    // 4) Entidad
    let Some(e) = wd_api(
        state,
        &deadline,
        &[
            ("action", "wbgetentities".into()),
            ("ids", id.clone()),
            ("props", if pids.is_empty() { "labels|descriptions" } else { "labels|descriptions|claims" }.into()),
            ("languages", langs.clone()),
        ],
    )
    .await
    else {
        return out(false, "Error: Wikidata is not reachable right now.");
    };
    let ent = e.pointer(&format!("/entities/{id}")).filter(|x| is_container(x)).cloned();
    let Some(ent) = ent.filter(|x| x.get("missing").is_none()) else {
        return out(false, "no entity found");
    };
    let pick = |map: Option<&Value>| -> String {
        map.and_then(|m| m.pointer(&format!("/{lang}/value")).or_else(|| m.pointer("/en/value")))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let label = pick(ent.get("labels"));
    let desc = pick(ent.get("descriptions"));

    let mut need: HashSet<String> = HashSet::new();
    let mut rows: Vec<(String, String, Vec<String>)> = Vec::new();
    for (pid, name) in &pids {
        let mut vals = Vec::new();
        for c in ent
            .pointer(&format!("/claims/{pid}"))
            .and_then(Value::as_array)
            .map(|a| a.iter().take(5).collect::<Vec<_>>())
            .unwrap_or_default()
        {
            let v = wd_snak(c.get("mainsnak"), &mut need);
            if !v.is_empty() {
                vals.push(v);
            }
        }
        need.insert(pid.clone());
        rows.push((pid.clone(), name.clone(), vals));
    }
    let mut labels: HashMap<String, String> = HashMap::new();
    let mut ids: Vec<String> = need.into_iter().collect();
    ids.sort();
    ids.truncate(50);
    if !ids.is_empty() {
        if let Some(r) = wd_api(
            state,
            &deadline,
            &[
                ("action", "wbgetentities".into()),
                ("ids", ids.join("|")),
                ("props", "labels".into()),
                ("languages", langs.clone()),
            ],
        )
        .await
        {
            if let Some(ents) = r.get("entities").and_then(Value::as_object) {
                for (k, en) in ents {
                    labels.insert(k.clone(), pick(en.get("labels")));
                }
            }
        }
    }
    // {Q123} / {P31} → etiqueta (o el propio identificador)
    let fill = |s: &str| -> String {
        let mut out = String::new();
        let mut rest = s;
        while let Some(i) = rest.find('{') {
            out.push_str(&rest[..i]);
            match rest[i..].find('}') {
                Some(j) => {
                    let key = &rest[i + 1..i + j];
                    match labels.get(key).filter(|l| !l.is_empty()) {
                        Some(l) => out.push_str(l),
                        None => out.push_str(key),
                    }
                    rest = &rest[i + j + 1..];
                }
                None => {
                    out.push_str(&rest[i..]);
                    rest = "";
                }
            }
        }
        out.push_str(rest);
        out
    };
    let head = format!(
        "{} ({id}){}",
        if label.is_empty() { id.clone() } else { label },
        if desc.is_empty() { String::new() } else { format!(" — {desc}") }
    );
    let mut lines = vec![head];
    for (pid, name, vals) in &rows {
        let pl = labels.get(pid).filter(|l| !l.is_empty()).cloned().unwrap_or_else(|| name.clone());
        lines.push(format!(
            "- {pl}: {}",
            if vals.is_empty() { "no value".to_string() } else { fill(&vals.join("; ")) }
        ));
    }
    for name in &missing {
        lines.push(format!("property not found: {name}"));
    }
    out(true, &lines.join("\n"))
}

// ------------------------------------------------------------------ enrutado

/// Rutas de herramientas: `None` si la acción no es de este módulo.
pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Option<Response>, AppError> {
    if segments.first() != Some(&"ai") {
        return Ok(None);
    }
    // Biblioteca en Drive (cualquier método; submódulo para reutilizar `Dv` y el estado de carpetas)
    if segments.get(1) == Some(&"library") {
        return library::route(state, user, ctx, segments).await.map(Some);
    }
    if ctx.method != axum::http::Method::POST {
        return Ok(None);
    }
    Ok(Some(match segments.get(1).copied().unwrap_or("") {
        "wikidata" => wikidata(state, user, ctx).await?,
        "files" => files(state, user, ctx).await?,
        "upload" => upload_user(state, user, ctx).await?,
        "memory" => memory(state, user, ctx).await?,
        _ => return Ok(None),
    }))
}

mod library;

#[allow(dead_code)]
fn _unused(_: Map<String, Value>) {}
