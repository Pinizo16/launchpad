<?php
/**
 * Launchpad — utilidades compartidas (no imprime nada).
 * Compatible con PHP 7.4+.
 */
if (defined('LP_LIB_LOADED')) {
    return;
}
define('LP_LIB_LOADED', true);

define('LP_APP_ROOT', dirname(__DIR__));            // .../app
define('LP_PROJECT_ROOT', dirname(LP_APP_ROOT));    // raíz del proyecto
define('LP_MAX_JSON_BODY', 6 * 1024 * 1024);        // 6 MB (iconos en data: URL)
define('LP_SESSION_ABSOLUTE', 60 * 60 * 24 * 14);   // 14 días
define('LP_SESSION_IDLE', 60 * 60 * 24 * 7);        // 7 días sin actividad
define('LP_SESSION_COOKIE', 'LPSESSID');
define('LP_SESSION_ANON_TTL', 3600);                // sesión sin usuario (OAuth abandonado, bots): 1 h

/**
 * Pestañas de la barra lateral activadas por defecto (cuando el usuario no ha guardado nada).
 * Debe coincidir con DEFAULT_TABS de app/js/util.js; tests/default-tabs.test.js lo comprueba.
 */
function lp_default_tabs(): array
{
    return [
        'home' => true, 'groups' => true, 'files' => true, 'ai' => true,
        'stats' => false, 'calculator' => false, 'clock' => true, 'news' => false,
    ];
}

/* ------------------------------------------------------------------ */
/* Configuración y rutas                                               */
/* ------------------------------------------------------------------ */

/** Carpeta private (hermana de public_html) o launchpad-private. */
function lp_private_dir(): ?string
{
    static $dir = null;
    if ($dir !== null) {
        return $dir === '' ? null : $dir;
    }
    $dir = '';
    $cands = [];
    $env = getenv('LAUNCHPAD_PRIVATE');
    if ($env) {
        $cands[] = rtrim($env, '/\\');
    }
    $docroot = isset($_SERVER['DOCUMENT_ROOT']) ? rtrim((string)$_SERVER['DOCUMENT_ROOT'], '/\\') : '';
    if ($docroot !== '') {
        $parent = dirname($docroot);
        $cands[] = $parent . '/private';
        $cands[] = $parent . '/launchpad-private';
    }
    // Desde app/api → public_html → padre (private al lado de public_html)
    if (defined('LP_PROJECT_ROOT')) {
        $pub = dirname(LP_PROJECT_ROOT); // public_html o carpeta que contiene dashboard
        $cands[] = dirname($pub) . '/private';
        $cands[] = dirname($pub) . '/launchpad-private';
        $cands[] = $pub . '/private';
        // Si el proyecto está en public_html/dashboard
        $cands[] = dirname($pub) . '/private';
    }
    // Subir desde este fichero buscando secrets.php
    $walk = __DIR__;
    for ($i = 0; $i < 8; $i++) {
        $walk = dirname($walk);
        $cands[] = $walk . '/private';
        $cands[] = $walk . '/launchpad-private';
        if (is_file($walk . '/secrets.php') && is_dir($walk)) {
            $cands[] = $walk;
        }
    }
    $seen = [];
    foreach ($cands as $cand) {
        if ($cand === '' || isset($seen[$cand])) {
            continue;
        }
        $seen[$cand] = true;
        if (is_dir($cand) && (is_file($cand . '/secrets.php') || is_dir($cand . '/phpmailer'))) {
            $dir = $cand;
            return $dir;
        }
    }
    return null;
}

/** Secretos fuera del webroot: private/secrets.php */
function lp_secrets(): array
{
    static $secrets = null;
    if ($secrets !== null) {
        return $secrets;
    }
    $secrets = [];
    $priv = lp_private_dir();
    if ($priv === null) {
        return $secrets;
    }
    $path = $priv . '/secrets.php';
    if (!is_file($path)) {
        return $secrets;
    }
    $s = require $path;
    if (is_array($s)) {
        $secrets = $s;
    }
    return $secrets;
}

function lp_config_path(): ?string
{
    $cands = [];
    $env = getenv('LAUNCHPAD_CONFIG');
    if ($env) {
        $cands[] = $env;
    }
    $priv = lp_private_dir();
    if ($priv !== null) {
        $cands[] = $priv . '/config.php';
    }
    // Compatibilidad (obsoleto): dentro del webroot. Está bloqueado por .htaccess, pero es mejor
    // tenerlo fuera: copia private-example/ a la carpeta private/ hermana de public_html.
    $legacy = __DIR__ . '/config.local.php';
    $cands[] = $legacy;
    foreach ($cands as $c) {
        if (is_file($c)) {
            if ($c === $legacy) {
                error_log('[launchpad] config.local.php dentro del webroot está obsoleto: muévelo a private/config.php');
            }
            return $c;
        }
    }
    return null;
}

function lp_config(): array
{
    static $cfg = null;
    if ($cfg !== null) {
        return $cfg;
    }
    $cfg = [];
    $path = lp_config_path();
    if ($path !== null) {
        $c = require $path;
        if (is_array($c)) {
            $cfg = $c;
        }
        $cfg['_path'] = $path;
    }
    // Secretos de private/secrets.php tienen prioridad (p. ej. token_key / clave_privada)
    $s = lp_secrets();
    if (!empty($s['token_key'])) {
        $cfg['token_key'] = $s['token_key'];
    } elseif (!empty($s['clave_privada']) && empty($cfg['token_key'])) {
        $cfg['token_key'] = $s['clave_privada'];
    }
    if (!empty($s['google_client_id'])) {
        $cfg['google_client_id'] = $s['google_client_id'];
    }
    if (!empty($s['google_client_secret'])) {
        $cfg['google_client_secret'] = $s['google_client_secret'];
    }
    if (!empty($s['google_redirect_uri'])) {
        $cfg['google_redirect_uri'] = $s['google_redirect_uri'];
    }
    return $cfg;
}

function lp_inside(string $path, string $root): bool
{
    $p = realpath($path);
    $r = realpath($root);
    if ($p === false || $r === false) {
        return false;
    }
    return $p === $r || strpos($p, $r . DIRECTORY_SEPARATOR) === 0;
}

function lp_data_dir(): string
{
    $c = lp_config();
    if (!empty($c['data_dir'])) {
        return rtrim((string)$c['data_dir'], '/\\');
    }
    if (!empty($c['_path']) && !lp_inside((string)$c['_path'], LP_PROJECT_ROOT)) {
        return dirname((string)$c['_path']) . '/data';
    }
    return LP_PROJECT_ROOT . '/data';
}

function lp_users_dir(): string
{
    return lp_data_dir() . '/users';
}

