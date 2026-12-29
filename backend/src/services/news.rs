//! Módulo de Noticias (`_news.php`): barra en Inicio + pestaña de Noticias.
//!
//! - Catálogo curado de 17 medios (solo https hacia hosts públicos).
//! - Parser RSS 2.0 / Atom, deduplicación por URL y Jaccard de titulares, y pool compartido en PostgreSQL (`news_pool`).
//! - Perfil de intereses por usuario (TF-IDF sobre búsquedas, atajos, historial, grupos, secciones, temas y feedback)
//!   y ranking diario (`news_user_state`) calculado a las 05:00 locales por el cron o bajo demanda.
//! - Rutas:
//!     GET  news/feed?surface=strip|tab&limit=&cursor=&topic=&sort=foryou|recent&general=1&refresh=1
//!     POST news/feedback {id, sourceId, action: open|like|unlike|dislike|undislike|ban|unban}
//!     POST news/reset
//!     GET  news/sources
//!   Además expone `ai_news_tool` (para `POST ai/news`) y `cron_news`, `check_feeds`, `housekeeping`.

use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
    time::{Duration, Instant},
};

use axum::response::Response;
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use regex::Regex;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::{
    ai::ip_is_public,
    ai::ai_web::{decode_entities, strip_cdata, tag_inner, to_utf8, txt},
    account::auth::CurrentUser,
    infra::ctx::Ctx,
    account::data_routes::json_ok,
    infra::error::AppError,
    account::google::now_secs,
    services::mail, account::repo,
    infra::util::{clean_str, is_container, php_bool, php_int, safe_http_url_str, values},
    AppState,
};

const NEWS_UA: &str = "Mozilla/5.0 (compatible; LaunchpadNews/1.0; personal dashboard, RSS reader)";
const W_REL: f64 = 0.40;
const W_FRESH: f64 = 0.25;
const W_SRC: f64 = 0.15;
const W_TOPIC: f64 = 0.10;
const W_QUAL: f64 = 0.10;
const FRESH_HALF_H: f64 = 12.0;
const REL_NORM: f64 = 0.35;
const OPENED_PENALTY: f64 = 0.25;
const EXPLORE: f64 = 0.15;
const TOP_N: usize = 20;
const MAX_PER_SOURCE: usize = 3;
const TOPIC_PENALTY: f64 = 0.06;
const JACCARD: f64 = 0.6;
const POOL_MAX: usize = 600;
const POOL_TTL: i64 = 259_200; // 72 h
const FEED_EVERY: i64 = 900; // 15 min
const STALE: i64 = 1200; // 20 min
const VEC_POS: usize = 200;
const VEC_NEG: usize = 40;
const MIN_SIGNALS: i64 = 5;
const ACTIVE_WINDOW: i64 = 172_800; // 48 h
const DAY_SHIFT: i64 = 18_000; // 05:00 locales
const LIST_MAX: usize = 500;
const CANDIDATES: usize = 240;

pub const TOPICS: [&str; 10] = [
    "politica",
    "economia",
    "internacional",
    "tecnologia",
    "ciencia",
    "deportes",
    "cultura",
    "salud",
    "videojuegos",
    "sociedad",
];

fn err(status: u16, body: Value) -> AppError {
    AppError::Custom(
        axum::http::StatusCode::from_u16(status).unwrap_or(axum::http::StatusCode::BAD_REQUEST),
        body,
    )
}

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("regex válida"))
}

// ------------------------------------------------------------------ catálogo

#[derive(Clone)]
pub struct FeedSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub url: &'static str,
    pub site: &'static str,
    pub lang: &'static str,
    pub region: &'static str,
    pub cat: &'static str,
    pub w: f64,
    pub verify: bool,
}

const CATALOG: &[FeedSpec] = &[
    FeedSpec { id: "rtve", name: "RTVE", url: "https://www.rtve.es/api/noticias.rss", site: "https://www.rtve.es/", lang: "es", region: "es", cat: "general", w: 0.90, verify: true },
    FeedSpec { id: "elpais", name: "El País", url: "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada", site: "https://elpais.com/", lang: "es", region: "es", cat: "general", w: 0.90, verify: true },
    FeedSpec { id: "elmundo", name: "El Mundo", url: "https://e00-elmundo.uecdn.es/elmundo/rss/portada.xml", site: "https://www.elmundo.es/", lang: "es", region: "es", cat: "general", w: 0.85, verify: true },
    FeedSpec { id: "20minutos", name: "20minutos", url: "https://www.20minutos.es/rss/", site: "https://www.20minutos.es/", lang: "es", region: "es", cat: "general", w: 0.75, verify: true },
    FeedSpec { id: "europapress", name: "Europa Press", url: "https://www.europapress.es/rss/rss.aspx", site: "https://www.europapress.es/", lang: "es", region: "es", cat: "general", w: 0.85, verify: true },
    FeedSpec { id: "lavanguardia", name: "La Vanguardia", url: "https://www.lavanguardia.com/rss/home.xml", site: "https://www.lavanguardia.com/", lang: "es", region: "es", cat: "general", w: 0.85, verify: true },
    FeedSpec { id: "bbcmundo", name: "BBC Mundo", url: "https://feeds.bbci.co.uk/mundo/rss.xml", site: "https://www.bbc.com/mundo", lang: "es", region: "intl", cat: "internacional", w: 0.90, verify: true },
    FeedSpec { id: "dwes", name: "DW Español", url: "https://rss.dw.com/xml/rss-sp-all", site: "https://www.dw.com/es/", lang: "es", region: "intl", cat: "internacional", w: 0.85, verify: true },
    FeedSpec { id: "xataka", name: "Xataka", url: "https://feeds.weblogssl.com/xataka2", site: "https://www.xataka.com/", lang: "es", region: "es", cat: "tecnologia", w: 0.80, verify: true },
    FeedSpec { id: "marca", name: "Marca", url: "https://e00-marca.uecdn.es/rss/portada.xml", site: "https://www.marca.com/", lang: "es", region: "es", cat: "deportes", w: 0.75, verify: true },
    FeedSpec { id: "vandal", name: "Vandal", url: "https://vandal.elespanol.com/xml.cgi", site: "https://vandal.elespanol.com/", lang: "es", region: "es", cat: "videojuegos", w: 0.75, verify: true },
    FeedSpec { id: "expansion", name: "Expansión", url: "https://e00-expansion.uecdn.es/rss/portada.xml", site: "https://www.expansion.com/", lang: "es", region: "es", cat: "economia", w: 0.80, verify: true },
    FeedSpec { id: "cincodias", name: "Cinco Días", url: "https://feeds.elpais.com/mrss-s/pages/ep/site/cincodias.elpais.com/portada", site: "https://cincodias.elpais.com/", lang: "es", region: "es", cat: "economia", w: 0.80, verify: true },
    FeedSpec { id: "bbcworld", name: "BBC News", url: "https://feeds.bbci.co.uk/news/world/rss.xml", site: "https://www.bbc.com/news", lang: "en", region: "intl", cat: "internacional", w: 0.90, verify: true },
    FeedSpec { id: "theverge", name: "The Verge", url: "https://www.theverge.com/rss/index.xml", site: "https://www.theverge.com/", lang: "en", region: "intl", cat: "tecnologia", w: 0.80, verify: true },
    FeedSpec { id: "arstechnica", name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index", site: "https://arstechnica.com/", lang: "en", region: "intl", cat: "tecnologia", w: 0.80, verify: true },
    FeedSpec { id: "sciencedaily", name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/top.xml", site: "https://www.sciencedaily.com/", lang: "en", region: "intl", cat: "ciencia", w: 0.75, verify: true },
];

fn find_feed(id: &str) -> Option<&'static FeedSpec> {
    CATALOG.iter().find(|f| f.id == id)
}

fn clean_source_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) if find_feed(s).is_some() => s.clone(),
        _ => String::new(),
    }
}

// ------------------------------------------------------------------ preferencias

#[derive(Clone)]
pub struct NewsPrefs {
    pub personalize: bool,
    pub max_age_hours: i64,
    pub topics: HashMap<String, String>,
    pub lang: String,
    pub region: String,
    pub sources_off: Vec<String>,
    pub show_description: bool,
    pub hide_read: bool,
    pub density: String,
    pub sort: String,
}

impl Default for NewsPrefs {
    fn default() -> Self {
        Self {
            personalize: true,
            max_age_hours: 24,
            topics: HashMap::new(),
            lang: "es".to_string(),
            region: "all".to_string(),
            sources_off: Vec::new(),
            show_description: true,
            hide_read: false,
            density: "comfortable".to_string(),
            sort: "foryou".to_string(),
        }
    }
}

/// `lp_news_clean_prefs`: sanea solo las claves presentes (usado al guardar `config.newsPrefs`).
pub fn clean_prefs_value(d: &Value) -> Value {
    let mut out = Map::new();
    if !is_container(d) {
        return Value::Object(out);
    }
    for k in ["personalize", "showDescription", "hideRead"] {
        if let Some(v) = d.get(k) {
            out.insert(k.to_string(), Value::Bool(php_bool(v)));
        }
    }
    if let Some(v) = d.get("maxAgeHours").filter(|v| !v.is_null()) {
        let n = php_int(v);
        let valid = if [3, 6, 12, 24, 48].contains(&n) { n } else { 24 };
        out.insert("maxAgeHours".to_string(), json!(valid));
    }
    let enums: &[(&str, &[&str], &str)] = &[
        ("lang", &["es", "en", "both"], "es"),
        ("region", &["all", "es", "intl"], "all"),
        ("density", &["comfortable", "compact"], "comfortable"),
        ("sort", &["foryou", "recent"], "foryou"),
    ];
    for (k, allowed, def) in enums {
        if let Some(v) = d.get(*k).filter(|v| !v.is_null()) {
            let s = v.as_str().unwrap_or("");
            let chosen = if allowed.contains(&s) { s } else { *def };
            out.insert((*k).to_string(), json!(chosen));
        }
    }
    if let Some(tp) = d.get("topics").filter(|v| is_container(v)) {
        let mut t = Map::new();
        for k in TOPICS {
            if let Some(mode) = tp.get(k).and_then(Value::as_str) {
                if ["more", "normal", "less", "hide"].contains(&mode) {
                    t.insert(k.to_string(), json!(mode));
                }
            }
        }
        out.insert("topics".to_string(), Value::Object(t));
    }
    if let Some(so) = d.get("sourcesOff").filter(|v| is_container(v)) {
        let mut seen: Vec<String> = Vec::new();
        for v in values(so) {
            let sid = clean_source_id(Some(v));
            if !sid.is_empty() && !seen.contains(&sid) {
                seen.push(sid);
            }
        }
        out.insert("sourcesOff".to_string(), json!(seen));
    }
    Value::Object(out)
}

