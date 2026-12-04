<?php
/**
 * Launchpad API — persistencia JSON multiusuario + Google Drive.
 * Compatible con PHP 7.4+.
 *
 * Notas de seguridad:
 *  - Sin CORS: la app es same-origin. Las peticiones que cambian estado deben
 *    ser same-origin (Sec-Fetch-Site / Origin) y declarar su Content-Type.
 *  - Todo lo que escribe el cliente se sanea por recurso (_lib.php).
 *  - No hay almacenamiento de ficheros locales: los archivos viven en Drive.
 */
require __DIR__ . '/_lib.php';
require __DIR__ . '/_zip.php';
require __DIR__ . '/_convert.php';
require __DIR__ . '/_housekeeping.php';
require __DIR__ . '/_mail.php';
require __DIR__ . '/_ai.php';
require __DIR__ . '/_notify.php';
require __DIR__ . '/_suggest.php';
require __DIR__ . '/_panel.php';
require __DIR__ . '/_news.php';
require __DIR__ . '/_ext.php'; // extensiones (_x_*.php): rutas y ganchos sin tocar este fichero
require __DIR__ . '/_drive.php';

// Cron por CLI: php index.php path=cron/reminders secret=XXX
// (Hostinger a veces pone la query en $argv[1]; $_GET no se rellena solo)
if (PHP_SAPI === 'cli' && empty($_GET['path'])) {
    global $argv;
    $args = isset($argv) && is_array($argv) ? $argv : [];
    foreach ($args as $i => $arg) {
        // argv[0] a veces incluye ?path=... (Hostinger)

        $arg = (string)$arg;
        if (strpos($arg, '?') !== false) {
            $q = substr($arg, strpos($arg, '?') + 1);
            parse_str($q, $parsed);
            foreach ($parsed as $k => $v) {
                if (!isset($_GET[$k])) {
                    $_GET[$k] = $v;
                }
            }
            continue;
        }
        if (preg_match('/^([a-zA-Z_][a-zA-Z0-9_]*)=(.*)$/', $arg, $m)) {
            if (!isset($_GET[$m[1]])) {
                $_GET[$m[1]] = $m[2];
            }
        }
    }
}


@ini_set('display_errors', '0');
lp_security_headers();

set_exception_handler(function ($e) {
    error_log('[launchpad] ' . get_class($e) . ': ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    if (!headers_sent()) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
    }
    echo '{"error":"Error interno"}';
    exit;
});

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if (PHP_SAPI === 'cli') {
    $method = 'GET';
}

// Sin cabeceras CORS: el navegador bloqueará cualquier uso cross-origin.
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function jsonOut($data, $code = 200)
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

// ----- Protección CSRF para métodos que cambian estado -----
if (!in_array($method, ['GET', 'HEAD'], true)) {
    $sfs = isset($_SERVER['HTTP_SEC_FETCH_SITE']) ? strtolower((string)$_SERVER['HTTP_SEC_FETCH_SITE']) : '';
    if ($sfs !== '' && $sfs !== 'same-origin' && $sfs !== 'none') {
        jsonOut(['error' => 'Origen no permitido'], 403);
    }
    $origin = isset($_SERVER['HTTP_ORIGIN']) ? (string)$_SERVER['HTTP_ORIGIN'] : '';
    if ($origin !== '' && $origin !== 'null') {
        $oh = strtolower((string)parse_url($origin, PHP_URL_HOST));
        $hh = strtolower((string)preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? '')));
        if ($oh === '' || $oh !== $hh) {
            jsonOut(['error' => 'Origen no permitido'], 403);
        }
    } elseif ($origin === 'null') {
        jsonOut(['error' => 'Origen no permitido'], 403);
    }
    $ct = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
    $okCt = strpos($ct, 'application/json') === 0 || strpos($ct, 'multipart/form-data') === 0;
    if (!$okCt) {
        jsonOut(['error' => 'Content-Type no soportado'], 415);
    }
}

lp_session_start();

