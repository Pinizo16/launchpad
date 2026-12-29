//! Biblioteca de la IA en Google Drive (`ai/library/*` de `_ai.php`).
//!
//! La biblioteca vive en «Launchpad/AI» (la misma carpeta que usan la memoria y los archivos de la IA):
//!   Launchpad/AI/notes    notas, chats guardados y documentos subidos
//!   Launchpad/AI/images   imágenes subidas
//!   Launchpad/AI/prompts  prompts
//! Antes era una carpeta aparte «Launchpad IA» (plana). Se migra sola, por tandas, en cada carga de la
//! biblioteca. Si el usuario elige su PROPIA carpeta, se respeta (modo «custom», plano).
//!
//! Rutas: `GET ai/library`, `POST ai/library/save`, `GET ai/library/read?id=`, `POST ai/library/delete`
//! y `POST ai/library/folder` (`mode: set|reset`).
//!
//! Es un submódulo de `ai_tools` para reutilizar su cliente de Drive (`Dv`) y el estado de carpetas.
//! Los errores de Drive salen como `{error, code:"drive_error"}` (502 si es del servidor, 400 si no),
//! igual que en PHP.

use std::collections::HashMap;
use std::time::Instant;

use axum::http::StatusCode;

use super::*;

const LIB_LEGACY_NAME: &str = "Launchpad IA";
const LIB_SUBS: [&str; 3] = ["notes", "images", "prompts"];
const LIB_FIELDS: &str = "id,name,mimeType,modifiedTime,size,appProperties,webViewLink,parents";
const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3/files";
const LIB_TIMEOUT: u64 = 60;

/// Error de la biblioteca: de Drive (herramienta) o una respuesta HTTP ya montada.
enum LErr {
    Drive(String),
    Http(AppError),
}

impl From<TErr> for LErr {
    fn from(e: TErr) -> Self {
        LErr::Drive(e.0)
    }
}

impl From<AppError> for LErr {
    fn from(e: AppError) -> Self {
        LErr::Http(e)
    }
}

type LRes<T> = Result<T, LErr>;

fn http_err(status: u16, body: Value) -> LErr {
    LErr::Http(AppError::Custom(
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
        body,
    ))
}

/// `{error, code:"drive_error"}` con el estado de PHP: 502 si falla el servidor de Drive, si no 400.
fn drive_fail(code: u16, raw: &str, fallback: &str) -> LErr {
    let msg = drive_message(raw, fallback);
    http_err(if code >= 500 { 502 } else { 400 }, json!({ "error": msg, "code": "drive_error" }))
}

fn drive_message(raw: &str, fallback: &str) -> String {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("error")?.get("message")?.as_str().map(str::to_string))
        .unwrap_or_else(|| fallback.to_string())
}

fn into_response(r: LRes<Response>) -> Result<Response, AppError> {
    match r {
        Ok(res) => Ok(res),
        Err(LErr::Http(e)) => Err(e),
        // `lp_ai_lib_fail`: 502 con el mensaje de la excepción
        Err(LErr::Drive(m)) => Err(AppError::Custom(
            StatusCode::BAD_GATEWAY,
            json!({ "error": m, "code": "drive_error" }),
        )),
    }
}

fn need_id(v: Option<&Value>) -> LRes<String> {
    v.and_then(Value::as_str)
        .and_then(drive_id)
        .ok_or_else(|| http_err(400, json!({ "error": "Identificador de Drive no válido" })))
}

// ------------------------------------------------------------------ ajustes y estado

