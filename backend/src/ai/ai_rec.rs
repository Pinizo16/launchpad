//! Recomendaciones de cambios del panel (`ai/suggestions`, `ai/insights` y su cron) de `_ai.php`.
//!
//!   `GET  ai/suggestions`                       → `{ok, generatedAt, seen, items}`
//!   `POST ai/suggestions {seen|acceptId|clear}` → marca vistas, descarta una aceptada o rechaza todas
//!   `POST ai/insights {debug?}`                 → genera recomendaciones ahora con el modelo del sistema + reglas
//!   `cron_ai_recommendations(debug, force)`     → paso semanal del cron para usuarios con `aiRecommendations` activo

use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
    time::{Duration, Instant},
};

use axum::response::Response;
use chrono::{DateTime, TimeZone, Utc};
use regex::Regex;
use reqwest::Url;
use serde_json::{json, Map, Value};

use crate::{
    ai::{run as ai_run, ChatMsg, Ev, Provider, Req},
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google::now_secs,
    account::repo,
    infra::util::{
        clean_id, clean_text, is_container, php_bool, php_int, random_hex,
        safe_http_url, unix_ms, values,
    },
    AppState,
};

pub const REC_INTERVAL: i64 = 7 * 86_400;
pub const MAX_ITEMS: usize = 10;
pub const REJECT_DAYS: i64 = 60;
pub const UNUSED_DAYS: i64 = 90;
const MAX_ITEMS_STORED: usize = 30;
const MAX_REJECTED: usize = 300;

#[derive(Clone)]
pub struct Suggestions {
    pub generated_at: i64,
    pub last_run: i64,
    pub seen: bool,
    pub items: Vec<Value>,
    pub rejected: Map<String, Value>,
    pub debug: Option<Value>,
}

impl Suggestions {
    pub fn empty() -> Self {
        Self {
            generated_at: 0,
            last_run: 0,
            seen: true,
            items: Vec::new(),
            rejected: Map::new(),
            debug: None,
        }
    }
}

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_GATEWAY),
        body,
    )
}

/// Un elemento guardado, saneado como `lp_ai_suggestions_load`.
fn clean_item(it: &Value) -> Option<Value> {
    if !is_container(it) {
        return None;
    }
    let mut id = clean_id(it.get("id"));
    if id.is_empty() {
        id = format!("sg{}", random_hex(4));
    }
    let text = |k: &str, def: &str, max: usize| {
        let v = clean_text(it.get(k).unwrap_or(&Value::Null), max);
        if v.is_empty() && !def.is_empty() && it.get(k).is_none() {
            def.to_string()
        } else {
            v
        }
    };
    let payload = it
        .get("payload")
        .filter(|p| p.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some(json!({
        "id": id,
        "kind": text("kind", "add", 20),
        "type": text("type", "add_link", 40),
        "title": text("title", "", 160),
        "detail": text("detail", "", 400),
        "payload": payload,
        "key": text("key", "", 200),
    }))
}

pub async fn load(state: &AppState, uid: &str) -> Result<Suggestions, AppError> {
    let row = sqlx::query_as::<_, (i64, i64, bool, String, String, Option<String>)>(
        "SELECT generated_at, last_run, seen, items::text, rejected::text, debug::text \
         FROM ai_suggestions WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    let Some((generated_at, last_run, seen, items, rejected, debug)) = row else {
        return Ok(Suggestions::empty());
    };
    let items_v: Value = serde_json::from_str(&items).unwrap_or(Value::Null);
    let items: Vec<Value> = items_v
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_ITEMS_STORED)
        .filter_map(clean_item)
        .collect();
    let now = now_secs();
    let rej_v: Value = serde_json::from_str(&rejected).unwrap_or(Value::Null);
    let mut rejected = Map::new();
    for (k, v) in rej_v.as_object().into_iter().flatten() {
        let ts = v.as_i64().unwrap_or(0);
        if ts > 0 && now - ts < REJECT_DAYS * 86_400 && rejected.len() < MAX_REJECTED {
            rejected.insert(clean_text(&json!(k), 200), json!(ts));
        }
    }
    Ok(Suggestions {
        generated_at: generated_at.max(0),
        last_run: last_run.max(0),
        seen,
        items,
        rejected,
        debug: debug
            .and_then(|d| serde_json::from_str::<Value>(&d).ok())
            .filter(Value::is_object),
    })
}

pub async fn save(state: &AppState, uid: &str, s: &Suggestions) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO ai_suggestions (user_id, generated_at, last_run, seen, items, rejected, debug) \
         VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb) \
         ON CONFLICT (user_id) DO UPDATE SET generated_at = EXCLUDED.generated_at, last_run = EXCLUDED.last_run, \
             seen = EXCLUDED.seen, items = EXCLUDED.items, rejected = EXCLUDED.rejected, debug = EXCLUDED.debug",
    )
    .bind(uid)
    .bind(s.generated_at.max(0))
    .bind(s.last_run.max(0))
    .bind(s.seen)
    .bind(Value::Array(s.items.clone()).to_string())
    .bind(Value::Object(s.rejected.clone()).to_string())
    .bind(s.debug.as_ref().map(Value::to_string))
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// `GET ai/suggestions`.
pub async fn suggestions_get(state: &AppState, user: &CurrentUser) -> Result<Response, AppError> {
    let s = load(state, &user.id).await?;
    Ok(json_ok(json!({
        "ok": true, "generatedAt": s.generated_at, "seen": s.seen, "items": s.items
    })))
}

/// `POST ai/suggestions {seen?, acceptId?, clear?}`.
pub async fn suggestions_post(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    let raw = ctx.json_body().await?;
    let body: Value = serde_json::from_slice(&raw)
        .ok()
        .filter(is_container)
        .ok_or_else(|| AppError::BadRequest("Invalid JSON".into()))?;
    let flag = |k: &str| body.get(k).is_some_and(php_bool);
    let mut s = load(state, &user.id).await?;
    if flag("seen") {
        s.seen = true;
    }
    if body.get("acceptId").is_some_and(|v| !v.is_null()) {
        let id = clean_id(body.get("acceptId"));
        s.items
            .retain(|it| it.get("id").and_then(Value::as_str).unwrap_or("") != id);
        if s.items.is_empty() {
            s.seen = true;
        }
    }
    if flag("clear") {
        let now = now_secs();
        for it in &s.items {
            if let Some(k) = it.get("key").and_then(Value::as_str).filter(|k| !k.is_empty()) {
                s.rejected.insert(k.to_string(), json!(now));
            }
        }
        s.items.clear();
        s.seen = true;
    }
    save(state, &user.id, &s).await?;
    Ok(json_ok(json!({ "ok": true, "items": s.items, "seen": s.seen })))
}

// ------------------------------------------------------------------ utilidades de URL / texto

fn host_of(url: &str) -> String {
    let h = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_lowercase))
        .unwrap_or_default();
    h.strip_prefix("www.").unwrap_or(&h).to_string()
}

fn url_key(url: &str) -> String {
    let Ok(u) = Url::parse(url) else {
        return String::new();
    };
    let Some(host) = u.host_str() else {
        return String::new();
    };
    let h = host.to_ascii_lowercase();
    let h = h.strip_prefix("www.").unwrap_or(&h);
    let path = u.path().trim_end_matches('/');
    format!("{h}{path}")
}

fn img_summary(img: &str) -> String {
    if img.is_empty() {
        return String::new();
    }
    if img.starts_with("data:") {
        return "custom-upload".to_string();
    }
    if img.starts_with("api/index.php") {
        return "drive-file".to_string();
    }
    img.chars().take(160).collect()
}

fn favicon_url(url: &str) -> String {
    let h = host_of(url);
    if h.is_empty() {
        return String::new();
    }
    format!("https://www.google.com/s2/favicons?sz=128&domain={h}")
}

fn cut_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

// ------------------------------------------------------------------ recolección de snapshot y contexto

#[derive(Clone)]
struct LinkInfo {
    id: String,
    name: String,
    url: String,
    img: String,
    last_used_ms: i64,
    added_ms: i64,
    section: String,
}

#[derive(Clone)]
struct GroupLinkInfo {
    name: String,
    url: String,
    last_used_ms: i64,
}

#[derive(Clone)]
struct GroupInfo {
    id: String,
    name: String,
    keys: HashSet<String>,
    links: Vec<GroupLinkInfo>,
    last_opened: i64,
}

struct TabCtx {
    enabled: bool,
    total: i64,
    top: String,
    es: &'static str,
    en: &'static str,
    what_es: &'static str,
    what_en: &'static str,
}

struct PanelCtx {
    now_ms: i64,
    links: HashMap<String, LinkInfo>,
    link_keys: HashSet<String>,
    sections: HashMap<String, String>,
    section_names: HashMap<String, String>,
    section_links: HashMap<String, Vec<(String, String, i64)>>,
    first_section: String,
    default_section: String,
    groups: HashMap<String, GroupInfo>,
    tabs: HashMap<String, TabCtx>,
    chats: HashMap<String, String>,
    rejected: Map<String, Value>,
    language: String,
}

