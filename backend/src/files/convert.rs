//! Convertir, comprimir y reducir la resolución de archivos de Drive (`drive/convert/*`, `drive/convert-caps`).
//! Port de `_convert.php` con el mismo contrato para el cliente. El resultado es una COPIA en la misma
//! carpeta de Drive (o en la de destino de un lote); el original no se toca.
//!
//! Flujo (una tarea de Tokio por trabajo, en memoria): descargar de Drive (con `Range` y reanudación) →
//! procesar → subir a Drive (subida reanudable). `tick` y `status` solo informan del progreso.
//!
//! Motores y programas externos (se detectan al primer uso; ver `LP_BIN_DIR` y `LP_BIN_<NOMBRE>`):
//!   ffmpeg    vídeo, audio e imágenes (convertir, comprimir, reducir)
//!   soffice   documentos txt/html/docx/odt → txt/html/docx/odt/pdf (LibreOffice)
//!   pdftotext PDF → txt/html          pdftoppm/gs  PDF o documento → png/jpg (1.ª página)
//!   qpdf/gs   comprimir PDF            zip          comprimir cualquier archivo (deflate)
//!   export    Google Docs/Sheets/Slides → docx/xlsx/pdf… (lo hace Drive)
//!
//! Seguridad: los nombres de archivo del usuario nunca llegan a una línea de comandos; los programas
//! solo reciben rutas dentro del directorio del trabajo (id aleatorio), opciones de una lista blanca y
//! enteros, y se ejecutan sin shell (`Command` con argumentos separados).
//!
//! No portado todavía (el cliente no verá esas opciones porque `convert-caps` no las anuncia):
//! imagen→PDF y destino .ico (motor GD), y conversión de documentos sin LibreOffice (motor PHP propio),
//! incluido PDF→docx/odt.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, Once, OnceLock,
    },
    time::{Duration, Instant},
};

use axum::{http::StatusCode, response::Response};
use reqwest::Method;
use serde_json::{json, Map, Value};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    process::Command,
    sync::{OnceCell, Semaphore},
};

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    files::drive::rawurlencode,
    infra::error::AppError,
    account::google,
    infra::util::{clean_str, php_bool, random_hex, trim_php},
    AppState,
};

const DRIVE_FILES: &str = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const JOB_TTL: Duration = Duration::from_secs(21_600); // 6 h
const DONE_TTL: Duration = Duration::from_secs(600); // terminado o fallido: 10 min
const MAX_JOBS_USER: usize = 3;
const PROC_TIMEOUT: Duration = Duration::from_secs(1500); // 25 min por proceso externo

const IMG: [&str; 7] = ["png", "jpg", "jpeg", "ico", "webp", "bmp", "gif"];
const VID: [&str; 5] = ["mp4", "mov", "avi", "webm", "mkv"];
const AUD: [&str; 5] = ["mp3", "wav", "m4a", "ogg", "flac"];
const DOC: [&str; 4] = ["txt", "html", "docx", "odt"];

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
        body,
    )
}

fn bad(msg: &str) -> AppError {
    AppError::BadRequest(msg.to_string())
}

fn drive_id(v: &str) -> Option<String> {
    if v == "root" {
        return Some(v.to_string());
    }
    // Una carpeta repartida entre varias cuentas junta sus ids con puntos (gd_…).
    let merged = v.starts_with("gd_") && v.len() <= 512;
    if (10..=128).contains(&v.len()) || merged
    {
        if !v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || (merged && b == b'.')) {
            return None;
        }
        Some(v.to_string())
    } else {
        None
    }
}

fn need_id(v: Option<&str>) -> Result<String, AppError> {
    match v.and_then(drive_id) {
        Some(id) if id != "root" => Ok(id),
        _ => Err(bad("Identificador de Drive no válido")),
    }
}

fn drive_error(raw: &str, fallback: &str) -> String {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| {
            v.get("error")?
                .get("message")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or_else(|| fallback.to_string())
}

fn body_json(b: &axum::body::Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(|v| v.is_object() || v.is_array())
        .unwrap_or(Value::Null)
}

/// `lp_conv_safe_name`.
fn safe_name(s: &str) -> String {
    let r = clean_str(&s.replace(['/', '\\'], "_"), 200);
    if r.is_empty() {
        "archivo".to_string()
    } else {
        r
    }
}

fn segment(name: &str) -> String {
    let s: String = name
        .replace(['/', '\\'], "_")
        .chars()
        .filter(|c| !(*c <= '\u{1F}' || *c == '\u{7F}'))
        .collect();
    let s = trim_php(&s);
    if s.is_empty() || s == "." || s == ".." {
        "_".to_string()
    } else {
        s.to_string()
    }
}

// ------------------------------------------------------------------ tipos y límites

fn ext_of(name: &str, mime: &str) -> String {
    match mime {
        "application/vnd.google-apps.document" => return "gdoc".to_string(),
        "application/vnd.google-apps.spreadsheet" => return "gsheet".to_string(),
        "application/vnd.google-apps.presentation" => return "gslides".to_string(),
        _ => {}
    }
    let mut e = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();
    if e == "htm" {
        e = "html".to_string();
    } else if e == "jpe" {
        e = "jpg".to_string();
    }
    if !e.is_empty() && e.len() <= 8 && e.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
        return e;
    }
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/x-msvideo" => "avi",
        "video/webm" => "webm",
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/mp4" => "m4a",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "text/html" => "html",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.oasis.opendocument.text" => "odt",
        _ => "",
    }
    .to_string()
}

fn kind_of(ext: &str) -> &'static str {
    if IMG.contains(&ext) {
        "image"
    } else if VID.contains(&ext) {
        "video"
    } else if AUD.contains(&ext) {
        "audio"
    } else if DOC.contains(&ext) {
        "doc"
    } else if ext == "pdf" {
        "pdf"
    } else if matches!(ext, "gdoc" | "gsheet" | "gslides") {
        "gdoc"
    } else {
        "other"
    }
}

/// Tamaño máximo de origen por tipo, en MB.
fn limit_mb(kind: &str) -> i64 {
    match kind {
        "image" => 40,
        "doc" => 30,
        "pdf" => 60,
        "audio" => 150,
        "video" => 400,
        "other" => 100,
        "gdoc" => 10,
        _ => 50,
    }
}

