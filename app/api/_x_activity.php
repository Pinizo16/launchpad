<?php
/**
 * Launchpad — Actividad (bloque E1): mapa de calor semanal (7 × 24) y aperturas por día de los últimos 90 días.
 *
 * Extensión del servidor (se carga sola por _ext.php; borrar este fichero lo desactiva).
 *   - Ruta «track» (ganchos de _ext.php): se ejecuta ANTES que el registro de uso del núcleo, apunta la apertura en
 *     activity.json y vuelve sin responder, de modo que el núcleo sigue funcionando exactamente igual. Un fallo aquí
 *     nunca rompe el registro de uso.
 *   - GET heatmap → { tz, since, total, today, grid[7][24], days{AAAA-MM-DD:n} } para la vista Actividad.
 *
 * Datos por usuario (data/users/<sub>/activity.json), tamaño acotado (168 contadores + 90 días):
 *   { v:1, since:<ms>, grid:[[24 ints]×7] (lunes = 0), days:{'AAAA-MM-DD': n} }
 * Los contadores usan la zona horaria del usuario (la misma que el reloj y el Pomodoro). El lunes es el primer día.
 * Compatible con PHP 7.4.
 */
if (defined('LP_X_ACTIVITY_LOADED')) {
    return;
}
define('LP_X_ACTIVITY_LOADED', true);

const LP_ACT_KEEP_DAYS = 90;
const LP_ACT_CELL_MAX = 100000000; // tope por contador: evita desbordes con datos manipulados

function lp_act_tz(string $userDir): string
{
    $cfg = lp_read_json_file($userDir . '/config.json');
    return lp_user_timezone(($cfg['ok'] && is_array($cfg['data'])) ? $cfg['data'] : [], null);
}

function lp_act_zone(string $tz): DateTimeZone
{
    try {
        return new DateTimeZone($tz);
    } catch (\Throwable $e) {
        return new DateTimeZone('UTC');
    }
}

/** Sanea el contenido de activity.json (nunca se confía en lo que haya en disco) y poda los días antiguos. */
function lp_act_clean($d, int $now, string $tz): array
{
    $out = ['v' => 1, 'since' => 0, 'grid' => [], 'days' => []];
    for ($r = 0; $r < 7; $r++) {
        $out['grid'][$r] = array_fill(0, 24, 0);
    }
    if (!is_array($d)) {
        return $out;
    }
    $out['since'] = max(0, min((int)($d['since'] ?? 0), $now * 1000));
    if (isset($d['grid']) && is_array($d['grid'])) {
        for ($r = 0; $r < 7; $r++) {
            for ($h = 0; $h < 24; $h++) {
                $v = $d['grid'][$r][$h] ?? 0;
                $out['grid'][$r][$h] = is_numeric($v) ? max(0, min((int)$v, LP_ACT_CELL_MAX)) : 0;
            }
        }
    }
    if (isset($d['days']) && is_array($d['days'])) {
        $zone = lp_act_zone($tz);
        $limit = (new DateTimeImmutable('@' . $now))->setTimezone($zone)->modify('-' . (LP_ACT_KEEP_DAYS - 1) . ' days')->format('Y-m-d');
        $today = (new DateTimeImmutable('@' . $now))->setTimezone($zone)->format('Y-m-d');
        foreach ($d['days'] as $day => $n) {
            if (!is_string($day) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $day) || $day < $limit || $day > $today || !is_numeric($n)) {
                continue;
            }
            $n = max(0, min((int)$n, LP_ACT_CELL_MAX));
            if ($n > 0) {
                $out['days'][$day] = $n;
            }
        }
        ksort($out['days']);
    }
    return $out;
}

function lp_act_load(string $userDir, int $now, string $tz): array
{
    $r = lp_read_json_file($userDir . '/activity.json');
    return lp_act_clean(($r['ok'] && is_array($r['data'])) ? $r['data'] : [], $now, $tz);
}

/** Suma una apertura. Una sola sección crítica con bloqueo propio (distinta del bloqueo «track» del núcleo). */
function lp_act_record(string $userDir, int $now): void
{
    $tz = lp_act_tz($userDir);
    lp_with_lock($userDir, 'activity', function () use ($userDir, $now, $tz) {
        $d = lp_act_load($userDir, $now, $tz);
        $local = (new DateTimeImmutable('@' . $now))->setTimezone(lp_act_zone($tz));
        $row = (int)$local->format('N') - 1; // lunes = 0 … domingo = 6
        $col = (int)$local->format('G');
        $day = $local->format('Y-m-d');
        if ($d['since'] === 0) {
            $d['since'] = $now * 1000;
        }
        $d['grid'][$row][$col] = min($d['grid'][$row][$col] + 1, LP_ACT_CELL_MAX);
        $d['days'][$day] = min(($d['days'][$day] ?? 0) + 1, LP_ACT_CELL_MAX);
        lp_write_atomic($userDir . '/activity.json', lp_json_encode(lp_act_clean($d, $now, $tz)));
    });
}

/** Ruta «track»: apunta la apertura y NO responde, para que siga el registro de uso del núcleo. */
lp_ext_route('track', function ($method, $segments, $userSub, $userDir) {
    if ($method !== 'POST') {
        return;
    }
    $body = getBody() ?: [];
    if (lp_clean_link($body['link'] ?? $body) === null) {
        return; // el núcleo responderá 400; no se cuenta una apertura inválida
    }
    try {
        lp_act_record((string)$userDir, time());
    } catch (\Throwable $e) {
        error_log('[launchpad activity] ' . $e->getMessage());
    }
});

lp_ext_route('heatmap', function ($method, $segments, $userSub, $userDir) {
    if ($method !== 'GET' || ($segments[1] ?? '') !== '') {
        jsonOut(['error' => 'Método no permitido'], 405);
    }
    if (!lp_rate_limit('heatmap-read', 120, 60)) {
        jsonOut(['error' => 'Demasiadas peticiones'], 429);
    }
    $now = time();
    $tz = lp_act_tz((string)$userDir);
    $d = lp_act_load((string)$userDir, $now, $tz);
    $total = 0;
    foreach ($d['grid'] as $row) {
        $total += array_sum($row);
    }
    jsonOut([
        'tz' => $tz,
        'since' => $d['since'],
        'total' => $total,
        'today' => (new DateTimeImmutable('@' . $now))->setTimezone(lp_act_zone($tz))->format('Y-m-d'),
        'keepDays' => LP_ACT_KEEP_DAYS,
        'grid' => $d['grid'],
        'days' => lp_as_map($d['days']),
    ]);
});

// «Restablecer datos»: los contadores de actividad también se borran
lp_ext_on('wipe', function ($userSub, $userDir) {
    @unlink((string)$userDir . '/activity.json');
});
