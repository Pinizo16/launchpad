<?php
/**
 * Launchpad — ZIP por tandas (sin compresión, con zip64) mediante trabajos reanudables.
 * Cada archivo se descarga de Drive por tramos directamente dentro del ZIP en disco,
 * sin copias intermedias, y el cliente va pidiendo tandas respetando el límite de E/S.
 * Compatible con PHP 7.4+.
 */
if (defined('LP_ZIP_LOADED')) {
    return;
}
define('LP_ZIP_LOADED', true);

define('LP_ZIP_MAX_FILE', 9 * 1024 * 1024 * 1024);   // 9 GiB por archivo
define('LP_ZIP_CHUNK', 16 * 1024 * 1024);            // tramo por petición a Drive
define('LP_ZIP_TICK_SECONDS', 14);                   // duración máxima de una tanda
define('LP_ZIP_TICK_BYTES', 32 * 1024 * 1024);       // bytes máximos por tanda
define('LP_ZIP_JOB_TTL', 86400);                     // TTL genérico job.json
define('LP_ZIP_READY_TTL', 1800);                    // ZIP listo: 30 min
define('LP_ZIP_MAX_ENTRIES', 3000);
define('LP_ZIP_MAX_JOBS', 2);
define('LP_ZIP_DEFAULT_KBPS', 4200);                 // cuota global por defecto (~70 % de 6 MB/s)
define('LP_ZIP_SOLO_KBPS', 4800);                    // un solo usuario descargando
define('LP_ZIP_MAX_RETRIES', 6);

/* ------------------------------------------------------------------ */
/* Ritmo de E/S                                                        */
/* ------------------------------------------------------------------ */

/** Bytes por segundo permitidos (0 = sin límite). Configurable con zip_rate_kbps. */
function lp_zip_rate_bytes(): int
{
    $c = lp_config();
    $kb = isset($c['zip_rate_kbps']) ? (int)$c['zip_rate_kbps'] : LP_ZIP_DEFAULT_KBPS;
    return $kb <= 0 ? 0 : $kb * 1024;
}

/** Estado global de trabajos ZIP (todos los usuarios). */
function lp_zip_global_path(): string
{
    return lp_data_dir() . '/zip-global.json';
}

function lp_zip_global_load(): array
{
    $r = lp_read_json_file(lp_zip_global_path());
    if ($r['ok'] && is_array($r['data'])) {
        return $r['data'];
    }
    return ['jobs' => [], 'updated' => time()];
}

function lp_zip_global_save(array $g): void
{
    $g['updated'] = time();
    lp_write_atomic(lp_zip_global_path(), lp_json_encode($g));
}

/** Registra o actualiza un trabajo en la cola global. */
function lp_zip_global_touch(string $userSub, string $jobId, string $phase, int $bytesDone = 0, int $bytesTotal = 0): void
{
    $g = lp_zip_global_load();
    if (!isset($g['jobs']) || !is_array($g['jobs'])) {
        $g['jobs'] = [];
    }
    $key = $userSub . ':' . $jobId;
    $prev = isset($g['jobs'][$key]) && is_array($g['jobs'][$key]) ? $g['jobs'][$key] : [];
    $g['jobs'][$key] = [
        'user' => $userSub,
        'job' => $jobId,
        'phase' => $phase,
        'bytesDone' => $bytesDone,
        'bytesTotal' => $bytesTotal,
        'readyAt' => ($phase === 'ready') ? (int)($prev['readyAt'] ?? time()) : 0,
        'updated' => time(),
    ];
    // Poda entradas viejas
    foreach ($g['jobs'] as $k => $j) {
        if (!is_array($j)) {
            unset($g['jobs'][$k]);
            continue;
        }
        $age = time() - (int)($j['updated'] ?? 0);
        if ($age > LP_ZIP_JOB_TTL) {
            unset($g['jobs'][$k]);
        }
    }
    lp_zip_global_save($g);
}

function lp_zip_global_remove(string $userSub, string $jobId): void
{
    $g = lp_zip_global_load();
    $key = $userSub . ':' . $jobId;
    if (isset($g['jobs'][$key])) {
        unset($g['jobs'][$key]);
        lp_zip_global_save($g);
    }
}

/**
 * Cuota de bytes/s para este trabajo según cuántos ZIP activos hay.
 * Varios usuarios: se reparte la cuota global (round-robin implícito por ticks intercalados).
 * Un solo usuario en descarga/preparación: cuota alta (SOLO).
 */
