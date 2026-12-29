//! Saneadores de los recursos de datos. Port de `lp_clean_*` (_lib.php) y de `_panel.php`:
//! lista blanca de claves, tipos, topes de tamaño y valores por defecto. El cliente nunca escribe sin pasar por aquí.
//!
//! Desviaciones conocidas respecto a PHP (por restricciones de PostgreSQL):
//! - Se descartan secciones con id repetido (el primero gana); las alarmas con id repetido reciben uno nuevo.
//! - Los años de fecha empiezan en 1 (PostgreSQL no tiene año 0).
//! - Las zonas horarias se validan por formato, no contra la base de datos de zonas.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::infra::util::*;

const MAX_NOTES: usize = 200;
const NOTE_CHARS: usize = 20_000;
const MAX_TASKS: usize = 500;
const MAX_COUNTDOWNS: usize = 30;
const MAX_MODES: usize = 6;
const PANEL_WIDGETS: [&str; 4] = ["modes", "news", "notes", "events"];
const MS_2000: i64 = 946_684_800_000;
const MS_2100: i64 = 4_102_444_800_000;

fn clamp_i32(n: i64) -> i32 {
    n.clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

// ------------------------------------------------------------------ enlaces

#[derive(Debug, Clone)]
pub struct Link {
    pub id: String,
    pub name: String,
    pub url: String,
    pub img: String,
    /// Fecha de alta en ms; 0 = sin fecha.
    pub added: i64,
}

pub fn link(v: &Value) -> Option<Link> {
    if !is_container(v) {
        return None;
    }
    let url = safe_http_url(v.get("url"), 2048)?;
    let mut id = clean_id(v.get("id"));
    if id.is_empty() {
        id = random_hex(8);
    }
    let mut name = text_of(v.get("name"), 120);
    if name.is_empty() {
        name = url.clone();
    }
    let added = v.get("added").map_or(0, php_int).max(0);
    Some(Link {
        id,
        name,
        img: safe_img(v.get("img")),
        url,
        added,
    })
}

pub fn link_list(v: &Value, max: usize) -> Vec<Link> {
    let mut out = Vec::new();
    for l in values(v) {
        if let Some(c) = link(l) {
            out.push(c);
            if out.len() >= max {
                break;
            }
        }
    }
    out
}

/// links: { idSección: [enlace, …] } (máx. 100 secciones y 500 enlaces por sección).
pub fn links(v: &Value) -> Vec<(String, Vec<Link>)> {
    let mut out = Vec::new();
    for (k, list) in entries(v) {
        let id = clean_id_str(&k);
        if id.is_empty() {
            continue;
        }
        out.push((id, link_list(list, 500)));
        if out.len() >= 100 {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct Section {
    pub id: String,
    pub name: String,
    pub order: i32,
}

pub fn sections(v: &Value) -> Vec<Section> {
    let mut out: Vec<Section> = Vec::new();
    let mut seen = HashSet::new();
    for s in values(v) {
        if !is_container(s) {
            continue;
        }
        let id = clean_id(s.get("id"));
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let name = text_of(s.get("name"), 80);
        let order = isset(s, "order").map_or(out.len() as i64, php_int);
        out.push(Section {
            name: if name.is_empty() { id.clone() } else { name },
            id,
            order: clamp_i32(order),
        });
        if out.len() >= 100 {
            break;
        }
    }
    out
}

fn icon_name(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s))
            if (1..=40).contains(&s.len())
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') =>
        {
            s.clone()
        }
        _ => "tab_group".to_string(),
    }
}

#[derive(Debug, Clone)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub links: Vec<Link>,
    pub created: i64,
    pub opens: i32,
    pub last_opened: i64,
    pub open_log: Vec<i64>,
}