struct TabSpec {
    key: &'static str,
    default: bool,
    es: &'static str,
    en: &'static str,
    what_es: &'static str,
    what_en: &'static str,
    kw: &'static [&'static str],
}

const TAB_CATALOG: &[TabSpec] = &[
    TabSpec {
        key: "clock",
        default: true,
        es: "Reloj",
        en: "Clock",
        what_es: "reloj, alarmas, temporizador y cronómetro",
        what_en: "clock, alarms, timer and stopwatch",
        kw: &["alarma", "temporizador", "cronometro", "cronómetro", "timer", "alarm", "stopwatch", "pomodoro", "reloj", "clock"],
    },
    TabSpec {
        key: "calculator",
        default: false,
        es: "Calculadora",
        en: "Calculator",
        what_es: "una calculadora integrada",
        what_en: "a built-in calculator",
        kw: &["calculadora", "calculator", "calcular"],
    },
    TabSpec {
        key: "ai",
        default: true,
        es: "IAs",
        en: "AI",
        what_es: "un chat con IA integrado",
        what_en: "a built-in AI chat",
        kw: &["chatgpt", "claude", "gemini", "copilot", "perplexity", "deepseek", "mistral"],
    },
    TabSpec {
        key: "stats",
        default: false,
        es: "Estadísticas",
        en: "Stats",
        what_es: "estadísticas de uso del panel",
        what_en: "panel usage statistics",
        kw: &["estadisticas", "estadísticas", "stats"],
    },
    TabSpec {
        key: "files",
        default: true,
        es: "Archivos",
        en: "Files",
        what_es: "tus archivos de Drive",
        what_en: "your Drive files",
        kw: &["archivos"],
    },
    TabSpec {
        key: "groups",
        default: true,
        es: "Grupos",
        en: "Groups",
        what_es: "grupos de enlaces",
        what_en: "link groups",
        kw: &[],
    },
];

async fn collect_panel(state: &AppState, uid: &str) -> Result<(Value, PanelCtx), AppError> {
    let now_ms = unix_ms();
    let day_ms: i64 = 86_400_000;
    let p = &state.pool;
    let links = repo::load_links(p, uid).await?;
    let sections = repo::load_sections(p, uid).await?;
    let groups = repo::load_groups(p, uid).await?;
    let usage = repo::load_usage(p, uid).await?;
    let searches = repo::load_searches(p, uid).await?;
    let config = repo::load_config(p, uid).await?;
    let history = repo::load_history(p, uid).await?;
    let sug_saved = load(state, uid).await?;

    let days_ago = |ms: i64| -> Value {
        if ms > 0 {
            json!(((now_ms - ms) / day_ms).max(0))
        } else {
            Value::Null
        }
    };

    let mut sec_out = Vec::new();
    let mut section_links: HashMap<String, Vec<(String, String, i64)>> = HashMap::new();
    let mut section_names: HashMap<String, String> = HashMap::new();
    let mut link_by_key: HashMap<String, (String, String)> = HashMap::new();
    let mut sec_index: HashMap<String, String> = HashMap::new();
    let mut link_index: HashMap<String, LinkInfo> = HashMap::new();
    let mut link_names: Vec<String> = Vec::new();
    let mut link_keys: HashSet<String> = HashSet::new();
    let mut first_section = String::new();
    let mut total_links = 0usize;

    for s in values(&sections) {
        let sid = s.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if sid.is_empty() {
            continue;
        }
        if first_section.is_empty() {
            first_section = sid.clone();
        }
        let sname = s
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&sid)
            .to_string();
        sec_index.insert(sid.to_lowercase(), sid.clone());
        sec_index.insert(sname.to_lowercase(), sid.clone());

        let mut list_out = Vec::new();
        let mut sl_vec = Vec::new();
        let sec_arr = links.get(&sid).map(values).unwrap_or_default();
        for l in sec_arr.into_iter().take(60) {
            total_links += 1;
            if total_links > 300 {
                continue;
            }
            let url = l.get("url").and_then(Value::as_str).unwrap_or("").to_string();
            let u = usage.get(&url);
            let uses = u.and_then(|x| x.get("count")).map_or(0, php_int);
            let last_used = u.and_then(|x| x.get("lastUsed")).map_or(0, php_int);
            let added = l.get("added").map_or(0, php_int);
            let lid = l.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let lname = l.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let limg = l.get("img").and_then(Value::as_str).unwrap_or("").to_string();

            list_out.push(json!({
                "id": lid,
                "name": lname,
                "url": url,
                "icon": img_summary(&limg),
                "uses": uses,
                "daysSinceLastUse": days_ago(last_used),
                "daysInPanel": days_ago(added),
            }));
            sl_vec.push((lid.clone(), lname.clone(), uses));
            link_names.push(lname.to_lowercase());
            let k = url_key(&url);
            if !k.is_empty() {
                link_keys.insert(k.clone());
                link_by_key.insert(k, (lid.clone(), lname.clone()));
            }
            if !lid.is_empty() {
                link_index.insert(
                    lid.clone(),
                    LinkInfo {
                        id: lid,
                        name: lname,
                        url,
                        img: limg,
                        last_used_ms: last_used,
                        added_ms: added,
                        section: sid.clone(),
                    },
                );
            }
        }
        section_names.insert(sid.clone(), sname.clone());
        section_links.insert(sid.clone(), sl_vec);
        sec_out.push(json!({
            "id": sid,
            "name": sname,
            "linkCount": list_out.len(),
            "links": list_out,
        }));
    }

    // Búsquedas
    struct Stat {
        count: i64,
        days: HashSet<String>,
        last: i64,
    }
    let mut stats: HashMap<String, Stat> = HashMap::new();
    for s in values(&searches) {
        let (q, ts) = match s {
            Value::String(t) => (t.as_str(), 0i64),
            Value::Object(_) => (
                s.get("q").and_then(Value::as_str).unwrap_or(""),
                s.get("ts").map_or(0, php_int),
            ),
            _ => continue,
        };
        let k = q.trim().to_lowercase();
        if k.is_empty() || k.len() > 60 {
            continue;
        }
        let e = stats.entry(k).or_insert_with(|| Stat {
            count: 0,
            days: HashSet::new(),
            last: 0,
        });
        e.count += 1;
        if ts > 0 {
            e.last = e.last.max(ts);
            if now_ms - ts <= 14 * day_ms {
                if let Some(dt) = Utc.timestamp_opt(ts / 1000, 0).single() {
                    e.days.insert(dt.format("%Y-%m-%d").to_string());
                }
            }
        }
    }
    let mut stat_vec: Vec<(&String, &Stat)> = stats.iter().collect();
    stat_vec.sort_by(|a, b| b.1.count.cmp(&a.1.count));
    let mut top = Vec::new();
    let mut missing = Vec::new();
    for (q, st) in stat_vec.into_iter().take(30) {
        let item = json!({
            "q": q,
            "count": st.count,
            "daysSearchedLast14": st.days.len(),
            "daysSinceLastSearch": days_ago(st.last),
        });
        let flat = q.replace(' ', "");
        let matches = link_names
            .iter()
            .any(|n| !n.is_empty() && (n.contains(q.as_str()) || q.contains(n.as_str())))
            || (!flat.is_empty() && link_keys.iter().any(|k| k.contains(&flat)));
        if !matches {
            missing.push(item.clone());
        }
        top.push(item);
    }

    // Grupos
    let mut group_out = Vec::new();
    let mut group_index: HashMap<String, GroupInfo> = HashMap::new();
    for g in values(&groups).into_iter().take(20) {
        let gid = g.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let gname = g.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        if gid.is_empty() {
            continue;
        }
        let mut gl = Vec::new();
        let mut g_links = Vec::new();
        let mut g_keys = HashSet::new();
        let mut g_names = Vec::new();
        for l in g.get("links").map(values).unwrap_or_default().into_iter().take(30) {
            let g_url = l.get("url").and_then(Value::as_str).unwrap_or("").to_string();
            let lname = l.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let gu = usage.get(&g_url);
            let uses = gu.and_then(|x| x.get("count")).map_or(0, php_int);
            let last_u = gu.and_then(|x| x.get("lastUsed")).map_or(0, php_int);
            gl.push(json!({
                "name": lname,
                "url": g_url,
                "uses": uses,
                "daysSinceLastUse": days_ago(last_u),
            }));
            g_names.push(lname.to_lowercase());
            let kk = url_key(&g_url);
            if !kk.is_empty() {
                g_keys.insert(kk);
            }
            g_links.push(GroupLinkInfo {
                name: lname,
                url: g_url,
                last_used_ms: last_u,
            });
        }
        let open_log: Vec<i64> = g
            .get("openLog")
            .map(values)
            .unwrap_or_default()
            .into_iter()
            .take(40)
            .map(php_int)
            .filter(|&ts| ts > 0)
            .collect();
        let mut after: HashMap<String, i64> = HashMap::new();
        for open_ts in open_log {
            for s in values(&searches) {
                if !s.is_object() {
                    continue;
                }
                let ts = s.get("ts").map_or(0, php_int);
                if ts >= open_ts && ts <= open_ts + 30 * 60_000 {
                    let q = s
                        .get("q")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_lowercase();
                    if !q.is_empty() && q.len() <= 60 {
                        *after.entry(q).or_insert(0) += 1;
                    }
                }
            }
        }
        let mut after_vec: Vec<(String, i64)> = after.into_iter().filter(|(_, c)| *c >= 2).collect();
        after_vec.sort_by(|a, b| b.1.cmp(&a.1));
        let mut after_out = Vec::new();
        for (q, c) in after_vec {
            let flat = q.replace(' ', "");
            let in_grp = g_names
                .iter()
                .any(|n| !n.is_empty() && (n.contains(&q) || q.contains(n.as_str())))
                || (!flat.is_empty() && g_keys.iter().any(|k| k.contains(&flat)));
            if !in_grp {
                after_out.push(json!({ "q": q, "times": c }));
                if after_out.len() >= 5 {
                    break;
                }
            }
        }
        let last_opened = g.get("lastOpened").map_or(0, php_int);
        group_out.push(json!({
            "id": gid,
            "name": gname,
            "linkCount": gl.len(),
            "links": gl,
            "opens": g.get("opens").map_or(0, php_int),
            "daysSinceLastOpen": days_ago(last_opened),
            "searchedAfterOpening": after_out,
        }));
        let gi = GroupInfo {
            id: gid.clone(),
            name: gname.clone(),
            keys: g_keys,
            links: g_links,
            last_opened,
        };
        group_index.insert(gid, gi.clone());
        group_index.insert(format!("name:{}", gname.to_lowercase()), gi);
    }

    // Co-opened
    let mut ev: Vec<(i64, String)> = Vec::new();
    for h in values(&history).into_iter().take(500) {
        let ts = h.get("timestamp").map_or(0, php_int);
        let k = url_key(h.get("url").and_then(Value::as_str).unwrap_or(""));
        if ts > 0 && !k.is_empty() && link_by_key.contains_key(&k) {
            ev.push((ts, k));
        }
    }
    ev.sort_by_key(|x| x.0);
    let mut pairs: HashMap<(String, String), i64> = HashMap::new();
    for i in 0..ev.len() {
        for j in (i + 1)..ev.len() {
            if ev[j].0 - ev[i].0 > 15 * 60_000 {
                break;
            }
            if ev[i].1 == ev[j].1 {
                continue;
            }
            let pk = if ev[i].1 < ev[j].1 {
                (ev[i].1.clone(), ev[j].1.clone())
            } else {
                (ev[j].1.clone(), ev[i].1.clone())
            };
            *pairs.entry(pk).or_insert(0) += 1;
        }
    }
    let mut pair_vec: Vec<((String, String), i64)> =
        pairs.into_iter().filter(|(_, t)| *t >= 3).collect();
    pair_vec.sort_by(|a, b| b.1.cmp(&a.1));
    let opened_together: Vec<Value> = pair_vec
        .into_iter()
        .take(5)
        .filter_map(|((a, b), times)| {
            let la = link_by_key.get(&a)?;
            let lb = link_by_key.get(&b)?;
            Some(json!({
                "links": [{ "id": la.0, "name": la.1 }, { "id": lb.0, "name": lb.1 }],
                "timesOpenedWithin15Min": times,
            }))
        })
        .collect();

    // Pestañas
    let cfg_tabs = config.get("sidebarTabs").filter(|v| v.is_object());
    let mut tabs_out = Vec::new();
    let mut tabs_ctx = HashMap::new();
    for spec in TAB_CATALOG {
        let enabled = cfg_tabs
            .and_then(|t| t.get(spec.key))
            .map_or(spec.default, |v| *v != Value::Bool(false));
        let mut total = 0i64;
        let mut matches: Vec<(String, i64)> = Vec::new();
        if !enabled {
            for (q, st) in &stats {
                if spec.kw.iter().any(|kw| q.contains(kw)) {
                    total += st.count;
                    matches.push((q.clone(), st.count));
                }
            }
        }
        matches.sort_by(|a, b| b.1.cmp(&a.1));
        matches.truncate(3);
        let top_q = matches.first().map(|m| m.0.clone()).unwrap_or_default();
        let m_json: Vec<Value> = matches
            .iter()
            .map(|(q, c)| json!({ "q": q, "count": c }))
            .collect();
        tabs_out.push(json!({
            "tab": spec.key,
            "enabled": enabled,
            "what": spec.what_en,
            "searchesMatching": m_json,
            "timesSearched": total,
        }));
        tabs_ctx.insert(
            spec.key.to_string(),
            TabCtx {
                enabled,
                total,
                top: top_q,
                es: spec.es,
                en: spec.en,
                what_es: spec.what_es,
                what_en: spec.what_en,
            },
        );
    }

    let lang = if config.get("language").and_then(Value::as_str) == Some("en") {
        "en".to_string()
    } else {
        "es".to_string()
    };

    let snap = json!({
        "sections": sec_out,
        "groups": group_out,
        "topSearches": top,
        "missingFromShortcuts": missing,
        "openedTogether": opened_together,
        "sidebarTabs": tabs_out,
        "unusedThresholdDays": UNUSED_DAYS,
        "language": lang,
    });

    let ctx = PanelCtx {
        now_ms,
        links: link_index,
        link_keys,
        sections: sec_index,
        section_names,
        section_links,
        first_section,
        default_section: clean_id(config.get("defaultSection")),
        groups: group_index,
        tabs: tabs_ctx,
        chats: HashMap::new(),
        rejected: sug_saved.rejected,
        language: lang,
    };

    Ok((snap, ctx))
}