// ----- Utilidades -----
function getBody()
{
    $len = isset($_SERVER['CONTENT_LENGTH']) ? (int)$_SERVER['CONTENT_LENGTH'] : 0;
    if ($len > LP_MAX_JSON_BODY) {
        jsonOut(['error' => 'Cuerpo demasiado grande'], 413);
    }
    $raw = file_get_contents('php://input', false, null, 0, LP_MAX_JSON_BODY + 1);
    if ($raw === false || $raw === '') {
        return null;
    }
    if (strlen($raw) > LP_MAX_JSON_BODY) {
        jsonOut(['error' => 'Cuerpo demasiado grande'], 413);
    }
    $d = json_decode($raw, true);
    return is_array($d) ? $d : null;
}

function uuid()
{
    $b = random_bytes(16);
    $b[6] = chr((ord($b[6]) & 0x0f) | 0x40);
    $b[8] = chr((ord($b[8]) & 0x3f) | 0x80);
    $h = bin2hex($b);
    return substr($h, 0, 8) . '-' . substr($h, 8, 4) . '-' . substr($h, 12, 4) . '-' . substr($h, 16, 4) . '-' . substr($h, 20, 12);
}

function getDefaults()
{
    return [
        'links' => [
            'busqueda' => [
                ['id' => 'd1', 'name' => 'Google', 'url' => 'https://www.google.com/', 'img' => 'https://www.google.com/s2/favicons?domain=google.com&sz=128'],
            ],
            'comunicacion' => [
                ['id' => 'd2', 'name' => 'Gmail', 'url' => 'https://mail.google.com/', 'img' => 'https://www.gstatic.com/images/branding/product/2x/gmail_2020q4_48dp.png'],
            ],
            'productividad' => [
                ['id' => 'd3', 'name' => 'Drive', 'url' => 'https://drive.google.com/', 'img' => 'https://www.gstatic.com/images/branding/product/2x/drive_2020q4_48dp.png'],
                ['id' => 'd4', 'name' => 'Calendar', 'url' => 'https://calendar.google.com/', 'img' => 'https://www.gstatic.com/images/branding/product/2x/calendar_2020q4_48dp.png'],
                ['id' => 'd5', 'name' => 'Keep', 'url' => 'https://keep.google.com/', 'img' => 'https://www.gstatic.com/images/branding/product/2x/keep_48dp.png'],
            ],
            'entretenimiento' => [
                ['id' => 'd6', 'name' => 'YouTube', 'url' => 'https://www.youtube.com/', 'img' => 'https://www.google.com/s2/favicons?domain=youtube.com&sz=128'],
            ],
        ],
        'sections' => [
            ['id' => 'busqueda', 'name' => 'Búsqueda', 'order' => 0],
            ['id' => 'comunicacion', 'name' => 'Comunicación', 'order' => 1],
            ['id' => 'productividad', 'name' => 'Productividad', 'order' => 2],
            ['id' => 'entretenimiento', 'name' => 'Entretenimiento', 'order' => 3],
        ],
        'pinned' => [],
        'groups' => [],
        'history' => [],
        'searches' => [],
        'usage' => [],
        'planner' => lp_clean_planner([]),
        'notes' => [],
        'tasks' => [],
        'countdowns' => [],
        'config' => [
            'theme' => 'dark',
            'language' => 'auto',
            'autoBackup' => true,
            'maxHistory' => 100,
            'defaultsVersion' => 3,
            'tutorialDone' => false,
        ],
    ];
}

const LP_WRITABLE = ['links', 'sections', 'pinned', 'usage', 'history', 'searches', 'groups', 'config', 'planner', 'notes', 'tasks', 'countdowns'];

function currentUserSub()
{
    return isset($_SESSION['user_sub']) ? (string)$_SESSION['user_sub'] : '';
}

function requireUser()
{
    $sub = currentUserSub();
    if ($sub === '') {
        jsonOut(['error' => 'No autenticado', 'code' => 'auth_required'], 401);
    }
    $safe = preg_replace('/[^a-zA-Z0-9_-]/', '', $sub);
    if ($safe === '') {
        jsonOut(['error' => 'Usuario inválido'], 401);
    }
    $dir = lp_users_dir() . '/' . $safe;
    lp_mkdir($dir);
    return [$safe, $dir];
}

