//! Vista previa en servidor para lo que el navegador no puede mostrar solo (`GET /api/drive/preview?id=…&as=…`).
//!
//!   as=image  → PNG (ImageMagick, o ffmpeg si no hay) para formatos raros: psd, tga, jp2, eps, fits…
//!   as=video  → MP4/WebM de vista previa (ffmpeg) para códecs/contenedores que el navegador no reproduce
//!   as=audio  → MP3/OGG/WAV (ffmpeg)
//!   as=pdf    → PDF (LibreOffice headless) para pptx/odp/doc/xls…
//!   as=html   → HTML (pandoc) para tex/rst/org/textile/wiki/docbook…
//!   as=probe  → metadatos JSON (ffprobe): códecs, duración, resolución
//!
//! Solo funciona si `LP_SERVER_TOOLS` lo permite (por defecto: solo en local) y la herramienta existe; si no, error claro.
//! Seguridad: el archivo se descarga a un directorio temporal propio (se borra siempre), los programas se lanzan con
//! argumentos en array (nunca shell), con tiempo máximo, tamaño máximo y como mucho 2 a la vez. El HTML devuelto es contenido
//! de terceros: se sirve con CSP `sandbox` (sin scripts) y el cliente lo muestra en un iframe con sandbox.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        OnceLock,
    },
    time::Duration,
};

use axum::{
    body::Body,
    http::{header, StatusCode},
    response::Response,
};
use reqwest::Method;
use serde_json::{json, Value};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore};

use crate::{account::auth::CurrentUser, infra::ctx::Ctx, files::drive, infra::error::AppError, account::google, files::tools, AppState};

const MB: u64 = 1024 * 1024;

fn err(status: u16, code: &str, msg: &str) -> AppError {
    AppError::Custom(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY), json!({ "error": msg, "code": code }))
}

fn sem() -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(2))
}

/// Directorio temporal que se borra al soltarlo (también si la petición se cancela o falla).
struct TmpDir(PathBuf);
impl Drop for TmpDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn new_dir(user: &str) -> Result<TmpDir, AppError> {
    static N: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let safe: String = user.chars().filter(|c| c.is_ascii_alphanumeric()).take(16).collect();
    let dir = std::env::temp_dir().join("lp-preview").join(format!("{safe}-{nanos:x}-{}", N.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).map_err(|_| AppError::Internal)?;
    Ok(TmpDir(dir))
}

/// Extensión segura para el fichero temporal de entrada (los programas la usan para reconocer el formato).
pub fn ext_safe(name: &str) -> String {
    let e: String = name.rsplit('.').next().unwrap_or("").to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect();
    if e.is_empty() || !name.contains('.') { "bin".into() } else { e }
}

/// Formato de entrada de pandoc para cada extensión (lista blanca; el resto no se convierte).
pub fn pandoc_format(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "tex" | "latex" => "latex",
        "rst" => "rst",
        "org" => "org",
        "textile" => "textile",
        "wiki" => "mediawiki",
        "dbk" | "docbook" => "docbook",
        "xml" => return None,
        "haddock" => "haddock",
        "muse" => "muse",
        "opml" => "opml",
        "fb2" => "fb2",
        "1" => "man",
        "epub" => "epub",
        "docx" => "docx",
        "odt" => "odt",
        "rtf" => "rtf",
        "ipynb" => "ipynb",
        "md" | "markdown" => "markdown",
        _ => return None,
    })
}

/// Formatos que LibreOffice puede convertir a PDF.
pub fn office_ok(ext: &str) -> bool {
    matches!(ext, "doc" | "docx" | "dotx" | "odt" | "ott" | "fodt" | "rtf" | "ppt" | "pptx" | "potx" | "odp" | "xls" | "xlsx" | "xltx" | "ods" | "fods" | "odg")
}

/// Formatos de audio/vídeo sin cabecera: ffmpeg no puede adivinarlos, no se intenta.
fn headerless(ext: &str) -> bool {
    matches!(ext, "pcm" | "raw" | "yuv" | "dfpwm" | "sf" | "gray" | "rgb" | "h264" | "h265" | "hevc")
        && matches!(ext, "pcm" | "raw" | "yuv" | "dfpwm" | "gray" | "rgb")
}