struct ChatCand {
    id: String,
    title: String,
    first_prompt: String,
}

async fn chat_candidates(state: &AppState, uid: &str) -> Result<Vec<ChatCand>, AppError> {
    let rows = sqlx::query_as::<_, (String, String, String)>(
        "SELECT chat_id, title, snippet FROM ai_chats WHERE user_id = $1::uuid ORDER BY updated_ms DESC LIMIT 60",
    )
    .bind(uid)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::new();
    for (id, title, snip) in rows {
        let title_t = title.trim();
        let snip_t = snip.trim();
        if id.is_empty() || title_t.is_empty() || snip_t.is_empty() {
            continue;
        }
        let t = title_t.trim_end_matches(&['…', ' ', '.'][..]).to_lowercase();
        if t.is_empty() || !snip_t.to_lowercase().starts_with(&t) {
            continue;
        }
        out.push(ChatCand {
            id,
            title: title_t.to_string(),
            first_prompt: cut_chars(snip_t, 140),
        });
        if out.len() >= 6 {
            break;
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ llamadas al modelo del sistema

async fn system_call(
    state: &AppState,
    system: &str,
    user_msg: &str,
    max_tokens: i32,
) -> Result<String, String> {
    let Some(key) = state.config.openrouter_system_key.as_deref() else {
        return Err("no system key".to_string());
    };
    let model = state.config.openrouter_system_model.clone();
    let prov = Provider {
        id: "system-openrouter".to_string(),
        name: "OpenRouter (system)".to_string(),
        kind: "openai".to_string(),
        preset: String::new(),
        base_url: "https://openrouter.ai/api/v1".to_string(),
        models: vec![model.clone()],
        default_model: model.clone(),
        or_catalog: String::new(),
        custom: None,
    };
    let req = Req {
        model,
        system: system.to_string(),
        messages: vec![ChatMsg {
            role: "user".to_string(),
            text: user_msg.to_string(),
            images: Vec::new(),
            docs: Vec::new(),
        }],
        temperature: Some(0.1),
        max_tokens: Some(max_tokens),
        reasoning: false,
    };
    let mut text = String::new();
    let mut err_msg: Option<String> = None;
    {
        let mut emit = |ev: Ev| -> bool {
            match ev {
                Ev::Delta(t) => text.push_str(&t),
                Ev::Error(m, _) => err_msg = Some(m),
                _ => {}
            }
            true
        };
        ai_run(&prov, key, &req, &mut emit, false).await;
    }
    if let Some(m) = err_msg {
        return Err(m);
    }
    Ok(text)
}

fn parse_suggestions_text(text: &str) -> Vec<Value> {
    static FENCE_START: OnceLock<Regex> = OnceLock::new();
    static FENCE_END: OnceLock<Regex> = OnceLock::new();
    let s = text.trim();
    if s.is_empty() {
        return Vec::new();
    }
    let s = FENCE_START
        .get_or_init(|| Regex::new(r"(?i)^```(?:json)?\s*").unwrap())
        .replace(s, "");
    let s = FENCE_END
        .get_or_init(|| Regex::new(r"\s*```$").unwrap())
        .replace(&s, "");
    // Algunos modelos devuelven la lista sin envolver: entonces se lee la lista, no su primer objeto.
    let bare_list = s.starts_with('[') && s.ends_with(']');
    let slice = if bare_list {
        &s[..]
    } else if let Some((a, b)) = s
        .find("{\"suggestions\"")
        .or_else(|| s.find('{'))
        .zip(s.rfind('}'))
        .filter(|(a, b)| b > a)
    {
        &s[a..=b]
    } else if let Some((a, b)) = s.find('[').zip(s.rfind(']')).filter(|(a, b)| b > a) {
        &s[a..=b]
    } else {
        return Vec::new();
    };
    let Ok(data) = serde_json::from_str::<Value>(slice) else {
        return Vec::new();
    };
    let arr: Vec<Value> = match &data {
        Value::Array(a) => a.clone(),
        Value::Object(m) => m
            .get("suggestions")
            .or_else(|| m.get("items"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let mut out = Vec::new();
    for it in arr.into_iter().take(30) {
        if !it.is_object() {
            continue;
        }
        let typ = clean_text(it.get("type").unwrap_or(&json!("add_link")), 40);
        let kind = clean_text(it.get("kind").unwrap_or(&Value::Null), 20);
        let mut payload = it
            .get("payload")
            .filter(|p| p.is_object())
            .cloned()
            .unwrap_or_else(|| it.clone());
        if let Some(m) = payload.as_object_mut() {
            for k in ["type", "kind", "title", "detail", "reason"] {
                m.remove(k);
            }
        }
        let detail = it
            .get("detail")
            .or_else(|| it.get("reason"))
            .unwrap_or(&Value::Null);
        out.push(json!({
            "kind": kind,
            "type": typ,
            "title": clean_text(it.get("title").unwrap_or(&Value::Null), 160),
            "detail": clean_text(detail, 400),
            "payload": payload,
        }));
    }
    out
}

fn recommendation_prompt(lang: &str) -> String {
    let lang_name = if lang == "en" { "English" } else { "Spanish" };
    format!(
        "You review a personal start page (Launchpad) and propose a SMALL number of concrete, genuinely useful changes, \
based ONLY on the JSON snapshot you receive. \
Reply with ONLY a valid JSON object (no markdown fences, no commentary, no reasoning text): \
{{\"suggestions\":[{{\"kind\":\"add|change|remove\",\"type\":\"<type>\",\"title\":\"...\",\"detail\":\"...\",\"payload\":{{...}}}}]}}.\n\n\
Types (payload ids must come from the snapshot):\n\
1) add_link (add): {{\"name\",\"url\",\"section\"}}; url = official https URL; section = id of the most fitting existing section. For terms in missingFromShortcuts searched 2+ times (count >= 2); merge typos/variants into ONE suggestion with the correct name. detail: how often they search it (daysSearchedLast14 >= 4 = almost daily) and that one click is quicker. Do NOT name any section in detail.\n\
2) update_link (change): {{\"id\",\"name\"?,\"url\"?,\"section\"?}}; fix a clearly outdated/wrong name or URL (e.g. a site that moved domain) or move a shortcut to a clearly better section.\n\
3) update_link_img (change): {{\"id\"}}; ONLY when the brand clearly changed its logo and the shortcut icon is outdated.\n\
4) remove_link (remove): {{\"id\"}}; ONLY if daysSinceLastUse (or daysInPanel if never used) >= unusedThresholdDays.\n\
5) add_group (add): {{\"name\",\"linkIds\":[ids]}}; for shortcuts listed together in openedTogether that are not in a group yet.\n\
6) add_to_group (change): {{\"group\",\"name\",\"url\"}}; ONLY for entries in a group’s searchedAfterOpening.\n\
7) update_group (change): {{\"group\",\"name\"?,\"removeUrls\"?:[urls]}}; rename a vague group name, or remove links unused for >= unusedThresholdDays.\n\
8) remove_group (remove): {{\"group\"}}; only if empty or not opened for >= unusedThresholdDays.\n\
9) add_section (add): {{\"name\",\"linkIds\":[ids]}}; when 3+ shortcuts clearly share a theme that has no section.\n\
10) reorder_section_links (change): {{\"section\"}}; when the most used shortcut is buried (the server computes the new order).\n\
11) remove_section (remove): {{\"section\",\"moveTo\"}}; a section with at most 3 shortcuts that is unnecessary; moveTo = id of another section that fits them.\n\
12) enable_tab (change): {{\"tab\"}}; ONLY for sidebarTabs that are disabled and whose searchesMatching show the user wants that feature (e.g. searches for online alarms or timers -> clock).\n\
\nRules: never invent data; never suggest something that already exists; at most {MAX_ITEMS} suggestions; quality over quantity; \
if truly nothing applies return {{\"suggestions\":[]}}, but do not return an empty list when missingFromShortcuts has terms searched 2 or more times. \
title is short (the app/site name, or “Group X: App”). detail is ONE friendly sentence addressed to the user. \
Write title and detail in {lang_name}.\n\n\
Examples (Spanish):\n\
{{\"kind\":\"add\",\"type\":\"add_link\",\"title\":\"Affinity\",\"detail\":\"Lo buscas casi cada día, ¿qué tal un clic diario?\",\"payload\":{{\"name\":\"Affinity\",\"url\":\"https://affinity.serif.com/\",\"section\":\"<section id>\"}}}}\n\
{{\"kind\":\"change\",\"type\":\"add_to_group\",\"title\":\"Grupo «Diseño»: Affinity\",\"detail\":\"Sueles buscar Affinity cuando abres este grupo; añade la app al grupo.\",\"payload\":{{\"group\":\"<group id>\",\"name\":\"Affinity\",\"url\":\"https://affinity.serif.com/\"}}}}\n\
{{\"kind\":\"remove\",\"type\":\"remove_link\",\"title\":\"Adobe\",\"detail\":\"Hace 6 meses que no lo utilizas.\",\"payload\":{{\"id\":\"<link id>\"}}}}\n\
{{\"kind\":\"change\",\"type\":\"enable_tab\",\"title\":\"Pestaña Reloj\",\"detail\":\"Buscas alarmas online; la pestaña Reloj las incluye.\",\"payload\":{{\"tab\":\"clock\"}}}}"
    )
}

async fn fallback_add_links(
    state: &AppState,
    snap: &Value,
    dbg: &mut Map<String, Value>,
) -> Vec<Value> {
    let mut cands: HashMap<String, &Value> = HashMap::new();
    let mut list: Vec<String> = Vec::new();
    for m in snap
        .get("missingFromShortcuts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let q = m
            .get("q")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !q.is_empty() && !cands.contains_key(&q) {
            cands.insert(q.clone(), m);
            if list.len() < 15 {
                list.push(q);
            }
        }
    }
    if list.is_empty() {
        return Vec::new();
    }
    let system = "You identify websites, apps and online services. Input: a JSON list of search queries a user typed \
(they may contain typos, variants of the same thing, or domain names). Group the queries that refer to the same \
website, app or service. For each group that is a real, well-known website/app/service, return \
{\"queries\":[the input queries of that group],\"name\":\"Proper name\",\"url\":\"official https URL\"}. \
Skip anything that is not clearly a website/app/service (random words, questions, generic topics). \
If a query is a domain name, use https://<domain>. Reply with ONLY a JSON object: {\"results\":[...]} and nothing else.";

    let text = match system_call(state, system, &json!({ "queries": list }).to_string(), 1200).await {
        Ok(t) => {
            dbg.insert("fallback_raw".into(), json!(cut_chars(&t, 1500)));
            t
        }
        Err(e) => {
            dbg.insert("fallback_raw".into(), json!(format!("error: {e}")));
            return Vec::new();
        }
    };
    let t = text.trim();
    let Some((a, b)) = t.find('{').zip(t.rfind('}')).filter(|(a, b)| b > a) else {
        return Vec::new();
    };
    let Ok(j) = serde_json::from_str::<Value>(&t[a..=b]) else {
        return Vec::new();
    };
    let en = snap.get("language").and_then(Value::as_str) == Some("en");
    let mut out = Vec::new();
    for r in j
        .get("results")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(10)
    {
        if !r.is_object() {
            continue;
        }
        let name = clean_text(r.get("name").unwrap_or(&Value::Null), 80);
        let Some(url) = safe_http_url(r.get("url"), 2048) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let mut total = 0i64;
        let mut days = 0i64;
        for q in r
            .get("queries")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let q = q.as_str().unwrap_or("").trim().to_lowercase();
            if let Some(c) = cands.get(&q) {
                total += c.get("count").and_then(Value::as_i64).unwrap_or(0);
                days = days.max(
                    c.get("daysSearchedLast14")
                        .and_then(Value::as_i64)
                        .unwrap_or(0),
                );
            }
        }
        if total < 2 {
            continue;
        }
        let detail = if days >= 4 {
            if en {
                "You search for it almost every day, how about a one-click shortcut?".to_string()
            } else {
                "Lo buscas casi cada día, ¿qué tal un clic diario?".to_string()
            }
        } else if en {
            format!("You have searched for it {total} times recently, how about a shortcut?")
        } else {
            format!("Lo has buscado {total} veces últimamente, ¿qué tal un acceso directo?")
        };
        out.push(json!({
            "kind": "add",
            "type": "add_link",
            "title": name,
            "detail": detail,
            "payload": { "name": name, "url": url, "section": "" },
        }));
    }
    out
}

async fn fallback_chat_titles(
    state: &AppState,
    cands: &[ChatCand],
    dbg: &mut Map<String, Value>,
) -> Vec<Value> {
    if cands.is_empty() {
        return Vec::new();
    }
    let input: Vec<Value> = cands
        .iter()
        .map(|c| json!({ "id": c.id, "firstPrompt": c.first_prompt }))
        .collect();
    let system = "You write short titles for chat conversations. Input: a JSON list of {id, firstPrompt}. \
For each item write a concise, descriptive title (max 6 words, no quotes, no trailing punctuation) \
in the SAME language as its firstPrompt, based ONLY on that first prompt. \
Reply with ONLY a JSON object: {\"titles\":[{\"id\":\"...\",\"title\":\"...\"}]} and nothing else.";

    let text = match system_call(state, system, &json!({ "chats": input }).to_string(), 900).await {
        Ok(t) => {
            dbg.insert("titles_raw".into(), json!(cut_chars(&t, 1200)));
            t
        }
        Err(e) => {
            dbg.insert("titles_raw".into(), json!(format!("error: {e}")));
            return Vec::new();
        }
    };
    let t = text.trim();
    let Some((a, b)) = t.find('{').zip(t.rfind('}')).filter(|(a, b)| b > a) else {
        return Vec::new();
    };
    let Ok(j) = serde_json::from_str::<Value>(&t[a..=b]) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for r in j
        .get("titles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(6)
    {
        if !r.is_object() {
            continue;
        }
        out.push(json!({
            "kind": "change",
            "type": "rename_chat",
            "title": "",
            "detail": "",
            "payload": {
                "id": r.get("id").and_then(Value::as_str).unwrap_or(""),
                "title": r.get("title").and_then(Value::as_str).unwrap_or(""),
            },
        }));
    }
    out
}

fn rule_suggestions(ctx: &PanelCtx) -> Vec<Value> {
    let mut out = Vec::new();
    for (key, t) in &ctx.tabs {
        if !t.enabled && t.total >= 2 {
            out.push(json!({
                "kind": "change", "type": "enable_tab", "title": "", "detail": "",
                "payload": { "tab": key },
            }));
        }
    }
    for (sid, list) in &ctx.section_links {
        if list.len() >= 3 {
            out.push(json!({
                "kind": "change", "type": "reorder_section_links", "title": "", "detail": "",
                "payload": { "section": sid },
            }));
        }
    }
    let mut stale: Vec<(i64, &str)> = Vec::new();
    for l in ctx.links.values() {
        let since = if l.last_used_ms > 0 { l.last_used_ms } else { l.added_ms };
        if since > 0 {
            let days = (ctx.now_ms - since) / 86_400_000;
            if days >= UNUSED_DAYS {
                stale.push((days, &l.id));
            }
        }
    }
    stale.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, id) in stale.into_iter().take(3) {
        out.push(json!({
            "kind": "remove", "type": "remove_link", "title": "", "detail": "",
            "payload": { "id": id },
        }));
    }
    out
}

// ------------------------------------------------------------------ validación contra datos reales

fn find_link<'a>(ctx: &'a PanelCtx, p: &Value) -> Option<&'a LinkInfo> {
    let id = clean_id(p.get("id"));
    if !id.is_empty() {
        if let Some(l) = ctx.links.get(&id) {
            return Some(l);
        }
    }
    let nm = clean_text(p.get("name").unwrap_or(&Value::Null), 120).to_lowercase();
    if !nm.is_empty() {
        return ctx.links.values().find(|c| c.name.to_lowercase() == nm);
    }
    None
}

fn find_group<'a>(ctx: &'a PanelCtx, p: &Value) -> Option<&'a GroupInfo> {
    let raw = p.get("group").or_else(|| p.get("groupId"));
    let gid = clean_id(raw);
    if !gid.is_empty() {
        if let Some(g) = ctx.groups.get(&gid) {
            return Some(g);
        }
    }
    let mut gn = raw
        .map(|v| clean_text(v, 80).to_lowercase())
        .unwrap_or_default();
    if gn.is_empty() {
        gn = clean_text(p.get("groupName").unwrap_or(&Value::Null), 80).to_lowercase();
    }
    if !gn.is_empty() {
        return ctx.groups.get(&format!("name:{gn}"));
    }
    None
}

fn find_section(ctx: &PanelCtx, v: Option<&Value>) -> String {
    let k = v
        .map(|x| clean_text(x, 80).to_lowercase())
        .unwrap_or_default();
    if k.is_empty() {
        String::new()
    } else {
        ctx.sections.get(&k).cloned().unwrap_or_default()
    }
}

fn valid_link_ids(ctx: &PanelCtx, v: Option<&Value>, max: usize) -> Vec<String> {
    let mut out = Vec::new();
    for x in v.map(values).unwrap_or_default() {
        let id = clean_id(Some(x));
        if !id.is_empty() && ctx.links.contains_key(&id) && !out.contains(&id) {
            out.push(id);
            if out.len() >= max {
                break;
            }
        }
    }
    out
}

fn validate_suggestions(raw: &[Value], ctx: &PanelCtx) -> Vec<Value> {
    let en = ctx.language == "en";
    let l = |es: &str, en_txt: &str| -> String {
        if en { en_txt.to_string() } else { es.to_string() }
    };
    let cap_of = |t: &str| -> usize {
        match t {
            "add_link" => 4,
            "rename_chat" | "remove_link" => 3,
            "reorder_section_links" | "enable_tab" => 2,
            _ => 3,
        }
    };
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let now = now_secs();

    for it in raw {
        if out.len() >= MAX_ITEMS {
            break;
        }
        let typ = it
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_lowercase();
        let empty_p = json!({});
        let p = it.get("payload").filter(|x| x.is_object()).unwrap_or(&empty_p);
        let title = clean_text(it.get("title").unwrap_or(&Value::Null), 160);
        let detail = clean_text(it.get("detail").unwrap_or(&Value::Null), 400);

        let built: Option<(Value, String)> = match typ.as_str() {
            "add_link" => {
                let name = clean_text(p.get("name").unwrap_or(&Value::Null), 80);
                let Some(url) = safe_http_url(p.get("url"), 2048) else {
                    continue;
                };
                if name.is_empty() {
                    continue;
                }
                let key = url_key(&url);
                if key.is_empty() || ctx.link_keys.contains(&key) {
                    continue;
                }
                let mut sid = find_section(ctx, p.get("section"));
                if sid.is_empty() {
                    sid = ctx.first_section.clone();
                }
                let sname = ctx.section_names.get(&sid).cloned().unwrap_or_default();
                Some((
                    json!({
                        "kind": "add", "type": "add_link",
                        "title": if title.is_empty() { name.clone() } else { title },
                        "detail": detail,
                        "payload": { "name": name, "url": url, "section": sid, "sectionName": sname },
                    }),
                    format!("add:{key}"),
                ))
            }
            "update_link" => {
                let Some(link) = find_link(ctx, p) else {
                    continue;
                };
                let new_name = clean_text(
                    p.get("newName").or_else(|| p.get("name")).unwrap_or(&Value::Null),
                    120,
                );
                let new_url = p.get("url").and_then(|u| safe_http_url(Some(u), 2048));
                let new_sec = find_section(ctx, p.get("section"));
                let mut change = Map::new();
                change.insert("id".into(), json!(link.id));
                change.insert("currentName".into(), json!(link.name));
                let mut changed = false;
                if !new_name.is_empty() && new_name.to_lowercase() != link.name.to_lowercase() {
                    change.insert("name".into(), json!(new_name));
                    changed = true;
                }
                if let Some(nu) = new_url {
                    let nk = url_key(&nu);
                    if !nk.is_empty() && nk != url_key(&link.url) {
                        change.insert("url".into(), json!(nu));
                        changed = true;
                    }
                }
                if !new_sec.is_empty() && new_sec != link.section {
                    let sname = ctx.section_names.get(&new_sec).cloned().unwrap_or_default();
                    change.insert("section".into(), json!(new_sec));
                    change.insert("sectionName".into(), json!(sname));
                    changed = true;
                }
                if !changed {
                    continue;
                }
                Some((
                    json!({
                        "kind": "change", "type": "update_link",
                        "title": if title.is_empty() { link.name.clone() } else { title },
                        "detail": detail,
                        "payload": Value::Object(change),
                    }),
                    format!("upd:{}", link.id),
                ))
            }
            "update_link_img" => {
                let Some(link) = find_link(ctx, p) else {
                    continue;
                };
                let img = favicon_url(&link.url);
                if img.is_empty() || img == link.img {
                    continue;
                }
                Some((
                    json!({
                        "kind": "change", "type": "update_link_img",
                        "title": if title.is_empty() { link.name.clone() } else { title },
                        "detail": detail,
                        "payload": { "id": link.id, "name": link.name, "img": img },
                    }),
                    format!("img:{}", link.id),
                ))
            }
            "remove_link" => {
                let Some(link) = find_link(ctx, p) else {
                    continue;
                };
                let since = if link.last_used_ms > 0 {
                    link.last_used_ms
                } else {
                    link.added_ms
                };
                if since <= 0 {
                    continue;
                }
                let days = (ctx.now_ms - since) / 86_400_000;
                if days < UNUSED_DAYS {
                    continue;
                }
                let months = (days / 30).max(1);
                let d_txt = if link.last_used_ms > 0 {
                    let pl_es = if months == 1 { "mes" } else { "meses" };
                    let pl_en = if months == 1 { "" } else { "s" };
                    l(
                        &format!("Hace {months} {pl_es} que no lo utilizas."),
                        &format!("You haven’t used it in {months} month{pl_en}."),
                    )
                } else {
                    l(
                        &format!("No lo has utilizado desde que lo añadiste, hace {months} meses."),
                        &format!("You haven’t used it since you added it {months} months ago."),
                    )
                };
                Some((
                    json!({
                        "kind": "remove", "type": "remove_link",
                        "title": if title.is_empty() { link.name.clone() } else { title },
                        "detail": d_txt,
                        "payload": { "id": link.id, "name": link.name },
                    }),
                    format!("rm:{}", link.id),
                ))
            }
            "add_to_group" => {
                let Some(group) = find_group(ctx, p) else {
                    continue;
                };
                let name = clean_text(p.get("name").unwrap_or(&Value::Null), 80);
                let Some(url) = safe_http_url(p.get("url"), 2048) else {
                    continue;
                };
                if name.is_empty() {
                    continue;
                }
                let key = url_key(&url);
                if key.is_empty() || group.keys.contains(&key) {
                    continue;
                }
                let def_t = l(
                    &format!("Grupo «{}»: {name}", group.name),
                    &format!("Group “{}”: {name}", group.name),
                );
                Some((
                    json!({
                        "kind": "change", "type": "add_to_group",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": detail,
                        "payload": { "group": group.id, "groupName": group.name, "name": name, "url": url },
                    }),
                    format!("grp:{}:{key}", group.id),
                ))
            }
            "add_group" => {
                let name = clean_text(p.get("name").unwrap_or(&Value::Null), 80);
                let ids = valid_link_ids(ctx, p.get("linkIds").or_else(|| p.get("links")), 12);
                if name.is_empty()
                    || ids.len() < 2
                    || ctx.groups.contains_key(&format!("name:{}", name.to_lowercase()))
                {
                    continue;
                }
                let links_json: Vec<Value> = ids
                    .iter()
                    .filter_map(|id| ctx.links.get(id))
                    .map(|li| json!({ "name": li.name, "url": li.url, "img": li.img }))
                    .collect();
                let def_t = l(&format!("Grupo «{name}»"), &format!("Group “{name}”"));
                Some((
                    json!({
                        "kind": "add", "type": "add_group",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": detail,
                        "payload": { "name": name, "links": links_json },
                    }),
                    format!("grpnew:{}", name.to_lowercase()),
                ))
            }
            "update_group" => {
                let Some(group) = find_group(ctx, p) else {
                    continue;
                };
                let mut new_name = clean_text(
                    p.get("newName").or_else(|| p.get("name")).unwrap_or(&Value::Null),
                    80,
                );
                if new_name.is_empty()
                    || new_name.to_lowercase() == group.name.to_lowercase()
                    || ctx
                        .groups
                        .contains_key(&format!("name:{}", new_name.to_lowercase()))
                {
                    new_name.clear();
                }
                let mut remove = Vec::new();
                let mut oldest = 0i64;
                for u in p.get("removeUrls").map(values).unwrap_or_default() {
                    let uk = url_key(u.as_str().unwrap_or(""));
                    if uk.is_empty() {
                        continue;
                    }
                    for gl in &group.links {
                        if url_key(&gl.url) == uk && gl.last_used_ms > 0 {
                            let d = (ctx.now_ms - gl.last_used_ms) / 86_400_000;
                            if d >= UNUSED_DAYS {
                                remove.push((gl.url.clone(), gl.name.clone()));
                                oldest = oldest.max(d);
                            }
                        }
                    }
                }
                if new_name.is_empty() && remove.is_empty() {
                    continue;
                }
                let d_txt = if !remove.is_empty() {
                    let names: Vec<&str> = remove.iter().map(|r| r.1.as_str()).collect();
                    let names_s = names.join(", ");
                    let months = (oldest / 30).max(1);
                    l(
                        &format!("Hace más de {months} meses que no usas: {names_s}."),
                        &format!("You haven’t used these in over {months} months: {names_s}."),
                    )
                } else if detail.is_empty() {
                    l(
                        "Un nombre más claro para el grupo.",
                        "A clearer name for the group.",
                    )
                } else {
                    detail
                };
                let urls: Vec<&str> = remove.iter().map(|r| r.0.as_str()).collect();
                let def_t = l(
                    &format!("Grupo «{}»", group.name),
                    &format!("Group “{}”", group.name),
                );
                Some((
                    json!({
                        "kind": "change", "type": "update_group",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": d_txt,
                        "payload": { "group": group.id, "groupName": group.name, "newName": new_name, "removeUrls": urls },
                    }),
                    format!("grpupd:{}", group.id),
                ))
            }
            "remove_group" => {
                let Some(group) = find_group(ctx, p) else {
                    continue;
                };
                let d_txt = if group.links.is_empty() {
                    l("El grupo está vacío.", "The group is empty.")
                } else if group.last_opened > 0
                    && (ctx.now_ms - group.last_opened) / 86_400_000 >= UNUSED_DAYS
                {
                    let months = ((ctx.now_ms - group.last_opened) / 86_400_000 / 30).max(1);
                    l(
                        &format!("Hace {months} meses que no abres este grupo."),
                        &format!("You haven’t opened this group in {months} months."),
                    )
                } else {
                    continue;
                };
                let def_t = l(
                    &format!("Grupo «{}»", group.name),
                    &format!("Group “{}”", group.name),
                );
                Some((
                    json!({
                        "kind": "remove", "type": "remove_group",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": d_txt,
                        "payload": { "group": group.id, "groupName": group.name },
                    }),
                    format!("grprm:{}", group.id),
                ))
            }
            "add_section" => {
                let name = clean_text(p.get("name").unwrap_or(&Value::Null), 60);
                let ids = valid_link_ids(ctx, p.get("linkIds").or_else(|| p.get("links")), 12);
                if name.is_empty()
                    || ids.len() < 2
                    || ctx.sections.contains_key(&name.to_lowercase())
                {
                    continue;
                }
                let def_t = l(&format!("Sección «{name}»"), &format!("Section “{name}”"));
                Some((
                    json!({
                        "kind": "add", "type": "add_section",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": detail,
                        "payload": { "name": name, "linkIds": ids, "count": ids.len() },
                    }),
                    format!("secnew:{}", name.to_lowercase()),
                ))
            }
            "reorder_section_links" => {
                let sid = find_section(ctx, p.get("section"));
                let Some(list) = ctx.section_links.get(&sid).filter(|l| l.len() >= 3) else {
                    continue;
                };
                let mut idx: Vec<(usize, &(String, String, i64))> = list.iter().enumerate().collect();
                idx.sort_by(|a, b| b.1 .2.cmp(&a.1 .2).then_with(|| a.0.cmp(&b.0)));
                let order: Vec<&str> = idx.iter().map(|x| x.1 .0.as_str()).collect();
                let cur: Vec<&str> = list.iter().map(|x| x.0.as_str()).collect();
                let top = idx[0].1;
                let pos = cur.iter().position(|id| *id == top.0);
                if order == cur || top.2 < 3 || pos.is_none() || pos.unwrap() < 2 {
                    continue;
                }
                let pos1 = pos.unwrap() + 1;
                let sname = ctx.section_names.get(&sid).cloned().unwrap_or_else(|| sid.clone());
                let d_txt = l(
                    &format!("«{}» es lo que más usas aquí y está en el puesto {pos1}; ordena la sección por uso.", top.1),
                    &format!("“{}” is what you use most here and sits at position {pos1}; sort the section by usage.", top.1),
                );
                let def_t = l(
                    &format!("Ordenar «{sname}» por uso"),
                    &format!("Sort “{sname}” by usage"),
                );
                Some((
                    json!({
                        "kind": "change", "type": "reorder_section_links",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": d_txt,
                        "payload": { "section": sid, "sectionName": sname, "order": order },
                    }),
                    format!("ord:{sid}"),
                ))
            }
            "remove_section" => {
                let sid = find_section(ctx, p.get("section"));
                if sid.is_empty()
                    || ctx.section_names.len() < 2
                    || sid == ctx.default_section
                {
                    continue;
                }
                let list = ctx.section_links.get(&sid).map(Vec::as_slice).unwrap_or(&[]);
                if list.len() > 3 {
                    continue;
                }
                let to = find_section(ctx, p.get("moveTo").or_else(|| p.get("move_to")));
                if !list.is_empty() && (to.is_empty() || to == sid) {
                    continue;
                }
                let sname = ctx.section_names.get(&sid).cloned().unwrap_or_else(|| sid.clone());
                let tname = if to.is_empty() {
                    String::new()
                } else {
                    ctx.section_names.get(&to).cloned().unwrap_or_else(|| to.clone())
                };
                let n = list.len();
                let d_txt = if n == 0 {
                    l("La sección está vacía.", "The section is empty.")
                } else {
                    let s_es = if n == 1 { "" } else { "s" };
                    l(
                        &format!("Solo tiene {n} atajo{s_es}; los pasamos a «{tname}»."),
                        &format!("It only has {n} shortcut{s_es}; we’ll move them to “{tname}”."),
                    )
                };
                let def_t = l(&format!("Sección «{sname}»"), &format!("Section “{sname}”"));
                Some((
                    json!({
                        "kind": "remove", "type": "remove_section",
                        "title": if title.is_empty() { def_t } else { title },
                        "detail": d_txt,
                        "payload": {
                            "section": sid, "sectionName": sname,
                            "moveTo": if n > 0 { to } else { String::new() },
                            "moveToName": tname,
                        },
                    }),
                    format!("secrm:{sid}"),
                ))
            }
            "rename_chat" => {
                let id = p.get("id").and_then(Value::as_str).unwrap_or("");
                let Some(old) = ctx.chats.get(id) else {
                    continue;
                };
                let new_raw = clean_text(p.get("title").unwrap_or(&Value::Null), 60);
                let new = new_raw
                    .trim_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '«' | '»' | '.'))
                    .to_string();
                if new.is_empty() || new.to_lowercase() == old.to_lowercase() {
                    continue;
                }
                Some((
                    json!({
                        "kind": "change", "type": "rename_chat",
                        "title": l(&format!("Chat: «{new}»"), &format!("Chat: “{new}”")),
                        "detail": l(
                            &format!("Ahora se llama «{old}»; un título más claro basado en tu primer mensaje."),
                            &format!("It is currently called “{old}”; a clearer title based on your first message."),
                        ),
                        "payload": { "id": id, "title": new, "oldTitle": old },
                    }),
                    format!("chat:{id}"),
                ))
            }
            "enable_tab" => {
                let tab = clean_text(p.get("tab").unwrap_or(&Value::Null), 20).to_lowercase();
                let Some(t) = ctx.tabs.get(&tab).filter(|t| !t.enabled && t.total >= 2 && !t.top.is_empty()) else {
                    continue;
                };
                let tn = if en { t.en } else { t.es };
                Some((
                    json!({
                        "kind": "change", "type": "enable_tab",
                        "title": l(&format!("Activar la pestaña «{tn}»"), &format!("Turn on the “{tn}” tab")),
                        "detail": l(
                            &format!("Has buscado «{}» y términos parecidos {} veces; la pestaña {tn} incluye {}.", t.top, t.total, t.what_es),
                            &format!("You searched “{}” and similar terms {} times; the {tn} tab includes {}.", t.top, t.total, t.what_en),
                        ),
                        "payload": { "tab": tab, "tabName": tn },
                    }),
                    format!("tab:{tab}"),
                ))
            }
            _ => continue,
        };

        let Some((mut item, key)) = built else {
            continue;
        };
        if seen.contains(&key) {
            continue;
        }
        let rej = ctx.rejected.get(&key).and_then(Value::as_i64).unwrap_or(0);
        if rej > 0 && (now - rej) < REJECT_DAYS * 86_400 {
            continue;
        }
        let it_type = item["type"].as_str().unwrap_or("").to_string();
        let cur_c = counts.get(&it_type).copied().unwrap_or(0);
        if cur_c >= cap_of(&it_type) {
            continue;
        }
        counts.insert(it_type, cur_c + 1);
        seen.insert(key.clone());
        item["key"] = json!(key);
        item["id"] = json!(format!("sg{}", random_hex(4)));
        out.push(item);
    }
    out
}

