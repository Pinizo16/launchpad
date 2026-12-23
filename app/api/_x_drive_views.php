<?php
/**
 * Launchpad — Archivos (bloque C): papelera, archivos grandes, almacenamiento, búsqueda con filtros y enlaces para compartir.
 *
 * Extensión del servidor (se carga sola por _ext.php; borrar este fichero desactiva todo el bloque C).
 * Rutas nuevas bajo /api/drive/:
 *   GET  trash         lista la papelera de Drive (solo elementos enviados a la papelera de forma explícita)
 *   POST restore       saca elementos de la papelera                      { ids:[…] }
 *   POST purge         borra definitivamente (solo si ya están en la papelera)  { ids:[…] }
 *   POST empty-trash   vacía la papelera                                  { confirm:true }
 *   GET  large         archivos propios ordenados por espacio real (quotaBytesUsed desc)
 *   GET  storage       cuota de Drive (about.storageQuota) y ámbito OAuth activo
 *   GET  search        búsqueda por contenido/nombre con filtros y paginación (pageToken)
 *   GET  share?id=     estado de compartición por enlace
 *   POST share         cambia el nivel de acceso por enlace               { id, level, confirmEdit? }
 * El resto de acciones de drive/* sigue en _drive.php: si la acción no es de este módulo, el manejador vuelve sin hacer
 * nada y el enrutador continúa. drive/delete ya enviaba a la papelera (trashed=true) y no se ha tocado.
 *
 * Usa las utilidades globales de index.php (jsonOut, getBody, needDriveId, driveCall, driveError, userFile…).
 * Compatible con PHP 7.4.
 */
if (defined('LP_X_DRIVE_VIEWS')) {
    return;
}
define('LP_X_DRIVE_VIEWS', true);

const LP_DV_FIELDS = 'id,name,mimeType,modifiedTime,trashedTime,size,quotaBytesUsed,iconLink,webViewLink,parents,explicitlyTrashed,starred';
const LP_DV_API = 'https://www.googleapis.com/drive/v3/';
const LP_DV_ACTIONS = ['trash', 'restore', 'purge', 'empty-trash', 'large', 'storage', 'search', 'share', 'star'];

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

/** ¿El ámbito OAuth configurado permite escribir? (drive.readonly no). */
function lp_dv_can_write(): bool
{
    return lp_drive_scope() !== 'https://www.googleapis.com/auth/drive.readonly';
}

/** Nombre corto del ámbito: drive | drive.file | drive.readonly. */
function lp_dv_scope_name(): string
{
    return substr(lp_drive_scope(), strlen('https://www.googleapis.com/auth/'));
}

function lp_dv_need_write(): void
{
    if (!lp_dv_can_write()) {
        jsonOut([
            'error' => 'El acceso a Drive es de solo lectura (scope drive.readonly): no se pueden hacer cambios.',
            'code' => 'drive_readonly',
        ], 403);
    }
}

/**
 * Límite de uso POR USUARIO (no por IP). Un único fichero pequeño por usuario (driverl.json) con una entrada por cubo:
 * no crece con el tiempo y se borra con «restablecer datos».
 */
function lp_dv_rate(string $userDir, string $bucket, int $limit, int $windowSec): bool
{
    $file = userFile($userDir, 'driverl');
    return (bool)lp_with_lock($userDir, 'driverl', function () use ($file, $bucket, $limit, $windowSec) {
        $now = time();
        $r = lp_read_json_file($file);
        $d = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        foreach ($d as $k => $v) {
            if (!is_array($v) || ($now - (int)($v[1] ?? 0)) > 3600) {
                unset($d[$k]);
            }
        }
        $e = (isset($d[$bucket]) && is_array($d[$bucket]) && ($now - (int)$d[$bucket][1]) <= $windowSec) ? $d[$bucket] : [0, $now];
        $allowed = (int)$e[0] < $limit;
        if ($allowed) {
            $e[0] = (int)$e[0] + 1;
        }
        $d[$bucket] = $e;
        lp_write_atomic($file, lp_json_encode($d));
        return $allowed;
    });
}

function lp_dv_need_rate(string $userDir, string $bucket, int $limit, int $windowSec): void
{
    if (!lp_dv_rate($userDir, $bucket, $limit, $windowSec)) {
        jsonOut(['error' => 'Demasiadas operaciones seguidas. Espera unos minutos.', 'code' => 'rate_limited'], 429);
    }
}

/**
 * Traduce un error de la API de Drive a una respuesta JSON con un código estable que el cliente convierte en texto.
 * $ctx = 'share' activa los códigos propios de compartir (políticas de dominio de Workspace, etc.).
 */
