<?php
/**
 * Launchpad — convertir, comprimir y reducir resolución de archivos de Drive.
 *
 * Flujo (por tandas, como los ZIP, para respetar los límites de tiempo del hosting):
 *   start  → valida y crea el trabajo en data/users/<id>/convjobs/<job>/
 *   tick   → download (tramos de 16 MB desde Drive) → process → upload (subida reanudable a Drive)
 *   status / cancel
 * El resultado es una COPIA en la misma carpeta de Drive; el original no se toca.
 *
 * Motores (se eligen solos según lo que haya instalado; ver lp_conv_caps()):
 *   gd        imágenes (PHP GD)                       _convert_img.php
 *   doc       txt/html/docx/odt → txt/html/docx/odt/pdf, sin programas externos   _convert_docs.php
 *   ffmpeg    audio y vídeo (y imágenes si no hay GD)
 *   soffice   documento → PDF con la máxima fidelidad (opcional)
 *   pdftext   PDF → txt/html/docx/odt (necesita pdftotext)
 *   pdfimg    PDF → png/jpg (pdftoppm o ghostscript)
 *   pdfcompress  qpdf (sin pérdida) o ghostscript
 *   zip       comprimir cualquier archivo en ZIP
 *   export    Google Docs/Sheets/Slides → docx/xlsx/pdf… (lo hace Drive)
 *
 * Seguridad: los NOMBRES de archivo del usuario nunca llegan a una línea de comandos; los programas
 * externos solo reciben rutas dentro del directorio del trabajo (id aleatorio), opciones de una lista
 * blanca y enteros. Todos los argumentos pasan por escapeshellarg().
 * Compatible con PHP 7.4+.
 */
if (defined('LP_CONV_LOADED')) {
    return;
}
define('LP_CONV_LOADED', true);

require_once __DIR__ . '/_convert_img.php';
require_once __DIR__ . '/_convert_docs.php';

define('LP_CONV_CHUNK', 16 * 1024 * 1024);       // tramo de descarga
define('LP_CONV_UP_CHUNK', 8 * 1024 * 1024);     // tramo de subida (múltiplo de 256 KiB)
define('LP_CONV_TICK_SECONDS', 12);
define('LP_CONV_JOB_TTL', 21600);                // 6 h
define('LP_CONV_DONE_TTL', 600);                 // terminado/fallido: 10 min
define('LP_CONV_MAX_JOBS_USER', 3);   // un lote usa 2; deja 1 libre para una conversión suelta
define('LP_CONV_PROC_TIMEOUT', 1500);            // 25 min por proceso externo

const LP_CONV_IMG = ['png', 'jpg', 'jpeg', 'ico', 'webp', 'bmp', 'gif'];
const LP_CONV_VID = ['mp4', 'mov', 'avi', 'webm', 'mkv'];
const LP_CONV_AUD = ['mp3', 'wav', 'm4a', 'ogg', 'flac'];
const LP_CONV_DOC = ['txt', 'html', 'docx', 'odt'];

/* ------------------------------------------------------------------ */
/* Tipos y límites                                                     */
/* ------------------------------------------------------------------ */

function lp_conv_ext_of(string $name, string $mime): string
{
    $native = [
        'application/vnd.google-apps.document' => 'gdoc',
        'application/vnd.google-apps.spreadsheet' => 'gsheet',
        'application/vnd.google-apps.presentation' => 'gslides',
    ];
    if (isset($native[$mime])) {
        return $native[$mime];
    }
    $e = strtolower((string)pathinfo($name, PATHINFO_EXTENSION));
    if ($e === 'htm') {
        $e = 'html';
    } elseif ($e === 'jpe') {
        $e = 'jpg';
    }
    if ($e !== '' && preg_match('/^[a-z0-9]{1,8}$/', $e)) {
        return $e;
    }
    $map = [
        'image/png' => 'png', 'image/jpeg' => 'jpg', 'image/gif' => 'gif', 'image/webp' => 'webp', 'image/bmp' => 'bmp',
        'image/x-icon' => 'ico', 'image/vnd.microsoft.icon' => 'ico', 'video/mp4' => 'mp4', 'video/quicktime' => 'mov',
        'video/x-msvideo' => 'avi', 'video/webm' => 'webm', 'audio/mpeg' => 'mp3', 'audio/wav' => 'wav', 'audio/x-wav' => 'wav',
        'audio/mp4' => 'm4a', 'application/pdf' => 'pdf', 'text/plain' => 'txt', 'text/html' => 'html',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' => 'docx',
        'application/vnd.oasis.opendocument.text' => 'odt',
    ];
    return $map[$mime] ?? '';
}

function lp_conv_kind(string $ext): string
{
    if (in_array($ext, LP_CONV_IMG, true)) {
        return 'image';
    }
    if (in_array($ext, LP_CONV_VID, true)) {
        return 'video';
    }
    if (in_array($ext, LP_CONV_AUD, true)) {
        return 'audio';
    }
    if (in_array($ext, LP_CONV_DOC, true)) {
        return 'doc';
    }
    if ($ext === 'pdf') {
        return 'pdf';
    }
    if ($ext === 'gdoc' || $ext === 'gsheet' || $ext === 'gslides') {
        return 'gdoc';
    }
    return 'other';
}

/** Tamaño máximo de origen por tipo, en bytes. Ajustable con conv_limits_mb en la configuración. */
function lp_conv_limit_bytes(string $kind): int
{
    $defaults = ['image' => 40, 'doc' => 30, 'pdf' => 60, 'audio' => 150, 'video' => 400, 'other' => 100, 'gdoc' => 10];
    $c = lp_config();
    $mb = $defaults[$kind] ?? 50;
    if (isset($c['conv_limits_mb'][$kind]) && is_numeric($c['conv_limits_mb'][$kind])) {
        $mb = max(1, (int)$c['conv_limits_mb'][$kind]);
    }
    return $mb * 1048576;
}