function userFile($dir, $name)
{
    return $dir . '/' . $name . '.json';
}

/** Los mapas vacíos deben salir como {} para que el cliente pueda añadir claves. */
function normalizeOut($name, $data)
{
    if (($name === 'links' || $name === 'usage') && is_array($data) && count($data) === 0) {
        return new stdClass();
    }
    if ($name === 'config' && is_array($data)) {
        foreach (['folderIcons', 'shortcuts', 'sidebarTabs', 'panel', 'newsPrefs'] as $k) {
            if (isset($data[$k]) && is_array($data[$k]) && count($data[$k]) === 0) {
                $data[$k] = new stdClass();
            }
        }
    }
    return $data;
}

/**
 * Caché por petición de las lecturas JSON del usuario (p. ej. lp_ai_collect_panel lee siete recursos).
 * Vida máxima 2 s por entrada, para que un proceso largo (cron) no trabaje con datos viejos;
 * saveJSON invalida la entrada. Se guarda el dato en crudo y normalizeOut se aplica en cada lectura.
 */
function lpJsonCache($file = null, $set = null, $drop = false)
{
    static $cache = [];
    if ($file === null) {
        return null;
    }
    if ($drop) {
        unset($cache[$file]);
        return null;
    }
    if ($set !== null) {
        $cache[$file] = ['t' => microtime(true), 'r' => $set];
        return $set;
    }
    if (isset($cache[$file]) && (microtime(true) - $cache[$file]['t']) < 2.0) {
        return $cache[$file]['r'];
    }
    unset($cache[$file]);
    return null;
}

function saveJSON($dir, $name, $data)
{
    $file = userFile($dir, $name);
    lpJsonCache($file, null, true);
    $ok = lp_write_atomic($file, lp_json_encode($data));
    lpJsonCache($file, null, true);
    if (!$ok) {
        jsonOut(['error' => 'No se pudo guardar. Revisa permisos de data/users/.'], 500);
    }
    return true;
}

/** Lee un recurso. Solo se siembran valores por defecto si el fichero NO existe. */
function loadJSON($dir, $name)
{
    $file = userFile($dir, $name);
    $r = lpJsonCache($file);
    if ($r === null) {
        $r = lp_read_json_file($file);
        if ($r['ok']) {
            lpJsonCache($file, $r);
        }
    }
    if ($r['ok']) {
        return normalizeOut($name, $r['data']);
    }
    if ($r['exists']) {
        jsonOut(['error' => 'Datos temporalmente ilegibles. Reintenta.', 'code' => 'data_unreadable'], 503);
    }
    $def = getDefaults()[$name] ?? [];
    lp_with_lock($dir, 'seed-' . $name, function () use ($dir, $name, $def) {
        $again = lp_read_json_file(userFile($dir, $name));
        if (!$again['exists']) {
            saveJSON($dir, $name, $def);
        }
    });
    return normalizeOut($name, $def);
}

function cleanFor($name, $body)
{
    switch ($name) {
        case 'links':
            return lp_clean_links($body);
        case 'sections':
            return lp_clean_sections($body);
        case 'pinned':
            return lp_clean_link_list($body, 200);
        case 'groups':
            return lp_clean_groups($body);
        case 'history':
            return lp_clean_history($body);
        case 'searches':
            return lp_clean_searches($body);
        case 'usage':
            return lp_clean_usage($body);
        case 'config':
            return lp_clean_config($body);
        case 'planner':
            return lp_clean_planner($body);
        case 'notes':
            return lp_clean_notes($body);
        case 'tasks':
            return lp_clean_tasks($body);
        case 'countdowns':
            return lp_clean_countdowns($body);
    }
    return null;
}

// ----- Tokens de Google (cifrados en reposo) -----
function loadConfigLocal()
{
    $c = lp_config();
    return empty($c['google_client_id']) ? null : $c;
}