function lp_mkdir(string $dir, int $mode = 0750): void
{
    if (!is_dir($dir)) {
        @mkdir($dir, $mode, true);
    }
}

function lp_is_https(): bool
{
    if (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') {
        return true;
    }
    $xfp = isset($_SERVER['HTTP_X_FORWARDED_PROTO']) ? strtolower((string)$_SERVER['HTTP_X_FORWARDED_PROTO']) : '';
    return $xfp === 'https';
}

/** URL base de la app (para redirecciones). */
function lp_app_url(): string
{
    $c = lp_config();
    if (!empty($c['app_url'])) {
        return rtrim((string)$c['app_url'], '/') . '/';
    }
    return '/dashboard/app/';
}

/** Scope de Drive configurable (por defecto, el que usaba la app). */
function lp_drive_scope(): string
{
    $c = lp_config();
    $s = isset($c['drive_scope']) ? (string)$c['drive_scope'] : 'https://www.googleapis.com/auth/drive';
    $allowed = [
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/drive.readonly',
    ];
    return in_array($s, $allowed, true) ? $s : 'https://www.googleapis.com/auth/drive.file';
}

/* ------------------------------------------------------------------ */
/* Cabeceras de seguridad y sesión                                     */
/* ------------------------------------------------------------------ */

function lp_security_headers(): void
{
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: SAMEORIGIN');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    header('Permissions-Policy: camera=(), microphone=(self), geolocation=()');
    if (lp_is_https()) {
        header('Strict-Transport-Security: max-age=31536000; includeSubDomains');
    }
}

/**
 * Sesiones PEREZOSAS: solo se crea (o abre) un fichero de sesión si
 *   - la petición trae la cookie de una sesión que existe en disco, o
 *   - $create = true (flujo de login/callback OAuth).
 * Antes se creaba un fichero por CADA petición sin cookie (bots, landing,
 * cron, health…), y como el directorio de sesiones es propio, el recolector
 * de PHP nunca lo limpiaba → agotaba los inodos. La limpieza ahora la hace
 * el cron (lp_hk_sessions en _housekeeping.php).
 */
function lp_session_dir(): string
{
    return lp_data_dir() . '/sessions';
}

