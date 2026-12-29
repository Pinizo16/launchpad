//! Pestaña de IAs (núcleo): ajustes y proveedores, API keys cifradas, modelos, proxy de chat con streaming
//! (OpenAI-compatible, Anthropic y Google Gemini) e historial de conversaciones.
//! Port de la primera mitad de `_ai.php`.
//!
//! Migrado: `ai/settings`, `ai/key`, `ai/models`, `ai/chat`, `ai/chats`, `ai/chat-get`, `ai/chat-save`,
//! `ai/chat-meta`, `ai/chat-delete`, `ai/search`, `ai/wipe`, `ai/custom-test` (y proveedores `custom`),
//! `ai/insights`, `ai/suggestions` (plus `ai_tools`, `ai_web`, `ai_x`, `ai_rec`).
//!
//! Seguridad (como en PHP): las API keys nunca vuelven al navegador (solo los 4 últimos caracteres),
//! se guardan cifradas con `LP_TOKEN_KEY` y las URL de proveedor deben ser https hacia IP públicas
//! (la IP comprobada se fija en la conexión para evitar DNS rebinding).

pub(crate) mod ai_custom;
pub(crate) mod ai_rec;
pub(crate) mod ai_tools;
pub(crate) mod ai_web;
pub(crate) mod ai_x;

use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};

use axum::{
    body::{Body, Bytes},
    http::header,
    response::Response,
};
use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    Engine,
};
use serde_json::{json, Map, Value};
use tokio_stream::wrappers::UnboundedReceiverStream;

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google,
    infra::util::{
        clean_id, clean_str, clean_text, is_container, numeric_f64, php_bool, php_int, random_hex,
        text_of, trim_php, unix_ms, values,
    },
    AppState,
};

const MAX_CHATS: i64 = 400;
const MAX_MESSAGES: usize = 1000;
const MAX_ATTACH_BYTES: usize = 5_242_880;
const PROVIDER_TYPES: [&str; 4] = ["openai", "anthropic", "gemini", "custom"];
const IMAGE_MIMES: [&str; 4] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
        body,
    )
}

fn bad(msg: &str) -> AppError {
    AppError::BadRequest(msg.to_string())
}

pub(crate) fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(is_container)
        .unwrap_or(Value::Null)
}

fn b64_ok(s: &str) -> bool {
    STANDARD.decode(s).is_ok() || STANDARD_NO_PAD.decode(s).is_ok()
}

/// `lp_ai_clean_model`.
pub(crate) fn clean_model(v: Option<&Value>) -> String {
    let s = v.and_then(Value::as_str).map_or("", trim_php);
    if (1..=120).contains(&s.len())
        && s.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'/' | b'@' | b'+' | b'-')
        })
    {
        s.to_string()
    } else {
        String::new()
    }
}

/// `lp_ai_chat_id`: 6-64 caracteres `[A-Za-z0-9_-]`.
fn chat_id(v: Option<&Value>) -> String {
    match v.and_then(Value::as_str) {
        Some(s)
            if (6..=64).contains(&s.len())
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
        {
            s.to_string()
        }
        _ => String::new(),
    }
}

fn ai_ts(v: Option<&Value>, def: i64) -> i64 {
    match v {
        Some(x) if numeric_f64(x).is_some() => php_int(x).max(0),
        _ => def,
    }
}

// ------------------------------------------------------------------ ajustes

#[derive(Clone)]
pub(crate) struct Provider {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub preset: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub default_model: String,
    pub or_catalog: String,
    pub custom: Option<Value>,
}

#[derive(Clone)]
struct Persona {
    id: String,
    name: String,
    prompt: String,
}

#[derive(Clone)]
struct Tools {
    confirm_js: bool,
    memory_recall: bool,
    progress: bool,
    max_rounds: i32,
    max_calls: i32,
    turn_seconds: i32,
}

#[derive(Clone)]
struct Settings {
    providers: Vec<Provider>,
    active_provider: String,
    active_model: String,
    temperature: Option<f64>,
    max_tokens: Option<i32>,
    context_messages: Option<i32>,
    personas: Vec<Persona>,
    active_persona: String,
    auto_title: bool,
    show_reasoning: bool,
    streaming: bool,
    enter_to_send: bool,
    tools: Tools,
    search_provider: String,
    searx_url: String,
    insights: Value,
    library_folder_id: String,
    library_legacy_id: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            providers: Vec::new(),
            active_provider: String::new(),
            active_model: String::new(),
            temperature: None,
            max_tokens: None,
            context_messages: None,
            personas: Vec::new(),
            active_persona: String::new(),
            auto_title: true,
            show_reasoning: true,
            streaming: true,
            enter_to_send: true,
            tools: Tools {
                confirm_js: false,
                memory_recall: true,
                progress: true,
                max_rounds: 30,
                max_calls: 40,
                turn_seconds: 600,
            },
            search_provider: "auto".to_string(),
            searx_url: String::new(),
            insights: json!({ "items": [], "ts": 0 }),
            library_folder_id: String::new(),
            library_legacy_id: String::new(),
        }
    }
}

fn default_base(kind: &str) -> &'static str {
    match kind {
        "anthropic" => "https://api.anthropic.com/v1",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta",
        _ => "https://api.openai.com/v1",
    }
}

/// URL base de proveedor: solo https, sin credenciales ni query. Vacío si no es válida.
fn clean_base_url(u: &str) -> String {
    let u = trim_php(u);
    if u.is_empty() || u.len() > 300 {
        return String::new();
    }
    let Ok(url) = reqwest::Url::parse(u) else {
        return String::new();
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return String::new();
    }
    let Some(host) = url.host_str() else {
        return String::new();
    };
    let host = host.to_lowercase();
    if host.is_empty()
        || !host.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'[' | b']' | b':')
        })
    {
        return String::new();
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    let path = url.path().trim_end_matches('/').to_string();
    if !path.is_empty()
        && !path.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-' | b'/' | b'%')
        })
    {
        return String::new();
    }
    format!("https://{host}{port}{path}")
}

/// `lp_ai_clean_params`: (temperatura, máx. tokens).
fn clean_params(pr: Option<&Value>) -> (Option<f64>, Option<i32>) {
    let pr = pr.filter(|p| is_container(p));
    let t = pr
        .and_then(|p| p.get("temperature"))
        .and_then(numeric_f64)
        .map(|f| f.clamp(0.0, 2.0));
    let mt = pr
        .and_then(|p| p.get("maxTokens"))
        .filter(|v| numeric_f64(v).is_some() && php_int(v) >= 1)
        .map(|v| php_int(v).min(200_000) as i32);
    (t, mt)
}

fn searx_ok(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("https://") else {
        return false;
    };
    let (auth, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let (host, port) = match auth.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (auth, None),
    };
    !host.is_empty()
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && port.map_or(true, |p| {
            (2..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit())
        })
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'/' | b'-'))
}