function lp_zip_fair_rate_bytes(string $userSub, string $jobId): int
{
    $base = lp_zip_rate_bytes();
    if ($base <= 0) {
        return 0;
    }
    $g = lp_zip_global_load();
    $active = 0;
    foreach (($g['jobs'] ?? []) as $j) {
        if (!is_array($j)) {
            continue;
        }
        $ph = (string)($j['phase'] ?? '');
        if (in_array($ph, ['scan', 'download'], true)) {
            $active++;
        }
    }
    if ($active <= 1) {
        $solo = defined('LP_ZIP_SOLO_KBPS') ? LP_ZIP_SOLO_KBPS * 1024 : $base;
        return max($base, $solo);
    }
    return max(256 * 1024, (int)floor($base / $active));
}

/** Limpia ZIP listos > 30 min y jobs huérfanos en todos los usuarios. */
function lp_zip_global_cleanup(): array
{
    $removed = 0;
    $usersDir = lp_users_dir();
    if (!is_dir($usersDir)) {
        return ['removed' => 0];
    }
    $now = time();
    foreach (scandir($usersDir) ?: [] as $sub) {
        if ($sub === '.' || $sub === '..' || !is_dir($usersDir . '/' . $sub)) {
            continue;
        }
        $userDir = $usersDir . '/' . $sub;
        $base = $userDir . '/zipjobs';
        if (!is_dir($base)) {
            continue;
        }
        foreach (scandir($base) ?: [] as $id) {
            if ($id === '.' || $id === '..' || !lp_zipjob_valid_id($id)) {
                continue;
            }
            $dir = $base . '/' . $id;
            $job = lp_zipjob_load($userDir, $id);
            if ($job === null) {
                lp_rrmdir($dir);
                $removed++;
                lp_zip_global_remove($sub, $id);
                continue;
            }
            $phase = (string)($job['phase'] ?? '');
            $updated = (int)($job['updated'] ?? 0);
            $readyAt = (int)($job['readyAt'] ?? $updated);
            $drop = false;
            if ($phase === 'ready' && ($now - $readyAt) > LP_ZIP_READY_TTL) {
                $drop = true;
            } elseif ($phase === 'error' && ($now - $updated) > 600) {
                $drop = true;
            } elseif (($now - $updated) > LP_ZIP_JOB_TTL) {
                $drop = true;
            } elseif (!empty($job['deliveredAt']) && ($now - (int)$job['deliveredAt']) > 120) {
                $drop = true;
            }
            if ($drop) {
                lp_rrmdir($dir);
                $removed++;
                lp_zip_global_remove($sub, $id);
            }
        }
        lp_zipjob_cleanup($userDir);
    }
    return ['removed' => $removed];
}

/* ------------------------------------------------------------------ */
/* CRC-32 combinado (el CRC de un archivo se calcula por tramos)       */
/* ------------------------------------------------------------------ */

function lp_gf2_times(array $mat, int $vec): int
{
    $sum = 0;
    $i = 0;
    while ($vec) {
        if ($vec & 1) {
            $sum ^= $mat[$i];
        }
        $vec >>= 1;
        $i++;
    }
    return $sum;
}

function lp_gf2_square(array $mat): array
{
    $sq = [];
    for ($n = 0; $n < 32; $n++) {
        $sq[$n] = lp_gf2_times($mat, $mat[$n]);
    }
    return $sq;
}

function lp_crc32_combine(int $crc1, int $crc2, int $len2): int
{
    if ($len2 <= 0) {
        return $crc1;
    }
    $odd = [0xEDB88320];
    $row = 1;
    for ($n = 1; $n < 32; $n++) {
        $odd[$n] = $row;
        $row <<= 1;
    }
    $even = lp_gf2_square($odd);
    $odd = lp_gf2_square($even);
    do {
        $even = lp_gf2_square($odd);
        if ($len2 & 1) {
            $crc1 = lp_gf2_times($even, $crc1);
        }
        $len2 >>= 1;
        if ($len2 === 0) {
            break;
        }
        $odd = lp_gf2_square($even);
        if ($len2 & 1) {
            $crc1 = lp_gf2_times($odd, $crc1);
        }
        $len2 >>= 1;
    } while ($len2 !== 0);
    return ($crc1 ^ $crc2) & 0xFFFFFFFF;
}

function lp_crc32_of(string $data): int
{
    return (int)hexdec(hash('crc32b', $data));
}

/* ------------------------------------------------------------------ */
/* Estructuras del formato ZIP (sin compresión)                        */
/* ------------------------------------------------------------------ */

function lp_zip_dos_time(int $ts): array
{
    $p = array_map('intval', explode(' ', gmdate('Y n j G i s', $ts > 0 ? $ts : time())));
    if ($p[0] < 1980) {
        $p = [1980, 1, 1, 0, 0, 0];
    }
    $time = ($p[3] << 11) | ($p[4] << 5) | intdiv($p[5], 2);
    $date = (($p[0] - 1980) << 9) | ($p[1] << 5) | $p[2];
    return [$time, $date];
}