function lp_conv_mime(string $ext): string
{
    static $m = [
        'png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp',
        'bmp' => 'image/bmp', 'ico' => 'image/vnd.microsoft.icon', 'mp4' => 'video/mp4', 'mov' => 'video/quicktime',
        'avi' => 'video/x-msvideo', 'webm' => 'video/webm', 'mkv' => 'video/x-matroska', 'mp3' => 'audio/mpeg',
        'wav' => 'audio/wav', 'm4a' => 'audio/mp4', 'ogg' => 'audio/ogg', 'flac' => 'audio/flac', 'pdf' => 'application/pdf',
        'txt' => 'text/plain', 'html' => 'text/html', 'csv' => 'text/csv', 'zip' => 'application/zip',
        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'odt' => 'application/vnd.oasis.opendocument.text',
        'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'pptx' => 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ];
    return $m[$ext] ?? 'application/octet-stream';
}

function lp_conv_same_family(string $a, string $b): bool
{
    return ($a === 'jpeg' ? 'jpg' : $a) === ($b === 'jpeg' ? 'jpg' : $b);
}

/* ------------------------------------------------------------------ */
/* Herramientas disponibles                                            */
/* ------------------------------------------------------------------ */

function lp_conv_exec_ok(): bool
{
    static $ok = null;
    if ($ok !== null) {
        return $ok;
    }
    $dis = array_map('trim', explode(',', strtolower((string)ini_get('disable_functions'))));
    $ok = function_exists('proc_open') && !in_array('proc_open', $dis, true) && @is_executable('/bin/sh');
    return $ok;
}

/** Busca un ejecutable: configuración (conv_bin), private/bin/, PATH y rutas habituales. */
function lp_conv_find_bin(string $name): ?string
{
    static $cache = [];
    if (array_key_exists($name, $cache)) {
        return $cache[$name];
    }
    $cands = [];
    $cfg = lp_config();
    if (!empty($cfg['conv_bin'][$name]) && is_string($cfg['conv_bin'][$name])) {
        $cands[] = $cfg['conv_bin'][$name];
    }
    $priv = lp_private_dir();
    if ($priv !== null) {
        $cands[] = $priv . '/bin/' . $name; // p. ej. un ffmpeg estático subido por el administrador
    }
    foreach (explode(PATH_SEPARATOR, (string)getenv('PATH')) as $d) {
        if ($d !== '') {
            $cands[] = rtrim($d, '/') . '/' . $name;
        }
    }
    foreach (['/usr/local/bin', '/usr/bin', '/bin', '/opt/bin'] as $d) {
        $cands[] = $d . '/' . $name;
    }
    foreach ($cands as $c) {
        if (@is_file($c) && @is_executable($c)) {
            return $cache[$name] = $c;
        }
    }
    return $cache[$name] = null;
}

/** Ejecuta un programa corto y devuelve su salida estándar (o null). */
function lp_conv_run_capture(array $argv, int $timeout): ?string
{
    $p = @proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
    if (!is_resource($p)) {
        return null;
    }
    stream_set_blocking($pipes[1], false);
    $out = '';
    $t0 = microtime(true);
    while (true) {
        $chunk = fread($pipes[1], 65536);
        if ($chunk !== false && $chunk !== '') {
            $out .= $chunk;
        }
        $st = proc_get_status($p);
        if (!$st['running']) {
            $out .= (string)stream_get_contents($pipes[1]);
            break;
        }
        if (microtime(true) - $t0 > $timeout) {
            proc_terminate($p, 9);
            break;
        }
        usleep(20000);
    }
    fclose($pipes[1]);
    proc_close($p);
    return $out;
}

/** Codificadores de ffmpeg (se cachean en data/convcaps.json: cambia solo si cambia el binario). */
function lp_conv_ffmpeg_encoders(string $bin): array
{
    $file = lp_data_dir() . '/convcaps.json';
    $mt = (int)@filemtime($bin);
    $r = lp_read_json_file($file);
    if ($r['ok'] && is_array($r['data']) && ($r['data']['bin'] ?? '') === $bin && (int)($r['data']['mtime'] ?? -1) === $mt
        && (time() - (int)($r['data']['ts'] ?? 0)) < 86400 * 7) {
        return array_fill_keys((array)($r['data']['enc'] ?? []), true);
    }
    $out = lp_conv_run_capture([$bin, '-hide_banner', '-encoders'], 8);
    $enc = [];
    if (is_string($out) && preg_match_all('/^\s*[VAS][A-Z.]{5}\s+(\S+)/m', $out, $m)) {
        $enc = array_values(array_unique($m[1]));
    }
    if ($enc) {
        lp_write_atomic($file, lp_json_encode(['bin' => $bin, 'mtime' => $mt, 'ts' => time(), 'enc' => $enc]));
    }
    return array_fill_keys($enc, true);
}

function lp_conv_caps(): array
{
    static $caps = null;
    if ($caps !== null) {
        return $caps;
    }
    $exec = lp_conv_exec_ok();
    $caps = [
        'exec' => $exec,
        'gd' => lp_cimg_gd_ok(),
        'zip' => class_exists('ZipArchive'),
        'dom' => class_exists('DOMDocument'),
        'ffmpeg' => $exec ? lp_conv_find_bin('ffmpeg') : null,
        'soffice' => $exec ? (lp_conv_find_bin('soffice') ?: lp_conv_find_bin('libreoffice')) : null,
        'pdftotext' => $exec ? lp_conv_find_bin('pdftotext') : null,
        'pdftoppm' => $exec ? lp_conv_find_bin('pdftoppm') : null,
        'gs' => $exec ? lp_conv_find_bin('gs') : null,
        'qpdf' => $exec ? lp_conv_find_bin('qpdf') : null,
        'encoders' => [],
    ];
    if ($caps['ffmpeg']) {
        $caps['encoders'] = lp_conv_ffmpeg_encoders($caps['ffmpeg']);
    }
    return $caps;
}

/** ¿Tiene ffmpeg este codificador? Si no se pudo averiguar la lista, se asume que sí. */
function lp_conv_has_enc(array $caps, string $name): bool
{
    return !$caps['encoders'] || !empty($caps['encoders'][$name]);
}

/**
 * Qué se puede hacer con cada extensión en ESTE servidor.
 * @return array<string,array{kind:string,convert:string[],compress:?string,resize:?string}>
 */
function lp_conv_formats(): array
{
    static $f = null;
    if ($f !== null) {
        return $f;
    }
    $c = lp_conv_caps();
    $gd = $c['gd'];
    $ff = (bool)$c['ffmpeg'];
    $zip = $c['zip'];
    $f = [];

    // Imágenes
    foreach (LP_CONV_IMG as $e) {
        $conv = [];
        $comp = null;
        $res = null;
        if ($gd && lp_cimg_can_decode($e)) {
            foreach (['png', 'jpg', 'webp', 'bmp', 'gif', 'ico'] as $t) {
                if (lp_cimg_can_encode($t) && !lp_conv_same_family($e, $t)) {
                    $conv[] = $t;
                }
            }
            if (function_exists('imagejpeg')) {
                $conv[] = 'pdf';
            }
            if (in_array($e, ['png', 'jpg', 'jpeg', 'webp'], true) && lp_cimg_can_encode($e)) {
                $comp = 'image';
            }
            if ($e !== 'ico' && lp_cimg_can_encode($e)) {
                $res = 'image';
            }
        } elseif ($ff) {
            foreach (['png', 'jpg', 'webp', 'bmp', 'gif'] as $t) {
                if (!lp_conv_same_family($e, $t)) {
                    $conv[] = $t;
                }
            }
        }
        if ($comp === null && $zip) {
            $comp = 'zip';
        }
        $f[$e] = ['kind' => 'image', 'convert' => $conv, 'compress' => $comp, 'resize' => $res];
    }

    // Vídeo
    foreach (LP_CONV_VID as $e) {
        $conv = [];
        if ($ff) {
            foreach (['mp4', 'mov', 'avi', 'webm'] as $t) {
                if ($t !== $e) {
                    $conv[] = $t;
                }
            }
            $conv = array_merge($conv, ['mp3', 'wav', 'm4a', 'gif']);
        }
        $f[$e] = ['kind' => 'video', 'convert' => $conv, 'compress' => $ff ? 'video' : ($zip ? 'zip' : null), 'resize' => $ff ? 'video' : null];
    }

    // Audio
    foreach (LP_CONV_AUD as $e) {
        $conv = [];
        if ($ff) {
            foreach (LP_CONV_AUD as $t) {
                if ($t !== $e) {
                    $conv[] = $t;
                }
            }
        }
        $comp = $zip ? 'zip' : null;
        if ($ff && $e !== 'wav') {
            $comp = 'audio';
        }
        // «Reducir» en audio = bajar los kbps (solo formatos con pérdida)
        $f[$e] = ['kind' => 'audio', 'convert' => $conv, 'compress' => $comp, 'resize' => ($ff && in_array($e, ['mp3', 'm4a', 'ogg'], true)) ? 'audio' : null];
    }

    // Documentos
    $docOut = ['txt', 'html', 'docx', 'odt', 'pdf'];
    foreach (LP_CONV_DOC as $e) {
        $conv = [];
        foreach ($docOut as $t) {
            if ($t === $e) {
                continue;
            }
            if (($t === 'docx' || $t === 'odt' || $e === 'docx' || $e === 'odt') && !$zip) {
                continue;
            }
            if (($e === 'html' || $e === 'docx' || $e === 'odt') && !$c['dom']) {
                continue;
            }
            $conv[] = $t;
        }
        // Documento → imagen (primera página): PDF propio + pdftoppm/ghostscript
        $canRead = $e === 'txt' || ($c['dom'] && ($e === 'html' || $zip));
        if ($canRead && ($c['pdftoppm'] || $c['gs'])) {
            $conv[] = 'png';
            $conv[] = 'jpg';
        }
        $f[$e] = ['kind' => 'doc', 'convert' => $conv, 'compress' => $zip ? 'zip' : null, 'resize' => null];
    }

    // PDF
    $conv = [];
    if ($c['pdftotext']) {
        $conv[] = 'txt';
        $conv[] = 'html';
        if ($zip) {
            $conv[] = 'docx';
            $conv[] = 'odt';
        }
    }
    if ($c['pdftoppm'] || $c['gs']) {
        $conv[] = 'png';
        $conv[] = 'jpg';
    }
    $f['pdf'] = [
        'kind' => 'pdf', 'convert' => $conv,
        'compress' => ($c['qpdf'] || $c['gs']) ? 'pdf' : ($zip ? 'zip' : null), 'resize' => null,
    ];

    // Archivos de Google (los convierte Drive)
    $f['gdoc'] = ['kind' => 'gdoc', 'convert' => ['docx', 'odt', 'pdf', 'txt', 'html'], 'compress' => null, 'resize' => null];
    $f['gsheet'] = ['kind' => 'gdoc', 'convert' => ['xlsx', 'pdf', 'csv'], 'compress' => null, 'resize' => null];
    $f['gslides'] = ['kind' => 'gdoc', 'convert' => ['pptx', 'pdf'], 'compress' => null, 'resize' => null];
    return $f;
}

function lp_conv_caps_public(): array
{
    $c = lp_conv_caps();
    $limits = [];
    foreach (['image', 'doc', 'pdf', 'audio', 'video', 'other'] as $k) {
        $limits[$k] = (int)(lp_conv_limit_bytes($k) / 1048576);
    }
    return [
        'ok' => true,
        'caps' => [
            'exec' => $c['exec'], 'gd' => $c['gd'], 'zip' => $c['zip'], 'dom' => $c['dom'],
            'ffmpeg' => (bool)$c['ffmpeg'], 'soffice' => (bool)$c['soffice'], 'pdftotext' => (bool)$c['pdftotext'],
            'pdftoppm' => (bool)$c['pdftoppm'], 'gs' => (bool)$c['gs'], 'qpdf' => (bool)$c['qpdf'],
        ],
        'formats' => lp_conv_formats(),
        'limitsMb' => $limits,
    ];
}

function lp_conv_export_mime(string $src, string $to): ?string
{
    $m = [
        'gdoc' => [
            'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'odt' => 'application/vnd.oasis.opendocument.text', 'pdf' => 'application/pdf',
            'txt' => 'text/plain', 'html' => 'text/html',
        ],
        'gsheet' => [
            'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'pdf' => 'application/pdf', 'csv' => 'text/csv',
        ],
        'gslides' => [
            'pptx' => 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pdf' => 'application/pdf',
        ],
    ];
    return $m[$src][$to] ?? null;
}

/* ------------------------------------------------------------------ */
/* HTTP con cabeceras de respuesta, subida reanudable a Drive          */
/* ------------------------------------------------------------------ */

/** @return array{0:int,1:array<string,string>,2:string} [código, cabeceras en minúsculas, cuerpo] */
function lp_conv_curl(string $method, string $url, array $headers, $body, int $timeout): array
{
    $hdr = [];
    $ch = curl_init($url);
    $opts = [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$hdr) {
            $p = strpos($line, ':');
            if ($p !== false) {
                $hdr[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
            }
            return strlen($line);
        },
    ];
    if ($body !== null) {
        $opts[CURLOPT_POSTFIELDS] = $body;
    }
    curl_setopt_array($ch, $opts);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$code, $hdr, $raw === false ? '' : (string)$raw];
}

function lp_drive_resumable_init(string $token, string $name, string $mime, string $parent, int $total, int &$code, string &$body): ?string
{
    $meta = json_encode(['name' => $name, 'parents' => [$parent]]);
    list($code, $hdr, $body) = lp_conv_curl(
        'POST',
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=' . rawurlencode('id,name,mimeType,size,modifiedTime'),
        ['Authorization: Bearer ' . $token, 'Content-Type: application/json; charset=UTF-8', 'X-Upload-Content-Type: ' . $mime, 'X-Upload-Content-Length: ' . $total, 'Expect:'],
        $meta,
        30
    );
    if ($code >= 200 && $code < 300 && !empty($hdr['location'])) {
        return $hdr['location'];
    }
    return null;
}

function lp_drive_range_sent(array $hdr): int
{
    if (isset($hdr['range']) && preg_match('/bytes=0-(\d+)/', $hdr['range'], $m)) {
        return (int)$m[1] + 1;
    }
    return 0;
}

/** Envía UN tramo. Devuelve 'more' | 'done' | 'retry' | 'fail'. */
function lp_drive_resumable_chunk(string $token, string $url, $fp, int $total, int &$sent, ?array &$file, int &$code, string &$body): string
{
    $len = min(LP_CONV_UP_CHUNK, $total - $sent);
    if ($len <= 0) {
        return 'fail';
    }
    fseek($fp, $sent);
    $data = fread($fp, $len);
    if ($data === false || strlen($data) !== $len) {
        return 'fail';
    }
    list($code, $hdr, $body) = lp_conv_curl('PUT', $url, [
        'Authorization: Bearer ' . $token,
        'Content-Range: bytes ' . $sent . '-' . ($sent + $len - 1) . '/' . $total,
        'Content-Type: application/octet-stream', 'Expect:',
    ], $data, 180);
    unset($data);
    if ($code === 200 || $code === 201) {
        $file = json_decode($body, true);
        return (is_array($file) && !empty($file['id'])) ? 'done' : 'fail';
    }
    if ($code === 308) {
        $sent = lp_drive_range_sent($hdr);
        return 'more';
    }
    if ($code === 0 || $code === 429 || $code >= 500) {
        return 'retry';
    }
    return 'fail';
}