function refreshAccessToken($dir, $onlyIfExpiring = false)
{
    return lp_with_lock($dir, 'tokens', function () use ($dir, $onlyIfExpiring) {
        $tokens = lp_tokens_load($dir);
        if (!$tokens || empty($tokens['refresh_token'])) {
            return null;
        }
        if ($onlyIfExpiring && !empty($tokens['access_token']) && (int)($tokens['expires_at'] ?? 0) > time() + 60) {
            return $tokens['access_token']; // otro proceso ya lo renovó
        }
        $cfg = loadConfigLocal();
        if (!$cfg) {
            return null;
        }
        list($code, $raw) = lp_http('POST', 'https://oauth2.googleapis.com/token', [], http_build_query([
            'client_id' => $cfg['google_client_id'],
            'client_secret' => $cfg['google_client_secret'] ?? '',
            'refresh_token' => $tokens['refresh_token'],
            'grant_type' => 'refresh_token',
        ]), 20, 'application/x-www-form-urlencoded');
        if ($raw === false || $code >= 400) {
            return null;
        }
        $new = json_decode($raw, true);
        if (empty($new['access_token'])) {
            return null;
        }
        $tokens['access_token'] = $new['access_token'];
        $tokens['expires_at'] = time() + (int)($new['expires_in'] ?? 3600);
        if (!empty($new['refresh_token'])) {
            $tokens['refresh_token'] = $new['refresh_token'];
        }
        lp_tokens_save($dir, $tokens);
        return $tokens['access_token'];
    });
}

function getValidAccessToken($dir)
{
    $tokens = lp_tokens_load($dir);
    if (!$tokens || empty($tokens['access_token'])) {
        return null;
    }
    $exp = (int)($tokens['expires_at'] ?? 0);
    if ($exp > 0 && $exp < time() + 60) {
        $r = refreshAccessToken($dir, true);
        return $r ?: null;
    }
    return $tokens['access_token'];
}

/** Llamada a la API de Drive con renovación automática del token tras un 401. */
function driveCall($userDir, $method, $url, $jsonBody = null)
{
    $token = getValidAccessToken($userDir);
    if (!$token) {
        jsonOut(['error' => 'Sin token de Google. Vuelve a iniciar sesión.', 'code' => 'token_missing'], 401);
    }
    $payload = $jsonBody === null ? null : json_encode($jsonBody);
    $ct = $jsonBody === null ? null : 'application/json';
    list($code, $raw) = lp_http($method, $url, ['Authorization: Bearer ' . $token], $payload, 30, $ct);
    if ($code === 401) {
        $t = refreshAccessToken($userDir);
        if ($t) {
            list($code, $raw) = lp_http($method, $url, ['Authorization: Bearer ' . $t], $payload, 30, $ct);
        }
    }
    return [$code, $raw];
}

function driveError($raw, $fallback)
{
    $err = json_decode((string)$raw, true);
    return is_array($err) && isset($err['error']['message']) ? (string)$err['error']['message'] : $fallback;
}

function needDriveId($v, $allowRoot = true)
{
    $id = lp_drive_id($v);
    if ($id === null || (!$allowRoot && $id === 'root')) {
        jsonOut(['error' => 'Identificador de Drive no válido'], 400);
    }
    return $id;
}

function lp_disposition($type, $name)
{
    $ascii = preg_replace('/[^A-Za-z0-9._ -]/', '_', (string)$name);
    if ($ascii === null || $ascii === '') {
        $ascii = 'file';
    }
    return $type . '; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode((string)$name);
}