async fn settings_ids(state: &AppState, uid: &str) -> LRes<(String, String)> {
    let row = sqlx::query_as::<_, (String, String)>(
        "SELECT library_folder_id, library_legacy_id FROM ai_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| LErr::Drive(sql_err(e).0))?;
    Ok(row.unwrap_or_default())
}

/// Cambia `library_folder_id` y/o `library_legacy_id` (crea la fila de ajustes si no existe).
async fn set_settings(state: &AppState, uid: &str, folder: Option<&str>, legacy: Option<&str>) -> LRes<()> {
    sqlx::query(
        "INSERT INTO ai_settings (user_id, library_folder_id, library_legacy_id) \
         VALUES ($1::uuid, COALESCE($2, ''), COALESCE($3, '')) \
         ON CONFLICT (user_id) DO UPDATE SET \
             library_folder_id = COALESCE($2, ai_settings.library_folder_id), \
             library_legacy_id = COALESCE($3, ai_settings.library_legacy_id), \
             updated_at = now()",
    )
    .bind(uid)
    .bind(folder)
    .bind(legacy)
    .execute(&state.pool)
    .await
    .map_err(|e| LErr::Drive(sql_err(e).0))?;
    Ok(())
}

async fn load_subs(state: &AppState, uid: &str) -> LRes<HashMap<String, String>> {
    let v = sqlx::query_scalar::<_, String>("SELECT lib_sub::text FROM ai_drive_state WHERE user_id = $1::uuid")
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| LErr::Drive(sql_err(e).0))?;
    let j: Value = v.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    Ok(LIB_SUBS
        .iter()
        .filter_map(|n| {
            j.get(*n)
                .and_then(Value::as_str)
                .map(|id| (n.to_string(), id.to_string()))
        })
        .collect())
}

async fn save_subs(state: &AppState, uid: &str, subs: &HashMap<String, String>) -> LRes<()> {
    let j = json!({
        "notes": subs.get("notes"),
        "images": subs.get("images"),
        "prompts": subs.get("prompts"),
    });
    sqlx::query(
        "INSERT INTO ai_drive_state (user_id, lib_sub) VALUES ($1::uuid, $2::jsonb) \
         ON CONFLICT (user_id) DO UPDATE SET lib_sub = EXCLUDED.lib_sub",
    )
    .bind(uid)
    .bind(j.to_string())
    .execute(&state.pool)
    .await
    .map_err(|e| LErr::Drive(sql_err(e).0))?;
    Ok(())
}

// ------------------------------------------------------------------ contexto

struct LibCtx {
    managed: bool,
    root: String,
    subs: HashMap<String, String>,
    legacy: String,
    allowed: Vec<String>,
    custom: String,
}

impl LibCtx {
    fn payload(&self) -> Value {
        json!({
            "folder": folder_info(&self.root),
            "folders": if self.managed { json!(self.subs) } else { Value::Null },
            "managed": self.managed,
        })
    }
}

fn folder_info(id: &str) -> Value {
    json!({ "id": id, "link": format!("https://drive.google.com/drive/folders/{id}") })
}

/// Ids de notes/images/prompts. `verify=true` comprueba en Drive y crea lo que falte; si no, usa los guardados.
async fn subfolders(dv: &Dv<'_>, verify: bool) -> LRes<(String, HashMap<String, String>)> {
    let have = load_subs(dv.state, dv.uid).await?;
    let complete = LIB_SUBS
        .iter()
        .all(|n| have.get(*n).is_some_and(|id| drive_id(id).is_some()));
    if complete && !verify {
        let root = load_state(dv.state, dv.uid).await?.root;
        return Ok((root, have));
    }
    let Some(root) = root_folder(dv, true).await? else {
        return Err(LErr::Drive("Could not create the AI folder in Google Drive.".into()));
    };
    let _g = user_lock(dv.uid, "ai-drive").await;
    let url = reqwest::Url::parse_with_params(
        &format!("{API}files"),
        &[
            (
                "q",
                format!(
                    "'{root}' in parents and mimeType = '{FOLDER_MIME}' and trashed = false and (name = 'notes' or name = 'images' or name = 'prompts')"
                ),
            ),
            ("pageSize", "50".to_string()),
            ("fields", "files(id,name)".to_string()),
            ("orderBy", "createdTime".to_string()),
        ],
    )
    .map_err(|_| LErr::Http(AppError::Internal))?
    .to_string();
    let d = dv.json(Method::GET, &url, None).await?;
    let mut found: HashMap<String, String> = HashMap::new();
    for f in d.get("files").and_then(Value::as_array).into_iter().flatten() {
        let n = f.get("name").and_then(Value::as_str).unwrap_or("");
        if LIB_SUBS.contains(&n) && !found.contains_key(n) {
            found.insert(n.to_string(), fid(f));
        }
    }
    for n in LIB_SUBS {
        if !found.contains_key(n) {
            let f = dv.mkfolder(&root, n, None).await?;
            found.insert(n.to_string(), fid(&f));
        }
    }
    save_subs(dv.state, dv.uid, &found).await?;
    Ok((root, found))
}