/** Cabecera local; el CRC (posición 14) se rellena al terminar el archivo. */
function lp_zip_local_header(string $name, int $size, int $crc, int $time, int $date, bool $z64): string
{
    $extra = $z64 ? pack('vvPP', 0x0001, 16, $size, $size) : '';
    $hdr = pack(
        'VvvvvvVVVvv',
        0x04034b50,
        $z64 ? 45 : 20,
        0x0800,
        0,
        $time,
        $date,
        $crc,
        $z64 ? 0xFFFFFFFF : $size,
        $z64 ? 0xFFFFFFFF : $size,
        strlen($name),
        strlen($extra)
    );
    return $hdr . $name . $extra;
}

function lp_zip_central_entry(array $e): string
{
    $needSize = $e['size'] >= 0xFFFFFFFF;
    $needOff = $e['off'] >= 0xFFFFFFFF;
    $data = '';
    if ($needSize) {
        $data .= pack('PP', $e['size'], $e['size']);
    }
    if ($needOff) {
        $data .= pack('P', $e['off']);
    }
    $extra = $data === '' ? '' : pack('vv', 0x0001, strlen($data)) . $data;
    $ver = ($needSize || $needOff) ? 45 : 20;
    return pack(
        'VvvvvvvVVVvvvvvVV',
        0x02014b50,
        $ver,
        $ver,
        0x0800,
        0,
        $e['time'],
        $e['date'],
        $e['crc'],
        $needSize ? 0xFFFFFFFF : $e['size'],
        $needSize ? 0xFFFFFFFF : $e['size'],
        strlen($e['name']),
        strlen($extra),
        0,
        0,
        0,
        0,
        $needOff ? 0xFFFFFFFF : $e['off']
    ) . $e['name'] . $extra;
}

function lp_zip_end_record(int $count, int $cdSize, int $cdOffset): string
{
    $z64 = $count >= 0xFFFF || $cdSize >= 0xFFFFFFFF || $cdOffset >= 0xFFFFFFFF;
    $out = '';
    if ($z64) {
        $out .= pack('VPvvVVPPPP', 0x06064b50, 44, 45, 45, 0, 0, $count, $count, $cdSize, $cdOffset);
        $out .= pack('VVPV', 0x07064b50, 0, $cdOffset + $cdSize, 1);
    }
    $out .= pack(
        'VvvvvVVv',
        0x06054b50,
        0,
        0,
        $z64 ? 0xFFFF : $count,
        $z64 ? 0xFFFF : $count,
        $z64 ? 0xFFFFFFFF : $cdSize,
        $z64 ? 0xFFFFFFFF : $cdOffset,
        0
    );
    return $out;
}

/* ------------------------------------------------------------------ */
/* Trabajos: almacenamiento                                            */
/* ------------------------------------------------------------------ */

function lp_zipjob_valid_id($id): bool
{
    return is_string($id) && preg_match('/^[a-f0-9]{32}$/', $id) === 1;
}

function lp_zipjob_dir(string $userDir, string $id): string
{
    return $userDir . '/zipjobs/' . $id;
}

function lp_rrmdir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    foreach (scandir($dir) ?: [] as $f) {
        if ($f === '.' || $f === '..') {
            continue;
        }
        $p = $dir . '/' . $f;
        if (is_dir($p) && !is_link($p)) {
            lp_rrmdir($p);
        } else {
            @unlink($p);
        }
    }
    @rmdir($dir);
}

