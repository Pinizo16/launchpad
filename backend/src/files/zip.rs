//! ZIP de carpetas y selecciones de Drive (`drive/zip-job/*`). Port de `_zip.php` con el mismo contrato
//! para el cliente (`start`, `tick`, `status`, `cancel`, `delivered`, `download`).
//!
//! Diferencia de diseño: en PHP cada petición `tick` hacía un trozo del trabajo (límites del hosting
//! compartido). Aquí el trabajo corre en una tarea de Tokio desde `start`; `tick` y `status` solo
//! informan del progreso. El ZIP se escribe en disco sin compresión (con zip64), cada archivo se
//! descarga de Drive en streaming y, si se corta, se reanuda con `Range` desde donde iba (hasta 6
//! reintentos con espera creciente; después se omite y se anota en `LEEME-omitidos.txt`).
//!
//! El estado de los trabajos está en memoria: si el servidor se reinicia, los ZIP en curso se pierden
//! y los ficheros temporales se borran al arrancar. No se limita la velocidad (`zip_rate_kbps` de PHP)
//! ni se comprueba el espacio libre en disco.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::SeekFrom,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    http::{header, StatusCode},
    response::Response,
};
use reqwest::Method;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;

use crate::{
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    files::drive::rawurlencode,
    infra::error::AppError,
    account::google,
    infra::util::{php_bool, random_hex, trim_php},
    AppState,
};

const DRIVE_FILES: &str = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const MAX_FILE: i64 = 9 * 1024 * 1024 * 1024; // 9 GiB por archivo
const MAX_ENTRIES: usize = 3000;
const MAX_JOBS_PER_USER: usize = 2;
const MAX_RETRIES: u32 = 6;
const READY_TTL: Duration = Duration::from_secs(1800); // ZIP listo: 30 min
const ERROR_TTL: Duration = Duration::from_secs(600);
const JOB_TTL: Duration = Duration::from_secs(86_400);
const POLL_MS: u64 = 700;

// ------------------------------------------------------------------ estado

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct ZipState {
    phase: String, // scan | download | ready | error
    name: String,
    files_total: usize,
    files_done: usize,
    bytes_total: i64,
    bytes_done: i64,
    zip_size: u64,
    current: Option<(String, u64, Option<i64>)>,
    skipped: Vec<(String, String)>,
    retry: u32,
    error: Option<String>,
    created: Instant,
    updated: Instant,
    ready_at: Option<Instant>,
}

pub struct ZipJob {
    id: String,
    user_id: String,
    dir: PathBuf,
    cancel: AtomicBool,
    state: Mutex<ZipState>,
}

impl ZipJob {
    fn with<R>(&self, f: impl FnOnce(&mut ZipState) -> R) -> R {
        let mut s = lock(&self.state);
        s.updated = Instant::now();
        f(&mut s)
    }
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
    fn skip(&self, name: &str, reason: &str) {
        self.with(|s| {
            if s.skipped.len() < 200 {
                s.skipped.push((name.to_string(), reason.to_string()));
            }
        });
    }
}

#[derive(Default)]
pub struct Registry {
    jobs: Mutex<HashMap<String, Arc<ZipJob>>>,
}

impl Registry {
    fn get(&self, id: &str, user_id: &str) -> Option<Arc<ZipJob>> {
        lock(&self.jobs)
            .get(id)
            .filter(|j| j.user_id == user_id)
            .cloned()
    }
    fn insert(&self, job: Arc<ZipJob>) {
        lock(&self.jobs).insert(job.id.clone(), job);
    }
    fn remove(&self, id: &str) -> Option<Arc<ZipJob>> {
        lock(&self.jobs).remove(id)
    }
    /// Trabajos del usuario que no han fallado (cuentan para el límite de 2).
    fn active_for(&self, user_id: &str) -> usize {
        let jobs = lock(&self.jobs);
        let mut n = 0;
        for j in jobs.values() {
            if j.user_id == user_id && lock(&j.state).phase != "error" {
                n += 1;
            }
        }
        n
    }
    fn all(&self) -> Vec<Arc<ZipJob>> {
        lock(&self.jobs).values().cloned().collect()
    }
}

fn base_dir() -> PathBuf {
    std::env::temp_dir().join("launchpad-zip")
}

/// Borra los restos de ejecuciones anteriores (el estado de los trabajos no sobrevive a un reinicio).
pub async fn clean_leftovers() {
    let _ = tokio::fs::remove_dir_all(base_dir()).await;
}

/// Caducidad: ZIP listo 30 min, error 10 min, cualquier trabajo 24 h.
pub fn spawn_cleanup(reg: Arc<Registry>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            let now = Instant::now();
            for job in reg.all() {
                let drop_it: bool = {
                    let s = lock(&job.state);
                    let ready_old = s.phase == "ready"
                        && s.ready_at.map_or(false, |r| now.duration_since(r) > READY_TTL);
                    let error_old = s.phase == "error" && now.duration_since(s.updated) > ERROR_TTL;
                    let too_old = now.duration_since(s.created) > JOB_TTL;
                    ready_old || error_old || too_old
                };
                if drop_it {
                    job.cancel.store(true, Ordering::Relaxed);
                    reg.remove(&job.id);
                    let _ = tokio::fs::remove_dir_all(&job.dir).await;
                }
            }
        }
    });
}