fn mime_of(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/vnd.microsoft.icon",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "html" => "text/html",
        "csv" => "text/csv",
        "zip" => "application/zip",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "odt" => "application/vnd.oasis.opendocument.text",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

fn same_family(a: &str, b: &str) -> bool {
    let n = |x: &str| if x == "jpeg" { "jpg" } else { x }.to_string();
    n(a) == n(b)
}

fn export_mime(src: &str, to: &str) -> Option<&'static str> {
    Some(match (src, to) {
        ("gdoc", "docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ("gdoc", "odt") => "application/vnd.oasis.opendocument.text",
        ("gdoc", "pdf") | ("gsheet", "pdf") | ("gslides", "pdf") => "application/pdf",
        ("gdoc", "txt") => "text/plain",
        ("gdoc", "html") => "text/html",
        ("gsheet", "xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ("gsheet", "csv") => "text/csv",
        ("gslides", "pptx") => {
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        }
        _ => return None,
    })
}

// ------------------------------------------------------------------ herramientas disponibles

pub struct Caps {
    ffmpeg: Option<PathBuf>,
    soffice: Option<PathBuf>,
    pdftotext: Option<PathBuf>,
    pdftoppm: Option<PathBuf>,
    gs: Option<PathBuf>,
    qpdf: Option<PathBuf>,
    encoders: HashSet<String>,
    threads: u32,
    max_parallel: usize,
}

impl Caps {
    /// ¿Tiene ffmpeg este codificador? Si no se pudo averiguar la lista, se asume que sí.
    fn has_enc(&self, name: &str) -> bool {
        self.encoders.is_empty() || self.encoders.contains(name)
    }
}

/// Busca un ejecutable: `LP_BIN_<NOMBRE>`, `LP_BIN_DIR`, PATH y rutas habituales.
pub(crate) fn find_bin(name: &str) -> Option<PathBuf> {
    let var = format!("LP_BIN_{}", name.to_uppercase());
    if let Ok(p) = std::env::var(&var) {
        let p = PathBuf::from(p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(d) = std::env::var("LP_BIN_DIR") {
        dirs.push(PathBuf::from(d.trim()));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    for d in ["/usr/local/bin", "/usr/bin", "/bin", "/opt/bin"] {
        dirs.push(PathBuf::from(d));
    }
    #[cfg(windows)]
    for d in [
        r"C:\Program Files\LibreOffice\program",
        r"C:\Program Files (x86)\LibreOffice\program",
        r"C:\Program Files\7-Zip",
        r"C:\Program Files (x86)\7-Zip",
    ] {
        dirs.push(PathBuf::from(d));
    }
    for d in dirs {
        for file in [name.to_string(), format!("{name}.exe")] {
            let c = d.join(&file);
            if c.is_file() {
                return Some(c);
            }
        }
    }
    None
}

async fn ffmpeg_encoders(bin: &Path) -> HashSet<String> {
    let run = Command::new(bin)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output();
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(8), run).await else {
        return HashSet::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let mut set = HashSet::new();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        if let (Some(flags), Some(name)) = (it.next(), it.next()) {
            let ok = flags.len() == 6
                && matches!(flags.as_bytes()[0], b'V' | b'A' | b'S')
                && flags[1..].bytes().all(|b| b.is_ascii_uppercase() || b == b'.');
            if ok {
                set.insert(name.to_string());
            }
        }
    }
    set
}

async fn caps() -> &'static Caps {
    static C: OnceCell<Caps> = OnceCell::const_new();
    C.get_or_init(|| async {
        let ffmpeg = find_bin("ffmpeg");
        let encoders = match &ffmpeg {
            Some(b) => ffmpeg_encoders(b).await,
            None => HashSet::new(),
        };
        let env_num = |k: &str, d: u32, lo: u32, hi: u32| -> u32 {
            std::env::var(k)
                .ok()
                .and_then(|v| v.trim().parse::<u32>().ok())
                .map_or(d, |n| n.clamp(lo, hi))
        };
        Caps {
            ffmpeg,
            soffice: find_bin("soffice").or_else(|| find_bin("libreoffice")),
            pdftotext: find_bin("pdftotext"),
            pdftoppm: find_bin("pdftoppm"),
            gs: find_bin("gs").or_else(|| find_bin("gswin64c")),
            qpdf: find_bin("qpdf"),
            encoders,
            threads: env_num("LP_CONV_THREADS", 2, 1, 16),
            max_parallel: env_num("LP_CONV_MAX_PARALLEL", 2, 1, 8) as usize,
        }
    })
    .await
}

fn semaphore(max: usize) -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(max))
}

#[derive(Clone)]
struct Fmt {
    kind: &'static str,
    convert: Vec<String>,
    compress: Option<&'static str>,
    resize: Option<&'static str>,
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// Qué se puede hacer con cada extensión en ESTE servidor (según los programas instalados).
fn formats(c: &Caps) -> HashMap<String, Fmt> {
    let ff = c.ffmpeg.is_some();
    let mut f: HashMap<String, Fmt> = HashMap::new();

    for e in IMG {
        let mut conv = Vec::new();
        let mut comp = None;
        let mut res = None;
        if ff {
            for t in ["png", "jpg", "webp", "bmp", "gif"] {
                if !same_family(e, t) {
                    conv.push(t.to_string());
                }
            }
            if ["png", "jpg", "jpeg", "webp"].contains(&e) {
                comp = Some("image");
            }
            if e != "ico" {
                res = Some("image");
            }
        }
        if comp.is_none() {
            comp = Some("zip");
        }
        f.insert(e.to_string(), Fmt { kind: "image", convert: conv, compress: comp, resize: res });
    }
    for e in VID {
        let mut conv = Vec::new();
        if ff {
            conv.extend(strs(&["mp4", "mov", "avi", "webm"]).into_iter().filter(|t| t != e));
            conv.extend(strs(&["mp3", "wav", "m4a", "gif"]));
        }
        f.insert(
            e.to_string(),
            Fmt {
                kind: "video",
                convert: conv,
                compress: Some(if ff { "video" } else { "zip" }),
                resize: if ff { Some("video") } else { None },
            },
        );
    }
    for e in AUD {
        let mut conv = Vec::new();
        if ff {
            conv.extend(AUD.iter().filter(|t| **t != e).map(|t| t.to_string()));
        }
        let comp = if ff && e != "wav" { "audio" } else { "zip" };
        let res = if ff && ["mp3", "m4a", "ogg"].contains(&e) {
            Some("audio")
        } else {
            None
        };
        f.insert(
            e.to_string(),
            Fmt { kind: "audio", convert: conv, compress: Some(comp), resize: res },
        );
    }
    for e in DOC {
        let mut conv = Vec::new();
        if c.soffice.is_some() {
            for t in ["txt", "html", "docx", "odt", "pdf"] {
                if t != e {
                    conv.push(t.to_string());
                }
            }
            if c.pdftoppm.is_some() || c.gs.is_some() {
                conv.push("png".to_string());
                conv.push("jpg".to_string());
            }
        }
        f.insert(
            e.to_string(),
            Fmt { kind: "doc", convert: conv, compress: Some("zip"), resize: None },
        );
    }
    let mut conv = Vec::new();
    if c.pdftotext.is_some() {
        conv.push("txt".to_string());
        conv.push("html".to_string());
    }
    if c.pdftoppm.is_some() || c.gs.is_some() {
        conv.push("png".to_string());
        conv.push("jpg".to_string());
    }
    f.insert(
        "pdf".to_string(),
        Fmt {
            kind: "pdf",
            convert: conv,
            compress: Some(if c.qpdf.is_some() || c.gs.is_some() { "pdf" } else { "zip" }),
            resize: None,
        },
    );
    f.insert(
        "gdoc".to_string(),
        Fmt { kind: "gdoc", convert: strs(&["docx", "odt", "pdf", "txt", "html"]), compress: None, resize: None },
    );
    f.insert(
        "gsheet".to_string(),
        Fmt { kind: "gdoc", convert: strs(&["xlsx", "pdf", "csv"]), compress: None, resize: None },
    );
    f.insert(
        "gslides".to_string(),
        Fmt { kind: "gdoc", convert: strs(&["pptx", "pdf"]), compress: None, resize: None },
    );
    f
}

async fn caps_public() -> Value {
    let c = caps().await;
    let fm = formats(c);
    let mut formats_json = Map::new();
    let mut keys: Vec<&String> = fm.keys().collect();
    keys.sort();
    for k in keys {
        let v = &fm[k];
        formats_json.insert(
            k.clone(),
            json!({ "kind": v.kind, "convert": v.convert, "compress": v.compress, "resize": v.resize }),
        );
    }
    let mut limits = Map::new();
    for k in ["image", "doc", "pdf", "audio", "video", "other"] {
        limits.insert(k.to_string(), json!(limit_mb(k)));
    }
    json!({
        "ok": true,
        "caps": {
            "exec": true,
            // gd y dom describen en PHP el motor de imágenes y de documentos; aquí los cubren ffmpeg y LibreOffice
            "gd": c.ffmpeg.is_some(),
            "zip": true,
            "dom": c.soffice.is_some(),
            "ffmpeg": c.ffmpeg.is_some(),
            "soffice": c.soffice.is_some(),
            "pdftotext": c.pdftotext.is_some(),
            "pdftoppm": c.pdftoppm.is_some(),
            "gs": c.gs.is_some(),
            "qpdf": c.qpdf.is_some(),
        },
        "formats": formats_json,
        "limitsMb": limits,
    })
}

// ------------------------------------------------------------------ trabajos

#[derive(Clone, Default)]
struct Opts {
    level: String,
    scale: Option<i64>,
    max_side: Option<i64>,
    width: Option<i64>,
    height: Option<i64>,
    kbps: Option<i64>,
}

/// Datos inmutables del trabajo.
struct Spec {
    op: String,
    engine: String,
    src_id: String,
    src_name: String,
    src_ext: String,
    parent: String,
    out_ext: String,
    out_name: String,
    export_mime: Option<String>,
    opts: Opts,
    expected_size: i64,
    /// El origen y el destino son de «Archivos» con almacenamiento propio o varias cuentas.
    virt: bool,
}

struct ConvState {
    phase: String, // download | process | upload | done | error
    size: i64,
    received: i64,
    proc_pct: f64,
    queued: bool,
    error: Option<String>,
    code: Option<String>,
    note: Option<String>,
    result: Option<Value>,
    up_sent: u64,
    up_total: u64,
    created: Instant,
    updated: Instant,
}

pub struct ConvJob {
    id: String,
    user_id: String,
    dir: PathBuf,
    spec: Spec,
    cancel: AtomicBool,
    state: Mutex<ConvState>,
}

impl ConvJob {
    fn with<R>(&self, f: impl FnOnce(&mut ConvState) -> R) -> R {
        let mut s = lock(&self.state);
        s.updated = Instant::now();
        f(&mut s)
    }
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
    fn set_phase(&self, p: &str) {
        self.with(|s| s.phase = p.to_string());
    }
}

#[derive(Default)]
struct Registry {
    jobs: Mutex<HashMap<String, Arc<ConvJob>>>,
}

fn registry() -> &'static Registry {
    static R: OnceLock<Registry> = OnceLock::new();
    R.get_or_init(Registry::default)
}

impl Registry {
    fn get(&self, id: &str, user_id: &str) -> Option<Arc<ConvJob>> {
        lock(&self.jobs)
            .get(id)
            .filter(|j| j.user_id == user_id)
            .cloned()
    }
    fn remove(&self, id: &str) {
        lock(&self.jobs).remove(id);
    }
    fn all(&self) -> Vec<Arc<ConvJob>> {
        lock(&self.jobs).values().cloned().collect()
    }
    fn active_for(&self, user_id: &str) -> usize {
        let jobs = lock(&self.jobs);
        let mut n = 0;
        for j in jobs.values() {
            if j.user_id == user_id
                && matches!(lock(&j.state).phase.as_str(), "download" | "process" | "upload")
            {
                n += 1;
            }
        }
        n
    }
}

fn base_dir() -> PathBuf {
    std::env::temp_dir().join("launchpad-conv")
}

/// Primer uso: borra restos de ejecuciones anteriores y arranca la limpieza periódica.
async fn init_once() {
    static ONCE: Once = Once::new();
    let mut first = false;
    ONCE.call_once(|| first = true);
    if !first {
        return;
    }
    let _ = tokio::fs::remove_dir_all(base_dir()).await;
    tokio::spawn(async {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            let now = Instant::now();
            for job in registry().all() {
                let drop_it = {
                    let s = lock(&job.state);
                    let finished = matches!(s.phase.as_str(), "done" | "error");
                    (finished && now.duration_since(s.updated) > DONE_TTL)
                        || now.duration_since(s.created) > JOB_TTL
                };
                if drop_it {
                    job.cancel.store(true, Ordering::Relaxed);
                    registry().remove(&job.id);
                    let _ = tokio::fs::remove_dir_all(&job.dir).await;
                }
            }
        }
    });
}

fn public(job: &ConvJob, wait_ms: u64) -> Value {
    let s = lock(&job.state);
    let pct: f64 = match s.phase.as_str() {
        "download" => {
            if s.size > 0 {
                25.0 * (s.received as f64 / s.size as f64).min(1.0)
            } else {
                5.0
            }
        }
        "process" => 25.0 + 60.0 * s.proc_pct.clamp(0.0, 1.0),
        "upload" => {
            85.0 + if s.up_total > 0 {
                15.0 * (s.up_sent as f64 / s.up_total as f64).min(1.0)
            } else {
                0.0
            }
        }
        "done" => 100.0,
        _ => 0.0,
    };
    json!({
        "ok": true,
        "job": job.id,
        "phase": s.phase,
        "op": job.spec.op,
        "name": job.spec.src_name,
        "outName": job.spec.out_name,
        "pct": pct.round() as i64,
        "received": s.received,
        "size": s.size,
        "queued": s.queued,
        "error": s.error,
        "code": s.code,
        "note": s.note,
        "result": s.result,
        "waitMs": wait_ms,
    })
}

fn wait_for(job: &ConvJob) -> u64 {
    let s = lock(&job.state);
    match s.phase.as_str() {
        "process" => {
            if s.queued {
                3000
            } else {
                1500
            }
        }
        "download" | "upload" => 500,
        _ => 0,
    }
}

// ------------------------------------------------------------------ nombre del resultado

