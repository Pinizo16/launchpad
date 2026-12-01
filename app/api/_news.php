<?php
/**
 * Launchpad — Noticias (barra en Inicio + pestaña).
 *
 * Piezas:
 *   - Catálogo curado de feeds (lp_news_catalog) y descarga solo desde el servidor (la CSP impide pedirlos desde el navegador).
 *   - Parser RSS 2.0 / Atom, deduplicación y pool compartido en data/newscache/ (sin datos personales).
 *   - Perfil de intereses por usuario (data/users/<sub>/news.json) y ranking del día (news_feed.json), que se calcula
 *     a las 05:00 locales del usuario (cron) o al abrir Launchpad si aún no existe (bajo demanda, con bloqueo).
 *   - Índice pequeño data/news_users.json para que el cron no escanee todas las carpetas de usuario.
 *
 * Rutas (index.php → lp_news_route):
 *   GET  news/feed?surface=strip|tab&limit=&cursor=&topic=&sort=foryou|recent&general=1&refresh=1
 *   POST news/feedback {id, sourceId, action: open|like|unlike|dislike|undislike|ban|unban}
 *   POST news/reset      GET news/sources
 *   cron/news (aislado), cron/news-check (comprobador de feeds) — solo con el secreto del cron.
 *
 * Compatible con PHP 7.4+. Cualquier dato de un feed se trata como NO fiable.
 */
if (defined('LP_NEWS_LOADED')) {
    return;
}
define('LP_NEWS_LOADED', true);

if (!function_exists('lp_ai_guard_url')) {
    require_once __DIR__ . '/_ai.php';
}
require_once __DIR__ . '/_ai_web.php';

/* ------------------------------------------------------------------ */
/* Constantes del algoritmo (ajustables)                               */
/* ------------------------------------------------------------------ */

const LP_NEWS_UA = 'Mozilla/5.0 (compatible; LaunchpadNews/1.0; personal dashboard, RSS reader)';
const LP_NEWS_W_REL = 0.40;      // relevancia (coseno TF-IDF con el perfil) — o cobertura si no hay perfil
const LP_NEWS_W_FRESH = 0.25;    // frescura
const LP_NEWS_W_SRC = 0.15;      // afinidad de medio
const LP_NEWS_W_TOPIC = 0.10;    // tema elegido
const LP_NEWS_W_QUAL = 0.10;     // calidad (fiabilidad del medio + cobertura)
const LP_NEWS_FRESH_HALF_H = 12; // semivida de la frescura, en horas
const LP_NEWS_REL_NORM = 0.35;   // coseno que cuenta como relevancia 1
const LP_NEWS_OPENED_PENALTY = 0.25;
const LP_NEWS_EXPLORE = 0.15;    // fracción de huecos para titulares generales fuera del perfil
const LP_NEWS_TOP_N = 20;        // ventana en la que se limita por medio
const LP_NEWS_MAX_PER_SOURCE = 3;
const LP_NEWS_TOPIC_PENALTY = 0.06;
const LP_NEWS_JACCARD = 0.6;     // similitud de titulares para agrupar
const LP_NEWS_POOL_MAX = 600;
const LP_NEWS_POOL_TTL = 259200; // 72 h
const LP_NEWS_FEED_EVERY = 900;  // cada feed se refresca como mucho cada 15 min
const LP_NEWS_STALE = 1200;      // pool más viejo de 20 min → refresco perezoso
const LP_NEWS_VEC_POS = 200;     // términos del vector de intereses
const LP_NEWS_VEC_NEG = 40;
const LP_NEWS_MIN_SIGNALS = 5;
const LP_NEWS_ACTIVE_WINDOW = 172800; // 48 h
const LP_NEWS_DAY_SHIFT = 18000;      // el «día de noticias» cambia a las 05:00 locales
const LP_NEWS_LIST_MAX = 500;
const LP_NEWS_CANDIDATES = 240;
const LP_NEWS_TOPICS = ['politica', 'economia', 'internacional', 'tecnologia', 'ciencia', 'deportes', 'cultura', 'salud', 'videojuegos', 'sociedad'];

/* ------------------------------------------------------------------ */
/* Catálogo de medios                                                  */
/* ------------------------------------------------------------------ */

/**
 * Catálogo curado. Fácil de editar: una fila por medio.
 *   [id, nombre, URL del feed (SOLO https), web (para el favicon), idioma, región (es|intl), categoría, fiabilidad 0..1]
 * categoría: general | internacional | tecnologia | deportes | videojuegos | economia | ciencia | cultura | salud
 *
 * ATENCIÓN: las URLs de feed de esta lista NO se han podido comprobar desde el entorno de desarrollo (sin acceso
 * a esos servidores). Todas llevan 'verify' => true. Compruébalas con ?path=cron/news-check&secret=… y corrige o
 * borra las que fallen: un feed roto solo se reintenta con retroceso progresivo y no afecta al resto.
 */
function lp_news_catalog(): array
{
    static $cat = null;
    if ($cat !== null) {
        return $cat;
    }
    $rows = [
        ['rtve', 'RTVE', 'https://www.rtve.es/api/noticias.rss', 'https://www.rtve.es/', 'es', 'es', 'general', 0.90],
        ['elpais', 'El País', 'https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada', 'https://elpais.com/', 'es', 'es', 'general', 0.90],
        ['elmundo', 'El Mundo', 'https://e00-elmundo.uecdn.es/elmundo/rss/portada.xml', 'https://www.elmundo.es/', 'es', 'es', 'general', 0.85],
        ['20minutos', '20minutos', 'https://www.20minutos.es/rss/', 'https://www.20minutos.es/', 'es', 'es', 'general', 0.75],
        ['europapress', 'Europa Press', 'https://www.europapress.es/rss/rss.aspx', 'https://www.europapress.es/', 'es', 'es', 'general', 0.85],
        ['lavanguardia', 'La Vanguardia', 'https://www.lavanguardia.com/rss/home.xml', 'https://www.lavanguardia.com/', 'es', 'es', 'general', 0.85],
        ['bbcmundo', 'BBC Mundo', 'https://feeds.bbci.co.uk/mundo/rss.xml', 'https://www.bbc.com/mundo', 'es', 'intl', 'internacional', 0.90],
        ['dwes', 'DW Español', 'https://rss.dw.com/xml/rss-sp-all', 'https://www.dw.com/es/', 'es', 'intl', 'internacional', 0.85],
        ['xataka', 'Xataka', 'https://feeds.weblogssl.com/xataka2', 'https://www.xataka.com/', 'es', 'es', 'tecnologia', 0.80],
        ['marca', 'Marca', 'https://e00-marca.uecdn.es/rss/portada.xml', 'https://www.marca.com/', 'es', 'es', 'deportes', 0.75],
        ['vandal', 'Vandal', 'https://vandal.elespanol.com/xml.cgi', 'https://vandal.elespanol.com/', 'es', 'es', 'videojuegos', 0.75],
        ['expansion', 'Expansión', 'https://e00-expansion.uecdn.es/rss/portada.xml', 'https://www.expansion.com/', 'es', 'es', 'economia', 0.80],
        ['cincodias', 'Cinco Días', 'https://feeds.elpais.com/mrss-s/pages/ep/site/cincodias.elpais.com/portada', 'https://cincodias.elpais.com/', 'es', 'es', 'economia', 0.80],
        ['bbcworld', 'BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://www.bbc.com/news', 'en', 'intl', 'internacional', 0.90],
        ['theverge', 'The Verge', 'https://www.theverge.com/rss/index.xml', 'https://www.theverge.com/', 'en', 'intl', 'tecnologia', 0.80],
        ['arstechnica', 'Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index', 'https://arstechnica.com/', 'en', 'intl', 'tecnologia', 0.80],
        ['sciencedaily', 'ScienceDaily', 'https://www.sciencedaily.com/rss/top.xml', 'https://www.sciencedaily.com/', 'en', 'intl', 'ciencia', 0.75],
    ];
    $cat = [];
    foreach ($rows as $r) {
        $cat[$r[0]] = [
            'id' => $r[0], 'name' => $r[1], 'url' => $r[2], 'site' => $r[3],
            'lang' => $r[4], 'region' => $r[5], 'cat' => $r[6], 'w' => (float)$r[7],
            'verify' => true,
        ];
    }
    return $cat;
}

function lp_news_source_id($v): string
{
    return (is_string($v) && isset(lp_news_catalog()[$v])) ? $v : '';
}

/* ------------------------------------------------------------------ */
/* Preferencias (config.newsPrefs) — saneado y valores por defecto     */
/* ------------------------------------------------------------------ */

function lp_news_default_prefs(): array
{
    return [
        'strip' => true,
        'personalize' => true,
        'maxAgeHours' => 24,
        'topics' => [],
        'lang' => 'es',
        'region' => 'all',
        'sourcesOff' => [],
        'stripCount' => 5,
        'showDescription' => true,
        'hideRead' => false,
        'density' => 'comfortable',
        'sort' => 'foryou',
    ];
}