pub fn groups(v: &Value) -> Vec<Group> {
    let mut out = Vec::new();
    for g in values(v) {
        if !is_container(g) {
            continue;
        }
        let mut id = clean_id(g.get("id"));
        if id.is_empty() {
            id = random_hex(8);
        }
        let log: Vec<i64> = g
            .get("openLog")
            .map(values)
            .unwrap_or_default()
            .into_iter()
            .take(40)
            .filter(|ts| numeric_f64(ts).is_some())
            .map(php_int)
            .filter(|n| *n > 0)
            .collect();
        out.push(Group {
            id,
            name: text_of(g.get("name"), 80),
            description: text_of(g.get("description"), 300),
            icon: icon_name(g.get("icon")),
            links: link_list(g.get("links").unwrap_or(&NULL), 100),
            created: g.get("created").map_or(0, php_int),
            opens: clamp_i32(g.get("opens").map_or(0, php_int).max(0)),
            last_opened: g.get("lastOpened").map_or(0, php_int).max(0),
            open_log: log,
        });
        if out.len() >= 200 {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct Search {
    pub q: String,
    pub ts: i64,
}

pub fn searches(v: &Value, max: usize) -> Vec<Search> {
    let mut out = Vec::new();
    for h in values(v) {
        match h {
            Value::String(s) => {
                let q = clean_str(s, 200);
                if q.is_empty() {
                    continue;
                }
                out.push(Search { q, ts: 0 });
            }
            Value::Object(_) | Value::Array(_) => {
                let q_src = ["q", "query", "text"].iter().find_map(|k| isset(h, k));
                let q = text_of(q_src, 200);
                if q.is_empty() {
                    continue;
                }
                let ts_src = ["ts", "timestamp"].iter().find_map(|k| isset(h, k));
                out.push(Search {
                    q,
                    ts: ts_src.map_or(0, php_int).max(0),
                });
            }
            _ => {}
        }
        if out.len() >= max {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct HistoryItem {
    pub id: String,
    pub name: String,
    pub url: String,
    pub img: String,
    pub timestamp: i64,
}

pub fn history(v: &Value, max: usize) -> Vec<HistoryItem> {
    let mut out = Vec::new();
    for h in values(v) {
        if !is_container(h) {
            continue;
        }
        let Some(url) = safe_http_url(h.get("url"), 2048) else {
            continue;
        };
        let mut id = clean_id(h.get("id"));
        if id.is_empty() {
            id = random_hex(8);
        }
        out.push(HistoryItem {
            id,
            name: text_of(h.get("name"), 120),
            url,
            img: safe_img(h.get("img")),
            timestamp: h.get("timestamp").map_or(0, php_int),
        });
        if out.len() >= max {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct Usage {
    pub name: String,
    pub url: String,
    pub img: String,
    pub count: i32,
    pub last_used: i64,
}

/// usage: { url: {name,url,img,count,lastUsed} } acotado a `max` entradas (las más usadas).
pub fn usage(v: &Value, max: usize) -> Vec<Usage> {
    let mut out: Vec<Usage> = Vec::new();
    let is_object = matches!(v, Value::Object(_));
    for (k, u) in entries(v) {
        if !is_container(u) {
            continue;
        }
        let key_val = Value::String(k);
        let url_src = isset(u, "url").or(if is_object { Some(&key_val) } else { None });
        let Some(url) = safe_http_url(url_src, 2048) else {
            continue;
        };
        let name_src = isset(u, "name");
        let name = match name_src {
            Some(n) => clean_text(n, 120),
            None => clean_str(&url, 120),
        };
        let item = Usage {
            name,
            img: safe_img(u.get("img")),
            count: clamp_i32(u.get("count").map_or(0, php_int).max(0)),
            last_used: u.get("lastUsed").map_or(0, php_int).max(0),
            url: url.clone(),
        };
        if let Some(existing) = out.iter_mut().find(|x| x.url == url) {
            *existing = item;
        } else {
            out.push(item);
        }
    }
    if out.len() > max {
        out.sort_by(|a, b| {
            b.count
                .cmp(&a.count)
                .then_with(|| b.last_used.cmp(&a.last_used))
        });
        out.truncate(max);
    }
    out
}

// ------------------------------------------------------------------ notas, tareas, cuentas atrás

#[derive(Debug, Clone)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub body: String,
    pub pinned: bool,
    pub updated_at: i64,
}

pub fn notes(v: &Value) -> Vec<Note> {
    let mut out: Vec<Note> = Vec::new();
    let mut seen = HashSet::new();
    for n in values(v) {
        if !is_container(n) {
            continue;
        }
        let id = clean_id(n.get("id"));
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        out.push(Note {
            id,
            title: single_line(&text_of(n.get("title"), 120)),
            body: text_of(n.get("body"), NOTE_CHARS),
            pinned: n.get("pinned").is_some_and(php_bool),
            updated_at: n.get("updatedAt").map_or(0, php_int).clamp(0, MS_2100),
        });
        if out.len() >= MAX_NOTES {
            break;
        }
    }
    // Solo una nota destacada: la de mayor updatedAt (en empate, la última).
    let mut best: Option<usize> = None;
    let mut best_at = -1i64;
    for (i, n) in out.iter().enumerate() {
        if n.pinned && n.updated_at >= best_at {
            best = Some(i);
            best_at = n.updated_at;
        }
    }
    for (i, n) in out.iter_mut().enumerate() {
        n.pinned = Some(i) == best;
    }
    out
}

fn panel_date(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) if valid_date(s) => s.clone(),
        _ => String::new(),
    }
}

#[derive(Debug, Clone)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub done: bool,
    pub due: String,
    pub priority: String,
    pub order: i32,
    pub done_at: i64,
}

pub fn tasks(v: &Value) -> Vec<Task> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for t in values(v) {
        if !is_container(t) {
            continue;
        }
        let id = clean_id(t.get("id"));
        let title = single_line(&text_of(t.get("title"), 200));
        if id.is_empty() || title.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let done = t.get("done").is_some_and(php_bool);
        out.push(Task {
            id,
            title,
            done,
            due: panel_date(t.get("due")),
            priority: if t.get("priority").and_then(Value::as_str) == Some("high") {
                "high".to_string()
            } else {
                "normal".to_string()
            },
            order: clamp_i32(t.get("order").map_or(0, php_int).clamp(0, 1_000_000)),
            done_at: if done {
                t.get("doneAt").map_or(0, php_int).clamp(0, MS_2100)
            } else {
                0
            },
        });
        if out.len() >= MAX_TASKS {
            break;
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct Countdown {
    pub id: String,
    pub title: String,
    pub at: i64,
    pub emoji: String,
    pub archived: bool,
}

pub fn countdowns(v: &Value) -> Vec<Countdown> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for c in values(v) {
        if !is_container(c) {
            continue;
        }
        let id = clean_id(c.get("id"));
        let title = single_line(&text_of(c.get("title"), 80));
        let at = c.get("at").map_or(0, php_int);
        if id.is_empty() || title.is_empty() || !(MS_2000..=MS_2100).contains(&at) {
            continue;
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let emoji_raw = text_of(c.get("emoji"), 8);
        let emoji: String = emoji_raw
            .chars()
            .filter(|ch| {
                !(*ch <= '\u{1F}' || *ch == '\u{7F}' || matches!(*ch, '<' | '>' | '&' | '"' | '\''))
            })
            .collect();
        out.push(Countdown {
            id,
            title,
            at,
            emoji: trim_php(&emoji).to_string(),
            archived: c.get("archived").is_some_and(php_bool),
        });
        if out.len() >= MAX_COUNTDOWNS {
            break;
        }
    }
    out
}

// ------------------------------------------------------------------ planificador

#[derive(Debug, Clone)]
pub struct Block {
    pub id: String,
    pub kind: String,
    pub start: String,
    pub title: String,
    pub end: Option<String>,
    pub minutes: Option<i32>,
    pub remind: Vec<i32>,
}

#[derive(Debug, Clone)]
pub struct Exception {
    pub id: String,
    pub scope: String,
    pub key: String,
    pub label: String,
    pub off: bool,
    pub weekdays: Vec<i32>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone)]
pub struct Planner {
    /// `None` = hoy (se normaliza al lunes de su semana en SQL).
    pub anchor: Option<String>,
    pub mode: String,
    pub week: Vec<(i32, Vec<Block>)>,
    pub fortnight: Vec<(i32, Vec<Block>)>,
    pub exceptions: Vec<Exception>,
    pub notify_browser: bool,
    pub notify_email: bool,
}

fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.split_once(':')?;
    if h.is_empty()
        || h.len() > 2
        || m.len() != 2
        || !h.bytes().all(|b| b.is_ascii_digit())
        || !m.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let hv: u32 = h.parse().ok()?;
    let mv: u32 = m.parse().ok()?;
    if hv > 23 || mv > 59 {
        None
    } else {
        Some((hv, mv))
    }
}

/// `HH:MM` normalizada (dos dígitos) o `None`.
fn hhmm(v: Option<&Value>) -> Option<String> {
    let (h, m) = parse_hhmm(v?.as_str()?)?;
    Some(format!("{h:02}:{m:02}"))
}

fn to_min(hhmm: &str) -> i32 {
    parse_hhmm(hhmm).map_or(0, |(h, m)| (h * 60 + m) as i32)
}

fn word_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) if !s.is_empty() => s
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(40)
            .collect(),
        _ => String::new(),
    }
}

fn float_of(v: Option<&Value>, default: f64) -> f64 {
    match v {
        None | Some(Value::Null) => default,
        Some(x) => numeric_f64(x).unwrap_or_else(|| php_int(x) as f64),
    }
}

fn block(b: &Value) -> Option<Block> {
    if !is_container(b) {
        return None;
    }
    let kind = if b.get("type").and_then(Value::as_str) == Some("break") {
        "break"
    } else {
        "action"
    };
    let start = hhmm(b.get("start")).unwrap_or_else(|| "09:00".to_string());
    let mut id = word_id(b.get("id"));
    if id.is_empty() {
        id = format!("p{}", random_hex(5));
    }
    let title = single_line(&text_of(b.get("title"), 120));
    let (end, minutes) = if kind == "break" {
        let m = float_of(b.get("minutes"), 15.0).round() as i64;
        (None, Some(m.clamp(1, 600) as i32))
    } else {
        let s = to_min(&start);
        let e = hhmm(b.get("end"))
            .filter(|e| to_min(e) > s)
            .unwrap_or_else(|| {
                let m = (s + 30).min(1439);
                format!("{:02}:{:02}", m / 60, m % 60)
            });
        (Some(e), None)
    };
    let mut remind: Vec<i32> = Vec::new();
    for r in b.get("remind").map(values).unwrap_or_default() {
        if let Some(f) = numeric_f64(r) {
            let n = f.round() as i64;
            if (0..=1440).contains(&n) && !remind.contains(&(n as i32)) {
                remind.push(n as i32);
            }
        }
    }
    remind.sort_unstable();
    remind.truncate(4);
    Some(Block {
        id,
        kind: kind.to_string(),
        start,
        title,
        end,
        minutes,
        remind,
    })
}

fn blocks(v: &Value) -> Vec<Block> {
    let mut out = Vec::new();
    for b in values(v) {
        if let Some(c) = block(b) {
            out.push(c);
        }
        if out.len() >= 60 {
            break;
        }
    }
    out
}

fn days(map: Option<&Value>, from: i32, to: i32) -> Vec<(i32, Vec<Block>)> {
    let mut out = Vec::new();
    let Some(m) = map else {
        return out;
    };
    for i in from..=to {
        let v = match m {
            Value::Object(o) => o.get(&i.to_string()),
            Value::Array(a) => a.get(i as usize),
            _ => None,
        };
        if let Some(v) = v.filter(|x| !x.is_null()) {
            let b = blocks(v);
            if !b.is_empty() {
                out.push((i, b));
            }
        }
    }
    out
}

pub fn planner(data: &Value) -> Planner {
    let anchor = data
        .get("anchor")
        .and_then(Value::as_str)
        .filter(|s| valid_date(s))
        .map(str::to_string);
    let base = data.get("base").filter(|b| is_container(b));
    let mode = if base
        .and_then(|b| b.get("mode"))
        .and_then(Value::as_str)
        == Some("fortnight")
    {
        "fortnight"
    } else {
        "week"
    };

    let mut exceptions: Vec<Exception> = Vec::new();
    let mut seen = HashSet::new();
    if let Some(list) = data.get("exceptions") {
        for e in values(list) {
            if !is_container(e) {
                continue;
            }
            let scope = match e.get("scope").and_then(Value::as_str) {
                Some(s @ ("day" | "week" | "fortnight")) => s,
                _ => continue,
            };
            let key = match e.get("key").and_then(Value::as_str) {
                Some(k) if valid_date(k) => k.to_string(),
                _ => continue,
            };
            if !seen.insert(format!("{scope}|{key}")) {
                continue;
            }
            let off = e.get("off").is_some_and(php_bool);
            let mut weekdays: Vec<i32> = Vec::new();
            if scope != "day" {
                for w in e.get("weekdays").map(values).unwrap_or_default() {
                    let n = php_int(w);
                    if (1..=7).contains(&n) && !weekdays.contains(&(n as i32)) {
                        weekdays.push(n as i32);
                    }
                }
            }
            weekdays.sort_unstable();
            let mut id = word_id(e.get("id"));
            if id.is_empty() {
                id = format!("p{}", random_hex(5));
            }
            exceptions.push(Exception {
                id,
                scope: scope.to_string(),
                key,
                label: single_line(&text_of(e.get("label"), 40)),
                off,
                weekdays,
                blocks: if off {
                    Vec::new()
                } else {
                    e.get("blocks").map(blocks).unwrap_or_default()
                },
            });
            if exceptions.len() >= 500 {
                break;
            }
        }
    }

    let notify = data.get("notify").filter(|n| is_container(n));
    let notify_browser = match notify.and_then(|n| n.get("browser")) {
        Some(v) => php_bool(v),
        None => true,
    };
    let notify_email = notify
        .and_then(|n| n.get("email"))
        .is_some_and(php_bool);

    Planner {
        anchor,
        mode: mode.to_string(),
        week: days(base.and_then(|b| b.get("week")), 1, 7),
        fortnight: days(base.and_then(|b| b.get("fortnight")), 0, 13),
        exceptions,
        notify_browser,
        notify_email,
    }
}

// ------------------------------------------------------------------ configuración

#[derive(Debug, Clone)]
pub struct Alarm {
    pub id: String,
    pub time: String,
    pub label: String,
    pub days: Vec<i16>,
    pub date: String,
    pub kind: String,
    pub enabled: bool,
    pub armed_at: i64,
    pub sound: String,
    pub email_remind: bool,
    pub email_hours: i32,
    pub email_sent_at: i64,
    pub tz: String,
}

#[derive(Debug, Clone)]
pub struct Mode {
    pub id: String,
    pub name: String,
    pub sections: Option<Vec<String>>,
    pub groups: Option<Vec<String>>,
    pub pinned: Option<Vec<String>>,
    pub search: String,
    pub schedule: Option<Value>,
}

/// Configuración del usuario: `None` = clave no guardada (el cliente usa su valor por defecto).
#[derive(Debug, Clone, Default)]
pub struct UserConfig {
    pub auto_backup: Option<bool>,
    pub tutorial_done: Option<bool>,
    pub show_recent: Option<bool>,
    pub reduce_motion: Option<bool>,
    pub ai_recommendations: Option<bool>,
    pub hide_pinned: Option<bool>,
    pub hide_most_used: Option<bool>,
    pub theme: Option<String>,
    pub language: Option<String>,
    pub density: Option<String>,
    pub open_links_in: Option<String>,
    pub search_engine: Option<String>,
    pub max_history: Option<i32>,
    pub ai_last_run: Option<i64>,
    pub defaults_version: Option<i32>,
    pub default_section: Option<String>,
    pub sidebar_tabs: Option<Value>,
    pub panel: Option<Value>,
    /// (activeId, lista). `Some` aunque la lista esté vacía.
    pub modes: Option<(String, Vec<Mode>)>,
    pub news_prefs: Option<Value>,
    pub alarms: Option<Vec<Alarm>>,
    pub clock_prefs: Option<Value>,
    pub calc: Option<Value>,
    pub shortcuts: Option<Value>,
    pub folder_icons: Option<Vec<(String, String)>>,
    /// Bloque F: paleta, temas personalizados y fondo.
    pub appearance: Option<Value>,
}

fn enum_val(v: &Value, k: &str, allowed: &[&str], default: &str) -> Option<String> {
    let x = isset(v, k)?;
    Some(match x.as_str() {
        Some(s) if allowed.contains(&s) => s.to_string(),
        _ => default.to_string(),
    })
}

fn int_val(v: &Value, k: &str, min: Option<i64>, max: Option<i64>) -> Option<i64> {
    let mut n = php_int(isset(v, k)?);
    if let Some(lo) = min {
        n = n.max(lo);
    }
    if let Some(hi) = max {
        n = n.min(hi);
    }
    Some(n)
}

fn sound(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s))
            if (1..=24).contains(&s.len())
                && s.bytes().all(|b| {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-'
                }) =>
        {
            s.clone()
        }
        _ => String::new(),
    }
}

