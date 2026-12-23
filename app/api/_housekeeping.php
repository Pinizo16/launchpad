<?php
/**
 * Launchpad — mantenimiento (se ejecuta desde el cron existente: ?path=cron/admin).
 *
 * Objetivo principal: no agotar inodos. Elimina
 *   - sesiones caducadas / sin usuario (data/sessions/sess_*)
 *   - cachés públicas caducadas (webcache, wdcache, suggestcache)
 *   - ficheros .lock-zipjob-* huérfanos y .*.tmp de escrituras interrumpidas
 *   - trabajos de conversión caducados (convjobs/)
 *
 * Todo trabaja con un presupuesto de tiempo: si hay mucho atrasado (p. ej. cientos de miles de
 * sesiones viejas) se va vaciando en ejecuciones sucesivas del cron. Ver 'complete' => false.
 * Compatible con PHP 7.4+.
 */
if (defined('LP_HK_LOADED')) {
    return;
}
define('LP_HK_LOADED', true);

/** Sesiones caducadas. No lee ficheros recientes (< 1 h): solo mira la fecha. */
function lp_hk_sessions(float $deadline): array
{
    $stats = ['scanned' => 0, 'removed' => 0, 'kept' => 0, 'complete' => true];
    $dir = lp_session_dir();
    if (!is_dir($dir)) {
        return $stats;
    }
    $dh = @opendir($dir);
    if (!$dh) {
        return $stats;
    }
    $now = time();
    while (($f = readdir($dh)) !== false) {
        if (strncmp($f, 'sess_', 5) !== 0) {
            continue;
        }
        if (microtime(true) > $deadline) {
            $stats['complete'] = false;
            break;
        }
        $p = $dir . '/' . $f;
        $m = @filemtime($p);
        if ($m === false) {
            continue;
        }
        $stats['scanned']++;
        $age = $now - $m;
        $drop = false;
        if ($age > LP_SESSION_ABSOLUTE + 86400) {
            $drop = true; // más vieja que cualquier sesión válida
        } elseif ($age > LP_SESSION_ANON_TTL) {
            $raw = @file_get_contents($p, false, null, 0, 4096);
            if ($raw === false) {
                continue;
            }
            if (strpos($raw, 'user_sub|') === false) {
                $drop = true; // anónima o flujo OAuth abandonado
            } else {
                $last = preg_match('/lp_last\|i:(\d+);/', $raw, $m1) ? (int)$m1[1] : $m;
                $created = preg_match('/lp_created\|i:(\d+);/', $raw, $m2) ? (int)$m2[1] : $m;
                if (($now - $last) > LP_SESSION_IDLE || ($now - $created) > LP_SESSION_ABSOLUTE) {
                    $drop = true;
                }
            }
        }
        if ($drop) {
            if (@unlink($p)) {
                $stats['removed']++;
            }
        } else {
            $stats['kept']++;
        }
    }
    closedir($dh);
    return $stats;
}

/** Borra ficheros de $dir más antiguos que $maxAge segundos (sin glob: no carga todo en memoria). */
function lp_hk_purge_dir(string $dir, int $maxAge, float $deadline, string $suffix = '.json'): array
{
    $out = ['removed' => 0, 'complete' => true];
    if (!is_dir($dir)) {
        return $out;
    }
    $dh = @opendir($dir);
    if (!$dh) {
        return $out;
    }
    $now = time();
    $sl = strlen($suffix);
    while (($f = readdir($dh)) !== false) {
        if ($f === '.' || $f === '..' || ($sl > 0 && substr($f, -$sl) !== $suffix)) {
            continue;
        }
        if (microtime(true) > $deadline) {
            $out['complete'] = false;
            break;
        }
        $p = $dir . '/' . $f;
        $m = @filemtime($p);
        if ($m !== false && ($now - $m) > $maxAge && @unlink($p)) {
            $out['removed']++;
        }
    }
    closedir($dh);
    return $out;
}