/** Sanea solo las claves presentes (lo usa lp_clean_config). */
function lp_news_clean_prefs($d): array
{
    $out = [];
    if (!is_array($d)) {
        return $out;
    }
    foreach (['strip', 'personalize', 'showDescription', 'hideRead'] as $k) {
        if (array_key_exists($k, $d)) {
            $out[$k] = (bool)$d[$k];
        }
    }
    if (isset($d['maxAgeHours'])) {
        $n = (int)$d['maxAgeHours'];
        $out['maxAgeHours'] = in_array($n, [3, 6, 12, 24, 48], true) ? $n : 24;
    }
    if (isset($d['stripCount'])) {
        $out['stripCount'] = max(3, min(8, (int)$d['stripCount']));
    }
    $enums = [
        'lang' => [['es', 'en', 'both'], 'es'],
        'region' => [['all', 'es', 'intl'], 'all'],
        'density' => [['comfortable', 'compact'], 'comfortable'],
        'sort' => [['foryou', 'recent'], 'foryou'],
    ];
    foreach ($enums as $k => $rule) {
        if (isset($d[$k])) {
            $out[$k] = in_array($d[$k], $rule[0], true) ? $d[$k] : $rule[1];
        }
    }
    if (isset($d['topics']) && is_array($d['topics'])) {
        $t = [];
        foreach (LP_NEWS_TOPICS as $k) {
            if (isset($d['topics'][$k]) && in_array($d['topics'][$k], ['more', 'normal', 'less', 'hide'], true)) {
                $t[$k] = $d['topics'][$k];
            }
        }
        $out['topics'] = lp_as_map($t);
    }
    if (isset($d['sourcesOff']) && is_array($d['sourcesOff'])) {
        $s = [];
        foreach ($d['sourcesOff'] as $id) {
            $id = lp_news_source_id($id);
            if ($id !== '') {
                $s[$id] = true;
            }
        }
        $out['sourcesOff'] = array_keys($s);
    }
    return $out;
}

function lp_news_prefs($config): array
{
    $p = lp_news_default_prefs();
    if (is_array($config) && isset($config['newsPrefs']) && is_array($config['newsPrefs'])) {
        $p = array_merge($p, lp_news_clean_prefs($config['newsPrefs']));
    }
    if (!is_array($p['topics'])) {
        $p['topics'] = [];
    }
    $p['topics'] = (array)$p['topics'];
    return $p;
}

function lp_news_tab_on($config): bool
{
    return is_array($config) && !empty($config['sidebarTabs']) && is_array($config['sidebarTabs']) && !empty($config['sidebarTabs']['news']);
}

/** ¿Hay alguna superficie de noticias activa? Si no, no se calcula nada. */
function lp_news_enabled($config): bool
{
    $p = lp_news_prefs($config);
    return $p['strip'] || lp_news_tab_on($config);
}

/* ------------------------------------------------------------------ */
/* Utilidades: rutas, bloqueos, lectura segura                         */
/* ------------------------------------------------------------------ */

function lp_news_dir(): string
{
    return lp_data_dir() . '/newscache';
}

/** Bloqueo NO bloqueante: devuelve un manejador o null si otro proceso ya lo tiene. */
function lp_news_lock_try(string $file)
{
    lp_mkdir(dirname($file));
    $fp = @fopen($file, 'c');
    if (!$fp) {
        return null;
    }
    if (!flock($fp, LOCK_EX | LOCK_NB)) {
        fclose($fp);
        return null;
    }
    return $fp;
}

function lp_news_unlock($fp): void
{
    if (is_resource($fp)) {
        flock($fp, LOCK_UN);
        fclose($fp);
    }
}