fn public(job: &ZipJob, wait_ms: u64) -> Value {
    let s = lock(&job.state);
    let current = if s.phase == "download" {
        s.current
            .as_ref()
            .map(|(n, w, sz)| json!({ "name": n, "written": w, "size": sz }))
    } else {
        None
    };
    let skipped: Vec<Value> = s
        .skipped
        .iter()
        .take(20)
        .map(|(n, r)| json!({ "name": n, "reason": r }))
        .collect();
    json!({
        "ok": true,
        "job": job.id,
        "phase": s.phase,
        "name": format!("{}.zip", s.name),
        "filesTotal": s.files_total,
        "filesDone": s.files_done,
        "bytesTotal": s.bytes_total,
        "bytesDone": s.bytes_done,
        "zipSize": s.zip_size,
        "current": current,
        "skipped": skipped,
        "skippedCount": s.skipped.len(),
        "retry": s.retry,
        "error": s.error,
        "waitMs": wait_ms,
    })
}

// ------------------------------------------------------------------ utilidades

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
        body,
    )
}

fn drive_id(v: &str) -> Option<String> {
    if v == "root" {
        return Some(v.to_string());
    }
    if (10..=128).contains(&v.len())
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(v.to_string())
    } else {
        None
    }
}

fn need_id(v: Option<&str>) -> Result<String, AppError> {
    match v.and_then(drive_id) {
        Some(id) if id != "root" => Ok(id),
        _ => Err(AppError::BadRequest(
            "Identificador de Drive no válido".to_string(),
        )),
    }
}

fn page_token_ok(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 2048
        && v.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'_' | b'-' | b'=' | b'+' | b'/' | b'.' | b'~' | b'%')
        })
}

fn valid_job_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `lp_zip_segment`: nombre seguro para una entrada del ZIP.
fn zip_segment(name: &str) -> String {
    let replaced: String = name
        .replace(['/', '\\'], "_")
        .chars()
        .filter(|c| !(*c <= '\u{1F}' || *c == '\u{7F}'))
        .collect();
    let s = trim_php(&replaced);
    if s.is_empty() || s == "." || s == ".." {
        "_".to_string()
    } else {
        s.to_string()
    }
}

/// `lp_disposition` de PHP: nombre ASCII de respaldo y `filename*` en UTF-8.
fn content_disposition(kind: &str, name: &str) -> String {
    let mut ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if ascii.is_empty() {
        ascii = "file".to_string();
    }
    format!(
        "{kind}; filename=\"{ascii}\"; filename*=UTF-8''{}",
        rawurlencode(name)
    )
}

// ------------------------------------------------------------------ fechas DOS

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `2024-05-01T12:34:56.789Z` (UTC, como lo devuelve Drive) a segundos Unix.
fn parse_rfc3339(s: &str) -> Option<i64> {
    if s.len() < 19 {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { s.get(r)?.parse::<i64>().ok() };
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, se) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, mo as u32, d as u32) * 86_400 + h * 3600 + mi * 60 + se)
}

fn now_secs() -> i64 {
    google::now_secs()
}

/// Hora y fecha en formato MS-DOS (años 1980 a 2107).
fn dos_time(ts: i64) -> (u16, u16) {
    let ts = if ts > 0 { ts } else { now_secs() };
    let (y, m, d) = civil_from_days(ts.div_euclid(86_400));
    let secs = ts.rem_euclid(86_400);
    if y < 1980 {
        return (0, (1 << 5) | 1);
    }
    let y = y.min(2107);
    let time = (((secs / 3600) as u16) << 11)
        | ((((secs % 3600) / 60) as u16) << 5)
        | (((secs % 60) / 2) as u16);
    let date = (((y - 1980) as u16) << 9) | ((m as u16) << 5) | d as u16;
    (time, date)
}

// ------------------------------------------------------------------ formato ZIP (sin compresión)

fn p16(v: &mut Vec<u8>, x: u16) {
    v.extend_from_slice(&x.to_le_bytes());
}
fn p32(v: &mut Vec<u8>, x: u32) {
    v.extend_from_slice(&x.to_le_bytes());
}
fn p64(v: &mut Vec<u8>, x: u64) {
    v.extend_from_slice(&x.to_le_bytes());
}