fn tz_name(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s))
            if (1..=64).contains(&s.len())
                && s.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'/' | b'+' | b'-')
                }) =>
        {
            s.clone()
        }
        _ => String::new(),
    }
}

/// `(is_int($x) || ctype_digit($x)) && 0 <= $x <= 6`, sin repetidos y ordenado.
fn weekday_list(v: Option<&Value>, lo: i64, hi: i64) -> Vec<i16> {
    let mut out: Vec<i16> = Vec::new();
    for d in v.map(values).unwrap_or_default() {
        let n = match d {
            Value::Number(n) if n.is_i64() || n.is_u64() => n.as_i64(),
            Value::String(s) if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) => {
                s.parse::<i64>().ok()
            }
            _ => None,
        };
        if let Some(n) = n {
            if (lo..=hi).contains(&n) && !out.contains(&(n as i16)) {
                out.push(n as i16);
            }
        }
    }
    out.sort_unstable();
    out
}

pub fn alarms(v: &Value) -> Vec<Alarm> {
    let mut out: Vec<Alarm> = Vec::new();
    let mut seen = HashSet::new();
    for a in values(v) {
        if !is_container(a) {
            continue;
        }
        let Some(time) = hhmm(a.get("time")) else {
            continue;
        };
        let date = match a.get("date").and_then(Value::as_str) {
            Some(d) if valid_date(d) => d.to_string(),
            _ => String::new(),
        };
        let days = if date.is_empty() {
            weekday_list(a.get("days"), 0, 6)
        } else {
            Vec::new()
        };
        let mut id = clean_id(a.get("id"));
        if id.is_empty() || !seen.insert(id.clone()) {
            id = format!("a{}", random_hex(4));
            seen.insert(id.clone());
        }
        let one_shot = !date.is_empty() || days.is_empty();
        let hours = a.get("emailHoursBefore").map_or(0, php_int).clamp(0, 168) as i32;
        out.push(Alarm {
            id,
            time,
            label: text_of(a.get("label"), 60),
            days,
            date,
            kind: if a.get("kind").and_then(Value::as_str) == Some("reminder") {
                "reminder".to_string()
            } else {
                "alarm".to_string()
            },
            enabled: match a.get("enabled") {
                None => true,
                Some(x) => php_bool(x),
            },
            armed_at: a.get("armedAt").map_or(0, php_int).max(0),
            sound: sound(a.get("sound")),
            email_remind: one_shot && a.get("emailRemind").is_some_and(php_bool),
            email_hours: if one_shot { hours } else { 0 },
            email_sent_at: a.get("emailSentAt").map_or(0, php_int).max(0),
            tz: tz_name(a.get("tz")),
        });
        if out.len() >= 50 {
            break;
        }
    }
    out
}