/// Contexto de la biblioteca. `verify=true` (carga de la lista): comprueba carpetas en Drive, crea lo que
/// falte y detecta la carpeta antigua. `verify=false` (leer/guardar/borrar): usa los ids guardados.
async fn context(dv: &Dv<'_>, verify: bool) -> LRes<LibCtx> {
    let (mut custom, mut legacy) = settings_ids(dv.state, dv.uid).await?;
    if !custom.is_empty() && drive_id(&custom).is_none() {
        custom.clear();
    }
    if !custom.is_empty() && verify {
        let (code, raw) = dv
            .raw(
                Method::GET,
                &format!("{API}files/{custom}?fields=id,name,mimeType,trashed"),
                Body::None,
                &[],
            )
            .await?;
        let f: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let gone = code == 404
            || (is_container(&f)
                && (f.get("trashed").is_some_and(php_bool)
                    || f.get("mimeType").and_then(Value::as_str) != Some(FOLDER_MIME)));
        if code >= 400 && code != 404 {
            return Err(drive_fail(code, &raw, "No se pudo comprobar la carpeta de la biblioteca"));
        }
        if gone {
            set_settings(dv.state, dv.uid, Some(""), None).await?;
            custom.clear();
        } else if is_container(&f) && f.get("name").and_then(Value::as_str) == Some(LIB_LEGACY_NAME) {
            // La carpeta antigua «Launchpad IA»: la biblioteca pasa a Launchpad AI y sus archivos se mueven
            set_settings(dv.state, dv.uid, Some(""), Some(&custom)).await?;
            legacy = custom.clone();
            custom.clear();
        }
    }
    if !custom.is_empty() {
        return Ok(LibCtx {
            managed: false,
            root: custom.clone(),
            subs: HashMap::new(),
            legacy: String::new(),
            allowed: vec![custom.clone()],
            custom,
        });
    }
    let (root, subs) = subfolders(dv, verify).await?;
    let mut allowed: Vec<String> = LIB_SUBS.iter().filter_map(|n| subs.get(*n).cloned()).collect();
    if !legacy.is_empty() && drive_id(&legacy).is_some() {
        allowed.push(legacy.clone());
    } else {
        legacy.clear();
    }
    Ok(LibCtx { managed: true, root, subs, legacy, allowed, custom: String::new() })
}

/// Carpeta de destino para un archivo nuevo.
fn target(ctx: &LibCtx, kind: &str, mime: &str) -> String {
    if !ctx.managed {
        return ctx.custom.clone();
    }
    let sub = if mime.starts_with("image/") {
        "images"
    } else if kind == "prompt" {
        "prompts"
    } else {
        "notes"
    };
    ctx.subs.get(sub).cloned().unwrap_or_default()
}