/// `lp_ai_clean_settings`: (ajustes saneados, error).
fn clean_settings(d: &Value, prev: &Settings) -> (Settings, Option<String>) {
    let mut out = Settings {
        library_folder_id: prev.library_folder_id.clone(),
        library_legacy_id: prev.library_legacy_id.clone(),
        ..Settings::default()
    };
    if !is_container(d) {
        return (out, Some("Ajustes no válidos".to_string()));
    }
    let mut ids: Vec<String> = Vec::new();
    for p in d.get("providers").map(values).unwrap_or_default() {
        if !is_container(p) || out.providers.len() >= 20 {
            continue;
        }
        let id = clean_id(p.get("id"));
        let kind = p.get("type").and_then(Value::as_str).unwrap_or("").to_string();
        if id.is_empty() || !PROVIDER_TYPES.contains(&kind.as_str()) || ids.contains(&id) {
            continue;
        }
        let (raw_base, custom) = if kind == "custom" {
            match crate::ai::ai_custom::clean(p.get("custom")) {
                Ok((cfg, origin)) => (origin, Some(cfg)),
                Err(msg) => return (out, Some(msg)),
            }
        } else {
            (
                trim_php(p.get("baseUrl").and_then(Value::as_str).unwrap_or("")).to_string(),
                None,
            )
        };
        let base = if raw_base.is_empty() {
            default_base(&kind).to_string()
        } else {
            clean_base_url(&raw_base)
        };
        if base.is_empty() {
            return (
                out,
                Some("La URL base debe empezar por https:// y ser una dirección válida".to_string()),
            );
        }
        let mut models: Vec<String> = Vec::new();
        for m in p.get("models").map(values).unwrap_or_default().into_iter().take(300) {
            let m = clean_model(Some(m));
            if !m.is_empty() && !models.contains(&m) {
                models.push(m);
            }
        }
        let or_cat = match p.get("openRouterCatalog").and_then(Value::as_str) {
            Some(c @ ("free" | "all")) => c.to_string(),
            _ => String::new(),
        };
        let name = text_of(p.get("name"), 60);
        ids.push(id.clone());
        out.providers.push(Provider {
            id,
            name: if name.is_empty() { "IA".to_string() } else { name },
            kind,
            preset: clean_id(p.get("preset")),
            base_url: base,
            models,
            default_model: clean_model(p.get("defaultModel")),
            or_catalog: or_cat,
            custom,
        });
    }
    let act = d.get("active").filter(|a| is_container(a));
    let mut aid = clean_id(act.and_then(|a| a.get("providerId")));
    if aid.is_empty() || !ids.contains(&aid) {
        aid = out.providers.first().map(|p| p.id.clone()).unwrap_or_default();
    }
    out.active_provider = aid;
    out.active_model = clean_model(act.and_then(|a| a.get("model")));

    let pr = d.get("params");
    let (t, mt) = clean_params(pr);
    out.temperature = t;
    out.max_tokens = mt;
    out.context_messages = pr
        .and_then(|p| p.get("contextMessages"))
        .filter(|v| numeric_f64(v).is_some() && php_int(v) >= 2)
        .map(|v| php_int(v).min(400) as i32);

    for ps in d.get("personas").map(values).unwrap_or_default().into_iter().take(50) {
        if !is_container(ps) {
            continue;
        }
        let pid = clean_id(ps.get("id"));
        let name = text_of(ps.get("name"), 60);
        if pid.is_empty() || name.is_empty() || out.personas.iter().any(|x| x.id == pid) {
            continue;
        }
        out.personas.push(Persona {
            id: pid,
            name,
            prompt: text_of(ps.get("prompt"), 8000),
        });
    }
    out.active_persona = clean_id(d.get("activePersona"));
    let flag = |k: &str| d.get(k).map_or(true, php_bool);
    out.auto_title = flag("autoTitle");
    out.show_reasoning = flag("showReasoning");
    out.streaming = flag("streaming");
    out.enter_to_send = flag("enterToSend");

    let tl = d.get("tools").filter(|t| is_container(t));
    let num = |k: &str, def: i32, min: i32, max: i32| -> i32 {
        match tl.and_then(|t| t.get(k)) {
            Some(v) if numeric_f64(v).is_some() => php_int(v).clamp(min as i64, max as i64) as i32,
            _ => def,
        }
    };
    let tflag = |k: &str, def: bool| tl.and_then(|t| t.get(k)).map_or(def, php_bool);
    out.tools = Tools {
        confirm_js: tl.and_then(|t| t.get("confirmJs")).is_some_and(php_bool),
        memory_recall: tflag("memoryRecall", true),
        progress: tflag("progress", true),
        max_rounds: num("maxRounds", 30, 2, 60),
        max_calls: num("maxToolCalls", 40, 1, 100),
        turn_seconds: num("turnSeconds", 600, 30, 1800),
    };
    // Los valores antiguos por defecto (12 · 25 · 180) pasan a los nuevos
    if out.tools.max_rounds == 12 && out.tools.max_calls == 25 && out.tools.turn_seconds == 180 {
        out.tools.max_rounds = 30;
        out.tools.max_calls = 40;
        out.tools.turn_seconds = 600;
    }
    let sr = d.get("search").filter(|s| is_container(s));
    let su = trim_php(
        sr.and_then(|s| s.get("searxUrl"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    )
    .to_string();
    out.searx_url = if su.is_empty() || (su.len() <= 200 && searx_ok(&su)) { su } else { String::new() };
    out.search_provider = match sr.and_then(|s| s.get("provider")).and_then(Value::as_str) {
        Some(p @ ("auto" | "brave" | "tavily" | "searxng")) => p.to_string(),
        _ => "auto".to_string(),
    };

    // Sugerencias del panel (aceptar/rechazar en el cliente)
    let ins = d.get("insights").filter(|i| is_container(i));
    let mut items: Vec<Value> = Vec::new();
    for it in ins
        .and_then(|i| i.get("items"))
        .map(values)
        .unwrap_or_default()
        .into_iter()
        .take(20)
    {
        if !is_container(it) {
            continue;
        }
        let payload = match it.get("payload") {
            Some(p) if is_container(p) => p.clone(),
            _ => json!({}),
        };
        items.push(json!({
            "type": text_of(it.get("type"), 40),
            "title": text_of(it.get("title"), 120),
            "detail": text_of(it.get("detail"), 300),
            "payload": payload,
        }));
    }
    out.insights = json!({
        "items": items,
        "ts": ins.and_then(|i| i.get("ts")).map_or(0, php_int).max(0),
    });
    (out, None)
}

async fn load_settings(state: &AppState, uid: &str) -> Result<Settings, AppError> {
    use sqlx::Row;
    let mut s = Settings::default();
    let row = sqlx::query(
        "SELECT active_provider, active_model, temperature, max_tokens, context_messages, active_persona, \
                auto_title, show_reasoning, streaming, enter_to_send, tools_confirm_js, tools_memory_recall, \
                tools_progress, tools_max_rounds, tools_max_calls, tools_turn_seconds, search_provider, \
                searx_url, library_folder_id, library_legacy_id, insights::text AS insights \
         FROM ai_settings WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(r) = row {
        s.active_provider = r.try_get("active_provider")?;
        s.active_model = r.try_get("active_model")?;
        s.temperature = r.try_get("temperature")?;
        s.max_tokens = r.try_get("max_tokens")?;
        s.context_messages = r.try_get("context_messages")?;
        s.active_persona = r.try_get("active_persona")?;
        s.auto_title = r.try_get("auto_title")?;
        s.show_reasoning = r.try_get("show_reasoning")?;
        s.streaming = r.try_get("streaming")?;
        s.enter_to_send = r.try_get("enter_to_send")?;
        s.tools = Tools {
            confirm_js: r.try_get("tools_confirm_js")?,
            memory_recall: r.try_get("tools_memory_recall")?,
            progress: r.try_get("tools_progress")?,
            max_rounds: r.try_get("tools_max_rounds")?,
            max_calls: r.try_get("tools_max_calls")?,
            turn_seconds: r.try_get("tools_turn_seconds")?,
        };
        s.search_provider = r.try_get("search_provider")?;
        s.searx_url = r.try_get("searx_url")?;
        s.library_folder_id = r.try_get("library_folder_id")?;
        s.library_legacy_id = r.try_get("library_legacy_id")?;
        let ins: String = r.try_get("insights")?;
        s.insights = serde_json::from_str(&ins).unwrap_or_else(|_| json!({ "items": [], "ts": 0 }));
    }
    type ProvRow = (String, String, String, String, String, Vec<String>, String, String, Option<String>);
    let provs = sqlx::query_as::<_, ProvRow>(
        "SELECT client_id, name, kind, preset, base_url, models, default_model, openrouter_catalog, custom::text \
         FROM ai_providers WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    s.providers = provs
        .into_iter()
        .map(|(id, name, kind, preset, base_url, models, default_model, or_catalog, custom_raw)| Provider {
            id,
            name,
            kind,
            preset,
            base_url,
            models,
            default_model,
            or_catalog,
            custom: custom_raw.and_then(|c| serde_json::from_str(&c).ok()),
        })
        .collect();
    let pers = sqlx::query_as::<_, (String, String, String)>(
        "SELECT client_id, name, prompt FROM ai_personas WHERE user_id = $1::uuid ORDER BY pos",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    s.personas = pers
        .into_iter()
        .map(|(id, name, prompt)| Persona { id, name, prompt })
        .collect();
    Ok(s)
}

async fn save_settings(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    uid: &str,
    s: &Settings,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO ai_settings \
           (user_id, active_provider, active_model, temperature, max_tokens, context_messages, active_persona, \
            auto_title, show_reasoning, streaming, enter_to_send, tools_confirm_js, tools_memory_recall, \
            tools_progress, tools_max_rounds, tools_max_calls, tools_turn_seconds, search_provider, searx_url, \
            library_folder_id, library_legacy_id, insights, updated_at) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, \
                 $20, $21, $22::jsonb, now()) \
         ON CONFLICT (user_id) DO UPDATE SET \
            active_provider = EXCLUDED.active_provider, active_model = EXCLUDED.active_model, \
            temperature = EXCLUDED.temperature, max_tokens = EXCLUDED.max_tokens, \
            context_messages = EXCLUDED.context_messages, active_persona = EXCLUDED.active_persona, \
            auto_title = EXCLUDED.auto_title, show_reasoning = EXCLUDED.show_reasoning, \
            streaming = EXCLUDED.streaming, enter_to_send = EXCLUDED.enter_to_send, \
            tools_confirm_js = EXCLUDED.tools_confirm_js, tools_memory_recall = EXCLUDED.tools_memory_recall, \
            tools_progress = EXCLUDED.tools_progress, tools_max_rounds = EXCLUDED.tools_max_rounds, \
            tools_max_calls = EXCLUDED.tools_max_calls, tools_turn_seconds = EXCLUDED.tools_turn_seconds, \
            search_provider = EXCLUDED.search_provider, searx_url = EXCLUDED.searx_url, \
            library_folder_id = EXCLUDED.library_folder_id, library_legacy_id = EXCLUDED.library_legacy_id, \
            insights = EXCLUDED.insights, updated_at = now()",
    )
    .bind(uid)
    .bind(&s.active_provider)
    .bind(&s.active_model)
    .bind(s.temperature)
    .bind(s.max_tokens)
    .bind(s.context_messages)
    .bind(&s.active_persona)
    .bind(s.auto_title)
    .bind(s.show_reasoning)
    .bind(s.streaming)
    .bind(s.enter_to_send)
    .bind(s.tools.confirm_js)
    .bind(s.tools.memory_recall)
    .bind(s.tools.progress)
    .bind(s.tools.max_rounds)
    .bind(s.tools.max_calls)
    .bind(s.tools.turn_seconds)
    .bind(&s.search_provider)
    .bind(&s.searx_url)
    .bind(&s.library_folder_id)
    .bind(&s.library_legacy_id)
    .bind(s.insights.to_string())
    .execute(&mut **tx)
    .await?;

    sqlx::query("DELETE FROM ai_providers WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, p) in s.providers.iter().enumerate() {
        sqlx::query(
            "INSERT INTO ai_providers \
               (user_id, client_id, pos, name, kind, preset, base_url, models, default_model, openrouter_catalog, custom) \
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)",
        )
        .bind(uid)
        .bind(&p.id)
        .bind(i as i32)
        .bind(&p.name)
        .bind(&p.kind)
        .bind(&p.preset)
        .bind(&p.base_url)
        .bind(p.models.clone())
        .bind(&p.default_model)
        .bind(&p.or_catalog)
        .bind(p.custom.as_ref().map(Value::to_string))
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query("DELETE FROM ai_personas WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&mut **tx)
        .await?;
    for (i, p) in s.personas.iter().enumerate() {
        sqlx::query(
            "INSERT INTO ai_personas (user_id, client_id, pos, name, prompt) VALUES ($1::uuid, $2, $3, $4, $5)",
        )
        .bind(uid)
        .bind(&p.id)
        .bind(i as i32)
        .bind(&p.name)
        .bind(&p.prompt)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

fn provider_json(p: &Provider) -> Value {
    let mut obj = json!({
        "id": p.id, "name": p.name, "type": p.kind, "preset": p.preset, "baseUrl": p.base_url,
        "models": p.models, "defaultModel": p.default_model, "openRouterCatalog": p.or_catalog,
    });
    if let Some(c) = &p.custom {
        obj["custom"] = c.clone();
    }
    obj
}

/// `lp_ai_settings_public`: ajustes + qué proveedores tienen clave (solo los 4 últimos caracteres).
async fn settings_public(state: &AppState, uid: &str) -> Result<Value, AppError> {
    let s = load_settings(state, uid).await?;
    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT key_id, hint FROM ai_keys WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    let mut keys = Map::new();
    let mut search_keys = Map::new();
    for (kid, hint) in rows {
        if let Some(web) = kid.strip_prefix("web:") {
            if web == "brave" || web == "tavily" {
                search_keys.insert(web.to_string(), json!(hint));
            }
        } else if s.providers.iter().any(|p| p.id == kid) {
            keys.insert(kid, json!({ "hint": hint }));
        }
    }
    Ok(json!({
        "insights": s.insights,
        "providers": s.providers.iter().map(provider_json).collect::<Vec<_>>(),
        "active": { "providerId": s.active_provider, "model": s.active_model },
        "params": {
            "temperature": s.temperature,
            "maxTokens": s.max_tokens,
            "contextMessages": s.context_messages,
        },
        "personas": s.personas.iter()
            .map(|p| json!({ "id": p.id, "name": p.name, "prompt": p.prompt }))
            .collect::<Vec<_>>(),
        "activePersona": s.active_persona,
        "autoTitle": s.auto_title,
        "showReasoning": s.show_reasoning,
        "streaming": s.streaming,
        "enterToSend": s.enter_to_send,
        "tools": {
            "confirmJs": s.tools.confirm_js,
            "memoryRecall": s.tools.memory_recall,
            "progress": s.tools.progress,
            "maxRounds": s.tools.max_rounds,
            "maxToolCalls": s.tools.max_calls,
            "turnSeconds": s.tools.turn_seconds,
        },
        "search": { "provider": s.search_provider, "searxUrl": s.searx_url },
        "keys": keys,
        "searchKeys": search_keys,
    }))
}

async fn settings(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    if ctx.method == axum::http::Method::GET {
        return Ok(json_ok(settings_public(state, uid).await?));
    }
    let b = body_json(&ctx.json_body().await?);
    if !is_container(&b) {
        return Err(bad("Invalid JSON"));
    }
    let prev = load_settings(state, uid).await?;
    let (clean, e) = clean_settings(&b, &prev);
    if let Some(msg) = e {
        return Err(bad(&msg));
    }
    let mut tx = state.pool.begin().await?;
    save_settings(&mut tx, uid, &clean).await?;
    // Proveedores eliminados: se borra también su clave (las de búsqueda web se conservan)
    let keep: Vec<String> = clean.providers.iter().map(|p| p.id.clone()).collect();
    sqlx::query(
        "DELETE FROM ai_keys WHERE user_id = $1::uuid AND key_id NOT LIKE 'web:%' AND NOT (key_id = ANY($2))",
    )
    .bind(uid)
    .bind(keep)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json_ok(settings_public(state, uid).await?))
}

// ------------------------------------------------------------------ API keys

pub(crate) async fn load_key(state: &AppState, uid: &str, key_id: &str) -> Result<Option<String>, AppError> {
    let Some(tk) = state.config.token_key.as_deref() else {
        return Ok(None);
    };
    let payload = sqlx::query_scalar::<_, String>(
        "SELECT payload_enc FROM ai_keys WHERE user_id = $1::uuid AND key_id = $2",
    )
    .bind(uid)
    .bind(key_id)
    .fetch_optional(&state.pool)
    .await?;
    Ok(payload
        .and_then(|p| google::decrypt_tokens(tk, &p))
        .and_then(|v| v.get("key").and_then(Value::as_str).map(str::to_string))
        .filter(|k| !k.is_empty()))
}

async fn key(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    if !is_container(&b) {
        return Err(bad("Invalid JSON"));
    }
    let uid = user.id.as_str();
    let pid = clean_id(b.get("providerId"));
    let k = b.get("key").and_then(Value::as_str).map_or("", trim_php).to_string();
    let settings = load_settings(state, uid).await?;
    if pid.is_empty() || !settings.providers.iter().any(|p| p.id == pid) {
        return Err(err(
            404,
            json!({ "error": "Proveedor no encontrado. Guarda primero el proveedor." }),
        ));
    }
    if !k.is_empty() && !((8..=500).contains(&k.len()) && k.bytes().all(|c| (0x21..=0x7E).contains(&c))) {
        return Err(bad("La API key no es válida (sin espacios, entre 8 y 500 caracteres)."));
    }
    if k.is_empty() {
        sqlx::query("DELETE FROM ai_keys WHERE user_id = $1::uuid AND key_id = $2")
            .bind(uid)
            .bind(pid.as_str())
            .execute(&state.pool)
            .await?;
        return Ok(json_ok(json!({ "ok": true, "hint": Value::Null })));
    }
    let Some(tk) = state.config.token_key.as_deref() else {
        return Err(err(
            500,
            json!({ "error": "No se pudo guardar la clave. Comprueba que LP_TOKEN_KEY esté configurado en el servidor." }),
        ));
    };
    let hint: String = k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    let Some(enc) = google::encrypt_tokens(tk, &json!({ "key": k })) else {
        return Err(AppError::Internal);
    };
    sqlx::query(
        "INSERT INTO ai_keys (user_id, key_id, payload_enc, hint, saved_at) VALUES ($1::uuid, $2, $3, $4, now()) \
         ON CONFLICT (user_id, key_id) DO UPDATE SET payload_enc = EXCLUDED.payload_enc, \
             hint = EXCLUDED.hint, saved_at = now()",
    )
    .bind(uid)
    .bind(pid.as_str())
    .bind(enc.as_str())
    .bind(hint.as_str())
    .execute(&state.pool)
    .await?;
    Ok(json_ok(json!({ "ok": true, "hint": hint })))
}

async fn provider_and_key(
    state: &AppState,
    uid: &str,
    pid: &str,
) -> Result<(Provider, String), AppError> {
    let s = load_settings(state, uid).await?;
    let Some(prov) = s.providers.into_iter().find(|p| p.id == pid) else {
        return Err(err(
            400,
            json!({ "error": "Proveedor no configurado", "code": "ai_no_provider" }),
        ));
    };
    let k = match load_key(state, uid, &prov.id).await? {
        Some(k) => k,
        None if prov.kind == "custom" && !crate::ai::ai_custom::needs_key(prov.custom.as_ref()) => {
            String::new()
        }
        None => {
            return Err(err(
                400,
                json!({ "error": "Falta la API key de este proveedor", "code": "ai_no_key" }),
            ));
        }
    };
    Ok((prov, k))
}

// ------------------------------------------------------------------ salida HTTP segura (anti-SSRF)

pub(crate) fn ip_is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xC0) == 64) // 100.64.0.0/10 (CGNAT)
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(m) = v6.to_ipv4_mapped() {
                return ip_is_public(IpAddr::V4(m));
            }
            let s = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7
                || (s[0] & 0xffc0) == 0xfe80) // fe80::/10
        }
    }
}

