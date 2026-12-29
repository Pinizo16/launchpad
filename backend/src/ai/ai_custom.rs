//! Proveedor «Otros» (`_ai_custom.php`): APIs de IA personalizadas definidas por plantilla de código.
//!
//! El código NO se ejecuta: se analiza con un parser de literales estilo PHP (`PhpLit`) que solo
//! admite textos, números, `true`/`false`/`null` y listas `[...]` / `array(...)`.
//! Soporta también el formato legado (`headers`, `bodyType`, `body`).
//! Seguridad: solo `https://` hacia IPs públicas (`ai::guarded_client`), cabeceras sensibles solo vía
//! `{{token}}`/`{{key}}`, sin variables PHP.

use std::{sync::OnceLock, time::Duration};

use axum::response::Response;
use regex::Regex;
use reqwest::Url;
use serde_json::{json, Map, Value};

use crate::{
    ai::{
        body_json, clean_model, error_info, guarded_client, load_key, normalize_turns,
        read_limited, Ev, Provider, Req,
    },
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    infra::util::{clean_id, clean_str, entries, is_container, php_bool, trim_php, values},
    AppState,
};

const AUTO_PATHS: &[&str] = &[
    "data.reply_text",
    "data.message",
    "data.text",
    "data.answer",
    "data.response",
    "data.content",
    "data.result",
    "data.output",
    "data.reply",
    "reply_text",
    "message",
    "text",
    "answer",
    "response",
    "content",
    "result",
    "output",
    "reply",
    "completion",
    "generated_text",
    "choices.0.message.content",
    "choices.0.text",
    "data.choices.0.message.content",
    "candidates.0.content.parts.0.text",
    "data.candidates.0.content.parts.0.text",
    "content.0.text",
];

const BODY_MAX: usize = 200_000;
const SKIP_MARKER: &str = "\0__LP_SKIP__\0";

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("regex válida"))
}

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_REQUEST),
        body,
    )
}

fn cut_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

pub fn needs_key(cfg: Option<&Value>) -> bool {
    static RE_KEY: OnceLock<Regex> = OnceLock::new();
    let Some(c) = cfg else {
        return true;
    };
    let s = c.to_string();
    re(&RE_KEY, r"\{\{\s*(key|token)\s*\}\}").is_match(&s)
}

// ------------------------------------------------------------------ validación y saneado

fn clean_legacy(c: &Value) -> Result<(Value, String), String> {
    static HDR_LINE: OnceLock<Regex> = OnceLock::new();
    static HDR_FORBID: OnceLock<Regex> = OnceLock::new();
    static HDR_SECRET: OnceLock<Regex> = OnceLock::new();
    static RESP_PATH: OnceLock<Regex> = OnceLock::new();

    let url = trim_php(c.get("url").and_then(Value::as_str).unwrap_or("")).to_string();
    if url.is_empty()
        || url.len() > 500
        || url.chars().any(char::is_whitespace)
        || !url.to_ascii_lowercase().starts_with("https://")
    {
        return Err("La URL del endpoint debe empezar por https:// y no tener espacios.".into());
    }
    let clean_u = url.replace("{{", "").replace("}}", "");
    let Ok(pu) = Url::parse(&clean_u) else {
        return Err("La URL del endpoint no es válida.".into());
    };
    let Some(host) = pu.host_str().filter(|h| !h.is_empty()) else {
        return Err("La URL del endpoint no es válida.".into());
    };
    let origin = match pu.port() {
        Some(p) => format!("https://{}:{p}", host.to_ascii_lowercase()),
        None => format!("https://{}", host.to_ascii_lowercase()),
    };

    let mut lines = Vec::new();
    let raw_headers = c.get("headers").and_then(Value::as_str).unwrap_or("");
    for raw_ln in raw_headers.lines() {
        let ln = raw_ln.trim();
        if ln.is_empty() {
            continue;
        }
        if lines.len() >= 20 {
            return Err("Máximo 20 cabeceras.".into());
        }
        let Some(m) = re(&HDR_LINE, r"^([A-Za-z][A-Za-z0-9\-_]{0,59})\s*:\s*(.{0,500})$").captures(ln) else {
            return Err(format!(
                "Cabecera no válida: \"{}\". Usa el formato Nombre: valor",
                cut_chars(ln, 40)
            ));
        };
        let name = &m[1];
        let val: String = m[2]
            .chars()
            .filter(|ch| !matches!(*ch, '\u{0}'..='\u{1F}' | '\u{7F}'))
            .collect();
        let val = val.trim();
        if re(&HDR_FORBID, r"(?i)^(host|content-length|transfer-encoding|connection|expect|te|upgrade)$")
            .is_match(name)
        {
            return Err(format!("La cabecera {name} no se puede definir."));
        }
        if re(&HDR_SECRET, r"(?i)(key|token|auth|secret|password|bearer)").is_match(name)
            && !val.contains("{{key}}")
        {
            return Err(format!(
                "La cabecera {name} debe usar {{{{key}}}} (la clave se guarda cifrada aparte; no pegues secretos aquí)."
            ));
        }
        lines.push(format!("{name}: {val}"));
    }

    let bt = match c.get("bodyType").and_then(Value::as_str) {
        Some(s @ ("json" | "form" | "query" | "text")) => s,
        _ => "json",
    };
    let body = c.get("body").and_then(Value::as_str).unwrap_or("").to_string();
    if body.len() > 8000 {
        return Err("La plantilla del cuerpo es demasiado larga (máx. 8000 caracteres).".into());
    }
    if (bt == "json" || bt == "query") && !body.trim().is_empty() {
        let ok = serde_json::from_str::<Value>(&body).is_ok_and(|v| is_container(&v));
        if !ok {
            return Err("El cuerpo debe ser un objeto JSON válido (usa {{prompt}} entre comillas, p. ej. {\"message\":\"{{prompt}}\"}).".into());
        }
    }
    let path = c.get("responsePath").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if !path.is_empty()
        && (path.len() > 120 || !re(&RESP_PATH, r"^[A-Za-z0-9_.\-\[\]]+$").is_match(&path))
    {
        return Err("La ruta de la respuesta no es válida (ejemplo: data.message o choices.0.message.content).".into());
    }
    let mut cfg = json!({
        "url": url,
        "headers": lines.join("\n"),
        "bodyType": bt,
        "body": body,
        "responsePath": path,
    });
    if let Some(pms) = c.get("plainModels").filter(|v| is_container(v)) {
        let mut plain = Vec::new();
        for pm in values(pms).into_iter().take(20) {
            let m = clean_model(Some(pm));
            if !m.is_empty() && !plain.contains(&m) {
                plain.push(m);
            }
        }
        cfg["plainModels"] = json!(plain);
    }
    Ok((cfg, origin))
}

