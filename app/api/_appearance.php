<?php
/**
 * Launchpad — Apariencia y espacios de trabajo (Bloque F).
 *
 * Saneador (lista blanca, valores permitidos y topes de tamaño) de config.appearance: paleta elegida, temas personalizados y fondo
 * (color, degradado, imagen por URL https o imagen guardada en Drive: «Launchpad/Backgrounds», referenciada por su id).
 * El cliente nunca guarda nada sin pasar por este saneador.
 *
 * Mantener sincronizado con backend/src/appearance.rs y con app/js/appearance.js.
 */
if (defined('LP_APPEARANCE_LOADED')) {
    return;
}
define('LP_APPEARANCE_LOADED', true);

const LP_AP_CUSTOM_MAX = 8;
const LP_AP_COLOR_KEYS = ['bg', 'card', 'text', 'accent'];
const LP_AP_BG_TYPES = ['none', 'color', 'gradient', 'image'];

/** #rrggbb en minúsculas; $def si no es válido. */
function lp_ap_hex($v, string $def = ''): string
{
    return (is_string($v) && preg_match('/^#[0-9a-fA-F]{6}$/', $v)) ? strtolower($v) : $def;
}

/** Identificador corto (letras, números, guion y guion bajo). Vacío si no es válido. */
function lp_ap_id($v, int $max = 40): string
{
    return (is_string($v) && preg_match('/^[A-Za-z0-9_-]{1,' . $max . '}$/', $v)) ? $v : '';
}

/** URL https sin espacios, comillas ni barras invertidas (se usa dentro de url("…") de CSS). */
function lp_ap_https($v): string
{
    if (!is_string($v)) {
        return '';
    }
    $v = trim($v);
    if ($v === '' || strlen($v) > 2000 || !preg_match('#^https://[^\s"\'\\\\<>]+$#i', $v)) {
        return '';
    }
    $p = parse_url($v);
    return (is_array($p) && !empty($p['host'])) ? $v : '';
}

function lp_ap_int($v, int $min, int $max, int $def): int
{
    if (!is_numeric($v)) {
        return $def;
    }
    return max($min, min($max, (int)round((float)$v)));
}

/** Sanea config.appearance. Solo se procesan las claves presentes. */
function lp_clean_appearance($d): array
{
    $out = [];
    if (!is_array($d)) {
        return $out;
    }
    if (array_key_exists('preset', $d)) {
        $out['preset'] = lp_ap_id($d['preset'], 48); // '' = sin paleta (colores base de claro/oscuro)
    }
    if (isset($d['custom']) && is_array($d['custom'])) {
        $list = [];
        $seen = [];
        foreach ($d['custom'] as $c) {
            if (!is_array($c) || count($list) >= LP_AP_CUSTOM_MAX) {
                continue;
            }
            $id = lp_ap_id($c['id'] ?? '', 48);
            if ($id === '' || isset($seen[$id])) {
                continue;
            }
            $colors = [];
            $cc = is_array($c['colors'] ?? null) ? $c['colors'] : [];
            foreach (LP_AP_COLOR_KEYS as $k) {
                $h = lp_ap_hex($cc[$k] ?? null);
                if ($h === '') {
                    continue 2; // un tema sin los cuatro colores no es utilizable
                }
                $colors[$k] = $h;
            }
            $name = lp_clean_text($c['name'] ?? '', 40);
            $seen[$id] = true;
            $list[] = [
                'id' => $id,
                'name' => $name !== '' ? $name : 'Tema',
                'base' => (($c['base'] ?? '') === 'light') ? 'light' : 'dark',
                'colors' => $colors,
            ];
        }
        $out['custom'] = $list;
    }
    if (isset($d['bg']) && is_array($d['bg'])) {
        $b = $d['bg'];
        $type = in_array($b['type'] ?? '', LP_AP_BG_TYPES, true) ? $b['type'] : 'none';
        $bg = [
            'type' => $type,
            'color' => lp_ap_hex($b['color'] ?? null, '#1c1f26'),
            'from' => lp_ap_hex($b['from'] ?? null, '#312e81'),
            'to' => lp_ap_hex($b['to'] ?? null, '#0f172a'),
            'angle' => lp_ap_int($b['angle'] ?? 135, 0, 360, 135),
            'src' => (($b['src'] ?? '') === 'drive') ? 'drive' : 'remote',
            'url' => lp_ap_https($b['url'] ?? ''),
            'fileId' => (lp_drive_id($b['fileId'] ?? '') ?? '') === 'root' ? '' : (lp_drive_id($b['fileId'] ?? '') ?? ''),
            'opacity' => lp_ap_int($b['opacity'] ?? 100, 5, 100, 100),
            'blur' => lp_ap_int($b['blur'] ?? 0, 0, 40, 0),
        ];
        if ($bg['type'] === 'image' && (($bg['src'] === 'remote' && $bg['url'] === '') || ($bg['src'] === 'drive' && $bg['fileId'] === ''))) {
            $bg['type'] = 'none'; // imagen sin URL válida o sin archivo de Drive
        }
        $out['bg'] = $bg;
    }
    return $out;
}
