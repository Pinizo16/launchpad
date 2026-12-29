//! Sesiones propias en PostgreSQL, OAuth de Google (Authorization Code + PKCE), cifrado de tokens y CSRF.
//! Equivale a `auth/login.php`, `auth/callback.php`, `me`, `logout` y a las defensas de `index.php`.

use std::{collections::HashMap, net::SocketAddr, time::Duration};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use axum::{
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{infra::error::AppError, AppState};

const COOKIE_NAME: &str = "LPSESSID";
const SESSION_ABSOLUTE_SECS: i64 = 60 * 60 * 24 * 14; // 14 días
const SESSION_IDLE_SECS: i64 = 60 * 60 * 24 * 7; // 7 días sin actividad
const OAUTH_MAX_AGE_SECS: i64 = 600;
const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";

/// Usuario autenticado de la petición actual.
#[derive(Debug, Clone)]
pub struct CurrentUser {
    /// Clave primaria interna (uuid como texto). Se usará en los repositorios de datos.
    #[allow(dead_code)]
    pub id: String,
    pub sub: String,
    pub email: String,
    pub name: String,
    pub picture: String,
}

// ---------------------------------------------------------------- utilidades

fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut buf);
    buf
}

fn random_hex(n: usize) -> String {
    random_bytes(n).iter().map(|b| format!("{b:02x}")).collect()
}

fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn ct_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn valid_token_format(t: &str) -> bool {
    t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Identificador de sesión de la cookie `LPSESSID`, si tiene el formato esperado.
fn session_cookie(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    let prefix = format!("{COOKIE_NAME}=");
    for part in raw.split(';') {
        if let Some(v) = part.trim().strip_prefix(prefix.as_str()) {
            if valid_token_format(v) {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn set_cookie_value(state: &AppState, token: &str) -> HeaderValue {
    let secure = if state.config.cookie_secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_ABSOLUTE_SECS}; HttpOnly; SameSite=Lax{secure}"
    ))
    .expect("la cookie solo contiene caracteres ASCII válidos")
}

fn clear_cookie_value(state: &AppState) -> HeaderValue {
    let secure = if state.config.cookie_secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{secure}"
    ))
    .expect("la cookie solo contiene caracteres ASCII válidos")
}

fn no_store(res: &mut Response) {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
}

/// IP del cliente. Detrás de un proxy de confianza (LP_TRUST_PROXY=true) se toma el último salto
/// de `X-Forwarded-For`, que es el que añade tu proxy; si no, la IP de la conexión.
pub fn client_ip(state: &AppState, headers: &HeaderMap, peer: &SocketAddr) -> String {
    if state.config.trust_proxy {
        if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(last) = v.rsplit(',').next() {
                let t = last.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
        }
    }
    peer.ip().to_string()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn home_url(app_url: &str) -> String {
    let t = app_url.trim_end_matches('/');
    match t.rfind('/') {
        Some(i) => format!("{}/", &t[..i]),
        None => "/".to_string(),
    }
}

/// Página HTML de error de autenticación (como `lp_auth_page`).
fn auth_page(state: &AppState, status: StatusCode, title: &str, msg: &str) -> Response {
    let body = format!(
        "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{t}</title></head><body style=\"font-family:system-ui;max-width:520px;margin:40px auto;padding:0 16px\"><h1>{t}</h1><p>{m}</p><p><a href=\"{home}\">Volver</a></p></body></html>",
        t = esc(title),
        m = esc(msg),
        home = esc(&home_url(&state.config.app_url)),
    );
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

// ---------------------------------------------------------------- dirección única en local

/// `localhost`, `127.0.0.1` y `[::1]` son sitios distintos para las cookies. Si una página se abre
/// con un alias distinto del de `GOOGLE_REDIRECT_URI`, devuelve la dirección a la que hay que ir.
pub fn canonical_location(redirect_uri: &str, host: &str, path_and_query: &str) -> Option<String> {
    const LOOPBACK: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];
    let url = reqwest::Url::parse(redirect_uri).ok()?;
    let wanted = url.host_str()?;
    let given = host_only(host);
    // `host_only` deja el puerto en los literales IPv6
    let given = if given.starts_with("[::1]") { "[::1]".to_string() } else { given };
    if !LOOPBACK.contains(&wanted) || !LOOPBACK.contains(&given.as_str()) || given == wanted {
        return None;
    }
    let path = path_and_query.split('?').next()?;
    if !matches!(path, "/" | "/index.html" | "/app" | "/app/" | "/app/index.html" | "/app/api/auth/login.php") {
        return None;
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!("{}://{wanted}{port}{path_and_query}", url.scheme()))
}

// ---------------------------------------------------------------- CSRF

fn host_only(s: &str) -> String {
    let s = s.trim().to_ascii_lowercase();
    if s.starts_with('[') {
        return s;
    }
    match s.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) => h.to_string(),
        _ => s,
    }
}