fn id_list(v: Option<&Value>, max: usize) -> Option<Vec<String>> {
    let v = v?;
    if !is_container(v) {
        return None; // null = «todo» (sin filtro)
    }
    let mut out: Vec<String> = Vec::new();
    for x in values(v) {
        let id = clean_id(Some(x));
        if !id.is_empty() && !out.contains(&id) {
            out.push(id);
        }
        if out.len() >= max {
            break;
        }
    }
    Some(out)
}

fn modes(d: &Value) -> (String, Vec<Mode>) {
    let mut list: Vec<Mode> = Vec::new();
    let mut ids: HashSet<String> = HashSet::new();
    if let Some(l) = d.get("list") {
        for m in values(l) {
            if !is_container(m) {
                continue;
            }
            let id = clean_id(m.get("id"));
            let name = single_line(&text_of(m.get("name"), 24));
            if id.is_empty() || name.is_empty() || ids.contains(&id) {
                continue;
            }
            ids.insert(id.clone());
            let mut schedule = None;
            if let Some(s) = m.get("schedule").filter(|s| is_container(s)) {
                let from = hhmm(s.get("from"));
                let to = hhmm(s.get("to"));
                let days = weekday_list(s.get("days"), 0, 6);
                if let (Some(from), Some(to)) = (from, to) {
                    if !days.is_empty() && from != to {
                        schedule = Some(json!({ "days": days, "from": from, "to": to }));
                    }
                }
            }
            list.push(Mode {
                id,
                name,
                sections: id_list(m.get("sections"), 300),
                groups: id_list(m.get("groups"), 300),
                pinned: id_list(m.get("pinned"), 300),
                search: match m.get("search").and_then(Value::as_str) {
                    Some(s @ ("web" | "imagenes" | "video")) => s.to_string(),
                    _ => String::new(),
                },
                schedule,
            });
            if list.len() >= MAX_MODES {
                break;
            }
        }
    }
    let active = clean_id(d.get("activeId"));
    let active = if !active.is_empty() && ids.contains(&active) {
        active
    } else {
        String::new()
    };
    (active, list)
}