fn out_name(src_name: &str, op: &str, to: &str, opts: &Opts, method: &str, en: bool, keep: bool) -> String {
    let base = match src_name.rsplit_once('.') {
        Some((b, _)) if !b.is_empty() => b.to_string(),
        _ => src_name.to_string(),
    };
    match op {
        "convert" => safe_name(&format!("{base}.{to}")),
        "compress" => {
            if method == "zip" {
                safe_name(&format!("{src_name}.zip"))
            } else if keep {
                // lote: van a una carpeta nueva y conservan su nombre
                safe_name(src_name)
            } else {
                let tag = if en { " (compressed)" } else { " (comprimido)" };
                safe_name(&format!("{base}{tag}.{to}"))
            }
        }
        _ => {
            let tag = if let Some(s) = opts.scale {
                format!("{s}%")
            } else if let Some(w) = opts.width {
                format!("{w}px")
            } else if let Some(m) = opts.max_side {
                format!("{m}px")
            } else if let Some(h) = opts.height {
                format!("{h}p")
            } else if let Some(k) = opts.kbps {
                format!("{k} kbps")
            } else {
                String::new()
            };
            safe_name(&format!("{base} ({tag}).{to}"))
        }
    }
}

// ------------------------------------------------------------------ rutas

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    init_once().await;
    let a = segments.get(1).copied().unwrap_or("");
    let sub = segments.get(2).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    match (a, sub, method.as_str()) {
        ("convert-caps", _, "GET") => Ok(json_ok(caps_public().await)),
        ("convert", "start", "POST") => start(state, user, ctx).await,
        ("convert", "tick", "POST") => tick(state, user, ctx).await,
        ("convert", "status", "GET") => status(user, ctx),
        ("convert", "cancel", "POST") => cancel(user, ctx).await,
        ("convert", "probe", "GET") => probe(state, user, ctx).await,
        ("convert", "plan", "POST") => plan(state, user, ctx).await,
        ("convert", "dest", "POST") => dest(state, user, ctx).await,
        _ => Err(AppError::NotFound),
    }
}

fn job_id(b: &Value, ctx: &Ctx) -> Result<String, AppError> {
    let id = b
        .get("job")
        .and_then(Value::as_str)
        .or_else(|| ctx.query.get("job").map(String::as_str))
        .unwrap_or("");
    if id.len() == 32 && id.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')) {
        Ok(id.to_string())
    } else {
        Err(bad("Trabajo no válido"))
    }
}

fn gone() -> AppError {
    err(
        404,
        json!({ "error": "El trabajo ya no existe (caducó o se canceló).", "code": "conv_gone" }),
    )
}

async fn tick(_state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = job_id(&b, ctx)?;
    let job = registry().get(&id, &user.id).ok_or_else(gone)?;
    Ok(json_ok(public(&job, wait_for(&job))))
}

fn status(user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let id = job_id(&Value::Null, ctx)?;
    let job = registry().get(&id, &user.id).ok_or_else(gone)?;
    Ok(json_ok(public(&job, 0)))
}

async fn cancel(user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = job_id(&b, ctx)?;
    if let Some(job) = registry().get(&id, &user.id) {
        job.cancel.store(true, Ordering::Relaxed);
        registry().remove(&id);
        let _ = tokio::fs::remove_dir_all(&job.dir).await;
    }
    Ok(json_ok(json!({ "ok": true })))
}

async fn drive_get(
    state: &AppState,
    user: &CurrentUser,
    url: &str,
) -> Result<(u16, String), AppError> {
    if let Some(rest) = url.split("files/").nth(1) {
        let id = rest.split(['/', '?']).next().unwrap_or("");
        if let Some((acc, rid)) = crate::files::drive::target(state, &user.id, id).await? {
            return crate::files::drive::raw_call(state, &acc, reqwest::Method::GET, &url.replacen(id, &rid, 1), None).await;
        }
    }
    google::drive_call(state, &user.id, Method::GET, url, None).await
}

/// Metadatos de un archivo, esté donde esté.
async fn meta_of(state: &AppState, user: &CurrentUser, id: &str, fields: &str) -> Result<Value, AppError> {
    if let Some(m) = crate::files::drive::file_meta(state, &user.id, id).await? {
        return Ok(m);
    }
    let url = format!("{DRIVE_FILES}/{}?fields={}", rawurlencode(id), rawurlencode(fields));
    let (code, raw) = drive_get(state, user, &url).await?;
    if code >= 400 {
        return Err(err(
            if code == 404 { 404 } else { 400 },
            json!({ "error": drive_error(&raw, "No se pudo leer el archivo en Drive"), "code": "drive_read" }),
        ));
    }
    Ok(serde_json::from_str(&raw).unwrap_or(Value::Null))
}

/// POST `drive/convert/start`: valida contra Drive y crea el trabajo.
async fn start(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = need_id(b.get("id").and_then(Value::as_str))?;
    let op = b.get("op").and_then(Value::as_str).unwrap_or("convert").to_string();
    if !["convert", "compress", "resize"].contains(&op.as_str()) {
        return Err(bad("Operación no válida"));
    }
    let en = b.get("lang").and_then(Value::as_str) == Some("en");

    let virt = crate::files::drive::is_virtual(state, &user.id).await?;
    let m = meta_of(state, user, &id, "id,name,mimeType,size,parents,trashed").await?;
    if m.get("id").is_none() || m.get("trashed").is_some_and(php_bool) {
        return Err(err(404, json!({ "error": "El archivo no existe o está en la papelera" })));
    }
    let mime = m.get("mimeType").and_then(Value::as_str).unwrap_or("").to_string();
    let name = m.get("name").and_then(Value::as_str).unwrap_or("archivo").to_string();
    if mime == FOLDER_MIME {
        return Err(bad(
            "Las carpetas no se convierten; usa «Descargar» para obtenerla en ZIP.",
        ));
    }
    let ext = ext_of(&name, &mime);
    let c = caps().await;
    let fm = formats(c);
    let native = mime.starts_with("application/vnd.google-apps.");
    if native && !fm.contains_key(&ext) {
        return Err(err(
            415,
            json!({ "error": "Este tipo de archivo de Google no se puede convertir." }),
        ));
    }
    let info = fm.get(&ext).cloned().unwrap_or(Fmt {
        kind: "other",
        convert: Vec::new(),
        compress: Some("zip"),
        resize: None,
    });
    let kind = info.kind;
    let size = m
        .get("size")
        .and_then(|s| s.as_str().and_then(|x| x.parse::<i64>().ok()).or(s.as_i64()))
        .unwrap_or(0);
    if !native {
        if size <= 0 {
            return Err(bad("El archivo está vacío"));
        }
        let limit = limit_mb(kind);
        if size > limit * 1_048_576 {
            return Err(err(
                413,
                json!({
                    "error": format!("El archivo supera el límite de {limit} MB para este tipo de conversión."),
                    "code": "too_large"
                }),
            ));
        }
    }
    let mut parent = m
        .get("parents")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .and_then(drive_id)
        .unwrap_or_else(|| "root".to_string());
    // Lotes: la copia va a una carpeta de destino ya creada y conserva el nombre
    let keep_name = b.get("keepName").is_some_and(php_bool);
    if let Some(d) = b.get("dest").filter(|d| php_bool(d)) {
        parent = d
            .as_str()
            .and_then(drive_id)
            .ok_or_else(|| bad("Carpeta de destino no válida"))?;
    }

    let level = match b.get("level").and_then(Value::as_str) {
        Some(l @ ("low" | "balanced" | "high")) => l.to_string(),
        _ => "balanced".to_string(),
    };
    let mut opts = Opts { level, ..Opts::default() };
    let int = |k: &str| b.get(k).map_or(0, crate::infra::util::php_int);
    let mut to = ext.clone();
    let mut method: Option<&'static str> = None;
    let unsupported = |m: &str| err(400, json!({ "error": m, "code": "unsupported" }));

    if op == "convert" {
        to = b.get("target").and_then(Value::as_str).unwrap_or("").to_lowercase();
        if !info.convert.contains(&to) {
            return Err(unsupported("Esa conversión no está disponible en este servidor."));
        }
    } else if op == "compress" {
        method = info.compress;
        match method {
            None => {
                return Err(unsupported(
                    "Este tipo de archivo no se puede comprimir en este servidor.",
                ))
            }
            Some("zip") => to = "zip".to_string(),
            Some(_) => {}
        }
    } else {
        method = info.resize;
        match method {
            None => {
                return Err(unsupported(
                    "La resolución de este tipo de archivo no se puede reducir.",
                ))
            }
            Some("image") => {
                let (scale, max_side, width) = (int("scale"), int("maxSide"), int("width"));
                if (5..=95).contains(&scale) {
                    opts.scale = Some(scale);
                } else if (16..=16000).contains(&width) {
                    opts.width = Some(width);
                } else if (16..=16000).contains(&max_side) {
                    opts.max_side = Some(max_side);
                } else {
                    return Err(bad("Indica un porcentaje (5–95) o un tamaño en píxeles."));
                }
            }
            Some("audio") => {
                let k = int("kbps");
                if !(32..=320).contains(&k) {
                    return Err(bad("Indica un bitrate entre 32 y 320 kbps."));
                }
                opts.kbps = Some(k);
            }
            Some(_) => {
                let h = int("height");
                if !(64..=4320).contains(&h) {
                    return Err(bad("Altura de vídeo no válida."));
                }
                opts.height = Some(h - h % 2); // H.264 necesita altura par
            }
        }
    }
    let method_s = method.unwrap_or("");

    // Motor
    let engine: Option<&str> = if op == "convert" {
        match kind {
            "gdoc" => Some("export"),
            "image" | "video" | "audio" => Some("ffmpeg"),
            "doc" => Some(if ["png", "jpg"].contains(&to.as_str()) { "doc2img" } else { "soffice" }),
            "pdf" => Some(if ["png", "jpg"].contains(&to.as_str()) { "pdfimg" } else { "pdftext" }),
            _ => None,
        }
    } else {
        match method_s {
            "image" | "video" | "audio" => Some("ffmpeg"),
            "pdf" => Some("pdfcompress"),
            "zip" => Some("zip"),
            _ => None,
        }
    };
    let Some(engine) = engine else {
        return Err(unsupported("Operación no disponible para este archivo."));
    };
    let exp = if native { export_mime(&ext, &to) } else { None };
    if engine == "export" && exp.is_none() {
        return Err(bad("Formato de exportación no válido"));
    }

    init_once().await;
    if registry().active_for(&user.id) >= MAX_JOBS_USER {
        return Err(err(
            429,
            json!({
                "error": format!("Ya hay {MAX_JOBS_USER} conversiones en curso. Espera a que terminen."),
                "code": "conv_busy"
            }),
        ));
    }

    let jid = random_hex(16);
    let dir = base_dir().join(&jid);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| AppError::Internal)?;
    let now = Instant::now();
    let src_name = safe_name(&name);
    let job = Arc::new(ConvJob {
        id: jid,
        user_id: user.id.clone(),
        dir,
        spec: Spec {
            op: op.clone(),
            engine: engine.to_string(),
            src_id: id,
            out_name: out_name(&name, &op, &to, &opts, method_s, en, keep_name),
            src_name,
            src_ext: ext,
            parent,
            out_ext: to,
            export_mime: exp.map(str::to_string),
            opts,
            expected_size: size,
            virt,
        },
        cancel: AtomicBool::new(false),
        state: Mutex::new(ConvState {
            phase: "download".to_string(),
            size,
            received: 0,
            proc_pct: 0.0,
            queued: false,
            error: None,
            code: None,
            note: None,
            result: None,
            up_sent: 0,
            up_total: 0,
            created: now,
            updated: now,
        }),
    });
    lock(&registry().jobs).insert(job.id.clone(), job.clone());
    tokio::spawn(run(state.clone(), job.clone()));
    Ok(json_ok(public(&job, 500)))
}