/// Mismas reglas que `index.php` para los métodos que cambian estado.
pub fn csrf_check(method: &Method, headers: &HeaderMap) -> Result<(), AppError> {
    if method == Method::GET || method == Method::HEAD {
        return Ok(());
    }
    let hv = |name: &str| -> String {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string()
    };

    let sfs = hv("sec-fetch-site").to_ascii_lowercase();
    if !sfs.is_empty() && sfs != "same-origin" && sfs != "none" {
        return Err(AppError::Forbidden);
    }

    let origin = hv("origin");
    if origin == "null" {
        return Err(AppError::Forbidden);
    }
    if !origin.is_empty() {
        let after_scheme = origin.split("://").nth(1).unwrap_or("");
        let authority = after_scheme.split('/').next().unwrap_or("");
        let origin_host = host_only(authority);
        let host_header = host_only(&hv("host"));
        if origin_host.is_empty() || origin_host != host_header {
            return Err(AppError::Forbidden);
        }
    }

    let ct = hv("content-type").to_ascii_lowercase();
    if !(ct.starts_with("application/json") || ct.starts_with("multipart/form-data")) {
        return Err(AppError::UnsupportedMediaType);
    }
    Ok(())
}

// ---------------------------------------------------------------- cifrado de tokens

fn derive_key(token_key: &str) -> [u8; 32] {
    let digest = Sha256::digest(token_key.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

/// Sobre `v1:` + base64(nonce[12] + ciphertext + tag) con AES-256-GCM.
fn encrypt_tokens(token_key: &str, plain: &Value) -> Result<String, AppError> {
    let cipher = Aes256Gcm::new_from_slice(&derive_key(token_key)).map_err(|_| AppError::Internal)?;
    let nonce_bytes = random_bytes(12);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plain.to_string().as_bytes())
        .map_err(|_| AppError::Internal)?;
    let mut blob = nonce_bytes;
    blob.extend_from_slice(&ct);
    Ok(format!("v1:{}", STANDARD.encode(blob)))
}

fn decrypt_tokens(token_key: &str, payload: &str) -> Option<Value> {
    let b64 = payload.strip_prefix("v1:")?;
    let blob = STANDARD.decode(b64).ok()?;
    if blob.len() < 13 {
        return None;
    }
    let (nonce, ct) = blob.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(&derive_key(token_key)).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(nonce), ct).ok()?;
    serde_json::from_slice(&plain).ok()
}

// ---------------------------------------------------------------- sesión actual