/// Cabecera local; el CRC (desplazamiento 14) se corrige al terminar el archivo.
fn local_header(name: &str, size: u64, crc: u32, time: u16, date: u16, z64: bool) -> Vec<u8> {
    let name_b = name.as_bytes();
    let mut extra = Vec::new();
    if z64 {
        p16(&mut extra, 0x0001);
        p16(&mut extra, 16);
        p64(&mut extra, size);
        p64(&mut extra, size);
    }
    let mut h = Vec::new();
    p32(&mut h, 0x0403_4b50);
    p16(&mut h, if z64 { 45 } else { 20 });
    p16(&mut h, 0x0800); // UTF-8
    p16(&mut h, 0); // sin compresión
    p16(&mut h, time);
    p16(&mut h, date);
    p32(&mut h, crc);
    let sz = if z64 { 0xFFFF_FFFF } else { size as u32 };
    p32(&mut h, sz);
    p32(&mut h, sz);
    p16(&mut h, name_b.len() as u16);
    p16(&mut h, extra.len() as u16);
    h.extend_from_slice(name_b);
    h.extend_from_slice(&extra);
    h
}

struct Done {
    name: String,
    size: u64,
    crc: u32,
    off: u64,
    time: u16,
    date: u16,
}

fn central_entry(e: &Done) -> Vec<u8> {
    let need_size = e.size >= 0xFFFF_FFFF;
    let need_off = e.off >= 0xFFFF_FFFF;
    let mut data = Vec::new();
    if need_size {
        p64(&mut data, e.size);
        p64(&mut data, e.size);
    }
    if need_off {
        p64(&mut data, e.off);
    }
    let mut extra = Vec::new();
    if !data.is_empty() {
        p16(&mut extra, 0x0001);
        p16(&mut extra, data.len() as u16);
        extra.extend_from_slice(&data);
    }
    let ver: u16 = if need_size || need_off { 45 } else { 20 };
    let name_b = e.name.as_bytes();
    let mut h = Vec::new();
    p32(&mut h, 0x0201_4b50);
    p16(&mut h, ver);
    p16(&mut h, ver);
    p16(&mut h, 0x0800);
    p16(&mut h, 0);
    p16(&mut h, e.time);
    p16(&mut h, e.date);
    p32(&mut h, e.crc);
    let sz = if need_size { 0xFFFF_FFFF } else { e.size as u32 };
    p32(&mut h, sz);
    p32(&mut h, sz);
    p16(&mut h, name_b.len() as u16);
    p16(&mut h, extra.len() as u16);
    p16(&mut h, 0); // comentario
    p16(&mut h, 0); // disco
    p16(&mut h, 0); // atributos internos
    p32(&mut h, 0); // atributos externos
    p32(&mut h, if need_off { 0xFFFF_FFFF } else { e.off as u32 });
    h.extend_from_slice(name_b);
    h.extend_from_slice(&extra);
    h
}

fn end_record(count: u64, cd_size: u64, cd_offset: u64) -> Vec<u8> {
    let z64 = count >= 0xFFFF || cd_size >= 0xFFFF_FFFF || cd_offset >= 0xFFFF_FFFF;
    let mut out = Vec::new();
    if z64 {
        p32(&mut out, 0x0606_4b50);
        p64(&mut out, 44);
        p16(&mut out, 45);
        p16(&mut out, 45);
        p32(&mut out, 0);
        p32(&mut out, 0);
        p64(&mut out, count);
        p64(&mut out, count);
        p64(&mut out, cd_size);
        p64(&mut out, cd_offset);
        p32(&mut out, 0x0706_4b50);
        p32(&mut out, 0);
        p64(&mut out, cd_offset + cd_size);
        p32(&mut out, 1);
    }
    p32(&mut out, 0x0605_4b50);
    p16(&mut out, 0);
    p16(&mut out, 0);
    p16(&mut out, if z64 { 0xFFFF } else { count as u16 });
    p16(&mut out, if z64 { 0xFFFF } else { count as u16 });
    p32(&mut out, if z64 { 0xFFFF_FFFF } else { cd_size as u32 });
    p32(&mut out, if z64 { 0xFFFF_FFFF } else { cd_offset as u32 });
    p16(&mut out, 0);
    out
}

/// ZIP en disco: escritura secuencial con posibilidad de corregir una posición anterior.
struct ZipOut {
    file: tokio::fs::File,
    pos: u64,
}

impl ZipOut {
    async fn write(&mut self, data: &[u8]) -> std::io::Result<()> {
        self.file.write_all(data).await?;
        self.pos += data.len() as u64;
        Ok(())
    }
    async fn patch(&mut self, at: u64, data: &[u8]) -> std::io::Result<()> {
        self.file.flush().await?;
        self.file.seek(SeekFrom::Start(at)).await?;
        self.file.write_all(data).await?;
        self.file.flush().await?;
        self.file.seek(SeekFrom::Start(self.pos)).await?;
        Ok(())
    }
    async fn truncate(&mut self, len: u64) -> std::io::Result<()> {
        self.file.flush().await?;
        self.file.set_len(len).await?;
        self.file.seek(SeekFrom::Start(len)).await?;
        self.pos = len;
        Ok(())
    }
}

// ------------------------------------------------------------------ fase 1: inventario

struct FileEntry {
    id: String,
    rel: String,
    size: Option<i64>,
    export: bool,
    mtime: i64,
}