pub fn prefs_from_config(cfg: &Value) -> NewsPrefs {
    let mut p = NewsPrefs::default();
    let Some(raw) = cfg.get("newsPrefs").filter(|v| is_container(v)) else {
        return p;
    };
    let c = clean_prefs_value(raw);
    if let Some(b) = c.get("personalize").and_then(Value::as_bool) {
        p.personalize = b;
    }
    if let Some(b) = c.get("showDescription").and_then(Value::as_bool) {
        p.show_description = b;
    }
    if let Some(b) = c.get("hideRead").and_then(Value::as_bool) {
        p.hide_read = b;
    }
    if let Some(n) = c.get("maxAgeHours").and_then(Value::as_i64) {
        p.max_age_hours = n;
    }
    if let Some(s) = c.get("lang").and_then(Value::as_str) {
        p.lang = s.to_string();
    }
    if let Some(s) = c.get("region").and_then(Value::as_str) {
        p.region = s.to_string();
    }
    if let Some(s) = c.get("density").and_then(Value::as_str) {
        p.density = s.to_string();
    }
    if let Some(s) = c.get("sort").and_then(Value::as_str) {
        p.sort = s.to_string();
    }
    if let Some(tp) = c.get("topics").and_then(Value::as_object) {
        for (k, v) in tp {
            if let Some(m) = v.as_str() {
                p.topics.insert(k.clone(), m.to_string());
            }
        }
    }
    if let Some(so) = c.get("sourcesOff").and_then(Value::as_array) {
        p.sources_off = so
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
    }
    p
}

pub fn panel_news_on(cfg: &Value) -> bool {
    let p = cfg.get("panel").filter(|v| is_container(v));
    let enabled = p
        .and_then(|x| x.get("enabled"))
        .map_or(true, php_bool);
    let widget = p
        .and_then(|x| x.get("widgets"))
        .and_then(|w| w.get("news"))
        .map_or(true, php_bool);
    enabled && widget
}

pub fn panel_news_count(cfg: &Value) -> usize {
    cfg.get("panel")
        .and_then(|x| x.get("newsCount"))
        .map_or(3, php_int)
        .clamp(3, 5) as usize
}

pub fn tab_on(cfg: &Value) -> bool {
    cfg.get("sidebarTabs")
        .and_then(|t| t.get("news"))
        .is_some_and(php_bool)
}

pub fn is_enabled(cfg: &Value) -> bool {
    panel_news_on(cfg) || tab_on(cfg)
}

pub fn user_timezone(state: &AppState, cfg: &Value) -> String {
    let clock_tz = cfg
        .get("clockPrefs")
        .and_then(|c| c.get("timezone"))
        .and_then(Value::as_str)
        .unwrap_or("");
    mail::user_tz(&state.config, clock_tz, "").name().to_string()
}

// ------------------------------------------------------------------ texto, tokens y temas

pub fn norm(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut last_space = true;
    for ch in s.chars().flat_map(char::to_lowercase) {
        let mapped = match ch {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            c if c.is_ascii_alphanumeric() => c,
            _ => {
                if !last_space {
                    out.push(' ');
                    last_space = true;
                }
                continue;
            }
        };
        out.push(mapped);
        last_space = false;
    }
    out.trim().to_string()
}

fn stopwords() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        const WORDS: &str = "de la que el en y a los del se las por un para con no una su al lo como mas pero sus le ya o este si porque esta entre \
cuando muy sin sobre tambien me hasta hay donde quien desde todo nos durante todos uno les ni contra otros ese eso ante ellos \
esto antes algunos que unos otro otras otra el tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo \
ha han fue ser son sido sera tras ayer hoy segun nuevo nueva nuevos nuevas anos ano dos tres como tiene tienen hace hacer puede \
pueden aunque cada asi dice dijo va van mas menos ser esta estan era eran fueron tras ante bajo cabe \
the and for are but not you all can had her was one our out has have this that with from they will what when your their \
there been more would about into than them then some could other which these also after year years new says said its it is \
of to in on at as by an be he she we his who how why via per vs";
        WORDS.split(' ').collect()
    })
}

pub fn tokens(s: &str) -> Vec<String> {
    let stop = stopwords();
    let n = norm(s);
    let mut out = Vec::new();
    for raw in n.split(' ') {
        let len = raw.len();
        if !(3..=24).contains(&len) || stop.contains(raw) || raw.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let w = if len > 4 && raw.ends_with('s') && !raw.ends_with("ss") {
            &raw[..len - 1]
        } else {
            raw
        };
        out.push(w.to_string());
    }
    out
}

pub fn terms(title: &str, desc: &str) -> HashMap<String, i32> {
    let mut w: HashMap<String, i32> = HashMap::new();
    for t in tokens(title) {
        *w.entry(t).or_insert(0) += 2;
    }
    for t in tokens(desc) {
        *w.entry(t).or_insert(0) += 1;
    }
    let mut pairs: Vec<(String, i32)> = w.into_iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1));
    pairs.truncate(24);
    pairs.into_iter().collect()
}

fn topic_words() -> &'static [(&'static str, &'static str)] {
    &[
        ("politica", "gobierno presidente congreso senado elecciones electoral ministro ministra partido pp psoe vox sumar parlamento votacion ley alcalde diputado diputada moncloa oposicion coalicion legislatura sanchez feijoo election parliament senate vote government minister"),
        ("economia", "economia inflacion banco bolsa ibex empresa mercado precio euro dolar pib deuda impuesto salario empleo paro hipoteca inversion beneficios cotizacion tipos interes economy stocks market inflation bank tax jobs profit shares"),
        ("internacional", "guerra otan onu ucrania gaza israel rusia china europa eeuu union europea conflicto ataque ejercito misil frontera embajada war nato troops ceasefire sanctions"),
        ("tecnologia", "tecnologia inteligencia artificial ia app iphone android google apple microsoft software ciberseguridad internet movil robot chip openai samsung dispositivo aplicacion tech cyber smartphone startup"),
        ("ciencia", "ciencia investigacion cientifico cientificos espacio nasa astronomia planeta clima fisica quimica biologia descubrimiento estudio universo cosmos especie fosil science research study space climate species"),
        ("deportes", "futbol liga gol entrenador barcelona atletico tenis baloncesto nba formula f1 ciclismo mundial olimpico olimpicos campeon copa jugador fichaje sport football soccer goal coach tennis match"),
        ("cultura", "cine pelicula serie musica concierto libro literatura teatro exposicion museo premio festival artista novela album cinema film movie music book art actor actriz director"),
        ("salud", "salud medico hospital enfermedad vacuna cancer sanidad virus tratamiento paciente dieta farmaco health doctor disease vaccine patients medicine"),
        ("videojuegos", "videojuego videojuegos juego playstation xbox nintendo steam consola gamer gaming game ps5 switch esports fortnite zelda mario minecraft"),
        ("sociedad", "sociedad educacion policia tribunal juicio sucesos accidente incendio vivienda inmigracion familia escuela universidad justicia crimen detenido condena crime court school housing"),
    ]
}

fn topic_rev() -> &'static HashMap<String, Vec<&'static str>> {
    static REV: OnceLock<HashMap<String, Vec<&'static str>>> = OnceLock::new();
    REV.get_or_init(|| {
        let mut map: HashMap<String, Vec<&'static str>> = HashMap::new();
        for (topic, words) in topic_words() {
            for tk in tokens(words) {
                let entry = map.entry(tk).or_default();
                if !entry.contains(topic) {
                    entry.push(topic);
                }
            }
        }
        map
    })
}

fn topic_tokens(topic: &str) -> Vec<String> {
    let Some((_, words)) = topic_words().iter().find(|(t, _)| *t == topic) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tk in tokens(words) {
        if seen.insert(tk.clone()) {
            out.push(tk);
        }
    }
    out
}

pub fn classify(cat: &str, title: &str, desc: &str) -> String {
    if [
        "tecnologia",
        "deportes",
        "videojuegos",
        "economia",
        "ciencia",
        "cultura",
        "salud",
    ]
    .contains(&cat)
    {
        return cat.to_string();
    }
    let rev = topic_rev();
    let mut score: HashMap<&str, i32> = HashMap::new();
    for (text, weight) in [(title, 2), (desc, 1)] {
        for tk in tokens(text) {
            if let Some(tps) = rev.get(&tk) {
                for &tp in tps {
                    *score.entry(tp).or_insert(0) += weight;
                }
            }
        }
    }
    if let Some((best, sc)) = score.into_iter().max_by_key(|(_, s)| *s) {
        if sc >= 2 {
            return best.to_string();
        }
    }
    if cat == "internacional" {
        "internacional".to_string()
    } else {
        "sociedad".to_string()
    }
}

// ------------------------------------------------------------------ URLs y SHA-1

fn sha1_hex12(input: &str) -> String {
    let mut msg = input.as_bytes().to_vec();
    let bit_len = (msg.len() as u64) * 8;
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    format!("{:08x}{:08x}", h[0], h[1])[..12].to_string()
}

pub fn clean_url(u: &str) -> Option<String> {
    static TRACK: OnceLock<Regex> = OnceLock::new();
    let u = decode_entities(u.trim());
    let u = u.trim();
    if u.is_empty() || u.len() > 2048 {
        return None;
    }
    let parsed = Url::parse(u).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    let no_hash = u.split('#').next().unwrap_or(u);
    let cleaned = if let Some((base, qs)) = no_hash.split_once('?') {
        let tr = re(
            &TRACK,
            r"(?i)^(utm_|fbclid$|gclid$|mc_|ref$|cmpid$|ito$|xtor$|at_|s_kwcid$|ocid$|ns_|wt\.)",
        );
        let keep: Vec<&str> = qs
            .split('&')
            .filter(|pair| {
                if pair.is_empty() {
                    return false;
                }
                let k = pair.split('=').next().unwrap_or("");
                let dec = crate::ai::ai_web::urldecode(k);
                !tr.is_match(&dec)
            })
            .collect();
        if keep.is_empty() {
            base.to_string()
        } else {
            format!("{base}?{}", keep.join("&"))
        }
    } else {
        no_hash.to_string()
    };
    safe_http_url_str(&cleaned, 2048)
}

pub fn urlkey(url: &str) -> String {
    let Ok(p) = Url::parse(url) else {
        return String::new();
    };
    let host = p
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let path = p.path().trim_end_matches('/').to_ascii_lowercase();
    let query = p.query().map_or_else(String::new, |q| format!("?{q}"));
    format!("{host}{path}{query}")
}

pub fn article_id(url: &str) -> String {
    sha1_hex12(&urlkey(url))
}

// ------------------------------------------------------------------ HTTP seguro (anti-SSRF)

async fn news_guard_client(url: &Url) -> Result<reqwest::Client, String> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("URL no válida (se requiere https)".to_string());
    }
    let host = url.host_str().ok_or("URL sin host")?.to_string();
    let port = url.port().unwrap_or(443);
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5));
    let bare = host.trim_matches(|c| c == '[' || c == ']').to_string();
    if let Ok(ip) = bare.parse::<IpAddr>() {
        if !ip_is_public(ip) {
            return Err("host no público".to_string());
        }
    } else {
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((bare.as_str(), port))
            .await
            .map_err(|_| "sin conexión o tiempo agotado".to_string())?
            .collect();
        if addrs.is_empty() || addrs.iter().any(|a| !ip_is_public(a.ip())) {
            return Err("host no público".to_string());
        }
        let pin = addrs.iter().find(|a| a.is_ipv4()).unwrap_or(&addrs[0]);
        builder = builder.resolve(&bare, *pin);
    }
    builder.build().map_err(|_| "error HTTP".to_string())
}

struct HttpFeedResp {
    status: u16,
    body: Vec<u8>,
    ctype: String,
    etag: String,
    lm: String,
}

