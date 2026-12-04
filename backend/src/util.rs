//! Utilidades que reproducen el comportamiento de PHP sobre JSON decodificado
//! (`is_array`, `(int)`, `(bool)`, `lp_clean_text`, `lp_clean_id`, `lp_safe_http_url`, `lp_safe_img`).

use rand::RngCore;
use serde_json::Value;

/// `null` estático para poder devolver `&Value` por defecto.
pub static NULL: Value = Value::Null;

pub fn random_hex(n: usize) -> String {
    let mut buf = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

pub fn unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Equivale a `is_array` de PHP: objeto o lista JSON.
pub fn is_container(v: &Value) -> bool {
    matches!(v, Value::Object(_) | Value::Array(_))
}

/// `foreach ($v as $k => $x)`: objetos por clave, listas por índice.
pub fn entries(v: &Value) -> Vec<(String, &Value)> {
    match v {
        Value::Object(m) => m.iter().map(|(k, x)| (k.clone(), x)).collect(),
        Value::Array(a) => a.iter().enumerate().map(|(i, x)| (i.to_string(), x)).collect(),
        _ => Vec::new(),
    }
}

/// `foreach ($v as $x)`.
pub fn values(v: &Value) -> Vec<&Value> {
    match v {
        Value::Object(m) => m.values().collect(),
        Value::Array(a) => a.iter().collect(),
        _ => Vec::new(),
    }
}

/// `isset($v[$k])`: la clave existe y no es null.
pub fn isset<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    v.get(k).filter(|x| !x.is_null())
}

/// `(bool)$x` de PHP.
pub fn php_bool(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map_or(true, |f| f != 0.0),
        Value::String(s) => !(s.is_empty() || s == "0"),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn f64_to_i64(f: f64) -> i64 {
    if f.is_finite() {
        f as i64
    } else {
        0
    }
}

/// `(int)$x` de PHP (las cadenas se leen por su prefijo numérico).
pub fn php_int(v: &Value) -> i64 {
    match v {
        Value::Null => 0,
        Value::Bool(b) => *b as i64,
        Value::Number(n) => n
            .as_i64()
            .unwrap_or_else(|| n.as_f64().map_or(0, f64_to_i64)),
        Value::String(s) => str_to_int(s),
        Value::Array(a) => i64::from(!a.is_empty()),
        Value::Object(o) => i64::from(!o.is_empty()),
    }
}

fn str_to_int(s: &str) -> i64 {
    let t = s.trim_start();
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let ds = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let mut end = i;
    let mut float = false;
    if i < b.len() && b[i] == b'.' {
        let mut j = i + 1;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > i + 1 || end > ds {
            end = j;
            float = true;
            i = j;
        }
    }
    if end > ds && i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let mut j = i + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let es = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > es {
            end = j;
            float = true;
        }
    }
    if end == ds {
        return 0;
    }
    let num = &t[..end];
    if float {
        num.parse::<f64>().map_or(0, f64_to_i64)
    } else {
        num.parse::<i64>()
            .unwrap_or_else(|_| num.parse::<f64>().map_or(0, f64_to_i64))
    }
}

/// `is_numeric($x)` de PHP: devuelve el valor como f64 si es numérico.
pub fn numeric_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            let t = s.trim();
            let c = *t.as_bytes().first()?;
            if !(c.is_ascii_digit() || c == b'+' || c == b'-' || c == b'.') {
                return None;
            }
            t.parse::<f64>().ok()
        }
        _ => None,
    }
}

/// `trim()` de PHP (espacio, \t, \n, \r, \0, \x0B).
pub fn trim_php(s: &str) -> &str {
    s.trim_matches(|c| matches!(c, ' ' | '\t' | '\n' | '\r' | '\0' | '\x0B'))
}

/// `preg_replace('/[\r\n]+/', ' ', $s)` seguido de `trim`.
pub fn single_line(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_break = false;
    for c in s.chars() {
        if c == '\r' || c == '\n' {
            if !in_break {
                out.push(' ');
            }
            in_break = true;
        } else {
            in_break = false;
            out.push(c);
        }
    }
    trim_php(&out).to_string()
}

