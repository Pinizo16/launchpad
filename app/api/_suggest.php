<?php
/**
 * Sugerencias de la barra de búsqueda de Inicio.
 *
 * Causa del fallo original: el navegador inyectaba un <script> JSONP de suggestqueries.google.com,
 * pero la CSP (.htaccess: script-src 'self'; connect-src 'self') lo bloquea siempre. Ahora la
 * petición la hace el servidor (mismo origen para el navegador) con caché y límite de uso.
 *
 * Fuentes (endpoints de autocompletado públicos pero NO documentados oficialmente; pueden cambiar):
 *   1. Google Suggest  2. DuckDuckGo (respaldo). Si ambas fallan el cliente sigue mostrando las
 *   sugerencias locales (búsquedas anteriores).
 *
 *   GET suggest?q=texto&lang=es|en  ->  {"q":"texto","suggestions":["…"],"source":"google|duckduckgo|cache"}
 */
if (defined('LP_SUGGEST_LOADED')) {
    return;
}
define('LP_SUGGEST_LOADED', true);

function lp_suggest_parse($raw): ?array
{
    if (!is_string($raw) || $raw === '') {
        return null;
    }
    $d = json_decode($raw, true);
    if (!is_array($d) || !isset($d[1]) || !is_array($d[1])) {
        return null;
    }
    $out = [];
    foreach ($d[1] as $s) {
        $s = is_string($s) ? lp_clean_text($s, 120) : '';
        if ($s !== '') {
            $out[$s] = true;
        }
        if (count($out) >= 8) {
            break;
        }
    }
    return array_keys($out);
}

function lp_suggest_route(string $method): void
{
    if ($method !== 'GET') {
        jsonOut(['error' => 'Método no permitido'], 405);
    }
    $q = trim((string)($_GET['q'] ?? ''));
    $lang = (($_GET['lang'] ?? 'es') === 'en') ? 'en' : 'es';
    if ($q === '' || (function_exists('mb_strlen') ? mb_strlen($q, 'UTF-8') : strlen($q)) > 100) {
        jsonOut(['q' => $q, 'suggestions' => [], 'source' => 'none']);
    }
    if (!lp_rate_limit('suggest', 180, 60)) {
        jsonOut(['q' => $q, 'suggestions' => [], 'source' => 'rate_limited'], 429);
    }
    $dir = lp_data_dir() . '/suggestcache';
    lp_mkdir($dir, 0750);
    $file = $dir . '/' . hash('sha256', $lang . '|' . mb_strtolower($q, 'UTF-8')) . '.json';
    if (is_file($file) && (time() - (int)@filemtime($file)) < 600) {
        $c = lp_read_json_file($file);
        if ($c['ok'] && is_array($c['data'])) {
            jsonOut(['q' => $q, 'suggestions' => $c['data'], 'source' => 'cache']);
        }
    }
    if (mt_rand(1, 50) === 1) { // poda ocasional (> 1 día)
        foreach (glob($dir . '/*.json') ?: [] as $f) {
            if (time() - (int)@filemtime($f) > 86400) {
                @unlink($f);
            }
        }
    }
    $hdr = ['Accept: application/json', 'User-Agent: Mozilla/5.0 (compatible; Launchpad)'];
    $sources = [
        'google' => 'https://suggestqueries.google.com/complete/search?client=firefox&hl=' . $lang . '&q=' . rawurlencode($q),
        'duckduckgo' => 'https://duckduckgo.com/ac/?type=list&q=' . rawurlencode($q),
    ];
    foreach ($sources as $name => $url) {
        list($code, $raw) = lp_http('GET', $url, $hdr, null, 4);
        if ($raw === false || $code !== 200) {
            continue;
        }
        $list = lp_suggest_parse($raw);
        if ($list !== null) {
            lp_write_atomic($file, lp_json_encode($list));
            jsonOut(['q' => $q, 'suggestions' => $list, 'source' => $name]);
        }
    }
    jsonOut(['q' => $q, 'suggestions' => [], 'source' => 'unavailable']);
}
