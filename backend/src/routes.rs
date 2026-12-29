use std::{collections::HashMap, net::SocketAddr};

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::any,
    Json, Router,
};
use serde_json::json;
use tower::ServiceExt;
use tower_http::{services::ServeDir, trace::TraceLayer};

use crate::{
    files::preview,
    ai::ai_tools, ai::ai_x, account::auth, files::convert, services::cron, infra::ctx::Ctx, account::data_routes, files::drive, files::drive_views, infra::error::AppError, services::news, services::notify,
    services::org, account::repo, services::suggest, files::zip, AppState,
};

/// Rutas de la API (dos formas, como en PHP) y servidor de estáticos.
///
/// - `/app/api/<ruta>`                 (la reescritura de app/.htaccess)
/// - `/app/api/index.php?path=<ruta>`  (forma que también está incrustada en URLs de iconos)
pub fn router(state: AppState) -> Router {
    // Límite del cuerpo para multipart (subidas): hasta 20 archivos del tamaño máximo + 1 MB de campos.
    // El JSON se limita aparte a 6 MB en `Ctx::json_body`.
    let upload_limit = state.config.upload_max_mb as usize * 20 * 1024 * 1024 + 1024 * 1024;
    Router::new()
        .route("/app/api/index.php", any(api_by_query))
        .route("/app/api/*rest", any(api_by_path))
        .fallback(static_fallback)
        .layer(middleware::from_fn_with_state(state.clone(), canonical_host))
        .layer(middleware::from_fn_with_state(state.clone(), error_pages))
        .with_state(state)
        .layer(DefaultBodyLimit::max(upload_limit))
        .layer(middleware::from_fn(security_headers))
        .layer(TraceLayer::new_for_http())
}

/// En local, las páginas se sirven siempre desde el mismo host que usa Google, para no perder la sesión.
async fn canonical_host(State(state): State<AppState>, req: Request, next: Next) -> Response {
    if state.config.env_local && req.method() == Method::GET {
        let host = req.headers().get("host").and_then(|v| v.to_str().ok()).unwrap_or("");
        let path = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
        let target = state.config.google_redirect_uri.as_deref().and_then(|r| auth::canonical_location(r, host, path));
        if let Some(to) = target {
            return axum::response::Redirect::temporary(&to).into_response();
        }
    }
    next.run(req).await
}

async fn api_by_path(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(query): Query<HashMap<String, String>>,
    Path(rest): Path<String>,
    req: Request,
) -> Result<Response, AppError> {
    let mut ctx = Ctx::new(&state, peer, query, req);
    dispatch(&state, &mut ctx, &rest).await
}

async fn api_by_query(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(query): Query<HashMap<String, String>>,
    req: Request,
) -> Result<Response, AppError> {
    let path = query
        .get("path")
        .or_else(|| query.get("p"))
        .cloned()
        .unwrap_or_default();
    let mut ctx = Ctx::new(&state, peer, query, req);
    dispatch(&state, &mut ctx, &path).await
}