/** Descarga remota en streaming (sin cargar el fichero en memoria). */
function lp_stream_remote($url, $token, array $out)
{
    $status = 0;
    $hdr = [];
    $started = false;
    $begin = function () use (&$status, &$hdr, &$started, $out) {
        $started = true;
        http_response_code($status === 206 ? 206 : 200);
        header('Content-Type: ' . $out['ctype']);
        header('Content-Disposition: ' . $out['disposition']);
        header('Accept-Ranges: bytes');
        header('Cache-Control: private, max-age=60');
        if (!empty($out['csp'])) {
            header('Content-Security-Policy: ' . $out['csp']);
        }
        if (isset($hdr['content-length'])) {
            header('Content-Length: ' . $hdr['content-length']);
        }
        if (isset($hdr['content-range'])) {
            header('Content-Range: ' . $hdr['content-range']);
        }
    };
    $headers = ['Authorization: Bearer ' . $token];
    if (!empty($out['range'])) {
        $headers[] = 'Range: ' . $out['range'];
    }
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    @ini_set('zlib.output_compression', '0');
    @set_time_limit(300);

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_TIMEOUT => 300,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$status, &$hdr) {
            $len = strlen($line);
            if (stripos($line, 'HTTP/') === 0) {
                $parts = explode(' ', trim($line), 3);
                $status = isset($parts[1]) ? (int)$parts[1] : 0;
                $hdr = [];
            } elseif (strpos($line, ':') !== false) {
                $kv = explode(':', $line, 2);
                $hdr[strtolower(trim($kv[0]))] = trim($kv[1]);
            }
            return $len;
        },
        CURLOPT_WRITEFUNCTION => function ($c, $chunk) use (&$status, &$started, $begin) {
            if (!$started) {
                if ($status >= 400 || $status === 0) {
                    return 0; // aborta; se informa fuera
                }
                $begin();
            }
            echo $chunk;
            flush();
            return strlen($chunk);
        },
    ]);
    curl_exec($ch);
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if (!$started) {
        if ($status > 0 && $status < 400) { // fichero vacío
            $begin();
            return [true, $status];
        }
        return [false, $status > 0 ? $status : $http];
    }
    return [true, $status];
}

// ----- Enrutado -----
// Importante: la URL correcta es ?path=cron/reminders&secret=...
// (no ?=path=...). Si path viene vacío y hay sesión, GET devuelve los datos del usuario.
$path = '';
if (isset($_GET['path'])) {
    $path = trim((string)$_GET['path'], '/');
} elseif (isset($_GET['p'])) {
    $path = trim((string)$_GET['p'], '/');
}
$segments = $path === '' ? [] : explode('/', $path);
$resource = $segments[0] ?? '';
$action = $segments[1] ?? '';