pub fn clean(raw: Option<&Value>) -> Result<(Value, String), String> {
    static HDR_NAME: OnceLock<Regex> = OnceLock::new();
    static HDR_FORBID: OnceLock<Regex> = OnceLock::new();
    static HDR_SECRET: OnceLock<Regex> = OnceLock::new();
    static HAS_TOKEN: OnceLock<Regex> = OnceLock::new();
    static RESP_PATH: OnceLock<Regex> = OnceLock::new();

    let empty = Value::Object(Map::new());
    let c = raw.filter(|v| is_container(v)).unwrap_or(&empty);
    let code_raw = c.get("code").and_then(Value::as_str).unwrap_or("");
    if code_raw.trim().is_empty() {
        return clean_legacy(c);
    }

    let url = trim_php(c.get("url").and_then(Value::as_str).unwrap_or("")).to_string();
    if url.is_empty()
        || url.len() > 500
        || url.chars().any(char::is_whitespace)
        || !url.to_ascii_lowercase().starts_with("https://")
    {
        return Err("La web debe empezar por https:// y no tener espacios.".into());
    }
    let clean_u = url.replace("{{", "").replace("}}", "");
    let Ok(pu) = Url::parse(&clean_u) else {
        return Err("La web no es válida.".into());
    };
    let Some(host) = pu.host_str().filter(|h| !h.is_empty()) else {
        return Err("La web no es válida.".into());
    };
    let origin = match pu.port() {
        Some(p) => format!("https://{}:{p}", host.to_ascii_lowercase()),
        None => format!("https://{}", host.to_ascii_lowercase()),
    };

    let method = match c
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("POST")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "GET" => "GET",
        _ => "POST",
    };
    let entry = match c.get("entryType").and_then(Value::as_str) {
        Some(s @ ("application/json" | "application/x-www-form-urlencoded" | "text/plain")) => s,
        _ => "application/json",
    };
    let code = code_raw.replace('\r', "");
    let parsed = parse_code(&code)?;
    let bodies = usize::from(parsed.json.is_some())
        + usize::from(parsed.form.is_some())
        + usize::from(parsed.body.is_some());
    if bodies > 1 {
        return Err("Usa solo una de estas claves en el código: 'json', 'form_params' o 'body'.".into());
    }
    if method == "GET" && bodies > 0 {
        return Err("Con GET los datos van en 'query' (no en 'json', 'form_params' ni 'body').".into());
    }

    for (hn, hv) in &parsed.headers {
        if !re(&HDR_NAME, r"^[A-Za-z][A-Za-z0-9\-_]{0,59}$").is_match(hn) {
            return Err(format!("Cabecera no válida: {}", cut_chars(hn, 40)));
        }
        if re(&HDR_FORBID, r"(?i)^(host|content-length|transfer-encoding|connection|expect|te|upgrade)$")
            .is_match(hn)
        {
            return Err(format!("La cabecera {hn} no se puede definir."));
        }
        if hv.len() > 500 {
            return Err(format!("La cabecera {hn} es demasiado larga."));
        }
        if re(&HDR_SECRET, r"(?i)(key|token|auth|secret|password|bearer)").is_match(hn)
            && !re(&HAS_TOKEN, r"\{\{\s*(token|key)\s*\}\}").is_match(hv)
        {
            return Err(format!(
                "La cabecera {hn} debe usar {{{{token}}}} (la API key se guarda cifrada aparte; no la pegues en el código)."
            ));
        }
    }

    let path = c.get("responsePath").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if !path.is_empty()
        && (path.len() > 120 || !re(&RESP_PATH, r"^[A-Za-z0-9_.\-\[\]]+$").is_match(&path))
    {
        return Err("La ruta de la respuesta no es válida (ejemplo: data.message o choices.0.message.content).".into());
    }

    let simple = c.get("simple").is_some_and(php_bool);
    Ok((
        json!({
            "url": url,
            "method": method,
            "entryType": entry,
            "code": code,
            "responsePath": path,
            "simple": simple,
        }),
        origin,
    ))
}