function lp_dv_fail(int $code, $raw, string $fallback, string $ctx = ''): void
{
    $err = json_decode((string)$raw, true);
    $msg = driveError($raw, $fallback);
    $reason = '';
    if (is_array($err)) {
        $reason = (string)($err['error']['errors'][0]['reason'] ?? ($err['error']['status'] ?? ''));
    }
    $scopeName = lp_dv_scope_name();

    if ($code === 401) {
        jsonOut(['error' => $msg, 'code' => 'drive_auth'], 401);
    }
    if ($code === 429 || in_array($reason, ['rateLimitExceeded', 'userRateLimitExceeded', 'sharingRateLimitExceeded'], true)) {
        jsonOut(['error' => $msg, 'code' => $reason === 'sharingRateLimitExceeded' ? 'share_rate' : 'drive_rate'], 429);
    }
    if ($code === 403 || $code === 400) {
        if ($ctx === 'share' && in_array($reason, ['shareOutNotPermitted', 'domainPolicy', 'publishOutNotPermitted', 'cannotShareTeamDriveTopFolderWithAnyoneOrDomains', 'shareInNotPermitted'], true)) {
            jsonOut(['error' => $msg, 'code' => 'share_policy'], 403);
        }
        if ($ctx === 'share' && $reason === 'invalidSharingRequest') {
            jsonOut(['error' => $msg, 'code' => 'share_invalid'], 400);
        }
        if (in_array($reason, ['insufficientPermissions', 'insufficientScopes', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'appNotAuthorizedToFile', 'insufficientFilePermissions', 'forbidden'], true)
            || stripos($msg, 'insufficient') !== false) {
            jsonOut([
                'error' => $msg,
                'code' => $scopeName === 'drive.file' ? 'drive_permission' : ($ctx === 'share' ? 'share_forbidden' : 'drive_permission'),
                'scope' => $scopeName,
            ], 403);
        }
        if ($code === 403) {
            jsonOut(['error' => $msg, 'code' => $ctx === 'share' ? 'share_forbidden' : 'drive_permission', 'scope' => $scopeName], 403);
        }
    }
    if ($code === 404) {
        jsonOut(['error' => $msg, 'code' => 'drive_not_found'], 404);
    }
    jsonOut(['error' => $msg, 'code' => $code >= 500 ? 'drive_error' : 'drive_bad_request'], $code >= 500 ? 502 : 400);
}

/** Elemento de Drive en el mismo formato que drive/list, con tamaño real y papelera. */
function lp_dv_file(array $f): ?array
{
    $id = lp_drive_id($f['id'] ?? null);
    if ($id === null || $id === 'root') {
        return null;
    }
    $isFolder = ($f['mimeType'] ?? '') === 'application/vnd.google-apps.folder';
    $hasSize = isset($f['size']) && is_numeric($f['size']);
    $parent = null;
    if (isset($f['parents'][0]) && is_string($f['parents'][0]) && lp_drive_id($f['parents'][0]) !== null) {
        $parent = $f['parents'][0];
    }
    return [
        'id' => $id,
        'name' => lp_clean_text($f['name'] ?? '', 255),
        'type' => $isFolder ? 'folder' : 'file',
        'mime' => lp_clean_text($f['mimeType'] ?? '', 120),
        'size' => $hasSize ? (int)$f['size'] : 0,
        'hasSize' => $hasSize,
        'quotaBytes' => (isset($f['quotaBytesUsed']) && is_numeric($f['quotaBytesUsed'])) ? (int)$f['quotaBytesUsed'] : null,
        'modified' => lp_clean_text($f['modifiedTime'] ?? '', 40),
        'starred' => !empty($f['starred']),
        'trashedTime' => lp_clean_text($f['trashedTime'] ?? '', 40),
        'iconLink' => lp_safe_http_url($f['iconLink'] ?? null) ?? '',
        'webViewLink' => lp_safe_http_url($f['webViewLink'] ?? null) ?? '',
        'parentId' => $parent,
    ];
}

/** Valida el pageToken recibido (o null si no hay). Responde 400 si no es válido. */
function lp_dv_in_page_token(): string
{
    if (!isset($_GET['pageToken']) || $_GET['pageToken'] === '') {
        return '';
    }
    $pt = lp_drive_page_token($_GET['pageToken']);
    if ($pt === null) {
        jsonOut(['error' => 'pageToken no válido'], 400);
    }
    return $pt;
}