/// Valida la URL (https, host público) y devuelve un cliente que usa la IP ya comprobada.
pub(crate) async fn guarded_client(url: &str) -> Result<reqwest::Client, String> {
    let invalid = || "URL de proveedor no válida (se requiere https).".to_string();
    let u = reqwest::Url::parse(url).map_err(|_| invalid())?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
        return Err(invalid());
    }
    let host = u.host_str().ok_or_else(invalid)?.to_string();
    let port = u.port().unwrap_or(443);
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15));
    let bare = host.trim_matches(|c| c == '[' || c == ']').to_string();
    if let Ok(ip) = bare.parse::<IpAddr>() {
        if !ip_is_public(ip) {
            return Err("El servidor del proveedor no es accesible públicamente.".to_string());
        }
    } else {
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((bare.as_str(), port))
            .await
            .map_err(|_| "No se pudo resolver el servidor del proveedor.".to_string())?
            .collect();
        if addrs.is_empty() {
            return Err("No se pudo resolver el servidor del proveedor.".to_string());
        }
        if addrs.iter().any(|a| !ip_is_public(a.ip())) {
            return Err("El servidor del proveedor no es accesible públicamente.".to_string());
        }
        let pin = addrs.iter().find(|a| a.is_ipv4()).unwrap_or(&addrs[0]);
        builder = builder.resolve(&bare, *pin);
    }
    builder.build().map_err(|_| invalid())
}

pub(crate) async fn read_limited(resp: &mut reqwest::Response, max: usize) -> String {
    let mut buf: Vec<u8> = Vec::new();
    while buf.len() < max {
        match resp.chunk().await {
            Ok(Some(c)) => buf.extend_from_slice(&c[..c.len().min(max - buf.len())]),
            _ => break,
        }
    }
    String::from_utf8_lossy(&buf).to_string()
}

pub(crate) struct ErrInfo {
    pub message: String,
    pub raw: String,
}

/// OpenRouter responde «Provider returned error» y deja el motivo real en `error.metadata`
/// (`provider_name` y `raw`). Devuelve «Proveedor: motivo», o `None` si no viene.
fn upstream_detail(error: &Value) -> Option<String> {
    let meta = error.get("metadata")?;
    let raw = match meta.get("raw") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| Value::String(s.clone())),
        Some(v) => v.clone(),
        None => Value::Null,
    };
    let detail = match &raw {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        v => v
            .get("error")
            .and_then(|e| e.get("message").and_then(Value::as_str).or_else(|| e.as_str()))
            .or_else(|| v.get("message").and_then(Value::as_str))
            .or_else(|| v.get("detail").and_then(Value::as_str))
            .map_or_else(|| v.to_string(), str::to_string),
    };
    let name = meta.get("provider_name").and_then(Value::as_str).unwrap_or("");
    let parts: Vec<&str> = [name, detail.trim()].into_iter().filter(|p| !p.is_empty()).collect();
    (!parts.is_empty()).then(|| parts.join(": "))
}

/// Mensaje legible a partir de la respuesta de error de un proveedor.
pub(crate) fn error_info(body: &str, status: u16, cerr: &str) -> ErrInfo {
    if status == 0 {
        let extra = if cerr.is_empty() { String::new() } else { format!(" ({cerr})") };
        return ErrInfo {
            message: format!("No se pudo conectar con el proveedor{extra}"),
            raw: String::new(),
        };
    }
    let mut msg = String::new();
    if let Ok(j) = serde_json::from_str::<Value>(body) {
        if let Some(e) = j.get("error") {
            msg = match e {
                Value::Object(_) => e.get("message").and_then(Value::as_str).unwrap_or("").to_string(),
                Value::String(s) => s.clone(),
                _ => String::new(),
            };
            if let Some(d) = upstream_detail(e) {
                msg = if msg.is_empty() { d } else { format!("{msg} — {d}") };
            }
        }
        if msg.is_empty() {
            if let Some(m) = j.get("message").and_then(Value::as_str) {
                msg = m.to_string();
            } else if let Some(d) = j.get("detail") {
                msg = d.as_str().map_or_else(|| d.to_string(), str::to_string);
            }
        }
        if msg.is_empty() {
            if let Some(m) = j
                .get(0)
                .and_then(|x| x.get("error"))
                .and_then(|x| x.get("message"))
                .and_then(Value::as_str)
            {
                msg = m.to_string(); // Gemini a veces envuelve en lista
            }
        }
    }
    if msg.is_empty() {
        // texto plano o HTML: se quitan etiquetas de forma tosca
        let mut plain = String::new();
        let mut in_tag = false;
        for ch in body.chars().take(300) {
            match ch {
                '<' => in_tag = true,
                '>' => in_tag = false,
                c if !in_tag => plain.push(c),
                _ => {}
            }
        }
        msg = trim_php(&plain).to_string();
    }
    let msg = clean_str(&msg, 600);
    let pre = match status {
        401 | 403 => format!("El proveedor rechazó la API key o no tiene permisos ({status})"),
        404 => "No encontrado: revisa el modelo o la URL base (404)".to_string(),
        429 => "Límite de uso o cuota del proveedor (429)".to_string(),
        s if s >= 500 => format!("Error del proveedor ({s})"),
        s => format!("El proveedor devolvió un error ({s})"),
    };
    ErrInfo {
        message: if msg.is_empty() { pre } else { format!("{pre}: {msg}") },
        raw: msg,
    }
}

// ------------------------------------------------------------------ mensajes y peticiones

#[derive(Clone)]
pub(crate) struct ChatMsg {
    pub role: String,
    pub text: String,
    pub images: Vec<(String, String)>,      // (mime, base64)
    pub docs: Vec<(String, String)>,        // (base64, nombre)
}

/// `lp_ai_clean_chat_messages`.
fn clean_chat_messages(list: &Value) -> Vec<ChatMsg> {
    let items = values(list);
    let start = items.len().saturating_sub(400);
    let mut out: Vec<ChatMsg> = Vec::new();
    let mut media_total = 0usize;
    for m in &items[start..] {
        if !is_container(m) {
            continue;
        }
        let role = match m.get("role").and_then(Value::as_str) {
            Some("assistant") => "assistant",
            Some("user") => "user",
            _ => continue,
        };
        let text = text_of(m.get("text"), 400_000);
        let mut images = Vec::new();
        let mut docs = Vec::new();
        if role == "user" {
            for im in m.get("images").map(values).unwrap_or_default().into_iter().take(8) {
                let mime = im.get("mime").and_then(Value::as_str).unwrap_or("");
                let data = im.get("data").and_then(Value::as_str).unwrap_or("");
                if !IMAGE_MIMES.contains(&mime)
                    || data.is_empty()
                    || data.len() > 4_194_304
                    || media_total + data.len() > 5_500_000
                    || !b64_ok(data)
                {
                    continue;
                }
                media_total += data.len();
                images.push((mime.to_string(), data.to_string()));
            }
            for dc in m.get("docs").map(values).unwrap_or_default().into_iter().take(3) {
                let data = dc.get("data").and_then(Value::as_str).unwrap_or("");
                if !is_container(dc)
                    || dc.get("mime").and_then(Value::as_str) != Some("application/pdf")
                    || data.is_empty()
                    || data.len() > 4_194_304
                    || media_total + data.len() > 5_500_000
                    || !b64_ok(data)
                {
                    continue;
                }
                media_total += data.len();
                let name = match dc.get("name") {
                    Some(n) => clean_text(n, 120),
                    None => "documento.pdf".to_string(),
                };
                docs.push((data.to_string(), name));
            }
        }
        if text.is_empty() && images.is_empty() && docs.is_empty() {
            continue;
        }
        out.push(ChatMsg {
            role: role.to_string(),
            text,
            images,
            docs,
        });
    }
    normalize_turns(out)
}

/// Quita asistentes iniciales y fusiona turnos consecutivos del mismo rol.
pub(crate) fn normalize_turns(msgs: Vec<ChatMsg>) -> Vec<ChatMsg> {
    let mut out: Vec<ChatMsg> = Vec::new();
    for m in msgs {
        if out.is_empty() && m.role != "user" {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if last.role == m.role {
                last.text = trim_php(&format!("{}\n\n{}", last.text, m.text)).to_string();
                last.images.extend(m.images);
                last.docs.extend(m.docs);
                continue;
            }
        }
        out.push(m);
    }
    out
}

fn openai_messages(system: &str, msgs: &[ChatMsg]) -> Vec<Value> {
    let mut out = Vec::new();
    if !system.is_empty() {
        out.push(json!({ "role": "system", "content": system }));
    }
    for m in msgs {
        if !m.images.is_empty() {
            let mut parts: Vec<Value> = Vec::new();
            if !m.text.is_empty() {
                parts.push(json!({ "type": "text", "text": m.text }));
            }
            for (mime, data) in &m.images {
                parts.push(json!({
                    "type": "image_url",
                    "image_url": { "url": format!("data:{mime};base64,{data}") }
                }));
            }
            out.push(json!({ "role": m.role, "content": parts }));
        } else {
            out.push(json!({ "role": m.role, "content": m.text }));
        }
    }
    out
}

fn anthropic_messages(msgs: &[ChatMsg]) -> Vec<Value> {
    let mut out = Vec::new();
    for m in msgs {
        if !m.images.is_empty() || !m.docs.is_empty() {
            let mut blocks: Vec<Value> = Vec::new();
            for (mime, data) in &m.images {
                blocks.push(json!({
                    "type": "image",
                    "source": { "type": "base64", "media_type": mime, "data": data }
                }));
            }
            for (data, _) in &m.docs {
                blocks.push(json!({
                    "type": "document",
                    "source": { "type": "base64", "media_type": "application/pdf", "data": data }
                }));
            }
            if !m.text.is_empty() {
                blocks.push(json!({ "type": "text", "text": m.text }));
            }
            out.push(json!({ "role": m.role, "content": blocks }));
        } else {
            out.push(json!({ "role": m.role, "content": m.text }));
        }
    }
    out
}