// ------------------------------------------------------------------ analizador de literales PHP

struct PhpLit<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> PhpLit<'a> {
    fn new(s: &'a str, pos: usize) -> Self {
        Self { b: s.as_bytes(), i: pos }
    }

    fn slice_near(&self) -> String {
        let rest = String::from_utf8_lossy(&self.b[self.i.min(self.b.len())..]);
        rest.chars().take(24).collect()
    }

    fn ws(&mut self) {
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c.is_ascii_whitespace() {
                self.i += 1;
            } else if c == b'#' || (c == b'/' && self.b.get(self.i + 1) == Some(&b'/')) {
                while self.i < self.b.len() && self.b[self.i] != b'\n' {
                    self.i += 1;
                }
            } else if c == b'/' && self.b.get(self.i + 1) == Some(&b'*') {
                self.i += 2;
                while self.i + 1 < self.b.len()
                    && !(self.b[self.i] == b'*' && self.b[self.i + 1] == b'/')
                {
                    self.i += 1;
                }
                self.i = (self.i + 2).min(self.b.len());
            } else {
                break;
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.b.get(self.i).copied()
    }

    fn expect(&mut self, ch: u8) -> Result<(), String> {
        if self.peek() != Some(ch) {
            return Err(format!(
                "Se esperaba '{}' en el código (cerca de «{}»).",
                ch as char,
                self.slice_near()
            ));
        }
        self.i += 1;
        Ok(())
    }

    fn starts_ci(&self, kw: &str) -> bool {
        let len = kw.len();
        self.i + len <= self.b.len() && self.b[self.i..self.i + len].eq_ignore_ascii_case(kw.as_bytes())
    }

    fn value(&mut self) -> Result<Value, String> {
        let Some(c) = self.peek() else {
            return Err("Se esperaba un valor en el código.".into());
        };
        if c == b'\'' || c == b'"' {
            return self.parse_str().map(Value::String);
        }
        if c == b'[' {
            self.i += 1;
            return self.items(b']');
        }
        // array(...)
        if self.starts_ci("array") {
            let mut j = self.i + 5;
            while j < self.b.len() && self.b[j].is_ascii_whitespace() {
                j += 1;
            }
            if self.b.get(j) == Some(&b'(') {
                self.i = j + 1;
                return self.items(b')');
            }
        }
        // número
        if c == b'-' || c.is_ascii_digit() {
            let start = self.i;
            if self.b[self.i] == b'-' {
                self.i += 1;
            }
            let d_start = self.i;
            while self.i < self.b.len() && self.b[self.i].is_ascii_digit() {
                self.i += 1;
            }
            if self.i > d_start {
                let mut is_float = false;
                if self.b.get(self.i) == Some(&b'.')
                    && self.b.get(self.i + 1).is_some_and(u8::is_ascii_digit)
                {
                    is_float = true;
                    self.i += 1;
                    while self.i < self.b.len() && self.b[self.i].is_ascii_digit() {
                        self.i += 1;
                    }
                }
                let s = std::str::from_utf8(&self.b[start..self.i]).unwrap_or("0");
                if is_float {
                    if let Ok(f) = s.parse::<f64>() {
                        return Ok(json!(f));
                    }
                } else if let Ok(n) = s.parse::<i64>() {
                    return Ok(json!(n));
                }
            }
            self.i = start;
        }
        // true / false / null
        for (kw, val) in [("true", Value::Bool(true)), ("false", Value::Bool(false)), ("null", Value::Null)] {
            if self.starts_ci(kw) {
                let end = self.i + kw.len();
                let boundary = self
                    .b
                    .get(end)
                    .map_or(true, |x| !x.is_ascii_alphanumeric() && *x != b'_');
                if boundary {
                    self.i = end;
                    return Ok(val);
                }
            }
        }
        Err(format!(
            "El código solo admite textos entre comillas, números, true/false/null y listas [ ]. No se admiten variables ($…), llamadas a funciones ni operaciones (cerca de «{}»).",
            self.slice_near()
        ))
    }

    fn parse_str(&mut self) -> Result<String, String> {
        let q = self.b[self.i];
        self.i += 1;
        let mut out: Vec<u8> = Vec::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c == b'\\' {
                let nx = self.b.get(self.i + 1).copied();
                if q == b'\'' {
                    if nx == Some(b'\'') || nx == Some(b'\\') {
                        out.push(nx.unwrap());
                        self.i += 2;
                        continue;
                    }
                    out.push(b'\\');
                    self.i += 1;
                    continue;
                }
                let mapped = match nx {
                    Some(b'n') => Some(b'\n'),
                    Some(b'r') => Some(b'\r'),
                    Some(b't') => Some(b'\t'),
                    Some(b'\\') => Some(b'\\'),
                    Some(b'"') => Some(b'"'),
                    Some(b'$') => Some(b'$'),
                    Some(b'/') => Some(b'/'),
                    _ => None,
                };
                if let Some(m) = mapped {
                    out.push(m);
                    self.i += 2;
                    continue;
                }
                out.push(b'\\');
                self.i += 1;
                continue;
            }
            if c == q {
                self.i += 1;
                return Ok(String::from_utf8_lossy(&out).into_owned());
            }
            if q == b'"'
                && c == b'$'
                && self
                    .b
                    .get(self.i + 1)
                    .is_some_and(|x| x.is_ascii_alphabetic() || *x == b'_' || *x == b'{')
            {
                return Err(
                    "Las variables PHP ($…) no se admiten: usa los marcadores {{prompt}}, {{token}}…"
                        .into(),
                );
            }
            out.push(c);
            self.i += 1;
        }
        Err("Falta cerrar unas comillas en el código.".into())
    }

    fn items(&mut self, close: u8) -> Result<Value, String> {
        let mut entries_list: Vec<(Option<String>, Value)> = Vec::new();
        let mut has_str_key = false;
        let mut auto: i64 = 0;

        loop {
            if self.peek() == Some(close) {
                self.i += 1;
                break;
            }
            if self.i >= self.b.len() {
                return Err("Falta cerrar una lista [ ] en el código.".into());
            }
            let v = self.value()?;
            self.ws();
            if self.b.get(self.i..self.i + 2) == Some(b"=>") {
                self.i += 2;
                let key = match &v {
                    Value::String(s) => {
                        has_str_key = true;
                        s.clone()
                    }
                    Value::Number(n) if n.is_i64() => {
                        let k = n.as_i64().unwrap();
                        auto = auto.max(k + 1);
                        k.to_string()
                    }
                    _ => return Err("Las claves de las listas deben ser textos o números.".into()),
                };
                let val = self.value()?;
                entries_list.push((Some(key), val));
            } else {
                let idx = auto;
                auto += 1;
                entries_list.push((Some(idx.to_string()), v));
            }
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(c) if c == close => {}
                _ => {
                    return Err(format!(
                        "Se esperaba ',' o '{}' en el código (cerca de «{}»).",
                        close as char,
                        self.slice_near()
                    ));
                }
            }
            if entries_list.len() > 200 {
                return Err("La lista es demasiado larga.".into());
            }
        }

        // Si todas las claves son 0..N-1 consecutivas, es una lista JSON; si no, objeto JSON
        let is_seq = !has_str_key
            && entries_list
                .iter()
                .enumerate()
                .all(|(idx, (k, _))| k.as_deref() == Some(&idx.to_string()));
        if is_seq {
            Ok(Value::Array(entries_list.into_iter().map(|(_, v)| v).collect()))
        } else {
            let mut map = Map::new();
            for (k, v) in entries_list {
                if let Some(ks) = k {
                    map.insert(ks, v);
                }
            }
            Ok(Value::Object(map))
        }
    }
}