pub struct RunOut {
    pub ok: bool,
    pub error: String,
    pub items: Vec<Value>,
    pub text: String,
    pub model: String,
    pub skipped: Option<String>,
    pub debug: Option<Value>,
}

pub async fn run_recommendations(state: &AppState, uid: &str, debug: bool) -> Result<RunOut, AppError> {
    if state.config.openrouter_system_key.is_none() {
        return Ok(RunOut {
            ok: false,
            error: "openrouter_system_key no configurada (LP_OPENROUTER_KEY)".to_string(),
            items: Vec::new(),
            text: String::new(),
            model: String::new(),
            skipped: None,
            debug: None,
        });
    }
    let (mut snap, mut ctx) = collect_panel(state, uid).await?;
    let cands = chat_candidates(state, uid).await?;
    for c in &cands {
        ctx.chats.insert(c.id.clone(), c.title.clone());
    }
    let empty_panel = snap.get("topSearches").and_then(Value::as_array).is_none_or(Vec::is_empty)
        && snap.get("sections").and_then(Value::as_array).is_none_or(Vec::is_empty)
        && cands.is_empty();
    if empty_panel {
        return Ok(RunOut {
            ok: true,
            error: String::new(),
            items: Vec::new(),
            text: String::new(),
            model: String::new(),
            skipped: Some("empty".to_string()),
            debug: None,
        });
    }

    let mut snap_json = snap.to_string();
    if snap_json.len() > 48_000 {
        if let Some(secs) = snap.get_mut("sections").and_then(Value::as_array_mut) {
            for sec in secs {
                if let Some(ls) = sec.get_mut("links").and_then(Value::as_array_mut) {
                    ls.truncate(25);
                }
            }
        }
        snap_json = snap.to_string();
    }
    let system = recommendation_prompt(&ctx.language);
    let user_msg = format!("Snapshot JSON:\n{snap_json}");
    let text = match system_call(state, &system, &user_msg, 3000).await {
        Ok(t) => t,
        Err(e) => {
            return Ok(RunOut {
                ok: false,
                error: e,
                items: Vec::new(),
                text: String::new(),
                model: String::new(),
                skipped: None,
                debug: debug.then(|| json!({ "system": system, "user": user_msg, "raw": "" })),
            });
        }
    };

    let parsed = parse_suggestions_text(&text);
    let first = validate_suggestions(&parsed, &ctx);
    let has_add = first
        .iter()
        .any(|it| it.get("type").and_then(Value::as_str) == Some("add_link"));

    let mut fb_dbg = Map::new();
    let mut raw = parsed.clone();
    let mut fb_add = Vec::new();
    if !has_add {
        fb_add = fallback_add_links(state, &snap, &mut fb_dbg).await;
        raw.extend(fb_add.clone());
    }
    let titles = fallback_chat_titles(state, &cands, &mut fb_dbg).await;
    raw.extend(titles);
    raw.extend(rule_suggestions(&ctx));

    let items = validate_suggestions(&raw, &ctx);
    let model = state.config.openrouter_system_model.clone();
    let dbg = if debug {
        let mut by_type: HashMap<String, usize> = HashMap::new();
        for it in &items {
            if let Some(t) = it.get("type").and_then(Value::as_str) {
                *by_type.entry(t.to_string()).or_insert(0) += 1;
            }
        }
        Some(json!({
            "system": system,
            "user": user_msg,
            "raw": text,
            "proposed": parsed.len(),
            "accepted": items.len(),
            "by_type": by_type,
            "fallback_used": !fb_add.is_empty(),
            "fallback_raw": fb_dbg.get("fallback_raw").cloned().unwrap_or(Value::Null),
            "titles_raw": fb_dbg.get("titles_raw").cloned().unwrap_or(Value::Null),
            "chat_candidates": cands.len(),
            "missingFromShortcuts": snap["missingFromShortcuts"],
            "topSearches": snap["topSearches"],
        }))
    } else {
        None
    };
    Ok(RunOut {
        ok: true,
        error: String::new(),
        items,
        text,
        model,
        skipped: None,
        debug: dbg,
    })
}