async fn news_http(
    start_url: &str,
    extra: &[(&str, &str)],
    timeout_secs: u64,
) -> Result<HttpFeedResp, String> {
    const MAX_BYTES: usize = 2_000_000;
    let mut url = Url::parse(start_url).map_err(|_| "URL no válida".to_string())?;
    for _hop in 0..=3 {
        let client = news_guard_client(&url).await?;
        let mut rb = client
            .get(url.clone())
            .timeout(Duration::from_secs(timeout_secs.max(2)))
            .header("User-Agent", NEWS_UA)
            .header(
                "Accept",
                "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
            )
            .header("Accept-Language", "es,en;q=0.8");
        for (k, v) in extra {
            rb = rb.header(*k, *v);
        }
        let mut resp = rb
            .send()
            .await
            .map_err(|_| "sin conexión o tiempo agotado".to_string())?;
        let status = resp.status().as_u16();
        let hdr_str = |name: &str| {
            resp.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let ctype = hdr_str("content-type");
        let etag = hdr_str("etag");
        let lm = hdr_str("last-modified");
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            let loc = hdr_str("location");
            if !loc.is_empty() {
                let mut next = url.join(&loc).map_err(|_| "redirección no válida".to_string())?;
                if next.scheme() == "http" {
                    let _ = next.set_scheme("https");
                }
                url = next;
                continue;
            }
        }
        let mut body: Vec<u8> = Vec::new();
        let mut failed = false;
        while body.len() < MAX_BYTES {
            match resp.chunk().await {
                Ok(Some(c)) => body.extend_from_slice(&c),
                Ok(None) => break,
                Err(_) => {
                    failed = true;
                    break;
                }
            }
        }
        if failed && body.is_empty() {
            return Err("sin conexión o tiempo agotado".to_string());
        }
        body.truncate(MAX_BYTES);
        return Ok(HttpFeedResp { status, body, ctype, etag, lm });
    }
    Err("demasiadas redirecciones".to_string())
}

// ------------------------------------------------------------------ parser RSS 2.0 / Atom

fn feed_to_utf8(bytes: &[u8], ctype: &str) -> String {
    static XML_ENC: OnceLock<Regex> = OnceLock::new();
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).to_string();
    if let Some(m) = re(&XML_ENC, r#"(?i)<\?xml[^>]*encoding\s*=\s*["']([\w\-]+)["']"#).captures(&head) {
        let cs = m[1].to_ascii_lowercase();
        if cs != "utf-8" && cs != "utf8" {
            if let Some(enc) = encoding_rs::Encoding::for_label(cs.as_bytes()) {
                let (out, _, _) = enc.decode(bytes);
                if !out.is_empty() {
                    return out.into_owned();
                }
            }
        }
    }
    to_utf8(bytes, ctype)
}

fn plain_text(s: &str, max: usize) -> String {
    let s = strip_cdata(s);
    let s = decode_entities(&s);
    txt(&s, max)
}

fn parse_feed_date(s: &str) -> i64 {
    let s = s.trim();
    if s.is_empty() {
        return 0;
    }
    if let Ok(dt) = DateTime::parse_from_rfc2822(s) {
        return dt.timestamp();
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return dt.timestamp();
    }
    // Variantes comunes en RSS españoles/internacionales (GMT/UTC o sin zona)
    let normalized = s
        .replace(" GMT", " +0000")
        .replace(" UTC", " +0000")
        .replace(" UT", " +0000");
    if let Ok(dt) = DateTime::parse_from_rfc2822(&normalized) {
        return dt.timestamp();
    }
    for fmt in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%a, %d %b %Y %H:%M:%S",
        "%d %b %Y %H:%M:%S %z",
    ] {
        if let Ok(dt) = DateTime::parse_from_str(&normalized, fmt) {
            return dt.timestamp();
        }
        if let Ok(ndt) = NaiveDateTime::parse_from_str(s, fmt) {
            return Utc.from_utc_datetime(&ndt).timestamp();
        }
    }
    0
}

#[derive(Clone, Serialize, Deserialize)]
pub struct FeedItem {
    pub id: String,
    pub t: String,
    pub d: String,
    pub u: String,
    pub ts: i64,
    pub seen: i64,
    pub k: String,
    pub tp: String,
    pub w: HashMap<String, i32>,
}

