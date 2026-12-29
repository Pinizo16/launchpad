//! Apariencia (Bloque F). Port de `app/api/_appearance.php`: lista blanca de claves, valores permitidos y topes de tamaño de
//! `config.appearance` (paleta, temas propios y fondo: color, degradado, URL https o imagen de Drive «Launchpad/Backgrounds»).

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::infra::util::*;

const CUSTOM_MAX: usize = 8;
const COLOR_KEYS: [&str; 4] = ["bg", "card", "text", "accent"];
const BG_TYPES: [&str; 4] = ["none", "color", "gradient", "image"];

/// `#rrggbb` en minúsculas; `def` si no es válido.
fn hex(v: Option<&Value>, def: &str) -> String {
    match v {
        Some(Value::String(s))
            if s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            s.to_ascii_lowercase()
        }
        _ => def.to_string(),
    }
}

/// Identificador corto (letras ASCII, números, `-` y `_`). Vacío si no es válido.
fn short_id(v: Option<&Value>, max: usize) -> String {
    match v {
        Some(Value::String(s))
            if (1..=max).contains(&s.len())
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
        {
            s.clone()
        }
        _ => String::new(),
    }
}

/// Id de archivo de Drive (`root` no vale: es una carpeta).
fn file_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s))
            if (10..=128).contains(&s.len())
                && s != "root"
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
        {
            s.clone()
        }
        _ => String::new(),
    }
}

/// URL https sin espacios, comillas ni barras invertidas (se usa dentro de `url("…")` de CSS).
fn https_url(v: Option<&Value>) -> String {
    let s = match v {
        Some(Value::String(s)) => trim_php(s),
        _ => return String::new(),
    };
    let lower = s.to_ascii_lowercase();
    if s.is_empty() || s.len() > 2000 || !lower.starts_with("https://") {
        return String::new();
    }
    let rest = &s[8..];
    if rest.is_empty()
        || rest
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\'' | '\\' | '<' | '>'))
    {
        return String::new();
    }
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.starts_with(':') || host.starts_with('@') {
        return String::new();
    }
    s.to_string()
}

fn int_in(v: Option<&Value>, min: i64, max: i64, def: i64) -> i64 {
    match v.and_then(numeric_f64) {
        Some(f) if f.is_finite() => (f.round() as i64).clamp(min, max),
        _ => def,
    }
}

/// Sanea `config.appearance`. Solo se procesan las claves presentes.
pub fn appearance(d: &Value) -> Value {
    let mut out = Map::new();
    if !is_container(d) {
        return Value::Object(out);
    }
    if d.get("preset").is_some() {
        out.insert("preset".into(), json!(short_id(d.get("preset"), 48)));
    }
    if let Some(list) = isset(d, "custom").filter(|c| is_container(c)) {
        let mut res: Vec<Value> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for c in values(list) {
            if !is_container(c) || res.len() >= CUSTOM_MAX {
                continue;
            }
            let id = short_id(c.get("id"), 48);
            if id.is_empty() || seen.contains(&id) {
                continue;
            }
            let cc = c.get("colors").filter(|x| is_container(x));
            let mut colors = Map::new();
            let mut ok = true;
            for k in COLOR_KEYS {
                let h = hex(cc.and_then(|x| x.get(k)), "");
                if h.is_empty() {
                    ok = false; // un tema sin los cuatro colores no es utilizable
                    break;
                }
                colors.insert(k.to_string(), json!(h));
            }
            if !ok {
                continue;
            }
            let mut name = clean_text(c.get("name").unwrap_or(&Value::Null), 40);
            if name.is_empty() {
                name = "Tema".into();
            }
            let base = if c.get("base").and_then(Value::as_str) == Some("light") {
                "light"
            } else {
                "dark"
            };
            seen.insert(id.clone());
            res.push(json!({ "id": id, "name": name, "base": base, "colors": Value::Object(colors) }));
        }
        out.insert("custom".into(), Value::Array(res));
    }
    if let Some(b) = isset(d, "bg").filter(|b| is_container(b)) {
        let ty = match b.get("type").and_then(Value::as_str) {
            Some(t) if BG_TYPES.contains(&t) => t,
            _ => "none",
        };
        let src = if b.get("src").and_then(Value::as_str) == Some("drive") {
            "drive"
        } else {
            "remote"
        };
        let url = https_url(b.get("url"));
        let fid = file_id(b.get("fileId"));
        let ty = if ty == "image" && ((src == "remote" && url.is_empty()) || (src == "drive" && fid.is_empty())) {
            "none" // imagen sin URL válida o sin archivo de Drive
        } else {
            ty
        };
        out.insert(
            "bg".into(),
            json!({
                "type": ty,
                "color": hex(b.get("color"), "#1c1f26"),
                "from": hex(b.get("from"), "#312e81"),
                "to": hex(b.get("to"), "#0f172a"),
                "angle": int_in(b.get("angle"), 0, 360, 135),
                "src": src,
                "url": url,
                "fileId": fid,
                "opacity": int_in(b.get("opacity"), 5, 100, 100),
                "blur": int_in(b.get("blur"), 0, 40, 0),
            }),
        );
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_validates_colors_and_urls() {
        let v = appearance(&json!({
            "preset": "ocean",
            "custom": [
                { "id": "c1", "name": "T", "base": "light",
                  "colors": { "bg": "#FFFFFF", "card": "#eeeeee", "text": "#111111", "accent": "#ff0000" } },
                { "id": "c2", "colors": { "bg": "red" } },
            ],
            "bg": { "type": "image", "src": "remote", "url": "https://example.com/a.jpg", "opacity": 500, "blur": -3 },
        }));
        assert_eq!(v["preset"], "ocean");
        assert_eq!(v["custom"].as_array().unwrap().len(), 1);
        assert_eq!(v["custom"][0]["colors"]["bg"], "#ffffff");
        assert_eq!(v["bg"]["opacity"], 100);
        assert_eq!(v["bg"]["blur"], 0);
        let bad = appearance(&json!({ "bg": { "type": "image", "src": "remote", "url": "http://x.com/a.jpg" } }));
        assert_eq!(bad["bg"]["type"], "none");
        let quote = appearance(&json!({ "bg": { "type": "image", "url": "https://x.com/a\"b.jpg" } }));
        assert_eq!(quote["bg"]["type"], "none");
    }

    #[test]
    fn drive_image_needs_a_file_id() {
        let ok = appearance(&json!({ "bg": { "type": "image", "src": "drive", "fileId": "1AbCdEfGhIjKlMnOp" } }));
        assert_eq!(ok["bg"]["type"], "image");
        assert_eq!(ok["bg"]["fileId"], "1AbCdEfGhIjKlMnOp");
        let none = appearance(&json!({ "bg": { "type": "image", "src": "drive", "fileId": "root" } }));
        assert_eq!(none["bg"]["type"], "none");
        let bad = appearance(&json!({ "bg": { "type": "image", "src": "drive", "fileId": "../../x" } }));
        assert_eq!(bad["bg"]["type"], "none");
    }
}
