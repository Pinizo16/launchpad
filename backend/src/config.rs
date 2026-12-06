use std::{env, net::SocketAddr, path::PathBuf};

use thiserror::Error;

const DRIVE_FULL: &str = "https://www.googleapis.com/auth/drive";
const DRIVE_SCOPES_ALLOWED: [&str; 3] = [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/drive.readonly",
];

/// Configuración leída de variables de entorno (ver backend/.env.example).
/// No se debe registrar (contiene la contraseña de la base y secretos de Google).
#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: SocketAddr,
    pub static_dir: PathBuf,
    pub run_migrations: bool,
    pub db_max_connections: u32,
    pub app_url: String,
    pub cookie_secure: bool,
    pub trust_proxy: bool,
    pub upload_max_mb: u32,
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
    pub google_redirect_uri: Option<String>,
    pub token_key: Option<String>,
    pub drive_scope: String,
    pub allowed_emails: Vec<String>,
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("falta la variable de entorno {0}")]
    Missing(&'static str),
    #[error("valor no válido en {0}: {1}")]
    Invalid(&'static str, String),
}

fn opt_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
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

        // Igual que PHP (upload_max_mb): 1-500 MB por archivo, 25 por defecto.
        let upload_max_mb = match opt_env("LP_UPLOAD_MAX_MB") {
            Some(v) => v
                .parse::<u32>()
                .map_err(|e| ConfigError::Invalid("LP_UPLOAD_MAX_MB", e.to_string()))?
                .clamp(1, 500),
            None => 25,
        };

        let mut app_url = opt_env("LP_APP_URL").unwrap_or_else(|| "/app/".to_string());
        if !app_url.ends_with('/') {
            app_url.push('/');
        }

        // Igual que PHP: sin configurar = acceso completo a Drive; un valor fuera de la lista = drive.file.
        let drive_scope = match opt_env("LP_DRIVE_SCOPE") {
            None => DRIVE_FULL.to_string(),
            Some(s) if DRIVE_SCOPES_ALLOWED.contains(&s.as_str()) => s,
            Some(_) => "https://www.googleapis.com/auth/drive.file".to_string(),
        };

        let allowed_emails = opt_env("LP_ALLOWED_EMAILS")
            .map(|v| {
                v.split(|c: char| c == ',' || c.is_whitespace())
                    .map(|e| e.trim().to_lowercase())
                    .filter(|e| !e.is_empty())
                    .collect::<Vec<String>>()
            })
            .unwrap_or_default();

        Ok(Self {
            database_url,
            bind_addr,
            static_dir,
            run_migrations,
            db_max_connections,
            app_url,
            cookie_secure: parse_bool("LP_COOKIE_SECURE", false)?,
            trust_proxy: parse_bool("LP_TRUST_PROXY", false)?,
            upload_max_mb,
            google_client_id: opt_env("GOOGLE_CLIENT_ID"),
            google_client_secret: opt_env("GOOGLE_CLIENT_SECRET"),
            google_redirect_uri: opt_env("GOOGLE_REDIRECT_URI"),
            token_key: opt_env("LP_TOKEN_KEY"),
            drive_scope,
            allowed_emails,
        })
    }
}

fn parse_bool(name: &'static str, default: bool) -> Result<bool, ConfigError> {
    match env::var(name) {
        Err(_) => Ok(default),
        Ok(v) => match v.trim().to_ascii_lowercase().as_str() {
            "" => Ok(default),
            "1" | "true" | "yes" | "si" | "sí" => Ok(true),
            "0" | "false" | "no" => Ok(false),
            other => Err(ConfigError::Invalid(name, other.to_string())),
        },
    }
}
