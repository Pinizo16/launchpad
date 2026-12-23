<?php
/**
 * Launchpad — Panel lateral de Inicio (Bloque 0 + A).
 *
 * Saneadores (lista blanca, valores permitidos y topes de tamaño) de:
 *   - config.panel   → interruptor general, widgets, orden, nº de tarjetas de Noticias, ancho, plegado
 *   - config.modes   → modos de trabajo (secciones, grupos y fijadas que se muestran + búsqueda por defecto + horario)
 *   - notes.json     → notas (máx. 200, 20 000 caracteres cada una, una sola destacada)
 *   - tasks.json     → tareas (máx. 500)
 *   - countdowns.json→ cuentas atrás (máx. 30)
 * El cliente nunca escribe nada sin pasar por estos saneadores.
 */
if (defined('LP_PANEL_LOADED')) {
    return;
}
define('LP_PANEL_LOADED', true);

const LP_PANEL_WIDGETS = ['modes', 'news', 'notes', 'events'];
const LP_NOTES_MAX = 200;
const LP_NOTE_CHARS = 20000;
const LP_TASKS_MAX = 500;
const LP_COUNTDOWNS_MAX = 30;
const LP_MODES_MAX = 6;

function lp_panel_defaults(): array
{
    return [
        'enabled' => true,
        'widgets' => ['modes' => true, 'news' => true, 'notes' => true, 'events' => true],
        'order' => LP_PANEL_WIDGETS,
        'newsCount' => 3,
        'width' => 'normal',
        'collapsed' => false,
        'folded' => [],
    ];
}

/** Sanea solo las claves presentes (lo usa lp_clean_config). */
function lp_clean_panel($d): array
{
    $out = [];
    if (!is_array($d)) {
        return $out;
    }
    foreach (['enabled', 'collapsed'] as $k) {
        if (array_key_exists($k, $d)) {
            $out[$k] = (bool)$d[$k];
        }
    }
    if (isset($d['widgets']) && is_array($d['widgets'])) {
        $w = [];
        foreach (LP_PANEL_WIDGETS as $k) {
            if (array_key_exists($k, $d['widgets'])) {
                $w[$k] = (bool)$d['widgets'][$k];
            }
        }
        $out['widgets'] = lp_as_map($w);
    }
    if (isset($d['order']) && is_array($d['order'])) {
        $o = [];
        foreach ($d['order'] as $id) {
            if (is_string($id) && in_array($id, LP_PANEL_WIDGETS, true) && !in_array($id, $o, true)) {
                $o[] = $id;
            }
        }
        foreach (LP_PANEL_WIDGETS as $id) { // los que falten se añaden al final
            if (!in_array($id, $o, true)) {
                $o[] = $id;
            }
        }
        $out['order'] = $o;
    }
    if (isset($d['folded']) && is_array($d['folded'])) {
        $f = [];
        foreach ($d['folded'] as $id) {
            if (is_string($id) && in_array($id, LP_PANEL_WIDGETS, true) && !in_array($id, $f, true)) {
                $f[] = $id;
            }
        }
        $out['folded'] = $f;
    }
    if (isset($d['newsCount'])) {
        $out['newsCount'] = max(3, min(5, (int)$d['newsCount']));
    }
    if (isset($d['width'])) {
        $out['width'] = in_array($d['width'], ['normal', 'narrow'], true) ? $d['width'] : 'normal';
    }
    return $out;
}

/** Configuración efectiva del panel (valores por defecto + lo guardado). */
function lp_panel_cfg($config): array
{
    $p = lp_panel_defaults();
    if (is_array($config) && isset($config['panel']) && is_array($config['panel'])) {
        $c = lp_clean_panel($config['panel']);
        $w = (array)($c['widgets'] ?? []);
        unset($c['widgets']);
        $p = array_merge($p, $c);
        $p['widgets'] = array_merge($p['widgets'], $w);
    }
    return $p;
}

function lp_panel_news_on($config): bool
{
    $p = lp_panel_cfg($config);
    return $p['enabled'] && !empty($p['widgets']['news']);
}

function lp_panel_news_count($config): int
{
    return (int)lp_panel_cfg($config)['newsCount'];
}

function lp_panel_hhmm($v): ?string
{
    return (is_string($v) && preg_match('/^([01]?\d|2[0-3]):([0-5]\d)$/', $v, $m)) ? sprintf('%02d:%02d', (int)$m[1], (int)$m[2]) : null;
}

function lp_panel_id_list($v, int $max = 300)
{
    if (!is_array($v)) {
        return null; // null = «todo» (sin filtro)
    }
    $out = [];
    foreach ($v as $id) {
        $id = lp_clean_id($id);
        if ($id !== '' && !in_array($id, $out, true)) {
            $out[] = $id;
        }
        if (count($out) >= $max) {
            break;
        }
    }
    return $out;
}

