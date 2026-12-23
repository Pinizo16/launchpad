use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

/// Errores de la API. Se serializan como `{"error": "...", "code": "..."}`, igual que PHP.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("no autenticado")]
    Unauthorized,
    #[error("origen no permitido")]
    Forbidden,
    #[error("no encontrado")]
    NotFound,
    #[error("petición no válida: {0}")]
    BadRequest(String),
    #[error("cuerpo demasiado grande")]
    PayloadTooLarge,
    #[error("content-type no soportado")]
    UnsupportedMediaType,
    #[error("sin token de Google")]
    TokenMissing,
    /// Respuesta de error con estado y cuerpo JSON propios (los de Drive reproducen los de PHP).
    #[error("error {0}")]
    Custom(StatusCode, Value),
    #[error("endpoint no migrado: {0}")]
    NotMigrated(String),
    #[error("base de datos no disponible")]
    DbUnavailable,
    #[error("error interno")]
    Internal,
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        match e {
            sqlx::Error::PoolTimedOut | sqlx::Error::PoolClosed | sqlx::Error::Io(_) => {
                tracing::error!(error = %e, "PostgreSQL no disponible");
                AppError::DbUnavailable
            }
            other => {
                tracing::error!(error = %other, "error de base de datos");
                AppError::Internal
            }
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, body) = match self {
            AppError::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                json!({ "error": "No autenticado", "code": "auth_required" }),
            ),
            AppError::Forbidden => (
                StatusCode::FORBIDDEN,
                json!({ "error": "Origen no permitido", "code": "forbidden" }),
            ),
            AppError::NotFound => (
                StatusCode::NOT_FOUND,
                json!({ "error": "Not found", "code": "not_found" }),
            ),
            AppError::BadRequest(m) => (
                StatusCode::BAD_REQUEST,
                json!({ "error": m, "code": "bad_request" }),
            ),
            AppError::PayloadTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                json!({ "error": "Cuerpo demasiado grande", "code": "payload_too_large" }),
            ),
            AppError::UnsupportedMediaType => (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                json!({ "error": "Content-Type no soportado", "code": "unsupported_media_type" }),
            ),
            AppError::TokenMissing => (
                StatusCode::UNAUTHORIZED,
                json!({
                    "error": "Sin token de Google. Vuelve a iniciar sesión.",
                    "code": "token_missing"
                }),
            ),
            AppError::Custom(status, body) => (status, body),
            AppError::NotMigrated(p) => (
                StatusCode::NOT_IMPLEMENTED,
                json!({
                    "error": format!("Endpoint aún no migrado a Rust: {p}"),
                    "code": "not_migrated"
                }),
            ),
            AppError::DbUnavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                json!({
                    "error": "Base de datos no disponible. Reintenta en unos momentos.",
                    "code": "db_unavailable"
                }),
            ),
            AppError::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Error interno", "code": "internal" }),
            ),
        };
        let mut res = (status, Json(body)).into_response();
        res.headers_mut()
            .insert("cache-control", axum::http::HeaderValue::from_static("no-store"));
        res
    }
}