/** Pregunta a Drive cuántos bytes lleva recibidos (tras un corte de red). */
function lp_drive_resumable_status(string $token, string $url, int $total, int &$sent, ?array &$file): bool
{
    list($code, $hdr, $body) = lp_conv_curl('PUT', $url, [
        'Authorization: Bearer ' . $token, 'Content-Range: bytes */' . $total, 'Content-Length: 0', 'Expect:',
    ], '', 30);
    if ($code === 308) {
        $sent = lp_drive_range_sent($hdr);
        return true;
    }
    if ($code === 200 || $code === 201) {
        $file = json_decode($body, true);
        $sent = $total;
        return is_array($file);
    }
    return false;
}

/**
 * Sube un fichero local a Drive en streaming (tramos de 8 MB, sin cargarlo entero en memoria).
 * Sustituye al multipart anterior, que mantenía el archivo ~3 veces en RAM.
 * @return array|null metadatos del archivo creado, o null si falló
 */
function lp_drive_upload_file(string $userDir, string $path, string $name, string $mime, string $parent): ?array
{
    $total = (int)@filesize($path);
    if ($total === 0) {
        list($c, $r) = driveCall($userDir, 'POST', 'https://www.googleapis.com/drive/v3/files?fields=' . rawurlencode('id,name,mimeType'), [
            'name' => $name, 'parents' => [$parent], 'mimeType' => $mime,
        ]);
        $j = $c < 400 ? json_decode((string)$r, true) : null;
        return is_array($j) && !empty($j['id']) ? $j : null;
    }
    $token = getValidAccessToken($userDir);
    if (!$token) {
        return null;
    }
    $code = 0;
    $body = '';
    $url = lp_drive_resumable_init($token, $name, $mime, $parent, $total, $code, $body);
    if (!$url && $code === 401) {
        $token = refreshAccessToken($userDir);
        $url = $token ? lp_drive_resumable_init($token, $name, $mime, $parent, $total, $code, $body) : null;
    }
    if (!$url) {
        return null;
    }
    $fp = @fopen($path, 'rb');
    if (!$fp) {
        return null;
    }
    $sent = 0;
    $file = null;
    $tries = 0;
    $guard = (int)ceil($total / LP_CONV_UP_CHUNK) * 3 + 8;
    while ($sent < $total && $guard-- > 0) {
        $r = lp_drive_resumable_chunk($token, $url, $fp, $total, $sent, $file, $code, $body);
        if ($r === 'done') {
            break;
        }
        if ($r === 'more') {
            $tries = 0;
            continue;
        }
        if ($r === 'retry' && ++$tries <= 3) {
            usleep(500000 * $tries);
            lp_drive_resumable_status($token, $url, $total, $sent, $file);
            if (is_array($file) && !empty($file['id'])) {
                break;
            }
            continue;
        }
        fclose($fp);
        return null;
    }
    fclose($fp);
    return is_array($file) && !empty($file['id']) ? $file : null;
}

/* ------------------------------------------------------------------ */
/* Trabajos: almacenamiento                                            */
/* ------------------------------------------------------------------ */

function lp_conv_valid_id($id): bool
{
    return is_string($id) && preg_match('/^[a-f0-9]{32}$/', $id) === 1;
}

function lp_conv_dir(string $userDir, string $id): string
{
    return $userDir . '/convjobs/' . $id;
}