async fn store_recommendations(
    state: &AppState,
    uid: &str,
    items: &[Value],
    debug_data: bool,
    debug: Option<Value>,
) -> Result<(), AppError> {
    let mut prev = load(state, uid).await?;
    let now = now_secs();
    if !items.is_empty() {
        let s = Suggestions {
            generated_at: now,
            last_run: now,
            seen: false,
            items: items.to_vec(),
            rejected: prev.rejected,
            debug: if debug_data { debug } else { None },
        };
        save(state, uid, &s).await?;
    } else {
        prev.last_run = now;
        if debug_data {
            prev.debug = debug;
        }
        save(state, uid, &prev).await?;
    }
    Ok(())
}

/// `POST ai/insights {debug?}`.
pub async fn insights(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
) -> Result<Response, AppError> {
    if !state
        .limiter
        .allow("ai_insights", &user.id, 12, Duration::from_secs(60))
    {
        return Err(err(
            429,
            json!({ "error": "Demasiadas peticiones de análisis. Espera un momento." }),
        ));
    }
    let raw = ctx.json_body().await?;
    let body = serde_json::from_slice::<Value>(&raw).unwrap_or(Value::Null);
    let debug = body.get("debug").is_some_and(php_bool);
    let r = run_recommendations(state, &user.id, true).await?;
    if !r.ok {
        return Err(err(
            502,
            json!({ "error": r.error, "code": "ai_insights", "debug": r.debug }),
        ));
    }
    store_recommendations(state, &user.id, &r.items, debug, r.debug.clone()).await?;
    Ok(json_ok(json!({
        "ok": true,
        "text": r.text,
        "items": r.items,
        "model": r.model,
        "via": "openrouter_system_key",
        "debug": r.debug,
    })))
}

