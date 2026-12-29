//! Rutas de datos de usuario: `data`, recursos individuales, `track` y `wipe` (equivalen a index.php).

use axum::{
    body::Bytes,
    http::{header, HeaderValue},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use crate::{account::auth::CurrentUser, account::clean, infra::error::AppError, services::news, account::repo, infra::util::is_container, AppState};

pub fn json_ok(v: Value) -> Response {
    let mut res = Json(v).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// `getBody()` de PHP: cuerpo JSON que sea objeto o lista; `None` si está vacío o no es válido.
fn parse_body(body: &Bytes) -> Option<Value> {
    if body.is_empty() {
        return None;
    }
    match serde_json::from_slice::<Value>(body) {
        Ok(v) if is_container(&v) => Some(v),
        _ => None,
    }
}

/// GET `data`: todos los recursos del usuario (sin `planner`, como en PHP).
pub async fn get_all(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    let p = &state.pool;
    repo::ensure_seeded(p, uid).await?;

    let links = repo::load_links(p, uid).await?;
    let sections = repo::load_sections(p, uid).await?;
    let pinned = repo::load_pinned(p, uid).await?;
    let usage = repo::load_usage(p, uid).await?;
    let history = repo::load_history(p, uid).await?;
    let searches = repo::load_searches(p, uid).await?;
    let groups = repo::load_groups(p, uid).await?;
    let notes = repo::load_notes(p, uid).await?;
    let tasks = repo::load_tasks(p, uid).await?;
    let countdowns = repo::load_countdowns(p, uid).await?;
    let config = repo::load_config(p, uid).await?;
    news::touch(state, uid, &config).await;

    Ok(json_ok(json!({
        "links": links,
        "sections": sections,
        "pinned": pinned,
        "usage": usage,
        "history": history,
        "searches": searches,
        "groups": groups,
        "notes": notes,
        "tasks": tasks,
        "countdowns": countdowns,
        "config": config,
        "user": { "email": user.email, "name": user.name },
    })))
}

/// POST `data`: recursos parciales o completos; todo en una transacción (o se guarda todo o nada).
pub async fn post_all(state: &AppState, user: &CurrentUser, body: &Bytes) -> Result<Response, AppError> {
    let Some(b) = parse_body(body) else {
        return Err(AppError::BadRequest("Invalid JSON".to_string()));
    };
    let uid = user.id.as_str();
    repo::ensure_seeded(&state.pool, uid).await?;
    let mut tx = state.pool.begin().await?;
    for key in repo::RESOURCES {
        if let Some(v) = b.get(key) {
            repo::save_resource(&mut tx, uid, key, v).await?;
        }
    }
    tx.commit().await?;
    if b.get("config").is_some() {
        if let Ok(cfg) = repo::load_config(&state.pool, uid).await {
            news::index_sync(state, uid, &cfg).await;
        }
    }
    Ok(json_ok(json!({ "ok": true })))
}

/// GET de un recurso concreto.
pub async fn resource_get(state: &AppState, user: &CurrentUser, name: &str) -> Result<Response, AppError> {
    let uid = user.id.as_str();
    repo::ensure_seeded(&state.pool, uid).await?;
    let v = repo::load_resource(&state.pool, uid, name).await?;
    Ok(json_ok(v))
}

/// POST/PUT de un recurso concreto.
pub async fn resource_save(
    state: &AppState,
    user: &CurrentUser,
    name: &str,
    body: &Bytes,
) -> Result<Response, AppError> {
    let Some(b) = parse_body(body) else {
        return Err(AppError::BadRequest("Invalid JSON".to_string()));
    };
    let uid = user.id.as_str();
    repo::ensure_seeded(&state.pool, uid).await?;
    let mut tx = state.pool.begin().await?;
    repo::save_resource(&mut tx, uid, name, &b).await?;
    tx.commit().await?;
    if name == "config" {
        if let Ok(cfg) = repo::load_config(&state.pool, uid).await {
            news::index_sync(state, uid, &cfg).await;
        }
    }
    Ok(json_ok(json!({ "ok": true })))
}

/// POST `track`: registra el uso de un enlace (uso + historial).
pub async fn track(state: &AppState, user: &CurrentUser, body: &Bytes) -> Result<Response, AppError> {
    let b = parse_body(body).unwrap_or(Value::Null);
    let src = b.get("link").filter(|x| !x.is_null()).unwrap_or(&b);
    let Some(link) = clean::link(src) else {
        return Err(AppError::BadRequest("URL no válida".to_string()));
    };
    let uid = user.id.as_str();
    repo::ensure_seeded(&state.pool, uid).await?;
    repo::track(&state.pool, uid, &link).await?;
    Ok(json_ok(json!({ "ok": true })))
}

/// POST `wipe`: exige `{"confirm":"DELETE"}`; restablece todos los recursos.
pub async fn wipe(state: &AppState, user: &CurrentUser, body: &Bytes) -> Result<Response, AppError> {
    let b = parse_body(body).unwrap_or(Value::Null);
    if b.get("confirm").and_then(Value::as_str) != Some("DELETE") {
        return Err(AppError::BadRequest("Envía confirm: DELETE".to_string()));
    }
    repo::wipe(&state.pool, user.id.as_str()).await?;
    Ok(json_ok(json!({ "ok": true })))
}