function lp_session_start(bool $create = false): void
{
    if (PHP_SAPI === 'cli') {
        if (!isset($_SESSION) || !is_array($_SESSION)) {
            $_SESSION = [];
        }
        return;
    }
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $cookie = isset($_COOKIE[LP_SESSION_COOKIE]) && is_string($_COOKIE[LP_SESSION_COOKIE]) ? $_COOKIE[LP_SESSION_COOKIE] : '';
    $cookieOk = $cookie !== '' && preg_match('/^[A-Za-z0-9,-]{16,128}$/', $cookie) === 1;

    @ini_set('session.use_strict_mode', '1');
    @ini_set('session.use_only_cookies', '1');
    @ini_set('session.gc_maxlifetime', (string)LP_SESSION_ABSOLUTE);
    // El GC propio de PHP recorrería miles de ficheros dentro de una petición: lo hace el cron.
    @ini_set('session.gc_probability', '0');

    // Sesiones en un directorio privado (no compartido con otras cuentas)
    $sessDir = lp_session_dir();
    lp_data_guard();
    lp_mkdir($sessDir, 0700);

    if (!$create) {
        if (!$cookieOk || !is_file($sessDir . '/sess_' . $cookie)) {
            // Sin sesión: no se crea nada en disco. Una cookie huérfana se borra.
            $_SESSION = [];
            if ($cookieOk) {
                $p = session_get_cookie_params();
                @setcookie(LP_SESSION_COOKIE, '', time() - 42000, '/', $p['domain'], lp_is_https(), true);
            }
            return;
        }
    }
    if (is_dir($sessDir) && is_writable($sessDir)) {
        @session_save_path($sessDir);
    }

    session_name(LP_SESSION_COOKIE);
    session_set_cookie_params([
        'lifetime' => LP_SESSION_ABSOLUTE,
        'path' => '/',
        'secure' => lp_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();

    $now = time();
    if (!empty($_SESSION['user_sub'])) {
        $created = (int)($_SESSION['lp_created'] ?? 0);
        $last = (int)($_SESSION['lp_last'] ?? 0);
        if ($created === 0 || $last === 0
            || ($now - $created) > LP_SESSION_ABSOLUTE
            || ($now - $last) > LP_SESSION_IDLE) {
            lp_session_destroy();
            if ($create) {
                session_start();
            }
            return;
        }
        // Se refresca como mucho cada 5 min: evita reescribir el fichero en cada petición
        if (($now - $last) > 300) {
            $_SESSION['lp_last'] = $now;
        }
        return;
    }
    if (!$create) {
        // Cookie válida pero sin usuario (sesión vacía o caducada): se elimina el fichero
        lp_session_destroy();
    }
}

function lp_session_destroy(): void
{
    $_SESSION = [];
    if (session_status() === PHP_SESSION_ACTIVE) {
        if (ini_get('session.use_cookies')) {
            $p = session_get_cookie_params();
            setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
        }
        @session_destroy();
    }
}

/**
 * Protege data/ aunque el servidor ignore el .htaccess raíz (nginx, AllowOverride None…):
 * ahí viven sesiones y tokens. Se escribe una sola vez; después es un is_file().
 * Lo ideal sigue siendo mover data/ fuera del webroot con 'data_dir' en la configuración.
 */
function lp_data_guard(): void
{
    static $done = false;
    if ($done) {
        return;
    }
    $done = true;
    $d = lp_data_dir();
    lp_mkdir($d, 0750);
    if (!is_dir($d) || !is_writable($d)) {
        return;
    }
    if (!is_file($d . '/.htaccess')) {
        @file_put_contents($d . '/.htaccess', "# Launchpad: datos privados\n<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Order allow,deny\n  Deny from all\n</IfModule>\n");
    }
    if (!is_file($d . '/index.html')) {
        @file_put_contents($d . '/index.html', '');
    }
}

/* ------------------------------------------------------------------ */
/* JSON en disco: lectura segura, escritura atómica, bloqueo           */
/* ------------------------------------------------------------------ */

/** @return array{exists:bool, ok:bool, data:mixed} */
function lp_read_json_file(string $file): array
{
    if (!is_file($file)) {
        return ['exists' => false, 'ok' => false, 'data' => null];
    }
    $raw = @file_get_contents($file);
    if ($raw === false) {
        return ['exists' => true, 'ok' => false, 'data' => null];
    }
    if (trim($raw) === '') {
        // Fichero vacío (truncado por versiones antiguas): no hay nada que conservar
        return ['exists' => false, 'ok' => false, 'data' => null];
    }
    $data = json_decode($raw, true);
    if ($data === null && trim($raw) !== 'null') {
        return ['exists' => true, 'ok' => false, 'data' => null];
    }
    return ['exists' => true, 'ok' => true, 'data' => $data];
}

function lp_write_atomic(string $file, string $content): bool
{
    $dir = dirname($file);
    lp_mkdir($dir);
    $tmp = $dir . '/.' . basename($file) . '.' . bin2hex(random_bytes(6)) . '.tmp';
    $fp = @fopen($tmp, 'wb');
    if (!$fp) {
        return false;
    }
    @chmod($tmp, 0640);
    $written = fwrite($fp, $content);
    $ok = ($written === strlen($content)) && fflush($fp);
    fclose($fp);
    if (!$ok) {
        @unlink($tmp);
        return false;
    }
    if (!@rename($tmp, $file)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

function lp_json_encode($data): string
{
    $s = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    return $s === false ? 'null' : $s;
}

/** Ejecuta $fn con un bloqueo exclusivo por usuario y recurso. */
function lp_with_lock(string $dir, string $name, callable $fn)
{
    lp_mkdir($dir);
    $lock = @fopen($dir . '/.lock-' . preg_replace('/[^a-z0-9_-]/i', '', $name), 'c');
    if (!$lock) {
        return $fn();
    }
    flock($lock, LOCK_EX);
    try {
        return $fn();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/* ------------------------------------------------------------------ */
/* Salud del cron: última ejecución y error por módulo                 */
/* ------------------------------------------------------------------ */

function lp_cron_health_file(): string
{
    return lp_data_dir() . '/cron_health.json';
}

/** @return array<string,array{last_run:int,ok:bool,error:?string,ms:int}> */
function lp_cron_health_read(): array
{
    $r = lp_read_json_file(lp_cron_health_file());
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
}

function lp_cron_health_record(string $module, bool $ok, ?string $error, int $ms): void
{
    $dir = lp_data_dir();
    try {
        lp_with_lock($dir, 'cron-health', function () use ($dir, $module, $ok, $error, $ms) {
            $h = lp_cron_health_read();
            $h[$module] = [
                'last_run' => time(),
                'ok' => $ok,
                'error' => $error !== null ? mb_substr($error, 0, 300) : null,
                'ms' => $ms,
            ];
            lp_write_atomic(lp_cron_health_file(), lp_json_encode($h));
        });
    } catch (\Throwable $e) {
        error_log('[launchpad cron-health] ' . $e->getMessage());
    }
}

/**
 * Ejecuta un módulo del cron, anota cuándo corrió y si falló, y devuelve su resultado.
 * Una excepción en un módulo ya no impide que se ejecuten los demás.
 */
function lp_cron_step(string $module, callable $fn): array
{
    $t0 = microtime(true);
    try {
        $res = $fn();
        $res = is_array($res) ? $res : ['ok' => true, 'result' => $res];
        $ok = !array_key_exists('ok', $res) || (bool)$res['ok'];
        $err = $ok ? null : (isset($res['error']) ? (string)(is_scalar($res['error']) ? $res['error'] : 'error') : 'fallo sin detalle');
    } catch (\Throwable $e) {
        error_log('[launchpad cron:' . $module . '] ' . $e->getMessage());
        $res = ['ok' => false, 'error' => 'excepción (ver log del servidor)'];
        $ok = false;
        $err = $e->getMessage();
    }
    lp_cron_health_record($module, $ok, $err, (int)round((microtime(true) - $t0) * 1000));
    return $res;
}

/* ------------------------------------------------------------------ */
/* Cifrado de tokens OAuth en reposo (AES-256-GCM)                     */
/* ------------------------------------------------------------------ */

function lp_token_key(): string
{
    $c = lp_config();
    $k = (string)($c['token_key'] ?? $c['session_secret'] ?? '');
    if (strlen($k) < 32 || $k === 'secret') {
        throw new RuntimeException('token_key ausente o demasiado corto (mínimo 32 caracteres aleatorios).');
    }
    return hash('sha256', $k, true);
}

function lp_token_encode(array $tokens): string
{
    $key = lp_token_key();
    $iv = random_bytes(12);
    $tag = '';
    $ct = openssl_encrypt(lp_json_encode($tokens), 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
    if ($ct === false || strlen($tag) !== 16) {
        throw new RuntimeException('No se pudo cifrar el token.');
    }
    return lp_json_encode(['enc' => 'v1', 'data' => base64_encode($iv . $tag . $ct)]);
}

function lp_token_decode(string $raw): ?array
{
    $j = json_decode($raw, true);
    if (!is_array($j)) {
        return null;
    }
    if (!isset($j['enc'])) {
        return $j; // formato antiguo en claro: se re-cifra al guardar
    }
    if ($j['enc'] !== 'v1' || empty($j['data'])) {
        return null;
    }
    $bin = base64_decode((string)$j['data'], true);
    if ($bin === false || strlen($bin) < 29) {
        return null;
    }
    $iv = substr($bin, 0, 12);
    $tag = substr($bin, 12, 16);
    $ct = substr($bin, 28);
    $pt = openssl_decrypt($ct, 'aes-256-gcm', lp_token_key(), OPENSSL_RAW_DATA, $iv, $tag);
    if ($pt === false) {
        return null;
    }
    $t = json_decode($pt, true);
    return is_array($t) ? $t : null;
}

function lp_tokens_load(string $userDir): ?array
{
    $f = $userDir . '/tokens.json';
    if (!is_file($f)) {
        return null;
    }
    $raw = @file_get_contents($f);
    if ($raw === false) {
        return null;
    }
    try {
        return lp_token_decode($raw);
    } catch (Throwable $e) {
        error_log('[launchpad] tokens: ' . $e->getMessage());
        return null;
    }
}

function lp_tokens_save(string $userDir, array $tokens): bool
{
    try {
        $enc = lp_token_encode($tokens);
    } catch (Throwable $e) {
        error_log('[launchpad] tokens: ' . $e->getMessage());
        return false;
    }
    return lp_write_atomic($userDir . '/tokens.json', $enc);
}

/* ------------------------------------------------------------------ */
/* Validación y saneado de entrada                                     */
/* ------------------------------------------------------------------ */

/** Un mapa vacío debe serializarse como {} (no como []). */
function lp_as_map(array $a)
{
    return count($a) === 0 ? new stdClass() : $a;
}

function lp_clean_text($v, int $max = 200): string
{
    if (!is_scalar($v)) {
        return '';
    }
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', (string)$v);
    if ($s === null) {
        return '';
    }
    $s = trim($s);
    if (function_exists('mb_substr')) {
        return mb_substr($s, 0, $max, 'UTF-8');
    }
    return substr($s, 0, $max);
}

function lp_clean_id($v): string
{
    if (!is_string($v) && !is_int($v)) {
        return '';
    }
    $s = (string)$v;
    return preg_match('/^[\p{L}\p{N}_.:\-]{1,64}$/u', $s) ? $s : '';
}

/** Solo http(s). Devuelve null si no es seguro. */
function lp_safe_http_url($u, int $max = 2048): ?string
{
    if (!is_string($u)) {
        return null;
    }
    $u = str_replace(' ', '%20', trim($u));
    if ($u === '' || strlen($u) > $max) {
        return null;
    }
    if (preg_match('/[\x00-\x20\x7f"<>\\\\]/', $u)) {
        return null;
    }
    if (!preg_match('#^https?://[^/?\#]+#i', $u)) {
        return null;
    }
    $parts = @parse_url($u);
    if (!$parts || empty($parts['host'])) {
        return null;
    }
    return $u;
}

/** Imagen de icono: http(s), data:image raster o nuestro proxy de Drive. */
function lp_safe_img($u): string
{
    if (!is_string($u)) {
        return '';
    }
    $u = trim($u);
    if ($u === '' || strlen($u) > 3000000) {
        return '';
    }
    if (preg_match('#^data:image/(png|jpe?g|gif|webp|x-icon|vnd\.microsoft\.icon);base64,#i', $u, $m)) {
        $b64 = substr($u, strlen($m[0]));
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
        if ($b64 !== '' && strspn($b64, $alphabet) === strlen($b64)) {
            return $u;
        }
        return '';
    }
    if (preg_match('#^api/index\.php\?path=drive%2Fcontent&id=[A-Za-z0-9_-]{10,128}$#', $u)) {
        return $u;
    }
    $h = lp_safe_http_url($u, 2048);
    return $h === null ? '' : $h;
}

function lp_clean_link($l): ?array
{
    if (!is_array($l)) {
        return null;
    }
    $url = lp_safe_http_url($l['url'] ?? null);
    if ($url === null) {
        return null;
    }
    $id = lp_clean_id($l['id'] ?? '');
    if ($id === '') {
        $id = bin2hex(random_bytes(8));
    }
    $name = lp_clean_text($l['name'] ?? '', 120);
    $out = [
        'id' => $id,
        'name' => $name !== '' ? $name : $url,
        'url' => $url,
        'img' => lp_safe_img($l['img'] ?? ''),
    ];
    // Fecha de alta (ms): la usa la IA para saber desde cuándo existe un atajo
    $added = (int)($l['added'] ?? 0);
    if ($added > 0) {
        $out['added'] = $added;
    }
    return $out;
}

function lp_clean_link_list($list, int $max = 500): array
{
    $out = [];
    if (!is_array($list)) {
        return $out;
    }
    foreach ($list as $l) {
        $c = lp_clean_link($l);
        if ($c !== null) {
            $out[] = $c;
            if (count($out) >= $max) {
                break;
            }
        }
    }
    return $out;
}

/** links: { sectionId: [link,…] } */
function lp_clean_links($data)
{
    $out = [];
    if (!is_array($data)) {
        return lp_as_map($out);
    }
    $n = 0;
    foreach ($data as $cat => $list) {
        $id = lp_clean_id((string)$cat);
        if ($id === '') {
            continue;
        }
        $out[$id] = lp_clean_link_list($list);
        if (++$n >= 100) {
            break;
        }
    }
    return lp_as_map($out);
}

function lp_clean_sections($data): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    foreach ($data as $s) {
        if (!is_array($s)) {
            continue;
        }
        $id = lp_clean_id($s['id'] ?? '');
        if ($id === '') {
            continue;
        }
        $name = lp_clean_text($s['name'] ?? '', 80);
        $out[] = [
            'id' => $id,
            'name' => $name !== '' ? $name : $id,
            'order' => (int)($s['order'] ?? count($out)),
        ];
        if (count($out) >= 100) {
            break;
        }
    }
    return $out;
}

function lp_clean_icon_name($v, string $default = 'tab_group'): string
{
    $s = is_string($v) ? $v : '';
    return preg_match('/^[a-z0-9_]{1,40}$/', $s) ? $s : $default;
}

function lp_clean_groups($data): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    foreach ($data as $g) {
        if (!is_array($g)) {
            continue;
        }
        $id = lp_clean_id($g['id'] ?? '');
        if ($id === '') {
            $id = bin2hex(random_bytes(8));
        }
        $log = [];
        foreach (array_slice(is_array($g['openLog'] ?? null) ? $g['openLog'] : [], 0, 40) as $ts) {
            if (is_numeric($ts) && (int)$ts > 0) {
                $log[] = (int)$ts;
            }
        }
        $out[] = [
            'id' => $id,
            'name' => lp_clean_text($g['name'] ?? '', 80),
            'description' => lp_clean_text($g['description'] ?? '', 300),
            'icon' => lp_clean_icon_name($g['icon'] ?? ''),
            'links' => lp_clean_link_list($g['links'] ?? [], 100),
            'created' => (int)($g['created'] ?? 0),
            // Uso del grupo (lo emplea la IA para recomendar qué añadirle)
            'opens' => max(0, (int)($g['opens'] ?? 0)),
            'lastOpened' => max(0, (int)($g['lastOpened'] ?? 0)),
            'openLog' => $log,
        ];
        if (count($out) >= 200) {
            break;
        }
    }
    return $out;
}

function lp_clean_searches($data, int $max = 2000): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    foreach ($data as $h) {
        if (is_string($h)) {
            $q = lp_clean_text($h, 200);
            if ($q === '') {
                continue;
            }
            $out[] = ['q' => $q, 'ts' => 0];
        } elseif (is_array($h)) {
            $q = lp_clean_text($h['q'] ?? $h['query'] ?? $h['text'] ?? '', 200);
            if ($q === '') {
                continue;
            }
            $out[] = [
                'q' => $q,
                'ts' => max(0, (int)($h['ts'] ?? $h['timestamp'] ?? 0)),
            ];
        }
        if (count($out) >= $max) {
            break;
        }
    }
    return $out;
}

function lp_clean_history($data, int $max = PHP_INT_MAX): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    foreach ($data as $h) {
        if (!is_array($h)) {
            continue;
        }
        $url = lp_safe_http_url($h['url'] ?? null);
        if ($url === null) {
            continue;
        }
        $id = lp_clean_id($h['id'] ?? '');
        $out[] = [
            'id' => $id !== '' ? $id : bin2hex(random_bytes(8)),
            'name' => lp_clean_text($h['name'] ?? '', 120),
            'url' => $url,
            'img' => lp_safe_img($h['img'] ?? ''),
            'timestamp' => (int)($h['timestamp'] ?? 0),
        ];
        if (count($out) >= $max) {
            break;
        }
    }
    return $out;
}

/** usage: { url: {name,url,img,count,lastUsed} } — acotado a 500 entradas */
function lp_clean_usage($data, int $max = 500)
{
    $out = [];
    if (!is_array($data)) {
        return lp_as_map($out);
    }
    foreach ($data as $k => $u) {
        if (!is_array($u)) {
            continue;
        }
        $url = lp_safe_http_url($u['url'] ?? (is_string($k) ? $k : null));
        if ($url === null) {
            continue;
        }
        $out[$url] = [
            'name' => lp_clean_text($u['name'] ?? $url, 120),
            'url' => $url,
            'img' => lp_safe_img($u['img'] ?? ''),
            'count' => max(0, (int)($u['count'] ?? 0)),
            'lastUsed' => max(0, (int)($u['lastUsed'] ?? 0)),
        ];
    }
    if (count($out) > $max) {
        uasort($out, function ($a, $b) {
            return ($b['count'] <=> $a['count']) ?: ($b['lastUsed'] <=> $a['lastUsed']);
        });
        $out = array_slice($out, 0, $max, true);
    }
    return lp_as_map($out);
}


/* ------------------------------------------------------------------ */
/* Planificador (Reloj › Inicio): patrón semanal/quincenal/mensual + excepciones */
/* Estructura documentada en js/planner-engine.js                      */
/* ------------------------------------------------------------------ */

function lp_planner_date($s): ?string
{
    if (!is_string($s) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $s)) {
        return null;
    }
    $d = DateTime::createFromFormat('Y-m-d', $s);
    return ($d && $d->format('Y-m-d') === $s) ? $s : null;
}

function lp_planner_time($t, $def)
{
    if (is_string($t) && preg_match('/^([01]?\d|2[0-3]):([0-5]\d)$/', $t, $m)) {
        return sprintf('%02d:%s', (int)$m[1], $m[2]);
    }
    return $def;
}

function lp_planner_min(string $hhmm): int
{
    return ((int)substr($hhmm, 0, 2)) * 60 + (int)substr($hhmm, 3, 2);
}

function lp_planner_block($b): ?array
{
    if (!is_array($b)) {
        return null;
    }
    $type = (($b['type'] ?? '') === 'break') ? 'break' : 'action';
    $start = lp_planner_time($b['start'] ?? '', '09:00');
    $id = (isset($b['id']) && is_string($b['id']) && $b['id'] !== '') ? substr(preg_replace('/[^\w\-]/', '', $b['id']), 0, 40) : '';
    if ($id === '') {
        $id = 'p' . bin2hex(random_bytes(5));
    }
    $out = [
        'id' => $id,
        'type' => $type,
        'start' => $start,
        'title' => trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($b['title'] ?? '', 120))),
    ];
    if ($type === 'break') {
        $out['minutes'] = max(1, min(600, (int)round((float)($b['minutes'] ?? 15))));
    } else {
        $s = lp_planner_min($start);
        $end = lp_planner_time($b['end'] ?? '', null);
        if ($end === null || lp_planner_min($end) <= $s) {
            $m = min(1439, $s + 30);
            $end = sprintf('%02d:%02d', intdiv($m, 60), $m % 60);
        }
        $out['end'] = $end;
    }
    $rem = [];
    if (isset($b['remind']) && is_array($b['remind'])) {
        foreach ($b['remind'] as $r) {
            if (is_numeric($r)) {
                $r = (int)round((float)$r);
                if ($r >= 0 && $r <= 1440) {
                    $rem[$r] = $r;
                }
            }
        }
    }
    $rem = array_values($rem);
    sort($rem);
    $out['remind'] = array_slice($rem, 0, 4);
    return $out;
}

