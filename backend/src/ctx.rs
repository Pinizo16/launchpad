//! Contexto de una petición a la API: método, cabeceras, query, IP y cuerpo sin consumir.

use std::{collections::HashMap, net::SocketAddr, sync::Mutex};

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
    /// El cuerpo de axum es `Send` pero no `Sync`; el `Mutex` hace que `&Ctx` se pueda mantener
    /// prestado a través de un `.await` (si no, los manejadores dejarían de ser `Send`).
    req: Mutex<Option<Request>>,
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
            req: Mutex::new(Some(req)),
        }
    }

    fn take(&mut self) -> Option<Request> {
        self.req
            .get_mut()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    }

    /// Lee el cuerpo como JSON (máx. 6 MB). Solo se puede consumir una vez.
    pub async fn json_body(&mut self) -> Result<Bytes, AppError> {
        let Some(req) = self.take() else {
            return Ok(Bytes::new());
        };
        axum::body::to_bytes(req.into_body(), MAX_JSON_BODY)
            .await
            .map_err(|_| AppError::PayloadTooLarge)
    }

    /// Entrega la petición completa (para extraer multipart). Solo se puede consumir una vez.
    pub fn take_request(&mut self) -> Option<Request> {
        self.take()
    }
}