struct ParsedCode {
    url: String,
    headers: Vec<(String, String)>,
    json: Option<Value>,
    form: Option<Value>,
    query: Option<Value>,
    body: Option<String>,
}

fn parse_code(code: &str) -> Result<ParsedCode, String> {
    static REQ_CALL: OnceLock<Regex> = OnceLock::new();
    if code.len() > 8000 {
        return Err("El código es demasiado largo (máx. 8000 caracteres).".into());
    }
    let mut res = ParsedCode {
        url: String::new(),
        headers: Vec::new(),
        json: None,
        form: None,
        query: None,
        body: None,
    };
    let opts = if let Some(m) = re(&REQ_CALL, r"(?i)->\s*request\s*\(").find(code) {
        let mut p = PhpLit::new(code, m.end());
        let _a1 = p.value()?;
        p.expect(b',')?;
        let a2 = p.value()?;
        if let Value::String(u) = a2 {
            res.url = u;
        }
        if p.peek() == Some(b',') {
            p.expect(b',')?;
            Some(p.value()?)
        } else {
            None
        }
    } else {
        let Some(pos) = code.find('[') else {
            return Err("No se encontró la llamada $client->request(…) ni una lista [ ] con las opciones.".into());
        };
        let mut p = PhpLit::new(code, pos);
        Some(p.value()?)
    };

    let Some(opts_val) = opts else {
        return Ok(res);
    };
    if !is_container(&opts_val) {
        return Err("El tercer parámetro de request() debe ser una lista [ ] con headers, json, form_params, query o body.".into());
    }
    for (k, v) in entries(&opts_val) {
        match k.as_str() {
            "headers" if is_container(v) => {
                for (hn, hv) in entries(v) {
                    if let Value::String(s) = hv {
                        res.headers.push((hn, s.clone()));
                    } else if let Value::Number(n) = hv {
                        res.headers.push((hn, n.to_string()));
                    }
                }
            }
            "json" if is_container(v) => res.json = Some(v.clone()),
            "form_params" if is_container(v) => res.form = Some(v.clone()),
            "query" if is_container(v) => res.query = Some(v.clone()),
            "body" => {
                if let Value::String(s) = v {
                    res.body = Some(s.clone());
                }
            }
            _ => {}
        }
    }
    Ok(res)
}

// ------------------------------------------------------------------ construcción y ejecución