function lp_dv_out_page_token($t): ?string
{
    return (is_string($t) && $t !== '' && lp_drive_page_token($t) !== null) ? $t : null;
}

/** Lista de ids del cuerpo (máximo 100), validados. */
function lp_dv_body_ids(): array
{
    $body = getBody() ?: [];
    $ids = $body['ids'] ?? [];
    if (!is_array($ids) || !count($ids)) {
        $ids = !empty($body['id']) ? [$body['id']] : [];
    }
    if (!count($ids)) {
        jsonOut(['error' => 'ids requeridos'], 400);
    }
    if (count($ids) > 100) {
        jsonOut(['error' => 'Máximo 100 elementos'], 400);
    }
    $out = [];
    foreach ($ids as $raw) {
        $out[needDriveId($raw, false)] = true;
    }
    return array_keys($out);
}

/* ------------------------------------------------------------------ */
/* Búsqueda: constructor de consultas con lista blanca                 */
/* ------------------------------------------------------------------ */

/** Escapa un literal de la consulta de Drive: primero \ y después ' (el orden importa). */
function lp_dv_q_escape(string $s): string
{
    return str_replace(['\\', "'"], ['\\\\', "\\'"], $s);
}

/**
 * Tipos de archivo permitidos → condiciones de la consulta (se unen con OR).
 * Es una lista cerrada: el cliente solo envía las claves, nunca fragmentos de consulta.
 */
function lp_dv_types(): array
{
    $g = 'application/vnd.google-apps.';
    $o = 'application/vnd.openxmlformats-officedocument.';
    return [
        'folder' => ["mimeType = '{$g}folder'"],
        'document' => ["mimeType = '{$g}document'", "mimeType = '{$o}wordprocessingml.document'", "mimeType = 'application/msword'"],
        'spreadsheet' => ["mimeType = '{$g}spreadsheet'", "mimeType = '{$o}spreadsheetml.sheet'", "mimeType = 'application/vnd.ms-excel'"],
        'presentation' => ["mimeType = '{$g}presentation'", "mimeType = '{$o}presentationml.presentation'", "mimeType = 'application/vnd.ms-powerpoint'"],
        'pdf' => ["mimeType = 'application/pdf'"],
        'image' => ["mimeType contains 'image/'"],
        'video' => ["mimeType contains 'video/'"],
        'audio' => ["mimeType contains 'audio/'"],
        'archive' => [
            "mimeType = 'application/zip'", "mimeType = 'application/x-zip-compressed'", "mimeType = 'application/vnd.rar'",
            "mimeType = 'application/x-rar-compressed'", "mimeType = 'application/x-7z-compressed'", "mimeType = 'application/gzip'",
            "mimeType = 'application/x-gzip'", "mimeType = 'application/x-tar'", "mimeType = 'application/x-bzip2'",
        ],
    ];
}

/** 'YYYY-MM-DD' real (año 1990-2100) → DateTime UTC a medianoche, o null. */
function lp_dv_date($s): ?DateTime
{
    if (!is_string($s) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $s, $m)) {
        return null;
    }
    $y = (int)$m[1];
    if ($y < 1990 || $y > 2100 || !checkdate((int)$m[2], (int)$m[3], $y)) {
        return null;
    }
    $d = DateTime::createFromFormat('!Y-m-d', $s, new DateTimeZone('UTC'));
    return ($d && $d->format('Y-m-d') === $s) ? $d : null;
}

/** Entero en bytes (solo dígitos, hasta 13 cifras = ~9 TB) o null. */
function lp_dv_bytes($v): ?int
{
    if (!is_string($v) && !is_int($v)) {
        return null;
    }
    $s = (string)$v;
    return preg_match('/^\d{1,13}$/', $s) ? (int)$s : null;
}

/**
 * Valida los filtros y construye la consulta. Devuelve [q, error, sizeFilter]:
 *  - q: consulta de Drive (solo con operadores y tipos de la lista blanca; los textos del usuario van escapados).
 *  - error: mensaje 400 si algún filtro no es válido.
 *  - sizeFilter: [min|null, max|null] si hay filtro de tamaño. Drive no tiene operador de tamaño en `q`, así que se
 *    aplica en el servidor sobre el campo `size` de los resultados.
 */