// ------------------------------------------------------------------ ejecución

enum Fail {
    Cancelled,
    Error(String, String), // mensaje, código
}

fn fail(msg: &str, code: &str) -> Fail {
    Fail::Error(msg.to_string(), code.to_string())
}

async fn run(state: AppState, job: Arc<ConvJob>) {
    match run_inner(&state, &job).await {
        Ok(()) => {}
        Err(Fail::Cancelled) => {
            let _ = tokio::fs::remove_dir_all(&job.dir).await;
        }
        Err(Fail::Error(msg, code)) => {
            job.with(|s| {
                s.phase = "error".to_string();
                s.error = Some(msg);
                s.code = Some(code);
            });
            wipe(&job.dir).await;
        }
    }
}

/// Libera disco en cuanto termina el trabajo.
async fn wipe(dir: &Path) {
    if let Ok(mut rd) = tokio::fs::read_dir(dir).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            let p = e.path();
            if p.is_dir() {
                let _ = tokio::fs::remove_dir_all(&p).await;
            } else {
                let _ = tokio::fs::remove_file(&p).await;
            }
        }
    }
}

async fn run_inner(state: &AppState, job: &ConvJob) -> Result<(), Fail> {
    download(state, job).await?;
    job.set_phase("process");
    process(job).await?;
    job.set_phase("upload");
    upload(state, job).await?;
    Ok(())
}

async fn token(state: &AppState, job: &ConvJob) -> Result<String, Fail> {
    match google::valid_access_token(state, &job.user_id).await {
        Ok(Some(t)) => Ok(t),
        Ok(None) => Err(fail(
            "Sin token de Google. Vuelve a iniciar sesión.",
            "token_missing",
        )),
        Err(_) => Err(fail("Error interno al convertir el archivo.", "conv_failed")),
    }
}

fn read_failed() -> Fail {
    fail("No se pudo leer el archivo. Revisa que la cuenta siga conectada.", "drive_read")
}

fn out_path(job: &ConvJob) -> PathBuf {
    job.dir.join(format!("out.{}", job.spec.out_ext))
}

// ------------------------------------------------------------------ fase 1: descarga