/// Usuario de la sesión, o `None` si no hay sesión válida (caducada o inactiva se elimina).
pub async fn current_user(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Option<CurrentUser>, AppError> {
    let Some(token) = session_cookie(headers) else {
        return Ok(None);
    };
    let hash = hash_token(&token);

    let row = sqlx::query_as::<_, (String, i64, i64, String, String, String, String, i64)>(
        "SELECT u.id::text, \
                EXTRACT(EPOCH FROM s.created_at)::bigint, \
                EXTRACT(EPOCH FROM s.last_seen_at)::bigint, \
                u.google_sub, u.email, u.name, u.picture, \
                EXTRACT(EPOCH FROM now())::bigint \
         FROM sessions s JOIN users u ON u.id = s.user_id \
         WHERE s.token_hash = $1",
    )
    .bind(hash.as_slice())
    .fetch_optional(&state.pool)
    .await?;

    let Some((id, created, last, sub, email, name, picture, now)) = row else {
        return Ok(None);
    };

    if now - created > SESSION_ABSOLUTE_SECS || now - last > SESSION_IDLE_SECS {
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(hash.as_slice())
            .execute(&state.pool)
            .await?;
        return Ok(None);
    }

    // Se refresca como mucho cada 5 minutos para no escribir en cada petición.
    if now - last > 300 {
        sqlx::query("UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1")
            .bind(hash.as_slice())
            .execute(&state.pool)
            .await?;
    }

    Ok(Some(CurrentUser {
        id,
        sub,
        email,
        name,
        picture,
    }))
}

pub async fn require_user(state: &AppState, headers: &HeaderMap) -> Result<CurrentUser, AppError> {
    current_user(state, headers).await?.ok_or(AppError::Unauthorized)
}

// ---------------------------------------------------------------- endpoints

pub async fn me(state: &AppState, headers: &HeaderMap) -> Result<Response, AppError> {
    let body = match current_user(state, headers).await? {
        None => json!({ "authenticated": false }),
        Some(u) => json!({
            "authenticated": true,
            "sub": u.sub,
            "email": u.email,
            "name": u.name,
            "picture": u.picture,
        }),
    };
    let mut res = Json(body).into_response();
    no_store(&mut res);
    Ok(res)
}

pub async fn logout(state: &AppState, headers: &HeaderMap) -> Result<Response, AppError> {
    if let Some(token) = session_cookie(headers) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(hash_token(&token).as_slice())
            .execute(&state.pool)
            .await?;
    }
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, clear_cookie_value(state));
    no_store(&mut res);
    Ok(res)
}

/// `auth/login.php`: crea una sesión anónima con state y verificador PKCE y redirige a Google.
pub async fn login(state: &AppState, headers: &HeaderMap, ip: &str) -> Result<Response, AppError> {
    // Con la sesión abierta no se vuelve a pedir el acceso (ni se pisa la cookie con una anónima).
    if current_user(state, headers).await?.is_some() {
        return Ok(Redirect::to(&state.config.app_url).into_response());
    }
    if !state
        .limiter
        .allow("login", ip, 20, Duration::from_secs(300))
    {
        return Ok(auth_page(
            state,
            StatusCode::TOO_MANY_REQUESTS,
            "Demasiados intentos",
            "Espera unos minutos y vuelve a intentarlo.",
        ));
    }
    let cfg = &state.config;
    let (Some(client_id), Some(redirect)) =
        (cfg.google_client_id.as_deref(), cfg.google_redirect_uri.as_deref())
    else {
        return Ok(auth_page(
            state,
            StatusCode::SERVICE_UNAVAILABLE,
            "Google Auth no está configurado",
            "Falta la configuración del servidor (GOOGLE_CLIENT_ID / GOOGLE_REDIRECT_URI). Revisa backend/.env.",
        ));
    };
    if cfg.token_key.as_deref().map_or(true, |k| k.len() < 32) {
        return Ok(auth_page(
            state,
            StatusCode::SERVICE_UNAVAILABLE,
            "Configuración incompleta",
            "Falta LP_TOKEN_KEY (mínimo 32 caracteres aleatorios).",
        ));
    }

    let token = random_hex(32);
    let oauth_state = random_hex(16);
    let verifier = URL_SAFE_NO_PAD.encode(random_bytes(48));
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    sqlx::query(
        "INSERT INTO sessions (token_hash, oauth_state, oauth_verifier, oauth_started_at) \
         VALUES ($1, $2, $3, now())",
    )
    .bind(hash_token(&token).as_slice())
    .bind(oauth_state.as_str())
    .bind(verifier.as_str())
    .execute(&state.pool)
    .await?;

    let scope = "openid email profile".to_string();
    let url = reqwest::Url::parse_with_params(
        GOOGLE_AUTH_URL,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", scope.as_str()),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("state", oauth_state.as_str()),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ],
    )
    .map_err(|_| AppError::Internal)?;

    let mut res = Redirect::to(url.as_str()).into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, set_cookie_value(state, &token));
    no_store(&mut res);
    Ok(res)
}

