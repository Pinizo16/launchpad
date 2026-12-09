<?php
/**
 * Launchpad — Datos (bloque E3): exportación, copias de seguridad en Google Drive y restauración.
 *
 * Extensión del servidor (se carga sola por _ext.php; borrar este fichero lo desactiva).
 * Rutas bajo /api/backup/:
 *   GET  export[?chats=1]   descarga un JSON con los datos del usuario (no se guarda en ningún sitio)
 *   POST create             crea launchpad-backup-AAAA-MM-DD.json en Drive: Launchpad/Backups/   { chats?:bool }
 *   GET  list               copias disponibles en Launchpad/Backups/
 *   POST preview            qué cambiaría restaurar una copia                                    { id }
 *   POST restore            restaura una copia (antes crea una copia de seguridad previa)        { id, confirm:true, chats?:bool }
 *
 * Formato (versión 1):
 *   { app:'launchpad', format:1, created:'ISO', kind:'manual|auto|pre-restore', includes:[…], data:{ links, sections, … } }
 * Nunca se exportan ni se restauran tokens de Google, claves de API ni secretos: se eliminan al exportar y vuelven a
 * eliminarse al leer una copia. Todo lo que se restaura pasa por los saneadores del servidor (cleanFor, lp_focus_clean…).
 * Las copias automáticas semanales las ejecutará lp_bk_auto_run() desde el evento «cron» de _ext.php (ver docs).
 * Compatible con PHP 7.4.
 */
if (defined('LP_X_BACKUP_LOADED')) {
    return;
}
define('LP_X_BACKUP_LOADED', true);

const LP_BK_FORMAT = 1;
const LP_BK_MAX_BYTES = 12582912;      // 12 MB: cabe en el presupuesto de tiempo de una petición
const LP_BK_PREFIX = 'launchpad-backup-';
const LP_BK_ROOT_FOLDER = 'Launchpad';
const LP_BK_FOLDER = 'Backups';
const LP_BK_CORE = ['links', 'sections', 'pinned', 'usage', 'history', 'searches', 'groups', 'config', 'planner', 'notes', 'tasks', 'countdowns'];
const LP_BK_API = 'https://www.googleapis.com/drive/v3/';
const LP_BK_FIELDS = 'id,name,size,createdTime,modifiedTime,appProperties,webViewLink,parents';

/** Punto de sustitución para pruebas: subida multipart con tiempo máximo corto. */
if (!function_exists('lp_bk_http')) {
    function lp_bk_http(string $method, string $url, array $headers, string $body, int $timeout, string $contentType): array
    {
        return lp_http($method, $url, $headers, $body, $timeout, $contentType);
    }
}

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

/** Claves que NUNCA salen en una copia ni se restauran (tokens, claves de API, secretos). */
function lp_bk_secret_key($k): bool
{
    if (!is_string($k)) {
        return false;
    }
    $k = strtolower($k);
    return (bool)preg_match('/^(api[_-]?keys?|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|token[_-]?key|secret|secrets|password|passwd|authorization|private[_-]?key|bearer)$/', $k)
        || strpos($k, 'apikey') !== false || strpos($k, 'api_key') !== false || strpos($k, 'secret') !== false;
}

function lp_bk_strip($v)
{
    if (!is_array($v)) {
        return $v;
    }
    $out = [];
    foreach ($v as $k => $x) {
        if (lp_bk_secret_key($k)) {
            continue;
        }
        $out[$k] = lp_bk_strip($x);
    }
    return $out;
}

/** Cuenta orientativa de elementos de un recurso (para la vista previa de la restauración). */
function lp_bk_count($key, $d): int
{
    if (!is_array($d)) {
        return 0;
    }
    if ($key === 'links') {
        $n = 0;
        foreach ($d as $cat) {
            $n += is_array($cat) ? count($cat) : 0;
        }
        return $n;
    }
    if ($key === 'focus') {
        return count((array)($d['log'] ?? []));
    }
    if ($key === 'config') {
        return count($d);
    }
    return count($d);
}