if ($resource === 'cron' && ($method === 'GET' || $method === 'POST')) {
    $secrets = lp_secrets();
    $expected = (string)($secrets['cron_secret'] ?? '');
    $given = (string)($_GET['secret'] ?? ($_POST['secret'] ?? ''));
    if ($expected === '' || !hash_equals($expected, $given)) {
        // Freno a la fuerza bruta sobre el secreto: tras 20 fallos en 5 min, 429
        if (!lp_rate_limit('cron-auth', 20, 300)) {
            jsonOut(['error' => 'Demasiados intentos. Espera unos minutos.'], 429);
        }
        jsonOut(['error' => 'No autorizado', 'hint' => 'Define cron_secret en private/secrets.php y pásalo como ?secret='], 403);
    }
    // Prueba SMTP: ?path=cron/test-mail&secret=...&to=tu@correo.com
    if ($action === 'test-mail') {
        $to = strtolower(trim((string)($_GET['to'] ?? ($_POST['to'] ?? ''))));
        if ($to === '' || !filter_var($to, FILTER_VALIDATE_EMAIL)) {
            jsonOut(['error' => 'Indica ?to=email@valido.com'], 400);
        }
        $ok = lp_send_mail(
            $to,
            'Launchpad · Prueba de correo',
            "Hola,

Si recibes este mensaje, el SMTP de Launchpad está configurado correctamente.

— Launchpad
"
        );
        $mc = lp_mail_config();
        jsonOut([
            'ok' => $ok,
            'to' => $to,
            'error' => $ok ? null : lp_mail_last_error(),
            'mail' => [
                'host' => $mc['host'],
                'port' => $mc['port'],
                'user' => $mc['user'],
                'from' => $mc['from'],
                'secure' => $mc['secure'],
                'password_set' => $mc['pass'] !== '',
            ],
            'private_dir' => lp_private_dir() !== null ? lp_private_dir() : null,
        ], $ok ? 200 : 500);
    }
    if ($action === 'reminders') {
        $debug = isset($_GET['debug']) || isset($_POST['debug']);
        $result = lp_cron_alarm_emails($debug);
        $result['planner'] = lp_cron_planner_emails_safe($debug);
        jsonOut(array_merge(['ok' => true], $result));
    }
    // Noticias aisladas: ?path=cron/news&secret=...[&force=1]  y  comprobador de feeds: ?path=cron/news-check&secret=...
    if ($action === 'news') {
        $force = isset($_GET['force']) || isset($_POST['force']);
        jsonOut(lp_cron_step('news', function () use ($force) { return lp_cron_news(false, $force); }));
    }
    if ($action === 'news-check') {
        jsonOut(lp_news_check_feeds());
    }
    // Solo mantenimiento: ?path=cron/housekeeping&secret=...&budget=120 (útil la primera vez, con muchas sesiones viejas)
    if ($action === 'housekeeping') {
        jsonOut(['ok' => true, 'housekeeping' => lp_hk_run(isset($_GET['budget']) ? (int)$_GET['budget'] : 120)]);
    }
    // Cron único: correos + limpieza ZIP (30 min) + cola global + mantenimiento (sesiones, cachés)
    if ($action === 'admin' || $action === '') {
        $debug = isset($_GET['debug']) || isset($_POST['debug']);
        $force = isset($_GET['force']) || isset($_POST['force']);
        $mail = lp_cron_step('mail', function () use ($debug) { return lp_cron_alarm_emails($debug); });
        $plannerMail = lp_cron_step('planner_mail', function () use ($debug) { return lp_cron_planner_emails_safe($debug); });
        $aiRec = lp_cron_step('ai_recommendations', function () use ($debug, $force) {
            return function_exists('lp_cron_ai_recommendations') ? lp_cron_ai_recommendations($debug, $force) : ['ok' => false, 'error' => 'módulo de IA no disponible'];
        });
        $zip = lp_cron_step('zip_cleanup', function () { return lp_zip_global_cleanup(); });
        // Noticias: refresco de feeds (cada 15 min por feed) y cálculo diario (05:00 locales) de los usuarios pendientes
        $news = lp_cron_step('news', function () use ($debug, $force) { return lp_cron_news($debug, $force); });
        // Limpieza de sesiones caducadas, cachés y restos (evita agotar inodos). ?budget=120 para vaciar un atraso grande.
        $hk = lp_cron_step('housekeeping', function () { return lp_hk_run(isset($_GET['budget']) ? (int)$_GET['budget'] : 25); });
        lp_cron_health_record('cron_admin', true, null, 0);
        jsonOut([
            'ok' => true,
            'housekeeping' => $hk,
            'mail' => $mail,
            'planner_mail' => $plannerMail,
            'ai_recommendations' => $aiRec,
            'zip' => $zip,
            'news' => $news,
            'server_time' => date('c'),
            'app_timezone' => function_exists('lp_app_timezone') ? lp_app_timezone() : 'Europe/Madrid',
        ]);
    }
    jsonOut(['error' => 'Acción de cron desconocida', 'use' => ['cron/admin', 'cron/housekeeping', 'cron/news', 'cron/news-check', 'cron/reminders', 'cron/test-mail']], 404);
}