#[derive(Default)]
struct Scan {
    files: Vec<FileEntry>,
    folders: VecDeque<(String, String)>,
    used: HashSet<String>,
    bytes_total: i64,
}

fn add_entry(job: &ZipJob, sc: &mut Scan, m: &Value, parent: &str, flat_root: bool) {
    let Some(id) = m.get("id").and_then(Value::as_str).and_then(drive_id) else {
        return;
    };
    if id == "root" {
        return;
    }
    let name = m
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(id.as_str())
        .to_string();
    let mime = m.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let mut seg = zip_segment(&name);

    if mime == FOLDER_MIME {
        let path = if flat_root {
            String::new()
        } else {
            format!("{parent}/{seg}").trim_start_matches('/').to_string()
        };
        if path.matches('/').count() >= 12 {
            job.skip(&name, "Carpeta demasiado profunda");
            return;
        }
        sc.folders.push_back((id, path));
        return;
    }
    if sc.files.len() >= MAX_ENTRIES {
        job.skip(&name, &format!("Demasiados archivos (máximo {MAX_ENTRIES})"));
        return;
    }
    let mut size: Option<i64> = None;
    let mut export = false;
    if mime.starts_with("application/vnd.google-apps.") {
        let exportable = [
            "application/vnd.google-apps.document",
            "application/vnd.google-apps.spreadsheet",
            "application/vnd.google-apps.presentation",
        ];
        if !exportable.contains(&mime) {
            job.skip(
                &name,
                if mime == "application/vnd.google-apps.shortcut" {
                    "Acceso directo"
                } else {
                    "Tipo de Google no exportable"
                },
            );
            return;
        }
        export = true;
        if !seg.to_lowercase().ends_with(".pdf") {
            seg.push_str(".pdf");
        }
    } else {
        let sz = m
            .get("size")
            .and_then(|s| s.as_str().and_then(|x| x.parse::<i64>().ok()).or(s.as_i64()))
            .unwrap_or(0);
        if sz > MAX_FILE {
            job.skip(&name, "Supera el máximo de 9 GB");
            return;
        }
        size = Some(sz);
    }

    let rel = format!("{parent}/{seg}").trim_start_matches('/').to_string();
    let mut fin = rel.clone();
    let mut n = 1;
    let (dir_part, base_part) = match rel.rfind('/') {
        Some(i) => (rel[..=i].to_string(), rel[i + 1..].to_string()),
        None => (String::new(), rel.clone()),
    };
    while sc.used.contains(&fin.to_lowercase()) {
        n += 1;
        fin = match base_part.rfind('.') {
            Some(dot) if dot > 0 => format!(
                "{dir_part}{} ({n}){}",
                &base_part[..dot],
                &base_part[dot..]
            ),
            _ => format!("{dir_part}{base_part} ({n})"),
        };
    }
    sc.used.insert(fin.to_lowercase());
    sc.files.push(FileEntry {
        id,
        rel: fin,
        size,
        export,
        mtime: m
            .get("modifiedTime")
            .and_then(Value::as_str)
            .and_then(parse_rfc3339)
            .unwrap_or_else(now_secs),
    });
    if let Some(sz) = size {
        sc.bytes_total += sz;
    }
}

fn sync_scan(job: &ZipJob, sc: &Scan) {
    job.with(|s| {
        s.files_total = sc.files.len();
        s.bytes_total = sc.bytes_total;
    });
}

enum Fail {
    Cancelled,
    /// Detiene el trabajo con un error.
    Fatal(String),
    /// Omite solo este archivo.
    Skip(String),
}

async fn drive_get(state: &AppState, job: &ZipJob, url: &str) -> Result<(u16, String), Fail> {
    google::drive_call(state, &job.user_id, Method::GET, url, None)
        .await
        .map_err(|e| match e {
            AppError::TokenMissing => {
                Fail::Fatal("Sin token de Google. Vuelve a iniciar sesión.".to_string())
            }
            _ => Fail::Fatal("Error interno".to_string()),
        })
}