function lp_conv_load(string $userDir, string $id): ?array
{
    $r = lp_read_json_file(lp_conv_dir($userDir, $id) . '/job.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : null;
}

function lp_conv_save(string $dir, array $job): void
{
    $job['updated'] = time();
    if (!lp_write_atomic($dir . '/job.json', lp_json_encode($job))) {
        throw new RuntimeException('No se pudo guardar el estado de la conversión');
    }
}

/** Borra todo menos job.json (y los .lock-*): libera disco e inodos en cuanto termina el trabajo. */
function lp_conv_wipe(string $dir): void
{
    foreach (scandir($dir) ?: [] as $f) {
        if ($f === '.' || $f === '..' || $f === 'job.json' || strncmp($f, '.lock-', 6) === 0) {
            continue;
        }
        $p = $dir . '/' . $f;
        if (is_dir($p) && !is_link($p)) {
            lp_rrmdir($p);
        } else {
            @unlink($p);
        }
    }
}

function lp_conv_fail(array &$job, string $dir, string $msg, string $code = 'conv_failed'): void
{
    lp_conv_kill($dir);
    $job['phase'] = 'error';
    $job['error'] = $msg;
    $job['code'] = $code;
    $job['proc'] = null;
    if (is_dir($dir)) {
        lp_conv_wipe($dir);
    }
}

/** Borra trabajos caducados/terminados de un usuario. Devuelve cuántos eliminó. */
function lp_conv_cleanup_user(string $userDir): int
{
    $base = $userDir . '/convjobs';
    if (!is_dir($base)) {
        return 0;
    }
    $removed = 0;
    foreach (scandir($base) ?: [] as $id) {
        if (!lp_conv_valid_id($id)) {
            continue;
        }
        $dir = $base . '/' . $id;
        $m = @filemtime($dir . '/job.json');
        $age = $m === false ? PHP_INT_MAX : time() - $m;
        $job = $age <= LP_CONV_JOB_TTL ? lp_conv_load($userDir, $id) : null;
        $final = $job !== null && in_array($job['phase'] ?? '', ['done', 'error'], true);
        if ($job === null || ($final && $age > LP_CONV_DONE_TTL)) {
            lp_conv_kill($dir);
            lp_rrmdir($dir);
            $removed++;
        }
    }
    return $removed;
}

function lp_conv_active_count(string $userDir): int
{
    $base = $userDir . '/convjobs';
    $n = 0;
    if (!is_dir($base)) {
        return 0;
    }
    foreach (scandir($base) ?: [] as $id) {
        if (!lp_conv_valid_id($id)) {
            continue;
        }
        $job = lp_conv_load($userDir, $id);
        if ($job !== null && in_array($job['phase'] ?? '', ['download', 'process', 'upload'], true)) {
            $n++;
        }
    }
    return $n;
}

/** Procesos externos en marcha en todo el servidor (para no saturar un hosting compartido). */
function lp_conv_running_global(): int
{
    $n = 0;
    $users = lp_users_dir();
    foreach (scandir($users) ?: [] as $u) {
        if ($u === '.' || $u === '..') {
            continue;
        }
        $base = $users . '/' . $u . '/convjobs';
        if (!is_dir($base)) {
            continue;
        }
        foreach (scandir($base) ?: [] as $id) {
            if (!lp_conv_valid_id($id)) {
                continue;
            }
            $st = @filemtime($base . '/' . $id . '/proc.start');
            if ($st !== false && !is_file($base . '/' . $id . '/proc.done') && (time() - $st) < LP_CONV_PROC_TIMEOUT + 60) {
                $n++;
            }
        }
    }
    return $n;
}

function lp_conv_max_parallel(): int
{
    $c = lp_config();
    return isset($c['conv_max_parallel']) ? max(1, min(8, (int)$c['conv_max_parallel'])) : 2;
}

/* ------------------------------------------------------------------ */
/* Procesos externos desacoplados de la petición                       */
/* ------------------------------------------------------------------ */

/**
 * Lanza $argv en segundo plano (nice 15) y vuelve enseguida. Deja en el directorio del trabajo:
 * proc.start (marca), proc.pid (pid real del programa), proc.log (stdout+stderr) y proc.done (código de salida).
 */
function lp_conv_spawn(array $argv, string $dir, array $env = []): bool
{
    if (!lp_conv_exec_ok()) {
        return false;
    }
    $cmd = '';
    foreach ($argv as $a) {
        $cmd .= ' ' . escapeshellarg((string)$a);
    }
    $envs = '';
    foreach ($env as $k => $v) {
        if (preg_match('/^[A-Z_][A-Z0-9_]*$/', (string)$k)) {
            $envs .= $k . '=' . escapeshellarg((string)$v) . ' ';
        }
    }
    $nice = lp_conv_find_bin('nice');
    $pre = $nice ? escapeshellarg($nice) . ' -n 15 ' : '';
    $log = escapeshellarg($dir . '/proc.log');
    $pid = escapeshellarg($dir . '/proc.pid');
    $done = escapeshellarg($dir . '/proc.done');
    $inner = $envs . $pre . ltrim($cmd) . ' > ' . $log . ' 2>&1 < /dev/null & echo $! > ' . $pid . '; wait $!; echo $? > ' . $done;
    $sh = 'cd ' . escapeshellarg($dir) . ' && ( ' . $inner . ' ) > /dev/null 2>&1 &';
    @file_put_contents($dir . '/proc.start', (string)time());
    $p = @proc_open(['/bin/sh', '-c', $sh], [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
    if (!is_resource($p)) {
        return false;
    }
    proc_close($p); // el sh termina al instante: el trabajo sigue en segundo plano
    return true;
}

/** El pid existe y es nuestro (su línea de comandos contiene el id del trabajo). */
function lp_conv_pid_is_ours(int $pid, string $dir): bool
{
    $cl = @file_get_contents('/proc/' . $pid . '/cmdline');
    return $cl !== false && strpos($cl, basename($dir)) !== false;
}

function lp_conv_pid_alive(int $pid, string $dir): bool
{
    if (!is_dir('/proc')) {
        return true; // sin /proc no se puede saber: se confía en proc.done y en el tiempo máximo
    }
    return lp_conv_pid_is_ours($pid, $dir);
}

function lp_conv_kill(string $dir): void
{
    $pid = (int)trim((string)@file_get_contents($dir . '/proc.pid'));
    if ($pid > 1 && lp_conv_pid_is_ours($pid, $dir) && function_exists('posix_kill')) {
        @posix_kill($pid, 15);
    }
}

function lp_conv_explain_log(string $dir, int $code = 0): string
{
    $size = (int)@filesize($dir . '/proc.log');
    $log = (string)@file_get_contents($dir . '/proc.log', false, null, max(0, $size - 4096));
    $low = strtolower($log);
    $lines = array_values(array_filter(array_map('trim', explode("\n", $log)), function ($l) {
        return $l !== '';
    }));
    $last = $lines ? str_replace($dir, '', (string)end($lines)) : '';
    $last = function_exists('mb_substr') ? mb_substr($last, 0, 160, 'UTF-8') : substr($last, 0, 160);
    $detail = $last !== '' ? ' [' . $last . ']' : '';
    $codeTxt = $code !== 0 ? ' (código ' . $code . ')' : '';

    // El hosting no deja a ffmpeg usar hilos/memoria (límites de la cuenta)
    foreach (['resource temporarily unavailable', 'cannot allocate memory', 'pthread_create', 'out of memory', 'failed to allocate', 'cannot start thread', 'error creating thread'] as $needle) {
        if (strpos($low, $needle) !== false) {
            return 'El hosting no dejó a ffmpeg usar los recursos necesarios (memoria o hilos)' . $codeTxt . '. Prueba con un archivo más corto o más pequeño.' . $detail;
        }
    }
    // Señales de «proceso matado» (137 = SIGKILL, 143 = SIGTERM, 139 = fallo de segmento, 134 = abort)
    if (in_array($code, [137, 143, 139, 134, 132], true)) {
        return 'El hosting detuvo ffmpeg' . $codeTxt . ': casi seguro es el límite de memoria o de CPU de tu plan. Prueba con un archivo más corto o más pequeño.' . $detail;
    }
    $map = [
        'does not contain any stream' => 'El archivo no tiene la pista necesaria (por ejemplo, un vídeo sin audio).',
        'matches no streams' => 'El archivo no tiene la pista necesaria (por ejemplo, un vídeo sin audio).',
        'invalid data found' => 'El archivo está dañado o su formato no se reconoce.',
        'moov atom not found' => 'El vídeo está incompleto o dañado (falta su índice).',
        'unknown encoder' => 'El ffmpeg del servidor no incluye el codificador necesario.',
        'encoder not found' => 'El ffmpeg del servidor no incluye el codificador necesario.',
        'no space left' => 'No hay espacio en disco en el servidor.',
    ];
    foreach ($map as $needle => $msg) {
        if (strpos($low, $needle) !== false) {
            return $msg . $detail;
        }
    }
    if (strpos($low, 'incorrect password') !== false) {
        return 'El PDF está protegido con contraseña.';
    }
    if ($last !== '') {
        return 'Error de conversión' . $codeTxt . ': ' . $last;
    }
    return 'La conversión falló' . $codeTxt . ' sin ningún mensaje de ffmpeg: suele indicar que el hosting cortó el proceso (memoria o CPU).';
}

/* ------------------------------------------------------------------ */
/* Nombre del resultado y creación del trabajo                         */
/* ------------------------------------------------------------------ */

function lp_conv_safe_name(string $s): string
{
    $s = str_replace(['/', '\\'], '_', $s);
    $s = lp_clean_text($s, 200);
    return $s === '' ? 'archivo' : $s;
}

function lp_conv_out_name(string $srcName, string $srcExt, string $op, string $to, array $opts, string $method, string $lang, bool $keepName = false): string
{
    $base = (string)pathinfo($srcName, PATHINFO_FILENAME);
    if ($base === '') {
        $base = $srcName;
    }
    $en = $lang === 'en';
    if ($op === 'convert') {
        return lp_conv_safe_name($base . '.' . $to);
    }
    if ($op === 'compress') {
        if ($method === 'zip') {
            return lp_conv_safe_name($srcName . '.zip');
        }
        if ($keepName) { // lote: van a una carpeta nueva, conservan su nombre
            return lp_conv_safe_name($srcName);
        }
        return lp_conv_safe_name($base . ($en ? ' (compressed)' : ' (comprimido)') . '.' . $to);
    }
    $tag = '';
    if (!empty($opts['scale'])) {
        $tag = (int)$opts['scale'] . '%';
    } elseif (!empty($opts['width'])) {
        $tag = (int)$opts['width'] . 'px';
    } elseif (!empty($opts['maxSide'])) {
        $tag = (int)$opts['maxSide'] . 'px';
    } elseif (!empty($opts['height'])) {
        $tag = (int)$opts['height'] . 'p';
    } elseif (!empty($opts['kbps'])) {
        $tag = (int)$opts['kbps'] . ' kbps';
    }
    return lp_conv_safe_name($base . ' (' . $tag . ')' . '.' . $to);
}

/** Crea el trabajo. Responde con jsonOut() ante cualquier error de validación. */
function lp_conv_start(string $userDir, array $body): array
{
    $id = needDriveId($body['id'] ?? '', false);
    $op = (string)($body['op'] ?? 'convert');
    if (!in_array($op, ['convert', 'compress', 'resize'], true)) {
        jsonOut(['error' => 'Operación no válida'], 400);
    }
    $lang = (($body['lang'] ?? 'es') === 'en') ? 'en' : 'es';

    list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($id) . '?fields=' . rawurlencode('id,name,mimeType,size,parents,trashed'));
    if ($code >= 400) {
        jsonOut(['error' => driveError($raw, 'No se pudo leer el archivo en Drive'), 'code' => 'drive_read'], $code === 404 ? 404 : 400);
    }
    $m = json_decode((string)$raw, true);
    if (!is_array($m) || empty($m['id']) || !empty($m['trashed'])) {
        jsonOut(['error' => 'El archivo no existe o está en la papelera'], 404);
    }
    $mime = (string)($m['mimeType'] ?? '');
    $name = (string)($m['name'] ?? 'archivo');
    if ($mime === 'application/vnd.google-apps.folder') {
        jsonOut(['error' => 'Las carpetas no se convierten; usa «Descargar» para obtenerla en ZIP.'], 400);
    }
    $ext = lp_conv_ext_of($name, $mime);
    $fm = lp_conv_formats();
    $native = strpos($mime, 'application/vnd.google-apps.') === 0;
    if ($native && !isset($fm[$ext])) {
        jsonOut(['error' => 'Este tipo de archivo de Google no se puede convertir.'], 415);
    }
    $caps = lp_conv_caps();
    $info = $fm[$ext] ?? ['kind' => 'other', 'convert' => [], 'compress' => $caps['zip'] ? 'zip' : null, 'resize' => null];
    $kind = $info['kind'];
    $size = (int)($m['size'] ?? 0);
    if (!$native) {
        if ($size <= 0) {
            jsonOut(['error' => 'El archivo está vacío'], 400);
        }
        $limit = lp_conv_limit_bytes($kind);
        if ($size > $limit) {
            jsonOut(['error' => 'El archivo supera el límite de ' . (int)($limit / 1048576) . ' MB para este tipo de conversión.', 'code' => 'too_large'], 413);
        }
    }
    $parent = (string)(($m['parents'][0] ?? '') ?: 'root');
    if (lp_drive_id($parent) === null) {
        $parent = 'root';
    }
    // Lotes: la copia va a una carpeta de destino ya creada (p. ej. «comprimidos») y conserva el nombre
    $keepName = !empty($body['keepName']);
    if (!empty($body['dest'])) {
        $d = lp_drive_id($body['dest']);
        if ($d === null) {
            jsonOut(['error' => 'Carpeta de destino no válida'], 400);
        }
        $parent = $d;
    }

    $to = $ext;
    $method = null;
    $opts = ['level' => in_array($body['level'] ?? '', ['low', 'balanced', 'high'], true) ? (string)$body['level'] : 'balanced'];
    if ($op === 'convert') {
        $to = strtolower((string)($body['target'] ?? ''));
        if (!in_array($to, $info['convert'], true)) {
            jsonOut(['error' => 'Esa conversión no está disponible en este servidor.', 'code' => 'unsupported'], 400);
        }
    } elseif ($op === 'compress') {
        $method = $info['compress'];
        if ($method === null) {
            jsonOut(['error' => 'Este tipo de archivo no se puede comprimir en este servidor.', 'code' => 'unsupported'], 400);
        }
        $to = $method === 'zip' ? 'zip' : $ext;
    } else {
        $method = $info['resize'];
        if ($method === null) {
            jsonOut(['error' => 'La resolución de este tipo de archivo no se puede reducir.', 'code' => 'unsupported'], 400);
        }
        if ($method === 'image') {
            $scale = (int)($body['scale'] ?? 0);
            $maxSide = (int)($body['maxSide'] ?? 0);
            $width = (int)($body['width'] ?? 0);
            if ($scale >= 5 && $scale <= 95) {
                $opts['scale'] = $scale;
            } elseif ($width >= 16 && $width <= 16000) {
                $opts['width'] = $width;
            } elseif ($maxSide >= 16 && $maxSide <= 16000) {
                $opts['maxSide'] = $maxSide;
            } else {
                jsonOut(['error' => 'Indica un porcentaje (5–95) o un tamaño en píxeles.'], 400);
            }
        } elseif ($method === 'audio') {
            $k = (int)($body['kbps'] ?? 0);
            if ($k < 32 || $k > 320) {
                jsonOut(['error' => 'Indica un bitrate entre 32 y 320 kbps.'], 400);
            }
            $opts['kbps'] = $k;
        } else {
            $h = (int)($body['height'] ?? 0);
            if ($h < 64 || $h > 4320) {
                jsonOut(['error' => 'Altura de vídeo no válida.'], 400);
            }
            $opts['height'] = $h - ($h % 2); // H.264 necesita altura par
        }
    }
    if ($op === 'convert' && $method === null) {
        $method = $kind;
    }

    // Motor
    $engine = null;
    if ($op === 'convert') {
        if ($kind === 'gdoc') {
            $engine = 'export';
        } elseif ($kind === 'image') {
            if ($to === 'pdf') {
                $engine = 'img2pdf';
            } elseif ($caps['gd'] && lp_cimg_can_decode($ext) && lp_cimg_can_encode($to)) {
                $engine = 'gd';
            } else {
                $engine = 'ffmpeg';
            }
        } elseif ($kind === 'video' || $kind === 'audio') {
            $engine = 'ffmpeg';
        } elseif ($kind === 'doc') {
            if (in_array($to, ['png', 'jpg'], true)) {
                $engine = 'doc2img';
            } else {
                $engine = ($to === 'pdf' && $caps['soffice']) ? 'soffice' : 'doc';
            }
        } elseif ($kind === 'pdf') {
            $engine = in_array($to, ['png', 'jpg'], true) ? 'pdfimg' : 'pdftext';
        }
    } elseif ($method === 'image') {
        $engine = 'gd';
    } elseif ($method === 'video' || $method === 'audio') {
        $engine = 'ffmpeg';
    } elseif ($method === 'pdf') {
        $engine = 'pdfcompress';
    } elseif ($method === 'zip') {
        $engine = 'zip';
    }
    if ($engine === null) {
        jsonOut(['error' => 'Operación no disponible para este archivo.', 'code' => 'unsupported'], 400);
    }

    lp_conv_cleanup_user($userDir);
    if (lp_conv_active_count($userDir) >= LP_CONV_MAX_JOBS_USER) {
        jsonOut(['error' => 'Ya hay ' . LP_CONV_MAX_JOBS_USER . ' conversiones en curso. Espera a que terminen.', 'code' => 'conv_busy'], 429);
    }
    $need = $native ? 20 * 1048576 : $size * 3 + 50 * 1048576;
    $free = @disk_free_space($userDir);
    if ($free !== false && $free < $need) {
        jsonOut(['error' => 'No hay espacio libre suficiente en el servidor para procesar este archivo.', 'code' => 'disk_full'], 507);
    }

    $jid = bin2hex(random_bytes(16));
    $dir = lp_conv_dir($userDir, $jid);
    lp_mkdir($dir);
    $job = [
        'id' => $jid, 'created' => time(), 'updated' => time(), 'phase' => 'download',
        'op' => $op, 'engine' => $engine, 'method' => $method, 'opts' => $opts,
        'srcId' => $id, 'srcName' => lp_conv_safe_name($name), 'srcExt' => $ext, 'srcMime' => $mime,
        'size' => $size, 'received' => 0, 'parent' => $parent,
        'outExt' => $to, 'outName' => lp_conv_out_name($name, $ext, $op, $to, $opts, (string)$method, $lang, $keepName),
        'exportMime' => $native ? lp_conv_export_mime($ext, $to) : null,
        'proc' => null, 'post' => null, 'okCodes' => [0], 'queued' => false, 'duration' => 0, 'procPct' => 0.0,
        'up' => ['url' => '', 'sent' => 0, 'total' => 0], 'fails' => 0,
        'error' => null, 'code' => null, 'note' => null, 'result' => null,
    ];
    if ($engine === 'export' && $job['exportMime'] === null) {
        @rmdir($dir);
        jsonOut(['error' => 'Formato de exportación no válido'], 400);
    }
    lp_conv_save($dir, $job);
    return $job;
}

function lp_conv_public(array $job, int $waitMs = 0): array
{
    $pct = 0.0;
    switch ($job['phase']) {
        case 'download':
            $pct = $job['size'] > 0 ? 25 * min(1, $job['received'] / $job['size']) : 5;
            break;
        case 'process':
            $pct = 25 + 60 * max(0.0, min(1.0, (float)($job['procPct'] ?? 0)));
            break;
        case 'upload':
            $t = (int)($job['up']['total'] ?? 0);
            $pct = 85 + ($t > 0 ? 15 * min(1, $job['up']['sent'] / $t) : 0);
            break;
        case 'done':
            $pct = 100;
            break;
    }
    return [
        'ok' => true,
        'job' => $job['id'],
        'phase' => $job['phase'],
        'op' => $job['op'],
        'name' => $job['srcName'],
        'outName' => $job['outName'],
        'pct' => (int)round($pct),
        'received' => (int)$job['received'],
        'size' => (int)$job['size'],
        'queued' => !empty($job['queued']),
        'error' => $job['error'],
        'code' => $job['code'],
        'note' => $job['note'],
        'result' => $job['result'],
        'waitMs' => $waitMs,
    ];
}

/* ------------------------------------------------------------------ */
/* Fase 1: descarga desde Drive                                        */
/* ------------------------------------------------------------------ */

function lp_conv_fetch_range($fp, string $token, string $fileId, int $start, int $len, int &$status): int
{
    fseek($fp, $start);
    $received = 0;
    $status = 0;
    $ch = curl_init('https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '?alt=media');
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token, 'Range: bytes=' . $start . '-' . ($start + $len - 1)],
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_TIMEOUT => 240,
        CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$status) {
            if (stripos($line, 'HTTP/') === 0) {
                $p = explode(' ', trim($line), 3);
                $status = isset($p[1]) ? (int)$p[1] : 0;
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => function ($c, $data) use ($fp, &$received, &$status, $len, $start) {
            if (!($status === 206 || ($status === 200 && $start === 0))) {
                return 0;
            }
            $remain = $len - $received;
            if ($remain <= 0) {
                return 0;
            }
            $n = strlen($data);
            $piece = $n > $remain ? substr($data, 0, $remain) : $data;
            if (fwrite($fp, $piece) !== strlen($piece)) {
                return 0;
            }
            $received += strlen($piece);
            return $n > $remain ? 0 : $n;
        },
    ]);
    curl_exec($ch);
    curl_close($ch);
    fflush($fp);
    return $received;
}

function lp_conv_download(string $userDir, array &$job, string $dir, float $deadline): void
{
    $token = getValidAccessToken($userDir);
    if (!$token) {
        lp_conv_fail($job, $dir, 'Sin token de Google. Vuelve a iniciar sesión.', 'token_missing');
        return;
    }
    if ($job['engine'] === 'export') {
        $out = $dir . '/out.' . $job['outExt'];
        $url = 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($job['srcId']) . '/export?mimeType=' . rawurlencode((string)$job['exportMime']);
        $status = 0;
        for ($try = 0; $try < 2; $try++) {
            $fp = @fopen($out, 'wb');
            if (!$fp) {
                lp_conv_fail($job, $dir, 'No se pudo escribir en el servidor.');
                return;
            }
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_FILE => $fp, CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token],
                CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 3, CURLOPT_TIMEOUT => 120, CURLOPT_CONNECTTIMEOUT => 15,
            ]);
            curl_exec($ch);
            $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            fclose($fp);
            if ($status === 401 && $try === 0) {
                $t = refreshAccessToken($userDir);
                if ($t) {
                    $token = $t;
                    continue;
                }
            }
            break;
        }
        if ($status !== 200 || (int)@filesize($out) <= 0) {
            $msg = $status === 403 ? 'Drive no permite exportar este archivo (¿supera 10 MB o no tienes permiso?).' : 'No se pudo exportar el archivo desde Drive.';
            lp_conv_fail($job, $dir, $msg, 'drive_export');
            return;
        }
        $job['size'] = (int)filesize($out);
        $job['received'] = $job['size'];
        $job['phase'] = 'upload';
        return;
    }

    $path = $dir . '/in.bin';
    $fp = @fopen($path, 'cb');
    if (!$fp) {
        lp_conv_fail($job, $dir, 'No se pudo escribir en el servidor.');
        return;
    }
    while ($job['received'] < $job['size'] && microtime(true) < $deadline) {
        $len = min(LP_CONV_CHUNK, $job['size'] - $job['received']);
        $status = 0;
        $got = lp_conv_fetch_range($fp, $token, $job['srcId'], (int)$job['received'], (int)$len, $status);
        if ($got === $len) {
            $job['received'] += $got;
            $job['fails'] = 0;
            continue;
        }
        if ($status === 401) {
            $t = refreshAccessToken($userDir);
            if ($t) {
                $token = $t;
                continue;
            }
        }
        if ($status === 403 || $status === 404 || $status === 416) {
            fclose($fp);
            lp_conv_fail($job, $dir, $status === 403 ? 'Drive no permite descargar este archivo.' : 'El archivo cambió o ya no existe en Drive.', 'drive_read');
            return;
        }
        $job['fails']++;
        if ($job['fails'] > 5) {
            fclose($fp);
            lp_conv_fail($job, $dir, 'No se pudo descargar el archivo desde Drive (red inestable).', 'drive_read');
            return;
        }
        break; // se reintenta en la próxima tanda
    }
    fclose($fp);
    if ($job['received'] >= $job['size']) {
        $job['phase'] = 'process';
    }
}

