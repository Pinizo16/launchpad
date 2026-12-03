mod config;
mod db;
mod error;
mod routes;

use std::sync::Arc;

use sqlx::PgPool;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

/// Estado compartido por todos los manejadores.
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<config::Config>,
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

    let state = AppState {
        pool,
        config: config.clone(),
    };
    let app = routes::router(state);

    let listener = TcpListener::bind(config.bind_addr).await?;
    tracing::info!("Launchpad escuchando en http://{}", config.bind_addr);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("cerrando…");
}