function lp_planner_blocks($list): array
{
    $out = [];
    if (is_array($list)) {
        foreach ($list as $b) {
            $c = lp_planner_block($b);
            if ($c !== null) {
                $out[] = $c;
            }
            if (count($out) >= 60) {
                break;
            }
        }
    }
    return $out;
}

function lp_planner_days($map, int $from, int $to): array
{
    $out = [];
    if (!is_array($map)) {
        return $out;
    }
    for ($i = $from; $i <= $to; $i++) {
        if (isset($map[(string)$i]) || isset($map[$i])) {
            $v = $map[(string)$i] ?? $map[$i];
            $blocks = lp_planner_blocks($v);
            if ($blocks) {
                $out[(string)$i] = $blocks;
            }
        }
    }
    return $out;
}

function lp_clean_planner($data): array
{
    $anchor = (is_array($data) ? lp_planner_date($data['anchor'] ?? '') : null) ?? date('Y-m-d');
    // el ancla se normaliza al lunes de su semana
    $dt = new DateTime($anchor);
    $dt->modify('-' . ((int)$dt->format('N') - 1) . ' days');
    $anchor = $dt->format('Y-m-d');
    $base = (is_array($data) && isset($data['base']) && is_array($data['base'])) ? $data['base'] : [];
    $mode = in_array($base['mode'] ?? '', ['week', 'fortnight'], true) ? $base['mode'] : 'week';
    $ex = [];
    $seen = [];
    if (is_array($data) && isset($data['exceptions']) && is_array($data['exceptions'])) {
        foreach ($data['exceptions'] as $e) {
            if (!is_array($e) || !in_array($e['scope'] ?? '', ['day', 'week', 'fortnight'], true)) {
                continue;
            }
            $scope = $e['scope'];
            $key = $e['key'] ?? '';
            if (lp_planner_date($key) === null) {
                continue;
            }
            if (isset($seen[$scope . '|' . $key])) {
                continue;
            }
            $seen[$scope . '|' . $key] = true;
            $off = !empty($e['off']);
            $wd = [];
            if ($scope !== 'day' && isset($e['weekdays']) && is_array($e['weekdays'])) {
                foreach ($e['weekdays'] as $w) {
                    $w = (int)$w;
                    if ($w >= 1 && $w <= 7) {
                        $wd[$w] = $w;
                    }
                }
            }
            $wd = array_values($wd);
            sort($wd);
            $id = (isset($e['id']) && is_string($e['id'])) ? substr(preg_replace('/[^\w\-]/', '', $e['id']), 0, 40) : '';
            $ex[] = [
                'id' => $id !== '' ? $id : 'p' . bin2hex(random_bytes(5)),
                'scope' => $scope,
                'key' => $key,
                'label' => trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($e['label'] ?? '', 40))),
                'off' => $off,
                'weekdays' => $wd,
                'blocks' => $off ? [] : lp_planner_blocks($e['blocks'] ?? []),
            ];
            if (count($ex) >= 500) {
                break;
            }
        }
    }
    $notify = (is_array($data) && isset($data['notify']) && is_array($data['notify'])) ? $data['notify'] : [];
    return [
        'v' => 1,
        'anchor' => $anchor,
        'base' => [
            'mode' => $mode,
            'week' => lp_as_map(lp_planner_days($base['week'] ?? [], 1, 7)),
            'fortnight' => lp_as_map(lp_planner_days($base['fortnight'] ?? [], 0, 13)),
        ],
        'exceptions' => $ex,
        // email: aviso por correo cuando Launchpad no está abierto (ver api/_notify.php)
        'notify' => ['browser' => !(array_key_exists('browser', $notify) && !$notify['browser']), 'email' => !empty($notify['email'])],
    ];
}