function lp_dv_build_search(array $in): array
{
    $parts = ['trashed = false'];
    // Secciones «Destacados» y «Recientes» (se pintan en la misma tabla que la búsqueda)
    $scope = (string)($in['scope'] ?? '');
    if ($scope === 'starred') {
        $parts[] = 'starred = true';
    } elseif ($scope === 'recent') {
        // Decisión: «Recientes» = archivos (no carpetas) ordenados por modifiedTime desc. El `or` va entre
        // paréntesis: sin ellos Drive lo evalúa como (A and B and C) or D y devolvería también papelera y carpetas.
        $parts[] = "mimeType != 'application/vnd.google-apps.folder'";
        $parts[] = "('me' in owners or sharedWithMe = true)";
    }
    $text = lp_clean_text($in['q'] ?? '', 100);
    $mode = in_array($in['in'] ?? 'both', ['both', 'name', 'content'], true) ? ($in['in'] ?? 'both') : 'both';
    if ($text !== '') {
        $e = lp_dv_q_escape($text);
        if ($mode === 'name') {
            $parts[] = "name contains '" . $e . "'";
        } elseif ($mode === 'content') {
            $parts[] = "fullText contains '" . $e . "'";
        } else {
            $parts[] = "(name contains '" . $e . "' or fullText contains '" . $e . "')";
        }
    }

    // Tipos (lista blanca)
    $typesAll = lp_dv_types();
    $chosen = [];
    if (isset($in['types']) && $in['types'] !== '') {
        $raw = is_array($in['types']) ? $in['types'] : explode(',', (string)$in['types']);
        foreach ($raw as $k) {
            $k = is_string($k) ? trim($k) : '';
            if ($k === '') {
                continue;
            }
            if (!isset($typesAll[$k])) {
                return [null, 'Tipo de archivo no válido', null];
            }
            $chosen[$k] = true;
        }
    }
    $chosen = array_keys($chosen);

    // Fechas de modificación (UTC, extremos incluidos)
    $from = isset($in['from']) && $in['from'] !== '' ? lp_dv_date($in['from']) : null;
    $to = isset($in['to']) && $in['to'] !== '' ? lp_dv_date($in['to']) : null;
    if ((isset($in['from']) && $in['from'] !== '' && !$from) || (isset($in['to']) && $in['to'] !== '' && !$to)) {
        return [null, 'Fecha no válida (usa AAAA-MM-DD)', null];
    }
    if ($from && $to && $from > $to) {
        return [null, 'La fecha inicial es posterior a la final', null];
    }
    if ($from) {
        $parts[] = "modifiedTime >= '" . $from->format('Y-m-d') . "T00:00:00Z'";
    }
    if ($to) {
        $next = clone $to;
        $next->modify('+1 day');
        $parts[] = "modifiedTime < '" . $next->format('Y-m-d') . "T00:00:00Z'";
    }

    // Tamaño
    $min = isset($in['minSize']) && $in['minSize'] !== '' ? lp_dv_bytes($in['minSize']) : null;
    $max = isset($in['maxSize']) && $in['maxSize'] !== '' ? lp_dv_bytes($in['maxSize']) : null;
    if ((isset($in['minSize']) && $in['minSize'] !== '' && $min === null) || (isset($in['maxSize']) && $in['maxSize'] !== '' && $max === null)) {
        return [null, 'Tamaño no válido', null];
    }
    if ($min !== null && $max !== null && $min > $max) {
        return [null, 'El tamaño mínimo es mayor que el máximo', null];
    }
    $sizeFilter = ($min !== null || $max !== null) ? [$min, $max] : null;
    if ($sizeFilter !== null) {
        if ($chosen === ['folder']) {
            return [null, 'Las carpetas no tienen tamaño: quita el filtro de tamaño o el de carpetas', null];
        }
        $parts[] = "mimeType != 'application/vnd.google-apps.folder'";
    }

    if ($chosen) {
        $conds = [];
        foreach ($chosen as $k) {
            foreach ($typesAll[$k] as $c) {
                $conds[] = $c;
            }
        }
        $parts[] = '(' . implode(' or ', $conds) . ')';
    }

    // Ámbito: carpeta actual (hijos directos; Drive no busca de forma recursiva) o todo Drive
    $scope = ($in['scope'] ?? 'all') === 'folder' ? 'folder' : 'all';
    if ($scope === 'folder') {
        $fid = lp_drive_id($in['folderId'] ?? 'root');
        if ($fid === null) {
            return [null, 'Carpeta no válida', null];
        }
        $parts[] = "'" . $fid . "' in parents";
    }

    // «Destacados» y «Recientes» ya son un criterio por sí mismos
    $fixedScope = in_array((string)($in['scope'] ?? ''), ['starred', 'recent'], true);
    if (!$fixedScope && $text === '' && !$chosen && !$from && !$to && $sizeFilter === null) {
        return [null, 'Indica al menos un criterio de búsqueda', null];
    }
    return [implode(' and ', $parts), null, ['size' => $sizeFilter, 'text' => $text !== '']];
}

