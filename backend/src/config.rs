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
    // Correo (avisos de alarmas y del planificador) y cron
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_user: String,
    pub smtp_password: String,
    pub smtp_from: String,
    pub smtp_from_name: String,
    /// `ssl` (SMTPS, puerto 465 por defecto) o `tls` (STARTTLS, 587).
    pub smtp_secure: String,
    pub cron_secret: Option<String>,
    /// Zona horaria por defecto de la app (PHP: `timezone` en config.php).
    pub app_timezone: String,
    /// Clave del sistema para recomendaciones de IA (`openrouter_system_key` en PHP).
    pub openrouter_system_key: Option<String>,
    /// Modelo de sistema para recomendaciones (`openrouter_system_model`, por defecto `openrouter/free`).
    pub openrouter_system_model: String,
    /// ¿Se ejecuta en local (desarrollo en el propio ordenador)? `LP_ENV=local|production`; sin definir se detecta (`detect_local`).
    pub env_local: bool,
    /// ¿Se pueden usar las herramientas del servidor para las funciones NUEVAS (vista previa con ffmpeg/ImageMagick/pandoc/LibreOffice…)?
    /// `LP_SERVER_TOOLS=on|off|auto`; `auto` = solo en local. La conversión/compresión que ya existía no depende de esto.
    pub server_tools: bool,
}

