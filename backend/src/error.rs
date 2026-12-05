use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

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
    #[error("content-type no soportado")]
    UnsupportedMediaType,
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
        let (status, message, code) = match &self {
            AppError::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "No autenticado".to_string(),
                "auth_required",
            ),
            AppError::Forbidden => (
                StatusCode::FORBIDDEN,
                "Origen no permitido".to_string(),
                "forbidden",
            ),
            AppError::NotFound => (StatusCode::NOT_FOUND, "Not found".to_string(), "not_found"),
            AppError::BadRequest(m) => (StatusCode::BAD_REQUEST, m.clone(), "bad_request"),
            AppError::UnsupportedMediaType => (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Content-Type no soportado".to_string(),
                "unsupported_media_type",
            ),
            AppError::NotMigrated(p) => (
                StatusCode::NOT_IMPLEMENTED,
                format!("Endpoint aún no migrado a Rust: {p}"),
                "not_migrated",
            ),
            AppError::DbUnavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "Base de datos no disponible. Reintenta en unos momentos.".to_string(),
                "db_unavailable",
            ),
            AppError::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Error interno".to_string(),
                "internal",
            ),
        };
        let mut res = (status, Json(json!({ "error": message, "code": code }))).into_response();
        res.headers_mut()
            .insert("cache-control", axum::http::HeaderValue::from_static("no-store"));
        res
    }
}