/// Equivale al enrutado de `index.php`. Lo no migrado responde 501 (`not_migrated`) para que
/// cualquier hueco sea visible y no falle en silencio.
async fn dispatch(state: &AppState, ctx: &mut Ctx, path: &str) -> Result<Response, AppError> {
    let path = path.trim_matches('/');
    let method = ctx.method.clone();

    if method == Method::OPTIONS {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }

    // Scripts de autenticación (en PHP son ficheros aparte, sin pasar por el CSRF del router).
    if method == Method::GET {
        match path {
            "auth/login.php" => return auth::login(state, &ctx.headers, &ctx.ip).await,
            "auth/callback.php" => {
                return auth::callback(state, &ctx.headers, &ctx.query, &ctx.ip).await
            }
            _ => {}
        }
    }

    auth::csrf_check(&method, &ctx.headers)?;

    let segments: Vec<&str> = if path.is_empty() {
        Vec::new()
    } else {
        path.split('/').collect()
    };
    let resource = segments.first().copied().unwrap_or("");
    match (resource, method.as_str()) {
        ("health", "GET") => return health(state, ctx).await,
        // Cron protegido por secreto (sin sesión), como en index.php
        ("cron", "GET" | "POST") => return cron::route(state, ctx, &segments).await,
        ("me", "GET") => return auth::me(state, &ctx.headers).await,
        ("logout", "POST") => return auth::logout(state, &ctx.headers).await,
        _ => {}
    }

    // Todo lo siguiente requiere autenticación, como en PHP.
    let user = auth::require_user(state, &ctx.headers).await?;

    match (resource, method.as_str()) {
        ("wipe", "POST") => {
            let body = ctx.json_body().await?;
            let res = data_routes::wipe(state, &user, &body).await?;
            // Ganchos de las extensiones (`lp_ext_fire('wipe')` + noticias en PHP)
            news::wipe_user(state, &user.id).await;
            ai_x::wipe(state, &user).await;
            org::wipe(state, &user).await;
            return Ok(res);
        }
        ("track", "POST") => {
            let body = ctx.json_body().await?;
            return data_routes::track(state, &user, &body).await;
        }
        ("data" | "", "GET") => return data_routes::get_all(state, &user).await,
        ("data", "POST") => {
            let body = ctx.json_body().await?;
            return data_routes::post_all(state, &user, &body).await;
        }
        (r, "GET") if repo::RESOURCES.contains(&r) => {
            return data_routes::resource_get(state, &user, r).await
        }
        (r, "POST" | "PUT") if repo::RESOURCES.contains(&r) => {
            let body = ctx.json_body().await?;
            return data_routes::resource_save(state, &user, r, &body).await;
        }
        // Las extensiones se despachan ANTES que el núcleo (`lp_ext_dispatch` en PHP)
        ("focus", _) => return org::focus(state, &user, ctx, &segments).await,
        ("zones", _) => return org::zones(state, &user, ctx).await,
        ("ai", _) => {
            if let Some(res) = ai_tools::route(state, &user, ctx, &segments).await? {
                return Ok(res);
            }
            return ai_x::route(state, &user, ctx, &segments).await;
        }
        ("suggest", _) => return suggest::route(state, ctx).await,
        ("news", _) => return news::route(state, &user, ctx, &segments).await,
        ("presence", "POST") => return notify::presence_route(state, &user, ctx).await,
        ("drive", _) => {
            if let Some(res) = drive_views::route(state, &user, ctx, &segments).await? {
                return Ok(res);
            }
            if segments.get(1) == Some(&"zip-job") {
                return zip::route(state, &user, ctx, &segments).await;
            }
            if matches!(segments.get(1), Some(&"tools") | Some(&"preview")) {
                return preview::route(state, &user, ctx, &segments).await;
            }
            if matches!(segments.get(1), Some(&"convert") | Some(&"convert-caps")) {
                return convert::route(state, &user, ctx, &segments).await;
            }
            return drive::route(state, &user, ctx, &segments).await;
        }
        _ => {}
    }

    Err(AppError::NotMigrated(path.to_string()))
}

async fn health(state: &AppState, ctx: &Ctx) -> Result<Response, AppError> {
    sqlx::query("SELECT 1").execute(&state.pool).await?;
    let authenticated = auth::current_user(state, &ctx.headers).await?.is_some();
    // Estado del cron: público solo con fechas y ok/fallo; los mensajes de error requieren ?secret=
    let expected = state.config.cron_secret.as_deref().unwrap_or("");
    let given = ctx.query.get("secret").map(String::as_str).unwrap_or("");
    let with_errors = !expected.is_empty() && expected == given;
    let cron = cron::health_json(state, with_errors).await;
    Ok(Json(json!({
        "ok": true,
        "app": "Launchpad",
        "authenticated": authenticated,
        "backend": "rust",
        "database": "up",
        "cron": cron
    }))
    .into_response())
}

/// Cabeceras de seguridad de `lp_security_headers()` en todas las respuestas.
/// `microphone=(self)` porque el dictado por voz de las IAs (LPVoice) usa el micrófono del navegador.
async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("x-frame-options", HeaderValue::from_static("SAMEORIGIN"));
    h.insert(
        "referrer-policy",
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(self), geolocation=()"),
    );
    res
}

/// Sirve index.html, app/, assets/ y docs/ desde LP_STATIC_DIR, y nada más.
/// Apache lo garantizaba con .htaccess; aquí se hace con una lista de rutas permitidas para no
/// exponer app/api/*.php, data/, private/, backend/ (con su .env) ni ficheros ocultos.
/// Al navegar (Accept: text/html) los errores salen como página; la API sigue en JSON.
async fn error_pages(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let html = req.method() == axum::http::Method::GET
        && req.headers().get("accept").and_then(|v| v.to_str().ok()).is_some_and(|a| a.contains("text/html"));
    let res = next.run(req).await;
    let status = res.status();
    if !html || !(status.is_client_error() || status.is_server_error()) {
        return res;
    }
    let page = match status.as_u16() {
        401 | 403 => "403.html",
        429 | 500.. => "500.html",
        _ => "404.html",
    };
    match std::fs::read_to_string(std::path::Path::new(&state.config.static_dir).join(page)) {
        Ok(body) => (status, [("content-type", "text/html; charset=utf-8"), ("cache-control", "no-store")], body).into_response(),
        Err(_) => res,
    }
}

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
        || path == "/403.html"
        || path == "/404.html"
        || path == "/500.html"
        || path == "/explorar"
        || path == "/explorar/"
        || path.starts_with("/explorar/")
        || path.starts_with("/app/")
        || path.starts_with("/assets/")
        || path.starts_with("/docs/")
}
