//! Sugerencias de la barra de búsqueda de Inicio (`_suggest.php`).
//!
//! La petición la hace el servidor (la CSP del navegador bloquea el JSONP directo) con caché de 10 min
//! y límite de uso. Fuentes: Google Suggest y DuckDuckGo como respaldo (endpoints públicos no
//! documentados oficialmente). Si ambas fallan, el cliente usa sus búsquedas anteriores.
//!
//!   GET suggest?q=texto&lang=es|en → {"q","suggestions":[…],"source":"google|duckduckgo|cache|…"}
//!
//! Diferencia con PHP: la caché es en memoria (PHP usaba `data/suggestcache`) y el límite es por IP.

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use axum::{http::StatusCode, response::Response};
use serde_json::{json, Value};

use crate::{
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    infra::util::{clean_str, trim_php},
    AppState,
};

const TTL: Duration = Duration::from_secs(600);

type Cache = Mutex<HashMap<String, (Instant, Vec<String>)>>;

fn cache() -> &'static Cache {
    static C: OnceLock<Cache> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// `[consulta, [sugerencias…]]` → hasta 8 únicas y limpias; `None` si el formato no es el esperado.
fn parse(raw: &[u8]) -> Option<Vec<String>> {
    let d: Value = serde_json::from_slice(raw).ok()?;
    let list = d.get(1)?.as_array()?;
    let mut out: Vec<String> = Vec::new();
    for s in list {
        let s = s.as_str().map(|s| clean_str(s, 120)).unwrap_or_default();
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
        if out.len() >= 8 {
            break;
        }
    }
    Some(out)
}

pub async fn route(state: &AppState, ctx: &Ctx) -> Result<Response, AppError> {
    if ctx.method != axum::http::Method::GET {
        return Err(AppError::Custom(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "error": "Método no permitido" }),
        ));
    }
    let q = trim_php(ctx.query.get("q").map_or("", String::as_str)).to_string();
    let lang = if ctx.query.get("lang").map(String::as_str) == Some("en") { "en" } else { "es" };
    if q.is_empty() || q.chars().count() > 100 {
        return Ok(json_ok(json!({ "q": q, "suggestions": [], "source": "none" })));
    }
    if !state.limiter.allow("suggest", &ctx.ip, 180, Duration::from_secs(60)) {
        return Err(AppError::Custom(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "q": q, "suggestions": [], "source": "rate_limited" }),
        ));
    }
    let key = format!("{lang}|{}", q.to_lowercase());
    {
        let c = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((t, list)) = c.get(&key) {
            if t.elapsed() < TTL {
                return Ok(json_ok(json!({ "q": q, "suggestions": list, "source": "cache" })));
            }
        }
    }
    let sources = [
        (
            "google",
            reqwest::Url::parse_with_params(
                "https://suggestqueries.google.com/complete/search",
                &[("client", "firefox"), ("hl", lang), ("q", q.as_str())],
            ),
        ),
        (
            "duckduckgo",
            reqwest::Url::parse_with_params(
                "https://duckduckgo.com/ac/",
                &[("type", "list"), ("q", q.as_str())],
            ),
        ),
    ];
    for (name, url) in sources {
        let Ok(url) = url else { continue };
        let resp = state
            .http
            .get(url)
            .header("Accept", "application/json")
            .header("User-Agent", "Mozilla/5.0 (compatible; Launchpad)")
            .timeout(Duration::from_secs(4))
            .send()
            .await;
        let Ok(resp) = resp else { continue };
        if resp.status() != StatusCode::OK {
            continue;
        }
        let Ok(bytes) = resp.bytes().await else { continue };
        if let Some(list) = parse(&bytes) {
            let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
            if c.len() > 2000 {
                c.retain(|_, (t, _)| t.elapsed() < Duration::from_secs(86_400));
            }
            c.insert(key, (Instant::now(), list.clone()));
            return Ok(json_ok(json!({ "q": q, "suggestions": list, "source": name })));
        }
    }
    Ok(json_ok(json!({ "q": q, "suggestions": [], "source": "unavailable" })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsea_formato_google_y_ddg() {
        let raw = br#"["hola",["hola mundo","hola mundo","  ", "hola que tal", 5]]"#;
        assert_eq!(parse(raw).unwrap(), vec!["hola mundo", "hola que tal"]);
        assert!(parse(b"{}").is_none());
        assert!(parse(b"no json").is_none());
    }
}