/** config: se conservan solo claves conocidas con tipos válidos */
function lp_clean_config($data): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    $bools = ['autoBackup', 'tutorialDone', 'showRecent', 'reduceMotion', 'aiRecommendations', 'hidePinned', 'hideMostUsed'];
    foreach ($bools as $k) {
        if (array_key_exists($k, $data)) {
            $out[$k] = (bool)$data[$k];
        }
    }
    // Reglas de tabla: enumerados [valores permitidos, valor por defecto] y enteros [mín, máx] (null = sin límite).
    // Solo se procesan las claves presentes en la entrada; el orden de salida es el de estas tablas.
    $enums = [
        'theme' => [['dark', 'light', 'system'], 'dark'],
        'language' => [['es', 'en', 'auto'], 'auto'],
        'density' => [['comfortable', 'compact'], 'comfortable'],
        'openLinksIn' => [['new', 'same'], 'new'],
        // Mantener sincronizado con SEARCH_ENGINES de app/js/util.js
        'searchEngine' => [['google', 'duckduckgo', 'bing', 'brave', 'ecosia', 'yahoo', 'perplexity'], 'google'],
    ];
    foreach ($enums as $k => $rule) {
        if (isset($data[$k])) {
            $out[$k] = in_array($data[$k], $rule[0], true) ? $data[$k] : $rule[1];
        }
    }
    $ints = [
        'maxHistory' => [1, 500],
        'aiRecommendationsLastRun' => [0, null],
        'defaultsVersion' => [null, null],
    ];
    foreach ($ints as $k => $rule) {
        if (isset($data[$k])) {
            $n = (int)$data[$k];
            if ($rule[0] !== null) {
                $n = max($rule[0], $n);
            }
            if ($rule[1] !== null) {
                $n = min($rule[1], $n);
            }
            $out[$k] = $n;
        }
    }
    if (isset($data['defaultSection'])) {
        $out['defaultSection'] = lp_clean_id((string)$data['defaultSection']);
    }
    if (isset($data['sidebarTabs']) && is_array($data['sidebarTabs'])) {
        $t = [];
        foreach (['home', 'groups', 'files', 'ai', 'stats', 'calculator', 'clock', 'news'] as $k) {
            if (array_key_exists($k, $data['sidebarTabs'])) {
                $t[$k] = (bool)$data['sidebarTabs'][$k];
            }
        }
        $out['sidebarTabs'] = lp_as_map($t);
    }
    if (isset($data['panel']) && is_array($data['panel']) && function_exists('lp_clean_panel')) {
        $out['panel'] = lp_as_map(lp_clean_panel($data['panel']));
    }
    if (isset($data['modes']) && is_array($data['modes']) && function_exists('lp_clean_modes')) {
        $out['modes'] = lp_clean_modes($data['modes']);
    }
    // Bloque F: apariencia (paleta, fondo)
    if (isset($data['appearance']) && is_array($data['appearance']) && function_exists('lp_clean_appearance')) {
        $out['appearance'] = lp_as_map(lp_clean_appearance($data['appearance']));
    }
    if (isset($data['newsPrefs']) && is_array($data['newsPrefs']) && function_exists('lp_news_clean_prefs')) {
        $out['newsPrefs'] = lp_as_map(lp_news_clean_prefs($data['newsPrefs']));
    }
    if (isset($data['alarms']) && is_array($data['alarms'])) {
        $out['alarms'] = lp_clean_alarms($data['alarms']);
    }
    if (isset($data['clockPrefs']) && is_array($data['clockPrefs'])) {
        $cp = $data['clockPrefs'];
        $vol = isset($cp['volume']) ? (int)$cp['volume'] : 80;
        $tz = '';
        if (isset($cp['timezone']) && is_string($cp['timezone']) && preg_match('/^[A-Za-z0-9_\/+-]{1,64}$/', $cp['timezone'])) {
            try {
                new DateTimeZone($cp['timezone']);
                $tz = $cp['timezone'];
            } catch (\Exception $e) {
                $tz = '';
            }
        }
        $out['clockPrefs'] = [
            'volume' => max(0, min(100, $vol)),
            'timerSound' => lp_clean_sound($cp['timerSound'] ?? ''),
            'timezone' => $tz,
        ];
    }
    if (isset($data['calc']) && is_array($data['calc'])) {
        $out['calc'] = lp_clean_calc($data['calc']);
    }
    if (isset($data['shortcuts']) && is_array($data['shortcuts'])) {
        $s = [];
        foreach ($data['shortcuts'] as $k => $v) {
            if (is_string($k) && preg_match('/^[A-Za-z]{1,20}$/', $k) && is_string($v) && strlen($v) <= 20) {
                $s[$k] = lp_clean_text($v, 20);
            }
        }
        $out['shortcuts'] = lp_as_map($s);
    }
    if (isset($data['folderIcons']) && is_array($data['folderIcons'])) {
        // Mapa { idCarpetaDrive: urlIcono }
        $f = [];
        foreach ($data['folderIcons'] as $fid => $img) {
            $fid = (string)$fid;
            if (!preg_match('/^[A-Za-z0-9_-]{10,128}$/', $fid)) {
                continue;
            }
            $clean = lp_safe_img($img);
            if ($clean === '' && is_string($img) && preg_match('/^[a-z0-9_]{1,40}$/', $img)) {
                $clean = $img; // nombre de icono (Material Symbols)
            }
            if ($clean !== '') {
                $f[$fid] = $clean;
            }
            if (count($f) >= 500) {
                break;
            }
        }
        $out['folderIcons'] = lp_as_map($f);
    }
    return $out;
}