fn panel(d: &Value) -> Value {
    let mut out = Map::new();
    for k in ["enabled", "collapsed"] {
        if let Some(x) = d.get(k) {
            out.insert(k.to_string(), Value::Bool(php_bool(x)));
        }
    }
    if let Some(w) = d.get("widgets").filter(|w| is_container(w)) {
        let mut m = Map::new();
        for k in PANEL_WIDGETS {
            if let Some(x) = w.get(k) {
                m.insert(k.to_string(), Value::Bool(php_bool(x)));
            }
        }
        out.insert("widgets".to_string(), Value::Object(m));
    }
    if let Some(o) = d.get("order").filter(|o| is_container(o)) {
        let mut list: Vec<String> = Vec::new();
        for id in values(o) {
            if let Some(s) = id.as_str() {
                if PANEL_WIDGETS.contains(&s) && !list.iter().any(|x| x == s) {
                    list.push(s.to_string());
                }
            }
        }
        for id in PANEL_WIDGETS {
            if !list.iter().any(|x| x == id) {
                list.push(id.to_string());
            }
        }
        out.insert("order".to_string(), json!(list));
    }
    if let Some(f) = d.get("folded").filter(|f| is_container(f)) {
        let mut list: Vec<String> = Vec::new();
        for id in values(f) {
            if let Some(s) = id.as_str() {
                if PANEL_WIDGETS.contains(&s) && !list.iter().any(|x| x == s) {
                    list.push(s.to_string());
                }
            }
        }
        out.insert("folded".to_string(), json!(list));
    }
    if let Some(n) = isset(d, "newsCount") {
        out.insert("newsCount".to_string(), json!(php_int(n).clamp(3, 5)));
    }
    if let Some(w) = isset(d, "width") {
        let s = match w.as_str() {
            Some("narrow") => "narrow",
            _ => "normal",
        };
        out.insert("width".to_string(), json!(s));
    }
    Value::Object(out)
}