async fn scan(
    state: &AppState,
    job: &ZipJob,
    roots: Vec<String>,
    flat: bool,
) -> Result<Scan, Fail> {
    let mut sc = Scan::default();
    let mut calls = 0;

    for rid in roots {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        calls += 1;
        let url = format!(
            "{DRIVE_FILES}/{}?fields=id,name,mimeType,size,modifiedTime",
            rawurlencode(&rid)
        );
        let (code, raw) = drive_get(state, job, &url).await?;
        if code >= 400 {
            job.skip(&rid, &format!("No accesible ({code})"));
            continue;
        }
        let Ok(m) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let is_folder = m.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME);
        if flat && is_folder {
            let n = zip_segment(m.get("name").and_then(Value::as_str).unwrap_or("carpeta"));
            job.with(|s| s.name = n);
        }
        add_entry(job, &mut sc, &m, "", flat && is_folder);
        sync_scan(job, &sc);
    }

    while let Some((fid, path)) = sc.folders.pop_front() {
        let mut token = String::new();
        loop {
            if job.cancelled() {
                return Err(Fail::Cancelled);
            }
            if calls >= 800 {
                sc.folders.clear();
                job.skip("(carpetas)", "Demasiadas carpetas");
                return Ok(sc);
            }
            calls += 1;
            let mut params: Vec<(&str, String)> = vec![
                ("q", format!("'{fid}' in parents and trashed = false")),
                (
                    "fields",
                    "nextPageToken,files(id,name,mimeType,size,modifiedTime)".to_string(),
                ),
                ("pageSize", "200".to_string()),
                ("orderBy", "folder,name".to_string()),
            ];
            if !token.is_empty() {
                params.push(("pageToken", token.clone()));
            }
            let url = reqwest::Url::parse_with_params(DRIVE_FILES, &params)
                .map(|u| u.to_string())
                .map_err(|_| Fail::Fatal("Error interno".to_string()))?;
            let (code, raw) = drive_get(state, job, &url).await?;
            if code >= 400 {
                let label = if path.is_empty() { "(carpeta)" } else { path.as_str() };
                job.skip(label, &format!("No se pudo listar ({code})"));
                break;
            }
            let data = serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null);
            if let Some(list) = data.get("files").and_then(Value::as_array) {
                for c in list {
                    if c.is_object() {
                        add_entry(job, &mut sc, c, &path, false);
                    }
                }
            }
            sync_scan(job, &sc);
            token = data
                .get("nextPageToken")
                .and_then(Value::as_str)
                .filter(|t| page_token_ok(t))
                .unwrap_or("")
                .to_string();
            if token.is_empty() {
                break;
            }
        }
    }
    Ok(sc)
}

// ------------------------------------------------------------------ fase 2: descarga dentro del ZIP

fn backoff(fails: u32) -> Duration {
    let exp = fails.saturating_sub(1).min(4);
    Duration::from_millis((3000u64 << exp).min(60_000))
}