function lp_zipjob_load(string $userDir, string $id): ?array
{
    $r = lp_read_json_file(lp_zipjob_dir($userDir, $id) . '/job.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : null;
}

function lp_zipjob_save(string $dir, array $job): void
{
    $job['updated'] = time();
    if (!lp_write_atomic($dir . '/job.json', lp_json_encode($job))) {
        throw new RuntimeException('No se pudo guardar el estado del trabajo');
    }
}

/** Borra trabajos caducados o fallidos y devuelve cuántos siguen en curso o pendientes de descarga. */
function lp_zipjob_cleanup(string $userDir): int
{
    $base = $userDir . '/zipjobs';
    $active = 0;
    if (!is_dir($base)) {
        return 0;
    }
    foreach (scandir($base) ?: [] as $id) {
        if (!lp_zipjob_valid_id($id)) {
            continue;
        }
        $dir = $base . '/' . $id;
        $m = @filemtime($dir . '/job.json');
        $age = $m === false ? PHP_INT_MAX : time() - $m;
        $job = $age <= LP_ZIP_JOB_TTL ? lp_zipjob_load($userDir, $id) : null;
        if ($job === null || ($job['phase'] === 'error' && $age > 600)) {
            lp_rrmdir($dir);
        } elseif ($job['phase'] !== 'error') {
            $active++;
        }
    }
    return $active;
}

function lp_zipjob_skip(array &$job, string $name, string $reason): void
{
    if (count($job['stats']['skipped']) < 200) {
        $job['stats']['skipped'][] = ['name' => $name, 'reason' => $reason];
    }
}

function lp_zipjob_public(array $job, int $waitMs = 0): array
{
    $cur = null;
    if ($job['phase'] === 'download' && isset($job['files'][$job['cur']])) {
        $f = $job['files'][$job['cur']];
        $cur = ['name' => $f['rel'], 'written' => (int)$f['written'], 'size' => $f['size']];
    }
    return [
        'ok' => true,
        'job' => $job['id'],
        'phase' => $job['phase'],
        'name' => $job['name'] . '.zip',
        'filesTotal' => count($job['files']),
        'filesDone' => (int)$job['cur'],
        'bytesTotal' => (int)$job['stats']['bytesTotal'],
        'bytesDone' => (int)$job['stats']['bytesDone'],
        'zipSize' => (int)$job['zipSize'],
        'current' => $cur,
        'skipped' => array_slice($job['stats']['skipped'], 0, 20),
        'skippedCount' => count($job['stats']['skipped']),
        'retry' => (int)$job['fails'],
        'error' => $job['error'],
        'waitMs' => $waitMs,
    ];
}

function lp_zipjob_start(string $userDir, array $ids, bool $flat): array
{
    if (lp_zipjob_cleanup($userDir) >= LP_ZIP_MAX_JOBS) {
        jsonOut(['error' => 'Ya hay ' . LP_ZIP_MAX_JOBS . ' ZIP en preparación. Espera a que terminen o cancélalos.', 'code' => 'zip_busy'], 429);
    }
    $id = bin2hex(random_bytes(16));
    $dir = lp_zipjob_dir($userDir, $id);
    lp_mkdir($dir);
    $job = [
        'id' => $id, 'created' => time(), 'updated' => time(), 'phase' => 'scan',
        'name' => $flat ? 'carpeta' : 'launchpad-download', 'flat' => $flat,
        'rootsPending' => array_values($ids), 'folders' => [], 'files' => [], 'used' => [],
        'cur' => 0, 'zipSize' => 0, 'calls' => 0, 'fails' => 0, 'wait' => 0, 'error' => null,
        'stats' => ['bytesTotal' => 0, 'bytesDone' => 0, 'skipped' => []],
    ];
    lp_zipjob_save($dir, $job);
    return $job;
}

/* ------------------------------------------------------------------ */
/* Fase 1: inventario de archivos (por tandas)                         */
/* ------------------------------------------------------------------ */

function lp_zipjob_add_entry(array &$job, array $m, string $parentPath, bool $flatRoot): void
{
    $id = $m['id'] ?? '';
    if (lp_drive_id($id) === null || $id === 'root') {
        return;
    }
    $name = (string)($m['name'] ?? $id);
    $mime = (string)($m['mimeType'] ?? '');
    $seg = lp_zip_segment($name);

    if ($mime === 'application/vnd.google-apps.folder') {
        $path = $flatRoot ? '' : ltrim($parentPath . '/' . $seg, '/');
        if (substr_count($path, '/') >= 12) {
            lp_zipjob_skip($job, $name, 'Carpeta demasiado profunda');
            return;
        }
        $job['folders'][] = ['id' => $id, 'path' => $path, 'token' => ''];
        return;
    }
    if (count($job['files']) >= LP_ZIP_MAX_ENTRIES) {
        lp_zipjob_skip($job, $name, 'Demasiados archivos (máximo ' . LP_ZIP_MAX_ENTRIES . ')');
        return;
    }
    $size = null;
    $export = null;
    if (strpos($mime, 'application/vnd.google-apps.') === 0) {
        $exportable = [
            'application/vnd.google-apps.document',
            'application/vnd.google-apps.spreadsheet',
            'application/vnd.google-apps.presentation',
        ];
        if (!in_array($mime, $exportable, true)) {
            lp_zipjob_skip($job, $name, $mime === 'application/vnd.google-apps.shortcut' ? 'Acceso directo' : 'Tipo de Google no exportable');
            return;
        }
        $export = 'application/pdf';
        if (!preg_match('/\.pdf$/i', $seg)) {
            $seg .= '.pdf';
        }
    } else {
        $size = isset($m['size']) ? (int)$m['size'] : 0;
        if ($size > LP_ZIP_MAX_FILE) {
            lp_zipjob_skip($job, $name, 'Supera el máximo de 9 GB');
            return;
        }
    }
    $rel = ltrim($parentPath . '/' . $seg, '/');
    $final = $rel;
    $n = 1;
    $slash = strrpos($rel, '/');
    $dirPart = $slash === false ? '' : substr($rel, 0, $slash + 1);
    $basePart = $slash === false ? $rel : substr($rel, $slash + 1);
    while (isset($job['used'][strtolower($final)])) {
        $n++;
        $dot = strrpos($basePart, '.');
        $final = ($dot !== false && $dot > 0)
            ? $dirPart . substr($basePart, 0, $dot) . ' (' . $n . ')' . substr($basePart, $dot)
            : $dirPart . $basePart . ' (' . $n . ')';
    }
    $job['used'][strtolower($final)] = 1;
    $job['files'][] = [
        'id' => $id, 'rel' => $final, 'size' => $size, 'export' => $export,
        'mtime' => isset($m['modifiedTime']) ? (int)strtotime((string)$m['modifiedTime']) : time(),
        'state' => 'pending', 'crc' => 0, 'off' => 0, 'written' => 0, 'z64' => false,
    ];
    if ($size !== null) {
        $job['stats']['bytesTotal'] += $size;
    }
}

/** Devuelve true cuando el inventario está completo. */
function lp_zipjob_scan(array &$job, string $userDir, float $deadline): bool
{
    while (!empty($job['rootsPending']) && microtime(true) < $deadline) {
        $rid = array_shift($job['rootsPending']);
        $job['calls']++;
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($rid) . '?fields=id,name,mimeType,size,modifiedTime');
        if ($code >= 400) {
            lp_zipjob_skip($job, $rid, 'No accesible (' . $code . ')');
            continue;
        }
        $m = json_decode((string)$raw, true);
        if (!is_array($m)) {
            continue;
        }
        $isFolder = ($m['mimeType'] ?? '') === 'application/vnd.google-apps.folder';
        if ($job['flat'] && $isFolder) {
            $job['name'] = lp_zip_segment((string)($m['name'] ?? 'carpeta'));
        }
        lp_zipjob_add_entry($job, $m, '', $job['flat'] && $isFolder);
    }
    while (!empty($job['folders']) && microtime(true) < $deadline) {
        if ($job['calls'] >= 800) {
            $job['folders'] = [];
            lp_zipjob_skip($job, '(carpetas)', 'Demasiadas carpetas');
            break;
        }
        $f = $job['folders'][0];
        $params = [
            'q' => "'" . $f['id'] . "' in parents and trashed = false",
            'fields' => 'nextPageToken,files(id,name,mimeType,size,modifiedTime)',
            'pageSize' => 200,
            'orderBy' => 'folder,name',
        ];
        if ($f['token'] !== '') {
            $params['pageToken'] = $f['token'];
        }
        $job['calls']++;
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
        if ($code >= 400) {
            lp_zipjob_skip($job, $f['path'] !== '' ? $f['path'] : '(carpeta)', 'No se pudo listar (' . $code . ')');
            array_shift($job['folders']);
            continue;
        }
        $data = json_decode((string)$raw, true) ?: [];
        foreach (($data['files'] ?? []) as $c) {
            if (is_array($c)) {
                lp_zipjob_add_entry($job, $c, $f['path'], false);
            }
        }
        $next = (string)($data['nextPageToken'] ?? '');
        if ($next !== '' && lp_drive_page_token($next) !== null) {
            $job['folders'][0]['token'] = $next;
        } else {
            array_shift($job['folders']);
        }
    }
    return empty($job['rootsPending']) && empty($job['folders']);
}