/// `lp_clean_text` sobre una cadena.
pub fn clean_str(s: &str, max: usize) -> String {
    let filtered: String = s
        .chars()
        .filter(|c| {
            !matches!(*c,
                '\u{0}'..='\u{8}' | '\u{B}' | '\u{C}' | '\u{E}'..='\u{1F}' | '\u{7F}')
        })
        .collect();
    trim_php(&filtered).chars().take(max).collect()
}

/// `lp_clean_text`: solo valores escalares; el resto da cadena vacía.
pub fn clean_text(v: &Value, max: usize) -> String {
    match v {
        Value::String(s) => clean_str(s, max),
        Value::Number(n) => clean_str(&n.to_string(), max),
        Value::Bool(true) => "1".to_string(),
        _ => String::new(),
    }
}

pub fn text_of(v: Option<&Value>, max: usize) -> String {
    v.map_or_else(String::new, |x| clean_text(x, max))
}

pub fn clean_id_str(s: &str) -> String {
    let n = s.chars().count();
    if (1..=64).contains(&n)
        && s.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
    {
        s.to_string()
    } else {
        String::new()
    }
}

/// `lp_clean_id`: cadena o entero con letras, números y `_ . : -` (1 a 64 caracteres).
pub fn clean_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => clean_id_str(s),
        Some(Value::Number(n)) if n.is_i64() || n.is_u64() => clean_id_str(&n.to_string()),
        _ => String::new(),
    }
}

/// `lp_safe_http_url` sobre una cadena.
pub fn safe_http_url_str(u: &str, max: usize) -> Option<String> {
    let u = trim_php(u).replace(' ', "%20");
    if u.is_empty() || u.len() > max {
        return None;
    }
    if u
        .chars()
        .any(|c| c <= ' ' || c == '\u{7f}' || c == '"' || c == '<' || c == '>' || c == '\\')
    {
        return None;
    }
    let lower = u.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &u[8..]
    } else if lower.starts_with("http://") {
        &u[7..]
    } else {
        return None;
    };
    let authority = rest
        .split(|c| c == '/' || c == '?' || c == '#')
        .next()
        .unwrap_or("");
    if authority.is_empty() {
        return None;
    }
    let hostport = authority.rsplit('@').next().unwrap_or("");
    let host = if hostport.starts_with('[') {
        hostport.split(']').next().unwrap_or("")
    } else {
        hostport.split(':').next().unwrap_or("")
    };
    if host.is_empty() || host == "[" {
        return None;
    }
    Some(u)
}

/// `lp_safe_http_url`: solo http(s); `None` si no es seguro.
pub fn safe_http_url(v: Option<&Value>, max: usize) -> Option<String> {
    match v {
        Some(Value::String(u)) => safe_http_url_str(u, max),
        _ => None,
    }
}

/// `lp_safe_img`: http(s), `data:image` raster en base64 o el proxy de Drive de Launchpad.
pub fn safe_img(v: Option<&Value>) -> String {
    let Some(Value::String(raw)) = v else {
        return String::new();
    };
    let u = trim_php(raw);
    if u.is_empty() || u.len() > 3_000_000 {
        return String::new();
    }
    let head: String = u.chars().take(80).collect::<String>().to_ascii_lowercase();
    for kind in [
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "x-icon",
        "vnd.microsoft.icon",
    ] {
        let prefix = format!("data:image/{kind};base64,");
        if head.starts_with(&prefix) {
            let b64 = &u[prefix.len()..];
            let ok = !b64.is_empty()
                && b64
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=');
            return if ok { u.to_string() } else { String::new() };
        }
    }
    if let Some(id) = u.strip_prefix("api/index.php?path=drive%2Fcontent&id=") {
        if (10..=128).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return u.to_string();
        }
    }
    safe_http_url_str(u, 2048).unwrap_or_default()
}

/// `YYYY-MM-DD` válida (año 1 en adelante, como `checkdate`).
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(|c| c.is_ascii_digit());
    if !(digits(0..4) && digits(5..7) && digits(8..10)) {
        return false;
    }
    let y: i32 = s[0..4].parse().unwrap_or(0);
    let m: u32 = s[5..7].parse().unwrap_or(0);
    let d: u32 = s[8..10].parse().unwrap_or(0);
    if y < 1 || !(1..=12).contains(&m) || d < 1 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let dim = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if leap {
                29
            } else {
                28
            }
        }
    };
    d <= dim
}