fn gemini_contents(msgs: &[ChatMsg]) -> Vec<Value> {
    let mut out = Vec::new();
    for m in msgs {
        let mut parts: Vec<Value> = Vec::new();
        for (mime, data) in &m.images {
            parts.push(json!({ "inline_data": { "mime_type": mime, "data": data } }));
        }
        for (data, _) in &m.docs {
            parts.push(json!({ "inline_data": { "mime_type": "application/pdf", "data": data } }));
        }
        if !m.text.is_empty() {
            parts.push(json!({ "text": m.text }));
        }
        out.push(json!({
            "role": if m.role == "assistant" { "model" } else { "user" },
            "parts": parts
        }));
    }
    out
}

pub(crate) struct Req {
    pub model: String,
    pub system: String,
    pub messages: Vec<ChatMsg>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<i32>,
    pub reasoning: bool,
}

struct Flags {
    temp: bool,
    max_tokens: Option<i64>,
    max_key: &'static str,
    stream_opts: bool,
    think: String,
    native: bool,
}

struct Built {
    url: String,
    headers: Vec<(String, String)>,
    body: String,
}

fn host_of(base: &str) -> String {
    reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(str::to_lowercase))
        .unwrap_or_default()
}

fn is_openrouter(host: &str) -> bool {
    host == "openrouter.ai" || host.ends_with(".openrouter.ai")
}

fn build_request(prov: &Provider, key: &str, req: &Req, flags: &Flags) -> Result<Built, String> {
    let base = prov.base_url.trim_end_matches('/').to_string();
    let host = host_of(&base);
    let mut headers: Vec<(String, String)> = vec![("Accept".into(), "text/event-stream".into())];
    let use_temp = flags.temp && req.temperature.is_some();
    let url;
    let body: Value;

    if prov.kind == "anthropic" {
        url = format!("{base}/messages");
        headers.push(("x-api-key".into(), key.to_string()));
        headers.push(("anthropic-version".into(), "2023-06-01".into()));
        let max_t = flags.max_tokens.unwrap_or(8192);
        let mut b = json!({
            "model": req.model,
            "max_tokens": max_t,
            "messages": anthropic_messages(&req.messages),
            "stream": true,
        });
        if !req.system.is_empty() {
            b["system"] = json!(req.system);
        }
        // Sin este parámetro Anthropic no envía "thinking" aunque el modelo lo soporte
        match flags.think.as_str() {
            "enabled" if max_t >= 2048 => {
                let mut budget = ((max_t as f64 * 0.6).floor() as i64).clamp(1024, 10_000);
                if budget >= max_t {
                    budget = max_t - 1;
                }
                b["thinking"] = json!({ "type": "enabled", "budget_tokens": budget });
            }
            "adaptive_summary" => b["thinking"] = json!({ "type": "adaptive", "display": "summarized" }),
            "adaptive" => b["thinking"] = json!({ "type": "adaptive" }),
            _ => {}
        }
        // Con thinking activo la API solo admite temperature 1 (o ausente)
        if use_temp && b.get("thinking").is_none() {
            b["temperature"] = json!(req.temperature.unwrap_or(1.0).min(1.0));
        }
        body = b;
    } else if prov.kind == "gemini" {
        let mid = req.model.strip_prefix("models/").unwrap_or(&req.model);
        url = format!(
            "{base}/models/{}:streamGenerateContent?alt=sse",
            crate::files::drive::rawurlencode(mid)
        );
        headers.push(("x-goog-api-key".into(), key.to_string()));
        let mut b = json!({ "contents": gemini_contents(&req.messages) });
        if !req.system.is_empty() {
            b["systemInstruction"] = json!({ "parts": [{ "text": req.system }] });
        }
        let mut gc = Map::new();
        if use_temp {
            gc.insert("temperature".into(), json!(req.temperature));
        }
        if let Some(mt) = flags.max_tokens {
            gc.insert("maxOutputTokens".into(), json!(mt));
        }
        if flags.think == "on" {
            gc.insert("thinkingConfig".into(), json!({ "includeThoughts": true }));
        }
        if !gc.is_empty() {
            b["generationConfig"] = Value::Object(gc);
        }
        body = b;
    } else {
        url = format!("{base}/chat/completions");
        headers.push(("Authorization".into(), format!("Bearer {key}")));
        if is_openrouter(&host) {
            headers.push(("HTTP-Referer".into(), "https://launchpad.local".into()));
            headers.push(("X-Title".into(), "Launchpad".into()));
        }
        let mut b = json!({
            "model": req.model,
            "messages": openai_messages(&req.system, &req.messages),
            "stream": true,
        });
        if flags.stream_opts {
            b["stream_options"] = json!({ "include_usage": true });
        }
        if use_temp {
            b["temperature"] = json!(req.temperature);
        }
        if let Some(mt) = flags.max_tokens {
            b[flags.max_key] = json!(mt);
        }
        // Llamadas nativas solo si el prompt usa herramientas
        if flags.native && req.system.contains("<tool name=") {
            b["tools"] = native_tools();
        }
        match flags.think.as_str() {
            "openrouter" => b["reasoning"] = json!({ "effort": "medium" }),
            "groq" => b["reasoning_format"] = json!("parsed"),
            _ => {}
        }
        body = b;
    }
    headers.push(("Content-Type".into(), "application/json".into()));
    Ok(Built {
        url,
        headers,
        body: body.to_string(),
    })
}

/// Modos de "razonamiento" a probar, de más a menos específico.
fn think_modes(kind: &str, host: &str) -> Vec<&'static str> {
    match kind {
        "anthropic" => vec!["enabled", "adaptive_summary", "adaptive"],
        "gemini" => vec!["on"],
        _ if is_openrouter(host) => vec!["openrouter"],
        _ if host == "api.groq.com" => vec!["groq"],
        _ => vec![],
    }
}

// ------------------------------------------------------------------ eventos y separador de razonamiento

pub enum Ev {
    Delta(String),
    Think(String),
    Usage(i64, i64),
    Done(String),
    Error(String, i64),
    Ping,
}

impl Ev {
    fn to_json(&self) -> Value {
        match self {
            Ev::Delta(t) => json!({ "t": "delta", "text": t }),
            Ev::Think(t) => json!({ "t": "think", "text": t }),
            Ev::Usage(i, o) => json!({ "t": "usage", "in": i, "out": o }),
            Ev::Done(s) => json!({ "t": "done", "stop": s }),
            Ev::Error(m, s) => json!({ "t": "error", "message": m, "status": s }),
            Ev::Ping => Value::Null,
        }
    }
}

/// Corta sin partir un carácter UTF-8: longitud en bytes del prefijo más largo ≤ `len`.
fn cut_len(s: &str, len: usize) -> usize {
    let mut n = len.min(s.len());
    while n > 0 && !s.is_char_boundary(n) {
        n -= 1;
    }
    n
}

#[derive(Clone, Copy, PartialEq)]
enum SplitMode {
    Start,
    Think,
    Text,
}

/// Separa el razonamiento que algunos modelos mezclan en el contenido entre `<think>…</think>`.
struct Splitter {
    mode: SplitMode,
    buf: String,
    close: &'static str,
}

impl Splitter {
    fn new() -> Self {
        Self {
            mode: SplitMode::Start,
            buf: String::new(),
            close: "</think>",
        }
    }

    fn feed(&mut self, text: &str, out: &mut Vec<Ev>) {
        self.buf.push_str(text);
        loop {
            match self.mode {
                SplitMode::Text => {
                    if !self.buf.is_empty() {
                        out.push(Ev::Delta(std::mem::take(&mut self.buf)));
                    }
                    return;
                }
                SplitMode::Start => {
                    let t = self.buf.trim_start().to_string();
                    if t.is_empty() {
                        return;
                    }
                    let mut matched = false;
                    for (open, cl) in [("<think>", "</think>"), ("<thinking>", "</thinking>")] {
                        if t.starts_with(open) {
                            self.mode = SplitMode::Think;
                            self.close = cl;
                            self.buf = t[open.len()..].to_string();
                            matched = true;
                            break;
                        }
                    }
                    if matched {
                        continue;
                    }
                    for open in ["<think>", "<thinking>"] {
                        if t.len() < open.len() && open.starts_with(t.as_str()) {
                            return; // puede ser el comienzo de la etiqueta: se espera al siguiente trozo
                        }
                    }
                    self.mode = SplitMode::Text;
                }
                SplitMode::Think => {
                    if let Some(pos) = self.buf.find(self.close) {
                        let before = self.buf[..pos].to_string();
                        if !before.is_empty() {
                            out.push(Ev::Think(before));
                        }
                        self.buf = self.buf[pos + self.close.len()..]
                            .trim_start_matches(['\r', '\n'])
                            .to_string();
                        self.mode = SplitMode::Text;
                        continue;
                    }
                    let keep = self.close.len() - 1;
                    if self.buf.len() > keep {
                        let n = cut_len(&self.buf, self.buf.len() - keep);
                        if n > 0 {
                            let piece: String = self.buf.drain(..n).collect();
                            out.push(Ev::Think(piece));
                        }
                    }
                    return;
                }
            }
        }
    }

    fn flush(&mut self, out: &mut Vec<Ev>) {
        if self.buf.is_empty() {
            return;
        }
        let t = std::mem::take(&mut self.buf);
        out.push(if self.mode == SplitMode::Think { Ev::Think(t) } else { Ev::Delta(t) });
    }
}

struct RunState {
    usage: Option<(i64, i64)>,
    stop: String,
    got_any: bool,
    split: Splitter,
    calls: Vec<(String, String)>,
}

/// Cada herramienta es una función con un solo texto: la misma llamada que iría entre las etiquetas.
fn native_tools() -> Value {
    json!(["js", "web", "wikidata", "files", "memory", "documentation", "links", "news", "tasks", "groups", "planner", "tools"].map(|name| json!({
        "type": "function",
        "function": {
            "name": name,
            "description": "Launchpad tool, described in the system prompt.",
            "parameters": { "type": "object", "properties": { "call": { "type": "string", "description": "Exactly the text that would go between <tool> and </tool>" } }, "required": ["call"] }
        }
    })))
}

/// Convierte las llamadas nativas acumuladas en las etiquetas que la app ya entiende.
fn flush_calls(st: &mut RunState, out: &mut Vec<Ev>) {
    for (name, args) in std::mem::take(&mut st.calls) {
        if name.is_empty() {
            continue;
        }
        let call = serde_json::from_str::<Value>(&args)
            .ok()
            .and_then(|v| v.get("call").and_then(Value::as_str).map(str::to_string))
            .unwrap_or(args);
        feed_split(st, &format!("\n<tool name=\"{name}\">{call}</tool>\n"), out);
    }
}

fn feed_split(st: &mut RunState, text: &str, out: &mut Vec<Ev>) {
    let before = out.len();
    st.split.feed(text, out);
    if out[before..].iter().any(|e| matches!(e, Ev::Delta(_))) {
        st.got_any = true;
    }
}

fn gi(v: Option<&Value>) -> i64 {
    v.map_or(0, php_int)
}

