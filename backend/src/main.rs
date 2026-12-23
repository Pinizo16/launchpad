mod ai;
mod ai_custom;
mod ai_rec;
mod ai_tools;
mod ai_web;
mod ai_x;
mod appearance;
mod auth;
mod clean;
mod config;
mod convert;
mod cron;
mod ctx;
mod data_routes;
mod db;
mod drive;
mod drive_views;
mod error;
mod google;
mod mail;
mod news;
mod preview;
mod notify;
mod org;
mod ratelimit;
mod repo;
mod routes;
mod suggest;
mod tools;
mod util;
mod zip;

use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use sqlx::PgPool;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

/// Estado compartido por todos los manejadores.
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<config::Config>,
    /// Cliente HTTP saliente (Google). Sin redirecciones automáticas, como `lp_http` de PHP.
    pub http: reqwest::Client,
    /// Cliente para descargas y subidas largas de Drive (sigue hasta 3 redirecciones, sin tope global).
    pub stream_http: reqwest::Client,
    pub limiter: Arc<ratelimit::RateLimiter>,
    /// Trabajos de ZIP en curso (en memoria).
    pub zip_jobs: Arc<zip::Registry>,
    /// Bloqueo no bloqueante para refresco global de feeds de noticias.
    pub news_refresh_lock: Arc<tokio::sync::Mutex<()>>,
    /// Usuarios cuyo ranking diario de noticias se está calculando ahora mismo.
    pub news_computing: Arc<Mutex<HashSet<String>>>,
}

#[tokio::main]
async fn main() {
    // En desarrollo se carga backend/.env si existe; en producción se usan variables reales del entorno.
    let _ = dotenvy::dotenv();

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn")),
        )
        .init();

    if let Err(e) = run().await {
        tracing::error!("{e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = Arc::new(config::Config::from_env()?);

    // No se imprime DATABASE_URL en ningún mensaje: contiene la contraseña.
    let pool = db::connect(&config.database_url, config.db_max_connections)
        .await
        .map_err(|e| {
            format!(
                "No se pudo conectar con PostgreSQL ({e}). Comprueba que el servicio está en marcha y que DATABASE_URL es correcta."
            )
        })?;

    if config.run_migrations {
        db::migrate(&pool)
            .await
            .map_err(|e| format!("Error al aplicar las migraciones: {e}"))?;
        tracing::info!("migraciones aplicadas");
    }

    if config.google_client_id.is_none() || config.token_key.is_none() {
        tracing::warn!(
            "inicio de sesión con Google no configurado (GOOGLE_CLIENT_ID / LP_TOKEN_KEY): el login responderá 503"
        );
    }

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let stream_http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()?;

    spawn_session_cleanup(pool.clone());
    let zip_jobs = Arc::new(zip::Registry::default());
    zip::clean_leftovers().await;
    zip::spawn_cleanup(zip_jobs.clone());

    let state = AppState {
        pool,
        config: config.clone(),
        http,
        stream_http,
        limiter: Arc::new(ratelimit::RateLimiter::default()),
        zip_jobs,
        news_refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
        news_computing: Arc::new(Mutex::new(HashSet::new())),
    };
    let app = routes::router(state);

    let listener = TcpListener::bind(config.bind_addr).await?;
    tracing::info!("Launchpad escuchando en http://{}", config.bind_addr);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    Ok(())
}

/// Limpieza de sesiones caducadas (en PHP la hacía el cron con `lp_hk_sessions`).
fn spawn_session_cleanup(pool: PgPool) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            let result = sqlx::query(
                "DELETE FROM sessions \
                 WHERE (user_id IS NULL AND created_at < now() - interval '1 hour') \
                    OR last_seen_at < now() - interval '7 days' \
                    OR created_at < now() - interval '14 days'",
            )
            .execute(&pool)
            .await;
            match result {
                Ok(r) => tracing::debug!(borradas = r.rows_affected(), "limpieza de sesiones"),
                Err(e) => tracing::warn!(error = %e, "falló la limpieza de sesiones"),
            }
        }
    });
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("cerrando…");
}
