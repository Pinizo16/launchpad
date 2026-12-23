<?php
/**
 * Launchpad — Organización (Bloque B): Pomodoro con registro de sesiones y varias zonas horarias.
 *
 * Rutas (se registran con lp_ext_route, ver _ext.php):
 *   GET  focus            → preferencias, hoy, últimos 7 días, últimos 90 días por día y sesiones recientes
 *   POST focus/log        → registra una sesión de enfoque {at, plannedMin, actualSec, completed, label}
 *   POST focus/prefs      → duraciones y opciones del Pomodoro
 *   POST focus/clear      → borra el historial de sesiones
 *   GET  zones            → zonas horarias del reloj
 *   POST zones            → guarda la lista (máx. 8, validada con DateTimeZone::listIdentifiers())
 *
 * Datos por usuario (data/users/<sub>/):
 *   focus.json  { v, prefs, log: [{at, p, s, ok, l}], daily: {'AAAA-MM-DD': {s, n, ok}} }
 *     - log: máx. 2 000 sesiones; las de más de 90 días (o las que sobran del tope) se agregan por día en `daily`.
 *   zones.json  { v, list: [{tz, label}] }
 */
if (defined('LP_X_ORG_LOADED')) {
    return;
}
define('LP_X_ORG_LOADED', true);

const LP_FOCUS_LOG_MAX = 2000;
const LP_FOCUS_KEEP_DAYS = 90;
const LP_FOCUS_DAILY_MAX = 800;
const LP_ZONES_MAX = 8;

/* ------------------------------------------------------------------ */
/* Preferencias y saneado                                              */
/* ------------------------------------------------------------------ */

function lp_focus_default_prefs(): array
{
    return ['focus' => 25, 'short' => 5, 'long' => 15, 'cycles' => 4, 'auto' => false, 'sound' => true];
}

function lp_focus_clean_prefs($d): array
{
    $p = lp_focus_default_prefs();
    if (!is_array($d)) {
        return $p;
    }
    $range = ['focus' => [1, 180], 'short' => [1, 60], 'long' => [1, 90], 'cycles' => [2, 8]];
    foreach ($range as $k => $r) {
        if (isset($d[$k])) {
            $p[$k] = max($r[0], min($r[1], (int)$d[$k]));
        }
    }
    foreach (['auto', 'sound'] as $k) {
        if (array_key_exists($k, $d)) {
            $p[$k] = (bool)$d[$k];
        }
    }
    return $p;
}

function lp_focus_tz(string $userDir): string
{
    $cfg = lp_read_json_file($userDir . '/config.json');
    return lp_user_timezone(($cfg['ok'] && is_array($cfg['data'])) ? $cfg['data'] : [], null);
}

function lp_focus_day(int $sec, string $tz): string
{
    try {
        $z = new DateTimeZone($tz);
    } catch (\Throwable $e) {
        $z = new DateTimeZone('Europe/Madrid');
    }
    return (new DateTimeImmutable('@' . $sec))->setTimezone($z)->format('Y-m-d');
}

/** Sanea el fichero completo y agrega por día lo antiguo o lo que excede el tope. */
function lp_focus_clean($data, int $now, string $tz): array
{
    $out = ['v' => 1, 'prefs' => lp_focus_default_prefs(), 'log' => [], 'daily' => []];
    if (!is_array($data)) {
        return $out;
    }
    $out['prefs'] = lp_focus_clean_prefs($data['prefs'] ?? null);
    $daily = [];
    foreach ((array)($data['daily'] ?? []) as $day => $v) {
        if (is_array($v) && is_string($day) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $day)) {
            $daily[$day] = ['s' => max(0, min(86400 * 5, (int)($v['s'] ?? 0))), 'n' => max(0, min(1000, (int)($v['n'] ?? 0))), 'ok' => max(0, min(1000, (int)($v['ok'] ?? 0)))];
        }
    }
    $seen = [];
    $log = [];
    foreach ((array)($data['log'] ?? []) as $e) {
        if (!is_array($e)) {
            continue;
        }
        $at = (int)($e['at'] ?? 0);
        if ($at < 946684800000 || $at > ($now + 120) * 1000 || isset($seen[$at])) {
            continue;
        }
        $seen[$at] = true;
        $log[] = [
            'at' => $at,
            'p' => max(1, min(180, (int)($e['p'] ?? 25))),
            's' => max(0, min(36000, (int)($e['s'] ?? 0))),
            'ok' => !empty($e['ok']) ? 1 : 0,
            'l' => lp_clean_text($e['l'] ?? '', 40),
        ];
    }
    usort($log, function ($a, $b) {
        return $a['at'] <=> $b['at'];
    });
    $cut = ($now - LP_FOCUS_KEEP_DAYS * 86400) * 1000;
    $keep = [];
    $fold = function (array $e) use (&$daily, $tz) {
        $d = lp_focus_day((int)($e['at'] / 1000), $tz);
        $x = $daily[$d] ?? ['s' => 0, 'n' => 0, 'ok' => 0];
        $x['s'] += $e['s'];
        $x['n'] += 1;
        $x['ok'] += $e['ok'];
        $daily[$d] = $x;
    };
    foreach ($log as $e) {
        if ($e['at'] < $cut) {
            $fold($e);
        } else {
            $keep[] = $e;
        }
    }
    while (count($keep) > LP_FOCUS_LOG_MAX) {
        $fold(array_shift($keep));
    }
    ksort($daily);
    if (count($daily) > LP_FOCUS_DAILY_MAX) {
        $daily = array_slice($daily, -LP_FOCUS_DAILY_MAX, null, true);
    }
    $out['log'] = $keep;
    $out['daily'] = lp_as_map($daily);
    return $out;
}