/// Paso semanal del cron (`cron/admin`).
pub async fn cron_ai_recommendations(
    state: &AppState,
    debug: bool,
    force: bool,
) -> Result<Value, AppError> {
    if state.config.openrouter_system_key.is_none() {
        return Ok(json!({
            "ok": false,
            "error": "no system key",
            "scanned": 0, "ran": 0, "saved": 0, "skipped": 0, "failed": 0,
        }));
    }
    // El cron llama cada minuto y un análisis puede tardar más: nunca dos a la vez sobre los mismos usuarios.
    static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Ok(_running) = RUNNING.try_lock() else {
        return Ok(json!({ "ok": true, "busy": true, "scanned": 0, "ran": 0, "saved": 0, "skipped": 0, "failed": 0 }));
    };
    let rows = sqlx::query_as::<_, (String, String, bool, i64)>(
        "SELECT u.id::text, u.google_sub, COALESCE(us.ai_recommendations, false), COALESCE(s.last_run, 0) \
         FROM users u \
         LEFT JOIN user_settings us ON us.user_id = u.id \
         LEFT JOIN ai_suggestions s ON s.user_id = u.id \
         ORDER BY u.created_at ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let now = now_secs();
    let started = Instant::now();
    let max_runs = 20usize;
    let budget_secs = 200.0;

    let mut scanned = 0usize;
    let mut ran = 0usize;
    let mut saved = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut reasons = Vec::new();
    let mut details = Vec::new();

    for (uid, sub, enabled, last_run) in rows {
        scanned += 1;
        if !enabled {
            skipped += 1;
            reasons.push(json!({
                "user": sub,
                "reason": "checkbox desactivado en config (aiRecommendations no es true)",
            }));
            continue;
        }
        // Una hora de margen: un cron semanal llega unos segundos antes de los 7 días justos y perdería la semana.
        if !force && last_run > 0 && (now - last_run) < REC_INTERVAL - 3_600 {
            skipped += 1;
            let last_iso = DateTime::from_timestamp(last_run, 0)
                .map(|d| d.to_rfc3339())
                .unwrap_or_default();
            let next_iso = DateTime::from_timestamp(last_run + REC_INTERVAL, 0)
                .map(|d| d.to_rfc3339())
                .unwrap_or_default();
            reasons.push(json!({
                "user": sub,
                "reason": "analizado hace menos de 7 días",
                "lastRun": last_iso,
                "nextRun": next_iso,
            }));
            continue;
        }
        if ran >= max_runs || started.elapsed().as_secs_f64() > budget_secs {
            skipped += 1;
            reasons.push(json!({
                "user": sub,
                "reason": "límite por ejecución; se procesará en la próxima",
            }));
            continue;
        }
        ran += 1;
        let r = run_recommendations(state, &uid, debug).await?;
        if !r.ok {
            failed += 1;
            // Sin esto el fallo se repetiría en cada llamada del cron, gastando la cuota: se reintenta en 6 h.
            tracing::warn!("recomendaciones de IA: {}", r.error);
            let mut prev = load(state, &uid).await?;
            prev.last_run = now - REC_INTERVAL + 7 * 3_600;
            save(state, &uid, &prev).await?;
            if debug {
                details.push(json!({ "user": sub, "error": r.error }));
            }
            continue;
        }
        store_recommendations(state, &uid, &r.items, debug, r.debug.clone()).await?;
        if !r.items.is_empty() {
            saved += 1;
        }
        if debug {
            let dbg = r.debug.as_ref();
            details.push(json!({
                "user": sub,
                "items": r.items.len(),
                "suggestions": r.items.iter().map(|i| json!({ "kind": i["kind"], "title": i["title"], "detail": i["detail"] })).collect::<Vec<_>>(),
                "proposed_by_ai": dbg.and_then(|d| d.get("proposed")),
                "accepted_after_validation": dbg.and_then(|d| d.get("accepted")),
                "fallback_used": dbg.and_then(|d| d.get("fallback_used")),
                "fallback_raw": dbg.and_then(|d| d.get("fallback_raw")),
                "model": r.model,
                "skipped": r.skipped,
                "ai_raw_reply": cut_chars(dbg.and_then(|d| d.get("raw")).and_then(Value::as_str).unwrap_or(&r.text), 2000),
                "missingFromShortcuts": dbg.and_then(|d| d.get("missingFromShortcuts")).cloned().unwrap_or(json!([])),
            }));
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    let mut out = json!({
        "ok": true,
        "scanned": scanned,
        "ran": ran,
        "saved": saved,
        "skipped": skipped,
        "failed": failed,
        "skipped_reasons": reasons,
    });
    if debug {
        out["details"] = json!(details);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn item_se_sanea_y_recibe_id() {
        let it = json!({ "type": "remove_link", "title": "  Quitar X  ", "payload": { "id": "l1" }, "key": "k" });
        let c = clean_item(&it).unwrap();
        assert!(c["id"].as_str().unwrap().starts_with("sg"));
        assert_eq!(c["type"], "remove_link");
        assert_eq!(c["kind"], "add"); // valor por defecto de PHP
        assert_eq!(c["payload"]["id"], "l1");
        assert!(clean_item(&json!("texto")).is_none());
    }

    #[test]
    fn parsea_sugerencias_desde_markdown_o_objeto() {
        let raw = "Aquí tienes:\n```json\n{\"suggestions\":[{\"type\":\"add_link\",\"kind\":\"add\",\"title\":\"GitHub\",\"detail\":\"Lo usas mucho\",\"payload\":{\"name\":\"GitHub\",\"url\":\"https://github.com/\"}}]}\n```";
        let out = parse_suggestions_text(raw);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["type"], "add_link");
        assert_eq!(out[0]["payload"]["name"], "GitHub");
    }

    #[test]
    fn valida_sugerencias_contra_contexto_y_reglas() {
        let mut links = HashMap::new();
        links.insert(
            "l1".into(),
            LinkInfo {
                id: "l1".into(),
                name: "OldSite".into(),
                url: "https://old.example.com".into(),
                img: String::new(),
                last_used_ms: 0,
                added_ms: 1_000,
                section: "s1".into(),
            },
        );
        let mut sections = HashMap::new();
        sections.insert("s1".into(), "s1".into());
        let mut section_names = HashMap::new();
        section_names.insert("s1".into(), "General".into());
        let mut tabs = HashMap::new();
        tabs.insert(
            "clock".into(),
            TabCtx {
                enabled: false,
                total: 4,
                top: "alarma online".into(),
                es: "Reloj",
                en: "Clock",
                what_es: "reloj y alarmas",
                what_en: "clock and alarms",
            },
        );
        let ctx = PanelCtx {
            now_ms: 200 * 86_400_000,
            links,
            link_keys: HashSet::from(["old.example.com".into()]),
            sections,
            section_names,
            section_links: HashMap::new(),
            first_section: "s1".into(),
            default_section: "s1".into(),
            groups: HashMap::new(),
            tabs,
            chats: HashMap::new(),
            rejected: Map::new(),
            language: "es".into(),
        };
        let rules = rule_suggestions(&ctx);
        let valid = validate_suggestions(&rules, &ctx);
        assert_eq!(valid.len(), 2);
        assert!(valid.iter().any(|x| x["type"] == "enable_tab"));
        assert!(valid.iter().any(|x| x["type"] == "remove_link"));
    }
}

#[cfg(test)]
mod tests_parse {
    use super::parse_suggestions_text;

    #[test]
    fn lee_la_respuesta_envuelta_o_como_lista() {
        let one = r#"{"type":"add_link","params":{}}"#;
        for text in [format!("{{\"suggestions\":[{one}]}}"), format!("[{one}]"), format!("```json\n[{one},{one}]\n```")] {
            assert!(!parse_suggestions_text(&text).is_empty(), "{text}");
        }
    }
}