/// Mueve (por tandas, con límite de tiempo) los archivos de la carpeta antigua a la nueva estructura.
/// Cuando queda vacía la envía a la papelera de Drive (recuperable) y deja de ser «legacy».
async fn migrate(dv: &Dv<'_>, ctx: &LibCtx, deadline: Instant) -> LRes<()> {
    let legacy = ctx.legacy.as_str();
    if legacy.is_empty() || !ctx.managed {
        return Ok(());
    }
    let list = |q: String, size: &str, fields: &str| -> String {
        reqwest::Url::parse_with_params(
            &format!("{API}files"),
            &[("q", q), ("pageSize", size.to_string()), ("fields", fields.to_string())],
        )
        .map(|u| u.to_string())
        .unwrap_or_default()
    };
    for _round in 0..20 {
        if Instant::now() > deadline {
            return Ok(());
        }
        let url = list(
            format!("'{legacy}' in parents and trashed = false and mimeType != '{FOLDER_MIME}'"),
            "25",
            "files(id,name,mimeType,appProperties)",
        );
        let (code, raw) = dv.raw(Method::GET, &url, Body::None, &[]).await?;
        if code == 404 {
            set_settings(dv.state, dv.uid, None, Some("")).await?;
            return Ok(());
        }
        if code >= 400 {
            return Ok(()); // se reintenta en la próxima carga
        }
        let d: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let files: Vec<Value> = d.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
        if files.is_empty() {
            // ¿queda algo más (subcarpetas)? Si no, la carpeta antigua ya sobra
            let url2 = list(format!("'{legacy}' in parents and trashed = false"), "1", "files(id)");
            let (c2, r2) = dv.raw(Method::GET, &url2, Body::None, &[]).await?;
            if c2 < 400 {
                let rest: Value = serde_json::from_str(&r2).unwrap_or(Value::Null);
                let empty = rest.get("files").and_then(Value::as_array).map_or(true, |a| a.is_empty());
                if empty {
                    dv.raw(
                        Method::PATCH,
                        &format!("{API}files/{legacy}"),
                        Body::Json(json!({ "trashed": true })),
                        &[],
                    )
                    .await?;
                }
                // con subcarpetas ajenas dentro: no se toca, pero se deja de migrar
                set_settings(dv.state, dv.uid, None, Some("")).await?;
            }
            return Ok(());
        }
        for f in files {
            if Instant::now() > deadline {
                return Ok(());
            }
            let id = fid(&f);
            if drive_id(&id).is_none() {
                continue;
            }
            let kind = f.pointer("/appProperties/lp_kind").and_then(Value::as_str).unwrap_or("");
            let mime = f.get("mimeType").and_then(Value::as_str).unwrap_or("");
            let dest = target(ctx, kind, mime);
            let name = f.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("archivo");
            dv.raw(
                Method::PATCH,
                &format!(
                    "{API}files/{id}?addParents={}&removeParents={}&fields=id",
                    rawurlencode(&dest),
                    rawurlencode(legacy)
                ),
                Body::Json(json!({ "name": name })),
                &[],
            )
            .await?;
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ elementos

fn item(f: &Value) -> Value {
    let ap = f.get("appProperties").filter(|v| is_container(v)).cloned().unwrap_or(Value::Null);
    let kind = match ap.get("lp_kind").and_then(Value::as_str) {
        Some(k @ ("prompt" | "note" | "chat")) => k,
        _ => "file",
    };
    let tags: Vec<String> = ap
        .get("lp_tags")
        .and_then(Value::as_str)
        .unwrap_or("")
        .split(',')
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .take(10)
        .collect();
    let mime = f.get("mimeType").and_then(Value::as_str).unwrap_or("");
    json!({
        "id": f.get("id").and_then(Value::as_str).unwrap_or(""),
        "name": f.get("name").and_then(Value::as_str).unwrap_or(""),
        "kind": kind,
        "tags": tags,
        "mime": mime,
        "size": fsize(f),
        "modified": f.get("modifiedTime").and_then(Value::as_str).unwrap_or(""),
        "link": f.get("webViewLink").and_then(Value::as_str).unwrap_or(""),
        "src": ap.get("lp_src").and_then(Value::as_str).unwrap_or(""),
        "image": mime.starts_with("image/"),
    })
}

/// Comprueba que el archivo existe, no está en la papelera y está en una carpeta de la biblioteca.
async fn lib_file(dv: &Dv<'_>, id: &str, allowed: &[String]) -> LRes<Value> {
    let (code, raw) = dv
        .raw(
            Method::GET,
            &format!("{API}files/{id}?fields={}", rawurlencode(&format!("{LIB_FIELDS},trashed"))),
            Body::None,
            &[],
        )
        .await?;
    if code >= 400 {
        return Err(http_err(
            if code == 404 { 404 } else { 400 },
            json!({ "error": drive_message(&raw, "Archivo no encontrado"), "code": "drive_error" }),
        ));
    }
    let f: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let in_lib = f
        .get("parents")
        .and_then(Value::as_array)
        .is_some_and(|ps| ps.iter().filter_map(Value::as_str).any(|p| allowed.iter().any(|a| a == p)));
    if !is_container(&f) || f.get("trashed").is_some_and(php_bool) || !in_lib {
        return Err(http_err(403, json!({ "error": "El archivo no pertenece a la biblioteca" })));
    }
    Ok(f)
}

/// appProperties del archivo: tipo, etiquetas (máx. 10, sin comas) y origen.
fn props(body: &Value) -> Value {
    let kind = match body.get("kind").and_then(Value::as_str) {
        Some(k @ ("prompt" | "note" | "chat")) => k,
        _ => "note",
    };
    let mut tags: Vec<String> = Vec::new();
    if let Some(list) = body.get("tags").and_then(Value::as_array) {
        for t in list.iter().take(10) {
            let t = clean_text(t, 24).replace(',', " ");
            let t = t.trim().to_string();
            if !t.is_empty() && !tags.contains(&t) {
                tags.push(t);
            }
        }
    }
    let joined = cut_utf8(&tags.join(","), 100).to_string();
    let mut p = json!({ "lp_kind": kind, "lp_tags": if joined.is_empty() { "-".to_string() } else { joined } });
    let src = clean_text(body.get("src").unwrap_or(&Value::Null), 60);
    let src = cut_utf8(&src, 100);
    if !src.is_empty() {
        p["lp_src"] = json!(src);
    }
    p
}

/// Subida multipart (crear o actualizar) del contenido Markdown.
async fn multipart(
    dv: &Dv<'_>,
    file_id: Option<&str>,
    meta: &Value,
    content: &str,
    query: &[(&str, String)],
) -> LRes<(u16, String)> {
    let boundary = format!("lp_{}", random_hex(8));
    let body = format!(
        "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{}\r\n--{boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n{content}\r\n--{boundary}--",
        meta
    );
    let fields = rawurlencode(LIB_FIELDS);
    let mut url = match file_id {
        None => format!("{UPLOAD}?uploadType=multipart&fields={fields}"),
        Some(id) => format!("{UPLOAD}/{id}?uploadType=multipart&fields={fields}"),
    };
    for (k, v) in query {
        url.push_str(&format!("&{k}={}", rawurlencode(v)));
    }
    let method = if file_id.is_none() { Method::POST } else { Method::PATCH };
    let ct = format!("multipart/related; boundary={boundary}");
    Ok(dv.raw(method, &url, Body::Raw(body.into_bytes(), ct), &[]).await?)
}

// ------------------------------------------------------------------ rutas

async fn list(dv: &Dv<'_>) -> LRes<Response> {
    let t0 = Instant::now();
    let ctx = context(dv, true).await?;
    // Migración desde «Launchpad IA»: una tanda de ~12 s por carga; el resto, en las siguientes
    migrate(dv, &ctx, t0 + std::time::Duration::from_secs(12)).await?;
    let ctx = context(dv, false).await?;
    let parents: Vec<String> = ctx.allowed.iter().map(|p| format!("'{p}' in parents")).collect();
    let q = format!(
        "({}) and trashed = false and mimeType != '{FOLDER_MIME}'",
        parents.join(" or ")
    );
    let mut items: Vec<Value> = Vec::new();
    let mut page = String::new();
    for _ in 0..5 {
        let mut params = vec![
            ("q", q.clone()),
            ("pageSize", "200".to_string()),
            ("orderBy", "modifiedTime desc".to_string()),
            ("fields", format!("nextPageToken,files({LIB_FIELDS})")),
        ];
        if !page.is_empty() {
            params.push(("pageToken", page.clone()));
        }
        let url = reqwest::Url::parse_with_params(&format!("{API}files"), &params)
            .map_err(|_| LErr::Http(AppError::Internal))?
            .to_string();
        let (code, raw) = dv.raw(Method::GET, &url, Body::None, &[]).await?;
        if code >= 400 {
            return Err(drive_fail(code, &raw, "No se pudo leer la biblioteca"));
        }
        let d: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        for f in d.get("files").and_then(Value::as_array).into_iter().flatten() {
            items.push(item(f));
        }
        page = d.get("nextPageToken").and_then(Value::as_str).unwrap_or("").to_string();
        if page.is_empty() {
            break;
        }
    }
    let mut out = json!({ "ok": true, "items": items });
    if let (Some(o), Some(p)) = (out.as_object_mut(), ctx.payload().as_object()) {
        o.extend(p.clone());
    }
    Ok(json_ok(out))
}

/// Nombre de archivo: sin caracteres reservados ni de control, con espacios colapsados.
fn clean_name(raw: &str) -> String {
    let replaced: String = raw
        .chars()
        .map(|c| if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (c as u32) < 0x20 { ' ' } else { c })
        .collect();
    replaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn save(dv: &Dv<'_>, body: &Value) -> LRes<Response> {
    if !is_container(body) {
        return Err(http_err(400, json!({ "error": "Invalid JSON" })));
    }
    let mut name = clean_name(&clean_text(body.get("name").unwrap_or(&Value::Null), 150));
    if name.is_empty() {
        return Err(http_err(400, json!({ "error": "Ponle un nombre" })));
    }
    let lower = name.to_lowercase();
    if !(lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".txt")) {
        name.push_str(".md");
    }
    let content = clean_text(body.get("content").unwrap_or(&Value::Null), 1_000_000);
    let ctx = context(dv, false).await?;
    let p = props(body);
    let tgt = target(&ctx, p["lp_kind"].as_str().unwrap_or("note"), "text/markdown");
    let existing = match body.get("id").and_then(Value::as_str) {
        Some(s) if !s.is_empty() => Some(need_id(body.get("id"))?),
        _ => None,
    };
    let (code, raw) = if let Some(id) = existing {
        let cur = lib_file(dv, &id, &ctx.allowed).await?;
        let parents: Vec<String> = cur
            .get("parents")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|p| p.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let mut query: Vec<(&str, String)> = Vec::new();
        if ctx.managed && !parents.contains(&tgt) {
            // Cambió el tipo (p. ej. nota → prompt): el archivo se mueve a su carpeta
            let remove: Vec<&str> = parents
                .iter()
                .filter(|p| ctx.allowed.contains(p))
                .map(String::as_str)
                .collect();
            query.push(("addParents", tgt.clone()));
            query.push(("removeParents", remove.join(",")));
        }
        multipart(dv, Some(&id), &json!({ "name": name, "appProperties": p }), &content, &query).await?
    } else {
        multipart(
            dv,
            None,
            &json!({ "name": name, "parents": [tgt], "mimeType": "text/markdown", "appProperties": p }),
            &content,
            &[],
        )
        .await?
    };
    if code >= 400 {
        return Err(drive_fail(code, &raw, "No se pudo guardar en Drive"));
    }
    let f: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    Ok(json_ok(json!({ "ok": true, "item": item(&f) })))
}

const TEXT_EXT: [&str; 36] = [
    "md", "markdown", "txt", "csv", "tsv", "json", "xml", "htm", "html", "css", "js", "ts", "jsx", "tsx", "py",
    "java", "c", "cpp", "h", "cs", "go", "rs", "php", "rb", "sh", "sql", "yml", "yaml", "toml", "ini", "log",
    "tex", "srt", "vtt", "bat", "ps1",
];

async fn read(dv: &Dv<'_>, query_id: Option<&str>) -> LRes<Response> {
    let ctx = context(dv, false).await?; // sin comprobar carpetas en Drive: 2 llamadas en vez de 3
    let id = need_id(query_id.map(|s| json!(s)).as_ref())?;
    let f = lib_file(dv, &id, &ctx.allowed).await?;
    let mime = f.get("mimeType").and_then(Value::as_str).unwrap_or("").to_string();
    let name = f.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    let url = if mime.starts_with("application/vnd.google-apps.") {
        match mime.as_str() {
            "application/vnd.google-apps.document" => {
                format!("{API}files/{id}/export?mimeType={}", rawurlencode("text/plain"))
            }
            "application/vnd.google-apps.spreadsheet" => {
                format!("{API}files/{id}/export?mimeType={}", rawurlencode("text/csv"))
            }
            _ => {
                return Err(http_err(
                    415,
                    json!({ "error": "Este tipo de archivo no se puede usar como contexto" }),
                ))
            }
        }
    } else {
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        let text_like = mime.starts_with("text/")
            || ["application/json", "application/xml", "application/javascript", "application/x-yaml", "application/x-sh"]
                .contains(&mime.as_str())
            || TEXT_EXT.contains(&ext.as_str());
        if !text_like {
            return Err(http_err(415, json!({ "error": "Solo se pueden usar archivos de texto como contexto" })));
        }
        if fsize(&f) > 1_048_576 {
            return Err(http_err(413, json!({ "error": "El archivo supera 1 MB" })));
        }
        format!("{API}files/{id}?alt=media")
    };
    let (code, raw) = dv.raw(Method::GET, &url, Body::None, &[]).await?;
    if code >= 400 {
        return Err(drive_fail(code, &raw, "No se pudo leer el archivo"));
    }
    let truncated = raw.len() > 300_000;
    let text: String = if truncated { raw.chars().take(300_000).collect() } else { raw };
    Ok(json_ok(json!({
        "ok": true, "name": name, "content": text, "truncated": truncated, "item": item(&f)
    })))
}

async fn delete(dv: &Dv<'_>, body: &Value) -> LRes<Response> {
    let ctx = context(dv, false).await?;
    let id = need_id(body.get("id"))?;
    lib_file(dv, &id, &ctx.allowed).await?;
    let (code, raw) = dv
        .raw(
            Method::PATCH,
            &format!("{API}files/{id}"),
            Body::Json(json!({ "trashed": true })),
            &[],
        )
        .await?;
    if code >= 400 {
        return Err(drive_fail(code, &raw, "No se pudo eliminar"));
    }
    Ok(json_ok(json!({ "ok": true })))
}

async fn folder(dv: &Dv<'_>, body: &Value) -> LRes<Response> {
    match body.get("mode").and_then(Value::as_str).unwrap_or("") {
        "set" => {
            let id = need_id(body.get("id"))?;
            let (code, raw) = dv
                .raw(
                    Method::GET,
                    &format!("{API}files/{id}?fields=id,mimeType,trashed"),
                    Body::None,
                    &[],
                )
                .await?;
            let f: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            if code >= 400
                || !is_container(&f)
                || f.get("trashed").is_some_and(php_bool)
                || f.get("mimeType").and_then(Value::as_str) != Some(FOLDER_MIME)
            {
                let msg = if code >= 400 {
                    drive_message(&raw, "No se pudo acceder a esa carpeta")
                } else {
                    "Elige una carpeta válida de Drive".to_string()
                };
                return Err(http_err(400, json!({ "error": msg })));
            }
            set_settings(dv.state, dv.uid, Some(&id), Some("")).await?;
            Ok(json_ok(json!({ "ok": true, "folder": folder_info(&id), "folders": Value::Null, "managed": false })))
        }
        "reset" => {
            set_settings(dv.state, dv.uid, Some(""), None).await?;
            let ctx = context(dv, true).await?;
            let mut out = json!({ "ok": true });
            if let (Some(o), Some(p)) = (out.as_object_mut(), ctx.payload().as_object()) {
                o.extend(p.clone());
            }
            Ok(json_ok(out))
        }
        _ => Err(http_err(400, json!({ "error": "Modo no válido" }))),
    }
}

/// `ai/library[/save|read|delete|folder]`.
pub(super) async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let sub = segments.get(2).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    let dv = Dv { state, uid: &user.id, dl: Deadline::new(LIB_TIMEOUT) };
    let res = match (sub, method.as_str()) {
        ("", "GET") => list(&dv).await,
        ("save", "POST") => {
            let b = body_json(&ctx.json_body().await?);
            save(&dv, &b).await
        }
        ("read", "GET") => read(&dv, ctx.query.get("id").map(String::as_str)).await,
        ("delete", "POST") => {
            let b = body_json(&ctx.json_body().await?);
            delete(&dv, &b).await
        }
        ("folder", "POST") => {
            let b = body_json(&ctx.json_body().await?);
            folder(&dv, &b).await
        }
        _ => Err(http_err(404, json!({ "error": "Ruta de biblioteca desconocida" }))),
    };
    into_response(res)
}