struct Vars {
    key: String,
    model: String,
    prompt: String,
    system: String,
    last: String,
    messages: Value,
    temperature: Option<f64>,
    max_tokens: Option<i32>,
    request_type: String,
    entry_type: String,
    web: String,
}

fn build_vars(req: &Req, key: &str) -> Vars {
    let sys = req.system.trim().to_string();
    let turns = normalize_turns(req.messages.clone());
    let mut msgs = Vec::with_capacity(turns.len());
    for t in turns {
        let mut text = t.text;
        if !t.images.is_empty() || !t.docs.is_empty() {
            text.push_str("\n[attachment omitted: this API accepts text only]");
        }
        let role = if t.role == "assistant" { "assistant" } else { "user" };
        msgs.push(json!({ "role": role, "content": text }));
    }
    let last = msgs
        .iter()
        .rev()
        .find(|m| m["role"] == "user")
        .and_then(|m| m["content"].as_str())
        .unwrap_or("")
        .to_string();

    let mut prompt = if sys.is_empty() {
        String::new()
    } else {
        format!("{sys}\n\n---\n\n")
    };
    if msgs.len() == 1 {
        prompt.push_str(msgs[0]["content"].as_str().unwrap_or(""));
    } else {
        for m in &msgs {
            let hdr = if m["role"] == "assistant" {
                "### Assistant"
            } else {
                "### User"
            };
            prompt.push_str(&format!("{hdr}\n{}\n\n", m["content"].as_str().unwrap_or("")));
        }
        prompt = prompt.trim_end().to_string();
    }

    Vars {
        key: key.to_string(),
        model: req.model.clone(),
        prompt,
        system: sys,
        last,
        messages: Value::Array(msgs),
        temperature: req.temperature,
        max_tokens: req.max_tokens,
        request_type: "POST".to_string(),
        entry_type: "application/json".to_string(),
        web: String::new(),
    }
}