fn valid_sub(sub: &str) -> bool {
    !sub.is_empty()
        && sub.len() <= 64
        && sub
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `auth/callback.php`: valida state, intercambia el código, guarda usuario y tokens cifrados y abre sesión.
pub async fn callback(
    state: &AppState,
    headers: &HeaderMap,
    query: &HashMap<String, String>,
    ip: &str,
) -> Result<Response, AppError> {
    if !state
        .limiter
        .allow("callback", ip, 30, Duration::from_secs(300))
    {
        return Ok(auth_page(
            state,
            StatusCode::TOO_MANY_REQUESTS,
            "Demasiados intentos",
            "Espera unos minutos y vuelve a intentarlo.",
        ));
    }
    let cfg = &state.config;
    let (Some(client_id), Some(redirect)) =
        (cfg.google_client_id.as_deref(), cfg.google_redirect_uri.as_deref())
    else {
        return Ok(auth_page(
            state,
            StatusCode::SERVICE_UNAVAILABLE,
            "Auth no configurado",
            "Falta la configuración de Google (GOOGLE_CLIENT_ID / GOOGLE_REDIRECT_URI). Revisa backend/.env.",
        ));
    };
    let client_secret = cfg.google_client_secret.as_deref().unwrap_or("");
    let token_key = match cfg.token_key.as_deref() {
        Some(k) if k.len() >= 32 => k,
        _ => {
            return Ok(auth_page(
                state,
                StatusCode::SERVICE_UNAVAILABLE,
                "Configuración incompleta",
                "Falta LP_TOKEN_KEY (mínimo 32 caracteres aleatorios).",
            ))
        }
    };

    if query.contains_key("error") {
        return Ok(auth_page(
            state,
            StatusCode::BAD_REQUEST,
            "Acceso cancelado",
            "No se concedió el acceso con Google. Puedes volver a intentarlo.",
        ));
    }

    let invalid = || {
        auth_page(
            state,
            StatusCode::BAD_REQUEST,
            "Sesión de acceso no válida",
            "El enlace caducó o no es válido. Vuelve a iniciar sesión.",
        )
    };
    let upstream_error = |msg: &str| {
        auth_page(
            state,
            StatusCode::BAD_GATEWAY,
            "Error de autenticación",
            msg,
        )
    };

    let code = query.get("code").map(String::as_str).unwrap_or("");
    let given_state = query.get("state").map(String::as_str).unwrap_or("");
    let Some(old_token) = session_cookie(headers) else {
        return Ok(invalid());
    };
    let old_hash = hash_token(&old_token);

    // El state y el verificador son de un solo uso: se leen y se borran siempre.
    let row = sqlx::query_as::<_, (Option<String>, Option<String>, Option<i64>, i64)>(
        "SELECT oauth_state, oauth_verifier, \
                EXTRACT(EPOCH FROM oauth_started_at)::bigint, \
                EXTRACT(EPOCH FROM now())::bigint \
         FROM sessions WHERE token_hash = $1",
    )
    .bind(old_hash.as_slice())
    .fetch_optional(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE sessions SET oauth_state = NULL, oauth_verifier = NULL, oauth_started_at = NULL \
         WHERE token_hash = $1",
    )
    .bind(old_hash.as_slice())
    .execute(&state.pool)
    .await?;

    let Some((Some(expected), Some(verifier), Some(started), now)) = row else {
        // Volver atrás o recargar el enlace de Google, ya usado, con la sesión abierta.
        if current_user(state, headers).await?.is_some() {
            return Ok(Redirect::to(&cfg.app_url).into_response());
        }
        return Ok(invalid());
    };
    if given_state.is_empty()
        || code.is_empty()
        || code.len() > 2048
        || !ct_eq(&expected, given_state)
        || now - started > OAUTH_MAX_AGE_SECS
    {
        return Ok(invalid());
    }

    // Intercambio del código por tokens
    let token_resp = state
        .http
        .post(GOOGLE_TOKEN_URL)
        .form(&[
            ("code", code),
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("redirect_uri", redirect),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await;
    let tokens: Value = match token_resp {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(v) => v,
            Err(_) => return Ok(upstream_error("Respuesta de token no válida.")),
        },
        _ => {
            return Ok(upstream_error(
                "No se pudo completar el intercambio con Google.",
            ))
        }
    };
    let access = tokens
        .get("access_token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if access.is_empty() {
        return Ok(upstream_error("Respuesta de token no válida."));
    }

    // Identidad
    let profile_resp = state
        .http
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(&access)
        .send()
        .await;
    let profile: Value = match profile_resp {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(Value::Null),
        _ => Value::Null,
    };
    let sub = profile
        .get("sub")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !valid_sub(&sub) {
        return Ok(upstream_error("No se pudo obtener la identidad de Google."));
    }
    let email = profile
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();

    // Lista blanca opcional (instancia privada)
    // Sesión ya iniciada: no es un login, es añadir una cuenta de Drive.
    let owner: Option<String> = sqlx::query_scalar("SELECT user_id::text FROM sessions WHERE token_hash=$1").bind(old_hash.as_slice()).fetch_one(&state.pool).await?;
    if let Some(owner) = owner {
        if tokens.get("refresh_token").is_some() && tokens["scope"].as_str().unwrap_or("").contains("auth/drive") {
            let enc = encrypt_tokens(token_key, &tokens)?;
            sqlx::query("INSERT INTO drive_accounts (user_id,email,payload_enc) VALUES ($1::uuid,$2,$3) ON CONFLICT (user_id,email) DO UPDATE SET payload_enc=$3").bind(owner.as_str()).bind(email.as_str()).bind(enc).execute(&state.pool).await?;
        }
        // Lo guardado en la base de datos pasa a las cuentas; si falla, queda donde estaba.
        if let Err(_e) = crate::files::drive::organize(&state, &owner).await { tracing::warn!("no se pudo ordenar en Drive"); }
        sqlx::query("UPDATE sessions SET oauth_state=NULL, oauth_verifier=NULL, oauth_started_at=NULL WHERE token_hash=$1").bind(old_hash.as_slice()).execute(&state.pool).await?;
        return Ok(Redirect::to(&cfg.app_url).into_response());
    }

    if !cfg.allowed_emails.is_empty() {
        let verified = profile
            .get("email_verified")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if email.is_empty() || !verified || !cfg.allowed_emails.contains(&email) {
            return Ok(auth_page(
                state,
                StatusCode::FORBIDDEN,
                "Cuenta no autorizada",
                "Esta instancia es privada y tu cuenta no está en la lista de acceso.",
            ));
        }
    }

    let name: String = profile
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect();
    let picture = profile
        .get("picture")
        .and_then(Value::as_str)
        .filter(|p| {
            (p.starts_with("https://") || p.starts_with("http://"))
                && p.len() <= 2048
                && !p.bytes().any(|b| b <= 0x20 || b == b'"' || b == b'<' || b == b'>')
        })
        .unwrap_or("")
        .to_string();

    let user_id = sqlx::query_scalar::<_, String>(
        "INSERT INTO users (google_sub, email, name, picture, last_login_at) \
         VALUES ($1, $2, $3, $4, now()) \
         ON CONFLICT (google_sub) DO UPDATE SET \
             email = EXCLUDED.email, name = EXCLUDED.name, \
             picture = EXCLUDED.picture, last_login_at = now() \
         RETURNING id::text",
    )
    .bind(sub.as_str())
    .bind(email.as_str())
    .bind(name.as_str())
    .bind(picture.as_str())
    .fetch_one(&state.pool)
    .await?;

    // Tokens cifrados; si Google no envía refresh_token se conserva el anterior.
    let mut refresh = tokens
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if refresh.is_none() {
        let prev = sqlx::query_scalar::<_, String>(
            "SELECT payload_enc FROM google_tokens WHERE user_id = $1::uuid",
        )
        .bind(user_id.as_str())
        .fetch_optional(&state.pool)
        .await?;
        refresh = prev
            .and_then(|p| decrypt_tokens(token_key, &p))
            .and_then(|v| {
                v.get("refresh_token")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
    }
    let expires_in = tokens
        .get("expires_in")
        .and_then(Value::as_i64)
        .unwrap_or(3600);

    // Regenerar la sesión (evita fijación de sesión): se borra la anónima y se crea una con usuario.
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(old_hash.as_slice())
        .execute(&state.pool)
        .await?;
    let new_token = random_hex(32);
    sqlx::query("INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2::uuid)")
        .bind(hash_token(&new_token).as_slice())
        .bind(user_id.as_str())
        .execute(&state.pool)
        .await?;

    let mut res = Redirect::to(&cfg.app_url).into_response();
    res.headers_mut()
        .insert(header::SET_COOKIE, set_cookie_value(state, &new_token));
    no_store(&mut res);
    Ok(res)
}

pub async fn link_start(state: &AppState, headers: &HeaderMap) -> Result<Response, AppError> {
    let cfg = &state.config;
    let (Some(token), Some(id), Some(redirect)) = (session_cookie(headers), cfg.google_client_id.as_deref(), cfg.google_redirect_uri.as_deref()) else {
        return Err(AppError::Unauthorized);
    };
    let (st, ver) = (random_hex(16), URL_SAFE_NO_PAD.encode(random_bytes(48)));
    let ch = URL_SAFE_NO_PAD.encode(Sha256::digest(ver.as_bytes()));
    sqlx::query("UPDATE sessions SET oauth_state=$2, oauth_verifier=$3, oauth_started_at=now() WHERE token_hash=$1").bind(hash_token(&token).as_slice()).bind(st.as_str()).bind(ver.as_str()).execute(&state.pool).await?;
    let url = reqwest::Url::parse_with_params(GOOGLE_AUTH_URL, &[("client_id", id), ("redirect_uri", redirect), ("response_type", "code"), ("scope", "openid email profile https://www.googleapis.com/auth/drive"), ("access_type", "offline"), ("prompt", "consent select_account"), ("state", st.as_str()), ("code_challenge", ch.as_str()), ("code_challenge_method", "S256")]).map_err(|_| AppError::Internal)?;
    Ok(Redirect::to(url.as_str()).into_response())
}

#[cfg(test)]
mod canonical_tests {
    use super::canonical_location as c;
    const R: &str = "http://localhost:8080/app/api/auth/callback.php";

    #[test]
    fn lleva_al_host_de_google() {
        assert_eq!(c(R, "127.0.0.1:8080", "/app/?v=1").as_deref(), Some("http://localhost:8080/app/?v=1"));
        assert_eq!(c(R, "[::1]:8080", "/").as_deref(), Some("http://localhost:8080/"));
    }

    #[test]
    fn no_toca_lo_demas() {
        assert!(c(R, "localhost:8080", "/app/").is_none());
        assert!(c(R, "127.0.0.1:8080", "/app/api/health").is_none(), "cron y salud siguen igual");
        assert!(c(R, "mi-dominio.com", "/app/").is_none());
        assert!(c("https://mi-dominio.com/cb", "127.0.0.1:8080", "/app/").is_none());
    }
}