/** Elimina lo que dejó la recogida de métricas (retirada): data/metrics/ y su límite de tasa. */
function lp_hk_remove_metrics(): int
{
    $n = 0;
    $d = lp_data_dir();
    foreach ([$d . '/metrics/landing.json', $d . '/ratelimit/metrics.json'] as $f) {
        if (is_file($f) && @unlink($f)) {
            $n++;
        }
    }
    if (is_dir($d . '/metrics')) {
        @rmdir($d . '/metrics');
    }
    return $n;
}

/** Restos por usuario: bloqueos de jobs ya borrados, temporales de escritura atómica, jobs de conversión. */
function lp_hk_users(float $deadline): array
{
    $stats = ['users' => 0, 'locks' => 0, 'tmp' => 0, 'convjobs' => 0, 'complete' => true];
    $usersDir = lp_users_dir();
    if (!is_dir($usersDir)) {
        return $stats;
    }
    $now = time();
    foreach (scandir($usersDir) ?: [] as $sub) {
        if ($sub === '.' || $sub === '..' || !is_dir($usersDir . '/' . $sub)) {
            continue;
        }
        if (microtime(true) > $deadline) {
            $stats['complete'] = false;
            break;
        }
        $stats['users']++;
        $ud = $usersDir . '/' . $sub;
        $dh = @opendir($ud);
        if ($dh) {
            while (($f = readdir($dh)) !== false) {
                if ($f[0] !== '.') {
                    continue;
                }
                $p = $ud . '/' . $f;
                $m = @filemtime($p);
                if ($m === false) {
                    continue;
                }
                // .lock-zipjob-<id>: el bloqueo de un trabajo ZIP ya eliminado no sirve para nada
                if (strncmp($f, '.lock-zipjob-', 13) === 0 && ($now - $m) > 600) {
                    $id = substr($f, 13);
                    if (!is_dir($ud . '/zipjobs/' . $id) && @unlink($p)) {
                        $stats['locks']++;
                    }
                    continue;
                }
                // .<nombre>.<hex>.tmp: escritura atómica interrumpida
                if (substr($f, -4) === '.tmp' && ($now - $m) > 3600 && @unlink($p)) {
                    $stats['tmp']++;
                }
            }
            closedir($dh);
        }
        if (function_exists('lp_conv_cleanup_user')) {
            $stats['convjobs'] += lp_conv_cleanup_user($ud);
        }
    }
    return $stats;
}

/**
 * Punto de entrada. $budget = segundos máximos (por defecto 25; ?budget=120 para vaciar un atraso grande).
 */
function lp_hk_run(int $budget = 25): array
{
    $budget = max(5, min(300, $budget));
    @set_time_limit($budget + 30);
    $t0 = microtime(true);
    $deadline = $t0 + $budget;
    lp_data_guard();

    $res = [];
    // Las sesiones primero y con la mayor parte del tiempo: son la causa principal de inodos
    $res['sessions'] = lp_hk_sessions($t0 + $budget * 0.6);
    $data = lp_data_dir();
    $res['webcache'] = lp_hk_purge_dir($data . '/webcache', 1800, $deadline);
    $res['wdcache'] = lp_hk_purge_dir($data . '/wdcache', 3600, $deadline);
    // La caché de sugerencias vale 10 min; antes se conservaba 24 h (una entrada por cada tecla escrita)
    $res['suggestcache'] = lp_hk_purge_dir($data . '/suggestcache', 900, $deadline);
    // Las métricas de la landing ya no se recogen: se borran los datos que quedaron de antes
    $res['metricsRemoved'] = lp_hk_remove_metrics();
    // Noticias: feeds que ya no están en el catálogo, entradas antiguas del índice y rankings de usuarios inactivos
    $res['news'] = function_exists('lp_news_housekeeping') ? lp_news_housekeeping($deadline) : [];
    $res['users'] = lp_hk_users($deadline);
    $res['seconds'] = round(microtime(true) - $t0, 2);
    return $res;
}