fn calc(c: &Value) -> Value {
    let mut hist: Vec<Value> = Vec::new();
    for e in c.get("history").map(values).unwrap_or_default() {
        if !is_container(e) {
            continue;
        }
        let Some(Value::String(expr_raw)) = e.get("expr") else {
            continue;
        };
        let Some(val) = e.get("value").and_then(numeric_f64) else {
            continue;
        };
        let expr: String = expr_raw
            .chars()
            .filter(|ch| {
                ch.is_ascii_alphanumeric()
                    || matches!(
                        *ch,
                        'π' | '+' | '-' | '−' | '×' | '÷' | '^' | '(' | ')' | '%' | '!' | '.' | ',' | ';' | ' '
                    )
            })
            .take(300)
            .collect();
        if expr.is_empty() || !val.is_finite() {
            continue;
        }
        let angle = if e.get("angle").and_then(Value::as_str) == Some("rad") {
            "rad"
        } else {
            "deg"
        };
        hist.push(json!({ "expr": expr, "value": val, "angle": angle }));
        if hist.len() >= 30 {
            break;
        }
    }
    let mut mem = c.get("memory").and_then(numeric_f64).unwrap_or(0.0);
    if !mem.is_finite() || mem.abs() > 1e300 {
        mem = 0.0;
    }
    json!({
        "mode": if c.get("mode").and_then(Value::as_str) == Some("sci") { "sci" } else { "basic" },
        "angle": if c.get("angle").and_then(Value::as_str) == Some("rad") { "rad" } else { "deg" },
        "memory": mem,
        "history": hist,
    })
}