async fn download(state: &AppState, job: &ConvJob) -> Result<(), Fail> {
    let write_err = || fail("No se pudo escribir en el servidor.", "conv_failed");
    let mut src_id = job.spec.src_id.clone();
    let mut account_token = None;
    if job.spec.virt {
        match crate::files::drive::origin(state, &job.user_id, &job.spec.src_id).await.map_err(|_| read_failed())? {
            Some(crate::files::drive::Origin::Local(data)) => {
                if data.is_empty() {
                    return Err(fail("El archivo está vacío", "drive_read"));
                }
                tokio::fs::write(job.dir.join("in.bin"), &data).await.map_err(|_| write_err())?;
                let n = data.len() as i64;
                job.with(|s| {
                    s.size = n;
                    s.received = n;
                });
                return Ok(());
            }
            Some(crate::files::drive::Origin::Account(acc, rid)) => {
                account_token = Some(crate::files::drive::access(state, &acc).await.map_err(|_| read_failed())?);
                src_id = rid;
            }
            None => {}
        }
    }
    let own_account = account_token.is_none();
    let mut tok = match account_token {
        Some(t) => t,
        None => token(state, job).await?,
    };

    if job.spec.engine == "export" {
        let mime = job.spec.export_mime.clone().unwrap_or_default();
        let url = format!(
            "{DRIVE_FILES}/{}/export?mimeType={}",
            rawurlencode(&src_id),
            rawurlencode(&mime)
        );
        let mut status = 0u16;
        let mut bytes = None;
        for attempt in 0..2 {
            let resp = state
                .stream_http
                .get(&url)
                .bearer_auth(&tok)
                .timeout(Duration::from_secs(120))
                .send()
                .await;
            match resp {
                Ok(r) => {
                    status = r.status().as_u16();
                    if status == 200 {
                        bytes = r.bytes().await.ok();
                    }
                }
                Err(_) => status = 0,
            }
            if status == 401 && attempt == 0 && own_account {
                if let Ok(Some(t)) = google::refresh_access_token(state, &job.user_id, false).await {
                    tok = t;
                    continue;
                }
            }
            break;
        }
        let data = bytes.filter(|b| !b.is_empty());
        let Some(data) = data else {
            let msg = if status == 403 {
                "Drive no permite exportar este archivo (¿supera 10 MB o no tienes permiso?)."
            } else {
                "No se pudo exportar el archivo desde Drive."
            };
            return Err(fail(msg, "drive_export"));
        };
        tokio::fs::write(out_path(job), &data)
            .await
            .map_err(|_| write_err())?;
        let n = data.len() as i64;
        job.with(|s| {
            s.size = n;
            s.received = n;
        });
        return Ok(()); // el resultado ya es el archivo final: se salta el procesado
    }

    let size = job.spec.expected_size.max(0) as u64;
    let path = job.dir.join("in.bin");
    let mut file = tokio::fs::File::create(&path).await.map_err(|_| write_err())?;
    let url = format!("{DRIVE_FILES}/{}?alt=media", rawurlencode(&src_id));
    let mut received: u64 = 0;
    let mut fails = 0u32;
    while received < size {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        let resp = state
            .stream_http
            .get(&url)
            .bearer_auth(&tok)
            .header(reqwest::header::RANGE, format!("bytes={}-{}", received, size - 1))
            .timeout(Duration::from_secs(300))
            .send()
            .await;
        let mut problem = true;
        match resp {
            Ok(mut r) => {
                let st = r.status().as_u16();
                if st == 401 && own_account {
                    if let Ok(Some(t)) = google::refresh_access_token(state, &job.user_id, false).await {
                        tok = t;
                        continue;
                    }
                } else if st == 403 || st == 404 || st == 416 {
                    return Err(fail(
                        if st == 403 {
                            "Drive no permite descargar este archivo."
                        } else {
                            "El archivo cambió o ya no existe en Drive."
                        },
                        "drive_read",
                    ));
                } else if st == 206 || (st == 200 && received == 0) {
                    loop {
                        if job.cancelled() {
                            return Err(Fail::Cancelled);
                        }
                        match r.chunk().await {
                            Ok(Some(chunk)) => {
                                let take = (chunk.len() as u64).min(size - received) as usize;
                                file.write_all(&chunk[..take]).await.map_err(|_| write_err())?;
                                received += take as u64;
                                job.with(|s| s.received = received as i64);
                                if received >= size {
                                    break;
                                }
                            }
                            Ok(None) => break,
                            Err(_) => break,
                        }
                    }
                    if received >= size {
                        problem = false;
                    }
                }
            }
            Err(_) => {}
        }
        if problem {
            fails += 1;
            if fails > 5 {
                return Err(fail(
                    "No se pudo descargar el archivo desde Drive (red inestable).",
                    "drive_read",
                ));
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        } else {
            fails = 0;
        }
    }
    file.flush().await.map_err(|_| write_err())?;
    Ok(())
}

// ------------------------------------------------------------------ fase 2: procesado

fn s(v: &str) -> String {
    v.to_string()
}

fn ff_audio_args(to: &str, c: &Caps, comp: bool, lv: &str, kbps: i64) -> Option<Vec<String>> {
    if kbps > 0 {
        let b = format!("{kbps}k");
        return match to {
            "mp3" => c.has_enc("libmp3lame").then(|| vec![s("-c:a"), s("libmp3lame"), s("-b:a"), b]),
            "m4a" => Some(vec![s("-c:a"), s("aac"), s("-b:a"), b]),
            "ogg" => {
                if c.has_enc("libvorbis") {
                    Some(vec![s("-c:a"), s("libvorbis"), s("-b:a"), b])
                } else {
                    c.has_enc("libopus").then(|| vec![s("-c:a"), s("libopus"), s("-b:a"), b])
                }
            }
            _ => None,
        };
    }
    let br = match lv {
        "low" => "160k",
        "high" => "96k",
        _ => "128k",
    };
    match to {
        "mp3" => {
            if !c.has_enc("libmp3lame") {
                return None;
            }
            Some(if comp {
                vec![s("-c:a"), s("libmp3lame"), s("-b:a"), s(br)]
            } else {
                vec![s("-c:a"), s("libmp3lame"), s("-q:a"), s("2")]
            })
        }
        "wav" => Some(vec![s("-c:a"), s("pcm_s16le")]),
        "m4a" => Some(vec![s("-c:a"), s("aac"), s("-b:a"), s(if comp { br } else { "192k" })]),
        "ogg" => {
            if c.has_enc("libvorbis") {
                let q = if comp {
                    match lv {
                        "low" => "5",
                        "high" => "1",
                        _ => "3",
                    }
                } else {
                    "5"
                };
                Some(vec![s("-c:a"), s("libvorbis"), s("-q:a"), s(q)])
            } else if c.has_enc("libopus") {
                Some(vec![s("-c:a"), s("libopus"), s("-b:a"), s(if comp { br } else { "128k" })])
            } else {
                None
            }
        }
        "flac" => Some(vec![
            s("-c:a"),
            s("flac"),
            s("-compression_level"),
            s(if comp { "12" } else { "8" }),
        ]),
        _ => None,
    }
}

/// Argumentos de ffmpeg (port de `lp_conv_ffmpeg_args_build`). Las comas de los filtros van escapadas.
fn ffmpeg_args(job: &ConvJob, c: &Caps, src: &Path, out: &Path) -> Result<Vec<String>, String> {
    let ff = c.ffmpeg.as_ref().ok_or("ffmpeg no está instalado en el servidor.")?;
    let sp = &job.spec;
    let prog = job.dir.join("prog.txt");
    let mut a: Vec<String> = vec![
        ff.to_string_lossy().to_string(),
        s("-hide_banner"),
        s("-nostdin"),
        s("-y"),
        s("-progress"),
        prog.to_string_lossy().to_string(),
        s("-nostats"),
        s("-i"),
        src.to_string_lossy().to_string(),
    ];
    let outp = out.to_string_lossy().to_string();
    let threads = vec![s("-threads"), c.threads.to_string()];
    let to = sp.out_ext.as_str();
    let comp = sp.op == "compress";
    let lv = sp.opts.level.as_str();
    let kind = kind_of(&sp.src_ext);

    if AUD.contains(&to) {
        let ac = ff_audio_args(to, c, comp, lv, sp.opts.kbps.unwrap_or(0)).ok_or_else(|| {
            format!(
                "El ffmpeg del servidor no incluye el codificador de audio para {}.",
                to.to_uppercase()
            )
        })?;
        a.push(s("-vn"));
        a.extend(ac);
        a.extend(threads);
        a.push(outp);
        return Ok(a);
    }
    if to == "gif" {
        a.extend(strs(&[
            "-t",
            "15",
            "-vf",
            "fps=12,scale=min(480\\,iw):-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
            "-loop",
            "0",
        ]));
        a.push(outp);
        return Ok(a);
    }
    if kind == "image" {
        // convertir, comprimir o reducir una imagen: un solo fotograma
        a.extend(strs(&["-frames:v", "1"]));
        let mut vf: Vec<String> = Vec::new();
        if sp.op == "resize" {
            if let Some(p) = sp.opts.scale {
                vf.push(format!("scale=trunc(iw*{p}/100):-1"));
            } else if let Some(w) = sp.opts.width {
                vf.push(format!("scale=min({w}\\,iw):-1"));
            } else if let Some(m) = sp.opts.max_side {
                vf.push(format!(
                    "scale=if(gt(iw\\,ih)\\,min({m}\\,iw)\\,-1):if(gt(iw\\,ih)\\,-1\\,min({m}\\,ih))"
                ));
            }
        }
        let high_png = comp && to == "png" && lv == "high";
        if high_png {
            vf.push(s("split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse"));
        }
        if !vf.is_empty() {
            a.push(s("-vf"));
            a.push(vf.join(","));
        }
        match to {
            "jpg" | "jpeg" => {
                let q = if comp {
                    match lv {
                        "low" => "3",
                        "high" => "10",
                        _ => "6",
                    }
                } else if sp.op == "resize" {
                    "3"
                } else {
                    "2"
                };
                a.extend(strs(&["-q:v", q]));
            }
            "webp" => {
                let q = if comp {
                    match lv {
                        "low" => "85",
                        "high" => "55",
                        _ => "72",
                    }
                } else {
                    "85"
                };
                a.extend(strs(&["-c:v", "libwebp", "-quality", q]));
            }
            "png" => a.extend(strs(&["-compression_level", "9"])),
            _ => {}
        }
        a.push(outp);
        return Ok(a);
    }

    // Vídeo
    let pick = |low: &'static str, balanced: &'static str, high: &'static str| -> &'static str {
        match lv {
            "low" => low,
            "high" => high,
            _ => balanced,
        }
    };
    let crf = if comp { pick("24", "28", "32") } else { "23" };
    let vp9 = if comp { pick("33", "37", "41") } else { "32" };
    let q4 = if comp { pick("4", "7", "11") } else { "4" };
    let abr = if comp { pick("160k", "128k", "96k") } else { "160k" };
    let mut vf: Vec<String> = Vec::new();
    if sp.op == "resize" {
        vf.push(format!("scale=-2:min({}\\,ih)", sp.opts.height.unwrap_or(720))); // nunca amplía
    }
    let mut v: Vec<String> = Vec::new();
    let au: Vec<String>;
    let mut suffix: Vec<String> = Vec::new();
    match to {
        "mp4" | "mov" | "mkv" => {
            if c.has_enc("libx264") {
                vf.push(s("pad=ceil(iw/2)*2:ceil(ih/2)*2")); // x264 exige dimensiones pares
                v = strs(&["-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p"]);
            } else {
                v = strs(&["-c:v", "mpeg4", "-q:v", q4]);
            }
            au = strs(&["-c:a", "aac", "-b:a", abr]);
            if to != "mkv" {
                suffix = strs(&["-movflags", "+faststart"]);
            }
        }
        "webm" => {
            if c.has_enc("libvpx-vp9") {
                v = strs(&[
                    "-c:v", "libvpx-vp9", "-crf", vp9, "-b:v", "0", "-deadline", "realtime", "-cpu-used",
                    "5", "-row-mt", "1", "-pix_fmt", "yuv420p",
                ]);
            } else if c.has_enc("libvpx") {
                v = strs(&["-c:v", "libvpx", "-crf", "12", "-b:v", "2M", "-pix_fmt", "yuv420p"]);
            } else {
                return Err(s("El ffmpeg del servidor no incluye el codificador WebM (libvpx)."));
            }
            au = if c.has_enc("libopus") {
                strs(&["-c:a", "libopus", "-b:a", "128k"])
            } else if c.has_enc("libvorbis") {
                strs(&["-c:a", "libvorbis", "-q:a", "4"])
            } else {
                return Err(s("El ffmpeg del servidor no incluye un codificador de audio para WebM."));
            };
        }
        "avi" => {
            v = strs(&["-c:v", "mpeg4", "-q:v", q4]);
            au = if c.has_enc("libmp3lame") {
                strs(&["-c:a", "libmp3lame", "-q:a", "4"])
            } else {
                strs(&["-c:a", "ac3", "-b:a", "192k"])
            };
        }
        _ => return Err(s("Formato de vídeo no soportado.")),
    }
    a.extend(strs(&["-map", "0:v:0", "-map", "0:a:0?", "-max_muxing_queue_size", "1024"]));
    if !vf.is_empty() {
        a.push(s("-vf"));
        a.push(vf.join(","));
    }
    a.extend(v);
    a.extend(au);
    a.extend(suffix);
    a.extend(threads);
    a.push(outp);
    Ok(a)
}

/// Explica un fallo de un programa externo a partir de su registro (`lp_conv_explain_log`).
async fn explain_log(dir: &Path, code: i32) -> String {
    let path = dir.join("proc.log");
    let log = match tokio::fs::File::open(&path).await {
        Ok(mut f) => {
            let len = f.metadata().await.map(|m| m.len()).unwrap_or(0);
            let _ = f.seek(std::io::SeekFrom::Start(len.saturating_sub(4096))).await;
            let mut buf = Vec::new();
            let _ = f.read_to_end(&mut buf).await;
            String::from_utf8_lossy(&buf).to_string()
        }
        Err(_) => String::new(),
    };
    let low = log.to_lowercase();
    let last: String = log
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .last()
        .unwrap_or("")
        .replace(dir.to_string_lossy().as_ref(), "")
        .chars()
        .take(160)
        .collect();
    let detail = if last.is_empty() { String::new() } else { format!(" [{last}]") };
    let code_txt = if code != 0 { format!(" (código {code})") } else { String::new() };

    for needle in [
        "resource temporarily unavailable",
        "cannot allocate memory",
        "pthread_create",
        "out of memory",
        "failed to allocate",
        "cannot start thread",
        "error creating thread",
    ] {
        if low.contains(needle) {
            return format!("El servidor no dejó a ffmpeg usar los recursos necesarios (memoria o hilos){code_txt}. Prueba con un archivo más corto o más pequeño.{detail}");
        }
    }
    if [137, 143, 139, 134, 132].contains(&code) {
        return format!("El sistema detuvo el programa de conversión{code_txt}: casi seguro es el límite de memoria o de CPU. Prueba con un archivo más corto o más pequeño.{detail}");
    }
    let map = [
        ("does not contain any stream", "El archivo no tiene la pista necesaria (por ejemplo, un vídeo sin audio)."),
        ("matches no streams", "El archivo no tiene la pista necesaria (por ejemplo, un vídeo sin audio)."),
        ("invalid data found", "El archivo está dañado o su formato no se reconoce."),
        ("moov atom not found", "El vídeo está incompleto o dañado (falta su índice)."),
        ("unknown encoder", "El ffmpeg del servidor no incluye el codificador necesario."),
        ("encoder not found", "El ffmpeg del servidor no incluye el codificador necesario."),
        ("no space left", "No hay espacio en disco en el servidor."),
    ];
    for (needle, msg) in map {
        if low.contains(needle) {
            return format!("{msg}{detail}");
        }
    }
    if low.contains("incorrect password") {
        return s("El PDF está protegido con contraseña.");
    }
    if !last.is_empty() {
        return format!("Error de conversión{code_txt}: {last}");
    }
    format!("La conversión falló{code_txt} sin ningún mensaje: suele indicar que el sistema cortó el proceso (memoria o CPU).")
}

/// Ejecuta un programa externo sin shell, con límite de procesos en paralelo, de tiempo y cancelable.
async fn run_tool(
    job: &ConvJob,
    c: &Caps,
    argv: Vec<String>,
    env: &[(&str, String)],
    ok_codes: &[i32],
    track_ffmpeg: bool,
) -> Result<(), Fail> {
    // Cola global: como mucho `max_parallel` programas a la vez
    let sem = semaphore(c.max_parallel);
    let permit = loop {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        match tokio::time::timeout(Duration::from_millis(500), sem.acquire()).await {
            Ok(Ok(p)) => break p,
            Ok(Err(_)) => return Err(fail("Error interno al convertir el archivo.", "conv_failed")),
            Err(_) => job.with(|st| st.queued = true),
        }
    };
    job.with(|st| st.queued = false);

    let log_path = job.dir.join("proc.log");
    let log = std::fs::File::create(&log_path)
        .map_err(|_| fail("No se pudo escribir en el servidor.", "conv_failed"))?;
    let log2 = log
        .try_clone()
        .map_err(|_| fail("No se pudo escribir en el servidor.", "conv_failed"))?;
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..])
        .current_dir(&job.dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log2))
        .kill_on_drop(true);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().map_err(|_| {
        fail(
            "El servidor no pudo ejecutar el programa de conversión (¿está instalado?).",
            "no_exec",
        )
    })?;

    let started = Instant::now();
    let mut duration = 0f64;
    let code = loop {
        if job.cancelled() {
            let _ = child.kill().await;
            return Err(Fail::Cancelled);
        }
        match child.try_wait() {
            Ok(Some(st)) => break st.code().unwrap_or(137),
            Ok(None) => {}
            Err(_) => {
                return Err(fail("El proceso de conversión se detuvo inesperadamente.", "proc_died"))
            }
        }
        if started.elapsed() > PROC_TIMEOUT {
            let _ = child.kill().await;
            return Err(fail(
                "La conversión superó el tiempo máximo y se canceló.",
                "timeout",
            ));
        }
        if track_ffmpeg {
            if duration <= 0.0 {
                duration = read_duration(&log_path).await;
            }
            if duration > 0.0 {
                if let Some(us) = read_progress_us(&job.dir.join("prog.txt")).await {
                    let pct = (us as f64 / 1e6 / duration).clamp(0.0, 0.99);
                    job.with(|st| st.proc_pct = pct);
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    drop(permit);
    if !ok_codes.contains(&code) {
        return Err(Fail::Error(explain_log(&job.dir, code).await, s("conv_failed")));
    }
    Ok(())
}

/// `Duration: HH:MM:SS.xx` de la cabecera que imprime ffmpeg.
async fn read_duration(log: &Path) -> f64 {
    let Ok(text) = tokio::fs::read(log).await else {
        return 0.0;
    };
    let text = String::from_utf8_lossy(&text[..text.len().min(16_384)]).to_string();
    let Some(i) = text.find("Duration:") else {
        return 0.0;
    };
    let part = text[i + 9..].trim_start();
    let hms: String = part.chars().take_while(|ch| ch.is_ascii_digit() || *ch == ':' || *ch == '.').collect();
    let mut it = hms.split(':');
    match (it.next(), it.next(), it.next()) {
        (Some(h), Some(m), Some(sec)) => {
            h.parse::<f64>().unwrap_or(0.0) * 3600.0
                + m.parse::<f64>().unwrap_or(0.0) * 60.0
                + sec.parse::<f64>().unwrap_or(0.0)
        }
        _ => 0.0,
    }
}

/// Último `out_time_us` / `out_time_ms` (ambos en microsegundos) del fichero de progreso.
async fn read_progress_us(path: &Path) -> Option<i64> {
    let data = tokio::fs::read(path).await.ok()?;
    let text = String::from_utf8_lossy(&data[data.len().saturating_sub(2048)..]).to_string();
    text.lines()
        .rev()
        .find_map(|l| {
            l.strip_prefix("out_time_us=")
                .or_else(|| l.strip_prefix("out_time_ms="))
                .and_then(|v| v.trim().parse::<i64>().ok())
        })
}

async fn read_bitrate_kbps(log: &Path) -> i64 {
    let Ok(data) = tokio::fs::read(log).await else {
        return 0;
    };
    let text = String::from_utf8_lossy(&data[..data.len().min(16_384)]).to_string();
    text.lines()
        .find(|l| l.contains("Duration:") && l.contains("bitrate:"))
        .and_then(|l| l.split("bitrate:").nth(1))
        .and_then(|r| r.trim().split_whitespace().next().and_then(|n| n.parse::<i64>().ok()))
        .unwrap_or(0)
}

fn file_len(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn zip_deflate(src: &Path, out: &Path, name: &str) -> Result<(), String> {
    let f = std::fs::File::create(out).map_err(|_| s("No se pudo crear el ZIP."))?;
    let mut zw = zip::ZipWriter::new(f);
    let opts = zip::write::FileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(9));
    zw.start_file(segment(name), opts)
        .map_err(|_| s("No se pudo crear el ZIP."))?;
    let mut input = std::fs::File::open(src).map_err(|_| s("No se pudo leer el archivo."))?;
    std::io::copy(&mut input, &mut zw).map_err(|_| s("No se pudo escribir el ZIP."))?;
    zw.finish().map_err(|_| s("No se pudo escribir el ZIP."))?;
    Ok(())
}

fn pdf_image_argv(c: &Caps, pdf: &Path, to: &str, dir: &Path, out: &Path) -> Option<Vec<String>> {
    let p = |x: &Path| x.to_string_lossy().to_string();
    if let Some(bin) = &c.pdftoppm {
        return Some(vec![
            p(bin),
            s("-f"),
            s("1"),
            s("-l"),
            s("1"),
            s("-r"),
            s("150"),
            s("-singlefile"),
            s(if to == "png" { "-png" } else { "-jpeg" }),
            p(pdf),
            p(&dir.join("out")),
        ]);
    }
    let gs = c.gs.as_ref()?;
    Some(vec![
        p(gs),
        s("-q"),
        s("-dNOPAUSE"),
        s("-dBATCH"),
        s("-dSAFER"),
        s("-dFirstPage=1"),
        s("-dLastPage=1"),
        s("-r150"),
        s(if to == "png" { "-sDEVICE=png16m" } else { "-sDEVICE=jpeg" }),
        s("-dJPEGQ=90"),
        format!("-sOutputFile={}", p(out)),
        p(pdf),
    ])
}

fn esc_html(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn text_to_html(text: &str, title: &str) -> String {
    let mut body = String::new();
    for para in text.replace("\r\n", "\n").split("\n\n") {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        body.push_str("<p>");
        body.push_str(&esc_html(p).replace('\n', "<br>\n"));
        body.push_str("</p>\n");
    }
    format!(
        "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><title>{}</title></head>\n<body>\n{body}</body></html>\n",
        esc_html(title)
    )
}

fn no_gain_check(job: &ConvJob, in_size: u64, out_size: u64) -> Result<(), Fail> {
    if job.spec.op == "compress" && job.spec.engine != "zip" && in_size > 0 && (out_size as f64) >= in_size as f64 * 0.97 {
        return Err(fail(
            "No se pudo reducir el tamaño: el archivo ya está muy optimizado.",
            "no_gain",
        ));
    }
    Ok(())
}

async fn process(job: &ConvJob) -> Result<(), Fail> {
    let c = caps().await;
    let sp = &job.spec;
    let src = job.dir.join("in.bin");
    let out = out_path(job);
    let p = |x: &Path| x.to_string_lossy().to_string();
    let title = match sp.src_name.rsplit_once('.') {
        Some((b, _)) if !b.is_empty() => b.to_string(),
        _ => sp.src_name.clone(),
    };
    let in_size = file_len(&src);

    match sp.engine.as_str() {
        "export" => return Ok(()), // la exportación de Drive ya dejó el archivo final
        "zip" => {
            let (s2, o2, n2) = (src.clone(), out.clone(), sp.src_name.clone());
            tokio::task::spawn_blocking(move || zip_deflate(&s2, &o2, &n2))
                .await
                .map_err(|_| fail("Error interno al convertir el archivo.", "conv_failed"))?
                .map_err(|m| fail(&m, "conv_failed"))?;
        }
        "ffmpeg" => {
            let argv = ffmpeg_args(job, c, &src, &out).map_err(|m| Fail::Error(m, s("no_encoder")))?;
            run_tool(job, c, argv, &[], &[0], true).await?;
            if sp.op == "resize" && sp.opts.kbps.is_some() {
                let br = read_bitrate_kbps(&job.dir.join("proc.log")).await;
                let k = sp.opts.kbps.unwrap_or(0);
                if br > 0 && k >= br {
                    return Err(Fail::Error(
                        format!("El audio ya tiene {br} kbps; no se puede subir la calidad."),
                        s("no_gain"),
                    ));
                }
            }
        }
        "soffice" => {
            let bin = c.soffice.as_ref().ok_or_else(|| fail("LibreOffice no está instalado en el servidor.", "no_exec"))?;
            let inp = job.dir.join(format!("in.{}", sp.src_ext)); // LibreOffice decide el filtro por la extensión
            tokio::fs::rename(&src, &inp)
                .await
                .map_err(|_| fail("No se pudo preparar el documento.", "conv_failed"))?;
            let target = match sp.out_ext.as_str() {
                "txt" => "txt:Text",
                other => other,
            };
            let argv = vec![
                p(bin),
                format!("-env:UserInstallation=file://{}/lo", p(&job.dir).replace('\\', "/")),
                s("--headless"),
                s("--norestore"),
                s("--nolockcheck"),
                s("--convert-to"),
                s(target),
                s("--outdir"),
                p(&job.dir),
                p(&inp),
            ];
            run_tool(job, c, argv, &[("HOME", p(&job.dir))], &[0], false).await?;
            let produced = job.dir.join(format!("in.{}", sp.out_ext));
            if !produced.is_file() || tokio::fs::rename(&produced, &out).await.is_err() {
                return Err(fail("LibreOffice no generó el archivo.", "conv_failed"));
            }
        }
        "pdftext" => {
            let bin = c.pdftotext.as_ref().ok_or_else(|| fail("pdftotext no está instalado en el servidor.", "no_exec"))?;
            let raw = job.dir.join("raw.txt");
            let argv = vec![p(bin), s("-enc"), s("UTF-8"), s("-nopgbrk"), p(&src), p(&raw)];
            run_tool(job, c, argv, &[], &[0], false).await?;
            if !raw.is_file() {
                return Err(fail("No se pudo extraer el texto del PDF.", "conv_failed"));
            }
            if file_len(&raw) < 2 {
                return Err(fail(
                    "El PDF no contiene texto seleccionable (¿es un escaneo?).",
                    "no_text",
                ));
            }
            if sp.out_ext == "txt" {
                tokio::fs::rename(&raw, &out)
                    .await
                    .map_err(|_| fail("No se pudo guardar el texto.", "conv_failed"))?;
            } else {
                let text = tokio::fs::read_to_string(&raw).await.unwrap_or_default();
                tokio::fs::write(&out, text_to_html(&text, &title))
                    .await
                    .map_err(|_| fail("No se pudo guardar el resultado.", "conv_failed"))?;
                job.with(|st| st.note = Some(s("pdf_text_only")));
            }
        }
        "pdfimg" => {
            job.with(|st| st.note = Some(s("pdf_first_page")));
            let argv = pdf_image_argv(c, &src, &sp.out_ext, &job.dir, &out)
                .ok_or_else(|| fail("No hay pdftoppm ni ghostscript instalados.", "no_exec"))?;
            run_tool(job, c, argv, &[], &[0], false).await?;
        }
        "doc2img" => {
            // documento → PDF (LibreOffice) → primera página como imagen
            let bin = c.soffice.as_ref().ok_or_else(|| fail("LibreOffice no está instalado en el servidor.", "no_exec"))?;
            let inp = job.dir.join(format!("in.{}", sp.src_ext));
            tokio::fs::rename(&src, &inp)
                .await
                .map_err(|_| fail("No se pudo preparar el documento.", "conv_failed"))?;
            let argv = vec![
                p(bin),
                format!("-env:UserInstallation=file://{}/lo", p(&job.dir).replace('\\', "/")),
                s("--headless"),
                s("--norestore"),
                s("--nolockcheck"),
                s("--convert-to"),
                s("pdf"),
                s("--outdir"),
                p(&job.dir),
                p(&inp),
            ];
            run_tool(job, c, argv, &[("HOME", p(&job.dir))], &[0], false).await?;
            let mid = job.dir.join("in.pdf");
            if !mid.is_file() {
                return Err(fail("LibreOffice no generó el PDF.", "conv_failed"));
            }
            job.with(|st| st.note = Some(s("doc_first_page")));
            let argv = pdf_image_argv(c, &mid, &sp.out_ext, &job.dir, &out)
                .ok_or_else(|| fail("No hay pdftoppm ni ghostscript instalados.", "no_exec"))?;
            run_tool(job, c, argv, &[], &[0], false).await?;
        }
        "pdfcompress" => {
            let lv = sp.opts.level.as_str();
            let use_qpdf = c.qpdf.is_some() && (lv == "low" || c.gs.is_none());
            if use_qpdf {
                let bin = c.qpdf.as_ref().map(|b| p(b)).unwrap_or_default();
                let argv = vec![
                    bin,
                    s("--object-streams=generate"),
                    s("--recompress-flate"),
                    s("--compression-level=9"),
                    p(&src),
                    p(&out),
                ];
                run_tool(job, c, argv, &[], &[0, 3], false).await?; // qpdf devuelve 3 con avisos
            } else {
                let bin = c.gs.as_ref().map(|b| p(b)).ok_or_else(|| fail("No hay qpdf ni ghostscript instalados.", "no_exec"))?;
                let preset = if lv == "high" { "/ebook" } else { "/printer" };
                let argv = vec![
                    bin,
                    s("-q"),
                    s("-dNOPAUSE"),
                    s("-dBATCH"),
                    s("-dSAFER"),
                    s("-sDEVICE=pdfwrite"),
                    s("-dCompatibilityLevel=1.5"),
                    format!("-dPDFSETTINGS={preset}"),
                    format!("-sOutputFile={}", p(&out)),
                    p(&src),
                ];
                run_tool(job, c, argv, &[], &[0], false).await?;
            }
        }
        _ => return Err(fail("Motor de conversión desconocido.", "conv_failed")),
    }

    let out_size = file_len(&out);
    if out_size == 0 {
        return Err(fail(
            "La conversión no produjo ningún archivo.",
            "conv_failed",
        ));
    }
    no_gain_check(job, in_size, out_size)?;
    let _ = tokio::fs::remove_file(&src).await;
    Ok(())
}

// ------------------------------------------------------------------ fase 3: subida a Drive

/// Subida reanudable: se reintenta desde donde Drive dice que llegó.
async fn upload(state: &AppState, job: &ConvJob) -> Result<(), Fail> {
    let path = out_path(job);
    let total = file_len(&path);
    if total == 0 {
        return Err(fail("El resultado está vacío.", "conv_failed"));
    }
    job.with(|st| {
        st.up_total = total;
        st.up_sent = 0;
    });
    let mime = mime_of(&job.spec.out_ext);
    let drive_write = |m: &str| fail(m, "drive_write");
    let mut parent = job.spec.parent.clone();
    let mut account: Option<(String, bool)> = None;
    let mut account_token = None;
    if job.spec.virt {
        let dest = crate::files::drive::destination(state, &job.user_id, &job.spec.parent, mime, total as i64)
            .await
            .map_err(|_| drive_write("No hay sitio o una cuenta necesita volver a conectarse."))?;
        match dest {
            crate::files::drive::Dest::Local => {
                let data = tokio::fs::read(&path).await.map_err(|_| fail("No se pudo leer el resultado.", "conv_failed"))?;
                let id = crate::files::drive::save_local(state, &job.user_id, &job.spec.parent, &job.spec.out_name, mime, data)
                    .await
                    .map_err(|e| match e {
                        AppError::BadRequest(m) => drive_write(&m),
                        _ => drive_write("No se pudo guardar el resultado."),
                    })?;
                return finish(state, job, &id, &job.spec.out_name, mime, total).await;
            }
            crate::files::drive::Dest::Account { acc, folder, managed } => {
                account_token = Some(crate::files::drive::access(state, &acc).await.map_err(|_| drive_write("Vuelve a conectar la cuenta de Drive."))?);
                parent = folder;
                account = Some((acc, managed));
            }
        }
    }
    let own_account = account_token.is_none();
    let mut tok = match account_token {
        Some(t) => t,
        None => token(state, job).await?,
    };

    let file_json: Value = if total == 0 {
        Value::Null
    } else {
        // 1. sesión de subida
        let meta = json!({ "name": job.spec.out_name, "parents": [parent] });
        let init_url = format!(
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields={}",
            rawurlencode("id,name,mimeType,size,modifiedTime")
        );
        let mut location: Option<String> = None;
        let mut last_body = String::new();
        let mut last_code = 0u16;
        for attempt in 0..2 {
            let resp = state
                .http
                .post(&init_url)
                .bearer_auth(&tok)
                .header("X-Upload-Content-Type", mime)
                .header("X-Upload-Content-Length", total.to_string())
                .header(reqwest::header::CONTENT_TYPE, "application/json; charset=UTF-8")
                .body(meta.to_string())
                .send()
                .await;
            match resp {
                Ok(r) => {
                    last_code = r.status().as_u16();
                    if last_code == 401 && attempt == 0 && own_account {
                        if let Ok(Some(t)) = google::refresh_access_token(state, &job.user_id, false).await {
                            tok = t;
                            continue;
                        }
                    }
                    if r.status().is_success() {
                        location = r
                            .headers()
                            .get(reqwest::header::LOCATION)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                    } else {
                        last_body = r.text().await.unwrap_or_default();
                    }
                    break;
                }
                Err(_) => break,
            }
        }
        let Some(location) = location.filter(|l| l.starts_with("https://www.googleapis.com/")) else {
            let msg = if last_code == 403 {
                s("No tienes permiso para crear archivos en esta carpeta de Drive.")
            } else {
                drive_error(&last_body, "No se pudo guardar el resultado en Drive.")
            };
            return Err(drive_write(&msg));
        };

        // 2. envío (con reanudación si se corta)
        let mut sent: u64 = 0;
        let mut fails = 0u32;
        let mut done: Option<Value> = None;
        while done.is_none() {
            if job.cancelled() {
                return Err(Fail::Cancelled);
            }
            let mut file = tokio::fs::File::open(&path)
                .await
                .map_err(|_| fail("No se pudo leer el resultado.", "conv_failed"))?;
            file.seek(std::io::SeekFrom::Start(sent))
                .await
                .map_err(|_| fail("No se pudo leer el resultado.", "conv_failed"))?;
            let resp = state
                .stream_http
                .put(&location)
                .bearer_auth(&tok)
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .header(reqwest::header::CONTENT_LENGTH, total - sent)
                .header(
                    reqwest::header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", sent, total - 1, total),
                )
                .timeout(Duration::from_secs(900))
                .body(reqwest::Body::from(file))
                .send()
                .await;
            match resp {
                Ok(r) if r.status().as_u16() == 200 || r.status().as_u16() == 201 => {
                    let v: Value = r.json().await.unwrap_or(Value::Null);
                    if v.get("id").is_some() {
                        done = Some(v);
                        break;
                    }
                    return Err(drive_write("Drive rechazó la subida del resultado."));
                }
                Ok(r) if r.status().as_u16() < 500 && r.status().as_u16() != 429 && r.status().as_u16() != 308 => {
                    let body = r.text().await.unwrap_or_default();
                    return Err(drive_write(&drive_error(
                        &body,
                        "Drive rechazó la subida del resultado.",
                    )));
                }
                _ => {}
            }
            // Corte o error temporal: se pregunta a Drive cuánto recibió
            fails += 1;
            if fails > 5 {
                return Err(drive_write("Drive rechazó la subida del resultado."));
            }
            tokio::time::sleep(Duration::from_millis(500 * u64::from(fails))).await;
            let st = state
                .http
                .put(&location)
                .bearer_auth(&tok)
                .header(reqwest::header::CONTENT_RANGE, format!("bytes */{total}"))
                .header(reqwest::header::CONTENT_LENGTH, 0)
                .send()
                .await;
            if let Ok(r) = st {
                let code = r.status().as_u16();
                if code == 200 || code == 201 {
                    let v: Value = r.json().await.unwrap_or(Value::Null);
                    if v.get("id").is_some() {
                        done = Some(v);
                        break;
                    }
                } else if code == 308 {
                    sent = r
                        .headers()
                        .get(reqwest::header::RANGE)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.rsplit('-').next())
                        .and_then(|n| n.parse::<u64>().ok())
                        .map_or(0, |n| n + 1);
                    job.with(|st| st.up_sent = sent);
                }
            }
        }
        done.unwrap_or(Value::Null)
    };

    let fid = file_json
        .get("id")
        .and_then(Value::as_str)
        .and_then(drive_id)
        .ok_or_else(|| drive_write("Drive rechazó la subida del resultado."))?;
    let name = file_json.get("name").and_then(Value::as_str).unwrap_or(&job.spec.out_name);
    let out_mime = file_json.get("mimeType").and_then(Value::as_str).unwrap_or(mime);
    let fid = match account {
        Some((acc, managed)) => crate::files::drive::register(state, &job.user_id, &job.spec.parent, name, out_mime, total as i64, &acc, &fid, managed)
            .await
            .map_err(|_| drive_write("El resultado se subió, pero no se pudo registrar."))?,
        None => fid,
    };
    finish(state, job, &fid, name, out_mime, total).await
}

/// Publica el resultado y libera el disco.
async fn finish(state: &AppState, job: &ConvJob, id: &str, name: &str, mime: &str, total: u64) -> Result<(), Fail> {
    let result = json!({
        "id": id,
        "name": name,
        "mime": mime,
        "size": total as i64,
        "parentId": job.spec.parent,
    });
    job.with(|st| {
        st.up_sent = total;
        st.result = Some(result);
        st.phase = "done".to_string();
    });
    wipe(&job.dir).await;
    // Los tamaños de carpeta en caché ya no valen
    let _ = sqlx::query("DELETE FROM folder_size_cache WHERE user_id = $1::uuid")
        .bind(job.user_id.as_str())
        .execute(&state.pool)
        .await;
    Ok(())
}

// ------------------------------------------------------------------ dimensiones, lotes y destino

/// GET `drive/convert/probe`: ancho/alto del original (los calcula Drive; imágenes y vídeos).
async fn probe(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let id = need_id(ctx.query.get("id").map(String::as_str))?;
    let fields = "id,name,mimeType,size,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height,durationMillis)";
    let m = meta_of(state, user, &id, fields).await?;
    if !m.is_object() {
        return Err(err(502, json!({ "error": "Respuesta de Drive no válida" })));
    }
    let ext = ext_of(
        m.get("name").and_then(Value::as_str).unwrap_or(""),
        m.get("mimeType").and_then(Value::as_str).unwrap_or(""),
    );
    let kind = kind_of(&ext);
    let num = |v: Option<&Value>| v.and_then(Value::as_i64);
    let (mut w, mut h, mut dur) = (None, None, None);
    if let Some(im) = m.get("imageMediaMetadata") {
        w = num(im.get("width"));
        h = num(im.get("height"));
        let rot = num(im.get("rotation")).unwrap_or(0);
        if rot == 1 || rot == 3 {
            std::mem::swap(&mut w, &mut h); // girada 90°/270°: lo que se ve es ancho↔alto
        }
    } else if let Some(vm) = m.get("videoMediaMetadata") {
        w = num(vm.get("width"));
        h = num(vm.get("height"));
        dur = num(vm.get("durationMillis"));
    }
    if matches!((w, h), (Some(a), Some(b)) if a < 1 || b < 1) {
        w = None;
        h = None;
    }
    Ok(json_ok(json!({
        "ok": true, "kind": kind, "ext": ext, "width": w, "height": h, "durationMs": dur
    })))
}

/// POST `drive/convert/plan`: expande la selección (carpetas hasta 6 niveles, 300 archivos, 20 s).
async fn plan(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let sel: Vec<Value> = b
        .get("items")
        .and_then(Value::as_array)
        .map(|a| a.iter().take(200).cloned().collect())
        .unwrap_or_default();
    let max_files = 300usize;
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut files: Vec<Value> = Vec::new();
    let mut queue: std::collections::VecDeque<(String, Vec<String>, u32)> = Default::default();
    for it in &sel {
        if !it.is_object() {
            continue;
        }
        let Some(id) = it.get("id").and_then(Value::as_str).and_then(drive_id) else {
            continue;
        };
        let name = safe_name(it.get("name").and_then(Value::as_str).unwrap_or("archivo"));
        if it.get("folder").is_some_and(php_bool) {
            queue.push_back((id, vec![name], 1));
        } else {
            files.push(json!({
                "id": id,
                "name": name,
                "mime": it.get("mime").and_then(Value::as_str).unwrap_or(""),
                "size": it.get("size").map_or(0, crate::infra::util::php_int),
                "path": Vec::<String>::new(),
            }));
        }
    }
    let mut truncated = false;
    let virt = crate::files::drive::is_virtual(state, &user.id).await?;
    while let Some((fid, path, depth)) = queue.pop_front() {
        if Instant::now() > deadline || files.len() >= max_files {
            truncated = true;
            break;
        }
        let mut page = String::new();
        loop {
            let mut params: Vec<(&str, String)> = vec![
                ("q", format!("'{fid}' in parents and trashed = false")),
                ("pageSize", "200".to_string()),
                ("orderBy", "name".to_string()),
                ("fields", "nextPageToken,files(id,name,mimeType,size)".to_string()),
            ];
            if !page.is_empty() {
                params.push(("pageToken", page.clone()));
            }
            let d: Value = if virt {
                json!({ "files": crate::files::drive::list_folder(state, &user.id, &fid).await? })
            } else {
                let url = reqwest::Url::parse_with_params(DRIVE_FILES, &params)
                    .map(|u| u.to_string())
                    .map_err(|_| AppError::Internal)?;
                let (code, raw) = drive_get(state, user, &url).await?;
                if code >= 400 {
                    return Err(err(
                        if code >= 500 { 502 } else { 400 },
                        json!({ "error": drive_error(&raw, "No se pudo leer una carpeta de Drive"), "code": "drive_read" }),
                    ));
                }
                serde_json::from_str(&raw).unwrap_or(Value::Null)
            };
            for f in d.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
                let Some(fid2) = f.get("id").and_then(Value::as_str).and_then(drive_id) else {
                    continue;
                };
                let mime = f.get("mimeType").and_then(Value::as_str).unwrap_or("");
                let nm = safe_name(f.get("name").and_then(Value::as_str).unwrap_or("archivo"));
                if mime == FOLDER_MIME {
                    if depth < 6 {
                        let mut p = path.clone();
                        p.push(nm);
                        queue.push_back((fid2, p, depth + 1));
                    } else {
                        truncated = true;
                    }
                } else if mime != "application/vnd.google-apps.shortcut" {
                    if files.len() >= max_files {
                        truncated = true;
                        break;
                    }
                    files.push(json!({
                        "id": fid2,
                        "name": nm,
                        "mime": mime,
                        "size": f.get("size").and_then(|v| v.as_str().and_then(|x| x.parse::<i64>().ok()).or(v.as_i64())).unwrap_or(0),
                        "path": path,
                    }));
                }
            }
            page = d
                .get("nextPageToken")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if page.is_empty() || Instant::now() > deadline || files.len() >= max_files {
                break;
            }
        }
        if !page.is_empty() {
            truncated = true;
        }
    }
    Ok(json_ok(json!({
        "ok": true, "files": files, "truncated": truncated, "max": max_files
    })))
}

/// POST `drive/convert/dest`: crea la carpeta de destino del lote («comprimidos», «comprimidos (2)»…)
/// y las subcarpetas necesarias (se conserva la estructura de las carpetas seleccionadas).
async fn dest(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let parent = b
        .get("parent")
        .and_then(Value::as_str)
        .and_then(drive_id)
        .ok_or_else(|| bad("Carpeta no válida"))?;
    let en = b.get("lang").and_then(Value::as_str) == Some("en");
    let base = if b.get("op").and_then(Value::as_str) == Some("convert") {
        if en { "converted" } else { "convertidos" }
    } else if en {
        "compressed"
    } else {
        "comprimidos"
    };

    // Nombre libre: comprimidos, comprimidos (2), comprimidos (3)…
    let mut taken: HashSet<String> = HashSet::new();
    let virt = crate::files::drive::is_virtual(state, &user.id).await?;
    if virt {
        for f in crate::files::drive::list_folder(state, &user.id, &parent).await? {
            taken.insert(f["name"].as_str().unwrap_or("").to_lowercase());
        }
    }
    let mut page = String::new();
    while !virt {
        let mut params: Vec<(&str, String)> = vec![
            (
                "q",
                format!(
                    "'{parent}' in parents and trashed = false and mimeType = '{FOLDER_MIME}' and name contains '{base}'"
                ),
            ),
            ("pageSize", "200".to_string()),
            ("fields", "nextPageToken,files(name)".to_string()),
        ];
        if !page.is_empty() {
            params.push(("pageToken", page.clone()));
        }
        let url = reqwest::Url::parse_with_params(DRIVE_FILES, &params)
            .map(|u| u.to_string())
            .map_err(|_| AppError::Internal)?;
        let (code, raw) = drive_get(state, user, &url).await?;
        if code >= 400 {
            return Err(err(
                if code >= 500 { 502 } else { 400 },
                json!({ "error": drive_error(&raw, "No se pudo comprobar la carpeta de destino"), "code": "drive_read" }),
            ));
        }
        let d: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        for f in d.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            taken.insert(f.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase());
        }
        page = d.get("nextPageToken").and_then(Value::as_str).unwrap_or("").to_string();
        if page.is_empty() {
            break;
        }
    }
    let mut name = base.to_string();
    let mut n = 2;
    while taken.contains(&name.to_lowercase()) && n < 1000 {
        name = format!("{base} ({n})");
        n += 1;
    }

    async fn mk(state: &AppState, user: &CurrentUser, name: &str, parent: &str) -> Result<String, AppError> {
        if crate::files::drive::is_virtual(state, &user.id).await? {
            return crate::files::drive::make_folder(state, &user.id, parent, name).await;
        }
        let url = format!("{DRIVE_FILES}?fields=id");
        let (c, r) = google::drive_call(
            state,
            &user.id,
            Method::POST,
            &url,
            Some(&json!({ "name": name, "mimeType": FOLDER_MIME, "parents": [parent] })),
        )
        .await?;
        let j: Value = if c < 400 { serde_json::from_str(&r).unwrap_or(Value::Null) } else { Value::Null };
        j.get("id")
            .and_then(Value::as_str)
            .and_then(drive_id)
            .ok_or_else(|| {
                err(
                    if c == 403 { 403 } else { 502 },
                    json!({ "error": drive_error(&r, "No se pudo crear la carpeta de destino en Drive"), "code": "drive_write" }),
                )
            })
    }
    let root_id = mk(state, user, &name, &parent).await?;
    let mut map: HashMap<String, String> = HashMap::new();
    map.insert(String::new(), root_id.clone());

    // Subcarpetas: cada ruta y todos sus prefijos, de menos a más profundo
    let mut need: Vec<(String, Vec<String>)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for path in b.get("paths").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
        let Some(arr) = path.as_array() else {
            continue;
        };
        let mut segs: Vec<String> = Vec::new();
        for seg in arr.iter().take(6) {
            segs.push(safe_name(seg.as_str().unwrap_or("")));
            let key = segs.join("/");
            if seen.insert(key.clone()) {
                need.push((key, segs.clone()));
            }
        }
    }
    if need.len() > 150 {
        return Err(err(
            400,
            json!({ "error": "Demasiadas subcarpetas (máximo 150).", "code": "too_many_folders" }),
        ));
    }
    need.sort_by_key(|(_, segs)| segs.len());
    for (key, segs) in need {
        let (leaf, up) = segs.split_last().ok_or(AppError::Internal)?;
        let parent_id = map.get(&up.join("/")).cloned().unwrap_or_else(|| root_id.clone());
        let id = mk(state, user, leaf, &parent_id).await?;
        map.insert(key, id);
    }
    Ok(json_ok(json!({
        "ok": true, "rootId": root_id, "rootName": name, "map": map
    })))
}