/** Lee un JSON del usuario sin llamar nunca a jsonOut (válido también desde el cron). */
function lp_news_read_user(string $userDir, string $name, $default = [])
{
    $r = lp_read_json_file($userDir . '/' . $name . '.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : $default;
}

function lp_news_clamp(float $v, float $lo, float $hi): float
{
    return max($lo, min($hi, $v));
}

/* ------------------------------------------------------------------ */
/* Texto: normalización, tokens, temas                                 */
/* ------------------------------------------------------------------ */

function lp_news_norm(string $s): string
{
    $s = function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
    $s = strtr($s, [
        'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n', 'ç' => 'c',
        'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u', 'â' => 'a', 'ê' => 'e', 'î' => 'i',
        'ô' => 'o', 'û' => 'u', 'ã' => 'a', 'õ' => 'o', 'ä' => 'a', 'ë' => 'e', 'ï' => 'i', 'ö' => 'o',
    ]);
    return trim((string)preg_replace('/[^a-z0-9]+/', ' ', $s));
}

function lp_news_stop(): array
{
    static $set = null;
    if ($set !== null) {
        return $set;
    }
    $words = 'de la que el en y a los del se las por un para con no una su al lo como mas pero sus le ya o este si porque esta entre '
        . 'cuando muy sin sobre tambien me hasta hay donde quien desde todo nos durante todos uno les ni contra otros ese eso ante ellos '
        . 'esto antes algunos que unos otro otras otra el tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo '
        . 'ha han fue ser son sido sera tras ayer hoy segun nuevo nueva nuevos nuevas anos ano dos tres como tiene tienen hace hacer puede '
        . 'pueden aunque cada asi dice dijo va van mas menos ser esta estan era eran fueron tras ante bajo cabe '
        . 'the and for are but not you all can had her was one our out has have this that with from they will what when your their '
        . 'there been more would about into than them then some could other which these also after year years new says said its it is '
        . 'of to in on at as by an be he she we his who how why via per vs';
    $set = array_flip(explode(' ', $words));
    return $set;
}

function lp_news_tokens(string $s): array
{
    $stop = lp_news_stop();
    $out = [];
    foreach (explode(' ', lp_news_norm($s)) as $w) {
        $n = strlen($w);
        if ($n < 3 || $n > 24 || isset($stop[$w]) || ctype_digit($w)) {
            continue;
        }
        if ($n > 4 && $w[$n - 1] === 's' && $w[$n - 2] !== 's') {
            $w = substr($w, 0, -1);
        }
        $out[] = $w;
    }
    return $out;
}

/** Términos de un artículo: título (peso 2) y descripción (peso 1), máx. 24. */
function lp_news_terms(string $title, string $desc): array
{
    $w = [];
    foreach (lp_news_tokens($title) as $t) {
        $w[$t] = ($w[$t] ?? 0) + 2;
    }
    foreach (lp_news_tokens($desc) as $t) {
        $w[$t] = ($w[$t] ?? 0) + 1;
    }
    arsort($w);
    return array_slice($w, 0, 24, true);
}

function lp_news_topic_words(): array
{
    return [
        'politica' => 'gobierno presidente congreso senado elecciones electoral ministro ministra partido pp psoe vox sumar parlamento votacion '
            . 'ley alcalde diputado diputada moncloa oposicion coalicion legislatura sanchez feijoo election parliament senate vote government minister',
        'economia' => 'economia inflacion banco bolsa ibex empresa mercado precio euro dolar pib deuda impuesto salario empleo paro hipoteca '
            . 'inversion beneficios cotizacion tipos interes economy stocks market inflation bank tax jobs profit shares',
        'internacional' => 'guerra otan onu ucrania gaza israel rusia china europa eeuu union europea conflicto ataque ejercito misil frontera '
            . 'embajada war nato troops ceasefire sanctions',
        'tecnologia' => 'tecnologia inteligencia artificial ia app iphone android google apple microsoft software ciberseguridad internet movil '
            . 'robot chip openai samsung dispositivo aplicacion tech cyber smartphone startup',
        'ciencia' => 'ciencia investigacion cientifico cientificos espacio nasa astronomia planeta clima fisica quimica biologia descubrimiento '
            . 'estudio universo cosmos especie fosil science research study space climate species',
        'deportes' => 'futbol liga gol entrenador barcelona atletico tenis baloncesto nba formula f1 ciclismo mundial olimpico olimpicos '
            . 'campeon copa jugador fichaje sport football soccer goal coach tennis match',
        'cultura' => 'cine pelicula serie musica concierto libro literatura teatro exposicion museo premio festival artista novela album '
            . 'cinema film movie music book art actor actriz director',
        'salud' => 'salud medico hospital enfermedad vacuna cancer sanidad virus tratamiento paciente dieta farmaco health doctor disease '
            . 'vaccine patients medicine',
        'videojuegos' => 'videojuego videojuegos juego playstation xbox nintendo steam consola gamer gaming game ps5 switch esports fortnite '
            . 'zelda mario minecraft',
        'sociedad' => 'sociedad educacion policia tribunal juicio sucesos accidente incendio vivienda inmigracion familia escuela universidad '
            . 'justicia crimen detenido condena crime court school housing',
    ];
}

/** Mapa token normalizado → [temas]. */
function lp_news_topic_rev(): array
{
    static $rev = null;
    if ($rev !== null) {
        return $rev;
    }
    $rev = [];
    foreach (lp_news_topic_words() as $topic => $list) {
        foreach (lp_news_tokens($list) as $tk) {
            $rev[$tk][$topic] = true;
        }
    }
    return $rev;
}

function lp_news_topic_tokens(string $topic): array
{
    $words = lp_news_topic_words();
    return isset($words[$topic]) ? array_values(array_unique(lp_news_tokens($words[$topic]))) : [];
}

function lp_news_classify(string $cat, string $title, string $desc): string
{
    if (in_array($cat, ['tecnologia', 'deportes', 'videojuegos', 'economia', 'ciencia', 'cultura', 'salud'], true)) {
        return $cat;
    }
    $rev = lp_news_topic_rev();
    $score = [];
    foreach ([[$title, 2], [$desc, 1]] as $pair) {
        foreach (lp_news_tokens($pair[0]) as $tk) {
            if (isset($rev[$tk])) {
                foreach ($rev[$tk] as $topic => $_) {
                    $score[$topic] = ($score[$topic] ?? 0) + $pair[1];
                }
            }
        }
    }
    if ($score) {
        arsort($score);
        $best = (string)key($score);
        if ($score[$best] >= 2) {
            return $best;
        }
    }
    return $cat === 'internacional' ? 'internacional' : 'sociedad';
}

/* ------------------------------------------------------------------ */
/* URLs                                                                */
/* ------------------------------------------------------------------ */

/** URL http(s) sin parámetros de seguimiento ni fragmento; null si no es válida. */
function lp_news_clean_url(string $u): ?string
{
    $u = trim(html_entity_decode($u, ENT_QUOTES | ENT_HTML5, 'UTF-8'));
    if ($u === '' || strlen($u) > 2048) {
        return null;
    }
    $p = @parse_url($u);
    if (!is_array($p) || empty($p['host']) || !in_array(strtolower((string)($p['scheme'] ?? '')), ['http', 'https'], true)) {
        return null;
    }
    $url = $u;
    $hash = strpos($url, '#');
    if ($hash !== false) {
        $url = substr($url, 0, $hash);
    }
    $q = strpos($url, '?');
    if ($q !== false) {
        $base = substr($url, 0, $q);
        $keep = [];
        foreach (explode('&', substr($url, $q + 1)) as $pair) {
            if ($pair === '') {
                continue;
            }
            $k = urldecode((string)strtok($pair, '='));
            if (preg_match('/^(utm_|fbclid$|gclid$|mc_|ref$|cmpid$|ito$|xtor$|at_|s_kwcid$|ocid$|ns_|wt\.)/i', $k)) {
                continue;
            }
            $keep[] = $pair;
        }
        $url = $base . ($keep ? '?' . implode('&', $keep) : '');
    }
    return lp_safe_http_url($url);
}

function lp_news_urlkey(string $url): string
{
    $p = @parse_url($url);
    $host = preg_replace('/^www\./', '', strtolower((string)($p['host'] ?? '')));
    $path = rtrim((string)($p['path'] ?? ''), '/');
    $query = isset($p['query']) ? '?' . $p['query'] : '';
    return $host . strtolower($path) . $query;
}

function lp_news_id(string $url): string
{
    return substr(sha1(lp_news_urlkey($url)), 0, 12);
}

/* ------------------------------------------------------------------ */
/* HTTP (anti-SSRF con lp_ai_guard_url en cada salto)                  */
/* ------------------------------------------------------------------ */

/** @return array [estado, cuerpo, content-type, etag, last-modified] */
function lp_news_http(string $url, array $extra, int $timeout): array
{
    $maxBytes = 2000000;
    for ($hop = 0; $hop <= 3; $hop++) {
        $resolve = lp_ai_guard_url($url); // lanza RuntimeException si no es https público
        $raw = '';
        $status = 0;
        $loc = '';
        $ctype = '';
        $etag = '';
        $lm = '';
        $ch = curl_init($url);
        $opts = [
            CURLOPT_HTTPHEADER => array_merge([
                'User-Agent: ' . LP_NEWS_UA,
                'Accept: application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
                'Accept-Language: es,en;q=0.8',
            ], $extra),
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT => max(2, $timeout),
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_ENCODING => '',
            CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$status, &$loc, &$ctype, &$etag, &$lm) {
                if (stripos($line, 'HTTP/') === 0) {
                    $p = explode(' ', trim($line), 3);
                    $status = (int)($p[1] ?? 0);
                    $loc = '';
                    $ctype = '';
                } elseif (stripos($line, 'location:') === 0) {
                    $loc = trim(substr($line, 9));
                } elseif (stripos($line, 'content-type:') === 0) {
                    $ctype = trim(substr($line, 13));
                } elseif (stripos($line, 'etag:') === 0) {
                    $etag = trim(substr($line, 5));
                } elseif (stripos($line, 'last-modified:') === 0) {
                    $lm = trim(substr($line, 14));
                }
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => function ($c, $chunk) use (&$raw, $maxBytes) {
                if (strlen($raw) >= $maxBytes) {
                    return 0;
                }
                $raw .= $chunk;
                return strlen($chunk);
            },
        ];
        if ($resolve) {
            $opts[CURLOPT_RESOLVE] = $resolve;
        }
        curl_setopt_array($ch, $opts);
        curl_exec($ch);
        $errno = curl_errno($ch);
        $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $status = $status > 0 ? $status : $http;
        if ($status === 0 || ($errno && $errno !== 23 && $raw === '')) {
            throw new RuntimeException('sin conexión o tiempo agotado');
        }
        if (in_array($status, [301, 302, 303, 307, 308], true) && $loc !== '') {
            $p = parse_url($url);
            if (strpos($loc, '//') === 0) {
                $loc = 'https:' . $loc;
            } elseif ($loc[0] === '/') {
                $loc = 'https://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : '') . $loc;
            } elseif (stripos($loc, 'http://') === 0) {
                $loc = 'https://' . substr($loc, 7);
            } elseif (stripos($loc, 'https://') !== 0) {
                $loc = 'https://' . $p['host'] . rtrim(dirname($p['path'] ?? '/'), '/') . '/' . $loc;
            }
            $url = $loc;
            continue;
        }
        return [$status, $raw, $ctype, $etag, $lm];
    }
    throw new RuntimeException('demasiadas redirecciones');
}

/* ------------------------------------------------------------------ */
/* Parser RSS 2.0 / Atom                                               */
/* ------------------------------------------------------------------ */

function lp_news_to_utf8(string $xml, string $ctype): string
{
    $enc = '';
    if (preg_match('/<\?xml[^>]*encoding\s*=\s*["\']([\w\-]+)["\']/i', substr($xml, 0, 200), $m)) {
        $enc = strtolower($m[1]);
    }
    if ($enc !== '' && $enc !== 'utf-8' && $enc !== 'utf8' && function_exists('mb_convert_encoding')) {
        $c = @mb_convert_encoding($xml, 'UTF-8', $enc);
        if (is_string($c) && $c !== '') {
            return $c;
        }
    }
    return lp_ai_web_utf8($xml, $ctype);
}

function lp_news_tag(string $block, string $tag): string
{
    $q = preg_quote($tag, '~');
    return preg_match('~<' . $q . '\b[^>]*>(.*?)</' . $q . '>~is', $block, $m) ? $m[1] : '';
}

function lp_news_plain(string $s, int $max): string
{
    // Descripciones con HTML escapado dentro de CDATA: se decodifica una vez más antes de quitar etiquetas
    $s = (string)preg_replace('~<!\[CDATA\[(.*?)\]\]>~s', '$1', $s);
    $s = html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    return lp_ai_web_txt($s, $max);
}

/**
 * Devuelve artículos normalizados: [id, t, d, u, ts, seen(0), k, w].
 * ts en segundos; 0 si el feed no trae fecha. Se descartan fechas futuras (> 5 min).
 */
function lp_news_parse(string $xml, array $feed, int $now): array
{
    $blocks = [];
    if (preg_match_all('~<item\b[^>]*>(.*?)</item>~is', $xml, $m)) {
        foreach ($m[1] as $b) {
            $blocks[] = [$b, false];
        }
    } elseif (preg_match_all('~<entry\b[^>]*>(.*?)</entry>~is', $xml, $m)) {
        foreach ($m[1] as $b) {
            $blocks[] = [$b, true];
        }
    }
    $out = [];
    foreach ($blocks as $pair) {
        $it = $pair[0];
        $atom = $pair[1];
        $title = lp_news_plain(lp_news_tag($it, 'title'), 200);
        if ($title === '') {
            continue;
        }
        $link = '';
        if ($atom) {
            if (preg_match_all('~<link\b([^>]*)>~is', $it, $ls, PREG_SET_ORDER)) {
                foreach ($ls as $l) {
                    if (!preg_match('~\bhref\s*=\s*(["\'])(.*?)\1~is', $l[1], $h)) {
                        continue;
                    }
                    $rel = preg_match('~\brel\s*=\s*(["\'])(.*?)\1~is', $l[1], $rm) ? strtolower($rm[2]) : 'alternate';
                    if ($rel === 'alternate') {
                        $link = $h[2];
                        break;
                    }
                    if ($link === '') {
                        $link = $h[2];
                    }
                }
            }
        } else {
            $link = trim((string)preg_replace('~<!\[CDATA\[(.*?)\]\]>~s', '$1', lp_news_tag($it, 'link')));
            if ($link === '') {
                $g = trim((string)preg_replace('~<!\[CDATA\[(.*?)\]\]>~s', '$1', lp_news_tag($it, 'guid')));
                if (preg_match('~^https?://~i', $g)) {
                    $link = $g;
                }
            }
        }
        $url = lp_news_clean_url($link);
        if ($url === null) {
            continue;
        }
        if ($atom) {
            $descRaw = lp_news_tag($it, 'summary');
            if (trim($descRaw) === '') {
                $descRaw = lp_news_tag($it, 'content');
            }
            $dateRaw = lp_news_tag($it, 'published');
            if (trim($dateRaw) === '') {
                $dateRaw = lp_news_tag($it, 'updated');
            }
        } else {
            $descRaw = lp_news_tag($it, 'description');
            if (trim($descRaw) === '') {
                $descRaw = lp_news_tag($it, 'content:encoded');
            }
            $dateRaw = lp_news_tag($it, 'pubDate');
            if (trim($dateRaw) === '') {
                $dateRaw = lp_news_tag($it, 'dc:date');
            }
        }
        $desc = lp_news_plain($descRaw, 220);
        if ($desc === $title) {
            $desc = '';
        }
        $ts = 0;
        $dr = trim(lp_news_plain($dateRaw, 64));
        if ($dr !== '') {
            $t = strtotime($dr);
            $ts = $t ? (int)$t : 0;
        }
        if ($ts > $now + 300) {
            continue; // fecha futura
        }
        $out[] = [
            'id' => lp_news_id($url),
            't' => $title,
            'd' => $desc,
            'u' => $url,
            'ts' => $ts,
            'seen' => 0,
            'k' => lp_news_urlkey($url),
            'tp' => lp_news_classify((string)($feed['cat'] ?? 'general'), $title, $desc),
            'w' => lp_news_terms($title, $desc),
        ];
        if (count($out) >= 80) {
            break;
        }
    }
    return $out;
}

/* ------------------------------------------------------------------ */
/* Feeds: estado por feed, descarga y pool compartido                  */
/* ------------------------------------------------------------------ */

function lp_news_feed_file(string $id): string
{
    return lp_news_dir() . '/feed_' . preg_replace('/[^a-z0-9_]/', '', $id) . '.json';
}

function lp_news_feed_load(string $id): array
{
    $r = lp_read_json_file(lp_news_feed_file($id));
    $s = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
    return $s + ['id' => $id, 'etag' => '', 'lm' => '', 'fetchedAt' => 0, 'next' => 0, 'fails' => 0, 'ok' => null, 'status' => 0, 'err' => '', 'ms' => 0, 'items' => []];
}

/** Descarga un feed. Devuelve su nuevo estado (nunca lanza). */
function lp_news_fetch_feed(array $feed, array $old, int $now, int $timeout): array
{
    $t0 = microtime(true);
    $st = $old;
    $err = '';
    $code = 0;
    try {
        $hdr = [];
        if (!empty($old['etag'])) {
            $hdr[] = 'If-None-Match: ' . $old['etag'];
        }
        if (!empty($old['lm'])) {
            $hdr[] = 'If-Modified-Since: ' . $old['lm'];
        }
        list($code, $body, $ctype, $etag, $lm) = lp_news_http($feed['url'], $hdr, $timeout);
        if ($code === 304) {
            $st['ok'] = true;
        } elseif ($code >= 200 && $code < 300 && $body !== '') {
            $xml = lp_news_to_utf8($body, $ctype);
            $items = lp_news_parse($xml, $feed, $now);
            if (!$items && !preg_match('~<(item|entry)\b~i', $xml)) {
                $err = 'la respuesta no es un feed RSS/Atom';
            } else {
                $prev = [];
                foreach ((array)($old['items'] ?? []) as $o) {
                    if (is_array($o) && isset($o['id'])) {
                        $prev[$o['id']] = $o;
                    }
                }
                foreach ($items as &$it) {
                    $it['seen'] = isset($prev[$it['id']]) ? (int)($prev[$it['id']]['seen'] ?? $now) : $now;
                    if ($it['ts'] <= 0) {
                        $it['ts'] = $it['seen']; // sin fecha: usamos cuándo lo vimos por primera vez
                    }
                }
                unset($it);
                $st['items'] = $items;
                $st['etag'] = $etag;
                $st['lm'] = $lm;
                $st['ok'] = true;
            }
        } else {
            $err = 'HTTP ' . $code;
        }
    } catch (\Throwable $e) {
        $err = lp_clean_text($e->getMessage(), 120);
    }
    $st['status'] = $code;
    $st['fetchedAt'] = $now;
    $st['ms'] = (int)round((microtime(true) - $t0) * 1000);
    if ($err === '') {
        $st['fails'] = 0;
        $st['err'] = '';
        $st['next'] = $now + LP_NEWS_FEED_EVERY + (crc32((string)$feed['id']) % 120);
    } else {
        $st['ok'] = false;
        $st['fails'] = (int)($old['fails'] ?? 0) + 1;
        $st['err'] = $err;
        $st['next'] = $now + min(21600, LP_NEWS_FEED_EVERY * (1 << min(5, $st['fails'])));
    }
    return $st;
}

function lp_news_tset(string $title): array
{
    return array_flip(array_unique(lp_news_tokens($title)));
}

/** Fusiona los feeds en data/newscache/pool.json (sin duplicados, con cobertura). */
function lp_news_build_pool(?array $states = null): array
{
    $now = time();
    $catalog = lp_news_catalog();
    $cand = [];
    foreach ($catalog as $id => $f) {
        $s = $states[$id] ?? lp_news_feed_load($id);
        foreach ((array)($s['items'] ?? []) as $it) {
            if (!is_array($it) || empty($it['id'])) {
                continue;
            }
            $ts = (int)($it['ts'] ?? 0);
            if ($ts <= 0 || $ts > $now + 300 || ($now - $ts) > LP_NEWS_POOL_TTL) {
                continue;
            }
            $it['s'] = $id;
            $it['_w'] = $f['w'];
            $cand[] = $it;
        }
    }
    // Primero los medios más fiables y, dentro de cada uno, lo más reciente
    usort($cand, function ($a, $b) {
        if ($a['_w'] !== $b['_w']) {
            return $a['_w'] < $b['_w'] ? 1 : -1;
        }
        return $b['ts'] <=> $a['ts'];
    });
    $groups = [];
    $byKey = [];
    $inv = [];   // palabra → índices de grupo
    foreach ($cand as $it) {
        $key = (string)($it['k'] ?? '');
        if ($key !== '' && isset($byKey[$key])) {
            $g = $byKey[$key];
            if (!in_array($it['s'], $groups[$g]['srcs'], true)) {
                $groups[$g]['srcs'][] = $it['s'];
            }
            $groups[$g]['seen'] = min($groups[$g]['seen'], (int)($it['seen'] ?? $it['ts']));
            continue;
        }
        $set = lp_news_tset((string)$it['t']);
        $match = -1;
        if (count($set) >= 3) {
            $votes = [];
            foreach ($set as $w => $_) {
                if (isset($inv[$w]) && count($inv[$w]) <= 40) {
                    foreach ($inv[$w] as $gi) {
                        $votes[$gi] = ($votes[$gi] ?? 0) + 1;
                    }
                }
            }
            foreach ($votes as $gi => $n) {
                if ($n < 2) {
                    continue;
                }
                $other = $groups[$gi]['_set'];
                $inter = count(array_intersect_key($set, $other));
                $union = count($set) + count($other) - $inter;
                if ($union > 0 && $inter / $union >= LP_NEWS_JACCARD) {
                    $match = $gi;
                    break;
                }
            }
        }
        if ($match >= 0) {
            if (!in_array($it['s'], $groups[$match]['srcs'], true)) {
                $groups[$match]['srcs'][] = $it['s'];
            }
            $groups[$match]['seen'] = min($groups[$match]['seen'], (int)($it['seen'] ?? $it['ts']));
            if ($key !== '') {
                $byKey[$key] = $match;
            }
            continue;
        }
        $gi = count($groups);
        $groups[$gi] = [
            'id' => (string)$it['id'], 't' => (string)$it['t'], 'd' => (string)($it['d'] ?? ''), 'u' => (string)$it['u'],
            's' => (string)$it['s'], 'ts' => (int)$it['ts'], 'seen' => (int)($it['seen'] ?? $it['ts']),
            'tp' => (string)($it['tp'] ?? 'sociedad'), 'srcs' => [(string)$it['s']],
            'w' => is_array($it['w'] ?? null) ? $it['w'] : [], '_set' => $set,
        ];
        if ($key !== '') {
            $byKey[$key] = $gi;
        }
        foreach ($set as $w => $_) {
            $inv[$w][] = $gi;
        }
    }
    usort($groups, function ($a, $b) {
        return $b['ts'] <=> $a['ts'];
    });
    $items = [];
    foreach (array_slice($groups, 0, LP_NEWS_POOL_MAX) as $g) {
        unset($g['_set']);
        $g['cov'] = count($g['srcs']);
        $items[] = $g;
    }
    $pool = ['v' => 1, 'builtAt' => $now, 'items' => $items];
    lp_mkdir(lp_news_dir(), 0750);
    lp_write_atomic(lp_news_dir() . '/pool.json', lp_json_encode($pool));
    return $pool;
}

/** Pool actual (caché por petición). */
function lp_news_pool(bool $reload = false): array
{
    static $cache = null;
    if ($cache !== null && !$reload) {
        return $cache;
    }
    $r = lp_read_json_file(lp_news_dir() . '/pool.json');
    $items = [];
    $built = 0;
    if ($r['ok'] && is_array($r['data'])) {
        $built = (int)($r['data']['builtAt'] ?? 0);
        $items = is_array($r['data']['items'] ?? null) ? $r['data']['items'] : [];
    }
    $by = [];
    foreach ($items as $i => $it) {
        if (is_array($it) && isset($it['id'])) {
            $by[$it['id']] = $i;
        }
    }
    $cache = ['builtAt' => $built, 'items' => $items, 'byId' => $by];
    return $cache;
}

/**
 * Descarga los feeds que toca (o todos con $force). Bloqueo global no bloqueante: si otro proceso está
 * refrescando, no se hace nada. Presupuesto de tiempo en segundos.
 */
function lp_news_refresh(float $budget = 8.0, bool $force = false): array
{
    lp_mkdir(lp_news_dir(), 0750);
    $lock = lp_news_lock_try(lp_news_dir() . '/.lock-refresh');
    if ($lock === null) {
        return ['ok' => true, 'skipped' => 'locked'];
    }
    try {
        $t0 = microtime(true);
        $now = time();
        $catalog = lp_news_catalog();
        $states = [];
        foreach ($catalog as $id => $f) {
            $states[$id] = lp_news_feed_load($id);
        }
        $order = array_keys($catalog);
        usort($order, function ($a, $b) use ($states, $force) {
            $ka = $force ? (int)$states[$a]['fetchedAt'] : (int)$states[$a]['next'];
            $kb = $force ? (int)$states[$b]['fetchedAt'] : (int)$states[$b]['next'];
            return $ka <=> $kb;
        });
        $res = ['ok' => true, 'fetched' => 0, 'ok_feeds' => 0, 'failed' => [], 'complete' => true];
        foreach ($order as $id) {
            $left = $budget - (microtime(true) - $t0);
            if ($left < 2.5) {
                $res['complete'] = false;
                break;
            }
            if (!$force && (int)$states[$id]['next'] > $now) {
                continue;
            }
            $new = lp_news_fetch_feed($catalog[$id], $states[$id], $now, (int)min(7, floor($left)));
            $states[$id] = $new;
            lp_write_atomic(lp_news_feed_file($id), lp_json_encode($new));
            $res['fetched']++;
            if ($new['ok']) {
                $res['ok_feeds']++;
            } else {
                $res['failed'][$id] = $new['err'];
            }
        }
        $poolFile = lp_news_dir() . '/pool.json';
        if ($res['fetched'] > 0 || !is_file($poolFile)) {
            lp_news_build_pool($states);
            lp_news_pool(true);
        }
        $res['seconds'] = round(microtime(true) - $t0, 2);
        return $res;
    } finally {
        lp_news_unlock($lock);
    }
}

/** Refresco perezoso: solo si el pool no existe o tiene más de 20 min (o $force). */
function lp_news_ensure_fresh(bool $force = false): void
{
    $pool = lp_news_pool();
    if (!$force && $pool['builtAt'] > 0 && (time() - $pool['builtAt']) < LP_NEWS_STALE) {
        return;
    }
    @set_time_limit(40);
    lp_news_refresh(7.0, $force);
    lp_news_pool(true);
}

/* ------------------------------------------------------------------ */
/* Estado del usuario (news.json) y ranking del día (news_feed.json)   */
/* ------------------------------------------------------------------ */

function lp_news_state_default(): array
{
    return ['liked' => [], 'disliked' => [], 'banned' => [], 'seen' => [], 'src' => [], 'topics' => [], 'shown' => []];
}

function lp_news_user_state(string $userDir): array
{
    $s = lp_news_read_user($userDir, 'news', []);
    $s = array_merge(lp_news_state_default(), $s);
    foreach (['liked', 'disliked', 'banned', 'seen', 'shown'] as $k) {
        if (!is_array($s[$k])) {
            $s[$k] = [];
        }
    }
    foreach (['src', 'topics'] as $k) {
        if (!is_array($s[$k])) {
            $s[$k] = [];
        }
    }
    return $s;
}

function lp_news_state_trim(array $st): array
{
    foreach (['liked', 'disliked', 'seen'] as $k) {
        $st[$k] = array_slice(array_values($st[$k]), 0, LP_NEWS_LIST_MAX);
    }
    $st['banned'] = array_slice(array_values(array_unique($st['banned'])), 0, 60);
    $st['shown'] = array_slice(array_values($st['shown']), 0, 400);
    if (count($st['src']) > 80) {
        $st['src'] = array_slice($st['src'], 0, 80, true);
    }
    return $st;
}

/** Modifica news.json dentro de un bloqueo. $fn recibe el estado por referencia. */
function lp_news_state_mutate(string $userDir, callable $fn): void
{
    lp_with_lock($userDir, 'news', function () use ($userDir, $fn) {
        $st = lp_news_user_state($userDir);
        $fn($st);
        lp_write_atomic($userDir . '/news.json', lp_json_encode(lp_news_state_trim($st)));
    });
}

function lp_news_ids(array $list): array
{
    $s = [];
    foreach ($list as $e) {
        if (is_array($e) && isset($e['id'])) {
            $s[$e['id']] = true;
        } elseif (is_string($e)) {
            $s[$e] = true;
        }
    }
    return $s;
}

function lp_news_cos(array $w, array $vec, float $vnorm): float
{
    if (!$w || !$vec || $vnorm <= 0) {
        return 0.0;
    }
    $dot = 0.0;
    $an = 0.0;
    foreach ($w as $t => $x) {
        $an += $x * $x;
        if (isset($vec[$t])) {
            $dot += $x * $vec[$t];
        }
    }
    return $an > 0 ? $dot / (sqrt($an) * $vnorm) : 0.0;
}

function lp_news_decay(int $ageSec, float $halfLifeDays): float
{
    return pow(2, -(max(0, $ageSec) / 86400) / $halfLifeDays);
}

/**
 * La parte pesada: construye el vector de intereses (TF-IDF, máx. 200 términos positivos y 40 negativos) a partir de
 * búsquedas, atajos más usados, historial, grupos, secciones, temas elegidos y «me gusta»/«no me gusta»/aperturas.
 * @return array [vec, norm, signals]
 */
function lp_news_build_profile(string $userDir, array $prefs, array $st, array $pool, int $now): array
{
    $acc = [];
    $add = function (string $text, float $w) use (&$acc) {
        if ($w == 0.0) {
            return;
        }
        foreach (lp_news_tokens($text) as $tk) {
            $acc[$tk] = ($acc[$tk] ?? 0.0) + $w;
        }
    };
    // Búsquedas: log(1+n) con semivida de 14 días
    $searches = lp_news_read_user($userDir, 'searches', []);
    $q = [];
    $signals = 0;
    foreach ($searches as $s) {
        $text = is_array($s) ? (string)($s['q'] ?? '') : (is_string($s) ? $s : '');
        $ts = is_array($s) ? (int)($s['ts'] ?? 0) : 0;
        $tsSec = $ts > 100000000000 ? (int)($ts / 1000) : $ts;
        $key = lp_news_norm($text);
        if ($key === '') {
            continue;
        }
        if ($tsSec === 0 || ($now - $tsSec) <= 90 * 86400) {
            $signals++;
        }
        if (!isset($q[$key])) {
            $q[$key] = ['text' => $text, 'n' => 0, 'ts' => 0];
        }
        $q[$key]['n']++;
        $q[$key]['ts'] = max($q[$key]['ts'], $tsSec);
    }
    foreach (array_slice($q, 0, 400) as $e) {
        $age = $e['ts'] > 0 ? $now - $e['ts'] : 60 * 86400;
        $add($e['text'], log(1 + $e['n']) * lp_news_decay($age, 14.0));
    }
    // Atajos más usados (nombre y dominio)
    $usage = lp_news_read_user($userDir, 'usage', []);
    uasort($usage, function ($a, $b) {
        return (int)($b['count'] ?? 0) <=> (int)($a['count'] ?? 0);
    });
    foreach (array_slice($usage, 0, 80, true) as $u) {
        if (!is_array($u)) {
            continue;
        }
        $lastSec = (int)(((int)($u['lastUsed'] ?? 0)) / 1000);
        $age = $lastSec > 0 ? $now - $lastSec : 60 * 86400;
        $host = strtolower((string)parse_url((string)($u['url'] ?? ''), PHP_URL_HOST));
        $label = '';
        foreach (explode('.', preg_replace('/^www\./', '', $host)) as $i => $part) {
            if (strlen($part) > strlen($label)) {
                $label = $part;
            }
        }
        $add(((string)($u['name'] ?? '')) . ' ' . $label, log(1 + (int)($u['count'] ?? 0)) * lp_news_decay($age, 14.0) * 0.6);
    }
    // Historial reciente
    $hist = lp_news_read_user($userDir, 'history', []);
    foreach (array_slice($hist, 0, 100) as $h) {
        if (is_array($h)) {
            $tsSec = (int)(((int)($h['timestamp'] ?? 0)) / 1000);
            $age = $tsSec > 0 ? $now - $tsSec : 30 * 86400;
            $add((string)($h['name'] ?? ''), 0.25 * lp_news_decay($age, 14.0));
        }
    }
    // Grupos y secciones
    foreach (lp_news_read_user($userDir, 'groups', []) as $g) {
        if (is_array($g)) {
            $add((string)($g['name'] ?? ''), 0.5);
        }
    }
    foreach (lp_news_read_user($userDir, 'sections', []) as $s) {
        if (is_array($s)) {
            $add((string)($s['name'] ?? ''), 0.5);
        }
    }
    // Temas elegidos en la configuración
    foreach ($prefs['topics'] as $topic => $mode) {
        if ($mode !== 'more' && $mode !== 'less') {
            continue;
        }
        $w = $mode === 'more' ? 2.0 : -1.2;
        foreach (lp_news_topic_tokens((string)$topic) as $tk) {
            $acc[$tk] = ($acc[$tk] ?? 0.0) + $w;
        }
    }
    // «Me gusta», «no me gusta» y aperturas
    foreach ([['liked', 1.5], ['disliked', -1.5], ['seen', 0.4]] as $pair) {
        foreach ($st[$pair[0]] as $e) {
            if (is_array($e) && !empty($e['w']) && is_array($e['w'])) {
                foreach ($e['w'] as $tk => $x) {
                    $acc[(string)$tk] = ($acc[(string)$tk] ?? 0.0) + $pair[1] * (float)$x / 2.0;
                }
            }
        }
    }
    $signals += count($st['seen']) + count($st['liked']);
    // IDF sobre el pool actual
    $df = [];
    foreach ($pool['items'] as $it) {
        foreach (array_keys((array)($it['w'] ?? [])) as $tk) {
            $df[$tk] = ($df[$tk] ?? 0) + 1;
        }
    }
    $n = max(1, count($pool['items']));
    foreach ($acc as $tk => $w) {
        $acc[$tk] = $w * (log(($n + 1) / (($df[$tk] ?? 0) + 1)) + 1.0);
    }
    $pos = array_filter($acc, function ($x) {
        return $x > 0;
    });
    $neg = array_filter($acc, function ($x) {
        return $x < 0;
    });
    arsort($pos);
    asort($neg);
    $vec = array_slice($pos, 0, LP_NEWS_VEC_POS, true) + array_slice($neg, 0, LP_NEWS_VEC_NEG, true);
    $norm = 0.0;
    foreach ($vec as $x) {
        $norm += $x * $x;
    }
    foreach ($vec as $tk => $x) {
        $vec[$tk] = round($x, 4);
    }
    return [$vec, sqrt($norm), $signals];
}

function lp_news_day_key(string $tz, int $now): string
{
    try {
        $z = new DateTimeZone($tz);
    } catch (\Throwable $e) {
        $z = new DateTimeZone('Europe/Madrid');
    }
    return (new DateTimeImmutable('@' . ($now - LP_NEWS_DAY_SHIFT)))->setTimezone($z)->format('Y-m-d');
}

function lp_news_user_dayKey(array $config, int $now): string
{
    return lp_news_day_key(lp_user_timezone($config, null), $now);
}

/** Calcula y guarda el ranking base del día. Quien llama debe tener el bloqueo del usuario. */
function lp_news_compute_user(string $userDir, array $config, string $dayKey, int $now): array
{
    $prefs = lp_news_prefs($config);
    $pool = lp_news_pool();
    $st = lp_news_user_state($userDir);
    list($vec, $norm, $signals) = lp_news_build_profile($userDir, $prefs, $st, $pool, $now);
    $rel = [];
    foreach ($pool['items'] as $it) {
        $c = lp_news_cos((array)($it['w'] ?? []), $vec, $norm);
        if (abs($c) >= 0.01) {
            $rel[] = [(string)$it['id'], round($c, 4)];
        }
    }
    usort($rel, function ($a, $b) {
        return abs($b[1]) <=> abs($a[1]);
    });
    $fs = [
        'v' => 1, 'dayKey' => $dayKey, 'computedAt' => $now, 'poolN' => count($pool['items']),
        'signals' => $signals, 'vnorm' => round($norm, 4), 'vec' => $vec, 'rel' => array_slice($rel, 0, 400),
    ];
    lp_write_atomic($userDir . '/news_feed.json', lp_json_encode($fs));
    return $fs;
}

/* ------------------------------------------------------------------ */
/* Índice para el cron (data/news_users.json)                          */
/* ------------------------------------------------------------------ */

function lp_news_index_update(callable $fn): void
{
    $dir = lp_data_dir();
    lp_with_lock($dir, 'news-index', function () use ($dir, $fn) {
        $file = $dir . '/news_users.json';
        $r = lp_read_json_file($file);
        $d = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        $new = $fn($d);
        if ($new !== $d) {
            lp_write_atomic($file, lp_json_encode($new));
        }
    });
}

function lp_news_index_read(): array
{
    $r = lp_read_json_file(lp_data_dir() . '/news_users.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
}

/** Mantiene la entrada del usuario (zona horaria, última actividad, ajustes). Se llama al guardar la config y cada hora al abrir. */
function lp_news_index_sync(string $sub, array $config): void
{
    $prefs = lp_news_prefs($config);
    $on = lp_news_enabled($config) ? 1 : 0;
    $tz = lp_user_timezone($config, null);
    $now = time();
    lp_news_index_update(function (array $d) use ($sub, $prefs, $on, $tz, $now) {
        $e = isset($d[$sub]) && is_array($d[$sub]) ? $d[$sub] : null;
        if ($e === null && !$on) {
            return $d;
        }
        $n = $e ?: ['done' => ''];
        $n['tz'] = $tz;
        $n['pers'] = $prefs['personalize'] ? 1 : 0;
        $n['on'] = $on;
        $n['seen'] = $now;
        $d[$sub] = $n;
        return $d;
    });
}

function lp_news_index_done(string $sub, string $dayKey): void
{
    lp_news_index_update(function (array $d) use ($sub, $dayKey) {
        if (isset($d[$sub]) && is_array($d[$sub])) {
            $d[$sub]['done'] = $dayKey;
        }
        return $d;
    });
}

/** Marca de actividad: como mucho una vez por hora (basta mirar la fecha de un fichero). */
function lp_news_touch(string $sub, string $userDir, array $config): void
{
    $mark = $userDir . '/.news_seen';
    $mt = @filemtime($mark);
    if ($mt !== false && (time() - $mt) < 3600) {
        return;
    }
    @touch($mark);
    lp_news_index_sync($sub, $config);
}

function lp_news_wipe_user(string $sub, string $userDir): void
{
    foreach (['news', 'news_feed'] as $n) {
        @unlink($userDir . '/' . $n . '.json');
    }
    @unlink($userDir . '/.news_seen');
    lp_news_index_update(function (array $d) use ($sub) {
        unset($d[$sub]);
        return $d;
    });
}

/* ------------------------------------------------------------------ */
/* Selección y puntuación                                              */
/* ------------------------------------------------------------------ */

/**
 * Filtra, puntúa y ordena el pool para un usuario.
 * $fs = ranking del día (o null si no hay perfil). $o: now, general, sort, topic.
 * @return array [lista de candidatos ordenados, recuento por tema]
 */
function lp_news_select(array $pool, array $prefs, array $st, ?array $fs, array $o): array
{
    $now = (int)$o['now'];
    $pers = $prefs['personalize'] && empty($o['general']);
    $catalog = lp_news_catalog();
    $banned = array_flip($st['banned']);
    $off = array_flip($prefs['sourcesOff']);
    $disl = lp_news_ids($st['disliked']);
    $seen = lp_news_ids($st['seen']);
    $liked = lp_news_ids($st['liked']);
    $maxAge = $prefs['maxAgeHours'] * 3600;

    // Cuánto pesa el perfil: gradual con las señales (o 0,6 mínimo si se eligieron temas)
    $g = 0.0;
    $vec = [];
    $vn = 0.0;
    $relMap = [];
    $computedAt = PHP_INT_MAX;
    if ($pers && $fs && !empty($fs['vec'])) {
        $vec = (array)$fs['vec'];
        $vn = (float)($fs['vnorm'] ?? 0);
        $computedAt = (int)($fs['computedAt'] ?? 0);
        foreach ((array)($fs['rel'] ?? []) as $r) {
            if (is_array($r) && count($r) === 2) {
                $relMap[$r[0]] = (float)$r[1];
            }
        }
        $chosen = false;
        foreach ($prefs['topics'] as $m) {
            if ($m === 'more') {
                $chosen = true;
            }
        }
        $g = max($chosen ? 0.6 : 0.0, lp_news_clamp(((int)($fs['signals'] ?? 0) - (LP_NEWS_MIN_SIGNALS - 1)) / 16, 0, 1));
    }
    // Sesgo por «me gusta» / «no me gusta» por tema
    $tl = [];
    if ($pers) {
        $tot = 0;
        foreach ($st['topics'] as $tp => $c) {
            $tot += (int)($c['like'] ?? 0) + (int)($c['dis'] ?? 0);
        }
        foreach ($st['topics'] as $tp => $c) {
            $tl[$tp] = ((int)($c['like'] ?? 0) - (int)($c['dis'] ?? 0)) / ($tot + 3);
        }
    }
    $topicBase = ['more' => 1.0, 'normal' => 0.5, 'less' => 0.0];

    $cands = [];
    $counts = [];
    foreach ($pool['items'] as $it) {
        $id = (string)$it['id'];
        $sid = (string)$it['s'];
        $ts = (int)$it['ts'];
        if (!isset($catalog[$sid]) || isset($banned[$sid]) || isset($off[$sid]) || isset($disl[$id])) {
            continue;
        }
        if (($now - $ts) > $maxAge) {
            continue;
        }
        $f = $catalog[$sid];
        if ($prefs['lang'] !== 'both' && $f['lang'] !== $prefs['lang']) {
            continue;
        }
        if ($prefs['region'] !== 'all' && $f['region'] !== $prefs['region']) {
            continue;
        }
        $tp = (string)$it['tp'];
        $mode = $prefs['topics'][$tp] ?? 'normal';
        if ($mode === 'hide') {
            continue;
        }
        if ($prefs['hideRead'] && isset($seen[$id])) {
            continue;
        }
        $counts[$tp] = ($counts[$tp] ?? 0) + 1;
        if (!empty($o['topic']) && $o['topic'] !== $tp) {
            continue;
        }
        $hours = max(0, ($now - $ts) / 3600);
        $fresh = pow(2, -$hours / LP_NEWS_FRESH_HALF_H);
        $cov = (int)($it['cov'] ?? 1);
        $covN = lp_news_clamp(($cov - 1) / 3, 0, 1);
        $qual = 0.6 * $f['w'] + 0.4 * $covN;
        if ($g > 0) {
            if (isset($relMap[$id])) {
                $rel = $relMap[$id];
            } elseif ((int)($it['seen'] ?? 0) > $computedAt) {
                $rel = lp_news_cos((array)($it['w'] ?? []), $vec, $vn); // más reciente que el cálculo: se puntúa con el perfil guardado
            } else {
                $rel = 0.0;
            }
            $rel = lp_news_clamp($rel / LP_NEWS_REL_NORM, -1, 1);
        } else {
            $rel = 0.0;
        }
        if ($pers) {
            $s = $st['src'][$sid] ?? [];
            $aff = lp_news_clamp(3 * (((int)($s['open'] ?? 0)) + 1 + 2 * ((int)($s['like'] ?? 0)) - 2 * ((int)($s['dis'] ?? 0))) / (((int)($s['imp'] ?? 0)) + 10), 0, 1);
        } else {
            $aff = $f['w'];
        }
        $tpref = $topicBase[$mode] ?? 0.5;
        if ($pers && isset($tl[$tp])) {
            $tpref = lp_news_clamp($tpref + 0.5 * $tl[$tp], 0, 1);
        }
        $score = LP_NEWS_W_REL * ($g * $rel + (1 - $g) * $covN)
            + LP_NEWS_W_FRESH * $fresh
            + LP_NEWS_W_SRC * $aff
            + LP_NEWS_W_TOPIC * $tpref
            + LP_NEWS_W_QUAL * $qual;
        if (isset($seen[$id])) {
            $score -= LP_NEWS_OPENED_PENALTY;
        }
        $cands[] = [
            'it' => $it, 'sc' => $score, 'gs' => 0.5 * $covN + 0.3 * $fresh + 0.2 * $qual,
            'src' => $sid, 'tp' => $tp, 'ts' => $ts, 'rd' => isset($seen[$id]), 'lk' => isset($liked[$id]),
        ];
    }
    if (($o['sort'] ?? 'foryou') === 'recent') {
        usort($cands, function ($a, $b) {
            return $b['ts'] <=> $a['ts'];
        });
        return [array_slice($cands, 0, LP_NEWS_CANDIDATES), $counts];
    }
    usort($cands, function ($a, $b) {
        return $b['sc'] <=> $a['sc'];
    });
    $rest = array_slice($cands, 0, LP_NEWS_CANDIDATES);
    // Diversidad (MMR voraz) + exploración
    $sel = [];
    $sc = [];
    $tc = [];
    $n = count($rest);
    for ($i = 0; $i < $n; $i++) {
        $explore = $g > 0 && floor(($i + 1) * LP_NEWS_EXPLORE) > floor($i * LP_NEWS_EXPLORE);
        $bestK = null;
        $bestV = -INF;
        foreach ($rest as $k => $c) {
            if ($i < LP_NEWS_TOP_N && ($sc[$c['src']] ?? 0) >= LP_NEWS_MAX_PER_SOURCE) {
                continue;
            }
            $v = ($explore ? $c['gs'] : $c['sc']) - LP_NEWS_TOPIC_PENALTY * ($tc[$c['tp']] ?? 0);
            if ($v > $bestV) {
                $bestV = $v;
                $bestK = $k;
            }
        }
        if ($bestK === null) {
            reset($rest);
            $bestK = key($rest);
        }
        $c = $rest[$bestK];
        unset($rest[$bestK]);
        $sel[] = $c;
        $sc[$c['src']] = ($sc[$c['src']] ?? 0) + 1;
        $tc[$c['tp']] = ($tc[$c['tp']] ?? 0) + 1;
    }
    return [$sel, $counts];
}

function lp_news_out_item(array $c, array $catalog): array
{
    $it = $c['it'];
    $row = [
        'id' => (string)$it['id'],
        'title' => (string)$it['t'],
        'desc' => (string)($it['d'] ?? ''),
        'url' => (string)$it['u'],
        'source' => $catalog[$c['src']]['name'],
        'sourceId' => $c['src'],
        'ts' => (int)$it['ts'] * 1000,
        'topic' => $c['tp'],
    ];
    if ($c['rd']) {
        $row['rd'] = 1;
    }
    if ($c['lk']) {
        $row['lk'] = 1;
    }
    return $row;
}

/* ------------------------------------------------------------------ */
/* Cron                                                                */
/* ------------------------------------------------------------------ */

/** Calcula a quienes ya pasaron sus 05:00 y aún no tienen su día hecho (con presupuesto de tiempo). */
function lp_news_cron_users(float $deadline, int $now, bool $force = false): array
{
    $res = ['computed' => 0, 'eligible' => 0, 'skipped' => 0, 'complete' => true];
    $idx = lp_news_index_read();
    uasort($idx, function ($a, $b) {
        return strcmp((string)($a['done'] ?? ''), (string)($b['done'] ?? ''));
    });
    $done = [];
    $drop = [];
    foreach ($idx as $sub => $e) {
        if (!is_array($e) || !preg_match('/^[a-zA-Z0-9_-]{1,100}$/', (string)$sub)) {
            continue;
        }
        if (empty($e['on']) || empty($e['pers']) || ($now - (int)($e['seen'] ?? 0)) > LP_NEWS_ACTIVE_WINDOW) {
            continue;
        }
        $dk = lp_news_day_key((string)($e['tz'] ?? 'Europe/Madrid'), $now);
        if (!$force && ($e['done'] ?? '') === $dk) {
            continue;
        }
        $res['eligible']++;
        if (microtime(true) > $deadline) {
            $res['complete'] = false;
            break;
        }
        $userDir = lp_users_dir() . '/' . $sub;
        if (!is_dir($userDir)) {
            $drop[] = $sub;
            continue;
        }
        $lock = lp_news_lock_try($userDir . '/.lock-newscompute');
        if ($lock === null) {
            $res['skipped']++;
            continue;
        }
        try {
            $config = lp_news_read_user($userDir, 'config', []);
            if (!lp_news_enabled($config) || !lp_news_prefs($config)['personalize']) {
                $res['skipped']++;
                continue;
            }
            $dk = lp_news_user_dayKey($config, $now);
            $fs = lp_news_read_user($userDir, 'news_feed', []);
            if ($force || ($fs['dayKey'] ?? '') !== $dk) {
                lp_news_compute_user($userDir, $config, $dk, $now);
                $res['computed']++;
            }
            $done[$sub] = $dk;
        } catch (\Throwable $ex) {
            error_log('[launchpad news] ' . $sub . ': ' . $ex->getMessage());
            $res['skipped']++;
        } finally {
            lp_news_unlock($lock);
        }
    }
    if ($done || $drop) {
        lp_news_index_update(function (array $d) use ($done, $drop) {
            foreach ($done as $sub => $dk) {
                if (isset($d[$sub]) && is_array($d[$sub])) {
                    $d[$sub]['done'] = $dk;
                }
            }
            foreach ($drop as $sub) {
                unset($d[$sub]);
            }
            return $d;
        });
    }
    return $res;
}

/** Paso del cron único (cron/admin) y de cron/news. */
function lp_cron_news(bool $debug = false, bool $force = false): array
{
    $t0 = microtime(true);
    $now = time();
    @set_time_limit(60);
    $feeds = lp_news_refresh(8.0, $force);
    lp_news_pool(true);
    $users = lp_news_cron_users($t0 + 14.0, $now, $force);
    $out = ['ok' => true, 'feeds' => $feeds, 'users' => $users, 'seconds' => round(microtime(true) - $t0, 2)];
    if (!empty($feeds['failed'])) {
        // Salud: se informa de qué feeds fallan, pero un feed roto no hace fallar todo el paso
        $out['feeds_failing'] = $feeds['failed'];
    }
    return $out;
}

/** Comprobador para el administrador: descarga cada feed y dice qué devuelve. */
function lp_news_check_feeds(int $timeout = 8): array
{
    @set_time_limit(180);
    $now = time();
    $rows = [];
    foreach (lp_news_catalog() as $id => $f) {
        $t0 = microtime(true);
        $row = ['id' => $id, 'name' => $f['name'], 'url' => $f['url'], 'verify' => $f['verify']];
        try {
            list($code, $body, $ctype) = lp_news_http($f['url'], [], $timeout);
            $row['status'] = $code;
            if ($code >= 200 && $code < 300) {
                $items = lp_news_parse(lp_news_to_utf8($body, $ctype), $f, $now);
                $row['items'] = count($items);
                $row['newest'] = $items ? gmdate('c', max(array_map(function ($i) {
                    return $i['ts'];
                }, $items)) ?: 0) : null;
                $row['sample'] = $items ? $items[0]['t'] : null;
                $row['ok'] = count($items) > 0;
            } else {
                $row['ok'] = false;
            }
        } catch (\Throwable $e) {
            $row['ok'] = false;
            $row['error'] = lp_clean_text($e->getMessage(), 120);
        }
        $row['ms'] = (int)round((microtime(true) - $t0) * 1000);
        $rows[] = $row;
    }
    return ['ok' => true, 'checked' => count($rows), 'working' => count(array_filter($rows, function ($r) {
        return !empty($r['ok']);
    })), 'feeds' => $rows];
}

/** Mantenimiento (se engancha en lp_hk_run): feeds fuera del catálogo y entradas antiguas del índice. */
function lp_news_housekeeping(float $deadline): array
{
    $out = ['feeds_removed' => 0, 'index_removed' => 0, 'feeds_dropped' => 0];
    $dir = lp_news_dir();
    if (is_dir($dir)) {
        $catalog = lp_news_catalog();
        foreach (scandir($dir) ?: [] as $f) {
            if (microtime(true) > $deadline) {
                break;
            }
            if (preg_match('/^feed_([a-z0-9_]+)\.json$/', $f, $m) && !isset($catalog[$m[1]]) && @unlink($dir . '/' . $f)) {
                $out['feeds_removed']++;
            }
        }
    }
    $now = time();
    $stale = [];
    foreach (lp_news_index_read() as $sub => $e) {
        $seen = is_array($e) ? (int)($e['seen'] ?? 0) : 0;
        if ($now - $seen > 90 * 86400) {
            $stale[] = (string)$sub;
        } elseif ($now - $seen > 14 * 86400 && preg_match('/^[a-zA-Z0-9_-]+$/', (string)$sub)) {
            // Sin usar desde hace 2 semanas: el ranking del día ya no sirve y se recalculará al volver
            if (@unlink(lp_users_dir() . '/' . $sub . '/news_feed.json')) {
                $out['feeds_dropped']++;
            }
        }
    }
    if ($stale) {
        lp_news_index_update(function (array $d) use ($stale) {
            foreach ($stale as $s) {
                unset($d[$s]);
            }
            return $d;
        });
        $out['index_removed'] = count($stale);
    }
    return $out;
}

/* ------------------------------------------------------------------ */
/* Rutas de la API (usuario autenticado)                               */
/* ------------------------------------------------------------------ */

function lp_news_route(string $method, array $segments, string $userSub, string $userDir): void
{
    $action = $segments[1] ?? '';

    if ($action === 'sources' && $method === 'GET') {
        $st = lp_news_user_state($userDir);
        $rows = [];
        foreach (lp_news_catalog() as $f) {
            $rows[] = ['id' => $f['id'], 'name' => $f['name'], 'site' => $f['site'], 'lang' => $f['lang'], 'region' => $f['region'], 'cat' => $f['cat']];
        }
        jsonOut(['sources' => $rows, 'banned' => array_values($st['banned']), 'topics' => LP_NEWS_TOPICS]);
    }

    if ($action === 'reset' && $method === 'POST') {
        if (!lp_rate_limit('news-reset', 10, 300)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        lp_with_lock($userDir, 'news', function () use ($userDir) {
            @unlink($userDir . '/news.json');
            @unlink($userDir . '/news_feed.json');
        });
        lp_news_index_done($userSub, '');
        jsonOut(['ok' => true]);
    }

    if ($action === 'feedback' && $method === 'POST') {
        if (!lp_rate_limit('news-fb', 240, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $body = getBody() ?: [];
        $act = (string)($body['action'] ?? '');
        if (!in_array($act, ['open', 'like', 'unlike', 'dislike', 'undislike', 'ban', 'unban'], true)) {
            jsonOut(['error' => 'Acción no válida'], 400);
        }
        $id = (isset($body['id']) && is_string($body['id']) && preg_match('/^[a-f0-9]{12}$/', $body['id'])) ? $body['id'] : '';
        $sid = lp_news_source_id($body['sourceId'] ?? '');
        $pool = lp_news_pool();
        $art = ($id !== '' && isset($pool['byId'][$id])) ? $pool['items'][$pool['byId'][$id]] : null;
        if ($art !== null) {
            $sid = (string)$art['s'];
        }
        if ($id === '' && !in_array($act, ['ban', 'unban'], true)) {
            jsonOut(['error' => 'Falta el id'], 400);
        }
        if (in_array($act, ['ban', 'unban'], true) && $sid === '') {
            jsonOut(['error' => 'Medio no válido'], 400);
        }
        $config = lp_news_read_user($userDir, 'config', []);
        $pers = lp_news_prefs($config)['personalize'];
        $now = time();
        $entry = function () use ($id, $art, $sid, $now) {
            $e = ['id' => $id, 'ts' => $now, 's' => $sid, 'tp' => $art ? (string)$art['tp'] : ''];
            if ($art) {
                $e['w'] = array_slice((array)($art['w'] ?? []), 0, 8, true);
            }
            return $e;
        };
        $without = function (array $list, string $id) {
            return array_values(array_filter($list, function ($e) use ($id) {
                return !(is_array($e) && ($e['id'] ?? '') === $id);
            }));
        };
        $bump = function (array &$st, string $bucket, string $key, string $field, int $by) {
            if ($key === '') {
                return;
            }
            $st[$bucket][$key][$field] = max(0, (int)($st[$bucket][$key][$field] ?? 0) + $by);
        };
        $tp = $art ? (string)$art['tp'] : '';
        lp_news_state_mutate($userDir, function (array &$st) use ($act, $id, $sid, $tp, $pers, $entry, $without, $bump) {
            switch ($act) {
                case 'open':
                    $had = lp_news_ids($st['seen'])[$id] ?? false;
                    $st['seen'] = $without($st['seen'], $id);
                    array_unshift($st['seen'], $entry());
                    if (!$had) {
                        $bump($st, 'src', $sid, 'open', 1);
                        $bump($st, 'topics', $tp, 'open', 1);
                    }
                    break;
                case 'like':
                    if (!$pers) {
                        break;
                    }
                    if (isset(lp_news_ids($st['disliked'])[$id])) {
                        $st['disliked'] = $without($st['disliked'], $id);
                        $bump($st, 'src', $sid, 'dis', -1);
                        $bump($st, 'topics', $tp, 'dis', -1);
                    }
                    if (!isset(lp_news_ids($st['liked'])[$id])) {
                        array_unshift($st['liked'], $entry());
                        $bump($st, 'src', $sid, 'like', 1);
                        $bump($st, 'topics', $tp, 'like', 1);
                    }
                    break;
                case 'unlike':
                    if (isset(lp_news_ids($st['liked'])[$id])) {
                        $st['liked'] = $without($st['liked'], $id);
                        $bump($st, 'src', $sid, 'like', -1);
                        $bump($st, 'topics', $tp, 'like', -1);
                    }
                    break;
                case 'dislike':
                    if (isset(lp_news_ids($st['liked'])[$id])) {
                        $st['liked'] = $without($st['liked'], $id);
                        $bump($st, 'src', $sid, 'like', -1);
                        $bump($st, 'topics', $tp, 'like', -1);
                    }
                    if (!isset(lp_news_ids($st['disliked'])[$id])) {
                        array_unshift($st['disliked'], $entry());
                        $bump($st, 'src', $sid, 'dis', 1);
                        $bump($st, 'topics', $tp, 'dis', 1);
                    }
                    break;
                case 'undislike':
                    if (isset(lp_news_ids($st['disliked'])[$id])) {
                        $st['disliked'] = $without($st['disliked'], $id);
                        $bump($st, 'src', $sid, 'dis', -1);
                        $bump($st, 'topics', $tp, 'dis', -1);
                    }
                    break;
                case 'ban':
                    if (!in_array($sid, $st['banned'], true)) {
                        $st['banned'][] = $sid;
                    }
                    break;
                case 'unban':
                    $st['banned'] = array_values(array_filter($st['banned'], function ($b) use ($sid) {
                        return $b !== $sid;
                    }));
                    break;
            }
        });
        jsonOut(['ok' => true]);
    }

    if ($action === 'feed' && $method === 'GET') {
        if (!lp_rate_limit('news-feed', 120, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $now = time();
        $config = lp_news_read_user($userDir, 'config', []);
        $prefs = lp_news_prefs($config);
        if (!lp_news_enabled($config)) {
            jsonOut(['status' => 'off', 'items' => [], 'next' => null]);
        }
        lp_news_touch($userSub, $userDir, $config);
        $surface = (($_GET['surface'] ?? 'tab') === 'strip') ? 'strip' : 'tab';
        $limit = $surface === 'strip' ? $prefs['stripCount'] : max(1, min(60, (int)($_GET['limit'] ?? 30)));
        $cursor = $surface === 'strip' ? 0 : max(0, (int)($_GET['cursor'] ?? 0));
        $topic = (string)($_GET['topic'] ?? '');
        $topic = in_array($topic, LP_NEWS_TOPICS, true) ? $topic : '';
        $sort = in_array(($_GET['sort'] ?? ''), ['foryou', 'recent'], true) ? (string)$_GET['sort'] : $prefs['sort'];
        $general = !empty($_GET['general']);
        $force = !empty($_GET['refresh']) && lp_rate_limit('news-ref', 6, 300);
        lp_news_ensure_fresh($force);
        $pool = lp_news_pool();

        $fs = null;
        $dayKey = lp_news_user_dayKey($config, $now);
        if ($prefs['personalize'] && !$general) {
            $fs = lp_news_read_user($userDir, 'news_feed', []);
            $stale = ($fs['dayKey'] ?? '') !== $dayKey
                || ((int)($fs['poolN'] ?? 0) === 0 && count($pool['items']) > 0);
            if ($stale) {
                $lock = lp_news_lock_try($userDir . '/.lock-newscompute');
                if ($lock === null) {
                    jsonOut(['status' => 'computing', 'items' => [], 'next' => null, 'dayKey' => $dayKey]);
                }
                try {
                    $again = lp_news_read_user($userDir, 'news_feed', []); // otro proceso pudo terminar mientras tanto
                    if (($again['dayKey'] ?? '') === $dayKey && !((int)($again['poolN'] ?? 0) === 0 && count($pool['items']) > 0)) {
                        $fs = $again;
                    } else {
                        $fs = lp_news_compute_user($userDir, $config, $dayKey, $now);
                        lp_news_index_done($userSub, $dayKey);
                    }
                } catch (\Throwable $e) {
                    error_log('[launchpad news] compute: ' . $e->getMessage());
                    $fs = null;
                } finally {
                    lp_news_unlock($lock);
                }
            }
        }
        $st = lp_news_user_state($userDir);
        list($sel, $counts) = lp_news_select($pool, $prefs, $st, $fs, ['now' => $now, 'general' => $general, 'sort' => $sort, 'topic' => $topic]);
        $total = count($sel);
        $page = array_slice($sel, $cursor, $limit);
        $catalog = lp_news_catalog();
        $items = [];
        $srcs = [];
        foreach ($page as $c) {
            $items[] = lp_news_out_item($c, $catalog);
            $srcs[$c['src']] = ['name' => $catalog[$c['src']]['name'], 'site' => $catalog[$c['src']]['site']];
        }
        // Impresiones por medio (afinidad): solo artículos que aún no se habían mostrado
        if ($cursor === 0 && $items && $prefs['personalize']) {
            $shown = array_flip($st['shown']);
            $fresh = array_values(array_filter($page, function ($c) use ($shown) {
                return !isset($shown[$c['it']['id']]);
            }));
            if ($fresh) {
                lp_news_state_mutate($userDir, function (array &$s) use ($fresh) {
                    foreach ($fresh as $c) {
                        $sid = $c['src'];
                        $s['src'][$sid]['imp'] = (int)($s['src'][$sid]['imp'] ?? 0) + 1;
                        array_unshift($s['shown'], (string)$c['it']['id']);
                    }
                });
            }
        }
        jsonOut([
            'status' => 'ready',
            'items' => $items,
            'sources' => (object)$srcs,
            'next' => ($cursor + $limit) < $total ? $cursor + $limit : null,
            'total' => $total,
            'topicCounts' => (object)$counts,
            'dayKey' => $dayKey,
            'personalized' => $fs !== null && !empty($fs['vec']),
            'updatedAt' => $pool['builtAt'] * 1000,
        ]);
    }

    jsonOut(['error' => 'Ruta de noticias desconocida', 'use' => ['news/feed', 'news/feedback', 'news/reset', 'news/sources']], 404);
}