/* ------------------------------------------------------------------ */
/* Fase 2: descarga por tramos directamente dentro del ZIP             */
/* ------------------------------------------------------------------ */

/** Descarga bytes [$start, $start+$len) de Drive y los escribe en $zipPos del ZIP. */
function lp_zip_fetch_chunk($fp, string $token, string $fileId, int $start, int $len, int $zipPos, int &$crcOut, int &$status): bool
{
    fseek($fp, $zipPos);
    $received = 0;
    $status = 0;
    $ctx = hash_init('crc32b');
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
        CURLOPT_WRITEFUNCTION => function ($c, $data) use ($fp, &$received, $ctx, &$status, $len, $start) {
            $okStatus = $status === 206 || ($status === 200 && $start === 0);
            if (!$okStatus) {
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
            hash_update($ctx, $piece);
            $received += strlen($piece);
            return $n > $remain ? 0 : $n; // si Drive envía de más, se corta la transferencia
        },
    ]);
    curl_exec($ch);
    curl_close($ch);
    fflush($fp);
    $crcOut = (int)hexdec(hash_final($ctx));
    return $received === $len;
}

function lp_zipjob_begin_file(array &$job, array &$f, $fp, string $dir): bool
{
    $free = @disk_free_space($dir);
    $need = (int)($f['size'] ?? 0) + 200 * 1024 * 1024;
    if ($free !== false && $free < $need) {
        $job['phase'] = 'error';
        $job['error'] = 'Espacio insuficiente en el hosting (hacen falta ' . round($need / 1048576) . ' MB libres).';
        return false;
    }
    $size = (int)$f['size'];
    $z64 = $size >= 0xFFFFFFFF;
    list($t, $d) = lp_zip_dos_time((int)$f['mtime']);
    $hdr = lp_zip_local_header($f['rel'], $size, 0, $t, $d, $z64);
    ftruncate($fp, $job['zipSize']);
    fseek($fp, $job['zipSize']);
    if (fwrite($fp, $hdr) !== strlen($hdr)) {
        return false;
    }
    $f['off'] = $job['zipSize'];
    $f['z64'] = $z64;
    $f['written'] = 0;
    $f['crc'] = 0;
    $f['state'] = 'active';
    $job['zipSize'] += strlen($hdr);
    return true;
}