/// Detecta si es un entorno local: URI de redirección de Google (o, sin ella, la URL de la app) apuntando a localhost/127.0.0.1/[::1]/*.localhost/*.local,
/// sin proxy inverso de confianza ni cookies seguras (señales de producción) y escuchando solo en loopback.
/// Escuchar en 127.0.0.1 NO basta: en el VPS el backend también va detrás de un proxy en loopback.
pub fn detect_local(bind: std::net::IpAddr, redirect_uri: Option<&str>, app_url: &str, trust_proxy: bool, cookie_secure: bool) -> bool {
    if trust_proxy || cookie_secure || !bind.is_loopback() {
        return false;
    }
    let host_of = |u: &str| -> Option<String> {
        let rest = u.split("://").nth(1)?;
        let hostport = rest.split('/').next()?.rsplit('@').next()?;
        let host = if let Some(stripped) = hostport.strip_prefix('[') {
            format!("[{}]", stripped.split(']').next()?)
        } else {
            hostport.split(':').next()?.to_string()
        };
        Some(host.to_lowercase())
    };
    let is_local_host = |h: &str| h == "localhost" || h == "127.0.0.1" || h == "[::1]" || h.ends_with(".localhost") || h.ends_with(".local");
    match redirect_uri.and_then(|u| host_of(u)).or_else(|| host_of(app_url)) {
        Some(h) => is_local_host(&h),
        None => redirect_uri.is_none(), // URL relativa y sin redirección configurada: desarrollo
    }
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

        let google_redirect_uri = opt_env("GOOGLE_REDIRECT_URI");
        let trust_proxy = parse_bool("LP_TRUST_PROXY", false)?;
        let cookie_secure = parse_bool("LP_COOKIE_SECURE", false)?;
        let env_local = match opt_env("LP_ENV").map(|v| v.to_lowercase()).as_deref() {
            Some("local" | "dev" | "development") => true,
            Some("production" | "prod") => false,
            Some("auto") | None => detect_local(bind_addr.ip(), google_redirect_uri.as_deref(), &app_url, trust_proxy, cookie_secure),
            Some(_) => return Err(ConfigError::Invalid("LP_ENV", "usa local, production o auto".to_string())),
        };
        let server_tools = match opt_env("LP_SERVER_TOOLS").map(|v| v.to_lowercase()).as_deref() {
            Some("on" | "1" | "true" | "yes") => true,
            Some("off" | "0" | "false" | "no") => false,
            Some("auto") | None => env_local,
            Some(_) => return Err(ConfigError::Invalid("LP_SERVER_TOOLS", "usa on, off o auto".to_string())),
        };

        Ok(Self {
            database_url,
            bind_addr,
            static_dir,
            run_migrations,
            db_max_connections,
            app_url,
            cookie_secure,
            trust_proxy,
            upload_max_mb,
            google_client_id: opt_env("GOOGLE_CLIENT_ID"),
            google_client_secret: opt_env("GOOGLE_CLIENT_SECRET"),
            google_redirect_uri,
            token_key: opt_env("LP_TOKEN_KEY"),
            drive_scope,
            allowed_emails,
            smtp_host: opt_env("LP_SMTP_HOST").unwrap_or_else(|| "smtp.hostinger.com".to_string()),
            smtp_port: match opt_env("LP_SMTP_PORT") {
                Some(v) => v
                    .parse::<u16>()
                    .map_err(|e| ConfigError::Invalid("LP_SMTP_PORT", e.to_string()))?,
                None => 465,
            },
            smtp_user: opt_env("LP_SMTP_USER").unwrap_or_default(),
            smtp_password: opt_env("LP_SMTP_PASSWORD").unwrap_or_default(),
            smtp_from: opt_env("LP_SMTP_FROM")
                .or_else(|| opt_env("LP_SMTP_USER"))
                .unwrap_or_default(),
            smtp_from_name: opt_env("LP_SMTP_FROM_NAME").unwrap_or_else(|| "Launchpad".to_string()),
            smtp_secure: opt_env("LP_SMTP_SECURE")
                .map(|v| v.to_ascii_lowercase())
                .unwrap_or_else(|| "ssl".to_string()),
            cron_secret: opt_env("LP_CRON_SECRET"),
            app_timezone: opt_env("LP_TIMEZONE").unwrap_or_else(|| "Europe/Madrid".to_string()),
            openrouter_system_key: opt_env("LP_OPENROUTER_KEY").or_else(|| opt_env("OPENROUTER_API_KEY")),
            openrouter_system_model: opt_env("LP_OPENROUTER_MODEL")
                .unwrap_or_else(|| "openrouter/free".to_string()),
            env_local,
            server_tools,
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

#[cfg(test)]
mod tests {
    use super::detect_local;
    use std::net::IpAddr;

    fn ip(s: &str) -> IpAddr { s.parse().unwrap() }

    #[test]
    fn local_con_redireccion_a_localhost() {
        assert!(detect_local(ip("127.0.0.1"), Some("http://localhost:8080/app/api/auth/callback.php"), "/app/", false, false));
        assert!(detect_local(ip("127.0.0.1"), Some("http://127.0.0.1:8080/cb"), "/app/", false, false));
        assert!(detect_local(ip("::1"), Some("http://[::1]:8080/cb"), "/app/", false, false));
        assert!(detect_local(ip("127.0.0.1"), Some("http://mi-mac.local:8080/cb"), "/app/", false, false));
        assert!(detect_local(ip("127.0.0.1"), None, "/app/", false, false), "sin redirección y URL relativa: desarrollo");
    }

    #[test]
    fn produccion_aunque_escuche_en_loopback() {
        // el VPS: backend en 127.0.0.1 detrás de un proxy, con dominio público
        assert!(!detect_local(ip("127.0.0.1"), Some("https://launchpad.ejemplo.com/app/api/auth/callback.php"), "/app/", true, true));
        assert!(!detect_local(ip("127.0.0.1"), Some("https://launchpad.ejemplo.com/cb"), "/app/", false, false), "dominio público");
        assert!(!detect_local(ip("127.0.0.1"), None, "https://launchpad.ejemplo.com/app/", false, false));
        assert!(!detect_local(ip("127.0.0.1"), Some("http://localhost:8080/cb"), "/app/", true, false), "proxy de confianza = producción");
        assert!(!detect_local(ip("127.0.0.1"), Some("http://localhost:8080/cb"), "/app/", false, true), "cookies seguras = producción");
        assert!(!detect_local(ip("0.0.0.0"), Some("http://localhost:8080/cb"), "/app/", false, false), "expuesto a la red");
    }

    #[test]
    fn no_se_deja_engañar_por_dominios_parecidos() {
        assert!(!detect_local(ip("127.0.0.1"), Some("http://localhost.evil.com/cb"), "/app/", false, false));
        assert!(!detect_local(ip("127.0.0.1"), Some("http://evil.com/localhost"), "/app/", false, false));
        assert!(!detect_local(ip("127.0.0.1"), Some("http://user@evil.com/cb"), "/app/", false, false));
    }
}