fn max_bytes(kind: &str) -> u64 {
    match kind { "video" => 300 * MB, "audio" => 200 * MB, _ => 80 * MB }
}

fn timeout_of(kind: &str) -> Duration {
    Duration::from_secs(match kind { "video" => 240, "audio" => 120, "pdf" => 150, _ => 60 })
}

/// Resumen de ffprobe apto para mostrar (sin rutas ni etiquetas enormes).
pub fn trim_probe(v: &Value) -> Value {
    let f = &v["format"];
    let s = |x: &Value| x.as_str().map(str::to_string);
    let streams: Vec<Value> = v["streams"]
        .as_array()
        .map(|a| {
            a.iter()
                .take(24)
                .map(|st| {
                    json!({
                        "type": st["codec_type"], "codec": st["codec_name"], "profile": st["profile"],
                        "width": st["width"], "height": st["height"], "fps": st["avg_frame_rate"],
                        "sampleRate": st["sample_rate"], "channels": st["channels"], "bitRate": st["bit_rate"],
                        "duration": st["duration"], "lang": st["tags"]["language"],
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let tags: serde_json::Map<String, Value> = f["tags"]
        .as_object()
        .map(|m| m.iter().filter(|(_, v)| v.is_string()).take(20).map(|(k, v)| (k.clone(), json!(v.as_str().unwrap_or("").chars().take(200).collect::<String>()))).collect())
        .unwrap_or_default();
    json!({
        "format": s(&f["format_long_name"]).or_else(|| s(&f["format_name"])), "formatName": f["format_name"],
        "duration": f["duration"], "size": f["size"], "bitRate": f["bit_rate"], "tags": tags, "streams": streams,
    })
}

async fn encoders() -> &'static String {
    static E: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    E.get_or_init(|| async {
        match tools::tool("ffmpeg").await {
            Some(t) => {
                let o = Command::new(&t.path).args(["-hide_banner", "-encoders"]).stdin(Stdio::null()).kill_on_drop(true).output().await;
                o.map(|o| String::from_utf8_lossy(&o.stdout).to_string()).unwrap_or_default()
            }
            None => String::new(),
        }
    })
    .await
}

fn has_enc(list: &str, name: &str) -> bool {
    list.lines().any(|l| l.split_whitespace().nth(1) == Some(name))
}

async fn run(argv: Vec<String>, kind: &str, dir: &Path) -> Result<std::process::Output, AppError> {
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..]).current_dir(dir).env("HOME", dir).stdin(Stdio::null()).kill_on_drop(true);
    match tokio::time::timeout(timeout_of(kind), cmd.output()).await {
        Ok(Ok(o)) => Ok(o),
        Ok(Err(_)) => Err(err(500, "tool_failed", "No se pudo ejecutar la herramienta del servidor")),
        Err(_) => Err(err(504, "timeout", "La conversión tardó demasiado y se canceló")),
    }
}

fn tail(b: &[u8]) -> String {
    let t = String::from_utf8_lossy(b);
    let s = t.trim();
    let n = s.chars().count();
    s.chars().skip(n.saturating_sub(300)).collect()
}

fn reply(ctype: &str, bytes: Vec<u8>, csp: bool) -> Response {
    let mut b = Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, ctype)
        .header(header::CONTENT_DISPOSITION, "inline")
        .header(header::CACHE_CONTROL, "private, max-age=60");
    if csp {
        b = b.header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    }
    b.body(Body::from(bytes)).unwrap_or_default()
}

pub async fn route(state: &AppState, user: &CurrentUser, ctx: &mut Ctx, segments: &[&str]) -> Result<Response, AppError> {
    match segments.get(1).copied() {
        Some("tools") => return tools::route(state, user, ctx).await,
        _ => {}
    }
    if !state.config.server_tools {
        return Err(err(503, "tools_disabled", "La vista previa en servidor está desactivada en este entorno (solo en local, o con LP_SERVER_TOOLS=on)"));
    }
    let id = drive::need_id(ctx.query.get("id").map(String::as_str), false)?;
    let kind = ctx.query.get("as").map(|s| s.to_lowercase()).unwrap_or_default();
    if !["image", "video", "audio", "pdf", "html", "probe"].contains(&kind.as_str()) {
        return Err(AppError::BadRequest("Parámetro as no válido".to_string()));
    }

    // metadatos y comprobaciones previas a descargar nada
    let (code, raw) = drive::call(state, user, Method::GET, &drive::file_url(&id, "?fields=id,name,mimeType,size&supportsAllDrives=true"), None).await?;
    let meta = drive::parse(&raw);
    if code >= 400 || !meta.is_object() {
        return Err(err(404, "not_found", "No se encontró el archivo"));
    }
    let name = meta["name"].as_str().unwrap_or("file").to_string();
    let mime = meta["mimeType"].as_str().unwrap_or("").to_string();
    if mime.starts_with("application/vnd.google-apps.") {
        return Err(err(415, "unsupported", "Los documentos de Google se previsualizan directamente"));
    }
    let size: u64 = meta["size"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0);
    if size > max_bytes(&kind) {
        return Err(err(413, "too_big", &format!("El archivo es demasiado grande para la vista previa en servidor (máx. {} MB)", max_bytes(&kind) / MB)));
    }
    let ext = ext_safe(&name);
    if matches!(kind.as_str(), "video" | "audio" | "probe") && headerless(&ext) {
        return Err(err(415, "headerless", "Este formato no tiene cabecera y no puede reconocerse automáticamente"));
    }
    let pandoc_fmt = pandoc_format(&ext);
    if kind == "pdf" && !office_ok(&ext) { return Err(err(415, "unsupported", "LibreOffice no abre este formato")); }
    if kind == "html" && pandoc_fmt.is_none() { return Err(err(415, "unsupported", "pandoc no lee este formato")); }

    // herramienta
    let need = match kind.as_str() {
        "image" => if tools::tool("magick").await.is_some() { "magick" } else { "ffmpeg" },
        "video" | "audio" => "ffmpeg",
        "pdf" => "soffice",
        "html" => "pandoc",
        _ => "ffprobe",
    };
    let tool = tools::tool(need).await.ok_or_else(|| {
        err(501, "tool_missing", &format!("{need} no está instalado en este servidor"))
    })?;

    // cola: como mucho 2 a la vez
    let _permit = match tokio::time::timeout(Duration::from_secs(20), sem().acquire()).await {
        Ok(Ok(p)) => p,
        _ => return Err(err(429, "busy", "El servidor está ocupado con otras vistas previas; inténtalo en unos segundos")),
    };

    // descarga al directorio temporal
    let dir = new_dir(&user.id)?;
    let input = dir.0.join(format!("in.{ext}"));
    let wanted = ctx.query.get("id").cloned().unwrap_or_default();
    let token = match crate::files::drive::target(state, &user.id, &wanted).await? {
        Some((acc, rid)) => {
            ctx.query.insert("id".into(), rid);
            crate::files::drive::access(state, &acc).await?
        }
        None => google::valid_access_token(state, &user.id).await?.ok_or(AppError::TokenMissing)?,
    };
    let url = format!("{}?alt=media&supportsAllDrives=true", drive::file_url(&id, ""));
    let mut resp = drive::stream_get(state, &url, &token, None).await.map_err(|_| err(502, "download", "No se pudo descargar el archivo"))?;
    if resp.status().as_u16() >= 400 {
        return Err(err(502, "download", "No se pudo descargar el archivo"));
    }
    {
        let mut f = tokio::fs::File::create(&input).await.map_err(|_| AppError::Internal)?;
        let mut got: u64 = 0;
        while let Some(chunk) = resp.chunk().await.map_err(|_| err(502, "download", "Se interrumpió la descarga"))? {
            got += chunk.len() as u64;
            if got > max_bytes(&kind) {
                return Err(err(413, "too_big", "El archivo es demasiado grande para la vista previa en servidor"));
            }
            f.write_all(&chunk).await.map_err(|_| AppError::Internal)?;
        }
        f.flush().await.map_err(|_| AppError::Internal)?;
    }

    let bin = tool.path.to_string_lossy().to_string();
    let inp = input.to_string_lossy().to_string();
    let d = |n: &str| dir.0.join(n).to_string_lossy().to_string();
    let a = |v: &[&str]| -> Vec<String> { v.iter().map(|s| s.to_string()).collect() };

    match kind.as_str() {
        "probe" => {
            let mut argv = vec![bin];
            argv.extend(a(&["-v", "error", "-show_format", "-show_streams", "-of", "json", "-i"]));
            argv.push(inp);
            let o = run(argv, "probe", &dir.0).await?;
            if !o.status.success() { return Err(err(422, "tool_failed", &format!("ffprobe no reconoce el archivo: {}", tail(&o.stderr)))); }
            let v: Value = serde_json::from_slice(&o.stdout).map_err(|_| AppError::Internal)?;
            Ok(crate::account::data_routes::json_ok(trim_probe(&v)))
        }
        "image" => {
            let out = d("out.png");
            let argv = if need == "magick" {
                let mut v = vec![bin, format!("{inp}[0]")];
                v.extend(a(&["-auto-orient", "-resize", "2048x2048>"]));
                v.push(format!("png:{out}"));
                v
            } else {
                let mut v = vec![bin];
                v.extend(a(&["-v", "error", "-y", "-i"]));
                v.push(inp);
                v.extend(a(&["-frames:v", "1", "-vf", "scale='min(2048,iw)':-2"]));
                v.push(out.clone());
                v
            };
            let o = run(argv, "image", &dir.0).await?;
            let bytes = tokio::fs::read(&out).await.map_err(|_| err(422, "tool_failed", &format!("No se pudo convertir la imagen: {}", tail(&o.stderr))))?;
            Ok(reply("image/png", bytes, false))
        }
        "video" | "audio" => {
            let enc = encoders().await;
            let (out, ctype, args): (String, &str, Vec<String>) = if kind == "video" {
                if has_enc(enc, "libx264") {
                    (d("out.mp4"), "video/mp4", a(&["-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]))
                } else if has_enc(enc, "libvpx-vp9") {
                    (d("out.webm"), "video/webm", a(&["-vf", "scale=-2:'min(720,ih)'", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-crf", "36", "-b:v", "0", "-c:a", "libopus", "-b:a", "96k"]))
                } else if has_enc(enc, "libvpx") {
                    (d("out.webm"), "video/webm", a(&["-vf", "scale=-2:'min(720,ih)'", "-c:v", "libvpx", "-crf", "12", "-b:v", "1M", "-c:a", "libvorbis"]))
                } else {
                    return Err(err(501, "no_encoder", "Este ffmpeg no tiene un codificador de vídeo apto para el navegador (libx264 o libvpx)"));
                }
            } else if has_enc(enc, "libmp3lame") {
                (d("out.mp3"), "audio/mpeg", a(&["-vn", "-c:a", "libmp3lame", "-b:a", "160k"]))
            } else if has_enc(enc, "libopus") {
                (d("out.ogg"), "audio/ogg", a(&["-vn", "-c:a", "libopus", "-b:a", "96k"]))
            } else {
                (d("out.wav"), "audio/wav", a(&["-vn", "-c:a", "pcm_s16le"]))
            };
            let mut argv = vec![bin];
            argv.extend(a(&["-v", "error", "-y", "-i"]));
            argv.push(inp);
            argv.extend(args);
            argv.push(out.clone());
            let o = run(argv, &kind, &dir.0).await?;
            let bytes = tokio::fs::read(&out).await.map_err(|_| err(422, "tool_failed", &format!("No se pudo convertir: {}", tail(&o.stderr))))?;
            if bytes.len() as u64 > 400 * MB { return Err(err(413, "too_big", "El resultado es demasiado grande")); }
            Ok(reply(ctype, bytes, false))
        }
        "pdf" => {
            let mut argv = vec![bin];
            argv.extend(a(&["--headless", "--norestore", "--nologo", "--nodefault", "--nolockcheck"]));
            argv.push(format!("-env:UserInstallation=file://{}", d("profile")));
            argv.extend(a(&["--convert-to", "pdf", "--outdir"]));
            argv.push(dir.0.to_string_lossy().to_string());
            argv.push(inp);
            let o = run(argv, "pdf", &dir.0).await?;
            let out = dir.0.join("in.pdf");
            let bytes = tokio::fs::read(&out).await.map_err(|_| err(422, "tool_failed", &format!("LibreOffice no pudo convertir el archivo: {}", tail(&o.stdout))))?;
            Ok(reply("application/pdf", bytes, false))
        }
        _ => {
            let out = d("out.html");
            let mut argv = vec![bin, "--sandbox".to_string(), "-f".to_string(), pandoc_fmt.unwrap_or("markdown").to_string()];
            argv.extend(a(&["-t", "html5", "--wrap=none"]));
            argv.push(inp);
            argv.push("-o".to_string());
            argv.push(out.clone());
            let o = run(argv, "html", &dir.0).await?;
            let bytes = tokio::fs::read(&out).await.map_err(|_| err(422, "tool_failed", &format!("pandoc no pudo convertir el archivo: {}", tail(&o.stderr))))?;
            Ok(reply("text/html; charset=utf-8", bytes, true))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_segura() {
        assert_eq!(ext_safe("Informe.FINAL.PPTX"), "pptx");
        assert_eq!(ext_safe("sin_extension"), "bin");
        assert_eq!(ext_safe("raro.t/../x"), "x");
        assert_eq!(ext_safe("a.verylongextensionname"), "verylong");
        assert_eq!(ext_safe("a.;rm -rf"), "rmrf");
    }

    #[test]
    fn pandoc_solo_lee_lo_conocido() {
        assert_eq!(pandoc_format("tex"), Some("latex"));
        assert_eq!(pandoc_format("wiki"), Some("mediawiki"));
        assert_eq!(pandoc_format("1"), Some("man"));
        for no in ["adoc", "ctx", "icml", "texi", "xml", "exe", ""] { assert_eq!(pandoc_format(no), None, "{no}"); }
    }

    #[test]
    fn office_a_pdf() {
        for ok in ["pptx", "odp", "xlsx", "doc"] { assert!(office_ok(ok)); }
        for no in ["pdf", "txt", "html", "zip"] { assert!(!office_ok(no)); }
    }

    #[test]
    fn sin_cabecera_no_se_intenta() {
        for e in ["pcm", "raw", "yuv", "dfpwm"] { assert!(headerless(e), "{e}"); }
        for e in ["mp4", "wav", "mkv", "y4m", "h264"] { assert!(!headerless(e), "{e}"); }
    }

    #[test]
    fn busca_codificadores_por_nombre_exacto() {
        let l = " V....D libx264              libx264 H.264\n V....D libx264rgb           libx264 RGB\n A....D libmp3lame           libmp3lame MP3";
        assert!(has_enc(l, "libx264")); assert!(has_enc(l, "libmp3lame")); assert!(!has_enc(l, "libvpx"));
    }

    #[test]
    fn resumen_de_ffprobe() {
        let v = json!({"format":{"format_name":"mov,mp4","format_long_name":"QuickTime / MOV","duration":"12.5","size":"1000","bit_rate":"640","tags":{"title":"Hola","n":1}},
            "streams":[{"codec_type":"video","codec_name":"h264","width":1920,"height":1080,"avg_frame_rate":"30/1","filename":"/secreto"},{"codec_type":"audio","codec_name":"aac","sample_rate":"48000","channels":2,"tags":{"language":"spa"}}]});
        let t = trim_probe(&v);
        assert_eq!(t["format"], json!("QuickTime / MOV"));
        assert_eq!(t["streams"].as_array().unwrap().len(), 2);
        assert_eq!(t["streams"][0]["codec"], json!("h264"));
        assert_eq!(t["streams"][1]["lang"], json!("spa"));
        assert_eq!(t["tags"]["title"], json!("Hola"));
        assert!(t["tags"].get("n").is_none(), "solo etiquetas de texto");
        assert!(!t.to_string().contains("secreto"), "sin rutas");
        assert_eq!(trim_probe(&json!({}))["streams"], json!([]));
    }
}