/// Interpreta un evento JSON del proveedor. `false` = el proveedor devolvió un error y hay que parar.
fn handle_event(kind: &str, j: &Value, st: &mut RunState, out: &mut Vec<Ev>) -> bool {
    if kind == "anthropic" {
        match j.get("type").and_then(Value::as_str).unwrap_or("") {
            "message_start" => {
                let u = j.get("message").and_then(|m| m.get("usage"));
                let g = |k: &str| gi(u.and_then(|x| x.get(k)));
                st.usage = Some((
                    g("input_tokens") + g("cache_read_input_tokens") + g("cache_creation_input_tokens"),
                    0,
                ));
            }
            "content_block_delta" => {
                let d = j.get("delta");
                let dt = d.and_then(|x| x.get("type")).and_then(Value::as_str).unwrap_or("");
                if dt == "text_delta" {
                    if let Some(t) = d.and_then(|x| x.get("text")).and_then(Value::as_str) {
                        if !t.is_empty() {
                            st.got_any = true;
                            out.push(Ev::Delta(t.to_string()));
                        }
                    }
                } else if dt == "thinking_delta" {
                    if let Some(t) = d.and_then(|x| x.get("thinking")).and_then(Value::as_str) {
                        out.push(Ev::Think(t.to_string()));
                    }
                }
            }
            "message_delta" => {
                let u = j.get("usage");
                let (mut i, mut o) = st.usage.unwrap_or((0, 0));
                if let Some(x) = u.and_then(|x| x.get("output_tokens")) {
                    o = php_int(x);
                }
                if let Some(x) = u.and_then(|x| x.get("input_tokens")).filter(|x| php_bool(x)) {
                    i = php_int(x);
                }
                st.usage = Some((i, o));
                if let Some(s) = j
                    .get("delta")
                    .and_then(|d| d.get("stop_reason"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    st.stop = s.to_string();
                }
            }
            "error" => {
                let m = j
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Error del proveedor");
                out.push(Ev::Error(clean_str(m, 600), 0));
                return false;
            }
            _ => {}
        }
        return true;
    }
    if kind == "gemini" {
        if let Some(e) = j.get("error") {
            let m = e.get("message").and_then(Value::as_str).unwrap_or("Error del proveedor");
            out.push(Ev::Error(clean_str(m, 600), gi(e.get("code"))));
            return false;
        }
        if let Some(r) = j
            .get("promptFeedback")
            .and_then(|p| p.get("blockReason"))
            .and_then(Value::as_str)
        {
            out.push(Ev::Error(
                format!("El proveedor bloqueó la solicitud: {}", clean_str(r, 80)),
                0,
            ));
            return false;
        }
        if let Some(c) = j.get("candidates").and_then(|c| c.get(0)).filter(|c| is_container(c)) {
            for part in c
                .get("content")
                .and_then(|x| x.get("parts"))
                .map(values)
                .unwrap_or_default()
            {
                let Some(t) = part.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) else {
                    continue;
                };
                if part.get("thought").is_some_and(php_bool) {
                    out.push(Ev::Think(t.to_string()));
                } else {
                    st.got_any = true;
                    out.push(Ev::Delta(t.to_string()));
                }
            }
            if let Some(f) = c.get("finishReason").and_then(Value::as_str).filter(|f| !f.is_empty()) {
                st.stop = f.to_string();
            }
        }
        if let Some(um) = j.get("usageMetadata").filter(|u| is_container(u)) {
            st.usage = Some((
                gi(um.get("promptTokenCount")),
                gi(um.get("candidatesTokenCount")) + gi(um.get("thoughtsTokenCount")),
            ));
        }
        return true;
    }

    // Compatible con OpenAI
    if let Some(e) = j.get("error") {
        let m = match e {
            Value::Object(_) => e.get("message").and_then(Value::as_str).unwrap_or("Error del proveedor").to_string(),
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let m = match upstream_detail(e) {
            Some(d) => format!("{m} — {d}"),
            None => m,
        };
        out.push(Ev::Error(clean_str(&m, 600), 0));
        return false;
    }
    if let Some(u) = j.get("usage").filter(|u| is_container(u)) {
        if u.get("prompt_tokens").is_some() || u.get("completion_tokens").is_some() {
            st.usage = Some((gi(u.get("prompt_tokens")), gi(u.get("completion_tokens"))));
        }
    }
    if let Some(ch) = j.get("choices").and_then(|c| c.get(0)).filter(|c| is_container(c)) {
        let d = ch
            .get("delta")
            .filter(|d| is_container(d))
            .or_else(|| ch.get("message").filter(|m| is_container(m)));
        let get = |k: &str| d.and_then(|x| x.get(k));
        let mut sent_think = false;
        for rk in ["reasoning_content", "reasoning"] {
            if let Some(t) = get(rk).and_then(Value::as_str).filter(|t| !t.is_empty()) {
                out.push(Ev::Think(t.to_string()));
                sent_think = true;
                break;
            }
        }
        // OpenRouter: si solo llega reasoning_details, el texto sale de ahí
        if !sent_think {
            for rd in get("reasoning_details").map(values).unwrap_or_default() {
                if !is_container(rd) {
                    continue;
                }
                let rt = rd
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| rd.get("summary").and_then(Value::as_str))
                    .unwrap_or("");
                if !rt.is_empty() {
                    out.push(Ev::Think(rt.to_string()));
                }
            }
        }
        if let Some(Value::Array(items)) = get("tool_calls") {
            for item in items {
                let i = item.get("index").and_then(Value::as_u64).unwrap_or(0).min(31) as usize;
                if st.calls.len() <= i {
                    st.calls.resize(i + 1, Default::default());
                }
                let f = item.get("function");
                if let Some(n) = f.and_then(|f| f.get("name")).and_then(Value::as_str).filter(|n| !n.is_empty()) {
                    st.calls[i].0 = n.to_string();
                }
                if let Some(a) = f.and_then(|f| f.get("arguments")).and_then(Value::as_str) {
                    st.calls[i].1.push_str(a);
                }
            }
        }
        match get("content") {
            Some(Value::Array(chunks)) => {
                // Mistral (Magistral) y otros: lista de bloques {type:'thinking'|'text'}
                for chunk in chunks {
                    if !is_container(chunk) {
                        continue;
                    }
                    match chunk.get("type").and_then(Value::as_str).unwrap_or("") {
                        "thinking" => {
                            let mut tt = String::new();
                            match chunk.get("thinking") {
                                Some(Value::String(s)) => tt.push_str(s),
                                Some(Value::Array(subs)) => {
                                    for sub in subs {
                                        if let Some(t) = sub.get("text").and_then(Value::as_str) {
                                            tt.push_str(t);
                                        } else if let Some(t) = sub.as_str() {
                                            tt.push_str(t);
                                        }
                                    }
                                }
                                _ => {}
                            }
                            if !tt.is_empty() {
                                out.push(Ev::Think(tt));
                            }
                        }
                        "text" => {
                            if let Some(t) = chunk.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                                feed_split(st, t, out);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some(Value::String(s)) if !s.is_empty() => feed_split(st, s, out),
            _ => {}
        }
        if let Some(f) = ch.get("finish_reason").and_then(Value::as_str).filter(|f| !f.is_empty()) {
            st.stop = f.to_string();
            flush_calls(st, out);
        }
    }
    true
}

fn find_double_nl(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\n\n")
}

/// `max_tokens: N > TOPE` en el mensaje de error de Anthropic: devuelve TOPE.
fn anthropic_cap(raw: &str) -> Option<i64> {
    let i = raw.find("max_tokens:")?;
    let rest = raw[i + 11..].trim_start();
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let after = rest[digits..].trim_start().strip_prefix('>')?.trim_start();
    let cap: String = after.chars().take_while(char::is_ascii_digit).collect();
    cap.parse().ok()
}

/// Ejecuta la petición al proveedor emitiendo eventos normalizados. `emit` devuelve `false` si el
/// cliente se fue (se aborta la petición al proveedor).
pub(crate) async fn run(
    prov: &Provider,
    key: &str,
    req: &Req,
    emit: &mut (dyn FnMut(Ev) -> bool + Send),
    heartbeat: bool,
) {
    if prov.kind == "custom" {
        crate::ai::ai_custom::run_custom(prov, key, req, emit).await;
        return;
    }
    let host = host_of(&prov.base_url);
    let mut flags = Flags {
        temp: req.temperature.is_some(),
        max_tokens: req.max_tokens.map(i64::from),
        max_key: if prov.kind == "openai" && host == "api.openai.com" {
            "max_completion_tokens"
        } else {
            "max_tokens"
        },
        stream_opts: true,
        native: true,
        think: String::new(),
    };
    // Razonamiento: solo si la petición lo pide (el chat sí; títulos y sugerencias no)
    let modes = if req.reasoning { think_modes(&prov.kind, &host) } else { Vec::new() };
    let mut think_idx = 0usize;
    flags.think = modes.first().copied().unwrap_or("off").to_string();

    for _ in 0..8 {
        let built = match build_request(prov, key, req, &flags) {
            Ok(b) => b,
            Err(m) => {
                emit(Ev::Error(m, 0));
                return;
            }
        };
        let client = match guarded_client(&built.url).await {
            Ok(c) => c,
            Err(m) => {
                emit(Ev::Error(clean_str(&m, 300), 0));
                return;
            }
        };
        let mut rb = client
            .post(&built.url)
            .timeout(Duration::from_secs(300))
            .body(built.body.clone());
        for (k, v) in &built.headers {
            rb = rb.header(k.as_str(), v.as_str());
        }
        let mut resp = match rb.send().await {
            Ok(r) => r,
            Err(e) => {
                let info = error_info("", 0, &clean_str(&e.to_string(), 160));
                emit(Ev::Error(info.message, 0));
                return;
            }
        };
        let status = resp.status().as_u16();

        if (200..300).contains(&status) {
            let mut st = RunState {
        calls: Vec::new(),
                usage: None,
                stop: String::new(),
                got_any: false,
                split: Splitter::new(),
            };
            let mut buf: Vec<u8> = Vec::new();
            loop {
                let next = if heartbeat {
                    match tokio::time::timeout(Duration::from_secs(10), resp.chunk()).await {
                        Ok(r) => r,
                        Err(_) => {
                            if !emit(Ev::Ping) {
                                return;
                            }
                            continue;
                        }
                    }
                } else {
                    resp.chunk().await
                };
                let chunk = match next {
                    Ok(Some(c)) => c,
                    _ => break,
                };
                buf.extend_from_slice(&chunk);
                buf.retain(|b| *b != b'\r');
                let mut out: Vec<Ev> = Vec::new();
                let mut failed = false;
                while let Some(pos) = find_double_nl(&buf) {
                    let ev: Vec<u8> = buf.drain(..pos + 2).collect();
                    let text = String::from_utf8_lossy(&ev[..pos]).to_string();
                    let mut data = String::new();
                    for line in text.split('\n') {
                        if let Some(rest) = line.strip_prefix("data:") {
                            if !data.is_empty() {
                                data.push('\n');
                            }
                            data.push_str(rest.trim_start_matches(' '));
                        }
                    }
                    if data.is_empty() || data == "[DONE]" {
                        continue;
                    }
                    if let Ok(j) = serde_json::from_str::<Value>(&data) {
                        if is_container(&j) && !handle_event(&prov.kind, &j, &mut st, &mut out) {
                            failed = true;
                            break;
                        }
                    }
                }
                for e in out {
                    if !emit(e) {
                        return;
                    }
                }
                if failed {
                    return;
                }
            }
            // Algunos servidores ignoran stream:true y devuelven el JSON completo
            let mut out: Vec<Ev> = Vec::new();
            if !st.got_any && !trim_php(&String::from_utf8_lossy(&buf)).is_empty() {
                if let Ok(j) = serde_json::from_slice::<Value>(&buf) {
                    if is_container(&j) {
                        handle_event(&prov.kind, &j, &mut st, &mut out);
                    }
                }
            }
            st.split.flush(&mut out);
            if let Some((i, o)) = st.usage {
                out.push(Ev::Usage(i, o));
            }
            out.push(Ev::Done(st.stop.clone()));
            for e in out {
                if !emit(e) {
                    return;
                }
            }
            return;
        }

        // Error del proveedor: se ajustan los parámetros que rechaza y se reintenta
        let body = read_limited(&mut resp, 65_536).await;
        let info = error_info(&body, status, "");
        let low = info.raw.to_lowercase();
        let mut changed = false;
        if flags.native && (low.contains("tool") || low.contains("function")) {
            flags.native = false;
            changed = true;
        }
        if flags.temp && low.contains("temperature") {
            flags.temp = false;
            changed = true;
        }
        if prov.kind == "openai" {
            if flags.max_tokens.is_some() {
                if flags.max_key == "max_tokens" && low.contains("max_completion_tokens") {
                    flags.max_key = "max_completion_tokens";
                    changed = true;
                } else if flags.max_key == "max_completion_tokens"
                    && low.contains("max_tokens")
                    && !low.contains("max_completion_tokens")
                {
                    flags.max_key = "max_tokens";
                    changed = true;
                }
            }
            if flags.stream_opts && low.contains("stream_options") {
                flags.stream_opts = false;
                changed = true;
            }
        }
        if prov.kind == "anthropic" {
            if let Some(cap) = anthropic_cap(&info.raw) {
                let cur = flags.max_tokens.unwrap_or(8192);
                if cap > 0 && cur > cap {
                    flags.max_tokens = Some(cap);
                    changed = true;
                }
            }
        }
        const THINK_WORDS: [&str; 14] = [
            "thinking", "budget_tokens", "reasoning", "thought", "adaptive", "display", "unrecognized",
            "unknown field", "unknown parameter", "unknown argument", "extra inputs",
            "additional properties", "not permitted", "unsupported",
        ];
        if !changed && flags.think != "off" && THINK_WORDS.iter().any(|w| low.contains(w)) {
            // El modelo no admite este modo de razonamiento: se prueba el siguiente (o ninguno)
            think_idx += 1;
            flags.think = modes.get(think_idx).copied().unwrap_or("off").to_string();
            changed = true;
        }
        // OpenRouter: un 404 del proveedor de detrás puede deberse a un extra que no admite.
        // Se reintenta una vez con la petición básica.
        if !changed
            && status == 404
            && is_openrouter(&host)
            && low.contains("provider returned error")
            && (flags.native || flags.stream_opts || flags.think != "off")
        {
            flags.native = false;
            flags.stream_opts = false;
            flags.think = "off".to_string();
            changed = true;
        }
        if changed {
            continue;
        }
        emit(Ev::Error(info.message, i64::from(status)));
        return;
    }
    emit(Ev::Error(
        "El proveedor rechazó la petición tras varios intentos.".to_string(),
        0,
    ));
}

// ------------------------------------------------------------------ modelos y chat

async fn models(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let pid = clean_id(ctx.query.get("provider").map(|s| json!(s)).as_ref());
    let (prov, k) = provider_and_key(state, &user.id, &pid).await?;
    if prov.kind == "custom" {
        let ms: Vec<Value> = prov
            .models
            .iter()
            .map(|m| json!({ "id": m, "name": m }))
            .collect();
        return Ok(json_ok(json!({ "ok": true, "models": ms })));
    }
    let base = prov.base_url.trim_end_matches('/').to_string();
    let (url, headers): (String, Vec<(&str, String)>) = match prov.kind.as_str() {
        "anthropic" => (
            format!("{base}/models?limit=100"),
            vec![("x-api-key", k.clone()), ("anthropic-version", "2023-06-01".to_string())],
        ),
        "gemini" => (
            format!("{base}/models?pageSize=200"),
            vec![("x-goog-api-key", k.clone())],
        ),
        _ => (
            format!("{base}/models"),
            vec![("Authorization", format!("Bearer {k}"))],
        ),
    };
    let client = guarded_client(&url)
        .await
        .map_err(|m| bad(&clean_str(&m, 300)))?;
    let mut rb = client.get(&url).timeout(Duration::from_secs(25));
    for (n, v) in &headers {
        rb = rb.header(*n, v.as_str());
    }
    let (code, raw) = match rb.send().await {
        Ok(mut r) => (r.status().as_u16(), read_limited(&mut r, 2_097_152).await),
        Err(e) => (0, clean_str(&e.to_string(), 160)),
    };
    if !(200..300).contains(&code) {
        let info = error_info(if code == 0 { "" } else { &raw }, code, if code == 0 { &raw } else { "" });
        return Err(err(502, json!({ "error": info.message, "code": "ai_upstream" })));
    }
    let j: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    let list: Vec<Value> = match &j {
        Value::Array(a) => a.clone(),
        Value::Object(_) => j
            .get("data")
            .or_else(|| j.get("models"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let is_openai = prov.kind == "openai" && host_of(&base) == "api.openai.com";
    let mut models: std::collections::BTreeMap<String, Value> = Default::default();
    for m in &list {
        let (mut id, name) = match m {
            Value::String(s) => (s.clone(), s.clone()),
            Value::Object(_) => {
                let id = m
                    .get("id")
                    .or_else(|| m.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let name = m
                    .get("display_name")
                    .or_else(|| m.get("displayName"))
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_string();
                (id, name)
            }
            _ => continue,
        };
        if prov.kind == "gemini" && m.is_object() {
            let methods = m.get("supportedGenerationMethods").map(values).unwrap_or_default();
            if !methods.is_empty() && !methods.iter().any(|x| x.as_str() == Some("generateContent")) {
                continue;
            }
            id = id.strip_prefix("models/").unwrap_or(&id).to_string();
        }
        let id = clean_model(Some(&Value::String(id)));
        if id.is_empty() {
            continue;
        }
        if is_openai {
            let low = id.to_lowercase();
            const SKIP: [&str; 13] = [
                "embed", "whisper", "tts", "dall-e", "moderation", "davinci", "babbage", "transcribe",
                "audio", "realtime", "image", "search-preview", "omni-moderation",
            ];
            if SKIP.iter().any(|w| low.contains(w)) {
                continue;
            }
        }
        models.insert(id.clone(), json!({ "id": id, "name": clean_str(&name, 120) }));
    }
    Ok(json_ok(json!({ "ok": true, "models": models.into_values().collect::<Vec<_>>() })))
}

async fn chat(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    if !is_container(&b) {
        return Err(bad("Solicitud no válida"));
    }
    if !state
        .limiter
        .allow("ai_chat", &user.id, 120, Duration::from_secs(60))
    {
        return Err(err(
            429,
            json!({ "error": "Demasiadas peticiones seguidas. Espera un momento." }),
        ));
    }
    let (prov, k) = provider_and_key(state, &user.id, &clean_id(b.get("providerId"))).await?;
    let model = clean_model(b.get("model"));
    if model.is_empty() {
        return Err(bad("Elige un modelo"));
    }
    let msgs = clean_chat_messages(b.get("messages").unwrap_or(&crate::infra::util::NULL));
    if msgs.is_empty() {
        return Err(bad("No hay mensajes que enviar"));
    }
    let stream = b.get("stream").map_or(true, |v| *v != Value::Bool(false));
    // Razonamiento visible: por defecto sí en el chat en streaming; sin streaming (p. ej. el título
    // automático) solo si se pide expresamente.
    let want_reasoning = if stream {
        b.get("reasoning").map_or(true, |v| *v != Value::Bool(false))
    } else {
        b.get("reasoning") == Some(&Value::Bool(true))
    };
    let (temperature, max_tokens) = clean_params(b.get("params"));
    let req = Req {
        model,
        system: text_of(b.get("system"), 12_000),
        messages: msgs,
        temperature,
        max_tokens,
        reasoning: want_reasoning,
    };

    if stream {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Result<Bytes, std::convert::Infallible>>();
        // Relleno para saltar buffers intermedios (como lp_ai_sse_begin)
        let _ = tx.send(Ok(Bytes::from(format!(":{}\n\n", " ".repeat(2048)))));
        tokio::spawn(async move {
            let mut emit = |ev: Ev| -> bool {
                let s = match &ev {
                    Ev::Ping => ": ping\n\n".to_string(),
                    e => format!("data: {}\n\n", e.to_json()),
                };
                tx.send(Ok(Bytes::from(s))).is_ok()
            };
            run(&prov, &k, &req, &mut emit, true).await;
        });
        return Response::builder()
            .status(200)
            .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store, no-transform")
            .header("X-Accel-Buffering", "no")
            .body(Body::from_stream(UnboundedReceiverStream::new(rx)))
            .map_err(|_| AppError::Internal);
    }

    let mut text = String::new();
    let mut thinking = String::new();
    let mut usage: Option<(i64, i64)> = None;
    let mut error: Option<String> = None;
    {
        let mut emit = |ev: Ev| -> bool {
            match ev {
                Ev::Delta(t) => text.push_str(&t),
                Ev::Think(t) => thinking.push_str(&t),
                Ev::Usage(i, o) => usage = Some((i, o)),
                Ev::Error(m, _) => error = Some(m),
                _ => {}
            }
            true
        };
        run(&prov, &k, &req, &mut emit, false).await;
    }
    if let Some(m) = error {
        return Err(err(502, json!({ "error": m, "code": "ai_upstream" })));
    }
    Ok(json_ok(json!({
        "ok": true,
        "text": text,
        "thinking": thinking,
        "usage": usage.map(|(i, o)| json!({ "in": i, "out": o })),
    })))
}

// ------------------------------------------------------------------ historial de conversaciones

fn is_step_id(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = b.iter().take_while(|c| c.is_ascii_digit()).count();
    (1..=2).contains(&digits)
        && match b.len() - digits {
            0 => true,
            1 => b[digits].is_ascii_lowercase(),
            _ => false,
        }
}

/// `lp_ai_clean_steps`: rondas de una respuesta (razonamiento, herramientas, tiempos y tokens).
fn clean_steps(list: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for s in values(list).into_iter().take(100) {
        if !is_container(s) {
            continue;
        }
        let mut step = Map::new();
        step.insert("reasoning".into(), json!(text_of(s.get("reasoning"), 8000)));
        step.insert("ms".into(), json!(s.get("ms").map_or(0, php_int).clamp(0, 36_000_000)));
        let at = s.get("at").map_or(0, php_int);
        if at > 0 {
            step.insert("at".into(), json!(at));
            let end = s.get("end").map_or(at, php_int).max(at);
            step.insert("end".into(), json!(end));
        }
        if s.get("complex").is_some_and(php_bool) {
            step.insert("complex".into(), json!(true));
        }
        let stx = text_of(s.get("status"), 90);
        if !stx.is_empty() {
            step.insert("status".into(), json!(stx));
        }
        let wk = text_of(s.get("work"), 4000);
        if !wk.is_empty() {
            step.insert("work".into(), json!(wk));
        }
        if let Some(d) = s.get("done").and_then(Value::as_str).filter(|d| is_step_id(d)) {
            step.insert("done".into(), json!(d));
        }
        if s.get("next").is_some_and(php_bool) {
            step.insert("next".into(), json!(true));
        }
        if let Some(u) = s.get("usage").filter(|u| is_container(u)) {
            let mut uo = Map::new();
            uo.insert("in".into(), json!(u.get("in").map_or(0, php_int).max(0)));
            uo.insert("out".into(), json!(u.get("out").map_or(0, php_int).max(0)));
            if u.get("est").is_some_and(php_bool) {
                uo.insert("est".into(), json!(true));
            }
            step.insert("usage".into(), Value::Object(uo));
        }
        if let Some(l) = s.get("list").filter(|l| is_container(l)) {
            let mut li = Vec::new();
            for it in values(l).into_iter().take(24) {
                let Some(id) = it.get("id").and_then(Value::as_str).filter(|i| is_step_id(i)) else {
                    continue;
                };
                let tx = text_of(it.get("t"), 160);
                if !tx.is_empty() {
                    li.push(json!({ "id": id, "t": tx, "l": i32::from(it.get("l").is_some_and(php_bool)) }));
                }
            }
            if !li.is_empty() {
                step.insert("list".into(), Value::Array(li));
            }
        }
        if s.get("auto").is_some_and(php_bool) {
            step.insert("auto".into(), json!(true));
        }
        let nt = text_of(s.get("notice"), 800);
        if !nt.is_empty() {
            step.insert("notice".into(), json!(nt));
            step.insert("draft".into(), json!(text_of(s.get("draft"), 6000)));
        }
        let cn = text_of(s.get("chatName"), 80);
        if !cn.is_empty() {
            step.insert("chatName".into(), json!(cn));
        }
        let mut tools = Vec::new();
        for t in s.get("tools").map(values).unwrap_or_default().into_iter().take(12) {
            if !is_container(t) {
                continue;
            }
            let name: String = t
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase()
                .chars()
                .filter(|c| c.is_ascii_lowercase() || *c == '_')
                .take(20)
                .collect();
            if name.is_empty() {
                continue;
            }
            tools.push(json!({
                "name": name,
                "input": text_of(t.get("input"), 30_000),
                "output": text_of(t.get("output"), 31_000),
                "auto": t.get("auto").is_some_and(php_bool),
                "status": if t.get("status").and_then(Value::as_str) == Some("error") { "error" } else { "ok" },
                "ms": t.get("ms").map_or(0, php_int).clamp(0, 3_600_000),
            }));
        }
        step.insert("tools".into(), Value::Array(tools));
        out.push(Value::Object(step));
    }
    out
}

fn clean_attachments(list: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for a in values(list).into_iter().take(10) {
        if !is_container(a) {
            continue;
        }
        let kind = a.get("kind").and_then(Value::as_str).unwrap_or("");
        if !["image", "pdf", "text"].contains(&kind) {
            continue;
        }
        let mut name = text_of(a.get("name"), 160);
        if name.is_empty() {
            name = "archivo".to_string();
        }
        let mime = text_of(a.get("mime"), 80);
        let mut item = Map::new();
        item.insert("kind".into(), json!(kind));
        item.insert("name".into(), json!(name));
        item.insert("mime".into(), json!(mime));
        item.insert("size".into(), json!(a.get("size").map_or(0, php_int).max(0)));
        if kind == "text" {
            item.insert("text".into(), json!(text_of(a.get("text"), 300_000)));
        } else {
            let data = a.get("data").and_then(Value::as_str).unwrap_or("");
            let ok_mime = if kind == "image" {
                IMAGE_MIMES.contains(&mime.as_str())
            } else {
                mime == "application/pdf"
            };
            if !data.is_empty() && ok_mime && data.len() <= 4_194_304 && b64_ok(data) {
                item.insert("data".into(), json!(data));
            } else {
                item.insert("dropped".into(), json!(true));
            }
        }
        if a.get("dropped").is_some_and(php_bool) {
            item.remove("data");
            item.insert("dropped".into(), json!(true));
        }
        out.push(Value::Object(item));
    }
    out
}

struct CleanChat {
    id: String,
    title: String,
    created: i64,
    updated: i64,
    pinned: bool,
    provider_id: String,
    model: String,
    persona_id: String,
    system: String,
    messages: Vec<Value>,
}

fn clean_chat(d: &Value) -> Option<CleanChat> {
    if !is_container(d) {
        return None;
    }
    let id = chat_id(d.get("id"));
    if id.is_empty() {
        return None;
    }
    let now = unix_ms();
    let mut c = CleanChat {
        id,
        title: text_of(d.get("title"), 120),
        created: ai_ts(d.get("createdAt"), now),
        updated: now,
        pinned: d.get("pinned").is_some_and(php_bool),
        provider_id: clean_id(d.get("providerId")),
        model: clean_model(d.get("model")),
        persona_id: clean_id(d.get("personaId")),
        system: text_of(d.get("system"), 12_000),
        messages: Vec::new(),
    };
    let mut seen: Vec<String> = Vec::new();
    for m in d
        .get("messages")
        .map(values)
        .unwrap_or_default()
        .into_iter()
        .take(MAX_MESSAGES)
    {
        if !is_container(m) {
            continue;
        }
        let role = match m.get("role").and_then(Value::as_str) {
            Some(r @ ("user" | "assistant")) => r,
            _ => continue,
        };
        let mut mid = chat_id(m.get("id"));
        if mid.is_empty() || seen.contains(&mid) {
            mid = format!("m{}", random_hex(6));
        }
        seen.push(mid.clone());
        let mut msg = Map::new();
        msg.insert("id".into(), json!(mid));
        msg.insert("role".into(), json!(role));
        msg.insert("content".into(), json!(text_of(m.get("content"), 300_000)));
        msg.insert("ts".into(), json!(ai_ts(m.get("ts"), now)));
        if role == "assistant" {
            msg.insert("model".into(), json!(clean_model(m.get("model"))));
            msg.insert("provider".into(), json!(text_of(m.get("provider"), 60)));
            if let Some(t) = m.get("thinking").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                msg.insert("thinking".into(), json!(clean_str(t, 30_000)));
            }
            if let Some(st) = m.get("steps").filter(|s| is_container(s)) {
                let steps = clean_steps(st);
                if !steps.is_empty() {
                    msg.insert("steps".into(), Value::Array(steps));
                }
            }
            if let Some(ms) = m.get("ms").filter(|v| !v.is_null()) {
                msg.insert("ms".into(), json!(php_int(ms).clamp(0, 36_000_000)));
            }
            let v = m.get("v").map_or(0, php_int);
            if v == 2 || v == 3 {
                msg.insert("v".into(), json!(v));
            }
            if m.get("complex").is_some_and(php_bool) {
                msg.insert("complex".into(), json!(true));
            }
            if let Some(l @ ("rounds" | "tools" | "time")) = m.get("limit").and_then(Value::as_str) {
                msg.insert("limit".into(), json!(l));
            }
            if let Some(u) = m.get("usage").filter(|u| is_container(u)) {
                let mut uo = Map::new();
                uo.insert("in".into(), json!(u.get("in").map_or(0, php_int).max(0)));
                uo.insert("out".into(), json!(u.get("out").map_or(0, php_int).max(0)));
                if u.get("est").is_some_and(php_bool) {
                    uo.insert("est".into(), json!(true));
                }
                msg.insert("usage".into(), Value::Object(uo));
            }
            if let Some(v) = m.get("versions").filter(|v| v.as_array().is_some_and(|a| a.len() <= 5)) {
                msg.insert("versions".into(), v.clone());
            }
            if m.get("stopped").is_some_and(php_bool) {
                msg.insert("stopped".into(), json!(true));
            }
            if let Some(s) = m.get("stop").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                msg.insert("stop".into(), json!(clean_str(s, 40)));
            }
        }
        let att = m.get("attachments").map(clean_attachments).unwrap_or_default();
        let has_att = !att.is_empty();
        if has_att {
            msg.insert("attachments".into(), Value::Array(att));
        }
        if role == "user" {
            if let Some(ut) = m.get("useTools").filter(|u| is_container(u)) {
                let mut tools: Vec<String> = Vec::new();
                for t in values(ut).into_iter().take(5) {
                    if let Some(s) = t.as_str() {
                        if ["js", "wikidata", "files", "memory", "web"].contains(&s)
                            && !tools.iter().any(|x| x == s)
                        {
                            tools.push(s.to_string());
                        }
                    }
                }
                if !tools.is_empty() {
                    msg.insert("useTools".into(), json!(tools));
                }
            }
        }
        if msg["content"] == json!("") && !has_att {
            continue;
        }
        c.messages.push(Value::Object(msg));
    }
    // Presupuesto de adjuntos: se descartan primero los más antiguos
    let data_len = |m: &Value| -> usize {
        m.get("attachments")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.get("data").and_then(Value::as_str).map(str::len))
                    .sum()
            })
            .unwrap_or(0)
    };
    let mut total: usize = c.messages.iter().map(data_len).sum();
    for m in c.messages.iter_mut() {
        if total <= MAX_ATTACH_BYTES {
            break;
        }
        if let Some(arr) = m.get_mut("attachments").and_then(Value::as_array_mut) {
            for a in arr.iter_mut() {
                if total <= MAX_ATTACH_BYTES {
                    break;
                }
                if let Some(o) = a.as_object_mut() {
                    if let Some(Value::String(d)) = o.remove("data") {
                        total -= d.len();
                        o.insert("dropped".into(), json!(true));
                    }
                }
            }
        }
    }
    Some(c)
}

fn snippet_of(messages: &[Value]) -> String {
    for m in messages {
        if m.get("role").and_then(Value::as_str) == Some("user") {
            let c = m.get("content").and_then(Value::as_str).unwrap_or("");
            if !c.is_empty() {
                return clean_str(c, 140);
            }
        }
    }
    String::new()
}

fn meta_json(r: &sqlx::postgres::PgRow) -> Result<Value, sqlx::Error> {
    use sqlx::Row;
    Ok(json!({
        "id": r.try_get::<String, _>("chat_id")?,
        "title": r.try_get::<String, _>("title")?,
        "createdAt": r.try_get::<i64, _>("created_ms")?,
        "updatedAt": r.try_get::<i64, _>("updated_ms")?,
        "pinned": r.try_get::<bool, _>("pinned")?,
        "providerId": r.try_get::<String, _>("provider_id")?,
        "model": r.try_get::<String, _>("model")?,
        "count": r.try_get::<i32, _>("msg_count")?,
        "snippet": r.try_get::<String, _>("snippet")?,
    }))
}

const META_COLS: &str =
    "chat_id, title, created_ms, updated_ms, pinned, provider_id, model, msg_count, snippet";

async fn chats_list(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    let rows = sqlx::query(&format!(
        "SELECT {META_COLS} FROM ai_chats WHERE user_id = $1::uuid ORDER BY updated_ms DESC"
    ))
    .bind(user.id.as_str())
    .fetch_all(&state.pool)
    .await?;
    let mut list = Vec::new();
    for r in &rows {
        list.push(meta_json(r)?);
    }
    Ok(json_ok(json!({ "chats": list })))
}

async fn chat_get(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    use sqlx::Row;
    let id = chat_id(ctx.query.get("id").map(|s| json!(s)).as_ref());
    let not_found = || err(404, json!({ "error": "Conversación no encontrada" }));
    if id.is_empty() {
        return Err(not_found());
    }
    let c = sqlx::query(
        "SELECT id, chat_id, title, created_ms, updated_ms, pinned, provider_id, model, persona_id, system \
         FROM ai_chats WHERE user_id = $1::uuid AND chat_id = $2",
    )
    .bind(user.id.as_str())
    .bind(id.as_str())
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(not_found)?;
    let pk: i64 = c.try_get("id")?;
    let rows = sqlx::query(
        "SELECT msg_id, role, content, ts_ms, model, provider, thinking, steps::text AS steps, ms, v, complex, \
                limit_kind, usage_in, usage_out, usage_est, stopped, stop, attachments::text AS attachments, use_tools \
         FROM ai_messages WHERE chat_pk = $1 ORDER BY pos",
    )
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;
    let mut messages = Vec::new();
    for r in &rows {
        let role: String = r.try_get("role")?;
        let mut m = Map::new();
        m.insert("id".into(), json!(r.try_get::<String, _>("msg_id")?));
        m.insert("role".into(), json!(role));
        m.insert("content".into(), json!(r.try_get::<String, _>("content")?));
        m.insert("ts".into(), json!(r.try_get::<i64, _>("ts_ms")?));
        if role == "assistant" {
            m.insert("model".into(), json!(r.try_get::<Option<String>, _>("model")?.unwrap_or_default()));
            m.insert("provider".into(), json!(r.try_get::<Option<String>, _>("provider")?.unwrap_or_default()));
            if let Some(t) = r.try_get::<Option<String>, _>("thinking")? {
                m.insert("thinking".into(), json!(t));
            }
            if let Some(s) = r.try_get::<Option<String>, _>("steps")? {
                if let Ok(v) = serde_json::from_str::<Value>(&s) {
                    m.insert("steps".into(), v);
                }
            }
            if let Some(ms) = r.try_get::<Option<i64>, _>("ms")? {
                m.insert("ms".into(), json!(ms));
            }
            if let Some(v) = r.try_get::<Option<i16>, _>("v")? {
                m.insert("v".into(), json!(v));
            }
            if r.try_get::<bool, _>("complex")? {
                m.insert("complex".into(), json!(true));
            }
            if let Some(l) = r.try_get::<Option<String>, _>("limit_kind")? {
                m.insert("limit".into(), json!(l));
            }
            if let (Some(i), Some(o)) = (
                r.try_get::<Option<i64>, _>("usage_in")?,
                r.try_get::<Option<i64>, _>("usage_out")?,
            ) {
                let mut u = Map::new();
                u.insert("in".into(), json!(i));
                u.insert("out".into(), json!(o));
                if r.try_get::<bool, _>("usage_est")? {
                    u.insert("est".into(), json!(true));
                }
                m.insert("usage".into(), Value::Object(u));
            }
            if r.try_get::<bool, _>("stopped")? {
                m.insert("stopped".into(), json!(true));
            }
            if let Some(s) = r.try_get::<Option<String>, _>("stop")? {
                m.insert("stop".into(), json!(s));
            }
        }
        if let Some(a) = r.try_get::<Option<String>, _>("attachments")? {
            if let Ok(v) = serde_json::from_str::<Value>(&a) {
                m.insert("attachments".into(), v);
            }
        }
        if let Some(t) = r.try_get::<Option<Vec<String>>, _>("use_tools")? {
            m.insert("useTools".into(), json!(t));
        }
        messages.push(Value::Object(m));
    }
    Ok(json_ok(json!({ "chat": {
        "id": c.try_get::<String, _>("chat_id")?,
        "title": c.try_get::<String, _>("title")?,
        "createdAt": c.try_get::<i64, _>("created_ms")?,
        "updatedAt": c.try_get::<i64, _>("updated_ms")?,
        "pinned": c.try_get::<bool, _>("pinned")?,
        "providerId": c.try_get::<String, _>("provider_id")?,
        "model": c.try_get::<String, _>("model")?,
        "personaId": c.try_get::<String, _>("persona_id")?,
        "system": c.try_get::<String, _>("system")?,
        "messages": messages,
    } })))
}

async fn chat_save(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    use sqlx::Row;
    let b = body_json(&ctx.json_body().await?);
    let Some(c) = b.get("chat").and_then(clean_chat) else {
        return Err(bad("Conversación no válida"));
    };
    let size = serde_json::to_string(&c.messages).map(|s| s.len()).unwrap_or(0);
    if crate::files::drive::used_bytes(state, &user.id, &c.id).await? + size as i64 > crate::files::drive::DB_QUOTA {
        return Err(err(
            413,
            json!({
                "error": "No queda espacio en los 50 MB de Launchpad. Borra chats o archivos.",
                "code": "chat_too_big"
            }),
        ));
    }
    let uid = user.id.as_str();
    let mut tx = state.pool.begin().await?;
    // Bloqueo por usuario (equivale a lp_with_lock 'index'): el límite de chats no se salta en paralelo
    sqlx::query("SELECT 1 FROM users WHERE id = $1::uuid FOR UPDATE")
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    let (count, exists) = sqlx::query_as::<_, (i64, bool)>(
        "SELECT count(*), COALESCE(bool_or(chat_id = $2), false) FROM ai_chats WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .bind(c.id.as_str())
    .fetch_one(&mut *tx)
    .await?;
    if !exists && count >= MAX_CHATS {
        return Err(err(
            409,
            json!({
                "error": format!("Has alcanzado el máximo de {MAX_CHATS} conversaciones. Elimina algunas para continuar."),
                "code": "chat_limit"
            }),
        ));
    }
    let row = sqlx::query(&format!(
        "INSERT INTO ai_chats (user_id, chat_id, title, created_ms, updated_ms, pinned, provider_id, model, \
                               persona_id, system, msg_count, snippet) \
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) \
         ON CONFLICT (user_id, chat_id) DO UPDATE SET \
            title = EXCLUDED.title, created_ms = EXCLUDED.created_ms, updated_ms = EXCLUDED.updated_ms, \
            pinned = EXCLUDED.pinned, provider_id = EXCLUDED.provider_id, model = EXCLUDED.model, \
            persona_id = EXCLUDED.persona_id, system = EXCLUDED.system, \
            msg_count = EXCLUDED.msg_count, snippet = EXCLUDED.snippet \
         RETURNING id, {META_COLS}"
    ))
    .bind(uid)
    .bind(c.id.as_str())
    .bind(c.title.as_str())
    .bind(c.created)
    .bind(c.updated)
    .bind(c.pinned)
    .bind(c.provider_id.as_str())
    .bind(c.model.as_str())
    .bind(c.persona_id.as_str())
    .bind(c.system.as_str())
    .bind(c.messages.len() as i32)
    .bind(snippet_of(&c.messages))
    .fetch_one(&mut *tx)
    .await?;
    let pk: i64 = row.try_get("id")?;
    sqlx::query("DELETE FROM ai_messages WHERE chat_pk = $1")
        .bind(pk)
        .execute(&mut *tx)
        .await?;
    for (i, m) in c.messages.iter().enumerate() {
        let s = |k: &str| m.get(k).and_then(Value::as_str).map(str::to_string);
        let n = |k: &str| m.get(k).and_then(Value::as_i64);
        let flag = |k: &str| m.get(k).and_then(Value::as_bool).unwrap_or(false);
        let usage = m.get("usage");
        let use_tools: Option<Vec<String>> = m.get("useTools").and_then(Value::as_array).map(|a| {
            a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()
        });
        sqlx::query(
            "INSERT INTO ai_messages \
               (chat_pk, pos, msg_id, role, content, ts_ms, model, provider, thinking, steps, ms, v, complex, \
                limit_kind, usage_in, usage_out, usage_est, stopped, stop, attachments, use_tools) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19, \
                     $20::jsonb, $21)",
        )
        .bind(pk)
        .bind(i as i32)
        .bind(s("id").unwrap_or_default())
        .bind(s("role").unwrap_or_default())
        .bind(s("content").unwrap_or_default())
        .bind(n("ts").unwrap_or(0))
        .bind(s("model"))
        .bind(s("provider"))
        .bind(s("thinking"))
        .bind(m.get("steps").map(|v| v.to_string()))
        .bind(n("ms"))
        .bind(n("v").map(|v| v as i16))
        .bind(flag("complex"))
        .bind(s("limit"))
        .bind(usage.and_then(|u| u.get("in")).and_then(Value::as_i64))
        .bind(usage.and_then(|u| u.get("out")).and_then(Value::as_i64))
        .bind(usage.and_then(|u| u.get("est")).and_then(Value::as_bool).unwrap_or(false))
        .bind(flag("stopped"))
        .bind(s("stop"))
        .bind(m.get("attachments").map(|v| v.to_string()))
        .bind(use_tools)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(json_ok(json!({ "ok": true, "meta": meta_json(&row)? })))
}

async fn chat_meta(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = chat_id(b.get("id"));
    if id.is_empty() {
        return Err(bad("Identificador no válido"));
    }
    let uid = user.id.as_str();
    let title: Option<String> = b.get("title").map(|t| clean_text(t, 120));
    let pinned: Option<bool> = b.get("pinned").map(php_bool);
    let row = sqlx::query(&format!(
        "UPDATE ai_chats SET title = COALESCE($3, title), pinned = COALESCE($4, pinned) \
         WHERE user_id = $1::uuid AND chat_id = $2 RETURNING {META_COLS}"
    ))
    .bind(uid)
    .bind(id.as_str())
    .bind(title)
    .bind(pinned)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| err(404, json!({ "error": "Conversación no encontrada" })))?;
    Ok(json_ok(json!({ "ok": true, "meta": meta_json(&row)? })))
}

async fn chat_delete(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let uid = user.id.as_str();
    if b.get("all").is_some_and(php_bool) {
        if b.get("confirm").and_then(Value::as_str) != Some("DELETE") {
            return Err(bad("Envía confirm: DELETE"));
        }
        sqlx::query("DELETE FROM ai_chats WHERE user_id = $1::uuid")
            .bind(uid)
            .execute(&state.pool)
            .await?;
        return Ok(json_ok(json!({ "ok": true })));
    }
    let id = chat_id(b.get("id"));
    if id.is_empty() {
        return Err(bad("Identificador no válido"));
    }
    sqlx::query("DELETE FROM ai_chats WHERE user_id = $1::uuid AND chat_id = $2")
        .bind(uid)
        .bind(id.as_str())
        .execute(&state.pool)
        .await?;
    Ok(json_ok(json!({ "ok": true })))
}

/// Posición (en caracteres) de `needle` en `hay` sin distinguir mayúsculas.
fn find_ci(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    let low = |c: char| c.to_lowercase().next().unwrap_or(c);
    let n: Vec<char> = needle.iter().map(|c| low(*c)).collect();
    (0..=hay.len() - n.len()).find(|&i| (0..n.len()).all(|j| low(hay[i + j]) == n[j]))
}

async fn search(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    use sqlx::Row;
    let q = clean_str(ctx.query.get("q").map_or("", String::as_str), 100);
    if q.chars().count() < 2 {
        return Ok(json_ok(json!({ "results": [] })));
    }
    let like = format!(
        "%{}%",
        q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
    );
    let uid = user.id.as_str();
    let rows = sqlx::query(&format!(
        "SELECT id, {META_COLS} FROM ai_chats c WHERE c.user_id = $1::uuid AND ( \
             c.title ILIKE $2 ESCAPE '\\' OR EXISTS ( \
                 SELECT 1 FROM ai_messages m WHERE m.chat_pk = c.id AND m.content ILIKE $2 ESCAPE '\\')) \
         ORDER BY c.updated_ms DESC LIMIT 30"
    ))
    .bind(uid)
    .bind(like.as_str())
    .fetch_all(&state.pool)
    .await?;
    let needle: Vec<char> = q.chars().collect();
    let mut results = Vec::new();
    for r in &rows {
        let pk: i64 = r.try_get("id")?;
        let content = sqlx::query_scalar::<_, String>(
            "SELECT content FROM ai_messages WHERE chat_pk = $1 AND content ILIKE $2 ESCAPE '\\' ORDER BY pos LIMIT 1",
        )
        .bind(pk)
        .bind(like.as_str())
        .fetch_optional(&state.pool)
        .await?;
        let snippet = content
            .map(|t| {
                let chars: Vec<char> = t.chars().collect();
                let pos = find_ci(&chars, &needle).unwrap_or(0);
                let start = pos.saturating_sub(50);
                chars[start..].iter().take(160).collect::<String>()
            })
            .unwrap_or_default();
        let mut meta = meta_json(r)?;
        meta["match"] = json!(snippet);
        results.push(meta);
    }
    Ok(json_ok(json!({ "results": results })))
}

/// POST `ai/wipe`: borra chats, claves o todo (los ajustes vuelven a los valores por defecto).
async fn wipe(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    if b.get("confirm").and_then(Value::as_str) != Some("DELETE") {
        return Err(bad("Envía confirm: DELETE"));
    }
    let what = b.get("what").and_then(Value::as_str).unwrap_or("");
    if !["chats", "keys", "all"].contains(&what) {
        return Err(bad("Opción no válida"));
    }
    let uid = user.id.as_str();
    let mut tx = state.pool.begin().await?;
    if what == "chats" || what == "all" {
        sqlx::query("DELETE FROM ai_chats WHERE user_id = $1::uuid")
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    if what == "keys" || what == "all" {
        sqlx::query("DELETE FROM ai_keys WHERE user_id = $1::uuid")
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    if what == "all" {
        // Los ajustes vuelven a los valores por defecto, pero se conserva la carpeta de la biblioteca
        let keep = sqlx::query_as::<_, (String, String)>(
            "SELECT library_folder_id, library_legacy_id FROM ai_settings WHERE user_id = $1::uuid",
        )
        .bind(uid)
        .fetch_optional(&mut *tx)
        .await?;
        let d = Settings {
            library_folder_id: keep.as_ref().map(|k| k.0.clone()).unwrap_or_default(),
            library_legacy_id: keep.map(|k| k.1).unwrap_or_default(),
            ..Settings::default()
        };
        save_settings(&mut tx, uid, &d).await?;
    }
    tx.commit().await?;
    Ok(json_ok(json!({ "ok": true })))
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
        ("settings", "GET" | "POST") => settings(state, user, ctx).await,
        ("key", "POST") => key(state, user, ctx).await,
        ("models", "GET") => models(state, user, ctx).await,
        ("chat", "POST") => chat(state, user, ctx).await,
        ("chats", "GET") => chats_list(state, user).await,
        ("chat-get", "GET") => chat_get(state, user, ctx).await,
        ("chat-save", "POST") => chat_save(state, user, ctx).await,
        ("chat-meta", "POST") => chat_meta(state, user, ctx).await,
        ("chat-delete", "POST") => chat_delete(state, user, ctx).await,
        ("search", "GET") => search(state, user, ctx).await,
        ("wipe", "POST") => wipe(state, user, ctx).await,
        ("suggestions", "GET") => crate::ai::ai_rec::suggestions_get(state, user).await,
        ("suggestions", "POST") => crate::ai::ai_rec::suggestions_post(state, user, ctx).await,
        ("web", "POST") => crate::ai::ai_web::web(state, user, ctx).await,
        ("searchkey", "POST") => crate::ai::ai_web::searchkey(state, user, ctx).await,
        ("custom-test", "POST") => crate::ai::ai_custom::custom_test(state, user, ctx).await,
        ("insights", "POST") => crate::ai::ai_rec::insights(state, user, ctx).await,
        _ => Err(AppError::NotMigrated(format!("ai/{action}"))),
    }
}