if ($resource === 'health' && $method === 'GET') {
    // Estado del cron: público solo con fechas y ok/fallo; los mensajes de error requieren ?secret=
    $expected = (string)(lp_secrets()['cron_secret'] ?? '');
    $withErrors = $expected !== '' && hash_equals($expected, (string)($_GET['secret'] ?? ''));
    $now = time();
    $cron = [];
    foreach (lp_cron_health_read() as $mod => $info) {
        if (!is_array($info)) {
            continue;
        }
        $row = [
            'last_run' => isset($info['last_run']) ? date('c', (int)$info['last_run']) : null,
            'age_sec' => isset($info['last_run']) ? max(0, $now - (int)$info['last_run']) : null,
            'ok' => !empty($info['ok']),
        ];
        if ($withErrors) {
            $row['error'] = $info['error'] ?? null;
            $row['ms'] = $info['ms'] ?? null;
        }
        $cron[$mod] = $row;
    }
    jsonOut(['ok' => true, 'app' => 'Launchpad', 'authenticated' => currentUserSub() !== '', 'cron' => (object)$cron]);
}

if ($resource === 'me' && $method === 'GET') {
    $sub = currentUserSub();
    if ($sub === '') {
        jsonOut(['authenticated' => false]);
    }
    $safe = preg_replace('/[^a-zA-Z0-9_-]/', '', $sub);
    $profile = [];
    $r = lp_read_json_file(lp_users_dir() . '/' . $safe . '/profile.json');
    if ($r['ok'] && is_array($r['data'])) {
        $profile = $r['data'];
    }
    jsonOut([
        'authenticated' => true,
        'sub' => $sub,
        'email' => $_SESSION['user_email'] ?? ($profile['email'] ?? ''),
        'name' => $_SESSION['user_name'] ?? ($profile['name'] ?? ''),
        'picture' => $profile['picture'] ?? '',
    ]);
}

if ($resource === 'logout' && $method === 'POST') {
    lp_session_destroy();
    jsonOut(['ok' => true]);
}

// ----- Todo lo siguiente requiere autenticación -----
list($userSub, $userDir) = requireUser();
if ($method === 'GET' || $method === 'HEAD' || ($resource === 'drive' && in_array(($segments[1] ?? ''), ['zip-job', 'convert'], true))) {
    session_write_close(); // evita que peticiones largas (tandas de ZIP, descargas) bloqueen la sesión
}

if ($resource === 'wipe' && $method === 'POST') {
    $body = getBody() ?: [];
    if (($body['confirm'] ?? '') !== 'DELETE') {
        jsonOut(['error' => 'Envía confirm: DELETE'], 400);
    }
    lp_with_lock($userDir, 'wipe', function () use ($userDir, $userSub) {
        $defaults = getDefaults();
        foreach (LP_WRITABLE as $name) {
            saveJSON($userDir, $name, $defaults[$name]);
        }
        @unlink(userFile($userDir, 'foldersize'));
        lp_news_wipe_user($userSub, $userDir); // perfil, ranking del día y entrada del índice de noticias
        lp_ext_fire('wipe', $userSub, $userDir); // datos de las extensiones (enfoque, zonas horarias…)
    });
    jsonOut(['ok' => true]);
}

// ----- Sugerencias de la barra de búsqueda (proxy de servidor: la CSP bloquea el script externo) -----
if ($resource === 'suggest') {
    lp_suggest_route($method);
}

// ----- Noticias (barra de Inicio + pestaña): feed, feedback, reinicio del perfil y catálogo de medios -----
if ($resource === 'news') {
    lp_news_route($method, $segments, $userSub, $userDir);
}

// ----- Extensiones registradas con lp_ext_route() (Organización: focus, zones; futuras funciones) -----
lp_ext_dispatch($resource, $method, $segments, $userSub, $userDir);

// ----- Latido de actividad: permite al cron saber si Launchpad está abierto (avisos por correo) -----
if ($resource === 'presence' && $method === 'POST') {
    $body = getBody() ?: [];
    lp_presence_touch($userDir, lp_presence_clean_acks($body['ack'] ?? []));
    jsonOut(['ok' => true]);
}

// ----- Pestaña de IAs (proveedores, chat con streaming, historial y biblioteca en Drive) -----
if ($resource === 'ai') {
    lp_ai_route($method, $segments, $userDir);
}