/* ------------------------------------------------------------------ */
/* Fase 2: procesado                                                   */
/* ------------------------------------------------------------------ */

function lp_conv_ffmpeg_audio_args(string $to, array $caps, bool $comp, string $lv, int $kbps = 0): ?array
{
    if ($kbps > 0) { // «Reducir» audio: bitrate exacto, mismo formato
        $b = $kbps . 'k';
        switch ($to) {
            case 'mp3':
                return lp_conv_has_enc($caps, 'libmp3lame') ? ['-c:a', 'libmp3lame', '-b:a', $b] : null;
            case 'm4a':
                return ['-c:a', 'aac', '-b:a', $b];
            case 'ogg':
                if (lp_conv_has_enc($caps, 'libvorbis')) {
                    return ['-c:a', 'libvorbis', '-b:a', $b];
                }
                return lp_conv_has_enc($caps, 'libopus') ? ['-c:a', 'libopus', '-b:a', $b] : null;
        }
        return null;
    }
    $br = ['low' => '160k', 'balanced' => '128k', 'high' => '96k'][$lv];
    switch ($to) {
        case 'mp3':
            if (!lp_conv_has_enc($caps, 'libmp3lame')) {
                return null;
            }
            return $comp ? ['-c:a', 'libmp3lame', '-b:a', $br] : ['-c:a', 'libmp3lame', '-q:a', '2'];
        case 'wav':
            return ['-c:a', 'pcm_s16le'];
        case 'm4a':
            return ['-c:a', 'aac', '-b:a', $comp ? $br : '192k'];
        case 'ogg':
            if (lp_conv_has_enc($caps, 'libvorbis')) {
                return ['-c:a', 'libvorbis', '-q:a', $comp ? ['low' => '5', 'balanced' => '3', 'high' => '1'][$lv] : '5'];
            }
            if (lp_conv_has_enc($caps, 'libopus')) {
                return ['-c:a', 'libopus', '-b:a', $comp ? $br : '128k'];
            }
            return null;
        case 'flac':
            return ['-c:a', 'flac', '-compression_level', $comp ? '12' : '8'];
    }
    return null;
}

/** @return array{0:?array,1:?string} [argv, error] */
function lp_conv_ffmpeg_args(array $job, array $caps, string $src, string $out, string $dir): array
{
    list($argv, $err) = lp_conv_ffmpeg_args_build($job, $caps, $src, $out, $dir);
    if ($argv === null) {
        return [null, $err];
    }
    $threads = isset(lp_config()['conv_threads']) ? max(1, min(8, (int)lp_config()['conv_threads'])) : 1;
    // Opción de SALIDA (antes de la ruta de salida): hilos del codificador (x264, vp9…)
    array_splice($argv, count($argv) - 1, 0, ['-threads', (string)$threads]);
    return [$argv, null];
}