function lp_zipjob_finish_file(array &$job, array &$f, $fp): void
{
    fseek($fp, $f['off'] + 14);
    fwrite($fp, pack('V', $f['crc']));
    fflush($fp);
    $f['state'] = 'done';
    $job['cur']++;
    $job['fails'] = 0;
}

/** Cuenta un fallo; tras varios reintentos descarta el archivo (y lo deshace) y lo anota. */
function lp_zipjob_fail(array &$job, array &$f, $fp, string $reason): void
{
    $job['fails']++;
    $job['wait'] = min(60000, 3000 * (1 << min(4, $job['fails'] - 1)));
    @ftruncate($fp, $job['zipSize']);
    if ($job['fails'] < LP_ZIP_MAX_RETRIES) {
        return;
    }
    if ($f['state'] === 'active') {
        $job['zipSize'] = $f['off'];
        @ftruncate($fp, $f['off']);
        $job['stats']['bytesDone'] -= $f['written'];
    }
    $f['state'] = 'skipped';
    $f['written'] = 0;
    lp_zipjob_skip($job, $f['rel'], $reason);
    $job['cur']++;
    $job['fails'] = 0;
    $job['wait'] = 0;
}

/** Archivos de Google (sin tamaño previo): se exportan a un temporal y se copian al ZIP de una vez. */
function lp_zipjob_do_export(array &$job, array &$f, $fp, string $token, string $dir): bool
{
    $tmp = tempnam($dir, 'exp');
    $out = fopen($tmp, 'wb');
    $ch = curl_init('https://www.googleapis.com/drive/v3/files/' . rawurlencode($f['id']) . '/export?mimeType=' . rawurlencode((string)$f['export']));
    curl_setopt_array($ch, [
        CURLOPT_FILE => $out,
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token],
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_TIMEOUT => 240,
        CURLOPT_FAILONERROR => true,
    ]);
    $ok = curl_exec($ch) !== false;
    curl_close($ch);
    fclose($out);
    $size = $ok ? (int)@filesize($tmp) : 0;
    if (!$ok || $size <= 0) {
        @unlink($tmp);
        return false;
    }
    $crc = (int)hexdec((string)hash_file('crc32b', $tmp));
    list($t, $d) = lp_zip_dos_time((int)$f['mtime']);
    $z64 = $size >= 0xFFFFFFFF;
    $hdr = lp_zip_local_header($f['rel'], $size, $crc, $t, $d, $z64);
    ftruncate($fp, $job['zipSize']);
    fseek($fp, $job['zipSize']);
    $in = fopen($tmp, 'rb');
    $okWrite = fwrite($fp, $hdr) === strlen($hdr) && stream_copy_to_stream($in, $fp) === $size;
    fclose($in);
    @unlink($tmp);
    if (!$okWrite) {
        return false;
    }
    fflush($fp);
    $f['size'] = $size;
    $f['crc'] = $crc;
    $f['off'] = $job['zipSize'];
    $f['z64'] = $z64;
    $f['written'] = $size;
    $f['state'] = 'done';
    $job['zipSize'] += strlen($hdr) + $size;
    $job['stats']['bytesDone'] += $size;
    $job['stats']['bytesTotal'] += $size;
    $job['cur']++;
    $job['fails'] = 0;
    return true;
}