/// Espera `d` comprobando cada 250 ms si se canceló el trabajo.
async fn sleep_cancellable(job: &ZipJob, d: Duration) -> Result<(), Fail> {
    let end = Instant::now() + d;
    while Instant::now() < end {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Ok(())
}

async fn access_token(state: &AppState, job: &ZipJob) -> Result<String, Fail> {
    match google::valid_access_token(state, &job.user_id).await {
        Ok(Some(t)) => Ok(t),
        Ok(None) => Err(Fail::Fatal(
            "Sin token de Google. Vuelve a iniciar sesión.".to_string(),
        )),
        Err(_) => Err(Fail::Fatal("Error interno".to_string())),
    }
}

fn io_fail(_: std::io::Error) -> Fail {
    Fail::Fatal("No se pudo escribir en disco.".to_string())
}

/// Archivo normal: descarga en streaming con reanudación por `Range`.
async fn download_file(
    state: &AppState,
    job: &ZipJob,
    zip: &mut ZipOut,
    f: &FileEntry,
) -> Result<Done, Fail> {
    let size = f.size.unwrap_or(0).max(0) as u64;
    let z64 = size >= 0xFFFF_FFFF;
    let (t, d) = dos_time(f.mtime);
    let start_off = zip.pos;
    let hdr = local_header(&f.rel, size, 0, t, d, z64);
    zip.write(&hdr).await.map_err(io_fail)?;

    let url = format!("{DRIVE_FILES}/{}?alt=media", rawurlencode(&f.id));
    let mut written: u64 = 0;
    let mut hasher = crc32fast::Hasher::new();
    let mut fails: u32 = 0;
    let mut last_reason = String::new();

    while written < size {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        let token = access_token(state, job).await?;
        let resp = state
            .stream_http
            .get(&url)
            .bearer_auth(&token)
            .header(header::RANGE, format!("bytes={}-{}", written, size - 1))
            .timeout(Duration::from_secs(300))
            .send()
            .await;

        let mut failed = true;
        match resp {
            Ok(mut r) => {
                let status = r.status().as_u16();
                if status == 401 {
                    let _ = google::refresh_access_token(state, &job.user_id, false).await;
                    last_reason = "Fallo de descarga desde Drive (401)".to_string();
                } else if status == 206 || (status == 200 && written == 0) {
                    let mut buf: Vec<u8> = Vec::with_capacity(1 << 20);
                    let mut stream_ok = true;
                    loop {
                        if job.cancelled() {
                            return Err(Fail::Cancelled);
                        }
                        match r.chunk().await {
                            Ok(Some(chunk)) => {
                                let take = (chunk.len() as u64).min(size - written) as usize;
                                hasher.update(&chunk[..take]);
                                buf.extend_from_slice(&chunk[..take]);
                                written += take as u64;
                                if buf.len() >= (1 << 20) || written >= size {
                                    let n = buf.len() as i64;
                                    zip.write(&buf).await.map_err(io_fail)?;
                                    buf.clear();
                                    let pos = zip.pos;
                                    job.with(|s| {
                                        s.bytes_done += n;
                                        s.zip_size = pos;
                                        s.current =
                                            Some((f.rel.clone(), written, Some(size as i64)));
                                    });
                                    fails = 0;
                                }
                                if written >= size {
                                    break;
                                }
                            }
                            Ok(None) => break,
                            Err(e) => {
                                last_reason = format!("Fallo de descarga desde Drive ({e})");
                                stream_ok = false;
                                break;
                            }
                        }
                    }
                    if !buf.is_empty() {
                        let n = buf.len() as i64;
                        zip.write(&buf).await.map_err(io_fail)?;
                        let pos = zip.pos;
                        job.with(|s| {
                            s.bytes_done += n;
                            s.zip_size = pos;
                        });
                    }
                    if stream_ok && written >= size {
                        failed = false;
                    } else if stream_ok {
                        last_reason = "Descarga incompleta desde Drive".to_string();
                    }
                } else {
                    last_reason = format!("Fallo de descarga desde Drive ({status})");
                }
            }
            Err(e) => last_reason = format!("Fallo de descarga desde Drive ({e})"),
        }

        if failed {
            fails += 1;
            job.with(|s| s.retry = fails);
            if fails >= MAX_RETRIES {
                // Se deshace lo escrito de este archivo y se omite
                let done = written as i64;
                zip.truncate(start_off).await.map_err(io_fail)?;
                let pos = zip.pos;
                job.with(|s| {
                    s.bytes_done -= done;
                    s.zip_size = pos;
                    s.retry = 0;
                });
                return Err(Fail::Skip(last_reason));
            }
            sleep_cancellable(job, backoff(fails)).await?;
        }
    }

    let crc = hasher.finalize();
    zip.patch(start_off + 14, &crc.to_le_bytes())
        .await
        .map_err(io_fail)?;
    job.with(|s| s.retry = 0);
    Ok(Done {
        name: f.rel.clone(),
        size,
        crc,
        off: start_off,
        time: t,
        date: d,
    })
}

/// Documentos de Google: se exportan a PDF (máx. 10 MB en Drive) y se copian al ZIP de una vez.
async fn export_file(
    state: &AppState,
    job: &ZipJob,
    zip: &mut ZipOut,
    f: &FileEntry,
) -> Result<Done, Fail> {
    let url = format!(
        "{DRIVE_FILES}/{}/export?mimeType={}",
        rawurlencode(&f.id),
        rawurlencode("application/pdf")
    );
    let mut fails: u32 = 0;
    let bytes = loop {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        let token = access_token(state, job).await?;
        let resp = state
            .stream_http
            .get(&url)
            .bearer_auth(&token)
            .timeout(Duration::from_secs(240))
            .send()
            .await;
        let mut reason = "No se pudo exportar".to_string();
        match resp {
            Ok(r) => {
                let status = r.status().as_u16();
                if r.status().is_success() {
                    if let Ok(b) = r.bytes().await {
                        if !b.is_empty() {
                            break b;
                        }
                    }
                } else if status == 401 {
                    let _ = google::refresh_access_token(state, &job.user_id, false).await;
                } else {
                    reason = format!("No se pudo exportar ({status})");
                }
            }
            Err(_) => {}
        }
        fails += 1;
        job.with(|s| s.retry = fails);
        if fails >= MAX_RETRIES {
            job.with(|s| s.retry = 0);
            return Err(Fail::Skip(reason));
        }
        sleep_cancellable(job, backoff(fails)).await?;
    };

    let size = bytes.len() as u64;
    let crc = crc32fast::hash(&bytes);
    let (t, d) = dos_time(f.mtime);
    let off = zip.pos;
    let hdr = local_header(&f.rel, size, crc, t, d, size >= 0xFFFF_FFFF);
    zip.write(&hdr).await.map_err(io_fail)?;
    zip.write(&bytes).await.map_err(io_fail)?;
    let pos = zip.pos;
    job.with(|s| {
        s.bytes_done += size as i64;
        s.bytes_total += size as i64;
        s.zip_size = pos;
        s.retry = 0;
    });
    Ok(Done {
        name: f.rel.clone(),
        size,
        crc,
        off,
        time: t,
        date: d,
    })
}

// ------------------------------------------------------------------ fase 3: directorio central

async fn finalize(job: &ZipJob, zip: &mut ZipOut, mut done: Vec<Done>) -> Result<(), Fail> {
    if done.is_empty() {
        return Err(Fail::Fatal(
            "No se pudo añadir ningún archivo al ZIP.".to_string(),
        ));
    }
    // Informe de lo omitido, dentro del propio ZIP
    let skipped: Vec<(String, String)> = lock(&job.state).skipped.clone();
    if !skipped.is_empty() {
        let mut txt = String::from("Archivos que no se pudieron incluir en este ZIP:\r\n");
        for (name, reason) in &skipped {
            txt.push_str(&format!("- {name}: {reason}\r\n"));
        }
        let (t, d) = dos_time(now_secs());
        let crc = crc32fast::hash(txt.as_bytes());
        let off = zip.pos;
        let hdr = local_header("LEEME-omitidos.txt", txt.len() as u64, crc, t, d, false);
        zip.write(&hdr).await.map_err(io_fail)?;
        zip.write(txt.as_bytes()).await.map_err(io_fail)?;
        done.push(Done {
            name: "LEEME-omitidos.txt".to_string(),
            size: txt.len() as u64,
            crc,
            off,
            time: t,
            date: d,
        });
    }
    let cd_start = zip.pos;
    let mut cd: Vec<u8> = Vec::new();
    for e in &done {
        cd.extend_from_slice(&central_entry(e));
        if cd.len() > (1 << 20) {
            zip.write(&cd).await.map_err(io_fail)?;
            cd.clear();
        }
    }
    zip.write(&cd).await.map_err(io_fail)?;
    let cd_size = zip.pos - cd_start;
    zip.write(&end_record(done.len() as u64, cd_size, cd_start))
        .await
        .map_err(io_fail)?;
    zip.file.flush().await.map_err(io_fail)?;
    Ok(())
}

// ------------------------------------------------------------------ tarea del trabajo

async fn run_inner(
    state: &AppState,
    job: &ZipJob,
    roots: Vec<String>,
    flat: bool,
) -> Result<(), Fail> {
    let sc = scan(state, job, roots, flat).await?;
    if sc.files.is_empty() {
        return Err(Fail::Fatal(
            "No hay archivos que descargar en la selección.".to_string(),
        ));
    }
    job.with(|s| {
        s.phase = "download".to_string();
        s.files_total = sc.files.len();
        s.bytes_total = sc.bytes_total;
    });

    let path = job.dir.join("data.zip");
    let file = tokio::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(true)
        .open(&path)
        .await
        .map_err(|_| Fail::Fatal("No se pudo abrir el ZIP en disco.".to_string()))?;
    let mut zip = ZipOut { file, pos: 0 };
    let mut done: Vec<Done> = Vec::new();

    for (i, f) in sc.files.iter().enumerate() {
        if job.cancelled() {
            return Err(Fail::Cancelled);
        }
        job.with(|s| s.current = Some((f.rel.clone(), 0, f.size)));
        let res = if f.export {
            export_file(state, job, &mut zip, f).await
        } else {
            download_file(state, job, &mut zip, f).await
        };
        match res {
            Ok(entry) => done.push(entry),
            Err(Fail::Skip(reason)) => job.skip(&f.rel, &reason),
            Err(other) => return Err(other),
        }
        job.with(|s| s.files_done = i + 1);
    }

    finalize(job, &mut zip, done).await?;
    let size = zip.pos;
    job.with(|s| {
        s.zip_size = size;
        s.current = None;
        s.phase = "ready".to_string();
        s.ready_at = Some(Instant::now());
    });
    Ok(())
}

async fn run(state: AppState, job: Arc<ZipJob>, roots: Vec<String>, flat: bool) {
    match run_inner(&state, &job, roots, flat).await {
        Ok(()) => {}
        Err(Fail::Cancelled) => {
            let _ = tokio::fs::remove_dir_all(&job.dir).await;
        }
        Err(Fail::Fatal(msg)) | Err(Fail::Skip(msg)) => {
            job.with(|s| {
                s.phase = "error".to_string();
                s.error = Some(msg);
                s.current = None;
            });
            // El ZIP a medias no sirve de nada
            let _ = tokio::fs::remove_file(job.dir.join("data.zip")).await;
        }
    }
}

// ------------------------------------------------------------------ rutas

fn body_json(b: &axum::body::Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(|v| v.is_object() || v.is_array())
        .unwrap_or(Value::Null)
}

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let sub = segments.get(2).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    match (sub, method.as_str()) {
        ("start", "POST") => start(state, user, ctx).await,
        ("tick", "POST") => tick(state, user, ctx).await,
        ("status", "GET") => status(state, user, ctx),
        ("cancel" | "delivered", "POST") => finish(state, user, ctx).await,
        ("download", "GET") => download(state, user, ctx).await,
        _ => Err(AppError::NotFound),
    }
}