function lp_focus_load(string $userDir, int $now, string $tz): array
{
    $r = lp_read_json_file($userDir . '/focus.json');
    return lp_focus_clean(($r['ok'] && is_array($r['data'])) ? $r['data'] : [], $now, $tz);
}

function lp_focus_mutate(string $userDir, int $now, string $tz, callable $fn): array
{
    $result = [];
    lp_with_lock($userDir, 'focus', function () use ($userDir, $now, $tz, $fn, &$result) {
        $d = lp_focus_load($userDir, $now, $tz);
        $d = $fn($d);
        $d = lp_focus_clean($d, $now, $tz);
        lp_write_atomic($userDir . '/focus.json', lp_json_encode($d));
        $result = $d;
    });
    return $result;
}

/** Totales por día de los últimos 90 días (log + agregados) y resumen de hoy, de la semana y sesiones recientes. */
function lp_focus_summary(array $d, int $now, string $tz): array
{
    $days = [];
    foreach ((array)$d['daily'] as $day => $v) {
        $days[$day] = ['s' => (int)$v['s'], 'n' => (int)$v['n'], 'ok' => (int)$v['ok']];
    }
    foreach ($d['log'] as $e) {
        $day = lp_focus_day((int)($e['at'] / 1000), $tz);
        $x = $days[$day] ?? ['s' => 0, 'n' => 0, 'ok' => 0];
        $x['s'] += $e['s'];
        $x['n'] += 1;
        $x['ok'] += $e['ok'];
        $days[$day] = $x;
    }
    ksort($days);
    $window = [];
    for ($i = LP_FOCUS_KEEP_DAYS - 1; $i >= 0; $i--) {
        $k = lp_focus_day($now - $i * 86400, $tz);
        if (isset($days[$k])) {
            $window[$k] = $days[$k];
        }
    }
    $today = lp_focus_day($now, $tz);
    $week = [];
    for ($i = 6; $i >= 0; $i--) {
        $k = lp_focus_day($now - $i * 86400, $tz);
        $week[] = ['day' => $k, 's' => (int)($days[$k]['s'] ?? 0), 'n' => (int)($days[$k]['n'] ?? 0)];
    }
    $recent = array_reverse(array_slice($d['log'], -12));
    return [
        'prefs' => $d['prefs'],
        'today' => $days[$today] ?? ['s' => 0, 'n' => 0, 'ok' => 0],
        'week' => $week,
        'days' => lp_as_map($window),
        'recent' => $recent,
        'total' => count($d['log']),
    ];
}