/* ------------------------------------------------------------------ */
/* Compartir por enlace                                                */
/* ------------------------------------------------------------------ */

const LP_DV_ROLE_TO_LEVEL = ['reader' => 'view', 'commenter' => 'comment', 'writer' => 'edit', 'fileOrganizer' => 'edit', 'organizer' => 'edit'];
const LP_DV_LEVEL_TO_ROLE = ['view' => 'reader', 'comment' => 'commenter', 'edit' => 'writer'];

/** GET files/{id} con permisos. Devuelve [código, datos|null, raw]. */
function lp_dv_share_fetch(string $userDir, string $fileId): array
{
    $fields = 'id,name,mimeType,webViewLink,shared,capabilities/canShare,permissions(id,type,role,allowFileDiscovery)';
    list($code, $raw) = driveCall($userDir, 'GET', LP_DV_API . 'files/' . rawurlencode($fileId) . '?supportsAllDrives=true&fields=' . rawurlencode($fields));
    return [$code, $code < 400 ? (json_decode((string)$raw, true) ?: []) : null, $raw];
}

/** Estado público (sin correos ni nombres de otras personas). */
function lp_dv_share_public(array $d): array
{
    $level = 'restricted';
    $anyone = null;
    $people = 0;
    $domain = false;
    $visible = array_key_exists('permissions', $d) && is_array($d['permissions']);
    foreach (($visible ? $d['permissions'] : []) as $p) {
        if (!is_array($p)) {
            continue;
        }
        $type = (string)($p['type'] ?? '');
        if ($type === 'anyone' && $anyone === null) {
            $anyone = $p;
        } elseif ($type === 'domain') {
            $domain = true;
        } elseif (($type === 'user' || $type === 'group') && ($p['role'] ?? '') !== 'owner') {
            $people++;
        }
    }
    if ($anyone !== null) {
        $level = LP_DV_ROLE_TO_LEVEL[(string)($anyone['role'] ?? '')] ?? 'unknown';
    } elseif (!$visible) {
        $level = 'unknown'; // sin permiso para ver la lista de permisos: no se puede afirmar que esté restringido
    }
    $canShare = isset($d['capabilities']['canShare']) ? (bool)$d['capabilities']['canShare'] : null;
    return [
        'id' => (string)($d['id'] ?? ''),
        'name' => lp_clean_text($d['name'] ?? '', 255),
        'webViewLink' => lp_safe_http_url($d['webViewLink'] ?? null) ?? '',
        'level' => $level,
        'discoverable' => $anyone !== null ? !empty($anyone['allowFileDiscovery']) : false,
        'permissionId' => ($anyone !== null && isset($anyone['id']) && preg_match('/^[A-Za-z0-9_-]{1,128}$/', (string)$anyone['id'])) ? (string)$anyone['id'] : '',
        'sharedWithPeople' => $people,
        'domainAccess' => $domain,
        'canShare' => $canShare,
        'permissionsVisible' => $visible,
    ];
}

/* ------------------------------------------------------------------ */
/* Enrutador                                                           */
/* ------------------------------------------------------------------ */

