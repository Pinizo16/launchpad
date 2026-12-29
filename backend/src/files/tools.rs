//! Entorno y herramientas del servidor para las funciones NUEVAS (vista previa en servidor).
//!
//! `GET /api/drive/tools` informa de: `env` (local | production), `serverTools` (si se permite usarlas) y qué programas hay
//! instalados (con su versión). La conversión/compresión que ya existía (convert.rs, zip.rs) no depende de `LP_SERVER_TOOLS`.
//! Nada se asume: cada programa se busca (`LP_BIN_<NOMBRE>`, `LP_BIN_DIR`, `PATH`, rutas habituales) y si falta se dice con claridad.

use std::{collections::BTreeMap, path::PathBuf, process::Stdio, time::Duration};

use axum::response::Response;
use serde_json::{json, Value};
use tokio::{process::Command, sync::OnceCell};

use crate::{account::auth::CurrentUser, files::convert::find_bin, infra::ctx::Ctx, account::data_routes::json_ok, infra::error::AppError, AppState};

/// (clave pública, nombres de ejecutable en orden de preferencia, argumento para obtener la versión)
const TOOLS: [(&str, &[&str], &str); 9] = [
    ("ffmpeg", &["ffmpeg"], "-version"),
    ("ffprobe", &["ffprobe"], "-version"),
    ("magick", if cfg!(windows) { &["magick"] } else { &["magick", "convert"] }, "-version"),
    ("pandoc", &["pandoc"], "--version"),
    ("soffice", &["soffice", "libreoffice"], "--version"),
    ("7z", &["7zz", "7z", "7za"], ""),
    ("pdftoppm", &["pdftoppm"], "-v"),
    ("gs", &["gs", "gswin64c", "gswin32c"], "--version"),
    ("qpdf", &["qpdf"], "--version"),
];

#[derive(Clone)]
pub struct Tool {
    pub path: PathBuf,
    pub version: String,
}

static FOUND: OnceCell<BTreeMap<&'static str, Option<Tool>>> = OnceCell::const_new();

async fn version_of(path: &PathBuf, arg: &str) -> String {
    let mut cmd = Command::new(path);
    if !arg.is_empty() {
        cmd.arg(arg);
    }
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(4), cmd.output()).await {
        Ok(Ok(o)) => first_line(&String::from_utf8_lossy(if o.stdout.is_empty() { &o.stderr } else { &o.stdout })),
        _ => String::new(),
    }
}

/// Primera línea no vacía, recortada (las versiones salen en la primera línea de `-version`).
pub fn first_line(s: &str) -> String {
    s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").chars().take(120).collect()
}

/// Herramientas encontradas (se busca una sola vez por proceso: instalar una nueva requiere reiniciar el backend).
pub async fn found() -> &'static BTreeMap<&'static str, Option<Tool>> {
    FOUND
        .get_or_init(|| async {
            let mut m = BTreeMap::new();
            for (key, names, vflag) in TOOLS {
                let path = names.iter().find_map(|n| find_bin(n));
                let tool = match path {
                    Some(p) => {
                        let version = version_of(&p, vflag).await;
                        Some(Tool { path: p, version })
                    }
                    None => None,
                };
                m.insert(key, tool);
            }
            m
        })
        .await
}

pub async fn tool(key: &str) -> Option<Tool> {
    found().await.get(key).cloned().flatten()
}

/// Qué tipos de vista previa en servidor se pueden hacer ahora mismo (herramienta presente Y permitido en este entorno).
pub fn preview_kinds(server_tools: bool, f: &BTreeMap<&'static str, Option<Tool>>) -> Value {
    let has = |k: &str| server_tools && f.get(k).map_or(false, Option::is_some);
    json!({
        "image": has("magick") || has("ffmpeg"),
        "video": has("ffmpeg"),
        "audio": has("ffmpeg"),
        "pdf": has("soffice"),
        "html": has("pandoc"),
        "probe": has("ffprobe"),
    })
}

pub async fn route(state: &AppState, _user: &CurrentUser, _ctx: &mut Ctx) -> Result<Response, AppError> {
    let f = found().await;
    let mut tools = serde_json::Map::new();
    for (k, t) in f.iter() {
        tools.insert(
            (*k).to_string(),
            match t {
                Some(t) => json!({ "available": true, "version": t.version }),
                None => json!({ "available": false }),
            },
        );
    }
    Ok(json_ok(json!({
        "env": if state.config.env_local { "local" } else { "production" },
        "serverTools": state.config.server_tools,
        "tools": tools,
        "previewKinds": preview_kinds(state.config.server_tools, f),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primera_linea_de_la_version() {
        assert_eq!(first_line("\n\nffmpeg version 6.1.1 Copyright (c)\nbuilt with gcc"), "ffmpeg version 6.1.1 Copyright (c)");
        assert_eq!(first_line(""), "");
        assert_eq!(first_line(&"x".repeat(500)).len(), 120);
    }

    #[test]
    fn preview_kinds_respeta_el_permiso_y_la_presencia() {
        let t = |p: &str| Some(Tool { path: PathBuf::from(p), version: String::new() });
        let mut f: BTreeMap<&'static str, Option<Tool>> = BTreeMap::new();
        f.insert("ffmpeg", t("/usr/bin/ffmpeg"));
        f.insert("pandoc", None);
        f.insert("magick", None);
        let on = preview_kinds(true, &f);
        assert_eq!(on["video"], json!(true));
        assert_eq!(on["image"], json!(true), "sin ImageMagick se usa ffmpeg para imágenes");
        assert_eq!(on["html"], json!(false), "pandoc no está");
        assert_eq!(on["pdf"], json!(false));
        let off = preview_kinds(false, &f);
        assert!(off.as_object().unwrap().values().all(|v| v == &json!(false)), "con LP_SERVER_TOOLS=off no hay nada, aunque estén instaladas");
    }
}