function lp_zipjob_download(array &$job, string $userDir, string $dir, float $deadline, int &$bytes): void
{
    $fp = @fopen($dir . '/data.zip', 'c+b');
    if (!$fp) {
        $job['phase'] = 'error';
        $job['error'] = 'No se pudo abrir el ZIP en disco.';
        return;
    }
    $token = getValidAccessToken($userDir);
    if (!$token) {
        fclose($fp);
        jsonOut(['error' => 'Sin token de Google. Vuelve a iniciar sesión.', 'code' => 'token_missing'], 401);
    }
    $job['wait'] = 0;
    while ($job['cur'] < count($job['files']) && $job['phase'] === 'download'
        && microtime(true) < $deadline && $bytes < LP_ZIP_TICK_BYTES) {
        $i = (int)$job['cur'];
        $f = &$job['files'][$i];

        if ($f['export'] !== null) {
            if (!lp_zipjob_do_export($job, $f, $fp, $token, $dir)) {
                lp_zipjob_fail($job, $f, $fp, 'No se pudo exportar');
                unset($f);
                if ($job['wait'] > 0) {
                    break;
                }
                continue;
            }
            unset($f);
            continue;
        }

        if ($f['state'] === 'pending' && !lp_zipjob_begin_file($job, $f, $fp, $dir)) {
            if ($job['phase'] === 'error') {
                unset($f);
                break;
            }
            lp_zipjob_fail($job, $f, $fp, 'No se pudo escribir en disco');
            unset($f);
            break;
        }
        $remain = (int)$f['size'] - (int)$f['written'];
        if ($remain <= 0) {
            lp_zipjob_finish_file($job, $f, $fp);
            lp_zipjob_save($dir, $job);
            unset($f);
            continue;
        }
        $len = min(LP_ZIP_CHUNK, $remain);
        $crc = 0;
        $status = 0;
        $ok = lp_zip_fetch_chunk($fp, $token, $f['id'], (int)$f['written'], $len, (int)$job['zipSize'], $crc, $status);
        if (!$ok && $status === 401) {
            $t2 = refreshAccessToken($userDir);
            if ($t2) {
                $token = $t2;
                $ok = lp_zip_fetch_chunk($fp, $token, $f['id'], (int)$f['written'], $len, (int)$job['zipSize'], $crc, $status);
            }
        }
        if (!$ok) {
            lp_zipjob_fail($job, $f, $fp, 'Fallo de descarga desde Drive (' . $status . ')');
            lp_zipjob_save($dir, $job);
            unset($f);
            break; // se devuelve al cliente para que espere y reintente
        }
        $f['crc'] = (int)$f['written'] === 0 ? $crc : lp_crc32_combine((int)$f['crc'], $crc, $len);
        $f['written'] += $len;
        $job['zipSize'] += $len;
        $job['stats']['bytesDone'] += $len;
        $job['fails'] = 0;
        $bytes += $len;
        if ($f['written'] >= $f['size']) {
            lp_zipjob_finish_file($job, $f, $fp);
        }
        lp_zipjob_save($dir, $job);
        unset($f);
    }
    fclose($fp);
}

/* ------------------------------------------------------------------ */
/* Fase 3: directorio central y cierre                                 */
/* ------------------------------------------------------------------ */

function lp_zipjob_finalize(array &$job, string $dir): void
{
    $entries = [];
    foreach ($job['files'] as $f) {
        if ($f['state'] === 'done') {
            list($t, $d) = lp_zip_dos_time((int)$f['mtime']);
            $entries[] = ['name' => $f['rel'], 'size' => (int)$f['size'], 'crc' => (int)$f['crc'], 'off' => (int)$f['off'], 'time' => $t, 'date' => $d];
        }
    }
    if (!count($entries)) {
        $job['phase'] = 'error';
        $job['error'] = 'No se pudo añadir ningún archivo al ZIP.';
        return;
    }
    $fp = @fopen($dir . '/data.zip', 'c+b');
    if (!$fp) {
        $job['phase'] = 'error';
        $job['error'] = 'No se pudo cerrar el ZIP.';
        return;
    }
    $pos = (int)$job['zipSize'];
    ftruncate($fp, $pos);
    fseek($fp, $pos);
    // Informe de lo omitido, dentro del propio ZIP
    if (count($job['stats']['skipped'])) {
        $txt = "Archivos que no se pudieron incluir en este ZIP:\r\n";
        foreach ($job['stats']['skipped'] as $s) {
            $txt .= '- ' . $s['name'] . ': ' . $s['reason'] . "\r\n";
        }
        list($t, $d) = lp_zip_dos_time(time());
        $crc = lp_crc32_of($txt);
        $hdr = lp_zip_local_header('LEEME-omitidos.txt', strlen($txt), $crc, $t, $d, false);
        fwrite($fp, $hdr . $txt);
        $entries[] = ['name' => 'LEEME-omitidos.txt', 'size' => strlen($txt), 'crc' => $crc, 'off' => $pos, 'time' => $t, 'date' => $d];
        $pos += strlen($hdr) + strlen($txt);
    }
    $cdStart = $pos;
    $cd = '';
    foreach ($entries as $e) {
        $cd .= lp_zip_central_entry($e);
        if (strlen($cd) > 1048576) {
            fwrite($fp, $cd);
            $pos += strlen($cd);
            $cd = '';
        }
    }
    fwrite($fp, $cd);
    $pos += strlen($cd);
    $cdSize = $pos - $cdStart;
    fwrite($fp, lp_zip_end_record(count($entries), $cdSize, $cdStart));
    fflush($fp);
    fclose($fp);
    $job['zipSize'] = (int)filesize($dir . '/data.zip');
    $job['phase'] = 'ready';
    $job['readyAt'] = time();
}