function lp_dv_route(string $method, array $segments, string $userDir): void
{
    $action = $segments[1] ?? '';
    if (!in_array($action, LP_DV_ACTIONS, true)) {
        return; // no es de este módulo: sigue _drive.php
    }

    // ----- Papelera: listado -----
    if ($action === 'trash' && $method === 'GET') {
        lp_dv_need_rate($userDir, 'view', 120, 600);
        $params = [
            'q' => 'trashed = true',
            'pageSize' => 100,
            'orderBy' => 'modifiedTime desc',
            'fields' => 'nextPageToken,files(' . LP_DV_FIELDS . ')',
        ];
        $pt = lp_dv_in_page_token();
        if ($pt !== '') {
            $params['pageToken'] = $pt;
        }
        list($code, $raw) = driveCall($userDir, 'GET', LP_DV_API . 'files?' . http_build_query($params));
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudo leer la papelera');
        }
        $data = json_decode((string)$raw, true) ?: [];
        $files = [];
        foreach (($data['files'] ?? []) as $f) {
            // Los hijos de una carpeta en la papelera también salen como trashed: solo se muestra lo que el usuario envió.
            if (isset($f['explicitlyTrashed']) && $f['explicitlyTrashed'] === false) {
                continue;
            }
            $o = is_array($f) ? lp_dv_file($f) : null;
            if ($o !== null) {
                $files[] = $o;
            }
        }
        jsonOut(['files' => $files, 'nextPageToken' => lp_dv_out_page_token($data['nextPageToken'] ?? null), 'source' => 'google_drive']);
    }

    // ----- Destacar / quitar estrella -----
    if ($action === 'star' && $method === 'POST') {
        lp_dv_need_write();
        lp_dv_need_rate($userDir, 'trashwrite', 60, 600);
        $body = getBody();
        $starred = !is_array($body) || !array_key_exists('starred', $body) || !empty($body['starred']);
        $ids = lp_dv_body_ids();
        $results = [];
        foreach ($ids as $id) {
            list($code, $raw) = driveCall($userDir, 'PATCH', LP_DV_API . 'files/' . rawurlencode($id) . '?supportsAllDrives=true&fields=id,starred', ['starred' => $starred]);
            $results[] = ['id' => $id, 'ok' => $code === 200, 'code' => $code];
        }
        jsonOut(['ok' => true, 'starred' => $starred, 'results' => $results]);
    }

    // ----- Papelera: restaurar -----
    if ($action === 'restore' && $method === 'POST') {
        lp_dv_need_write();
        lp_dv_need_rate($userDir, 'trashwrite', 60, 600);
        $ids = lp_dv_body_ids();
        $results = [];
        foreach ($ids as $id) {
            list($code, $raw) = driveCall($userDir, 'PATCH', LP_DV_API . 'files/' . rawurlencode($id) . '?supportsAllDrives=true&fields=id,trashed', ['trashed' => false]);
            $results[] = ['id' => $id, 'ok' => $code === 200, 'code' => $code];
        }
        @unlink(userFile($userDir, 'foldersize'));
        jsonOut(['ok' => true, 'restored' => true, 'results' => $results]);
    }

    // ----- Papelera: borrar definitivamente (nunca algo que no esté ya en la papelera) -----
    if ($action === 'purge' && $method === 'POST') {
        lp_dv_need_write();
        lp_dv_need_rate($userDir, 'trashwrite', 60, 600);
        $ids = lp_dv_body_ids();
        $results = [];
        foreach ($ids as $id) {
            list($gc, $graw) = driveCall($userDir, 'GET', LP_DV_API . 'files/' . rawurlencode($id) . '?supportsAllDrives=true&fields=id,trashed');
            if ($gc >= 400) {
                $results[] = ['id' => $id, 'ok' => $gc === 404, 'code' => $gc, 'gone' => $gc === 404];
                continue;
            }
            $g = json_decode((string)$graw, true) ?: [];
            if (empty($g['trashed'])) {
                $results[] = ['id' => $id, 'ok' => false, 'code' => 409, 'error' => 'not_trashed'];
                continue;
            }
            list($code, $raw) = driveCall($userDir, 'DELETE', LP_DV_API . 'files/' . rawurlencode($id) . '?supportsAllDrives=true');
            $results[] = ['id' => $id, 'ok' => $code === 204 || $code === 200 || $code === 404, 'code' => $code];
        }
        @unlink(userFile($userDir, 'foldersize'));
        jsonOut(['ok' => true, 'purged' => true, 'results' => $results]);
    }

    // ----- Papelera: vaciar -----
    if ($action === 'empty-trash' && $method === 'POST') {
        lp_dv_need_write();
        lp_dv_need_rate($userDir, 'emptytrash', 5, 600);
        $body = getBody() ?: [];
        if (($body['confirm'] ?? false) !== true) {
            jsonOut(['error' => 'Falta la confirmación', 'code' => 'confirm_required'], 400);
        }
        list($code, $raw) = driveCall($userDir, 'DELETE', LP_DV_API . 'files/trash');
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudo vaciar la papelera');
        }
        @unlink(userFile($userDir, 'foldersize'));
        jsonOut(['ok' => true, 'emptied' => true]);
    }

    // ----- Archivos grandes: por espacio real, de mayor a menor -----
    if ($action === 'large' && $method === 'GET') {
        lp_dv_need_rate($userDir, 'view', 120, 600);
        // Solo archivos propios (consumen la cuota del usuario); las carpetas no ocupan espacio por sí mismas.
        $params = [
            'q' => "'me' in owners and trashed = false and mimeType != 'application/vnd.google-apps.folder'",
            'pageSize' => 50,
            'orderBy' => 'quotaBytesUsed desc',
            'fields' => 'nextPageToken,files(' . LP_DV_FIELDS . ')',
        ];
        $pt = lp_dv_in_page_token();
        if ($pt !== '') {
            $params['pageToken'] = $pt;
        }
        list($code, $raw) = driveCall($userDir, 'GET', LP_DV_API . 'files?' . http_build_query($params));
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudieron leer los archivos');
        }
        $data = json_decode((string)$raw, true) ?: [];
        $files = [];
        foreach (($data['files'] ?? []) as $f) {
            $o = is_array($f) ? lp_dv_file($f) : null;
            if ($o !== null) {
                $files[] = $o;
            }
        }
        jsonOut(['files' => $files, 'nextPageToken' => lp_dv_out_page_token($data['nextPageToken'] ?? null), 'source' => 'google_drive']);
    }

    // ----- Almacenamiento -----
    if ($action === 'storage' && $method === 'GET') {
        lp_dv_need_rate($userDir, 'view', 120, 600);
        list($code, $raw) = driveCall($userDir, 'GET', LP_DV_API . 'about?fields=storageQuota');
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudo leer el almacenamiento');
        }
        $q = (json_decode((string)$raw, true) ?: [])['storageQuota'] ?? [];
        $n = function ($k) use ($q) {
            return (isset($q[$k]) && is_numeric($q[$k])) ? (int)$q[$k] : null;
        };
        jsonOut([
            'limit' => $n('limit'), // null = sin límite (cuentas de Workspace con espacio compartido)
            'usage' => $n('usage'),
            'usageInDrive' => $n('usageInDrive'),
            'usageInTrash' => $n('usageInDriveTrash'),
            'scope' => lp_dv_scope_name(),
        ]);
    }

    // ----- Búsqueda -----
    if ($action === 'search' && $method === 'GET') {
        lp_dv_need_rate($userDir, 'search', 90, 600);
        list($q, $err, $meta) = lp_dv_build_search($_GET);
        if ($err !== null) {
            jsonOut(['error' => $err, 'code' => 'bad_filter'], 400);
        }
        $size = $meta['size'];
        $pageToken = lp_dv_in_page_token();
        $params = [
            'q' => $q,
            'pageSize' => $size !== null ? 100 : 50,
            'fields' => 'nextPageToken,files(' . LP_DV_FIELDS . ')',
        ];
        if (!$meta['text']) {
            $params['orderBy'] = 'modifiedTime desc'; // con texto se deja el orden por relevancia de Drive
        }
        $matched = [];
        $skipped = 0;
        $next = null;
        $loops = 0;
        $deadline = time() + 10;
        do {
            $p = $params;
            if ($pageToken !== '') {
                $p['pageToken'] = $pageToken;
            }
            list($code, $raw) = driveCall($userDir, 'GET', LP_DV_API . 'files?' . http_build_query($p));
            if ($code >= 400) {
                lp_dv_fail($code, $raw, 'No se pudo buscar en Drive');
            }
            $data = json_decode((string)$raw, true) ?: [];
            foreach (($data['files'] ?? []) as $f) {
                $o = is_array($f) ? lp_dv_file($f) : null;
                if ($o === null) {
                    continue;
                }
                if ($size !== null) {
                    // El tamaño solo se evalúa en archivos que lo tienen; los demás (p. ej. Documentos de Google) no pueden
                    // cumplir un rango de tamaño y se descartan, contándolos para avisar al usuario.
                    if (!$o['hasSize']) {
                        $skipped++;
                        continue;
                    }
                    if (($size[0] !== null && $o['size'] < $size[0]) || ($size[1] !== null && $o['size'] > $size[1])) {
                        continue;
                    }
                }
                $matched[] = $o;
            }
            $next = lp_dv_out_page_token($data['nextPageToken'] ?? null);
            $pageToken = (string)$next;
            $loops++;
            // Con filtro de tamaño una página de Drive puede quedar casi vacía: se encadenan hasta llenar o agotar el tiempo.
        } while ($size !== null && $next !== null && count($matched) < 50 && $loops < 5 && time() < $deadline);
        jsonOut([
            'files' => $matched,
            'nextPageToken' => $next,
            'noSizeSkipped' => $skipped,
            'scope' => lp_dv_scope_name(),
            'source' => 'google_drive',
        ]);
    }

    // ----- Compartir: estado -----
    if ($action === 'share' && $method === 'GET') {
        lp_dv_need_rate($userDir, 'share', 60, 600);
        $fileId = needDriveId($_GET['id'] ?? '', false);
        list($code, $d, $raw) = lp_dv_share_fetch($userDir, $fileId);
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudo leer el estado de compartición', 'share');
        }
        jsonOut(['ok' => true, 'share' => lp_dv_share_public($d)]);
    }

    // ----- Compartir: cambiar el nivel de acceso por enlace -----
    if ($action === 'share' && $method === 'POST') {
        lp_dv_need_write();
        lp_dv_need_rate($userDir, 'share', 60, 600);
        $body = getBody() ?: [];
        $fileId = needDriveId($body['id'] ?? '', false);
        $level = (string)($body['level'] ?? '');
        if (!in_array($level, ['restricted', 'view', 'comment', 'edit'], true)) {
            jsonOut(['error' => 'Nivel de acceso no válido', 'code' => 'bad_level'], 400);
        }
        if ($level === 'edit' && ($body['confirmEdit'] ?? false) !== true) {
            jsonOut(['error' => 'Falta confirmar el permiso de edición', 'code' => 'edit_confirm_required'], 400);
        }
        list($code, $d, $raw) = lp_dv_share_fetch($userDir, $fileId);
        if ($code >= 400) {
            lp_dv_fail($code, $raw, 'No se pudo leer el estado de compartición', 'share');
        }
        $cur = lp_dv_share_public($d);
        if ($cur['canShare'] === false) {
            jsonOut(['error' => 'No tienes permiso para cambiar cómo se comparte este archivo.', 'code' => 'share_forbidden', 'share' => $cur], 403);
        }
        if ($cur['level'] === 'unknown') {
            jsonOut(['error' => 'No se pueden leer los permisos de este archivo, así que no se puede cambiar su enlace con seguridad.', 'code' => 'share_unknown', 'share' => $cur], 409);
        }

        $base = LP_DV_API . 'files/' . rawurlencode($fileId) . '/permissions';
        $pid = $cur['permissionId'];
        $role = LP_DV_LEVEL_TO_ROLE[$level] ?? '';
        $unchanged = ($cur['level'] === $level && ($level === 'restricted' || !$cur['discoverable']));
        if (!$unchanged) {
            if ($level === 'restricted') {
                // Quita solo el acceso público por enlace; los permisos de personas concretas no se tocan.
                list($c2, $r2) = driveCall($userDir, 'DELETE', $base . '/' . rawurlencode($pid) . '?supportsAllDrives=true');
                if ($c2 >= 400 && $c2 !== 404) {
                    lp_dv_fail($c2, $r2, 'No se pudo dejar de compartir', 'share');
                }
            } elseif ($pid !== '' && !$cur['discoverable']) {
                list($c2, $r2) = driveCall($userDir, 'PATCH', $base . '/' . rawurlencode($pid) . '?supportsAllDrives=true', ['role' => $role]);
                if ($c2 >= 400) {
                    lp_dv_fail($c2, $r2, 'No se pudo cambiar el permiso', 'share');
                }
            } else {
                if ($pid !== '') {
                    // Estaba visible en búsquedas: se recrea con allowFileDiscovery=false
                    list($c1, $r1) = driveCall($userDir, 'DELETE', $base . '/' . rawurlencode($pid) . '?supportsAllDrives=true');
                    if ($c1 >= 400 && $c1 !== 404) {
                        lp_dv_fail($c1, $r1, 'No se pudo cambiar el permiso', 'share');
                    }
                }
                list($c2, $r2) = driveCall($userDir, 'POST', $base . '?supportsAllDrives=true', [
                    'type' => 'anyone',
                    'role' => $role,
                    'allowFileDiscovery' => false,
                ]);
                if ($c2 >= 400) {
                    lp_dv_fail($c2, $r2, 'No se pudo compartir', 'share');
                }
            }
        }

        // Nada se da por hecho: se vuelve a leer de Google y solo se responde ok si el estado coincide con lo pedido.
        list($c3, $d3, $r3) = lp_dv_share_fetch($userDir, $fileId);
        if ($c3 >= 400) {
            lp_dv_fail($c3, $r3, 'No se pudo comprobar el resultado', 'share');
        }
        $after = lp_dv_share_public($d3);
        if ($after['level'] !== $level) {
            jsonOut([
                'error' => 'Google no ha aplicado el cambio. El estado real del archivo es otro.',
                'code' => 'share_unconfirmed',
                'share' => $after,
            ], 502);
        }
        jsonOut(['ok' => true, 'share' => $after]);
    }
}

lp_ext_route('drive', function ($method, $segments, $userSub, $userDir) {
    lp_dv_route((string)$method, (array)$segments, (string)$userDir);
});

// «Restablecer datos»: borra el contador de límites de uso de este módulo
lp_ext_on('wipe', function ($userSub, $userDir) {
    @unlink(userFile((string)$userDir, 'driverl'));
});