/** @return array{0:?array,1:?string} */
function lp_conv_ffmpeg_args_build(array $job, array $caps, string $src, string $out, string $dir): array
{
    // Por defecto ffmpeg abre tantos hilos como núcleos tenga el servidor (a veces decenas): en un hosting compartido
    // eso agota el límite de procesos/memoria y el sistema mata ffmpeg. Se limita en entrada, filtros y codificador.
    $threads = isset(lp_config()['conv_threads']) ? max(1, min(8, (int)lp_config()['conv_threads'])) : 1;
    $a = [$caps['ffmpeg'], '-hide_banner', '-nostdin', '-y', '-progress', $dir . '/prog.txt', '-nostats',
        '-filter_threads', '1', '-filter_complex_threads', '1', '-threads', '1', '-i', $src];
    $to = $job['outExt'];
    $op = $job['op'];
    $lv = $job['opts']['level'] ?? 'balanced';
    $comp = $op === 'compress';
    $kind = lp_conv_kind($job['srcExt']);

    if (in_array($to, LP_CONV_AUD, true)) {
        $ac = lp_conv_ffmpeg_audio_args($to, $caps, $comp, $lv, (int)($job['opts']['kbps'] ?? 0));
        if ($ac === null) {
            return [null, 'El ffmpeg del servidor no incluye el codificador de audio para ' . strtoupper($to) . '.'];
        }
        return [array_merge($a, ['-vn'], $ac, [$out]), null];
    }
    if ($to === 'gif') {
        return [array_merge($a, ['-t', '15', '-vf', 'fps=12,scale=min(480\\,iw):-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse', '-loop', '0', $out]), null];
    }
    if ($kind === 'image') { // sin GD: ffmpeg decodifica una imagen y la guarda
        $x = ['-frames:v', '1'];
        if ($to === 'jpg') {
            $x = array_merge($x, ['-q:v', '2']);
        } elseif ($to === 'webp') {
            $x = array_merge($x, ['-c:v', 'libwebp', '-quality', '85']);
        }
        return [array_merge($a, $x, [$out]), null];
    }

    // Vídeo
    $crf = $comp ? ['low' => 24, 'balanced' => 28, 'high' => 32][$lv] : 23;
    $vp9 = $comp ? ['low' => 33, 'balanced' => 37, 'high' => 41][$lv] : 32;
    $q4 = $comp ? ['low' => 4, 'balanced' => 7, 'high' => 11][$lv] : 4;
    $abr = $comp ? ['low' => '160k', 'balanced' => '128k', 'high' => '96k'][$lv] : '160k';
    $vf = [];
    if ($op === 'resize') {
        $vf[] = 'scale=-2:min(' . (int)$job['opts']['height'] . '\\,ih)'; // nunca amplía
    }
    $v = [];
    $au = [];
    $suffix = [];
    if ($to === 'mp4' || $to === 'mov' || $to === 'mkv') {
        if (lp_conv_has_enc($caps, 'libx264')) {
            $vf[] = 'pad=ceil(iw/2)*2:ceil(ih/2)*2'; // x264 exige dimensiones pares (no-op si ya lo son)
            $v = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', (string)$crf, '-pix_fmt', 'yuv420p'];
        } else {
            $v = ['-c:v', 'mpeg4', '-q:v', (string)$q4];
        }
        $au = ['-c:a', 'aac', '-b:a', $abr];
        if ($to !== 'mkv') {
            $suffix = ['-movflags', '+faststart'];
        }
    } elseif ($to === 'webm') {
        if (lp_conv_has_enc($caps, 'libvpx-vp9')) {
            $v = ['-c:v', 'libvpx-vp9', '-crf', (string)$vp9, '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-row-mt', '1', '-pix_fmt', 'yuv420p'];
        } elseif (lp_conv_has_enc($caps, 'libvpx')) {
            $v = ['-c:v', 'libvpx', '-crf', '12', '-b:v', '2M', '-pix_fmt', 'yuv420p'];
        } else {
            return [null, 'El ffmpeg del servidor no incluye el codificador WebM (libvpx).'];
        }
        if (lp_conv_has_enc($caps, 'libopus')) {
            $au = ['-c:a', 'libopus', '-b:a', '128k'];
        } elseif (lp_conv_has_enc($caps, 'libvorbis')) {
            $au = ['-c:a', 'libvorbis', '-q:a', '4'];
        } else {
            return [null, 'El ffmpeg del servidor no incluye un codificador de audio para WebM.'];
        }
    } elseif ($to === 'avi') {
        $v = ['-c:v', 'mpeg4', '-q:v', (string)$q4];
        $au = lp_conv_has_enc($caps, 'libmp3lame') ? ['-c:a', 'libmp3lame', '-q:a', '4'] : ['-c:a', 'ac3', '-b:a', '192k'];
    } else {
        return [null, 'Formato de vídeo no soportado.'];
    }
    $args = array_merge($a, ['-map', '0:v:0', '-map', '0:a:0?', '-max_muxing_queue_size', '1024']);
    if ($vf) {
        $args = array_merge($args, ['-vf', implode(',', $vf)]);
    }
    return [array_merge($args, $v, $au, $suffix, [$out]), null];
}

/** Ejecuta (o encola) un programa externo para este trabajo. */
function lp_conv_launch(array &$job, string $dir, array $argv, array $env = [], ?string $post = null, array $okCodes = [0]): void
{
    if (lp_conv_running_global() >= lp_conv_max_parallel()) {
        $job['queued'] = true; // se reintentará en la próxima tanda
        return;
    }
    $job['queued'] = false;
    if (!lp_conv_spawn($argv, $dir, $env)) {
        lp_conv_fail($job, $dir, 'El servidor no permite ejecutar programas externos (proc_open desactivado).', 'no_exec');
        return;
    }
    $job['proc'] = ['started' => time()];
    $job['post'] = $post;
    $job['okCodes'] = $okCodes;
}

function lp_conv_gd_opts(array $job): array
{
    $o = ['quality' => null, 'palette' => false];
    $lv = $job['opts']['level'] ?? 'balanced';
    if ($job['op'] === 'compress') {
        $o['quality'] = ['low' => 85, 'balanced' => 72, 'high' => 55][$lv];
        $o['palette'] = ($job['outExt'] === 'png' && $lv === 'high');
    } elseif ($job['op'] === 'resize') {
        $o['quality'] = 88;
        if (isset($job['opts']['scale'])) {
            $o['scale'] = (int)$job['opts']['scale'];
        }
        if (isset($job['opts']['maxSide'])) {
            $o['maxSide'] = (int)$job['opts']['maxSide'];
        }
    }
    if ($o['quality'] === null) {
        unset($o['quality']);
    }
    return $o;
}

