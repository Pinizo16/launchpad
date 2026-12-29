//! Tokens de Google y llamadas a la API de Drive con renovación automática.
//! Equivale a `getValidAccessToken`, `refreshAccessToken` y `driveCall` de index.php.
//!
//! Los tokens se guardan cifrados en `google_tokens` con el mismo sobre que escribe `auth.rs`
//! (`v1:` + base64(nonce[12] + AES-256-GCM)); la clave es `sha256(LP_TOKEN_KEY)`.
//! `encrypt_tokens` y `decrypt_tokens` también cifran las API keys de la IA (`ai_keys`).

use std::time::{SystemTime, UNIX_EPOCH};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rand::RngCore;
use reqwest::Method;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{infra::error::AppError, AppState};

fn derive_key(token_key: &str) -> [u8; 32] {
    let digest = Sha256::digest(token_key.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

pub fn encrypt_tokens(token_key: &str, plain: &Value) -> Option<String> {
    let cipher = Aes256Gcm::new_from_slice(&derive_key(token_key)).ok()?;
    let mut nonce = vec![0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce), plain.to_string().as_bytes())
        .ok()?;
    nonce.extend_from_slice(&ct);
    Some(format!("v1:{}", STANDARD.encode(nonce)))
}

pub fn decrypt_tokens(token_key: &str, payload: &str) -> Option<Value> {
    let blob = STANDARD.decode(payload.strip_prefix("v1:")?).ok()?;
    if blob.len() < 13 {
        return None;
    }
    let (nonce, ct) = blob.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(&derive_key(token_key)).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(nonce), ct).ok()?;
    serde_json::from_slice(&plain).ok()
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Token de acceso vigente; si caduca en menos de 60 s lo renueva. `None` si no hay tokens.
pub async fn valid_access_token(state: &AppState, uid: &str) -> Result<Option<String>, AppError> {
    let Some(key) = state.config.token_key.as_deref() else {
        return Ok(None);
    };
    let payload = sqlx::query_scalar::<_, String>(
        "SELECT payload_enc FROM google_tokens WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    let Some(tokens) = payload.and_then(|p| decrypt_tokens(key, &p)) else {
        return Ok(None);
    };
    let access = tokens
        .get("access_token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if access.is_empty() {
        return Ok(None);
    }
    let exp = tokens.get("expires_at").and_then(Value::as_i64).unwrap_or(0);
    if exp > 0 && exp < now_secs() + 60 {
        return refresh_access_token(state, uid, true).await;
    }
    Ok(Some(access))
}

/// Renueva el token con el `refresh_token`. La fila se bloquea (`FOR UPDATE`) mientras dura la
/// renovación para que dos peticiones simultáneas no la dupliquen (como `lp_with_lock` de PHP).
pub async fn refresh_access_token(
    state: &AppState,
    uid: &str,
    only_if_expiring: bool,
) -> Result<Option<String>, AppError> {
    let cfg = &state.config;
    let (Some(key), Some(client_id)) = (cfg.token_key.as_deref(), cfg.google_client_id.as_deref())
    else {
        return Ok(None);
    };
    let client_secret = cfg.google_client_secret.as_deref().unwrap_or("");

    let mut tx = state.pool.begin().await?;
    let payload = sqlx::query_scalar::<_, String>(
        "SELECT payload_enc FROM google_tokens WHERE user_id = $1::uuid FOR UPDATE",
    )
    .bind(uid)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(mut tokens) = payload.and_then(|p| decrypt_tokens(key, &p)) else {
        return Ok(None);
    };
    let refresh = match tokens
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        Some(r) => r.to_string(),
        None => return Ok(None),
    };
    if only_if_expiring {
        let access = tokens.get("access_token").and_then(Value::as_str).unwrap_or("");
        let exp = tokens.get("expires_at").and_then(Value::as_i64).unwrap_or(0);
        if !access.is_empty() && exp > now_secs() + 60 {
            return Ok(Some(access.to_string())); // otra petición ya lo renovó
        }
    }

    let resp = state
        .http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("refresh_token", refresh.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await;
    let new: Value = match resp {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(Value::Null),
        _ => return Ok(None),
    };
    let Some(access) = new
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return Ok(None);
    };
    let expires_in = new.get("expires_in").and_then(Value::as_i64).unwrap_or(3600);
    tokens["access_token"] = Value::String(access.clone());
    tokens["expires_at"] = Value::from(now_secs() + expires_in);
    if let Some(r) = new
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        tokens["refresh_token"] = Value::String(r.to_string());
    }
    let Some(enc) = encrypt_tokens(key, &tokens) else {
        return Ok(None);
    };
    sqlx::query("UPDATE google_tokens SET payload_enc = $2, updated_at = now() WHERE user_id = $1::uuid")
        .bind(uid)
        .bind(enc.as_str())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some(access))
}

async fn send_json(
    state: &AppState,
    method: &Method,
    url: &str,
    token: &str,
    body: Option<&Value>,
) -> (u16, String) {
    let mut req = state
        .http
        .request(method.clone(), url)
        .bearer_auth(token);
    if let Some(b) = body {
        req = req
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(b.to_string());
    }
    match req.send().await {
        Ok(r) => {
            let code = r.status().as_u16();
            (code, r.text().await.unwrap_or_default())
        }
        // Fallo de red: 502 (en PHP quedaba en 0 y se trataba como respuesta vacía)
        Err(_) => (502, String::new()),
    }
}

/// Llamada a la API de Drive con renovación del token tras un 401. Devuelve (código, cuerpo).
pub async fn drive_call(
    state: &AppState,
    uid: &str,
    method: Method,
    url: &str,
    body: Option<&Value>,
) -> Result<(u16, String), AppError> {
    let token = valid_access_token(state, uid)
        .await?
        .ok_or(AppError::TokenMissing)?;
    let (mut code, mut raw) = send_json(state, &method, url, &token, body).await;
    if code == 401 {
        if let Some(t) = refresh_access_token(state, uid, false).await? {
            let again = send_json(state, &method, url, &t, body).await;
            code = again.0;
            raw = again.1;
        }
    }
    Ok((code, raw))
}