/* ------------------------------------------------------------------ */
/* Una tanda de trabajo                                                */
/* ------------------------------------------------------------------ */

/** Ejecuta una tanda y devuelve los ms que el cliente debe esperar antes de la siguiente. */
function lp_zipjob_tick(string $userDir, array &$job, string $dir): int
{
    $userSub = basename($userDir);
    lp_zip_global_touch($userSub, (string)$job['id'], (string)$job['phase'], (int)($job['stats']['bytesDone'] ?? 0), (int)($job['stats']['bytesTotal'] ?? 0));
    @set_time_limit(LP_ZIP_TICK_SECONDS + 90);
    $start = microtime(true);
    $deadline = $start + LP_ZIP_TICK_SECONDS;
    $bytes = 0;

    if ($job['phase'] === 'scan') {
        if (lp_zipjob_scan($job, $userDir, $deadline)) {
            $job['phase'] = 'download';
            if (!count($job['files'])) {
                $job['phase'] = 'error';
                $job['error'] = 'No hay archivos que descargar en la selección.';
            }
        }
    }
    if ($job['phase'] === 'download') {
        lp_zipjob_download($job, $userDir, $dir, $deadline, $bytes);
        if ($job['phase'] === 'download' && $job['cur'] >= count($job['files'])) {
            lp_zipjob_finalize($job, $dir);
        }
    }
    lp_zipjob_save($dir, $job);

    $wait = (int)$job['wait'];
    $rate = lp_zip_fair_rate_bytes($userSub, (string)$job['id']);
    if ($bytes > 0 && $rate > 0) {
        $elapsed = microtime(true) - $start;
        $wait = max($wait, (int)ceil(($bytes / $rate - $elapsed) * 1000));
    }
    if ($job['phase'] === 'scan' || $job['phase'] === 'download') {
        $wait = max($wait, 250);
    }
    return max(0, $wait);
}

/* ------------------------------------------------------------------ */
/* Entrega del ZIP terminado (con Range y ritmo limitado)              */
/* ------------------------------------------------------------------ */

function lp_zipjob_send(array $job, string $dir): void
{
    $path = $dir . '/data.zip';
    $size = (int)@filesize($path);
    if ($job['phase'] !== 'ready' || $size <= 0) {
        jsonOut(['error' => 'El ZIP todavía no está listo'], 409);
    }
    $start = 0;
    $end = $size - 1;
    $partial = false;
    if (isset($_SERVER['HTTP_RANGE']) && preg_match('/^bytes=(\d*)-(\d*)$/', (string)$_SERVER['HTTP_RANGE'], $m) && ($m[1] !== '' || $m[2] !== '')) {
        if ($m[1] === '') {
            $start = max(0, $size - (int)$m[2]);
        } else {
            $start = (int)$m[1];
            if ($m[2] !== '') {
                $end = min($end, (int)$m[2]);
            }
        }
        if ($start > $end || $start >= $size) {
            header('Content-Range: bytes */' . $size);
            jsonOut(['error' => 'Rango no válido'], 416);
        }
        $partial = true;
    }
    $length = $end - $start + 1;
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    @ini_set('zlib.output_compression', '0');
    @set_time_limit(0);
    http_response_code($partial ? 206 : 200);
    header('Content-Type: application/zip');
    header('Content-Disposition: ' . lp_disposition('attachment', $job['name'] . '.zip'));
    header('Accept-Ranges: bytes');
    header('Content-Length: ' . $length);
    header('Cache-Control: no-store');
    if ($partial) {
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    }
    $fp = fopen($path, 'rb');
    fseek($fp, $start);
    $rate = lp_zip_rate_bytes();
    $sent = 0;
    $t0 = microtime(true);
    while ($sent < $length && !feof($fp)) {
        $chunk = fread($fp, (int)min(1048576, $length - $sent));
        if ($chunk === false || $chunk === '') {
            break;
        }
        echo $chunk;
        flush();
        $sent += strlen($chunk);
        if (connection_aborted()) {
            break;
        }
        if ($rate > 0) {
            $ahead = $sent / $rate - (microtime(true) - $t0);
            if ($ahead > 0) {
                usleep((int)($ahead * 1000000));
            }
        }
    }
    fclose($fp);
    // Al entregar el último byte se libera el espacio del hosting
    if ($sent >= $length && $end >= $size - 1 && !connection_aborted()) {
        lp_rrmdir($dir);
    }
    exit;
}