fn encode_rfc3986(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn subst_str(s: &str, v: &Vars, urlencode: bool) -> String {
    static PH: OnceLock<Regex> = OnceLock::new();
    re(
        &PH,
        r"\{\{\s*(key|token|model|prompt|system|last|temperature|max_tokens|web|request-type|entry-type)\s*\}\}",
    )
    .replace_all(s, |c: &regex::Captures| {
        let raw = match &c[1] {
            "key" | "token" => v.key.clone(),
            "model" => v.model.clone(),
            "prompt" => v.prompt.clone(),
            "system" => v.system.clone(),
            "last" => v.last.clone(),
            "temperature" => v.temperature.map_or_else(String::new, |t| t.to_string()),
            "max_tokens" => v.max_tokens.map_or_else(String::new, |m| m.to_string()),
            "web" => v.web.clone(),
            "request-type" => v.request_type.clone(),
            "entry-type" => v.entry_type.clone(),
            _ => String::new(),
        };
        if urlencode {
            encode_rfc3986(&raw)
        } else {
            raw
        }
    })
    .into_owned()
}

fn subst_node(node: &Value, v: &Vars) -> Value {
    static RE_MSGS: OnceLock<Regex> = OnceLock::new();
    static RE_OPT: OnceLock<Regex> = OnceLock::new();
    match node {
        Value::String(s) => {
            if re(&RE_MSGS, r"^\{\{\s*messages\s*\}\}$").is_match(s) {
                return v.messages.clone();
            }
            if let Some(m) = re(&RE_OPT, r"^\{\{\s*(temperature|max_tokens)\s*\}\}$").captures(s) {
                return match &m[1] {
                    "temperature" => v.temperature.map_or_else(|| json!(SKIP_MARKER), |t| json!(t)),
                    "max_tokens" => v.max_tokens.map_or_else(|| json!(SKIP_MARKER), |mt| json!(mt)),
                    _ => json!(SKIP_MARKER),
                };
            }
            Value::String(subst_str(s, v, false))
        }
        Value::Array(a) => Value::Array(
            a.iter()
                .map(|x| subst_node(x, v))
                .filter(|r| r.as_str() != Some(SKIP_MARKER))
                .collect(),
        ),
        Value::Object(m) => {
            let mut out = Map::new();
            for (k, x) in m {
                let r = subst_node(x, v);
                if r.as_str() != Some(SKIP_MARKER) {
                    out.insert(k.clone(), r);
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn build_query_string(val: &Value) -> String {
    let mut pairs = Vec::new();
    for (k, x) in entries(val) {
        let s = match x {
            Value::String(s) => s.clone(),
            Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
            Value::Number(n) => n.to_string(),
            Value::Null => String::new(),
            _ => continue,
        };
        pairs.push(format!("{}={}", encode_rfc3986(&k), encode_rfc3986(&s)));
    }
    pairs.join("&")
}

struct BuiltCustom {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: String,
}

fn build_legacy(c: &Value, key: &str, req: &Req) -> Result<BuiltCustom, String> {
    let v = build_vars(req, key);
    let mut url = subst_str(c.get("url").and_then(Value::as_str).unwrap_or(""), &v, true);
    let bt = c.get("bodyType").and_then(Value::as_str).unwrap_or("json");
    let tpl = c.get("body").and_then(Value::as_str).unwrap_or("");
    let mut body = String::new();
    let mut ct = String::new();

    match bt {
        "json" => {
            let t = if tpl.trim().is_empty() {
                json!({ "prompt": "{{prompt}}" })
            } else {
                serde_json::from_str::<Value>(tpl).unwrap_or_else(|_| json!({}))
            };
            body = subst_node(&t, &v).to_string();
            ct = "application/json; charset=UTF-8".to_string();
        }
        "form" => {
            body = subst_str(tpl, &v, true);
            ct = "application/x-www-form-urlencoded".to_string();
        }
        "text" => {
            body = subst_str(tpl, &v, false);
            ct = "text/plain; charset=UTF-8".to_string();
        }
        _ => {
            let t = if tpl.trim().is_empty() {
                json!({ "prompt": "{{prompt}}" })
            } else {
                serde_json::from_str::<Value>(tpl).unwrap_or_else(|_| json!({}))
            };
            let qs = build_query_string(&subst_node(&t, &v));
            if !qs.is_empty() {
                url.push(if url.contains('?') { '&' } else { '?' });
                url.push_str(&qs);
            }
        }
    }

    if body.len() > BODY_MAX || url.len() > 7500 {
        return Err("La conversación es demasiado grande para enviarla a esta API.".into());
    }

    let mut headers = vec![("Accept".to_string(), "application/json, text/plain;q=0.8".to_string())];
    if !ct.is_empty() {
        headers.push(("Content-Type".to_string(), ct));
    }
    for ln in c.get("headers").and_then(Value::as_str).unwrap_or("").lines() {
        if ln.trim().is_empty() {
            continue;
        }
        let sub: String = subst_str(ln, &v, false)
            .chars()
            .filter(|ch| !matches!(*ch, '\u{0}'..='\u{1F}' | '\u{7F}'))
            .collect();
        if let Some((hn, hv)) = sub.split_once(':') {
            let lname = hn.trim().to_ascii_lowercase();
            headers.retain(|(k, _)| k.to_ascii_lowercase() != lname);
            headers.push((hn.trim().to_string(), hv.trim().to_string()));
        }
    }
    Ok(BuiltCustom {
        method: "POST".to_string(),
        url,
        headers,
        body,
    })
}

fn build_code(c: &Value, key: &str, req: &Req) -> Result<BuiltCustom, String> {
    let p = parse_code(c.get("code").and_then(Value::as_str).unwrap_or(""))?;
    let mut v = build_vars(req, key);
    v.request_type = c
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("POST")
        .to_string();
    v.entry_type = c
        .get("entryType")
        .and_then(Value::as_str)
        .unwrap_or("application/json")
        .to_string();

    let cfg_url = c.get("url").and_then(Value::as_str).unwrap_or("");
    let raw_url = if cfg_url.trim().is_empty() { &p.url } else { cfg_url };
    let mut url = subst_str(raw_url, &v, true);
    v.web = url.clone();

    let method = match v.request_type.to_ascii_uppercase().as_str() {
        "GET" => "GET".to_string(),
        _ => "POST".to_string(),
    };

    let mut headers = vec![("Accept".to_string(), "application/json, text/plain;q=0.8".to_string())];
    let mut has_ct = false;
    for (hn, hv) in &p.headers {
        let val: String = subst_str(hv, &v, false)
            .chars()
            .filter(|ch| !matches!(*ch, '\u{0}'..='\u{1F}' | '\u{7F}'))
            .collect();
        let lname = hn.to_ascii_lowercase();
        if lname == "content-type" {
            has_ct = true;
        }
        headers.retain(|(k, _)| k.to_ascii_lowercase() != lname);
        headers.push((hn.clone(), val));
    }

    let mut body = String::new();
    let mut ct = String::new();
    if method == "POST" {
        if let Some(j) = &p.json {
            body = subst_node(j, &v).to_string();
            ct = "application/json".to_string();
        } else if let Some(f) = &p.form {
            body = build_query_string(&subst_node(f, &v));
            ct = "application/x-www-form-urlencoded".to_string();
        } else if let Some(b) = &p.body {
            body = subst_str(b, &v, false);
            ct = v.entry_type.clone();
        }
        if !ct.is_empty() && !has_ct {
            let full_ct = if ct == "application/json" {
                "application/json; charset=UTF-8".to_string()
            } else {
                ct
            };
            headers.push(("Content-Type".to_string(), full_ct));
        }
    }
    if let Some(q) = &p.query {
        let qs = build_query_string(&subst_node(q, &v));
        if !qs.is_empty() {
            url.push(if url.contains('?') { '&' } else { '?' });
            url.push_str(&qs);
        }
    }
    if body.len() > BODY_MAX || url.len() > 7500 {
        return Err("La conversación es demasiado grande para enviarla a esta API (prueba «Simplificar entrada» o reduce el contexto).".into());
    }
    Ok(BuiltCustom {
        method,
        url,
        headers,
        body,
    })
}

fn make_request(c: &Value, key: &str, req: &Req) -> Result<BuiltCustom, String> {
    if !c.get("code").and_then(Value::as_str).unwrap_or("").trim().is_empty() {
        build_code(c, key, req)
    } else {
        build_legacy(c, key, req)
    }
}

async fn exec_custom(built: &BuiltCustom, timeout_secs: u64) -> Result<(u16, String, String), String> {
    let client = guarded_client(&built.url).await?;
    let mut rb = if built.method == "GET" {
        client.get(&built.url)
    } else {
        client.post(&built.url).body(built.body.clone())
    }
    .timeout(Duration::from_secs(timeout_secs));
    for (k, v) in &built.headers {
        rb = rb.header(k.as_str(), v.as_str());
    }
    match rb.send().await {
        Ok(mut resp) => {
            let status = resp.status().as_u16();
            let body = read_limited(&mut resp, 2_000_000).await;
            Ok((status, body, String::new()))
        }
        Err(e) => Ok((0, String::new(), clean_str(&e.to_string(), 160))),
    }
}

fn path_get<'a>(mut data: &'a Value, path: &str) -> Option<&'a Value> {
    static BRACKET: OnceLock<Regex> = OnceLock::new();
    let norm = re(&BRACKET, r"\[(\d+)\]").replace_all(path, ".$1");
    for seg in norm.split('.') {
        if seg.is_empty() {
            continue;
        }
        data = match data {
            Value::Object(m) => m.get(seg)?,
            Value::Array(a) => {
                let idx: usize = seg.parse().ok()?;
                a.get(idx)?
            }
            _ => return None,
        };
    }
    Some(data)
}

fn extract_text(v: Option<&Value>) -> String {
    let Some(val) = v else {
        return String::new();
    };
    match val {
        Value::String(s) => s.clone(),
        Value::Object(m) => {
            for k in ["content", "text", "message", "answer"] {
                if let Some(Value::String(s)) = m.get(k) {
                    return s.clone();
                }
            }
            let mut parts = Vec::new();
            for x in m.values() {
                let t = match x {
                    Value::String(s) => s.as_str(),
                    Value::Object(sub) => sub.get("text").and_then(Value::as_str).unwrap_or(""),
                    _ => "",
                };
                if !t.is_empty() {
                    parts.push(t);
                }
            }
            parts.join("\n")
        }
        Value::Array(a) => {
            let mut parts = Vec::new();
            for x in a {
                let t = match x {
                    Value::String(s) => s.as_str(),
                    Value::Object(sub) => sub.get("text").and_then(Value::as_str).unwrap_or(""),
                    _ => "",
                };
                if !t.is_empty() {
                    parts.push(t);
                }
            }
            parts.join("\n")
        }
        _ => String::new(),
    }
}

pub fn extract(body: &str, path: &str) -> (String, String) {
    let Ok(j) = serde_json::from_str::<Value>(body) else {
        return (body.trim().to_string(), String::new());
    };
    if !is_container(&j) {
        return (body.trim().to_string(), String::new());
    }
    let mut text = String::new();
    if !path.is_empty() && path != "auto" {
        text = extract_text(path_get(&j, path));
    } else {
        for p in AUTO_PATHS {
            let t = extract_text(path_get(&j, p));
            if !t.trim().is_empty() {
                text = t;
                break;
            }
        }
    }
    let mut err_msg = String::new();
    if text.trim().is_empty() {
        let e = j
            .get("error")
            .or_else(|| j.get("message"))
            .or_else(|| j.get("detail"))
            .or_else(|| j.get("data").and_then(|d| d.get("error")));
        err_msg = match e {
            Some(Value::String(s)) => s.clone(),
            Some(v) => extract_text(Some(v)),
            None => String::new(),
        };
        if err_msg.is_empty() {
            if let Some(st) = j.get("status").and_then(Value::as_str) {
                if !st.eq_ignore_ascii_case("OK") {
                    err_msg = format!("status {st}");
                }
            }
        }
    }
    (text, clean_str(&err_msg, 300))
}

pub async fn run_custom(
    prov: &Provider,
    key: &str,
    req: &Req,
    emit: &mut (dyn FnMut(Ev) -> bool + Send),
) {
    let empty = Value::Object(Map::new());
    let c = prov.custom.as_ref().filter(|v| v.is_object()).unwrap_or(&empty);
    let built = match make_request(c, key, req) {
        Ok(b) => b,
        Err(m) => {
            emit(Ev::Error(clean_str(&m, 300), 0));
            return;
        }
    };
    let (status, body, cerr) = match exec_custom(&built, 120).await {
        Ok(r) => r,
        Err(m) => {
            emit(Ev::Error(clean_str(&m, 300), 0));
            return;
        }
    };
    if !(200..300).contains(&status) {
        let info = error_info(&body, status, &cerr);
        emit(Ev::Error(info.message, i64::from(status)));
        return;
    }
    let path = c.get("responsePath").and_then(Value::as_str).unwrap_or("");
    let (text, api_err) = extract(&body, path);
    if text.trim().is_empty() {
        let suffix = if api_err.is_empty() {
            ". Revisa la ruta de la respuesta con el botón «Probar la API» en Ajustes.".to_string()
        } else {
            format!(": {api_err}")
        };
        emit(Ev::Error(
            format!("La API respondió, pero no se encontró texto en la respuesta{suffix}"),
            0,
        ));
        return;
    }
    if emit(Ev::Delta(text)) {
        let _ = emit(Ev::Done("stop".to_string()));
    }
}

/// POST `ai/custom-test` `{providerId?, key?, model?, custom:{…}}`.
pub async fn custom_test(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    if !state
        .limiter
        .allow("ai_custom_test", &user.id, 12, Duration::from_secs(60))
    {
        return Err(err(
            429,
            json!({ "error": "Demasiadas pruebas seguidas. Espera un momento." }),
        ));
    }
    let b = body_json(&ctx.json_body().await?);
    let (cfg, _origin) = clean(b.get("custom")).map_err(AppError::BadRequest)?;
    let mut key = b
        .get("key")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if key.is_empty() {
        let pid = clean_id(b.get("providerId"));
        if !pid.is_empty() {
            key = load_key(state, &user.id, &pid).await?.unwrap_or_default();
        }
    }
    if needs_key(Some(&cfg)) && key.is_empty() {
        return Err(AppError::BadRequest(
            "Escribe la API key para probar la API.".into(),
        ));
    }
    let model = {
        let m = clean_model(b.get("model"));
        if m.is_empty() { "default".to_string() } else { m }
    };
    let req = Req {
        model,
        system: String::new(),
        messages: vec![crate::ai::ChatMsg {
            role: "user".to_string(),
            text: "Reply with only the word: OK".to_string(),
            images: Vec::new(),
            docs: Vec::new(),
        }],
        temperature: None,
        max_tokens: None,
        reasoning: false,
    };

    let built = match make_request(&cfg, &key, &req) {
        Ok(b) => b,
        Err(m) => return Ok(json_ok(json!({ "ok": false, "error": clean_str(&m, 300) }))),
    };
    let (status, buf, cerr) = match exec_custom(&built, 60).await {
        Ok(r) => r,
        Err(m) => return Ok(json_ok(json!({ "ok": false, "error": clean_str(&m, 300) }))),
    };
    let mut raw = buf.clone();
    if !key.is_empty() {
        raw = raw.replace(&key, "••••");
    }
    raw = cut_chars(&raw, 1800);
    if !(200..300).contains(&status) {
        let msg = if cerr.is_empty() {
            format!("HTTP {status}")
        } else {
            format!("HTTP {status} · {}", clean_str(&cerr, 120))
        };
        return Ok(json_ok(json!({
            "ok": false,
            "status": status,
            "error": msg,
            "raw": raw,
        })));
    }
    let path = cfg.get("responsePath").and_then(Value::as_str).unwrap_or("");
    let (text, api_err) = extract(&buf, path);
    let ok = !text.trim().is_empty();
    let error = if ok {
        String::new()
    } else if !api_err.is_empty() {
        api_err
    } else {
        "No se encontró texto: indica la ruta de la respuesta (p. ej. data.message).".to_string()
    };
    Ok(json_ok(json!({
        "ok": ok,
        "status": status,
        "text": cut_chars(&text, 600),
        "error": error,
        "raw": raw,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsea_codigo_guzzle_y_construye_peticion() {
        let code = r#"$client->request('POST', 'https://api.example.com/chat', [
            'headers' => ['Authorization' => 'Bearer {{token}}'],
            'json' => ['model' => '{{model}}', 'messages' => '{{messages}}', 'temperature' => '{{temperature}}'],
        ]);"#;
        let (cfg, origin) = clean(Some(&json!({
            "url": "https://api.example.com/chat",
            "method": "POST",
            "entryType": "application/json",
            "code": code,
            "responsePath": "data.reply_text",
        })))
        .unwrap();
        assert_eq!(origin, "https://api.example.com");
        let req = Req {
            model: "m1".into(),
            system: String::new(),
            messages: vec![crate::ai::ChatMsg {
                role: "user".into(),
                text: "hola".into(),
                images: vec![],
                docs: vec![],
            }],
            temperature: None,
            max_tokens: None,
            reasoning: false,
        };
        let built = make_request(&cfg, "secret123", &req).unwrap();
        assert_eq!(built.method, "POST");
        assert!(built.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer secret123"));
        let jb: Value = serde_json::from_str(&built.body).unwrap();
        assert_eq!(jb["model"], "m1");
        assert!(jb.get("temperature").is_none()); // marcador opcional omitido
        assert_eq!(jb["messages"][0]["content"], "hola");
    }

    #[test]
    fn rechaza_variables_php_y_cabeceras_sin_token() {
        let bad_var = r#"$client->request('POST', 'https://api.example.com', ['json' => ['x' => "$secret"]]);"#;
        assert!(clean(Some(&json!({ "url": "https://api.example.com", "code": bad_var }))).is_err());

        let bad_hdr = r#"$client->request('POST', 'https://api.example.com', ['headers' => ['Authorization' => 'Bearer hardcoded']]);"#;
        assert!(clean(Some(&json!({ "url": "https://api.example.com", "code": bad_hdr }))).is_err());
    }

    #[test]
    fn extrae_respuesta_con_ruta_o_auto() {
        let body = r#"{"data":{"choices":[{"message":{"content":"Hola mundo"}}]}}"#;
        let (t, _) = extract(body, "");
        assert_eq!(t, "Hola mundo");
        let (t2, _) = extract(body, "data.choices[0].message.content");
        assert_eq!(t2, "Hola mundo");
    }
}