pub fn config(v: &Value) -> UserConfig {
    let mut c = UserConfig::default();
    if !is_container(v) {
        return c;
    }
    let flag = |k: &str| v.get(k).map(php_bool);
    c.auto_backup = flag("autoBackup");
    c.tutorial_done = flag("tutorialDone");
    c.show_recent = flag("showRecent");
    c.reduce_motion = flag("reduceMotion");
    c.ai_recommendations = flag("aiRecommendations");
    c.hide_pinned = flag("hidePinned");
    c.hide_most_used = flag("hideMostUsed");

    c.theme = enum_val(v, "theme", &["dark", "light", "system"], "dark");
    c.language = enum_val(v, "language", &["en", "zh-CN", "zh-TW", "ko", "de", "es", "fr", "it", "da", "ja", "pl", "ru", "bs", "ar", "no", "pt-BR", "th", "tr", "uk", "bn", "el", "vi", "auto"], "auto");
    c.density = enum_val(v, "density", &["comfortable", "compact"], "comfortable");
    c.open_links_in = enum_val(v, "openLinksIn", &["new", "same"], "new");
    c.search_engine = enum_val(
        v,
        "searchEngine",
        &["google", "duckduckgo", "bing", "brave", "ecosia", "yahoo", "perplexity"],
        "google",
    );

    c.max_history = int_val(v, "maxHistory", Some(1), Some(500)).map(|n| n as i32);
    c.ai_last_run = int_val(v, "aiRecommendationsLastRun", Some(0), None);
    c.defaults_version = int_val(v, "defaultsVersion", None, None).map(clamp_i32);

    if let Some(x) = isset(v, "defaultSection") {
        c.default_section = Some(clean_id(Some(x)));
    }
    if let Some(t) = isset(v, "sidebarTabs").filter(|t| is_container(t)) {
        let mut m = Map::new();
        for k in [
            "home", "groups", "files", "ai", "stats", "calculator", "clock", "news",
        ] {
            if let Some(x) = t.get(k) {
                m.insert(k.to_string(), Value::Bool(php_bool(x)));
            }
        }
        c.sidebar_tabs = Some(Value::Object(m));
    }
    if let Some(p) = isset(v, "panel").filter(|p| is_container(p)) {
        c.panel = Some(panel(p));
    }
    if let Some(m) = isset(v, "modes").filter(|m| is_container(m)) {
        c.modes = Some(modes(m));
    }
    if let Some(a) = isset(v, "appearance").filter(|a| is_container(a)) {
        c.appearance = Some(crate::account::appearance::appearance(a));
    }
    if let Some(n) = isset(v, "newsPrefs").filter(|n| is_container(n)) {
        c.news_prefs = Some(crate::services::news::clean_prefs_value(n));
    }
    if let Some(a) = isset(v, "alarms").filter(|a| is_container(a)) {
        c.alarms = Some(alarms(a));
    }
    if let Some(cp) = isset(v, "clockPrefs").filter(|c| is_container(c)) {
        let volume = isset(cp, "volume").map_or(80, php_int).clamp(0, 100);
        c.clock_prefs = Some(json!({
            "volume": volume,
            "timerSound": sound(cp.get("timerSound")),
            "timezone": tz_name(cp.get("timezone")),
        }));
    }
    if let Some(k) = isset(v, "calc").filter(|k| is_container(k)) {
        c.calc = Some(calc(k));
    }
    if let Some(s) = isset(v, "shortcuts").filter(|s| is_container(s)) {
        let mut m = Map::new();
        for (k, val) in entries(s) {
            if (1..=20).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphabetic()) {
                if let Value::String(sv) = val {
                    if sv.len() <= 20 {
                        m.insert(k, Value::String(clean_str(sv, 20)));
                    }
                }
            }
        }
        c.shortcuts = Some(Value::Object(m));
    }
    if let Some(f) = isset(v, "folderIcons").filter(|f| is_container(f)) {
        let mut out: Vec<(String, String)> = Vec::new();
        for (fid, img) in entries(f) {
            if !(10..=128).contains(&fid.len())
                || !fid
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                continue;
            }
            let mut clean = safe_img(Some(img));
            if clean.is_empty() {
                if let Value::String(s) = img {
                    if (1..=40).contains(&s.len())
                        && s.bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
                    {
                        clean = s.clone(); // nombre de icono (Material Symbols)
                    }
                }
            }
            if !clean.is_empty() {
                out.push((fid, clean));
            }
            if out.len() >= 500 {
                break;
            }
        }
        c.folder_icons = Some(out);
    }
    c
}