function lp_focus_route(string $method, array $segments, string $userSub, string $userDir): void
{
    $action = $segments[1] ?? '';
    $now = time();
    $tz = lp_focus_tz($userDir);

    if ($action === '' && $method === 'GET') {
        if (!lp_rate_limit('focus-read', 120, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        jsonOut(lp_focus_summary(lp_focus_load($userDir, $now, $tz), $now, $tz));
    }

    if ($action === 'log' && $method === 'POST') {
        if (!lp_rate_limit('focus-log', 60, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $b = getBody() ?: [];
        $at = (int)($b['at'] ?? 0);
        $planned = (int)($b['plannedMin'] ?? 0);
        $sec = (int)($b['actualSec'] ?? 0);
        if ($at <= 0 || $planned < 1 || $planned > 180 || $sec < 0) {
            jsonOut(['error' => 'Sesión no válida'], 400);
        }
        if ($at > ($now + 60) * 1000 || $at < ($now - 3 * 86400) * 1000) {
            jsonOut(['error' => 'Fecha de sesión fuera de rango'], 400);
        }
        $completed = !empty($b['completed']);
        $sec = min($sec, $planned * 60 + 300); // una sesión no puede durar mucho más que lo previsto
        if (!$completed && $sec < 60) {
            jsonOut(['ok' => true, 'skipped' => true]); // las interrumpidas de menos de un minuto no se registran
        }
        $dup = false;
        $data = lp_focus_mutate($userDir, $now, $tz, function (array $d) use ($at, $planned, $sec, $completed, $b, &$dup) {
            foreach ($d['log'] as $e) {
                if ($e['at'] === $at) {
                    $dup = true; // idempotente: dos pestañas no duplican la misma sesión
                    return $d;
                }
            }
            $d['log'][] = ['at' => $at, 'p' => $planned, 's' => $sec, 'ok' => $completed ? 1 : 0, 'l' => lp_clean_text($b['label'] ?? '', 40)];
            return $d;
        });
        $s = lp_focus_summary($data, $now, $tz);
        jsonOut(['ok' => true, 'duplicate' => $dup, 'today' => $s['today'], 'week' => $s['week'], 'recent' => $s['recent']]);
    }

    if ($action === 'prefs' && $method === 'POST') {
        if (!lp_rate_limit('focus-write', 60, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $b = getBody() ?: [];
        $prefs = lp_focus_clean_prefs($b);
        lp_focus_mutate($userDir, $now, $tz, function (array $d) use ($prefs) {
            $d['prefs'] = $prefs;
            return $d;
        });
        jsonOut(['ok' => true, 'prefs' => $prefs]);
    }

    if ($action === 'clear' && $method === 'POST') {
        if (!lp_rate_limit('focus-write', 60, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        lp_focus_mutate($userDir, $now, $tz, function (array $d) {
            $d['log'] = [];
            $d['daily'] = [];
            return $d;
        });
        jsonOut(['ok' => true]);
    }

    jsonOut(['error' => 'Ruta de enfoque desconocida', 'use' => ['focus', 'focus/log', 'focus/prefs', 'focus/clear']], 404);
}

/* ------------------------------------------------------------------ */
/* Zonas horarias                                                      */
/* ------------------------------------------------------------------ */

function lp_zone_ids(): array
{
    static $ids = null;
    if ($ids === null) {
        $ids = array_flip(DateTimeZone::listIdentifiers());
    }
    return $ids;
}

/** Lista de zonas: máx. 8, sin repetidas, solo identificadores válidos de IANA. */
function lp_clean_zones($data): array
{
    $out = [];
    $seen = [];
    if (!is_array($data)) {
        return $out;
    }
    $valid = lp_zone_ids();
    foreach ($data as $z) {
        $tz = is_array($z) ? (string)($z['tz'] ?? '') : (is_string($z) ? $z : '');
        if ($tz === '' || !isset($valid[$tz]) || isset($seen[$tz])) {
            continue;
        }
        $seen[$tz] = true;
        $out[] = ['tz' => $tz, 'label' => is_array($z) ? lp_clean_text($z['label'] ?? '', 30) : ''];
        if (count($out) >= LP_ZONES_MAX) {
            break;
        }
    }
    return $out;
}

function lp_zones_route(string $method, array $segments, string $userSub, string $userDir): void
{
    $file = $userDir . '/zones.json';
    if ($method === 'GET') {
        if (!lp_rate_limit('zones-read', 120, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $r = lp_read_json_file($file);
        jsonOut(['list' => lp_clean_zones(($r['ok'] && is_array($r['data'])) ? ($r['data']['list'] ?? []) : []), 'max' => LP_ZONES_MAX]);
    }
    if ($method === 'POST') {
        if (!lp_rate_limit('zones-write', 60, 60)) {
            jsonOut(['error' => 'Demasiadas peticiones'], 429);
        }
        $b = getBody() ?: [];
        $list = lp_clean_zones($b['list'] ?? []);
        lp_with_lock($userDir, 'zones', function () use ($file, $list) {
            lp_write_atomic($file, lp_json_encode(['v' => 1, 'list' => $list]));
        });
        jsonOut(['ok' => true, 'list' => $list]);
    }
    jsonOut(['error' => 'Método no permitido'], 405);
}

/* ------------------------------------------------------------------ */
/* Registro                                                            */
/* ------------------------------------------------------------------ */

lp_ext_route('focus', 'lp_focus_route');
lp_ext_route('zones', 'lp_zones_route');
lp_ext_on('wipe', function ($userSub, $userDir) {
    @unlink($userDir . '/focus.json');
    @unlink($userDir . '/zones.json');
});