/** config.modes = { activeId, list: [{ id, name, sections, groups, pinned, search, schedule }] } */
function lp_clean_modes($d): array
{
    $out = ['activeId' => '', 'list' => []];
    if (!is_array($d)) {
        return $out;
    }
    $ids = [];
    if (isset($d['list']) && is_array($d['list'])) {
        foreach ($d['list'] as $m) {
            if (!is_array($m)) {
                continue;
            }
            $id = lp_clean_id($m['id'] ?? '');
            $name = trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($m['name'] ?? '', 24)));
            if ($id === '' || $name === '' || isset($ids[$id])) {
                continue;
            }
            $ids[$id] = true;
            $sched = null;
            if (isset($m['schedule']) && is_array($m['schedule'])) {
                $from = lp_panel_hhmm($m['schedule']['from'] ?? null);
                $to = lp_panel_hhmm($m['schedule']['to'] ?? null);
                $days = [];
                foreach ((array)($m['schedule']['days'] ?? []) as $x) {
                    if ((is_int($x) || (is_string($x) && ctype_digit($x))) && (int)$x >= 0 && (int)$x <= 6) {
                        $days[(int)$x] = (int)$x;
                    }
                }
                $days = array_values($days);
                sort($days);
                if ($from !== null && $to !== null && $days && $from !== $to) {
                    $sched = ['days' => $days, 'from' => $from, 'to' => $to];
                }
            }
            $out['list'][] = [
                'id' => $id,
                'name' => $name,
                'sections' => lp_panel_id_list($m['sections'] ?? null),
                'groups' => lp_panel_id_list($m['groups'] ?? null),
                'pinned' => lp_panel_id_list($m['pinned'] ?? null),
                'search' => in_array($m['search'] ?? '', ['web', 'imagenes', 'video'], true) ? $m['search'] : '',
                'schedule' => $sched,
            ];
            if (count($out['list']) >= LP_MODES_MAX) {
                break;
            }
        }
    }
    $active = lp_clean_id($d['activeId'] ?? '');
    $out['activeId'] = ($active !== '' && isset($ids[$active])) ? $active : '';
    return $out;
}

function lp_panel_date($v): string
{
    if (is_string($v) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
        return $v;
    }
    return '';
}

/** notes.json: lista de { id, title, body, pinned, updatedAt }. Solo una nota destacada (la última que se destacó). */
function lp_clean_notes($data): array
{
    $out = [];
    $seen = [];
    if (is_array($data)) {
        foreach ($data as $n) {
            if (!is_array($n)) {
                continue;
            }
            $id = lp_clean_id($n['id'] ?? '');
            if ($id === '' || isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
            $out[] = [
                'id' => $id,
                'title' => trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($n['title'] ?? '', 120))),
                'body' => lp_clean_text($n['body'] ?? '', LP_NOTE_CHARS),
                'pinned' => !empty($n['pinned']),
                'updatedAt' => max(0, min(4102444800000, (int)($n['updatedAt'] ?? 0))),
            ];
            if (count($out) >= LP_NOTES_MAX) {
                break;
            }
        }
    }
    $best = -1;
    $bestAt = -1;
    foreach ($out as $i => $n) {
        if ($n['pinned'] && $n['updatedAt'] >= $bestAt) {
            $best = $i;
            $bestAt = $n['updatedAt'];
        }
    }
    foreach ($out as $i => $n) {
        $out[$i]['pinned'] = ($i === $best);
    }
    return $out;
}

/** tasks.json: lista de { id, title, done, due, priority, order, doneAt }. */
function lp_clean_tasks($data): array
{
    $out = [];
    $seen = [];
    if (is_array($data)) {
        foreach ($data as $t) {
            if (!is_array($t)) {
                continue;
            }
            $id = lp_clean_id($t['id'] ?? '');
            $title = trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($t['title'] ?? '', 200)));
            if ($id === '' || $title === '' || isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
            $done = !empty($t['done']);
            $out[] = [
                'id' => $id,
                'title' => $title,
                'done' => $done,
                'due' => lp_panel_date($t['due'] ?? ''),
                'priority' => (($t['priority'] ?? '') === 'high') ? 'high' : 'normal',
                'order' => max(0, min(1000000, (int)($t['order'] ?? 0))),
                'doneAt' => $done ? max(0, min(4102444800000, (int)($t['doneAt'] ?? 0))) : 0,
            ];
            if (count($out) >= LP_TASKS_MAX) {
                break;
            }
        }
    }
    return $out;
}

/** countdowns.json: lista de { id, title, at (ms UTC), emoji, archived }. */
function lp_clean_countdowns($data): array
{
    $out = [];
    $seen = [];
    if (is_array($data)) {
        foreach ($data as $c) {
            if (!is_array($c)) {
                continue;
            }
            $id = lp_clean_id($c['id'] ?? '');
            $title = trim(preg_replace('/[\r\n]+/', ' ', lp_clean_text($c['title'] ?? '', 80)));
            $at = (int)($c['at'] ?? 0);
            if ($id === '' || $title === '' || $at < 946684800000 || $at > 4102444800000 || isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
            $emoji = trim(preg_replace('/[\x00-\x1F\x7F<>&"\']/u', '', lp_clean_text($c['emoji'] ?? '', 8)));
            $out[] = ['id' => $id, 'title' => $title, 'at' => $at, 'emoji' => $emoji, 'archived' => !empty($c['archived'])];
            if (count($out) >= LP_COUNTDOWNS_MAX) {
                break;
            }
        }
    }
    return $out;
}