/** Id de sonido de alarma (p. ej. "campana"); vacío si no es válido. */
function lp_clean_sound($v): string
{
    return (is_string($v) && preg_match('/^[a-z0-9_-]{1,24}$/', $v)) ? $v : '';
}

/** Estado de la calculadora: modo, unidad angular, memoria e historial (máx. 30). */
function lp_clean_calc($c): array
{
    $hist = [];
    if (isset($c['history']) && is_array($c['history'])) {
        foreach ($c['history'] as $e) {
            if (!is_array($e) || !isset($e['expr']) || !is_string($e['expr']) || !isset($e['value']) || !is_numeric($e['value'])) {
                continue;
            }
            $expr = preg_replace('/[^0-9a-zA-Zπ+\-−×÷^()%!.,; ]/u', '', $e['expr']);
            $val = (float)$e['value'];
            if ($expr === null || $expr === '' || !is_finite($val)) {
                continue;
            }
            $hist[] = [
                'expr' => function_exists('mb_substr') ? mb_substr($expr, 0, 300, 'UTF-8') : substr($expr, 0, 300),
                'value' => $val,
                'angle' => (($e['angle'] ?? '') === 'rad') ? 'rad' : 'deg',
            ];
            if (count($hist) >= 30) {
                break;
            }
        }
    }
    $mem = (isset($c['memory']) && is_numeric($c['memory'])) ? (float)$c['memory'] : 0.0;
    if (!is_finite($mem) || abs($mem) > 1e300) {
        $mem = 0.0;
    }
    return [
        'mode' => (($c['mode'] ?? '') === 'sci') ? 'sci' : 'basic',
        'angle' => (($c['angle'] ?? '') === 'rad') ? 'rad' : 'deg',
        'memory' => $mem,
        'history' => $hist,
    ];
}