async fn start(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let (roots, flat) = match b.get("folderId").filter(|x| php_bool(x)) {
        Some(fid) => (vec![need_id(fid.as_str())?], true),
        None => {
            let list = b
                .get("ids")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if list.is_empty() || list.len() > 200 {
                return Err(AppError::BadRequest(
                    "ids requeridos (máximo 200)".to_string(),
                ));
            }
            let mut ids = Vec::new();
            for v in &list {
                ids.push(need_id(v.as_str())?);
            }
            (ids, false)
        }
    };
    if state.zip_jobs.active_for(&user.id) >= MAX_JOBS_PER_USER {
        return Err(err(
            429,
            json!({
                "error": format!("Ya hay {MAX_JOBS_PER_USER} ZIP en preparación. Espera a que terminen o cancélalos."),
                "code": "zip_busy"
            }),
        ));
    }

    let id = random_hex(16);
    let dir = base_dir().join(&id);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| AppError::Internal)?;
    let now = Instant::now();
    let name = if flat { "carpeta" } else { "launchpad-download" };
    let job = Arc::new(ZipJob {
        id,
        user_id: user.id.clone(),
        dir,
        cancel: AtomicBool::new(false),
        state: Mutex::new(ZipState {
            phase: "scan".to_string(),
            name: name.to_string(),
            files_total: 0,
            files_done: 0,
            bytes_total: 0,
            bytes_done: 0,
            zip_size: 0,
            current: None,
            skipped: Vec::new(),
            retry: 0,
            error: None,
            created: now,
            updated: now,
            ready_at: None,
        }),
    });
    state.zip_jobs.insert(job.clone());
    tokio::spawn(run(state.clone(), job.clone(), roots, flat));
    Ok(json_ok(public(&job, POLL_MS)))
}

