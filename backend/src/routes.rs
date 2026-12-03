use std::collections::HashMap;

use axum::{
    extract::{Path, Query, Request, State},
    http::Method,
    response::{IntoResponse, Response},
    routing::any,
    Json, Router,
};
use serde_json::json;
use tower::ServiceExt;
use tower_http::{services::ServeDir, trace::TraceLayer};

use crate::{error::AppError, AppState};

/// Rutas de la API (dos formas, como en PHP) y servidor de estáticos.
///
/// - `/app/api/<ruta>`            (la reescritura de app/.htaccess)
/// - `/app/api/index.php?path=<ruta>` (forma que también está guardada dentro de los datos de usuario)
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/app/api/index.php", any(api_by_query))
        .route("/app/api/*rest", any(api_by_path))
        .fallback(static_fallback)
        .with_state(state)
        .layer(TraceLayer::new_for_http())
}

async fn api_by_path(
    State(state): State<AppState>,
    method: Method,
    axum::extract::Path(rest): Path<String>,
) -> Result<Response, AppError> {
    dispatch(&state, &method, &rest).await
}

async fn api_by_query(
    State(state): State<AppState>,
    method: Method,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, AppError> {
    let path = q.get("path").or_else(|| q.get("p")).cloned().unwrap_or_default();
    dispatch(&state, &method, &path).await
}

/// Equivale al enrutado de `index.php`. Por ahora solo `health`; el resto responde 501
/// (`not_migrated`) para que cualquier hueco sea visible y no falle en silencio.
async fn dispatch(state: &AppState, method: &Method, path: &str) -> Result<Response, AppError> {
    let path = path.trim_matches('/');
    let resource = path.split('/').next().unwrap_or("");

    match (resource, method.as_str()) {
        ("health", "GET") => health(state).await,
        _ => Err(AppError::NotMigrated(path.to_string())),
    }
}

async fn health(state: &AppState) -> Result<Response, AppError> {
    sqlx::query("SELECT 1").execute(&state.pool).await?;
    Ok(Json(json!({
        "ok": true,
        "app": "Launchpad",
        "authenticated": false,
        "backend": "rust",
        "database": "up",
        "cron": {}
    }))
    .into_response())
}

/// Sirve index.html, app/, assets/ y docs/ desde LP_STATIC_DIR, y nada más.
/// Apache lo garantizaba con .htaccess; aquí se hace con una lista de rutas permitidas para no
/// exponer app/api/*.php, data/, private/, backend/ (con su .env) ni ficheros ocultos.
async fn static_fallback(State(state): State<AppState>, req: Request) -> Response {
    if !static_path_allowed(req.uri().path()) {
        return AppError::NotFound.into_response();
    }
    match ServeDir::new(&state.config.static_dir).oneshot(req).await {
        Ok(res) => res.into_response(),
        Err(never) => match never {},
    }
}

fn static_path_allowed(path: &str) -> bool {
    if path.contains("..") || path.contains("/.") || path.contains('\\') || path.contains('\0') {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    if lower.starts_with("/app/api") || lower.ends_with(".php") || lower.ends_with(".md") {
        return false;
    }
    path == "/"
        || path == "/index.html"
        || path.starts_with("/app/")
        || path.starts_with("/assets/")
        || path.starts_with("/docs/")
}