/** Alarmas/recordatorios: HH:MM, días 0-6 o fecha YYYY-MM-DD, email opcional, máx. 50. */
function lp_clean_alarms($data): array
{
    $out = [];
    if (!is_array($data)) {
        return $out;
    }
    foreach ($data as $a) {
        if (!is_array($a)) {
            continue;
        }
        $time = $a['time'] ?? null;
        if (!is_string($time) || !preg_match('/^([01]?\d|2[0-3]):([0-5]\d)$/', $time, $m)) {
            continue;
        }
        $date = '';
        if (isset($a['date']) && is_string($a['date']) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $a['date'], $dm)) {
            $y = (int)$dm[1];
            $mo = (int)$dm[2];
            $d = (int)$dm[3];
            if (checkdate($mo, $d, $y)) {
                $date = sprintf('%04d-%02d-%02d', $y, $mo, $d);
            }
        }
        $days = [];
        if ($date === '' && isset($a['days']) && is_array($a['days'])) {
            foreach ($a['days'] as $d) {
                if (is_int($d) || (is_string($d) && ctype_digit($d))) {
                    $d = (int)$d;
                    if ($d >= 0 && $d <= 6) {
                        $days[$d] = $d;
                    }
                }
            }
        }
        $days = array_values($days);
        sort($days);
        $id = lp_clean_id($a['id'] ?? '');
        $oneShot = ($date !== '' || count($days) === 0);
        $emailHours = isset($a['emailHoursBefore']) ? (int)$a['emailHoursBefore'] : 0;
        if ($emailHours < 0) {
            $emailHours = 0;
        }
        if ($emailHours > 168) {
            $emailHours = 168;
        }
        $out[] = [
            'id' => $id !== '' ? $id : 'a' . bin2hex(random_bytes(4)),
            'time' => sprintf('%02d:%02d', (int)$m[1], (int)$m[2]),
            'label' => lp_clean_text($a['label'] ?? '', 60),
            'days' => $days,
            'date' => $date,
            'kind' => (($a['kind'] ?? '') === 'reminder') ? 'reminder' : 'alarm',
            'enabled' => !array_key_exists('enabled', $a) || (bool)$a['enabled'],
            'armedAt' => max(0, (int)($a['armedAt'] ?? 0)),
            'sound' => lp_clean_sound($a['sound'] ?? ''),
            'emailRemind' => $oneShot && !empty($a['emailRemind']),
            'emailHoursBefore' => $oneShot ? $emailHours : 0,
            'emailSentAt' => max(0, (int)($a['emailSentAt'] ?? 0)),
            'tz' => (isset($a['tz']) && is_string($a['tz']) && preg_match('/^[A-Za-z0-9_\/+-]{1,64}$/', $a['tz'])) ? $a['tz'] : '',
        ];
        if (count($out) >= 50) {
            break;
        }
    }
    return $out;
}

/** ID de Google Drive o 'root'. null si no es válido. */
function lp_drive_id($v): ?string
{
    if (!is_string($v)) {
        return null;
    }
    if ($v === 'root') {
        return 'root';
    }
    return preg_match('/^[A-Za-z0-9_-]{10,128}$/', $v) ? $v : null;
}

function lp_drive_page_token($v): ?string
{
    if (!is_string($v) || $v === '') {
        return null;
    }
    // Token opaco de Google (puede llevar `!`, `:`…): ASCII imprimible sin espacios; se reenvía siempre codificado.
    return preg_match('/^[\x21-\x7E]{1,2048}$/', $v) ? $v : null;
}

/** Nombre seguro para entradas de ZIP (sin separadores ni '.'/'..'). */
function lp_zip_segment(string $name): string
{
    $s = str_replace(['/', '\\'], '_', $name);
    $s = preg_replace('/[\x00-\x1F\x7F]/', '', $s);
    $s = trim((string)$s);
    if ($s === '' || $s === '.' || $s === '..') {
        return '_';
    }
    return $s;
}

/* ------------------------------------------------------------------ */
/* IP del cliente y límite de tasa (APCu si existe; si no, ficheros)   */
/* ------------------------------------------------------------------ */

/** ¿$ip pertenece a $cidr (IPv4/IPv6, "a.b.c.d" o "a.b.c.d/n")? */
function lp_ip_in_cidr(string $ip, string $cidr): bool
{
    $ipBin = @inet_pton($ip);
    if ($ipBin === false) {
        return false;
    }
    $cidr = trim($cidr);
    if (strpos($cidr, '/') === false) {
        $nb = @inet_pton($cidr);
        return $nb !== false && $nb === $ipBin;
    }
    list($net, $bits) = explode('/', $cidr, 2);
    $nb = @inet_pton(trim($net));
    if ($nb === false || strlen($nb) !== strlen($ipBin) || !ctype_digit($bits)) {
        return false;
    }
    $bits = (int)$bits;
    if ($bits > strlen($nb) * 8) {
        return false;
    }
    $bytes = intdiv($bits, 8);
    if ($bytes > 0 && substr($ipBin, 0, $bytes) !== substr($nb, 0, $bytes)) {
        return false;
    }
    $rem = $bits % 8;
    if ($rem === 0) {
        return true;
    }
    $mask = (0xFF << (8 - $rem)) & 0xFF;
    return (ord($ipBin[$bytes]) & $mask) === (ord($nb[$bytes]) & $mask);
}

