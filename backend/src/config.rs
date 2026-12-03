use std::{env, net::SocketAddr, path::PathBuf};

use thiserror::Error;

/// Configuración leída de variables de entorno (ver backend/.env.example).
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: SocketAddr,
    pub static_dir: PathBuf,
    pub run_migrations: bool,
    pub db_max_connections: u32,
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("falta la variable de entorno {0}")]
    Missing(&'static str),
    #[error("valor no válido en {0}: {1}")]
    Invalid(&'static str, String),
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let database_url =
            env::var("DATABASE_URL").map_err(|_| ConfigError::Missing("DATABASE_URL"))?;

        let bind_raw = env::var("LP_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".to_string());
        let bind_addr: SocketAddr = bind_raw
            .parse()
            .map_err(|e: std::net::AddrParseError| ConfigError::Invalid("LP_BIND_ADDR", e.to_string()))?;

        let static_dir = PathBuf::from(env::var("LP_STATIC_DIR").unwrap_or_else(|_| "..".to_string()));

        let run_migrations = parse_bool("LP_RUN_MIGRATIONS", true)?;

        let db_max_connections = match env::var("LP_DB_MAX_CONNECTIONS") {
            Ok(v) => v.trim().parse::<u32>().map_err(|e| {
                ConfigError::Invalid("LP_DB_MAX_CONNECTIONS", e.to_string())
            })?,
            Err(_) => 10,
        };
        if db_max_connections == 0 {
            return Err(ConfigError::Invalid(
                "LP_DB_MAX_CONNECTIONS",
                "debe ser mayor que 0".to_string(),
            ));
        }

        Ok(Self {
            database_url,
            bind_addr,
            static_dir,
            run_migrations,
            db_max_connections,
        })
    }
}

fn parse_bool(name: &'static str, default: bool) -> Result<bool, ConfigError> {
    match env::var(name) {
        Err(_) => Ok(default),
        Ok(v) => match v.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "si" | "sí" => Ok(true),
            "0" | "false" | "no" => Ok(false),
            other => Err(ConfigError::Invalid(name, other.to_string())),
        },
    }
}