function lp_conv_zip_file(string $src, string $out, string $name): array
{
    if (!class_exists('ZipArchive')) {
        return ['ok' => false, 'error' => 'El servidor no tiene la extensión ZIP de PHP.'];
    }
    $z = new ZipArchive();
    if ($z->open($out, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        return ['ok' => false, 'error' => 'No se pudo crear el ZIP.'];
    }
    $entry = lp_zip_segment($name);
    $z->addFile($src, $entry);
    if (method_exists($z, 'setCompressionName')) {
        $z->setCompressionName($entry, ZipArchive::CM_DEFLATE, 9);
    }
    if (!$z->close()) {
        return ['ok' => false, 'error' => 'No se pudo escribir el ZIP.'];
    }
    return ['ok' => true];
}

/** Cierra la fase de proceso: valida el resultado y pasa a la subida. */
function lp_conv_after(array &$job, string $dir, array $r): void
{
    $out = $dir . '/out.' . $job['outExt'];
    if (empty($r['ok'])) {
        lp_conv_fail($job, $dir, (string)($r['error'] ?? 'La conversión falló.'), (string)($r['code'] ?? 'conv_failed'));
        return;
    }
    $outSize = (int)@filesize($out);
    if ($outSize <= 0) {
        lp_conv_fail($job, $dir, 'La conversión no produjo ningún archivo.');
        return;
    }
    if ($job['op'] === 'compress' && $job['engine'] !== 'zip') {
        $in = (int)@filesize($dir . '/in.bin');
        if ($in > 0 && $outSize >= $in * 0.97) {
            lp_conv_fail($job, $dir, 'No se pudo reducir el tamaño: el archivo ya está muy optimizado.', 'no_gain');
            return;
        }
    }
    if (!empty($r['note'])) {
        $job['note'] = (string)$r['note'];
    }
    @unlink($dir . '/in.bin');
    $job['proc'] = null;
    $job['phase'] = 'upload';
}

/** Bitrate del archivo de origen (kb/s) según la cabecera que imprime ffmpeg; 0 si no se pudo leer. */
function lp_conv_src_bitrate(string $dir): int
{
    $log = @file_get_contents($dir . '/proc.log', false, null, 0, 16384);
    return ($log !== false && preg_match('/Duration:[^\n]*bitrate:\s*(\d+)\s*kb\/s/i', $log, $m)) ? (int)$m[1] : 0;
}

/** Línea de comandos para convertir la 1.ª página de un PDF en png/jpg (pdftoppm o ghostscript). */
function lp_conv_pdf_image_argv(array $caps, string $pdf, string $to, string $dir, string $out): array
{
    if ($caps['pdftoppm']) {
        return [$caps['pdftoppm'], '-f', '1', '-l', '1', '-r', '150', '-singlefile', $to === 'png' ? '-png' : '-jpeg', $pdf, $dir . '/out'];
    }
    return [$caps['gs'], '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-dFirstPage=1', '-dLastPage=1', '-r150',
        $to === 'png' ? '-sDEVICE=png16m' : '-sDEVICE=jpeg', '-dJPEGQ=90', '-sOutputFile=' . $out, $pdf];
}

/** Tras terminar un programa externo con éxito. */
function lp_conv_after_proc(array &$job, string $dir): void
{
    $out = $dir . '/out.' . $job['outExt'];
    $r = ['ok' => true];
    if ($job['post'] === 'soffice') {
        $pdf = $dir . '/in.pdf';
        if (!is_file($pdf) || !@rename($pdf, $out)) {
            $r = ['ok' => false, 'error' => 'LibreOffice no generó el PDF.'];
        }
    } elseif ($job['post'] === 'pdftext') {
        $raw = $dir . '/raw.txt';
        if (!is_file($raw)) {
            $r = ['ok' => false, 'error' => 'No se pudo extraer el texto del PDF.'];
        } elseif ((int)@filesize($raw) < 2) {
            $r = ['ok' => false, 'error' => 'El PDF no contiene texto seleccionable (¿es un escaneo?).', 'code' => 'no_text'];
        } elseif ($job['outExt'] === 'txt') {
            $r = @rename($raw, $out) ? ['ok' => true] : ['ok' => false, 'error' => 'No se pudo guardar el texto.'];
        } else {
            $r = lp_cdoc_convert($raw, 'pdftext', $out, $job['outExt'], (string)pathinfo($job['srcName'], PATHINFO_FILENAME));
        }
    }
    if (!empty($r['ok']) && $job['post'] === null && !is_file($out)) {
        $r = ['ok' => false, 'error' => 'La conversión no produjo ningún archivo.'];
    }
    if (!empty($r['ok']) && $job['outExt'] !== 'txt' && $job['post'] === 'pdftext') {
        $r['note'] = 'pdf_text_only';
    }
    if (!empty($r['ok']) && $job['op'] === 'resize' && ($job['method'] ?? '') === 'audio') {
        $br = lp_conv_src_bitrate($dir);
        $k = (int)($job['opts']['kbps'] ?? 0);
        if ($br > 0 && $k >= $br) {
            $r = ['ok' => false, 'code' => 'no_gain', 'error' => 'El audio ya tiene ' . $br . ' kbps; no se puede subir la calidad.'];
        }
    }
    lp_conv_after($job, $dir, $r);
}

function lp_conv_watch(array &$job, string $dir): void
{
    $doneF = $dir . '/proc.done';
    $started = (int)($job['proc']['started'] ?? time());
    if (is_file($doneF)) {
        $code = (int)trim((string)@file_get_contents($doneF));
        if (in_array($code, $job['okCodes'], true)) {
            lp_conv_after_proc($job, $dir);
        } else {
            lp_conv_fail($job, $dir, lp_conv_explain_log($dir, $code));
        }
        return;
    }
    $elapsed = time() - $started;
    if ($elapsed > LP_CONV_PROC_TIMEOUT) {
        lp_conv_fail($job, $dir, 'La conversión superó el tiempo máximo y se canceló.', 'timeout');
        return;
    }
    $pid = (int)trim((string)@file_get_contents($dir . '/proc.pid'));
    if ($pid > 0 && !lp_conv_pid_alive($pid, $dir)) {
        // Puede haber terminado justo ahora (proc.done se escribe un instante después)
        if (empty($job['proc']['deadSeen'])) {
            $job['proc']['deadSeen'] = time();
        } elseif (time() - (int)$job['proc']['deadSeen'] > 4) {
            lp_conv_fail($job, $dir, 'El proceso se detuvo inesperadamente (¿límite de CPU o memoria del hosting?).', 'proc_died');
        }
        return;
    }
    if ($pid === 0 && $elapsed > 20) {
        lp_conv_fail($job, $dir, 'No se pudo iniciar el programa de conversión.', 'no_exec');
        return;
    }
    if ($job['engine'] === 'ffmpeg') {
        $dur = (float)($job['duration'] ?? 0);
        if ($dur <= 0) {
            $log = @file_get_contents($dir . '/proc.log', false, null, 0, 16384);
            if ($log !== false && preg_match('/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/', $log, $m)) {
                $dur = (int)$m[1] * 3600 + (int)$m[2] * 60 + (float)$m[3];
                $job['duration'] = $dur;
            }
        }
        $pf = $dir . '/prog.txt';
        if ($dur > 0 && is_file($pf)) {
            $tail = (string)@file_get_contents($pf, false, null, max(0, (int)filesize($pf) - 2048));
            if (preg_match_all('/out_time_(?:us|ms)=(\d+)/', $tail, $mm) && $mm[1]) {
                $job['procPct'] = max(0.0, min(0.99, ((float)end($mm[1])) / 1e6 / $dur));
            }
        }
    }
}

function lp_conv_process(string $userDir, array &$job, string $dir, float $deadline): void
{
    if (!empty($job['proc'])) {
        lp_conv_watch($job, $dir);
        return;
    }
    $caps = lp_conv_caps();
    $src = $dir . '/in.bin';
    $ext = $job['srcExt'];
    $to = $job['outExt'];
    $out = $dir . '/out.' . $to;
    $title = (string)pathinfo($job['srcName'], PATHINFO_FILENAME);

    switch ($job['engine']) {
        case 'zip':
            lp_conv_after($job, $dir, lp_conv_zip_file($src, $out, $job['srcName']));
            return;
        case 'gd':
            lp_conv_after($job, $dir, lp_cimg_process($src, $out, $ext, $to, lp_conv_gd_opts($job)));
            return;
        case 'img2pdf':
            lp_conv_after($job, $dir, lp_cimg_to_pdf($src, $ext, $out));
            return;
        case 'doc':
            $r = lp_cdoc_convert($src, $ext, $out, $to, $title);
            lp_conv_after($job, $dir, $r);
            return;
        case 'ffmpeg':
            list($argv, $err) = lp_conv_ffmpeg_args($job, $caps, $src, $out, $dir);
            if ($argv === null) {
                lp_conv_fail($job, $dir, (string)$err, 'no_encoder');
                return;
            }
            lp_conv_launch($job, $dir, $argv);
            return;
        case 'soffice':
            $inDoc = $dir . '/in.' . $ext; // LibreOffice decide el filtro por la extensión
            if (is_file($src) && !@rename($src, $inDoc)) { // si el trabajo estuvo en cola, ya se renombró
                lp_conv_fail($job, $dir, 'No se pudo preparar el documento.');
                return;
            }
            lp_conv_launch($job, $dir, [
                $caps['soffice'], '-env:UserInstallation=file://' . $dir . '/lo', '--headless', '--norestore', '--nolockcheck',
                '--convert-to', 'pdf', '--outdir', $dir, $inDoc,
            ], ['HOME' => $dir], 'soffice');
            return;
        case 'pdftext':
            lp_conv_launch($job, $dir, [$caps['pdftotext'], '-enc', 'UTF-8', '-nopgbrk', $src, $dir . '/raw.txt'], [], 'pdftext');
            return;
        case 'pdfimg':
            $job['note'] = 'pdf_first_page';
            lp_conv_launch($job, $dir, lp_conv_pdf_image_argv($caps, $src, $to, $dir, $out));
            return;
        case 'doc2img':
            // txt/html/docx/odt → PDF propio (en PHP) → primera página como imagen
            $mid = $dir . '/mid.pdf';
            if (!is_file($mid)) {
                $r = lp_cdoc_convert($src, $ext, $mid, 'pdf', $title);
                if (empty($r['ok'])) {
                    lp_conv_after($job, $dir, $r);
                    return;
                }
            }
            $job['note'] = 'doc_first_page';
            lp_conv_launch($job, $dir, lp_conv_pdf_image_argv($caps, $mid, $to, $dir, $out));
            return;
        case 'pdfcompress':
            $lv = $job['opts']['level'] ?? 'balanced';
            $useQpdf = $caps['qpdf'] && ($lv === 'low' || !$caps['gs']);
            if ($useQpdf) {
                lp_conv_launch($job, $dir, [$caps['qpdf'], '--object-streams=generate', '--recompress-flate', '--compression-level=9', $src, $out], [], null, [0, 3]);
            } else {
                $preset = $lv === 'high' ? '/ebook' : '/printer';
                lp_conv_launch($job, $dir, [$caps['gs'], '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5',
                    '-dPDFSETTINGS=' . $preset, '-sOutputFile=' . $out, $src]);
            }
            return;
    }
    lp_conv_fail($job, $dir, 'Motor de conversión desconocido.');
}

/* ------------------------------------------------------------------ */
/* Fase 3: subida a Drive                                              */
/* ------------------------------------------------------------------ */

function lp_conv_upload(string $userDir, array &$job, string $dir, float $deadline): void
{
    $path = $dir . '/out.' . $job['outExt'];
    $total = (int)@filesize($path);
    if ($total <= 0) {
        lp_conv_fail($job, $dir, 'El resultado está vacío.');
        return;
    }
    $token = getValidAccessToken($userDir);
    if (!$token) {
        lp_conv_fail($job, $dir, 'Sin token de Google. Vuelve a iniciar sesión.', 'token_missing');
        return;
    }
    $mime = lp_conv_mime($job['outExt']);
    if (empty($job['up']['url'])) {
        $code = 0;
        $body = '';
        $url = lp_drive_resumable_init($token, $job['outName'], $mime, $job['parent'], $total, $code, $body);
        if (!$url && $code === 401) {
            $t = refreshAccessToken($userDir);
            if ($t) {
                $token = $t;
                $url = lp_drive_resumable_init($token, $job['outName'], $mime, $job['parent'], $total, $code, $body);
            }
        }
        if (!$url) {
            $msg = $code === 403 ? 'No tienes permiso para crear archivos en esta carpeta de Drive.' : driveError($body, 'No se pudo guardar el resultado en Drive.');
            lp_conv_fail($job, $dir, $msg, 'drive_write');
            return;
        }
        $job['up'] = ['url' => $url, 'sent' => 0, 'total' => $total];
    }
    $fp = @fopen($path, 'rb');
    if (!$fp) {
        lp_conv_fail($job, $dir, 'No se pudo leer el resultado.');
        return;
    }
    $sent = (int)$job['up']['sent'];
    $file = null;
    while ($sent < $total && microtime(true) < $deadline) {
        $code = 0;
        $body = '';
        $r = lp_drive_resumable_chunk($token, $job['up']['url'], $fp, $total, $sent, $file, $code, $body);
        if ($r === 'done') {
            break;
        }
        if ($r === 'more') {
            $job['fails'] = 0;
            continue;
        }
        $job['fails']++;
        if ($r === 'fail' || $job['fails'] > 5) {
            fclose($fp);
            lp_conv_fail($job, $dir, driveError($body, 'Drive rechazó la subida del resultado.'), 'drive_write');
            return;
        }
        lp_drive_resumable_status($token, $job['up']['url'], $total, $sent, $file); // tras un corte, ¿cuánto llegó?
        if (is_array($file) && !empty($file['id'])) {
            break;
        }
        break; // se reintenta en la próxima tanda
    }
    fclose($fp);
    $job['up']['sent'] = $sent;
    if (is_array($file) && !empty($file['id']) && lp_drive_id($file['id']) !== null) {
        $job['result'] = [
            'id' => $file['id'],
            'name' => (string)($file['name'] ?? $job['outName']),
            'mime' => (string)($file['mimeType'] ?? $mime),
            'size' => (int)($file['size'] ?? $total),
            'parentId' => $job['parent'],
        ];
        $job['phase'] = 'done';
        lp_conv_wipe($dir);
        @unlink($userDir . '/foldersize.json'); // los tamaños de carpeta en caché ya no valen
    }
}

/* ------------------------------------------------------------------ */
/* Una tanda                                                           */
/* ------------------------------------------------------------------ */

/** Devuelve los ms que el cliente debe esperar antes de la siguiente tanda. */
function lp_conv_tick(string $userDir, array &$job, string $dir): int
{
    @set_time_limit(LP_CONV_TICK_SECONDS + 90);
    $deadline = microtime(true) + LP_CONV_TICK_SECONDS;
    try {
        if ($job['phase'] === 'download') {
            lp_conv_download($userDir, $job, $dir, $deadline);
        }
        if ($job['phase'] === 'process') {
            lp_conv_process($userDir, $job, $dir, $deadline);
        }
        if ($job['phase'] === 'upload') {
            lp_conv_upload($userDir, $job, $dir, $deadline);
        }
    } catch (Throwable $e) {
        error_log('[launchpad] convert: ' . get_class($e) . ': ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
        lp_conv_fail($job, $dir, 'Error interno al convertir el archivo.');
    }
    lp_conv_save($dir, $job);
    switch ($job['phase']) {
        case 'process':
            return !empty($job['queued']) ? 3000 : (!empty($job['proc']) ? 1500 : 200);
        case 'download':
        case 'upload':
            return 200;
    }
    return 0;
}

function lp_conv_cancel(string $userDir, string $id): void
{
    $dir = lp_conv_dir($userDir, $id);
    if (!is_dir($dir)) {
        return;
    }
    lp_conv_kill($dir);
    lp_rrmdir($dir);
}


/* ------------------------------------------------------------------ */
/* Dimensiones del original (vista previa de «Reducir resolución»)     */
/* ------------------------------------------------------------------ */

function lp_conv_lc(string $s): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}

/** Ancho/alto sin descargar el archivo: los calcula Drive (imágenes y vídeos). Respaldo: cabecera de la imagen. */
function lp_conv_probe(string $userDir, string $id): array
{
    $fields = 'id,name,mimeType,size,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height,durationMillis)';
    list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($id) . '?fields=' . rawurlencode($fields));
    if ($code >= 400) {
        jsonOut(['error' => driveError($raw, 'No se pudo leer el archivo en Drive'), 'code' => 'drive_read'], $code === 404 ? 404 : 400);
    }
    $m = json_decode((string)$raw, true);
    if (!is_array($m)) {
        jsonOut(['error' => 'Respuesta de Drive no válida'], 502);
    }
    $ext = lp_conv_ext_of((string)($m['name'] ?? ''), (string)($m['mimeType'] ?? ''));
    $kind = lp_conv_kind($ext);
    $w = null;
    $h = null;
    $dur = null;
    if (isset($m['imageMediaMetadata']['width'], $m['imageMediaMetadata']['height'])) {
        $w = (int)$m['imageMediaMetadata']['width'];
        $h = (int)$m['imageMediaMetadata']['height'];
        $rot = (int)($m['imageMediaMetadata']['rotation'] ?? 0);
        if ($rot === 1 || $rot === 3) { // girada 90°/270°: lo que se ve es ancho↔alto
            $t = $w;
            $w = $h;
            $h = $t;
        }
    } elseif (isset($m['videoMediaMetadata']['width'], $m['videoMediaMetadata']['height'])) {
        $w = (int)$m['videoMediaMetadata']['width'];
        $h = (int)$m['videoMediaMetadata']['height'];
        $dur = isset($m['videoMediaMetadata']['durationMillis']) ? (int)$m['videoMediaMetadata']['durationMillis'] : null;
    }
    $size = (int)($m['size'] ?? 0);
    if (($w === null || $h === null) && $kind === 'image' && $size > 0 && $size <= lp_conv_limit_bytes('image')) {
        $token = getValidAccessToken($userDir);
        if ($token) {
            list($c2, , $body) = lp_conv_curl('GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($id) . '?alt=media', ['Authorization: Bearer ' . $token, 'Range: bytes=0-262143'], null, 20);
            $info = ($c2 === 200 || $c2 === 206) ? @getimagesizefromstring($body) : false;
            if ($info && $info[0] > 0 && $info[1] > 0) {
                $w = (int)$info[0];
                $h = (int)$info[1];
            }
        }
    }
    if ($w !== null && ($w < 1 || $h < 1)) {
        $w = null;
        $h = null;
    }
    return ['ok' => true, 'kind' => $kind, 'ext' => $ext, 'width' => $w, 'height' => $h, 'durationMs' => $dur];
}

/* ------------------------------------------------------------------ */
/* Lotes: varios archivos y carpetas                                   */
/* ------------------------------------------------------------------ */

/**
 * Expande la selección: las carpetas se recorren (hasta 6 niveles, 300 archivos, 20 s) y se devuelve la lista
 * plana de archivos con su ruta relativa. La clasificación (qué se puede convertir/comprimir) la hace el cliente
 * con drive/convert-caps; drive/convert/start vuelve a validar cada archivo contra Drive.
 */
function lp_conv_plan(string $userDir, array $body): array
{
    $sel = is_array($body['items'] ?? null) ? array_slice($body['items'], 0, 200) : [];
    $maxFiles = 300;
    $deadline = time() + 20;
    $files = [];
    $queue = [];
    foreach ($sel as $it) {
        if (!is_array($it)) {
            continue;
        }
        $id = lp_drive_id($it['id'] ?? null);
        if ($id === null) {
            continue;
        }
        $name = lp_conv_safe_name((string)($it['name'] ?? 'archivo'));
        if (!empty($it['folder'])) {
            $queue[] = [$id, [$name], 1];
        } else {
            $files[] = ['id' => $id, 'name' => $name, 'mime' => (string)($it['mime'] ?? ''), 'size' => (int)($it['size'] ?? 0), 'path' => []];
        }
    }
    $truncated = false;
    while ($queue) {
        if (time() > $deadline || count($files) >= $maxFiles) {
            $truncated = true;
            break;
        }
        list($fid, $path, $depth) = array_shift($queue);
        $page = '';
        do {
            $params = [
                'q' => "'" . $fid . "' in parents and trashed = false",
                'pageSize' => 200, 'orderBy' => 'name',
                'fields' => 'nextPageToken,files(id,name,mimeType,size)',
            ];
            if ($page !== '') {
                $params['pageToken'] = $page;
            }
            list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
            if ($code >= 400) {
                jsonOut(['error' => driveError($raw, 'No se pudo leer una carpeta de Drive'), 'code' => 'drive_read'], $code >= 500 ? 502 : 400);
            }
            $d = json_decode((string)$raw, true) ?: [];
            foreach ((array)($d['files'] ?? []) as $f) {
                $fid2 = lp_drive_id($f['id'] ?? null);
                if ($fid2 === null) {
                    continue;
                }
                $mime = (string)($f['mimeType'] ?? '');
                $nm = lp_conv_safe_name((string)($f['name'] ?? 'archivo'));
                if ($mime === 'application/vnd.google-apps.folder') {
                    if ($depth < 6) {
                        $queue[] = [$fid2, array_merge($path, [$nm]), $depth + 1];
                    } else {
                        $truncated = true;
                    }
                } elseif ($mime !== 'application/vnd.google-apps.shortcut') {
                    if (count($files) >= $maxFiles) {
                        $truncated = true;
                        break 2;
                    }
                    $files[] = ['id' => $fid2, 'name' => $nm, 'mime' => $mime, 'size' => (int)($f['size'] ?? 0), 'path' => $path];
                }
            }
            $page = (string)($d['nextPageToken'] ?? '');
        } while ($page !== '' && time() <= $deadline && count($files) < $maxFiles);
        if ($page !== '') {
            $truncated = true;
        }
    }
    return ['ok' => true, 'files' => $files, 'truncated' => $truncated, 'max' => $maxFiles];
}

/**
 * Crea la carpeta de destino del lote («comprimidos», «comprimidos (2)»… si ya existe) dentro de $parent
 * y las subcarpetas necesarias (la estructura de las carpetas seleccionadas se conserva).
 * @return array{ok:bool,rootId:string,rootName:string,map:array<string,string>}
 */
function lp_conv_dest(string $userDir, array $body): array
{
    $parent = lp_drive_id($body['parent'] ?? '');
    if ($parent === null) {
        jsonOut(['error' => 'Carpeta no válida'], 400);
    }
    $en = (($body['lang'] ?? 'es') === 'en');
    $base = ($body['op'] ?? '') === 'convert' ? ($en ? 'converted' : 'convertidos') : ($en ? 'compressed' : 'comprimidos');

    // Nombre libre: comprimidos, comprimidos (2), comprimidos (3)…
    $taken = [];
    $page = '';
    do {
        $params = [
            'q' => "'" . $parent . "' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder' and name contains '" . $base . "'",
            'pageSize' => 200, 'fields' => 'nextPageToken,files(name)',
        ];
        if ($page !== '') {
            $params['pageToken'] = $page;
        }
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
        if ($code >= 400) {
            jsonOut(['error' => driveError($raw, 'No se pudo comprobar la carpeta de destino'), 'code' => 'drive_read'], $code >= 500 ? 502 : 400);
        }
        $d = json_decode((string)$raw, true) ?: [];
        foreach ((array)($d['files'] ?? []) as $f) {
            $taken[lp_conv_lc((string)($f['name'] ?? ''))] = true;
        }
        $page = (string)($d['nextPageToken'] ?? '');
    } while ($page !== '');
    $name = $base;
    for ($n = 2; isset($taken[lp_conv_lc($name)]) && $n < 1000; $n++) {
        $name = $base . ' (' . $n . ')';
    }

    $mk = function (string $folderName, string $parentId) use ($userDir): string {
        list($c, $r) = driveCall($userDir, 'POST', 'https://www.googleapis.com/drive/v3/files?fields=id', [
            'name' => $folderName, 'mimeType' => 'application/vnd.google-apps.folder', 'parents' => [$parentId],
        ]);
        $j = $c < 400 ? json_decode((string)$r, true) : null;
        if (!is_array($j) || lp_drive_id($j['id'] ?? null) === null) {
            jsonOut(['error' => driveError($r, 'No se pudo crear la carpeta de destino en Drive'), 'code' => 'drive_write'], $c === 403 ? 403 : 502);
        }
        return (string)$j['id'];
    };
    $rootId = $mk($name, $parent);
    $map = ['' => $rootId];

    // Subcarpetas: cada ruta y todos sus prefijos, de menos a más profundo
    $need = [];
    foreach ((array)($body['paths'] ?? []) as $path) {
        if (!is_array($path)) {
            continue;
        }
        $segs = [];
        foreach (array_slice($path, 0, 6) as $seg) {
            $segs[] = lp_conv_safe_name((string)$seg);
            $need[implode('/', $segs)] = $segs;
        }
    }
    if (count($need) > 150) {
        jsonOut(['error' => 'Demasiadas subcarpetas (máximo 150).', 'code' => 'too_many_folders'], 400);
    }
    uasort($need, function ($a, $b) {
        return count($a) <=> count($b);
    });
    foreach ($need as $key => $segs) {
        $up = $segs;
        $leaf = array_pop($up);
        $map[$key] = $mk($leaf, $map[implode('/', $up)] ?? $rootId);
    }
    return ['ok' => true, 'rootId' => $rootId, 'rootName' => $name, 'map' => $map];
}
