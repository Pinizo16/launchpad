//! Contexto de una petición a la API: método, cabeceras, query, IP y cuerpo sin consumir.

use std::{collections::HashMap, net::SocketAddr};

use axum::{
    body::Bytes,
    extract::Request,
    http::{HeaderMap, Method},
};

use crate::{auth, error::AppError, AppState};

/// Cuerpo JSON máximo (6 MB: caben iconos en data: URL), como `LP_MAX_JSON_BODY` de PHP.
pub const MAX_JSON_BODY: usize = 6 * 1024 * 1024;

pub struct Ctx {
    pub method: Method,
    pub headers: HeaderMap,
    pub query: HashMap<String, String>,
    pub ip: String,
    req: Option<Request>,
}

impl Ctx {
    pub fn new(state: &AppState, peer: SocketAddr, query: HashMap<String, String>, req: Request) -> Self {
        let method = req.method().clone();
        let headers = req.headers().clone();
        let ip = auth::client_ip(state, &headers, &peer);
        Self {
            method,
            headers,
            query,
            ip,
            req: Some(req),
        }
    }

    /// Lee el cuerpo como JSON (máx. 6 MB). Solo se puede consumir una vez.
    pub async fn json_body(&mut self) -> Result<Bytes, AppError> {
        let Some(req) = self.req.take() else {
            return Ok(Bytes::new());
        };
        axum::body::to_bytes(req.into_body(), MAX_JSON_BODY)
            .await
            .map_err(|_| AppError::PayloadTooLarge)
    }

    /// Entrega la petición completa (para extraer multipart). Solo se puede consumir una vez.
    pub fn take_request(&mut self) -> Option<Request> {
        self.req.take()
    }
}