/// Identificador del trabajo: en el cuerpo (POST) o en la query (GET).
fn job_id(b: &Value, ctx: &Ctx) -> Result<String, AppError> {
    let id = b
        .get("job")
        .and_then(Value::as_str)
        .or_else(|| ctx.query.get("job").map(String::as_str))
        .unwrap_or("");
    if valid_job_id(id) {
        Ok(id.to_string())
    } else {
        Err(AppError::BadRequest("Trabajo no válido".to_string()))
    }
}

fn gone(msg: &str) -> AppError {
    err(404, json!({ "error": msg, "code": "zip_gone" }))
}

fn wait_for(job: &ZipJob) -> u64 {
    let phase = lock(&job.state).phase.clone();
    if phase == "scan" || phase == "download" {
        POLL_MS
    } else {
        0
    }
}

async fn tick(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = job_id(&b, ctx)?;
    let job = state
        .zip_jobs
        .get(&id, &user.id)
        .ok_or_else(|| gone("El trabajo ya no existe (caducó o se canceló)."))?;
    // El trabajo avanza solo en segundo plano: aquí solo se informa del progreso
    Ok(json_ok(public(&job, wait_for(&job))))
}

fn status(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    let id = job_id(&Value::Null, ctx)?;
    let job = state
        .zip_jobs
        .get(&id, &user.id)
        .ok_or_else(|| gone("El trabajo ya no existe."))?;
    Ok(json_ok(public(&job, 0)))
}

/// `cancel` y `delivered`: detienen el trabajo y borran el ZIP del servidor.
async fn finish(state: &AppState, user: &CurrentUser, ctx: &mut Ctx) -> Result<Response, AppError> {
    let b = body_json(&ctx.json_body().await?);
    let id = job_id(&b, ctx)?;
    if let Some(job) = state.zip_jobs.get(&id, &user.id) {
        job.cancel.store(true, Ordering::Relaxed);
        state.zip_jobs.remove(&id);
        let _ = tokio::fs::remove_dir_all(&job.dir).await;
    }
    Ok(json_ok(json!({ "ok": true })))
}

async fn download(state: &AppState, user: &CurrentUser, ctx: &Ctx) -> Result<Response, AppError> {
    const GONE: &str = "El ZIP ya no está disponible (caduca a los 30 minutos o tras descargarse).";
    let id = job_id(&Value::Null, ctx)?;
    let job = state
        .zip_jobs
        .get(&id, &user.id)
        .ok_or_else(|| gone(GONE))?;
    let (ready, name) = {
        let s = lock(&job.state);
        (s.phase == "ready", format!("{}.zip", s.name))
    };
    let path = job.dir.join("data.zip");
    let size = tokio::fs::metadata(&path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    if !ready || size == 0 {
        return Err(err(409, json!({ "error": "El ZIP todavía no está listo" })));
    }

    let mut start: u64 = 0;
    let mut end: u64 = size - 1;
    let mut partial = false;
    let range = ctx
        .headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'))
        .filter(|(a, b)| {
            (!a.is_empty() || !b.is_empty())
                && a.bytes().all(|c| c.is_ascii_digit())
                && b.bytes().all(|c| c.is_ascii_digit())
        });
    if let Some((a, b)) = range {
        if a.is_empty() {
            start = size.saturating_sub(b.parse::<u64>().unwrap_or(0));
        } else {
            start = a.parse::<u64>().unwrap_or(u64::MAX);
            if !b.is_empty() {
                end = end.min(b.parse::<u64>().unwrap_or(end));
            }
        }
        if start > end || start >= size {
            return Response::builder()
                .status(416)
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(json!({ "error": "Rango no válido" }).to_string()))
                .map_err(|_| AppError::Internal);
        }
        partial = true;
    }
    let length = end - start + 1;

    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|_| gone(GONE))?;
    file.seek(SeekFrom::Start(start))
        .await
        .map_err(|_| AppError::Internal)?;
    let stream = ReaderStream::with_capacity(file.take(length), 256 * 1024);

    let mut builder = Response::builder()
        .status(if partial { 206 } else { 200 })
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            content_disposition("attachment", &name),
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, length)
        .header(header::CACHE_CONTROL, "no-store");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    builder
        .body(Body::from_stream(stream))
        .map_err(|_| AppError::Internal)
}