// GET: todos los datos
if (($resource === 'data' || $resource === '') && $method === 'GET') {
    $cfgNow = loadJSON($userDir, 'config');
    if (is_array($cfgNow)) {
        lp_news_touch($userSub, $userDir, $cfgNow); // última actividad para el cálculo diario de noticias
    }
    jsonOut([
        'links' => loadJSON($userDir, 'links'),
        'sections' => loadJSON($userDir, 'sections'),
        'pinned' => loadJSON($userDir, 'pinned'),
        'usage' => loadJSON($userDir, 'usage'),
        'history' => loadJSON($userDir, 'history'),
        'searches' => loadJSON($userDir, 'searches'),
        'groups' => loadJSON($userDir, 'groups'),
        'notes' => loadJSON($userDir, 'notes'),
        'tasks' => loadJSON($userDir, 'tasks'),
        'countdowns' => loadJSON($userDir, 'countdowns'),
        'config' => loadJSON($userDir, 'config'),
        'user' => [
            'email' => $_SESSION['user_email'] ?? '',
            'name' => $_SESSION['user_name'] ?? '',
        ],
    ]);
}

// POST: datos parciales o completos (saneados por recurso)
if ($resource === 'data' && $method === 'POST') {
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Invalid JSON'], 400);
    }
    foreach (LP_WRITABLE as $key) {
        if (array_key_exists($key, $body)) {
            $clean = cleanFor($key, $body[$key]);
            saveJSON($userDir, $key, $clean);
            if ($key === 'config' && is_array($clean)) {
                lp_news_index_sync($userSub, $clean);
            }
        }
    }
    jsonOut(['ok' => true]);
}

// Recursos individuales
if (in_array($resource, LP_WRITABLE, true)) {
    if ($method === 'GET') {
        jsonOut(loadJSON($userDir, $resource));
    }
    if ($method === 'POST' || $method === 'PUT') {
        $body = getBody();
        if ($body === null) {
            jsonOut(['error' => 'Invalid JSON'], 400);
        }
        $clean = cleanFor($resource, $body);
        saveJSON($userDir, $resource, $clean);
        if ($resource === 'config' && is_array($clean)) {
            lp_news_index_sync($userSub, $clean);
        }
        jsonOut(['ok' => true]);
    }
}

// Registro de uso (una sola sección crítica, con bloqueo)
if ($resource === 'track' && $method === 'POST') {
    $body = getBody() ?: [];
    $link = lp_clean_link($body['link'] ?? $body);
    if ($link === null) {
        jsonOut(['error' => 'URL no válida'], 400);
    }
    $nowMs = (int)(microtime(true) * 1000);
    lp_with_lock($userDir, 'track', function () use ($userDir, $link, $nowMs) {
        $usage = loadJSON($userDir, 'usage');
        if (!is_array($usage)) {
            $usage = [];
        }
        $u = $link['url'];
        if (!isset($usage[$u])) {
            $usage[$u] = ['name' => $link['name'], 'url' => $u, 'img' => $link['img'], 'count' => 0, 'lastUsed' => 0];
        }
        $usage[$u]['count'] = (int)($usage[$u]['count'] ?? 0) + 1;
        $usage[$u]['lastUsed'] = $nowMs;
        $usage[$u]['name'] = $link['name'];
        if ($link['img'] !== '') {
            $usage[$u]['img'] = $link['img'];
        }
        saveJSON($userDir, 'usage', lp_clean_usage($usage));

        $history = loadJSON($userDir, 'history');
        if (!is_array($history)) {
            $history = [];
        }
        array_unshift($history, [
            'id' => uuid(),
            'name' => $link['name'],
            'url' => $u,
            'img' => $link['img'],
            'timestamp' => $nowMs,
        ]);
        $config = loadJSON($userDir, 'config');
        $max = max(1, min(500, (int)(is_array($config) ? ($config['maxHistory'] ?? 100) : 100)));
        saveJSON($userDir, 'history', array_slice($history, 0, $max));
    });
    jsonOut(['ok' => true]);
}

// ===================== Google Drive (rutas en _drive.php) =====================
if ($resource === 'drive') {
    lp_drive_route($method, $segments, $userDir);
}

jsonOut(['error' => 'Not found'], 404);
