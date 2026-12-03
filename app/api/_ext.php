<?php
/**
 * Launchpad — registro de extensiones del servidor.
 *
 * Permite añadir funciones nuevas sin tocar el router: un módulo `_x_<nombre>.php` se carga solo y se registra con
 *   lp_ext_route('recurso', function ($method, $segments, $userSub, $userDir) { ... jsonOut(...); });
 *   lp_ext_on('wipe', function ($userSub, $userDir) { ... });
 * Eventos disparados por el núcleo: 'wipe' (restablecer los datos de un usuario).
 * Cada módulo se desactiva borrando su fichero; un fallo en un gancho se registra y no rompe al resto.
 */
if (defined('LP_EXT_LOADED')) {
    return;
}
define('LP_EXT_LOADED', true);

$GLOBALS['lp_ext'] = ['routes' => [], 'hooks' => []];

function lp_ext_route(string $resource, callable $fn): void
{
    $GLOBALS['lp_ext']['routes'][$resource] = $fn;
}

function lp_ext_on(string $event, callable $fn): void
{
    $GLOBALS['lp_ext']['hooks'][$event][] = $fn;
}

function lp_ext_fire(string $event, ...$args): array
{
    $out = [];
    foreach (($GLOBALS['lp_ext']['hooks'][$event] ?? []) as $fn) {
        try {
            $out[] = $fn(...$args);
        } catch (\Throwable $e) {
            error_log('[launchpad ext] ' . $event . ': ' . $e->getMessage());
        }
    }
    return $out;
}

/** Si hay una ruta registrada para el recurso, la ejecuta (los manejadores terminan con jsonOut). */
function lp_ext_dispatch(string $resource, string $method, array $segments, string $userSub, string $userDir): void
{
    $fn = $GLOBALS['lp_ext']['routes'][$resource] ?? null;
    if ($fn) {
        $fn($method, $segments, $userSub, $userDir);
    }
}

foreach (glob(__DIR__ . '/_x_*.php') ?: [] as $lp_ext_file) {
    require_once $lp_ext_file;
}
unset($lp_ext_file);
