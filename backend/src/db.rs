use std::time::Duration;

use sqlx::{postgres::PgPoolOptions, PgPool};

pub async fn connect(url: &str, max_connections: u32) -> Result<PgPool, sqlx::Error> {
    PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(5))
        .connect(url)
        .await
}

/// Aplica las migraciones de backend/migrations.
///
/// `set_ignore_missing(true)`: la base de datos local ya tiene migraciones del proyecto de prueba
/// (tabla `tasks`) en `_sqlx_migrations`; sin esto SQLx se negaría a arrancar por no conocerlas.
pub async fn migrate(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    let mut migrator = sqlx::migrate!("./migrations");
    migrator.set_ignore_missing(true);
    migrator.run(pool).await
}