function lp_bk_canon($v)
{
    if (is_array($v)) {
        $isList = array_keys($v) === range(0, count($v) - 1);
        if (!$isList) {
            ksort($v);
        }
        foreach ($v as $k => $x) {
            $v[$k] = lp_bk_canon($x);
        }
    }
    return $v;
}

function lp_bk_hash($v): string
{
    return md5((string)json_encode(lp_bk_canon($v), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

/** Límite de uso POR USUARIO: un único fichero pequeño (bkrl.json) con una entrada por cubo. */
function lp_bk_rate(string $userDir, string $bucket, int $limit, int $windowSec): bool
{
    $file = $userDir . '/bkrl.json';
    return (bool)lp_with_lock($userDir, 'bkrl', function () use ($file, $bucket, $limit, $windowSec) {
        $now = time();
        $r = lp_read_json_file($file);
        $d = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        foreach ($d as $k => $v) {
            if (!is_array($v) || ($now - (int)($v[1] ?? 0)) > 3600) {
                unset($d[$k]);
            }
        }
        $e = (isset($d[$bucket]) && is_array($d[$bucket]) && ($now - (int)$d[$bucket][1]) <= $windowSec) ? $d[$bucket] : [0, $now];
        $ok = (int)$e[0] < $limit;
        if ($ok) {
            $e[0] = (int)$e[0] + 1;
        }
        $d[$bucket] = $e;
        lp_write_atomic($file, lp_json_encode($d));
        return $ok;
    });
}

function lp_bk_need_rate(string $userDir, string $bucket, int $limit, int $windowSec): void
{
    if (!lp_bk_rate($userDir, $bucket, $limit, $windowSec)) {
        jsonOut(['error' => 'Demasiadas operaciones seguidas. Espera unos minutos.', 'code' => 'rate_limited'], 429);
    }
}

function lp_bk_need_write(): void
{
    if (lp_drive_scope() === 'https://www.googleapis.com/auth/drive.readonly') {
        jsonOut(['error' => 'El acceso a Drive es de solo lectura: no se pueden crear copias.', 'code' => 'drive_readonly'], 403);
    }
}

function lp_bk_drive_fail(int $code, $raw, string $fallback): void
{
    $msg = driveError($raw, $fallback);
    if ($code === 401) {
        jsonOut(['error' => $msg, 'code' => 'drive_auth'], 401);
    }
    if ($code === 403) {
        jsonOut(['error' => $msg, 'code' => 'drive_permission'], 403);
    }
    if ($code === 429) {
        jsonOut(['error' => $msg, 'code' => 'drive_rate'], 429);
    }
    if ($code === 404) {
        jsonOut(['error' => $msg, 'code' => 'drive_not_found'], 404);
    }
    jsonOut(['error' => $msg, 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
}

/* ------------------------------------------------------------------ */
/* Recopilar datos                                                     */
/* ------------------------------------------------------------------ */

function lp_bk_zones_read(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/zones.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
}

/**
 * Datos exportables del usuario. $chats incluye las conversaciones (opcional; hasta LP_BK_MAX_BYTES en total).
 * Devuelve [documento, avisos]. Solo incluye recursos de módulos que existen: no crea nada para poder exportar.
 */
function lp_bk_collect(string $userDir, bool $chats, string $kind): array
{
    $notes = [];
    $data = [];
    foreach (LP_BK_CORE as $name) {
        $data[$name] = loadJSON($userDir, $name);
    }
    if (function_exists('lp_focus_load')) {
        $tz = lp_focus_tz($userDir);
        $data['focus'] = lp_focus_load($userDir, time(), $tz);
    }
    if (function_exists('lp_clean_zones') && is_file($userDir . '/zones.json')) {
        $data['zones'] = lp_bk_zones_read($userDir);
    }
    if (is_file($userDir . '/news.json') && function_exists('lp_news_read_user')) {
        $data['news'] = lp_news_read_user($userDir, 'news', []);
    }
    if ($chats && function_exists('lp_ai_chats_dir') && is_dir($userDir . '/ai_chats')) {
        $dir = lp_ai_chats_dir($userDir);
        $list = [];
        $bytes = 0;
        $partial = false;
        $ids = [];
        foreach ((array)glob($dir . '/*.json') as $f) {
            $id = basename($f, '.json');
            if (function_exists('lp_ai_chat_id') && lp_ai_chat_id($id) !== '') {
                $ids[] = $id;
            }
        }
        foreach ($ids as $id) {
            $c = lp_ai_chat_read($dir, $id);
            if (!is_array($c)) {
                continue;
            }
            $sz = strlen((string)json_encode($c));
            if ($bytes + $sz > LP_BK_MAX_BYTES * 0.8) {
                $partial = true;
                break;
            }
            $bytes += $sz;
            $list[] = $c;
        }
        $data['chats'] = $list;
        if ($partial) {
            $notes[] = 'chats_partial';
        }
    }
    $data = lp_bk_strip($data);
    return [[
        'app' => 'launchpad',
        'format' => LP_BK_FORMAT,
        'created' => gmdate('Y-m-d\TH:i:s\Z'),
        'kind' => in_array($kind, ['manual', 'auto', 'pre-restore'], true) ? $kind : 'manual',
        'includes' => array_keys($data),
        'data' => $data,
    ], $notes];
}

function lp_bk_encode(array $doc): string
{
    return (string)json_encode($doc, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
}

/** Valida el contenido de una copia. Devuelve [documento|null, código de error]. */
function lp_bk_parse(string $raw): array
{
    if (strlen($raw) > LP_BK_MAX_BYTES) {
        return [null, 'backup_too_big'];
    }
    $d = json_decode($raw, true);
    if (!is_array($d) || ($d['app'] ?? '') !== 'launchpad') {
        return [null, 'backup_invalid'];
    }
    if (!isset($d['format']) || !is_int($d['format'])) {
        return [null, 'backup_invalid'];
    }
    if ($d['format'] !== LP_BK_FORMAT) {
        return [null, 'backup_version'];
    }
    if (!isset($d['data']) || !is_array($d['data'])) {
        return [null, 'backup_invalid'];
    }
    $d['data'] = lp_bk_strip($d['data']); // por si alguien añadió claves a mano
    return [$d, ''];
}

/* ------------------------------------------------------------------ */
/* Google Drive: carpeta Launchpad/Backups, subida, listado y lectura  */
/* ------------------------------------------------------------------ */

function lp_bk_find_or_create_folder(string $userDir, string $name, string $parentId): string
{
    $q = "name = '" . $name . "' and mimeType = 'application/vnd.google-apps.folder' and '" . $parentId . "' in parents and trashed = false";
    list($code, $raw) = driveCall($userDir, 'GET', LP_BK_API . 'files?' . http_build_query(['q' => $q, 'fields' => 'files(id)', 'pageSize' => 1]));
    if ($code >= 400) {
        lp_bk_drive_fail($code, $raw, 'No se pudo leer Drive');
    }
    $f = (json_decode((string)$raw, true) ?: [])['files'][0]['id'] ?? '';
    if (is_string($f) && lp_drive_id($f) !== null) {
        return $f;
    }
    list($code, $raw) = driveCall($userDir, 'POST', LP_BK_API . 'files?fields=id', ['name' => $name, 'mimeType' => 'application/vnd.google-apps.folder', 'parents' => [$parentId]]);
    if ($code >= 400) {
        lp_bk_drive_fail($code, $raw, 'No se pudo crear la carpeta ' . $name);
    }
    $id = (json_decode((string)$raw, true) ?: [])['id'] ?? '';
    if (!is_string($id) || lp_drive_id($id) === null) {
        jsonOut(['error' => 'Drive no devolvió la carpeta', 'code' => 'drive_error'], 502);
    }
    return $id;
}

function lp_bk_folder(string $userDir): string
{
    $root = lp_bk_find_or_create_folder($userDir, LP_BK_ROOT_FOLDER, 'root');
    return lp_bk_find_or_create_folder($userDir, LP_BK_FOLDER, $root);
}

function lp_bk_file_out(array $f): array
{
    $ap = is_array($f['appProperties'] ?? null) ? $f['appProperties'] : [];
    return [
        'id' => (string)($f['id'] ?? ''),
        'name' => lp_clean_text($f['name'] ?? '', 120),
        'size' => (int)($f['size'] ?? 0),
        'created' => lp_clean_text($f['createdTime'] ?? '', 40),
        'modified' => lp_clean_text($f['modifiedTime'] ?? '', 40),
        'kind' => in_array($ap['lp_bk'] ?? '', ['manual', 'auto', 'pre-restore'], true) ? (string)$ap['lp_bk'] : 'manual',
        'link' => lp_safe_http_url($f['webViewLink'] ?? null) ?? '',
    ];
}

/** Sube (o actualiza) un fichero JSON en la carpeta de copias. Devuelve la ficha del archivo. */
function lp_bk_upload(string $userDir, string $folderId, string $name, string $content, string $kind): array
{
    $token = getValidAccessToken($userDir);
    if (!$token) {
        jsonOut(['error' => 'Sin token de Google. Vuelve a iniciar sesión.', 'code' => 'drive_auth'], 401);
    }
    // ¿Ya hay un archivo con ese nombre (misma fecha)? Se actualiza en lugar de duplicarlo.
    $q = "name = '" . str_replace(['\\', "'"], ['\\\\', "\\'"], $name) . "' and '" . $folderId . "' in parents and trashed = false";
    list($c0, $r0) = driveCall($userDir, 'GET', LP_BK_API . 'files?' . http_build_query(['q' => $q, 'fields' => 'files(id)', 'pageSize' => 1]));
    $existing = '';
    if ($c0 < 400) {
        $id0 = (json_decode((string)$r0, true) ?: [])['files'][0]['id'] ?? '';
        $existing = (is_string($id0) && lp_drive_id($id0) !== null) ? $id0 : '';
    }
    $meta = ['name' => $name, 'mimeType' => 'application/json', 'appProperties' => ['lp_kind' => 'backup', 'lp_bk' => $kind, 'lp_fmt' => (string)LP_BK_FORMAT]];
    if ($existing === '') {
        $meta['parents'] = [$folderId];
    }
    $boundary = 'lpbk_' . bin2hex(random_bytes(8));
    $body = "--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" . json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)
        . "\r\n--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" . $content . "\r\n--{$boundary}--";
    $url = ($existing === '' ? 'https://www.googleapis.com/upload/drive/v3/files' : 'https://www.googleapis.com/upload/drive/v3/files/' . $existing)
        . '?uploadType=multipart&fields=' . rawurlencode(LP_BK_FIELDS);
    $method = $existing === '' ? 'POST' : 'PATCH';
    $ct = 'multipart/related; boundary=' . $boundary;
    list($code, $raw) = lp_bk_http($method, $url, ['Authorization: Bearer ' . $token], $body, 12, $ct);
    if ($code === 401) {
        $t = refreshAccessToken($userDir);
        if ($t) {
            list($code, $raw) = lp_bk_http($method, $url, ['Authorization: Bearer ' . $t], $body, 12, $ct);
        }
    }
    if ($code >= 400 || $code === 0) {
        lp_bk_drive_fail($code === 0 ? 502 : $code, $raw, 'No se pudo guardar la copia en Drive');
    }
    $f = json_decode((string)$raw, true);
    if (!is_array($f) || lp_drive_id($f['id'] ?? null) === null) {
        jsonOut(['error' => 'Drive no confirmó la copia', 'code' => 'drive_error'], 502);
    }
    return $f;
}

function lp_bk_list(string $userDir, string $folderId): array
{
    $params = ['q' => "'" . $folderId . "' in parents and trashed = false", 'orderBy' => 'createdTime desc', 'pageSize' => 50,
        'fields' => 'files(' . LP_BK_FIELDS . ')'];
    list($code, $raw) = driveCall($userDir, 'GET', LP_BK_API . 'files?' . http_build_query($params));
    if ($code >= 400) {
        lp_bk_drive_fail($code, $raw, 'No se pudieron leer las copias');
    }
    $out = [];
    foreach (((json_decode((string)$raw, true) ?: [])['files'] ?? []) as $f) {
        if (!is_array($f) || lp_drive_id($f['id'] ?? null) === null) {
            continue;
        }
        $n = (string)($f['name'] ?? '');
        if (strpos($n, LP_BK_PREFIX) !== 0 || substr($n, -5) !== '.json') {
            continue;
        }
        $out[] = lp_bk_file_out($f);
    }
    return $out;
}

/** Lee una copia por id: solo archivos de Launchpad/Backups (nunca un archivo cualquiera del Drive). */
function lp_bk_read(string $userDir, string $id): array
{
    $folder = lp_bk_folder($userDir);
    list($code, $raw) = driveCall($userDir, 'GET', LP_BK_API . 'files/' . rawurlencode($id) . '?fields=' . rawurlencode(LP_BK_FIELDS . ',trashed'));
    if ($code >= 400) {
        lp_bk_drive_fail($code, $raw, 'No se encontró la copia');
    }
    $f = json_decode((string)$raw, true);
    if (!is_array($f) || !empty($f['trashed']) || !in_array($folder, (array)($f['parents'] ?? []), true)) {
        jsonOut(['error' => 'Ese archivo no es una copia de Launchpad', 'code' => 'backup_invalid'], 400);
    }
    if ((int)($f['size'] ?? 0) > LP_BK_MAX_BYTES) {
        jsonOut(['error' => 'La copia es demasiado grande', 'code' => 'backup_too_big'], 413);
    }
    list($c2, $r2) = driveCall($userDir, 'GET', LP_BK_API . 'files/' . rawurlencode($id) . '?alt=media');
    if ($c2 >= 400) {
        lp_bk_drive_fail($c2, $r2, 'No se pudo leer la copia');
    }
    list($doc, $err) = lp_bk_parse((string)$r2);
    if ($doc === null) {
        $msg = ['backup_version' => 'Esta copia es de una versión no compatible.', 'backup_too_big' => 'La copia es demasiado grande.'][$err] ?? 'El archivo no es una copia válida de Launchpad.';
        jsonOut(['error' => $msg, 'code' => $err], 422);
    }
    return [$doc, lp_bk_file_out($f)];
}

/* ------------------------------------------------------------------ */
/* Vista previa y restauración                                         */
/* ------------------------------------------------------------------ */

/** Datos de una copia ya saneados como los guardaría el servidor, listos para comparar o aplicar. */
function lp_bk_clean_data(array $data, bool $chats): array
{
    $out = [];
    foreach (LP_BK_CORE as $name) {
        if (array_key_exists($name, $data)) {
            $out[$name] = cleanFor($name, $data[$name]);
        }
    }
    if (isset($data['focus']) && is_array($data['focus']) && function_exists('lp_focus_clean')) {
        $out['focus'] = lp_focus_clean($data['focus'], time(), lp_bk_tz($data));
    }
    if (isset($data['zones']) && is_array($data['zones']) && function_exists('lp_clean_zones')) {
        $out['zones'] = lp_clean_zones($data['zones']);
    }
    if (isset($data['news']) && is_array($data['news']) && function_exists('lp_news_state_default')) {
        $out['news'] = lp_bk_clean_news($data['news']);
    }
    if ($chats && isset($data['chats']) && is_array($data['chats']) && function_exists('lp_ai_clean_chat')) {
        $list = [];
        foreach (array_slice($data['chats'], 0, LP_AI_MAX_CHATS) as $c) {
            $cc = lp_ai_clean_chat($c);
            if ($cc !== null) {
                $list[] = $cc;
            }
        }
        $out['chats'] = $list;
    }
    return $out;
}

/** Zona horaria con la que limpiar el enfoque: la de la propia copia (config) o la de la instancia. */
function lp_bk_tz(array $data): string
{
    $cfg = isset($data['config']) && is_array($data['config']) ? $data['config'] : [];
    return lp_user_timezone($cfg, null);
}

/** El estado de noticias solo admite las claves conocidas y valores simples de longitud acotada. */
function lp_bk_clean_news(array $d): array
{
    $out = lp_news_state_default();
    $simple = function ($v, int $depth) use (&$simple) {
        if (is_string($v)) {
            return lp_clean_text($v, 200);
        }
        if (is_int($v) || is_float($v)) {
            return is_finite((float)$v) ? $v : 0;
        }
        if (is_bool($v)) {
            return $v;
        }
        if (is_array($v) && $depth < 3) {
            $r = [];
            foreach (array_slice($v, 0, 2000, true) as $k => $x) {
                $r[is_int($k) ? $k : lp_clean_text((string)$k, 120)] = $simple($x, $depth + 1);
            }
            return $r;
        }
        return null;
    };
    foreach ($out as $k => $default) {
        if (array_key_exists($k, $d)) {
            $v = $simple($d[$k], 0);
            $out[$k] = (is_array($default) && !is_array($v)) ? $default : $v;
        }
    }
    return function_exists('lp_news_state_trim') ? lp_news_state_trim($out) : $out;
}

function lp_bk_current_data(string $userDir, bool $chats): array
{
    list($doc) = lp_bk_collect($userDir, $chats, 'manual');
    return $doc['data'];
}

/** Resumen por recurso: cuántos elementos hay ahora, cuántos habría tras restaurar y si cambia algo. */
function lp_bk_preview(string $userDir, array $doc): array
{
    $incoming = lp_bk_clean_data($doc['data'], true);
    $current = lp_bk_clean_data(lp_bk_current_data($userDir, true), true);
    $rows = [];
    foreach ($incoming as $key => $new) {
        $old = $current[$key] ?? null;
        $rows[] = [
            'key' => $key,
            'current' => $old === null ? 0 : lp_bk_count($key, $old),
            'backup' => lp_bk_count($key, $new),
            'changed' => $old === null || lp_bk_hash($old) !== lp_bk_hash($new),
        ];
    }
    return $rows;
}

/** Aplica la copia (ya validada). Devuelve las claves restauradas. */
function lp_bk_apply(string $userSub, string $userDir, array $doc, bool $chats): array
{
    $clean = lp_bk_clean_data($doc['data'], $chats);
    $applied = [];
    lp_with_lock($userDir, 'restore', function () use ($userSub, $userDir, $clean, &$applied) {
        foreach (LP_BK_CORE as $name) {
            if (!array_key_exists($name, $clean)) {
                continue;
            }
            saveJSON($userDir, $name, $clean[$name]);
            if ($name === 'config' && is_array($clean[$name]) && function_exists('lp_news_index_sync')) {
                lp_news_index_sync($userSub, $clean[$name]);
            }
            $applied[] = $name;
        }
        if (isset($clean['focus']) && function_exists('lp_focus_mutate')) {
            $tz = lp_focus_tz($userDir);
            lp_focus_mutate($userDir, time(), $tz, function ($d) use ($clean) {
                return $clean['focus'];
            });
            $applied[] = 'focus';
        }
        if (isset($clean['zones'])) {
            lp_write_atomic($userDir . '/zones.json', lp_json_encode($clean['zones']));
            $applied[] = 'zones';
        }
        if (isset($clean['news'])) {
            lp_write_atomic($userDir . '/news.json', lp_json_encode($clean['news']));
            @unlink($userDir . '/news_feed.json'); // el ranking del día se recalcula con el perfil restaurado
            $applied[] = 'news';
        }
        if (isset($clean['chats'])) {
            $dir = lp_ai_chats_dir($userDir);
            lp_with_lock($dir, 'index', function () use ($dir, $clean) {
                $map = lp_ai_index_load($dir);
                foreach ($clean['chats'] as $c) {
                    if (!isset($map[$c['id']]) && count($map) >= LP_AI_MAX_CHATS) {
                        continue;
                    }
                    $json = lp_json_encode($c);
                    if (strlen($json) > LP_AI_MAX_CHAT_BYTES || !lp_write_atomic($dir . '/' . $c['id'] . '.json', $json)) {
                        continue;
                    }
                    $map[$c['id']] = lp_ai_chat_meta($c);
                }
                lp_ai_index_save($dir, $map);
            });
            $applied[] = 'chats';
        }
    });
    return $applied;
}

/** Contenido y nombre del fichero de exportación (descarga directa; no se guarda en el servidor ni en Drive). */
function lp_bk_export(string $userDir, bool $chats): array
{
    list($doc) = lp_bk_collect($userDir, $chats, 'manual');
    return [lp_bk_encode($doc), 'launchpad-export-' . gmdate('Y-m-d') . '.json'];
}

/** Crea una copia en Drive. $kind: manual | auto | pre-restore. */
function lp_bk_create(string $userDir, bool $chats, string $kind): array
{
    list($doc, $notes) = lp_bk_collect($userDir, $chats, $kind);
    $content = lp_bk_encode($doc);
    if (strlen($content) > LP_BK_MAX_BYTES) {
        jsonOut(['error' => 'Los datos superan el tamaño máximo de una copia. Prueba sin incluir los chats.', 'code' => 'backup_too_big'], 413);
    }
    $folder = lp_bk_folder($userDir);
    $name = LP_BK_PREFIX . gmdate('Y-m-d') . ($kind === 'pre-restore' ? '-prerestore-' . gmdate('His') : '') . '.json';
    $f = lp_bk_upload($userDir, $folder, $name, $content, $kind);
    return [lp_bk_file_out($f), $notes, $doc['includes']];
}

/* ------------------------------------------------------------------ */
/* Rutas                                                               */
/* ------------------------------------------------------------------ */

function lp_bk_route(string $method, array $segments, string $userSub, string $userDir): void
{
    $action = $segments[1] ?? '';

    if ($action === 'export' && $method === 'GET') {
        lp_bk_need_rate($userDir, 'export', 10, 600);
        list($json, $filename) = lp_bk_export($userDir, !empty($_GET['chats']));
        header('Content-Type: application/json; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Cache-Control: no-store');
        header('Content-Length: ' . strlen($json));
        echo $json;
        exit;
    }

    if ($action === 'create' && $method === 'POST') {
        lp_bk_need_write();
        lp_bk_need_rate($userDir, 'create', 10, 600);
        $body = getBody() ?: [];
        list($file, $notes, $includes) = lp_bk_create($userDir, !empty($body['chats']), 'manual');
        jsonOut(['ok' => true, 'file' => $file, 'notes' => $notes, 'includes' => $includes]);
    }

    if ($action === 'list' && $method === 'GET') {
        lp_bk_need_rate($userDir, 'list', 60, 600);
        jsonOut(['ok' => true, 'files' => lp_bk_list($userDir, lp_bk_folder($userDir))]);
    }

    if ($action === 'preview' && $method === 'POST') {
        lp_bk_need_rate($userDir, 'preview', 30, 600);
        $body = getBody() ?: [];
        $id = needDriveId($body['id'] ?? '', false);
        list($doc, $file) = lp_bk_read($userDir, $id);
        jsonOut([
            'ok' => true,
            'file' => $file,
            'created' => lp_clean_text($doc['created'] ?? '', 40),
            'rows' => lp_bk_preview($userDir, $doc),
            'hasChats' => isset($doc['data']['chats']) && is_array($doc['data']['chats']) && count($doc['data']['chats']) > 0,
        ]);
    }

    if ($action === 'restore' && $method === 'POST') {
        lp_bk_need_write();
        lp_bk_need_rate($userDir, 'restore', 5, 600);
        $body = getBody() ?: [];
        if (($body['confirm'] ?? false) !== true) {
            jsonOut(['error' => 'Falta la confirmación', 'code' => 'confirm_required'], 400);
        }
        $id = needDriveId($body['id'] ?? '', false);
        $chats = !empty($body['chats']);
        list($doc) = lp_bk_read($userDir, $id);          // 1. leer y validar ANTES de tocar nada
        list($pre) = lp_bk_create($userDir, $chats, 'pre-restore'); // 2. copia previa: si falla, no se restaura
        $applied = lp_bk_apply($userSub, $userDir, $doc, $chats);   // 3. aplicar con los saneadores del servidor
        jsonOut(['ok' => true, 'applied' => $applied, 'preRestore' => $pre]);
    }

    jsonOut(['error' => 'Ruta no encontrada'], 404);
}

lp_ext_route('backup', 'lp_bk_route');

lp_ext_on('wipe', function ($userSub, $userDir) {
    @unlink((string)$userDir . '/bkrl.json');
});