pub fn parse_feed(xml: &str, cat: &str, now: i64) -> Vec<FeedItem> {
    static ITEM: OnceLock<Regex> = OnceLock::new();
    static ENTRY: OnceLock<Regex> = OnceLock::new();
    static LINK: OnceLock<Regex> = OnceLock::new();
    static HREF: OnceLock<Regex> = OnceLock::new();
    static REL: OnceLock<Regex> = OnceLock::new();

    let mut blocks: Vec<(String, bool)> = Vec::new();
    let rss: Vec<String> = re(&ITEM, r"(?is)<item\b[^>]*>(.*?)</item>")
        .captures_iter(xml)
        .map(|m| m[1].to_string())
        .collect();
    if !rss.is_empty() {
        for b in rss {
            blocks.push((b, false));
        }
    } else {
        for m in re(&ENTRY, r"(?is)<entry\b[^>]*>(.*?)</entry>").captures_iter(xml) {
            blocks.push((m[1].to_string(), true));
        }
    }

    let mut out = Vec::new();
    for (it, atom) in blocks {
        let title = plain_text(&tag_inner(&it, "title"), 200);
        if title.is_empty() {
            continue;
        }
        let mut link = String::new();
        if atom {
            for m in re(&LINK, r"(?is)<link\b([^>]*)>").captures_iter(&it) {
                let attrs = &m[1];
                let attr = |r: &Regex| {
                    r.captures(attrs)
                        .and_then(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()))
                };
                let Some(href) = attr(re(&HREF, r#"(?is)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')"#)) else {
                    continue;
                };
                let rel = attr(re(&REL, r#"(?is)\brel\s*=\s*(?:"([^"]*)"|'([^']*)')"#))
                    .map(|r| r.to_ascii_lowercase())
                    .unwrap_or_else(|| "alternate".to_string());
                if rel == "alternate" {
                    link = href;
                    break;
                }
                if link.is_empty() {
                    link = href;
                }
            }
        } else {
            link = strip_cdata(&tag_inner(&it, "link")).trim().to_string();
            if link.is_empty() {
                let g = strip_cdata(&tag_inner(&it, "guid")).trim().to_string();
                if g.len() > 8 && (g[..7].eq_ignore_ascii_case("http://") || g[..8].eq_ignore_ascii_case("https://")) {
                    link = g;
                }
            }
        }
        let Some(url) = clean_url(&link) else {
            continue;
        };
        let (desc_raw, date_raw) = if atom {
            let mut dr = tag_inner(&it, "summary");
            if dr.trim().is_empty() {
                dr = tag_inner(&it, "content");
            }
            let mut dt = tag_inner(&it, "published");
            if dt.trim().is_empty() {
                dt = tag_inner(&it, "updated");
            }
            (dr, dt)
        } else {
            let mut dr = tag_inner(&it, "description");
            if dr.trim().is_empty() {
                dr = tag_inner(&it, "content:encoded");
            }
            let mut dt = tag_inner(&it, "pubDate");
            if dt.trim().is_empty() {
                dt = tag_inner(&it, "dc:date");
            }
            (dr, dt)
        };
        let mut desc = plain_text(&desc_raw, 220);
        if desc == title {
            desc.clear();
        }
        let dr = plain_text(&date_raw, 64);
        let ts = parse_feed_date(&dr);
        if ts > now + 300 {
            continue;
        }
        let tp = classify(cat, &title, &desc);
        let w = terms(&title, &desc);
        let k = urlkey(&url);
        let id = article_id(&url);
        out.push(FeedItem {
            id,
            t: title,
            d: desc,
            u: url,
            ts,
            seen: 0,
            k,
            tp,
            w,
        });
        if out.len() >= 80 {
            break;
        }
    }
    out
}

// ------------------------------------------------------------------ feeds y pool compartido

#[derive(Clone, Default)]
struct FeedState {
    id: String,
    etag: String,
    lm: String,
    fetched_at: i64,
    next_at: i64,
    fails: i32,
    ok: Option<bool>,
    status: i32,
    err: String,
    ms: i32,
    items: Vec<FeedItem>,
}

async fn load_feed_state(state: &AppState, id: &str) -> Result<FeedState, AppError> {
    let row = sqlx::query_as::<_, (String, String, i64, i64, i32, Option<bool>, i32, String, i32, String)>(
        "SELECT etag, lm, fetched_at, next_at, fails, ok, status, err, ms, items::text \
         FROM news_feeds WHERE feed_id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((etag, lm, fetched_at, next_at, fails, ok, status, err, ms, items_raw)) = row else {
        return Ok(FeedState { id: id.to_string(), ..Default::default() });
    };
    let items: Vec<FeedItem> = serde_json::from_str(&items_raw).unwrap_or_default();
    Ok(FeedState {
        id: id.to_string(),
        etag,
        lm,
        fetched_at,
        next_at,
        fails,
        ok,
        status,
        err,
        ms,
        items,
    })
}

async fn save_feed_state(state: &AppState, st: &FeedState) -> Result<(), AppError> {
    let items_json = serde_json::to_string(&st.items).unwrap_or_else(|_| "[]".to_string());
    sqlx::query(
        "INSERT INTO news_feeds (feed_id, etag, lm, fetched_at, next_at, fails, ok, status, err, ms, items) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb) \
         ON CONFLICT (feed_id) DO UPDATE SET etag = EXCLUDED.etag, lm = EXCLUDED.lm, \
         fetched_at = EXCLUDED.fetched_at, next_at = EXCLUDED.next_at, fails = EXCLUDED.fails, \
         ok = EXCLUDED.ok, status = EXCLUDED.status, err = EXCLUDED.err, ms = EXCLUDED.ms, items = EXCLUDED.items",
    )
    .bind(&st.id)
    .bind(&st.etag)
    .bind(&st.lm)
    .bind(st.fetched_at)
    .bind(st.next_at)
    .bind(st.fails)
    .bind(st.ok)
    .bind(st.status)
    .bind(&st.err)
    .bind(st.ms)
    .bind(items_json)
    .execute(&state.pool)
    .await?;
    Ok(())
}

fn crc32_u32(s: &str) -> u32 {
    crc32fast::hash(s.as_bytes())
}

async fn fetch_feed(feed: &FeedSpec, old: &FeedState, now: i64, timeout: u64) -> FeedState {
    static HAS_TAG: OnceLock<Regex> = OnceLock::new();
    let t0 = Instant::now();
    let mut st = old.clone();
    let mut err_msg = String::new();
    let mut code = 0i32;

    let mut hdr: Vec<(&str, &str)> = Vec::new();
    if !old.etag.is_empty() {
        hdr.push(("If-None-Match", &old.etag));
    }
    if !old.lm.is_empty() {
        hdr.push(("If-Modified-Since", &old.lm));
    }

    match news_http(feed.url, &hdr, timeout).await {
        Ok(resp) => {
            code = i32::from(resp.status);
            if resp.status == 304 {
                st.ok = Some(true);
            } else if (200..300).contains(&resp.status) && !resp.body.is_empty() {
                let xml = feed_to_utf8(&resp.body, &resp.ctype);
                let mut items = parse_feed(&xml, feed.cat, now);
                if items.is_empty() && !re(&HAS_TAG, r"(?i)<(item|entry)\b").is_match(&xml) {
                    err_msg = "la respuesta no es un feed RSS/Atom".to_string();
                } else {
                    let prev: HashMap<&str, i64> = old
                        .items
                        .iter()
                        .map(|o| (o.id.as_str(), o.seen))
                        .collect();
                    for it in &mut items {
                        it.seen = prev.get(it.id.as_str()).copied().filter(|&s| s > 0).unwrap_or(now);
                        if it.ts <= 0 {
                            it.ts = it.seen;
                        }
                    }
                    st.items = items;
                    st.etag = resp.etag;
                    st.lm = resp.lm;
                    st.ok = Some(true);
                }
            } else {
                err_msg = format!("HTTP {code}");
            }
        }
        Err(e) => {
            err_msg = clean_str(&e, 120);
        }
    }

    st.status = code;
    st.fetched_at = now;
    st.ms = t0.elapsed().as_millis().min(i32::MAX as u128) as i32;
    if err_msg.is_empty() {
        st.fails = 0;
        st.err.clear();
        st.next_at = now + FEED_EVERY + i64::from(crc32_u32(feed.id) % 120);
    } else {
        st.ok = Some(false);
        st.fails = old.fails + 1;
        st.err = err_msg;
        let shift = st.fails.clamp(0, 5) as u32;
        st.next_at = now + (FEED_EVERY * (1i64 << shift)).min(21_600);
    }
    st
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PoolItem {
    pub id: String,
    pub t: String,
    pub d: String,
    pub u: String,
    pub s: String,
    pub ts: i64,
    pub seen: i64,
    pub tp: String,
    pub srcs: Vec<String>,
    pub cov: usize,
    pub w: HashMap<String, i32>,
}

#[derive(Clone, Default)]
pub struct Pool {
    pub built_at: i64,
    pub items: Vec<PoolItem>,
    pub by_id: HashMap<String, usize>,
}

fn token_set(title: &str) -> HashSet<String> {
    tokens(title).into_iter().collect()
}

async fn build_pool(state: &AppState, states: &HashMap<String, FeedState>) -> Result<Pool, AppError> {
    let now = now_secs();
    struct Cand {
        item: FeedItem,
        src: String,
        weight: f64,
    }
    let mut cand = Vec::new();
    for f in CATALOG {
        let st = match states.get(f.id) {
            Some(s) => s.clone(),
            None => load_feed_state(state, f.id).await?,
        };
        for it in st.items {
            if it.id.is_empty() || it.ts <= 0 || it.ts > now + 300 || (now - it.ts) > POOL_TTL {
                continue;
            }
            cand.push(Cand {
                item: it,
                src: f.id.to_string(),
                weight: f.w,
            });
        }
    }
    cand.sort_by(|a, b| {
        b.weight
            .partial_cmp(&a.weight)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.item.ts.cmp(&a.item.ts))
    });

    struct Group {
        item: PoolItem,
        set: HashSet<String>,
    }
    let mut groups: Vec<Group> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut inv: HashMap<String, Vec<usize>> = HashMap::new();

    for c in cand {
        let key = c.item.k.clone();
        if !key.is_empty() {
            if let Some(&g) = by_key.get(&key) {
                if !groups[g].item.srcs.contains(&c.src) {
                    groups[g].item.srcs.push(c.src);
                }
                let seen_val = if c.item.seen > 0 { c.item.seen } else { c.item.ts };
                groups[g].item.seen = groups[g].item.seen.min(seen_val);
                continue;
            }
        }
        let set = token_set(&c.item.t);
        let mut matched: Option<usize> = None;
        if set.len() >= 3 {
            let mut votes: HashMap<usize, usize> = HashMap::new();
            for w in &set {
                if let Some(gis) = inv.get(w) {
                    if gis.len() <= 40 {
                        for &gi in gis {
                            *votes.entry(gi).or_insert(0) += 1;
                        }
                    }
                }
            }
            for (gi, n) in votes {
                if n < 2 {
                    continue;
                }
                let other = &groups[gi].set;
                let inter = set.intersection(other).count();
                let union = set.len() + other.len() - inter;
                if union > 0 && (inter as f64 / union as f64) >= JACCARD {
                    matched = Some(gi);
                    break;
                }
            }
        }
        if let Some(gi) = matched {
            if !groups[gi].item.srcs.contains(&c.src) {
                groups[gi].item.srcs.push(c.src);
            }
            let seen_val = if c.item.seen > 0 { c.item.seen } else { c.item.ts };
            groups[gi].item.seen = groups[gi].item.seen.min(seen_val);
            if !key.is_empty() {
                by_key.insert(key, gi);
            }
            continue;
        }
        let gi = groups.len();
        let seen_val = if c.item.seen > 0 { c.item.seen } else { c.item.ts };
        let tp = if c.item.tp.is_empty() { "sociedad".to_string() } else { c.item.tp };
        let item = PoolItem {
            id: c.item.id,
            t: c.item.t,
            d: c.item.d,
            u: c.item.u,
            s: c.src.clone(),
            ts: c.item.ts,
            seen: seen_val,
            tp,
            srcs: vec![c.src],
            cov: 1,
            w: c.item.w,
        };
        if !key.is_empty() {
            by_key.insert(key, gi);
        }
        for w in &set {
            inv.entry(w.clone()).or_default().push(gi);
        }
        groups.push(Group { item, set });
    }

    groups.sort_by(|a, b| b.item.ts.cmp(&a.item.ts));
    let items: Vec<PoolItem> = groups
        .into_iter()
        .take(POOL_MAX)
        .map(|mut g| {
            g.item.cov = g.item.srcs.len();
            g.item
        })
        .collect();

    let json_items = serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string());
    sqlx::query(
        "INSERT INTO news_pool (id, built_at, items) VALUES (1, $1, $2::jsonb) \
         ON CONFLICT (id) DO UPDATE SET built_at = EXCLUDED.built_at, items = EXCLUDED.items",
    )
    .bind(now)
    .bind(json_items)
    .execute(&state.pool)
    .await?;

    let by_id = items
        .iter()
        .enumerate()
        .map(|(i, it)| (it.id.clone(), i))
        .collect();
    Ok(Pool {
        built_at: now,
        items,
        by_id,
    })
}

pub async fn load_pool(state: &AppState) -> Result<Pool, AppError> {
    let row = sqlx::query_as::<_, (i64, String)>(
        "SELECT built_at, items::text FROM news_pool WHERE id = 1",
    )
    .fetch_optional(&state.pool)
    .await?;
    let Some((built_at, raw)) = row else {
        return Ok(Pool::default());
    };
    let items: Vec<PoolItem> = serde_json::from_str(&raw).unwrap_or_default();
    let by_id = items
        .iter()
        .enumerate()
        .map(|(i, it)| (it.id.clone(), i))
        .collect();
    Ok(Pool {
        built_at,
        items,
        by_id,
    })
}

async fn refresh_feeds(state: &AppState, budget_secs: f64, force: bool) -> Result<Value, AppError> {
    let Ok(_guard) = state.news_refresh_lock.try_lock() else {
        return Ok(json!({ "ok": true, "skipped": "locked" }));
    };
    let t0 = Instant::now();
    let now = now_secs();
    let mut states: HashMap<String, FeedState> = HashMap::new();
    for f in CATALOG {
        states.insert(f.id.to_string(), load_feed_state(state, f.id).await?);
    }
    let mut order: Vec<&'static FeedSpec> = CATALOG.iter().collect();
    order.sort_by_key(|f| {
        let s = &states[f.id];
        if force { s.fetched_at } else { s.next_at }
    });

    let mut fetched = 0usize;
    let mut ok_feeds = 0usize;
    let mut failed = Map::new();
    let mut complete = true;

    for f in order {
        let left = budget_secs - t0.elapsed().as_secs_f64();
        if left < 2.5 {
            complete = false;
            break;
        }
        let old = &states[f.id];
        if !force && old.next_at > now {
            continue;
        }
        let timeout = (left.floor() as u64).min(7).max(2);
        let new = fetch_feed(f, old, now, timeout).await;
        save_feed_state(state, &new).await?;
        fetched += 1;
        if new.ok == Some(true) {
            ok_feeds += 1;
        } else {
            failed.insert(f.id.to_string(), json!(new.err));
        }
        states.insert(f.id.to_string(), new);
    }

    let pool_exists = sqlx::query_scalar::<_, i64>("SELECT built_at FROM news_pool WHERE id = 1")
        .fetch_optional(&state.pool)
        .await?
        .is_some();
    if fetched > 0 || !pool_exists {
        let _ = build_pool(state, &states).await?;
    }

    Ok(json!({
        "ok": true,
        "fetched": fetched,
        "ok_feeds": ok_feeds,
        "failed": failed,
        "complete": complete,
        "seconds": (t0.elapsed().as_secs_f64() * 100.0).round() / 100.0,
    }))
}

async fn ensure_fresh(state: &AppState, force: bool) -> Result<(), AppError> {
    let pool = load_pool(state).await?;
    if !force && pool.built_at > 0 && (now_secs() - pool.built_at) < STALE {
        return Ok(());
    }
    let _ = refresh_feeds(state, 7.0, force).await?;
    Ok(())
}

// ------------------------------------------------------------------ estado de usuario y perfil

#[derive(Clone, Default, Serialize, Deserialize)]
struct FeedbackEntry {
    id: String,
    ts: i64,
    s: String,
    tp: String,
    #[serde(default)]
    w: HashMap<String, i32>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct SrcStats {
    #[serde(default)]
    open: i64,
    #[serde(default)]
    like: i64,
    #[serde(default)]
    dis: i64,
    #[serde(default)]
    imp: i64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct TopicStats {
    #[serde(default)]
    open: i64,
    #[serde(default)]
    like: i64,
    #[serde(default)]
    dis: i64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct UserNewsState {
    #[serde(default)]
    liked: Vec<FeedbackEntry>,
    #[serde(default)]
    disliked: Vec<FeedbackEntry>,
    #[serde(default)]
    banned: Vec<String>,
    #[serde(default)]
    seen: Vec<FeedbackEntry>,
    #[serde(default)]
    src: HashMap<String, SrcStats>,
    #[serde(default)]
    topics: HashMap<String, TopicStats>,
    #[serde(default)]
    shown: Vec<String>,
}

impl UserNewsState {
    fn trim(&mut self) {
        self.liked.truncate(LIST_MAX);
        self.disliked.truncate(LIST_MAX);
        self.seen.truncate(LIST_MAX);
        let mut seen_ban = HashSet::new();
        self.banned.retain(|b| seen_ban.insert(b.clone()));
        self.banned.truncate(60);
        self.shown.truncate(400);
        if self.src.len() > 80 {
            let keys: Vec<String> = self.src.keys().take(80).cloned().collect();
            self.src.retain(|k, _| keys.contains(k));
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct FeedRank {
    v: i32,
    #[serde(rename = "dayKey")]
    day_key: String,
    #[serde(rename = "computedAt")]
    computed_at: i64,
    #[serde(rename = "poolN")]
    pool_n: usize,
    signals: i64,
    vnorm: f64,
    vec: HashMap<String, f64>,
    rel: Vec<(String, f64)>,
}

async fn load_user_state(state: &AppState, uid: &str) -> Result<(UserNewsState, Option<FeedRank>, String), AppError> {
    let row = sqlx::query_as::<_, (String, Option<String>, String)>(
        "SELECT state::text, feed_rank::text, done_day FROM news_user_state WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await?;
    let Some((st_raw, rank_raw, done_day)) = row else {
        return Ok((UserNewsState::default(), None, String::new()));
    };
    let st: UserNewsState = serde_json::from_str(&st_raw).unwrap_or_default();
    let rank = rank_raw.and_then(|r| serde_json::from_str::<FeedRank>(&r).ok());
    Ok((st, rank, done_day))
}

async fn mutate_user_state<F>(state: &AppState, uid: &str, f: F) -> Result<(), AppError>
where
    F: FnOnce(&mut UserNewsState),
{
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO news_user_state (user_id) VALUES ($1::uuid) ON CONFLICT (user_id) DO NOTHING",
    )
    .bind(uid)
    .execute(&mut *tx)
    .await?;
    let raw = sqlx::query_scalar::<_, String>(
        "SELECT state::text FROM news_user_state WHERE user_id = $1::uuid FOR UPDATE",
    )
    .bind(uid)
    .fetch_one(&mut *tx)
    .await?;
    let mut st: UserNewsState = serde_json::from_str(&raw).unwrap_or_default();
    f(&mut st);
    st.trim();
    let out = serde_json::to_string(&st).unwrap_or_else(|_| "{}".to_string());
    sqlx::query("UPDATE news_user_state SET state = $2::jsonb WHERE user_id = $1::uuid")
        .bind(uid)
        .bind(out)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

fn decay(age_sec: i64, half_life_days: f64) -> f64 {
    2f64.powf(-(age_sec.max(0) as f64 / 86_400.0) / half_life_days)
}

fn cosine(w: &HashMap<String, i32>, vec: &HashMap<String, f64>, vnorm: f64) -> f64 {
    if w.is_empty() || vec.is_empty() || vnorm <= 0.0 {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut an = 0.0;
    for (t, &x) in w {
        let xf = f64::from(x);
        an += xf * xf;
        if let Some(&v) = vec.get(t) {
            dot += xf * v;
        }
    }
    if an > 0.0 {
        dot / (an.sqrt() * vnorm)
    } else {
        0.0
    }
}

async fn build_profile(
    state: &AppState,
    uid: &str,
    prefs: &NewsPrefs,
    st: &UserNewsState,
    pool: &Pool,
    now: i64,
) -> Result<(HashMap<String, f64>, f64, i64), AppError> {
    let mut acc: HashMap<String, f64> = HashMap::new();
    let add = |acc: &mut HashMap<String, f64>, text: &str, w: f64| {
        if w == 0.0 {
            return;
        }
        for tk in tokens(text) {
            *acc.entry(tk).or_insert(0.0) += w;
        }
    };

    // Búsquedas
    let searches = repo::load_searches(&state.pool, uid).await?;
    struct QAgg {
        text: String,
        n: usize,
        ts: i64,
    }
    let mut qmap: HashMap<String, QAgg> = HashMap::new();
    let mut q_order: Vec<String> = Vec::new();
    let mut signals = 0i64;
    for s in values(&searches) {
        let (text, ts) = match s {
            Value::String(t) => (t.as_str(), 0i64),
            Value::Object(_) => (
                s.get("q").and_then(Value::as_str).unwrap_or(""),
                s.get("ts").and_then(Value::as_i64).unwrap_or(0),
            ),
            _ => continue,
        };
        let ts_sec = if ts > 100_000_000_000 { ts / 1000 } else { ts };
        let key = norm(text);
        if key.is_empty() {
            continue;
        }
        if ts_sec == 0 || (now - ts_sec) <= 90 * 86_400 {
            signals += 1;
        }
        if let Some(e) = qmap.get_mut(&key) {
            e.n += 1;
            e.ts = e.ts.max(ts_sec);
        } else {
            q_order.push(key.clone());
            qmap.insert(key, QAgg { text: text.to_string(), n: 1, ts: ts_sec });
        }
    }
    for k in q_order.into_iter().take(400) {
        if let Some(e) = qmap.get(&k) {
            let age = if e.ts > 0 { now - e.ts } else { 60 * 86_400 };
            add(&mut acc, &e.text, (1.0 + e.n as f64).ln() * decay(age, 14.0));
        }
    }

    // Atajos más usados
    let usage = repo::load_usage(&state.pool, uid).await?;
    let mut uvals: Vec<&Value> = values(&usage);
    uvals.sort_by_key(|u| std::cmp::Reverse(u.get("count").and_then(Value::as_i64).unwrap_or(0)));
    for u in uvals.into_iter().take(80) {
        let last_sec = u.get("lastUsed").and_then(Value::as_i64).unwrap_or(0) / 1000;
        let age = if last_sec > 0 { now - last_sec } else { 60 * 86_400 };
        let raw_url = u.get("url").and_then(Value::as_str).unwrap_or("");
        let host = Url::parse(raw_url)
            .ok()
            .and_then(|pu| pu.host_str().map(|h| h.to_ascii_lowercase()))
            .unwrap_or_default();
        let host = host.strip_prefix("www.").unwrap_or(&host);
        let label = host
            .split('.')
            .max_by_key(|p| p.len())
            .unwrap_or("");
        let name = u.get("name").and_then(Value::as_str).unwrap_or("");
        let count = u.get("count").and_then(Value::as_i64).unwrap_or(0) as f64;
        add(
            &mut acc,
            &format!("{name} {label}"),
            (1.0 + count).ln() * decay(age, 14.0) * 0.6,
        );
    }

    // Historial reciente
    let hist = repo::load_history(&state.pool, uid).await?;
    for h in values(&hist).into_iter().take(100) {
        let ts_sec = h.get("timestamp").and_then(Value::as_i64).unwrap_or(0) / 1000;
        let age = if ts_sec > 0 { now - ts_sec } else { 30 * 86_400 };
        let name = h.get("name").and_then(Value::as_str).unwrap_or("");
        add(&mut acc, name, 0.25 * decay(age, 14.0));
    }

    // Grupos y secciones
    let groups = repo::load_groups(&state.pool, uid).await?;
    for g in values(&groups) {
        add(&mut acc, g.get("name").and_then(Value::as_str).unwrap_or(""), 0.5);
    }
    let sections = repo::load_sections(&state.pool, uid).await?;
    for s in values(&sections) {
        add(&mut acc, s.get("name").and_then(Value::as_str).unwrap_or(""), 0.5);
    }

    // Temas elegidos en configuración
    for (topic, mode) in &prefs.topics {
        let w = match mode.as_str() {
            "more" => 2.0,
            "less" => -1.2,
            _ => continue,
        };
        for tk in topic_tokens(topic) {
            *acc.entry(tk).or_insert(0.0) += w;
        }
    }

    // Likes / dislikes / aperturas
    for (list, weight) in [(&st.liked, 1.5), (&st.disliked, -1.5), (&st.seen, 0.4)] {
        for e in list {
            for (tk, &x) in &e.w {
                *acc.entry(tk.clone()).or_insert(0.0) += weight * f64::from(x) / 2.0;
            }
        }
    }
    signals += (st.seen.len() + st.liked.len()) as i64;

    // IDF sobre el pool actual
    let mut df: HashMap<&str, usize> = HashMap::new();
    for it in &pool.items {
        for tk in it.w.keys() {
            *df.entry(tk.as_str()).or_insert(0) += 1;
        }
    }
    let n = pool.items.len().max(1) as f64;
    for (tk, w) in acc.iter_mut() {
        let d = df.get(tk.as_str()).copied().unwrap_or(0) as f64;
        *w *= ((n + 1.0) / (d + 1.0)).ln() + 1.0;
    }

    let mut pos: Vec<(String, f64)> = acc.iter().filter(|(_, &x)| x > 0.0).map(|(k, &v)| (k.clone(), v)).collect();
    let mut neg: Vec<(String, f64)> = acc.iter().filter(|(_, &x)| x < 0.0).map(|(k, &v)| (k.clone(), v)).collect();
    pos.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    neg.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    pos.truncate(VEC_POS);
    neg.truncate(VEC_NEG);

    let mut vec = HashMap::new();
    let mut norm2 = 0.0;
    for (k, x) in pos.into_iter().chain(neg.into_iter()) {
        norm2 += x * x;
        vec.insert(k, (x * 10000.0).round() / 10000.0);
    }
    Ok((vec, norm2.sqrt(), signals))
}

pub fn day_key_for_tz(tz_name: &str, now: i64) -> String {
    let tz = mail::parse_tz(tz_name).unwrap_or(chrono_tz::Europe::Madrid);
    Utc.timestamp_opt(now - DAY_SHIFT, 0)
        .single()
        .map(|dt| dt.with_timezone(&tz).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_string())
}

async fn compute_user(
    state: &AppState,
    uid: &str,
    cfg: &Value,
    day_key: &str,
    now: i64,
) -> Result<FeedRank, AppError> {
    let prefs = prefs_from_config(cfg);
    let pool = load_pool(state).await?;
    let (st, _, _) = load_user_state(state, uid).await?;
    let (vec, norm, signals) = build_profile(state, uid, &prefs, &st, &pool, now).await?;
    let mut rel: Vec<(String, f64)> = Vec::new();
    for it in &pool.items {
        let c = cosine(&it.w, &vec, norm);
        if c.abs() >= 0.01 {
            rel.push((it.id.clone(), (c * 10000.0).round() / 10000.0));
        }
    }
    rel.sort_by(|a, b| {
        b.1.abs()
            .partial_cmp(&a.1.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    rel.truncate(400);
    let rank = FeedRank {
        v: 1,
        day_key: day_key.to_string(),
        computed_at: now,
        pool_n: pool.items.len(),
        signals,
        vnorm: (norm * 10000.0).round() / 10000.0,
        vec,
        rel,
    };
    let rank_json = serde_json::to_string(&rank).unwrap_or_else(|_| "{}".to_string());
    sqlx::query(
        "INSERT INTO news_user_state (user_id, feed_rank, done_day) VALUES ($1::uuid, $2::jsonb, $3) \
         ON CONFLICT (user_id) DO UPDATE SET feed_rank = EXCLUDED.feed_rank, done_day = EXCLUDED.done_day",
    )
    .bind(uid)
    .bind(rank_json)
    .bind(day_key)
    .execute(&state.pool)
    .await?;
    Ok(rank)
}

// ------------------------------------------------------------------ índice / sincronización con data_routes

pub async fn index_sync(state: &AppState, uid: &str, cfg: &Value) {
    let prefs = prefs_from_config(cfg);
    let on = is_enabled(cfg);
    let tz = user_timezone(state, cfg);
    let now = now_secs();
    let res = if !on {
        sqlx::query(
            "UPDATE news_user_state SET tz = $2, pers = $3, enabled = false, last_seen = $4 WHERE user_id = $1::uuid",
        )
        .bind(uid)
        .bind(&tz)
        .bind(prefs.personalize)
        .bind(now)
        .execute(&state.pool)
        .await
    } else {
        sqlx::query(
            "INSERT INTO news_user_state (user_id, tz, pers, enabled, last_seen) \
             VALUES ($1::uuid, $2, $3, true, $4) \
             ON CONFLICT (user_id) DO UPDATE SET tz = EXCLUDED.tz, pers = EXCLUDED.pers, \
                 enabled = EXCLUDED.enabled, last_seen = EXCLUDED.last_seen",
        )
        .bind(uid)
        .bind(&tz)
        .bind(prefs.personalize)
        .bind(now)
        .execute(&state.pool)
        .await
    };
    if let Err(e) = res {
        tracing::warn!(error = %e, "falló news::index_sync");
    }
}

pub async fn touch(state: &AppState, uid: &str, cfg: &Value) {
    let last: Option<i64> = sqlx::query_scalar(
        "SELECT last_seen FROM news_user_state WHERE user_id = $1::uuid",
    )
    .bind(uid)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();
    if let Some(t) = last {
        if (now_secs() - t) < 3600 {
            return;
        }
    }
    index_sync(state, uid, cfg).await;
}

pub async fn wipe_user(state: &AppState, uid: &str) {
    if let Err(e) = sqlx::query("DELETE FROM news_user_state WHERE user_id = $1::uuid")
        .bind(uid)
        .execute(&state.pool)
        .await
    {
        tracing::warn!(error = %e, "falló news::wipe_user");
    }
}

// ------------------------------------------------------------------ selección y puntuación

struct SelectOpts<'a> {
    now: i64,
    general: bool,
    sort: &'a str,
    topic: &'a str,
}

#[derive(Clone)]
struct Selected {
    item: PoolItem,
    sc: f64,
    gs: f64,
    src: String,
    tp: String,
    ts: i64,
    rd: bool,
    lk: bool,
}

fn select(
    pool: &Pool,
    prefs: &NewsPrefs,
    st: &UserNewsState,
    fs: Option<&FeedRank>,
    opts: SelectOpts<'_>,
) -> (Vec<Selected>, Map<String, Value>) {
    let now = opts.now;
    let pers = prefs.personalize && !opts.general;
    let banned: HashSet<&str> = st.banned.iter().map(String::as_str).collect();
    let off: HashSet<&str> = prefs.sources_off.iter().map(String::as_str).collect();
    let disl: HashSet<&str> = st.disliked.iter().map(|e| e.id.as_str()).collect();
    let seen: HashSet<&str> = st.seen.iter().map(|e| e.id.as_str()).collect();
    let liked: HashSet<&str> = st.liked.iter().map(|e| e.id.as_str()).collect();
    let max_age = prefs.max_age_hours * 3600;

    let mut g = 0.0;
    let mut rel_map: HashMap<&str, f64> = HashMap::new();
    let mut vec_ref: Option<&HashMap<String, f64>> = None;
    let mut vn = 0.0;
    let mut computed_at = i64::MAX;
    if pers {
        if let Some(rank) = fs.filter(|r| !r.vec.is_empty()) {
            vec_ref = Some(&rank.vec);
            vn = rank.vnorm;
            computed_at = rank.computed_at;
            for (k, v) in &rank.rel {
                rel_map.insert(k.as_str(), *v);
            }
            let chosen = prefs.topics.values().any(|m| m == "more");
            let sig_g = ((rank.signals - (MIN_SIGNALS - 1)) as f64 / 16.0).clamp(0.0, 1.0);
            g = sig_g.max(if chosen { 0.6 } else { 0.0 });
        }
    }

    let mut tl: HashMap<&str, f64> = HashMap::new();
    if pers {
        let tot: i64 = st.topics.values().map(|c| c.like + c.dis).sum();
        for (tp, c) in &st.topics {
            tl.insert(tp.as_str(), (c.like - c.dis) as f64 / (tot + 3) as f64);
        }
    }

    let mut cands: Vec<Selected> = Vec::new();
    let mut counts: HashMap<String, i64> = HashMap::new();

    for it in &pool.items {
        let sid = it.s.as_str();
        let Some(f) = find_feed(sid) else {
            continue;
        };
        if banned.contains(sid) || off.contains(sid) || disl.contains(it.id.as_str()) {
            continue;
        }
        if (now - it.ts) > max_age {
            continue;
        }
        if prefs.lang != "both" && f.lang != prefs.lang {
            continue;
        }
        if prefs.region != "all" && f.region != prefs.region {
            continue;
        }
        let tp = it.tp.as_str();
        let mode = prefs.topics.get(tp).map(String::as_str).unwrap_or("normal");
        if mode == "hide" {
            continue;
        }
        let is_read = seen.contains(it.id.as_str());
        if prefs.hide_read && is_read {
            continue;
        }
        *counts.entry(tp.to_string()).or_insert(0) += 1;
        if !opts.topic.is_empty() && opts.topic != tp {
            continue;
        }

        let hours = ((now - it.ts) as f64 / 3600.0).max(0.0);
        let fresh = 2f64.powf(-hours / FRESH_HALF_H);
        let cov_n = ((it.cov.max(1) - 1) as f64 / 3.0).clamp(0.0, 1.0);
        let qual = 0.6 * f.w + 0.4 * cov_n;
        let rel = if g > 0.0 {
            let r = if let Some(&rv) = rel_map.get(it.id.as_str()) {
                rv
            } else if it.seen > computed_at {
                vec_ref.map_or(0.0, |v| cosine(&it.w, v, vn))
            } else {
                0.0
            };
            (r / REL_NORM).clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let aff = if pers {
            let s = st.src.get(sid);
            let (open, like, dis, imp) = s
                .map(|x| (x.open, x.like, x.dis, x.imp))
                .unwrap_or((0, 0, 0, 0));
            (3.0 * (open + 1 + 2 * like - 2 * dis) as f64 / (imp + 10) as f64).clamp(0.0, 1.0)
        } else {
            f.w
        };
        let mut tpref = match mode {
            "more" => 1.0,
            "less" => 0.0,
            _ => 0.5,
        };
        if pers {
            if let Some(&bias) = tl.get(tp) {
                tpref = (tpref + 0.5 * bias).clamp(0.0, 1.0);
            }
        }
        let mut score = W_REL * (g * rel + (1.0 - g) * cov_n)
            + W_FRESH * fresh
            + W_SRC * aff
            + W_TOPIC * tpref
            + W_QUAL * qual;
        if is_read {
            score -= OPENED_PENALTY;
        }
        cands.push(Selected {
            gs: 0.5 * cov_n + 0.3 * fresh + 0.2 * qual,
            sc: score,
            src: sid.to_string(),
            tp: tp.to_string(),
            ts: it.ts,
            rd: is_read,
            lk: liked.contains(it.id.as_str()),
            item: it.clone(),
        });
    }

    let counts_map: Map<String, Value> = counts.into_iter().map(|(k, v)| (k, json!(v))).collect();

    if opts.sort == "recent" {
        cands.sort_by(|a, b| b.ts.cmp(&a.ts));
        cands.truncate(CANDIDATES);
        return (cands, counts_map);
    }

    cands.sort_by(|a, b| b.sc.partial_cmp(&a.sc).unwrap_or(std::cmp::Ordering::Equal));
    cands.truncate(CANDIDATES);
    let n = cands.len();
    let mut used = vec![false; n];
    let mut sel = Vec::with_capacity(n);
    let mut sc: HashMap<String, usize> = HashMap::new();
    let mut tc: HashMap<String, usize> = HashMap::new();

    for i in 0..n {
        let explore = g > 0.0
            && (((i + 1) as f64 * EXPLORE).floor() > (i as f64 * EXPLORE).floor());
        let mut best_k: Option<usize> = None;
        let mut best_v = f64::NEG_INFINITY;
        for (k, c) in cands.iter().enumerate() {
            if used[k] {
                continue;
            }
            if i < TOP_N && sc.get(&c.src).copied().unwrap_or(0) >= MAX_PER_SOURCE {
                continue;
            }
            let base = if explore { c.gs } else { c.sc };
            let v = base - TOPIC_PENALTY * tc.get(&c.tp).copied().unwrap_or(0) as f64;
            if v > best_v {
                best_v = v;
                best_k = Some(k);
            }
        }
        let k = best_k.unwrap_or_else(|| used.iter().position(|u| !*u).unwrap_or(0));
        used[k] = true;
        let c = cands[k].clone();
        *sc.entry(c.src.clone()).or_insert(0) += 1;
        *tc.entry(c.tp.clone()).or_insert(0) += 1;
        sel.push(c);
    }

    (sel, counts_map)
}

fn out_item(c: &Selected) -> Value {
    let name = find_feed(&c.src).map(|f| f.name).unwrap_or(&c.src);
    let mut row = json!({
        "id": c.item.id,
        "title": c.item.t,
        "desc": c.item.d,
        "url": c.item.u,
        "source": name,
        "sourceId": c.src,
        "ts": c.item.ts * 1000,
        "topic": c.tp,
    });
    if c.rd {
        row["rd"] = json!(1);
    }
    if c.lk {
        row["lk"] = json!(1);
    }
    row
}

async fn load_or_compute_rank(
    state: &AppState,
    uid: &str,
    cfg: &Value,
    pool: &Pool,
    day_key: &str,
    now: i64,
) -> Result<Result<Option<FeedRank>, ()>, AppError> {
    let (_, fs, _) = load_user_state(state, uid).await?;
    let stale = fs.as_ref().map_or(true, |r| {
        r.day_key != day_key || (r.pool_n == 0 && !pool.items.is_empty())
    });
    if !stale {
        return Ok(Ok(fs));
    }
    // Bloqueo no bloqueante por usuario
    {
        let mut guard = state.news_computing.lock().unwrap();
        if !guard.insert(uid.to_string()) {
            return Ok(Err(()));
        }
    }
    struct Guard(std::sync::Arc<std::sync::Mutex<HashSet<String>>>, String);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.lock().unwrap().remove(&self.1);
        }
    }
    let _g = Guard(state.news_computing.clone(), uid.to_string());

    let (_, again, _) = load_user_state(state, uid).await?;
    let still_stale = again.as_ref().map_or(true, |r| {
        r.day_key != day_key || (r.pool_n == 0 && !pool.items.is_empty())
    });
    if !still_stale {
        return Ok(Ok(again));
    }
    match compute_user(state, uid, cfg, day_key, now).await {
        Ok(r) => Ok(Ok(Some(r))),
        Err(e) => {
            tracing::warn!(error = %e, "falló news::compute_user");
            Ok(Ok(None))
        }
    }
}

// ------------------------------------------------------------------ herramienta IA (`POST ai/news`)

pub async fn ai_news_tool(state: &AppState, uid: &str) -> Result<(bool, String), AppError> {
    let now = now_secs();
    let cfg = repo::load_config(&state.pool, uid).await?;
    if !is_enabled(&cfg) {
        return Ok((
            false,
            "News are not enabled for this user (the Noticias tab and the news widget of the home panel are both off). Tell the user they can enable them in Settings.".to_string(),
        ));
    }
    let prefs = prefs_from_config(&cfg);
    ensure_fresh(state, false).await?;
    let pool = load_pool(state).await?;
    let tz_name = user_timezone(state, &cfg);
    let day_key = day_key_for_tz(&tz_name, now);
    let fs = if prefs.personalize {
        match load_or_compute_rank(state, uid, &cfg, &pool, &day_key, now).await? {
            Ok(r) => r,
            Err(()) => None,
        }
    } else {
        None
    };
    let (st, _, _) = load_user_state(state, uid).await?;
    let (sel, _) = select(
        &pool,
        &prefs,
        &st,
        fs.as_ref(),
        SelectOpts {
            now,
            general: false,
            sort: &prefs.sort,
            topic: "",
        },
    );
    let tz = mail::parse_tz(&tz_name).unwrap_or(chrono_tz::Europe::Madrid);
    let mut lines = Vec::new();
    for (i, c) in sel.iter().take(20).enumerate() {
        let row = out_item(c);
        let ts_sec = row["ts"].as_i64().unwrap_or(0) / 1000;
        let when = Utc
            .timestamp_opt(ts_sec, 0)
            .single()
            .map(|d| d.with_timezone(&tz).format("%d/%m %H:%M").to_string())
            .unwrap_or_default();
        let desc = row["desc"].as_str().unwrap_or("");
        let desc_line = if desc.is_empty() {
            String::new()
        } else {
            format!("\n   {}", cut_chars(desc, 220))
        };
        lines.push(format!(
            "{}. {} — {} · {}{}\n   {}",
            i + 1,
            row["title"].as_str().unwrap_or(""),
            row["source"].as_str().unwrap_or(""),
            when,
            desc_line,
            row["url"].as_str().unwrap_or(""),
        ));
    }
    if lines.is_empty() {
        return Ok((
            true,
            "No news match the user's current settings (blocked sources, hidden topics and maximum age are respected).".to_string(),
        ));
    }
    let head = format!(
        "Recommended news for the user ({}, local time {tz_name}). Summarize them and cite each one with its link.",
        lines.len()
    );
    Ok((true, format!("{head}\n\n{}", lines.join("\n"))))
}

fn cut_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

// ------------------------------------------------------------------ cron y mantenimiento

pub async fn cron_news(state: &AppState, _debug: bool, force: bool) -> Result<Value, AppError> {
    let t0 = Instant::now();
    let now = now_secs();
    let feeds = refresh_feeds(state, 8.0, force).await?;

    let rows = sqlx::query_as::<_, (String, String, String)>(
        "SELECT user_id::text, tz, done_day FROM news_user_state \
         WHERE enabled = true AND pers = true AND last_seen >= $1 \
         ORDER BY done_day ASC",
    )
    .bind(now - ACTIVE_WINDOW)
    .fetch_all(&state.pool)
    .await?;

    let mut computed = 0usize;
    let mut eligible = 0usize;
    let mut skipped = 0usize;
    let mut complete = true;

    for (uid, tz, done_day) in rows {
        let dk = day_key_for_tz(&tz, now);
        if !force && done_day == dk {
            continue;
        }
        eligible += 1;
        if t0.elapsed().as_secs_f64() > 14.0 {
            complete = false;
            break;
        }
        let locked = {
            let mut guard = state.news_computing.lock().unwrap();
            !guard.insert(uid.clone())
        };
        if locked {
            skipped += 1;
            continue;
        }
        struct Guard(std::sync::Arc<std::sync::Mutex<HashSet<String>>>, String);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.lock().unwrap().remove(&self.1);
            }
        }
        let _g = Guard(state.news_computing.clone(), uid.clone());

        let cfg = repo::load_config(&state.pool, &uid).await?;
        if !is_enabled(&cfg) || !prefs_from_config(&cfg).personalize {
            skipped += 1;
            continue;
        }
        let dk = day_key_for_tz(&user_timezone(state, &cfg), now);
        let (_, fs, _) = load_user_state(state, &uid).await?;
        let need = force || fs.as_ref().map_or(true, |r| r.day_key != dk);
        if need {
            match compute_user(state, &uid, &cfg, &dk, now).await {
                Ok(_) => computed += 1,
                Err(e) => {
                    tracing::warn!(error = %e, uid, "falló cron news");
                    skipped += 1;
                }
            }
        }
    }

    let mut out = json!({
        "ok": true,
        "feeds": feeds,
        "users": {
            "computed": computed,
            "eligible": eligible,
            "skipped": skipped,
            "complete": complete,
        },
        "seconds": (t0.elapsed().as_secs_f64() * 100.0).round() / 100.0,
    });
    if let Some(failed) = feeds.get("failed").and_then(Value::as_object) {
        if !failed.is_empty() {
            out["feeds_failing"] = Value::Object(failed.clone());
        }
    }
    Ok(out)
}

pub async fn check_feeds(timeout: u64) -> Value {
    let now = now_secs();
    let mut rows = Vec::new();
    let mut working = 0usize;
    for f in CATALOG {
        let t0 = Instant::now();
        let mut row = json!({
            "id": f.id,
            "name": f.name,
            "url": f.url,
            "verify": f.verify,
        });
        match news_http(f.url, &[], timeout).await {
            Ok(resp) => {
                row["status"] = json!(resp.status);
                if (200..300).contains(&resp.status) {
                    let xml = feed_to_utf8(&resp.body, &resp.ctype);
                    let items = parse_feed(&xml, f.cat, now);
                    let newest = items
                        .iter()
                        .map(|i| i.ts)
                        .max()
                        .and_then(|t| Utc.timestamp_opt(t, 0).single())
                        .map(|d| d.to_rfc3339());
                    let sample = items.first().map(|i| i.t.clone());
                    let ok = !items.is_empty();
                    if ok {
                        working += 1;
                    }
                    row["items"] = json!(items.len());
                    row["newest"] = json!(newest);
                    row["sample"] = json!(sample);
                    row["ok"] = json!(ok);
                } else {
                    row["ok"] = json!(false);
                }
            }
            Err(e) => {
                row["ok"] = json!(false);
                row["error"] = json!(clean_str(&e, 120));
            }
        }
        row["ms"] = json!(t0.elapsed().as_millis() as i64);
        rows.push(row);
    }
    json!({
        "ok": true,
        "checked": rows.len(),
        "working": working,
        "feeds": rows,
    })
}

pub async fn housekeeping(state: &AppState) -> Result<Value, AppError> {
    let ids: Vec<String> = CATALOG.iter().map(|f| f.id.to_string()).collect();
    let feeds_removed = sqlx::query("DELETE FROM news_feeds WHERE NOT (feed_id = ANY($1))")
        .bind(ids)
        .execute(&state.pool)
        .await?
        .rows_affected();
    let now = now_secs();
    let users_removed = sqlx::query("DELETE FROM news_user_state WHERE last_seen > 0 AND last_seen < $1")
        .bind(now - 90 * 86_400)
        .execute(&state.pool)
        .await?
        .rows_affected();
    let ranks_dropped = sqlx::query(
        "UPDATE news_user_state SET feed_rank = NULL, done_day = '' \
         WHERE feed_rank IS NOT NULL AND last_seen > 0 AND last_seen < $1",
    )
    .bind(now - 14 * 86_400)
    .execute(&state.pool)
    .await?
    .rows_affected();
    Ok(json!({
        "feeds_removed": feeds_removed,
        "index_removed": users_removed,
        "feeds_dropped": ranks_dropped,
    }))
}

// ------------------------------------------------------------------ rutas HTTP

pub async fn route(
    state: &AppState,
    user: &CurrentUser,
    ctx: &mut Ctx,
    segments: &[&str],
) -> Result<Response, AppError> {
    let action = segments.get(1).copied().unwrap_or("");
    let method = ctx.method.as_str().to_string();
    let uid = user.id.as_str();

    match (action, method.as_str()) {
        ("sources", "GET") => {
            let (st, _, _) = load_user_state(state, uid).await?;
            let rows: Vec<Value> = CATALOG
                .iter()
                .map(|f| {
                    json!({
                        "id": f.id, "name": f.name, "site": f.site,
                        "lang": f.lang, "region": f.region, "cat": f.cat,
                    })
                })
                .collect();
            Ok(json_ok(json!({
                "sources": rows,
                "banned": st.banned,
                "topics": TOPICS,
            })))
        }
        ("reset", "POST") => {
            if !state.limiter.allow("news-reset", uid, 10, Duration::from_secs(300)) {
                return Err(err(429, json!({ "error": "Demasiadas peticiones" })));
            }
            sqlx::query(
                "UPDATE news_user_state \
                 SET state = '{\"liked\":[],\"disliked\":[],\"banned\":[],\"seen\":[],\"src\":{},\"topics\":{},\"shown\":[]}'::jsonb, \
                     feed_rank = NULL, done_day = '' \
                 WHERE user_id = $1::uuid",
            )
            .bind(uid)
            .execute(&state.pool)
            .await?;
            Ok(json_ok(json!({ "ok": true })))
        }
        ("feedback", "POST") => {
            if !state.limiter.allow("news-fb", uid, 240, Duration::from_secs(60)) {
                return Err(err(429, json!({ "error": "Demasiadas peticiones" })));
            }
            let raw = ctx.json_body().await?;
            let body: Value = serde_json::from_slice(&raw)
                .ok()
                .filter(is_container)
                .unwrap_or_else(|| json!({}));
            let act = body.get("action").and_then(Value::as_str).unwrap_or("");
            if !["open", "like", "unlike", "dislike", "undislike", "ban", "unban"].contains(&act) {
                return Err(err(400, json!({ "error": "Acción no válida" })));
            }
            let raw_id = body.get("id").and_then(Value::as_str).unwrap_or("");
            let id = if raw_id.len() == 12 && raw_id.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9')) {
                raw_id.to_string()
            } else {
                String::new()
            };
            let mut sid = clean_source_id(body.get("sourceId"));
            let pool = load_pool(state).await?;
            let art = if !id.is_empty() {
                pool.by_id.get(&id).and_then(|&idx| pool.items.get(idx)).cloned()
            } else {
                None
            };
            if let Some(ref a) = art {
                sid = a.s.clone();
            }
            if id.is_empty() && !["ban", "unban"].contains(&act) {
                return Err(err(400, json!({ "error": "Falta el id" })));
            }
            if ["ban", "unban"].contains(&act) && sid.is_empty() {
                return Err(err(400, json!({ "error": "Medio no válido" })));
            }
            let cfg = repo::load_config(&state.pool, uid).await?;
            let pers = prefs_from_config(&cfg).personalize;
            let now = now_secs();
            let tp = art.as_ref().map(|a| a.tp.clone()).unwrap_or_default();
            let entry_w: HashMap<String, i32> = art
                .as_ref()
                .map(|a| {
                    let mut pairs: Vec<(String, i32)> = a.w.iter().map(|(k, &v)| (k.clone(), v)).collect();
                    pairs.sort_by(|a, b| b.1.cmp(&a.1));
                    pairs.truncate(8);
                    pairs.into_iter().collect()
                })
                .unwrap_or_default();
            let act_owned = act.to_string();

            mutate_user_state(state, uid, move |st| {
                let make_entry = || FeedbackEntry {
                    id: id.clone(),
                    ts: now,
                    s: sid.clone(),
                    tp: tp.clone(),
                    w: entry_w.clone(),
                };
                let bump_src = |st: &mut UserNewsState, f: fn(&mut SrcStats, i64), by: i64| {
                    if sid.is_empty() {
                        return;
                    }
                    let e = st.src.entry(sid.clone()).or_default();
                    f(e, by);
                };
                let bump_tp = |st: &mut UserNewsState, f: fn(&mut TopicStats, i64), by: i64| {
                    if tp.is_empty() {
                        return;
                    }
                    let e = st.topics.entry(tp.clone()).or_default();
                    f(e, by);
                };
                match act_owned.as_str() {
                    "open" => {
                        let had = st.seen.iter().any(|e| e.id == id);
                        st.seen.retain(|e| e.id != id);
                        st.seen.insert(0, make_entry());
                        if !had {
                            bump_src(st, |e, by| e.open = (e.open + by).max(0), 1);
                            bump_tp(st, |e, by| e.open = (e.open + by).max(0), 1);
                        }
                    }
                    "like" => {
                        if !pers {
                            return;
                        }
                        if st.disliked.iter().any(|e| e.id == id) {
                            st.disliked.retain(|e| e.id != id);
                            bump_src(st, |e, by| e.dis = (e.dis + by).max(0), -1);
                            bump_tp(st, |e, by| e.dis = (e.dis + by).max(0), -1);
                        }
                        if !st.liked.iter().any(|e| e.id == id) {
                            st.liked.insert(0, make_entry());
                            bump_src(st, |e, by| e.like = (e.like + by).max(0), 1);
                            bump_tp(st, |e, by| e.like = (e.like + by).max(0), 1);
                        }
                    }
                    "unlike" => {
                        if st.liked.iter().any(|e| e.id == id) {
                            st.liked.retain(|e| e.id != id);
                            bump_src(st, |e, by| e.like = (e.like + by).max(0), -1);
                            bump_tp(st, |e, by| e.like = (e.like + by).max(0), -1);
                        }
                    }
                    "dislike" => {
                        if st.liked.iter().any(|e| e.id == id) {
                            st.liked.retain(|e| e.id != id);
                            bump_src(st, |e, by| e.like = (e.like + by).max(0), -1);
                            bump_tp(st, |e, by| e.like = (e.like + by).max(0), -1);
                        }
                        if !st.disliked.iter().any(|e| e.id == id) {
                            st.disliked.insert(0, make_entry());
                            bump_src(st, |e, by| e.dis = (e.dis + by).max(0), 1);
                            bump_tp(st, |e, by| e.dis = (e.dis + by).max(0), 1);
                        }
                    }
                    "undislike" => {
                        if st.disliked.iter().any(|e| e.id == id) {
                            st.disliked.retain(|e| e.id != id);
                            bump_src(st, |e, by| e.dis = (e.dis + by).max(0), -1);
                            bump_tp(st, |e, by| e.dis = (e.dis + by).max(0), -1);
                        }
                    }
                    "ban" => {
                        if !st.banned.contains(&sid) {
                            st.banned.push(sid.clone());
                        }
                    }
                    "unban" => {
                        st.banned.retain(|b| b != &sid);
                    }
                    _ => {}
                }
            })
            .await?;
            Ok(json_ok(json!({ "ok": true })))
        }
        ("feed", "GET") => {
            if !state.limiter.allow("news-feed", uid, 120, Duration::from_secs(60)) {
                return Err(err(429, json!({ "error": "Demasiadas peticiones" })));
            }
            let now = now_secs();
            let cfg = repo::load_config(&state.pool, uid).await?;
            let prefs = prefs_from_config(&cfg);
            if !is_enabled(&cfg) {
                return Ok(json_ok(json!({ "status": "off", "items": [], "next": null })));
            }
            touch(state, uid, &cfg).await;

            let q = |k: &str| ctx.query.get(k).map(String::as_str).unwrap_or("");
            let surface = if q("surface") == "strip" { "strip" } else { "tab" };
            let limit: usize = if surface == "strip" {
                panel_news_count(&cfg)
            } else {
                q("limit").parse::<i64>().unwrap_or(30).clamp(1, 60) as usize
            };
            let cursor: usize = if surface == "strip" {
                0
            } else {
                q("cursor").parse::<i64>().unwrap_or(0).max(0) as usize
            };
            let topic = if TOPICS.contains(&q("topic")) { q("topic") } else { "" };
            let sort = if ["foryou", "recent"].contains(&q("sort")) {
                q("sort").to_string()
            } else {
                prefs.sort.clone()
            };
            let general = !q("general").is_empty() && q("general") != "0";
            let want_refresh = !q("refresh").is_empty() && q("refresh") != "0";
            let force = want_refresh && state.limiter.allow("news-ref", uid, 6, Duration::from_secs(300));

            ensure_fresh(state, force).await?;
            let pool = load_pool(state).await?;
            let day_key = day_key_for_tz(&user_timezone(state, &cfg), now);

            let fs = if prefs.personalize && !general {
                match load_or_compute_rank(state, uid, &cfg, &pool, &day_key, now).await? {
                    Ok(r) => r,
                    Err(()) => {
                        return Ok(json_ok(json!({
                            "status": "computing",
                            "items": [],
                            "next": null,
                            "dayKey": day_key,
                        })));
                    }
                }
            } else {
                None
            };

            let (st, _, _) = load_user_state(state, uid).await?;
            let (sel, counts) = select(
                &pool,
                &prefs,
                &st,
                fs.as_ref(),
                SelectOpts {
                    now,
                    general,
                    sort: &sort,
                    topic,
                },
            );
            let total = sel.len();
            let page: Vec<&Selected> = sel.iter().skip(cursor).take(limit).collect();
            let mut items = Vec::with_capacity(page.len());
            let mut srcs = Map::new();
            for c in &page {
                items.push(out_item(c));
                if let Some(f) = find_feed(&c.src) {
                    srcs.insert(c.src.clone(), json!({ "name": f.name, "site": f.site }));
                }
            }
            if cursor == 0 && !items.is_empty() && prefs.personalize {
                let shown: HashSet<&str> = st.shown.iter().map(String::as_str).collect();
                let fresh: Vec<(String, String)> = page
                    .iter()
                    .filter(|c| !shown.contains(c.item.id.as_str()))
                    .map(|c| (c.src.clone(), c.item.id.clone()))
                    .collect();
                if !fresh.is_empty() {
                    mutate_user_state(state, uid, move |s| {
                        for (sid, art_id) in fresh {
                            s.src.entry(sid).or_default().imp += 1;
                            s.shown.insert(0, art_id);
                        }
                    })
                    .await?;
                }
            }
            let next = if cursor + limit < total {
                Some(cursor + limit)
            } else {
                None
            };
            let personalized = fs.as_ref().is_some_and(|r| !r.vec.is_empty());
            Ok(json_ok(json!({
                "status": "ready",
                "items": items,
                "sources": srcs,
                "next": next,
                "total": total,
                "topicCounts": counts,
                "dayKey": day_key,
                "personalized": personalized,
                "updatedAt": pool.built_at * 1000,
            })))
        }
        _ => Err(err(
            404,
            json!({
                "error": "Ruta de noticias desconocida",
                "use": ["news/feed", "news/feedback", "news/reset", "news/sources"],
            }),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizacion_y_tokens_filtran_stopwords() {
        assert_eq!(norm("España: ¡Última hora!"), "espana ultima hora");
        let tk = tokens("El Gobierno aprueba nuevas medidas económicas en España");
        assert!(tk.contains(&"gobierno".to_string()));
        assert!(tk.contains(&"medida".to_string())); // plural simple
        assert!(!tk.contains(&"el".to_string()));
        assert!(!tk.contains(&"en".to_string()));
    }

    #[test]
    fn limpia_urls_de_seguimiento_y_calcula_id() {
        let u = clean_url("https://www.elpais.com/espana/2026/noticia.html?utm_source=x&id=42#top").unwrap();
        assert_eq!(u, "https://www.elpais.com/espana/2026/noticia.html?id=42");
        assert_eq!(urlkey(&u), "elpais.com/espana/2026/noticia.html?id=42");
        assert_eq!(article_id(&u).len(), 12);
    }

    #[test]
    fn sanea_preferencias_de_noticias() {
        let c = clean_prefs_value(&json!({
            "personalize": 0,
            "maxAgeHours": 7,
            "lang": "en",
            "region": "bad",
            "topics": { "ciencia": "more", "invalido": "more" },
            "sourcesOff": ["rtve", "noexiste", "rtve"],
        }));
        assert_eq!(c["personalize"], false);
        assert_eq!(c["maxAgeHours"], 24);
        assert_eq!(c["lang"], "en");
        assert_eq!(c["region"], "all");
        assert_eq!(c["topics"], json!({ "ciencia": "more" }));
        assert_eq!(c["sourcesOff"], json!(["rtve"]));
    }

    #[test]
    fn parsea_rss_y_atom() {
        let rss = r#"<rss><channel><item>
            <title><![CDATA[Avance en inteligencia artificial]]></title>
            <link>https://example.com/ia?utm_campaign=1</link>
            <description>Un nuevo modelo abierto.</description>
            <pubDate>Sun, 13 Dec 2026 10:00:00 +0000</pubDate>
        </item></channel></rss>"#;
        let items = parse_feed(rss, "general", 1_800_000_000);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].t, "Avance en inteligencia artificial");
        assert_eq!(items[0].u, "https://example.com/ia");
        assert_eq!(items[0].tp, "tecnologia");

        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><entry>
            <title>NASA launches probe</title>
            <link rel="alternate" href="https://example.com/nasa"/>
            <summary>Space science mission.</summary>
            <published>2026-12-13T09:00:00Z</published>
        </entry></feed>"#;
        let aitems = parse_feed(atom, "ciencia", 1_800_000_000);
        assert_eq!(aitems.len(), 1);
        assert_eq!(aitems[0].tp, "ciencia");
        assert_eq!(aitems[0].u, "https://example.com/nasa");
    }

    #[test]
    fn seleccion_filtra_y_limita_por_medio() {
        let now = 1_800_000_000;
        let mut items = Vec::new();
        for i in 0..6 {
            items.push(PoolItem {
                id: format!("aaaaaaaaaaa{i}"),
                t: format!("Titular {i}"),
                d: String::new(),
                u: format!("https://elpais.com/{i}"),
                s: "elpais".to_string(),
                ts: now - i * 60,
                seen: now,
                tp: "sociedad".to_string(),
                srcs: vec!["elpais".to_string()],
                cov: 1,
                w: HashMap::new(),
            });
        }
        items.push(PoolItem {
            id: "bbbbbbbbbbbb".to_string(),
            t: "Otra noticia".to_string(),
            d: String::new(),
            u: "https://rtve.es/1".to_string(),
            s: "rtve".to_string(),
            ts: now - 500,
            seen: now,
            tp: "politica".to_string(),
            srcs: vec!["rtve".to_string()],
            cov: 1,
            w: HashMap::new(),
        });
        let pool = Pool { built_at: now, items, by_id: HashMap::new() };
        let prefs = NewsPrefs::default();
        let st = UserNewsState::default();
        let (sel, _) = select(&pool, &prefs, &st, None, SelectOpts { now, general: false, sort: "foryou", topic: "" });
        // Con solo 7 items en el pool (< TOP_N), todos entran, pero los 3 primeros de elpais preceden a rtve o rtve entra en cuanto se llega al límite de 3 por medio
        let top4_elpais = sel.iter().take(4).filter(|c| c.src == "elpais").count();
        assert_eq!(top4_elpais, 3);
    }
}