function lp_ip_in_list(string $ip, array $list): bool
{
    foreach ($list as $c) {
        if (is_string($c) && $c !== '' && lp_ip_in_cidr($ip, $c)) {
            return true;
        }
    }
    return false;
}

/**
 * IP del cliente. Por defecto REMOTE_ADDR. Detrás de un proxy/CDN, define en config.php:
 *   'trusted_proxies'  => ['203.0.113.10', '10.0.0.0/8'],   // IPs/CIDR de TUS proxies
 *   'client_ip_header' => 'X-Forwarded-For',                // o 'CF-Connecting-IP', 'X-Real-IP'…
 * La cabecera solo se lee si la conexión llega desde un proxy de confianza (si no, cualquiera
 * podría falsear su IP para esquivar los límites).
 */
function lp_client_ip(): string
{
    static $ip = null;
    if ($ip !== null) {
        return $ip;
    }
    $remote = isset($_SERVER['REMOTE_ADDR']) ? (string)$_SERVER['REMOTE_ADDR'] : '';
    $ip = filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '0.0.0.0';
    $cfg = lp_config();
    $proxies = isset($cfg['trusted_proxies']) ? $cfg['trusted_proxies'] : [];
    if (is_string($proxies)) {
        $proxies = preg_split('/[\s,]+/', trim($proxies), -1, PREG_SPLIT_NO_EMPTY);
    }
    if (!is_array($proxies) || !$proxies || !lp_ip_in_list($ip, $proxies)) {
        return $ip;
    }
    $hdr = strtoupper(str_replace('-', '_', (string)(isset($cfg['client_ip_header']) ? $cfg['client_ip_header'] : 'X-Forwarded-For')));
    $raw = isset($_SERVER['HTTP_' . $hdr]) ? (string)$_SERVER['HTTP_' . $hdr] : '';
    if ($raw === '') {
        return $ip;
    }
    // De derecha a izquierda: el primer salto que no sea un proxy de confianza es el cliente.
    $parts = array_reverse(array_map('trim', explode(',', $raw)));
    $last = null;
    foreach ($parts as $p) {
        if (!filter_var($p, FILTER_VALIDATE_IP)) {
            break; // entrada manipulada: nos quedamos con lo último fiable
        }
        $last = $p;
        if (!lp_ip_in_list($p, $proxies)) {
            break;
        }
    }
    if ($last !== null) {
        $ip = $last;
    }
    return $ip;
}

function lp_apcu_ok(): bool
{
    static $ok = null;
    if ($ok === null) {
        $ok = function_exists('apcu_add') && function_exists('apcu_inc')
            && filter_var(ini_get('apc.enabled'), FILTER_VALIDATE_BOOLEAN)
            && (PHP_SAPI !== 'cli' || filter_var(ini_get('apc.enable_cli'), FILTER_VALIDATE_BOOLEAN));
    }
    return $ok;
}

/** true si se permite; false si se superó el límite (ventana fija por IP y cubo). */
function lp_rate_limit(string $bucket, int $limit, int $windowSec): bool
{
    $bucket = preg_replace('/[^a-z0-9_-]/i', '', $bucket);
    $key = hash('sha256', lp_client_ip());

    // 1) APCu: en memoria, sin ficheros ni bloqueos
    if (lp_apcu_ok()) {
        $k = 'lp_rl:' . $bucket . ':' . $key;
        @apcu_add($k, 0, max(1, $windowSec));
        $n = @apcu_inc($k);
        if ($n !== false && $n !== null) {
            return (int)$n <= $limit;
        }
    }

    // 2) Ficheros: un fichero por cubo y por 1/16 de las IP (reparte el flock; antes era uno solo)
    $dir = lp_data_dir() . '/ratelimit';
    lp_mkdir($dir, 0750);
    $file = $dir . '/' . $bucket . '.' . $key[0] . '.json';
    $now = time();
    $fp = @fopen($file, 'c+');
    if (!$fp) {
        return true; // fallar abierto: no bloquear al usuario por un fallo de disco
    }
    flock($fp, LOCK_EX);
    $raw = stream_get_contents($fp);
    $data = json_decode($raw ?: '{}', true);
    if (!is_array($data)) {
        $data = [];
    }
    // Poda de ventanas caducadas
    foreach ($data as $k => $v) {
        if (!is_array($v) || ($now - (int)($v[1] ?? 0)) > $windowSec) {
            unset($data[$k]);
        }
    }
    if (count($data) > 5000) {
        $data = [];
    }
    $entry = $data[$key] ?? [0, $now];
    $allowed = true;
    if ((int)$entry[0] >= $limit) {
        $allowed = false;
    } else {
        $entry[0] = (int)$entry[0] + 1;
    }
    $data[$key] = $entry;
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, lp_json_encode($data));
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    return $allowed;
}

/* ------------------------------------------------------------------ */
/* PKCE                                                                */
/* ------------------------------------------------------------------ */

function lp_b64url(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function lp_pkce_pair(): array
{
    $verifier = lp_b64url(random_bytes(48));
    return [$verifier, lp_b64url(hash('sha256', $verifier, true))];
}

/* ------------------------------------------------------------------ */
/* HTTP saliente y páginas de error de autenticación                   */
/* ------------------------------------------------------------------ */

/** Petición HTTP genérica. Devuelve [código, cuerpo|false]. */
function lp_http($method, $url, array $headers = [], $body = null, $timeout = 30, $contentType = null)
{
    $ch = curl_init($url);
    $h = $headers;
    if ($contentType !== null) {
        $h[] = 'Content-Type: ' . $contentType;
    }
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => $h,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_FOLLOWLOCATION => false,
    ]);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    }
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$code, $raw];
}

function lp_auth_page(int $code, string $title, string $msg): void
{
    http_response_code($code);
    header('Content-Type: text/html; charset=utf-8');
    header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    $t = htmlspecialchars($title, ENT_QUOTES, 'UTF-8');
    $m = htmlspecialchars($msg, ENT_QUOTES, 'UTF-8');
    $home = htmlspecialchars(dirname(rtrim(lp_app_url(), '/')) . '/', ENT_QUOTES, 'UTF-8');
    echo '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>' . $t . '</title></head><body style="font-family:system-ui;max-width:520px;margin:40px auto;padding:0 16px">'
        . '<h1>' . $t . '</h1><p>' . $m . '</p><p><a href="' . $home . '">Volver</a></p></body></html>';
    exit;
}

