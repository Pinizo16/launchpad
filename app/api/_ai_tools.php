<?php
/**
 * Launchpad — Herramientas de servidor de la IA: wikidata, files (Drive por chat) y memory (Drive global).
 *
 * Reglas comunes:
 *  - El servidor NO guarda archivos ni memorias: solo hace de proxy hacia Google Drive con el OAuth del usuario.
 *  - El modelo nunca elige IDs de Drive, rutas absolutas ni carpetas raíz: todo se resuelve aquí.
 *  - Respuesta JSON: {ok: bool, text: string}. Salida en texto plano y corta.
 * Compatible con PHP 7.4+.
 */
if (defined('LP_AI_TOOLS_LOADED')) {
    return;
}
define('LP_AI_TOOLS_LOADED', true);

const LP_AI_PARENT_NAME = 'Launchpad';          // carpeta madre en la raíz de Drive
const LP_AI_ROOT_NAME = 'AI';                  // Launchpad/AI (memoria, chats, biblioteca)
const LP_AI_BG_NAME = 'Backgrounds';          // Launchpad/Backgrounds (imagen de fondo de la interfaz)
const LP_AI_ICONS_NAME = 'Link Icons';         // Launchpad/Link Icons (iconos de atajos)
const LP_AI_OLD_ROOT_NAME = 'Launchpad AI';    // nombre ANTIGUO (en la raíz de Drive): se migra solo
const LP_AI_OLD_ICONS_NAME = 'iconosaccesos';  // nombre ANTIGUO (en la raíz de Drive): se migra solo
const LP_AI_MEMORY_NAME = 'memory.json';
const LP_AI_FOLDER_MIME = 'application/vnd.google-apps.folder';
const LP_AI_CHAT_QUOTA = 10485760;      // 10 MB por carpeta de chat
const LP_AI_READ_MAX = 30720;           // 30 KB al leer
const LP_AI_MEMORY_MAX = 102400;        // 100 KB memory.json
const LP_AI_OUT_MAX = 4000;
const LP_AI_WD_OUT_MAX = 2000;
const LP_AI_TOOL_TIMEOUT = 8;
const LP_AI_MEM_CATS = ['preferences', 'projects', 'knowledge', 'instructions', 'other'];

class LpAiToolError extends Exception
{
}

require_once __DIR__ . '/_ai_web.php';

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

function lp_ai_tool_out(bool $ok, string $text, int $max = LP_AI_OUT_MAX): void
{
    if (strlen($text) > $max) {
        $text = lp_ai_cut_utf8($text, $max) . "\n…[truncated]";
    }
    jsonOut(['ok' => $ok, 'text' => $text]);
}

/** Límite de peticiones por usuario (no por IP). */
function lp_ai_user_rate(string $userDir, string $bucket, int $limit, int $windowSec): bool
{
    return lp_with_lock($userDir, 'rate-' . $bucket, function () use ($userDir, $bucket, $limit, $windowSec) {
        $file = $userDir . '/ai_rate_' . preg_replace('/[^a-z0-9_]/i', '', $bucket) . '.json';
        $now = time();
        $r = lp_read_json_file($file);
        $hits = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        $hits = array_values(array_filter($hits, function ($t) use ($now, $windowSec) {
            return is_int($t) && $now - $t < $windowSec;
        }));
        if (count($hits) >= $limit) {
            return false;
        }
        $hits[] = $now;
        lp_write_atomic($file, lp_json_encode($hits));
        return true;
    });
}

/* ------------------------------------------------------------------ */
/* Wikidata                                                            */
/* ------------------------------------------------------------------ */

function lp_ai_wd_cache_get(string $key): ?string
{
    $f = lp_data_dir() . '/wdcache/' . $key . '.json';
    if (is_file($f) && time() - (int)@filemtime($f) < 3600) {
        $s = @file_get_contents($f);
        return is_string($s) ? $s : null;
    }
    return null;
}

function lp_ai_wd_cache_put(string $key, string $body): void
{
    $dir = lp_data_dir() . '/wdcache';
    lp_mkdir($dir, 0750);
    lp_write_atomic($dir . '/' . $key . '.json', $body);
    if (random_int(1, 40) === 1) {
        foreach ((array)@glob($dir . '/*.json') as $f) {
            if (time() - (int)@filemtime($f) > 3600) {
                @unlink($f);
            }
        }
    }
}

function lp_ai_handle_wikidata(string $userDir): void
{
    if (!lp_ai_user_rate($userDir, 'wikidata', 40, 60)) {
        lp_ai_tool_out(false, 'Error: too many wikidata requests, wait a moment.');
    }
    $b = getBody();
    $b = is_array($b) ? $b : [];
    $query = trim((string)($b['query'] ?? ($b['entity'] ?? '')));
    $lang = (($b['language'] ?? '') === 'es') ? 'es' : 'en';
    $asked = [];
    if (isset($b['properties']) && !is_array($b['properties'])) {
        lp_ai_tool_out(false, 'Error: "properties" must be an array of strings.');
    }
    foreach (array_slice(is_array($b['properties'] ?? null) ? $b['properties'] : [], 0, 8) as $p) {
        $p = trim((string)$p);
        if ($p !== '' && strlen($p) <= 80) {
            $asked[] = $p;
        }
    }
    if ($query === '' || strlen($query) > 200) {
        lp_ai_tool_out(false, 'Error: "query" is required (max 200 characters).');
    }
    $langs = $lang === 'en' ? 'en' : $lang . '|en';
    $deadline = microtime(true) + LP_AI_TOOL_TIMEOUT + 4;

    $api = function (array $params) use ($deadline): ?array {
        if (microtime(true) > $deadline) {
            return null;
        }
        $params['format'] = 'json';
        $params['formatversion'] = '2';
        $url = 'https://www.wikidata.org/w/api.php?' . http_build_query($params);
        $key = hash('sha256', $url);
        $cached = lp_ai_wd_cache_get($key);
        if ($cached !== null) {
            $j = json_decode($cached, true);
            return is_array($j) ? $j : null;
        }
        [$status, $body, $cerr] = lp_ai_http('GET', $url, ['Accept: application/json', 'User-Agent: Launchpad/1.0 (personal start page; read-only Wikidata lookup)'], null, 6);
        if ($status !== 200 || $cerr !== '') {
            return null;
        }
        $j = json_decode($body, true);
        if (!is_array($j)) {
            return null;
        }
        lp_ai_wd_cache_put($key, $body);
        return $j;
    };
    $norm = function (string $s): string {
        return function_exists('mb_strtolower') ? mb_strtolower(trim($s), 'UTF-8') : strtolower(trim($s));
    };

    // 1) Entidad: Q-id directo o búsqueda (3 mejores)
    $id = '';
    if (preg_match('/^Q\d{1,12}$/i', $query)) {
        $id = strtoupper($query);
    } else {
        $r = $api(['action' => 'wbsearchentities', 'search' => $query, 'language' => $lang, 'uselang' => $lang, 'type' => 'item', 'limit' => 3]);
        if ($r === null) {
            lp_ai_tool_out(false, 'Error: Wikidata is not reachable right now.');
        }
        $found = array_slice(is_array($r['search'] ?? null) ? $r['search'] : [], 0, 3);
        if (!$found) {
            lp_ai_tool_out(false, 'no entity found');
        }
        // 2) Ambigüedad: el mejor resultado comparte etiqueta con otro candidato
        $top = $norm((string)($found[0]['label'] ?? ''));
        $dup = false;
        foreach (array_slice($found, 1) as $f) {
            if ($norm((string)($f['label'] ?? '')) === $top) {
                $dup = true;
            }
        }
        if ($dup) {
            $lines = ['Ambiguous: several entities match "' . $query . '". Call again with the Q-id as "query":'];
            foreach ($found as $f) {
                $lines[] = '- ' . ($f['id'] ?? '?') . ' | ' . ($f['label'] ?? '') . ' | ' . ($f['description'] ?? '(no description)');
            }
            lp_ai_tool_out(true, implode("\n", $lines), LP_AI_WD_OUT_MAX);
        }
        $id = (string)($found[0]['id'] ?? '');
    }
    if (!preg_match('/^Q\d+$/', $id)) {
        lp_ai_tool_out(false, 'no entity found');
    }

    // 3) Propiedades pedidas → P-id
    $pids = [];
    $missing = [];
    foreach ($asked as $name) {
        if (preg_match('/^P\d{1,6}$/i', $name)) {
            $pids[strtoupper($name)] = $name;
            continue;
        }
        $r = $api(['action' => 'wbsearchentities', 'search' => $name, 'language' => $lang, 'uselang' => $lang, 'type' => 'property', 'limit' => 1]);
        $pid = (string)($r['search'][0]['id'] ?? '');
        if (preg_match('/^P\d+$/', $pid)) {
            $pids[$pid] = $name;
        } else {
            $missing[] = $name;
        }
    }

    // 4) Entidad
    $e = $api(['action' => 'wbgetentities', 'ids' => $id, 'props' => $pids ? 'labels|descriptions|claims' : 'labels|descriptions', 'languages' => $langs]);
    if ($e === null) {
        lp_ai_tool_out(false, 'Error: Wikidata is not reachable right now.');
    }
    $ent = is_array($e['entities'][$id] ?? null) ? $e['entities'][$id] : null;
    if (!$ent || isset($ent['missing'])) {
        lp_ai_tool_out(false, 'no entity found');
    }
    $pick = function ($map) use ($lang) {
        return is_array($map) ? (string)($map[$lang]['value'] ?? $map['en']['value'] ?? '') : '';
    };
    $label = $pick($ent['labels'] ?? []);
    $desc = $pick($ent['descriptions'] ?? []);

    $need = [];
    $rows = [];
    foreach ($pids as $pid => $name) {
        $vals = [];
        foreach (array_slice(is_array($ent['claims'][$pid] ?? null) ? $ent['claims'][$pid] : [], 0, 5) as $c) {
            $val = lp_ai_wd_snak($c['mainsnak'] ?? null, $need);
            if ($val !== '') {
                $vals[] = $val;
            }
        }
        $need[$pid] = true;
        $rows[] = [$pid, $name, $vals];
    }
    $labels = [];
    $ids = array_slice(array_keys($need), 0, 50);
    if ($ids) {
        $r = $api(['action' => 'wbgetentities', 'ids' => implode('|', $ids), 'props' => 'labels', 'languages' => $langs]);
        foreach ((is_array($r['entities'] ?? null) ? $r['entities'] : []) as $k => $en) {
            $labels[$k] = $pick(is_array($en) ? ($en['labels'] ?? []) : []);
        }
    }
    $fill = function ($s) use ($labels) {
        return preg_replace_callback('/\{([QP]\d+)\}/', function ($m) use ($labels) {
            return ($labels[$m[1]] ?? '') !== '' ? $labels[$m[1]] : $m[1];
        }, $s);
    };
    $lines = [($label !== '' ? $label : $id) . ' (' . $id . ')' . ($desc !== '' ? ' — ' . $desc : '')];
    foreach ($rows as [$pid, $name, $vals]) {
        $pl = ($labels[$pid] ?? '') !== '' ? $labels[$pid] : $name;
        $lines[] = '- ' . $pl . ': ' . ($vals ? $fill(implode('; ', $vals)) : 'no value');
    }
    $notFound = false;
    foreach ($missing as $name) {
        $lines[] = 'property not found: ' . $name;
        $notFound = true;
    }
    lp_ai_tool_out(true, implode("\n", $lines), LP_AI_WD_OUT_MAX);
}

/* ------------------------------------------------------------------ */
/* Acceso a Google Drive (con plazo de 8 s por operación)              */
/* ------------------------------------------------------------------ */

function lp_ai_deadline_start(): void
{
    $GLOBALS['lp_ai_deadline'] = microtime(true) + LP_AI_TOOL_TIMEOUT;
}

function lp_ai_time_left(): int
{
    $left = ($GLOBALS['lp_ai_deadline'] ?? (microtime(true) + LP_AI_TOOL_TIMEOUT)) - microtime(true);
    if ($left <= 0.4) {
        throw new LpAiToolError('Timed out (8 s). The result is unknown: check the current state before repeating a write.');
    }
    return (int)max(1, ceil($left));
}

/** Llamada cruda a Drive. Devuelve [código, cuerpo]. Renueva el token una vez ante 401. */
function lp_ai_dv(string $userDir, string $method, string $url, $json = null, ?string $raw = null, ?string $ct = null, array $extra = []): array
{
    $token = getValidAccessToken($userDir);
    if (!$token) {
        throw new LpAiToolError('Google Drive is not connected. Sign in with Google again.');
    }
    $payload = $raw;
    $type = $ct;
    if ($json !== null) {
        $payload = json_encode($json, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $type = 'application/json; charset=UTF-8';
    }
    list($code, $body) = lp_http($method, $url, array_merge(['Authorization: Bearer ' . $token], $extra), $payload, lp_ai_time_left(), $type);
    if ($code === 401) {
        $t = refreshAccessToken($userDir);
        if (!$t) {
            throw new LpAiToolError('Google Drive authorization expired. Sign in with Google again.');
        }
        list($code, $body) = lp_http($method, $url, array_merge(['Authorization: Bearer ' . $t], $extra), $payload, lp_ai_time_left(), $type);
    }
    if ($code === 0 || $body === false) {
        throw new LpAiToolError('Google Drive did not answer in time. The result is unknown: check the current state before repeating a write.');
    }
    return [$code, (string)$body];
}

function lp_ai_dv_fail(int $code, string $body): void
{
    if ($code === 403) {
        throw new LpAiToolError('Google Drive denied the operation (missing permission or quota). Reconnect Google with Drive access.');
    }
    if ($code === 404) {
        throw new LpAiToolError('Not found in Google Drive.');
    }
    if ($code === 429) {
        throw new LpAiToolError('Google Drive rate limit reached. Try again shortly.');
    }
    $err = json_decode($body, true);
    $m = is_array($err) && isset($err['error']['message']) ? substr((string)$err['error']['message'], 0, 160) : 'HTTP ' . $code;
    throw new LpAiToolError('Google Drive error: ' . $m);
}

function lp_ai_dv_json(string $userDir, string $method, string $url, $json = null): array
{
    [$code, $body] = lp_ai_dv($userDir, $method, $url, $json);
    if ($code >= 400) {
        lp_ai_dv_fail($code, $body);
    }
    $d = json_decode($body, true);
    return is_array($d) ? $d : [];
}

function lp_ai_q(string $s): string
{
    return str_replace(['\\', "'"], ['\\\\', "\\'"], $s);
}

const LP_AI_FIELDS = 'id,name,mimeType,size,modifiedTime,parents,trashed,appProperties,version';

function lp_ai_dv_find(string $userDir, string $parentId, string $name, ?string $mime = null, ?array $prop = null): ?array
{
    $q = "name = '" . lp_ai_q($name) . "' and '" . $parentId . "' in parents and trashed = false";
    if ($mime === 'folder') {
        $q .= " and mimeType = '" . LP_AI_FOLDER_MIME . "'";
    }
    if ($prop) {
        $q .= " and appProperties has { key='" . $prop[0] . "' and value='" . lp_ai_q($prop[1]) . "' }";
    }
    $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
        'q' => $q, 'pageSize' => 5, 'fields' => 'files(' . LP_AI_FIELDS . ')', 'orderBy' => 'createdTime',
    ]));
    $f = $d['files'][0] ?? null;
    return is_array($f) ? $f : null;
}

function lp_ai_dv_mkfolder(string $userDir, string $parentId, string $name, array $props = []): array
{
    $meta = ['name' => $name, 'mimeType' => LP_AI_FOLDER_MIME, 'parents' => [$parentId]];
    if ($props) {
        $meta['appProperties'] = $props;
    }
    $f = lp_ai_dv_json($userDir, 'POST', 'https://www.googleapis.com/drive/v3/files?fields=' . rawurlencode(LP_AI_FIELDS), $meta);
    if (empty($f['id'])) {
        throw new LpAiToolError('Could not create the folder in Google Drive.');
    }
    return $f;
}

/* ----- estado (solo IDs de carpetas, nunca contenido) ----- */

function lp_ai_drive_state(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/ai_drive.json');
    $s = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
    $s['chats'] = is_array($s['chats'] ?? null) ? $s['chats'] : [];
    return $s;
}

function lp_ai_drive_state_save(string $userDir, array $s): void
{
    if (count($s['chats']) > 800) {
        $s['chats'] = array_slice($s['chats'], -400, null, true);
    }
    lp_write_atomic($userDir . '/ai_drive.json', lp_json_encode($s));
}

/** Comprueba que una carpeta guardada sigue viva. Devuelve sus datos (id, name, parents) o null. */
function lp_ai_folder_check(string $userDir, string $id): ?array
{
    if ($id === '' || lp_drive_id($id) === null) {
        return null;
    }
    [$code, $body] = lp_ai_dv($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $id . '?fields=id,name,trashed,mimeType,parents');
    $f = json_decode($body, true);
    if ($code < 400 && is_array($f) && empty($f['trashed']) && ($f['mimeType'] ?? '') === LP_AI_FOLDER_MIME) {
        return $f;
    }
    if ($code >= 400 && $code !== 404) {
        lp_ai_dv_fail($code, $body);
    }
    return null;
}

/** Mueve una carpeta existente dentro de $parentId y le pone $name (el contenido y los IDs no cambian). */
function lp_ai_folder_adopt(string $userDir, array $f, string $parentId, string $name): void
{
    $cur = array_values(array_filter((array)($f['parents'] ?? []), 'is_string'));
    $move = !in_array($parentId, $cur, true);
    $rename = (string)($f['name'] ?? '') !== $name;
    if (!$move && !$rename) {
        return;
    }
    $url = 'https://www.googleapis.com/drive/v3/files/' . $f['id'] . '?fields=id';
    if ($move) {
        $url .= '&addParents=' . rawurlencode($parentId);
        $remove = array_values(array_diff($cur, [$parentId]));
        if ($remove) {
            $url .= '&removeParents=' . rawurlencode(implode(',', $remove));
        }
    }
    lp_ai_dv_json($userDir, 'PATCH', $url, $rename ? ['name' => $name] : new stdClass());
}

/** Carpeta «Launchpad» (en la raíz de Drive; contiene «AI» y «Link Icons»). Devuelve su ID. */
function lp_ai_parent(string $userDir, bool $create = true): ?string
{
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['parent'] ?? '');
    if (lp_ai_folder_check($userDir, $id) !== null) {
        return $id;
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $create) {
        $f = lp_ai_dv_find($userDir, 'root', LP_AI_PARENT_NAME, 'folder');
        if (!$f) {
            if (!$create) {
                return null;
            }
            $f = lp_ai_dv_mkfolder($userDir, 'root', LP_AI_PARENT_NAME);
        }
        $s = lp_ai_drive_state($userDir);
        $s['parent'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

/**
 * Carpeta «Launchpad/AI» (se crea la primera vez). Devuelve su ID.
 * Si existe la carpeta antigua «Launchpad AI» (en la raíz de Drive) se mueve y se renombra: mismo contenido y mismos IDs.
 */
function lp_ai_root(string $userDir, bool $create = true): ?string
{
    $parent = lp_ai_parent($userDir, $create);   // fuera del lock (flock no es reentrante)
    if ($parent === null) {
        return null;
    }
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['root'] ?? '');
    $f = lp_ai_folder_check($userDir, $id);
    if ($f !== null) {
        if ((string)($f['name'] ?? '') === LP_AI_ROOT_NAME && in_array($parent, (array)($f['parents'] ?? []), true)) {
            return $id;
        }
        return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $f, $parent, $id) {
            lp_ai_folder_adopt($userDir, $f, $parent, LP_AI_ROOT_NAME);
            return $id;
        });
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $create, $parent) {
        $f = lp_ai_dv_find($userDir, $parent, LP_AI_ROOT_NAME, 'folder');
        if (!$f) {
            $old = lp_ai_dv_find($userDir, 'root', LP_AI_OLD_ROOT_NAME, 'folder');
            if ($old) {
                lp_ai_folder_adopt($userDir, $old, $parent, LP_AI_ROOT_NAME);
                $f = $old;
            }
        }
        if (!$f) {
            if (!$create) {
                return null;
            }
            $f = lp_ai_dv_mkfolder($userDir, $parent, LP_AI_ROOT_NAME);
        }
        $s = lp_ai_drive_state($userDir);
        if ((string)($s['root'] ?? '') !== (string)$f['id']) {
            $s['chatsFolder'] = '';
            $s['memory'] = '';
            $s['chats'] = [];
            $s['libSub'] = [];
        }
        $s['root'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

/**
 * Carpeta «Launchpad/Link Icons» (iconos personalizados de los atajos). Se crea la primera vez.
 * Si existe la antigua «iconosaccesos» (raíz de Drive) se mueve y se renombra; los iconos ya subidos siguen funcionando.
 */
function lp_ai_icons_folder(string $userDir): string
{
    $parent = lp_ai_parent($userDir, true);
    if ($parent === null) {
        throw new LpAiToolError('Could not create the Launchpad folder in Google Drive.');
    }
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['icons'] ?? '');
    $f = lp_ai_folder_check($userDir, $id);
    if ($f !== null && (string)($f['name'] ?? '') === LP_AI_ICONS_NAME && in_array($parent, (array)($f['parents'] ?? []), true)) {
        return $id;
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $parent, $f) {
        if ($f === null) {
            $f = lp_ai_dv_find($userDir, $parent, LP_AI_ICONS_NAME, 'folder');
        }
        if (!$f) {
            $old = lp_ai_dv_find($userDir, 'root', LP_AI_OLD_ICONS_NAME, 'folder');
            if ($old) {
                $f = $old;
            }
        }
        if ($f) {
            lp_ai_folder_adopt($userDir, $f, $parent, LP_AI_ICONS_NAME);
        } else {
            $f = lp_ai_dv_mkfolder($userDir, $parent, LP_AI_ICONS_NAME);
        }
        $s = lp_ai_drive_state($userDir);
        $s['icons'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

/** Carpeta «Launchpad/Backgrounds» (imágenes de fondo de la interfaz). Se crea la primera vez. */
function lp_ai_backgrounds_folder(string $userDir): string
{
    $parent = lp_ai_parent($userDir, true);
    if ($parent === null) {
        throw new LpAiToolError('Could not create the Launchpad folder in Google Drive.');
    }
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['backgrounds'] ?? '');
    $f = lp_ai_folder_check($userDir, $id);
    if ($f !== null && (string)($f['name'] ?? '') === LP_AI_BG_NAME && in_array($parent, (array)($f['parents'] ?? []), true)) {
        return $id;
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $parent, $f) {
        if ($f === null) {
            $f = lp_ai_dv_find($userDir, $parent, LP_AI_BG_NAME, 'folder');
        }
        if (!$f) {
            $f = lp_ai_dv_mkfolder($userDir, $parent, LP_AI_BG_NAME);
        }
        $s = lp_ai_drive_state($userDir);
        $s['backgrounds'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

/** Subcarpeta «chats». */
function lp_ai_chats_folder(string $userDir): string
{
    $root = lp_ai_root($userDir);
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['chatsFolder'] ?? '');
    if ($id !== '' && lp_drive_id($id) !== null) {
        return $id;
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $root) {
        $f = lp_ai_dv_find($userDir, $root, 'chats', 'folder') ?: lp_ai_dv_mkfolder($userDir, $root, 'chats');
        $s = lp_ai_drive_state($userDir);
        $s['chatsFolder'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

function lp_ai_slug(string $t): string
{
    $t = preg_replace('/[^\p{L}\p{N}._+-]+/u', '-', trim($t));
    $t = trim((string)$t, '-._');
    if (function_exists('mb_substr')) {
        $t = mb_substr($t, 0, 50, 'UTF-8');
    } else {
        $t = substr($t, 0, 50);
    }
    return $t;
}

/** Carpeta del chat actual: [id, nombre]. La asociación chat↔carpeta es estable (appProperties.lp_chat). */
function lp_ai_chat_folder(string $userDir, string $chatId): array
{
    $s = lp_ai_drive_state($userDir);
    $c = $s['chats'][$chatId] ?? null;
    $chats = (string)($s['chatsFolder'] ?? '');
    if ($chats === '' || !is_array($c)) {
        $chats = lp_ai_chats_folder($userDir);
        $s = lp_ai_drive_state($userDir);
        $c = $s['chats'][$chatId] ?? null;
    }
    if (is_array($c) && !empty($c['id']) && lp_drive_id($c['id']) !== null) {
        [$code, $body] = lp_ai_dv($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $c['id'] . '?fields=' . rawurlencode('id,name,trashed,parents,appProperties'));
        $f = json_decode($body, true);
        if ($code < 400 && is_array($f) && empty($f['trashed']) && in_array($chats, (array)($f['parents'] ?? []), true) && ($f['appProperties']['lp_chat'] ?? '') === $chatId) {
            return [(string)$f['id'], (string)$f['name']];
        }
        if ($code >= 400 && $code !== 404) {
            lp_ai_dv_fail($code, $body);
        }
    }
    $chats = lp_ai_chats_folder($userDir);
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $chatId, $chats) {
        $q = "'" . $chats . "' in parents and trashed = false and appProperties has { key='lp_chat' and value='" . lp_ai_q($chatId) . "' }";
        $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query(['q' => $q, 'pageSize' => 1, 'fields' => 'files(' . LP_AI_FIELDS . ')']));
        $f = $d['files'][0] ?? null;
        if (!is_array($f)) {
            $title = '';
            $chat = lp_ai_chat_read(lp_ai_chats_dir($userDir), $chatId);
            if (is_array($chat)) {
                $title = (string)($chat['title'] ?? '');
            }
            $name = lp_ai_slug($title);
            if ($name === '') {
                $name = $chatId;
            }
            $other = lp_ai_dv_find($userDir, $chats, $name, 'folder');
            if ($other) {
                $name = $name . '-' . substr(hash('sha1', $chatId), 0, 6);
            }
            $f = lp_ai_dv_mkfolder($userDir, $chats, $name, ['lp_chat' => $chatId]);
        }
        $s = lp_ai_drive_state($userDir);
        $s['chats'][$chatId] = ['id' => (string)$f['id']];
        lp_ai_drive_state_save($userDir, $s);
        return [(string)$f['id'], (string)$f['name']];
    });
}

/* ------------------------------------------------------------------ */
/* files                                                               */
/* ------------------------------------------------------------------ */

/** Ruta relativa segura → segmentos. */
function lp_ai_fs_path($p, bool $allowEmpty): array
{
    if ($p === null) {
        $p = '';
    }
    if (!is_string($p)) {
        throw new LpAiToolError('Invalid path: must be a string.');
    }
    $p = trim($p);
    if ($p === '' || $p === '.' || $p === './') {
        if ($allowEmpty) {
            return [];
        }
        throw new LpAiToolError('Invalid path: a path is required.');
    }
    if (strlen($p) > 300 || preg_match('/[\x00-\x1F\x7F\\\\]/', $p)) {
        throw new LpAiToolError('Invalid path: forbidden characters.');
    }
    if ($p[0] === '/' || $p[0] === '~' || preg_match('#^[A-Za-z]:#', $p)) {
        throw new LpAiToolError('Invalid path: absolute paths are not allowed.');
    }
    $p = rtrim($p, '/');
    $seg = explode('/', $p);
    if (count($seg) > 8) {
        throw new LpAiToolError('Invalid path: too deep (max 8 levels).');
    }
    foreach ($seg as $i => $s) {
        if ($s === '' || $s === '.' || $s === '..') {
            if ($s === '.' && $i === 0 && count($seg) > 1) {
                continue;
            }
            throw new LpAiToolError('Invalid path: "' . $s . '" is not allowed.');
        }
        if (strlen($s) > 100 || preg_match('/[<>:"|?*]/', $s)) {
            throw new LpAiToolError('Invalid path: unsupported characters in "' . substr($s, 0, 30) . '".');
        }
    }
    return array_values(array_filter($seg, function ($s) {
        return $s !== '.';
    }));
}

function lp_ai_fs_locate(string $userDir, string $rootId, array $seg, bool $createParents): ?array
{
    // Devuelve ['parent' => id, 'name' => último segmento] resolviendo (o creando) los padres
    $parent = $rootId;
    for ($i = 0; $i < count($seg) - 1; $i++) {
        $f = lp_ai_dv_find($userDir, $parent, $seg[$i], null);
        if ($f && ($f['mimeType'] ?? '') !== LP_AI_FOLDER_MIME) {
            throw new LpAiToolError('"' . $seg[$i] . '" is a file, not a directory.');
        }
        if (!$f) {
            if (!$createParents) {
                return null;
            }
            $f = lp_ai_dv_mkfolder($userDir, $parent, $seg[$i]);
        }
        $parent = (string)$f['id'];
    }
    return ['parent' => $parent, 'name' => $seg[count($seg) - 1]];
}

function lp_ai_fs_entry(string $userDir, string $rootId, array $seg): ?array
{
    if (!$seg) {
        return ['id' => $rootId, 'mimeType' => LP_AI_FOLDER_MIME, 'name' => '', 'size' => 0];
    }
    $loc = lp_ai_fs_locate($userDir, $rootId, $seg, false);
    if (!$loc) {
        return null;
    }
    return lp_ai_dv_find($userDir, $loc['parent'], $loc['name']);
}

function lp_ai_fs_usage(string $userDir, string $rootId): int
{
    $total = 0;
    $queue = [$rootId];
    $seen = 0;
    while ($queue && $seen < 60) {
        $dir = array_shift($queue);
        $seen++;
        $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
            'q' => "'" . $dir . "' in parents and trashed = false", 'pageSize' => 1000, 'fields' => 'files(id,mimeType,size)',
        ]));
        foreach ((array)($d['files'] ?? []) as $f) {
            if (($f['mimeType'] ?? '') === LP_AI_FOLDER_MIME) {
                $queue[] = (string)$f['id'];
            } else {
                $total += (int)($f['size'] ?? 0);
            }
        }
    }
    return $total;
}

function lp_ai_mime_for(string $name): string
{
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    $map = ['json' => 'application/json', 'md' => 'text/markdown', 'html' => 'text/html', 'htm' => 'text/html', 'css' => 'text/css', 'csv' => 'text/csv', 'js' => 'text/javascript', 'xml' => 'application/xml'];
    return $map[$ext] ?? 'text/plain';
}

/** Crea o sustituye un archivo de texto. Devuelve true si lo ha creado. */
function lp_ai_fs_put(string $userDir, ?array $existing, string $parent, string $name, string $content): bool
{
    $mime = lp_ai_mime_for($name);
    if ($existing) {
        [$code, $body] = lp_ai_dv($userDir, 'PATCH', 'https://www.googleapis.com/upload/drive/v3/files/' . $existing['id'] . '?uploadType=media&fields=id', null, $content, $mime . '; charset=UTF-8');
        if ($code >= 400) {
            lp_ai_dv_fail($code, $body);
        }
        return false;
    }
    $boundary = 'lp_' . bin2hex(random_bytes(8));
    $meta = json_encode(['name' => $name, 'parents' => [$parent], 'mimeType' => $mime], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $payload = "--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{$meta}\r\n--{$boundary}\r\nContent-Type: {$mime}; charset=UTF-8\r\n\r\n{$content}\r\n--{$boundary}--";
    [$code, $body] = lp_ai_dv($userDir, 'POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', null, $payload, 'multipart/related; boundary=' . $boundary);
    if ($code >= 400) {
        lp_ai_dv_fail($code, $body);
    }
    return true;
}

function lp_ai_fs_download(string $userDir, string $id, ?int $maxBytes = null): string
{
    $extra = $maxBytes !== null ? ['Range: bytes=0-' . ($maxBytes - 1)] : [];
    [$code, $body] = lp_ai_dv($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $id . '?alt=media', null, null, null, $extra);
    if ($code >= 400 && $code !== 416) {
        lp_ai_dv_fail($code, $body);
    }
    return $code === 416 ? '' : $body;
}

function lp_ai_files_run(string $userDir, string $chatId, array $a): string
{
    $action = (string)($a['action'] ?? '');
    $valid = ['list', 'read', 'write', 'append', 'mkdir', 'delete', 'rename', 'exists'];
    if (!in_array($action, $valid, true)) {
        throw new LpAiToolError('Invalid action. Use one of: ' . implode(', ', $valid) . '.');
    }
    [$rootId, $folderName] = lp_ai_chat_folder($userDir, $chatId);
    $base = LP_AI_PARENT_NAME . '/' . LP_AI_ROOT_NAME . '/chats/' . $folderName;
    $show = function (array $seg) use ($base) {
        return $base . ($seg ? '/' . implode('/', $seg) : '');
    };

    if ($action === 'list') {
        $seg = lp_ai_fs_path($a['path'] ?? '', true);
        $e = lp_ai_fs_entry($userDir, $rootId, $seg);
        if (!$e) {
            throw new LpAiToolError('Path not found: ' . implode('/', $seg));
        }
        if (($e['mimeType'] ?? '') !== LP_AI_FOLDER_MIME) {
            throw new LpAiToolError('Not a directory: ' . implode('/', $seg));
        }
        $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
            'q' => "'" . $e['id'] . "' in parents and trashed = false", 'pageSize' => 200, 'orderBy' => 'folder,name', 'fields' => 'files(name,mimeType,size)',
        ]));
        $files = (array)($d['files'] ?? []);
        $lines = ['Path: ' . $show($seg)];
        foreach ($files as $f) {
            $lines[] = (($f['mimeType'] ?? '') === LP_AI_FOLDER_MIME) ? '[dir]  ' . $f['name'] . '/' : '[file] ' . $f['name'] . ' (' . (int)($f['size'] ?? 0) . ' B)';
        }
        if (!$files) {
            $lines[] = '(empty)';
        }
        return implode("\n", $lines);
    }

    if ($action === 'exists') {
        $seg = lp_ai_fs_path($a['path'] ?? '', true);
        $e = lp_ai_fs_entry($userDir, $rootId, $seg);
        if (!$e) {
            return 'exists: false';
        }
        return 'exists: true' . "\n" . 'type: ' . (($e['mimeType'] ?? '') === LP_AI_FOLDER_MIME ? 'directory' : 'file');
    }

    if ($action === 'read') {
        $seg = lp_ai_fs_path($a['path'] ?? '', false);
        $e = lp_ai_fs_entry($userDir, $rootId, $seg);
        if (!$e) {
            throw new LpAiToolError('File not found: ' . implode('/', $seg));
        }
        if (($e['mimeType'] ?? '') === LP_AI_FOLDER_MIME) {
            throw new LpAiToolError('Is a directory: use list.');
        }
        if (strpos((string)($e['mimeType'] ?? ''), 'application/vnd.google-apps.') === 0) {
            throw new LpAiToolError('Unsupported file type (not plain text).');
        }
        $size = (int)($e['size'] ?? 0);
        $text = $size > LP_AI_READ_MAX ? lp_ai_fs_download($userDir, (string)$e['id'], LP_AI_READ_MAX) : lp_ai_fs_download($userDir, (string)$e['id']);
        if (strlen($text) > LP_AI_READ_MAX) {
            $text = substr($text, 0, LP_AI_READ_MAX);
        }
        $text = lp_ai_cut_utf8($text, LP_AI_READ_MAX);
        if ($size > LP_AI_READ_MAX) {
            $text .= "\n…[truncated: the file has " . $size . ' bytes, only the first ' . LP_AI_READ_MAX . ' are shown]';
        }
        return $text === '' ? '(empty file)' : $text;
    }

    $lockName = 'aifiles-' . substr(hash('sha1', $chatId), 0, 10);
    return lp_with_lock($userDir, $lockName, function () use ($userDir, $rootId, $a, $action, $show) {
        if ($action === 'write' || $action === 'append') {
            $seg = lp_ai_fs_path($a['path'] ?? '', false);
            if (!isset($a['content']) || !is_string($a['content'])) {
                throw new LpAiToolError('"content" is required and must be a string.');
            }
            $content = $a['content'];
            if (strpos($content, "\0") !== false) {
                throw new LpAiToolError('Binary content is not supported.');
            }
            $loc = lp_ai_fs_locate($userDir, $rootId, $seg, true);
            $e = lp_ai_dv_find($userDir, $loc['parent'], $loc['name']);
            if ($e && ($e['mimeType'] ?? '') === LP_AI_FOLDER_MIME) {
                throw new LpAiToolError('A directory with that name already exists.');
            }
            $old = '';
            $oldSize = 0;
            if ($e && $action === 'append') {
                $oldSize = (int)($e['size'] ?? 0);
                $old = lp_ai_fs_download($userDir, (string)$e['id']);
            } elseif ($e) {
                $oldSize = (int)($e['size'] ?? 0);
            }
            $final = $old . $content;
            if (lp_ai_fs_usage($userDir, $rootId) - $oldSize + strlen($final) > LP_AI_CHAT_QUOTA) {
                throw new LpAiToolError('Chat storage limit reached (10 MB). Delete files first.');
            }
            $created = lp_ai_fs_put($userDir, $e, $loc['parent'], $loc['name'], $final);
            if ($action === 'append') {
                return ($created ? 'File created successfully.' : 'Content appended successfully.') . "\nPath: " . $show($seg);
            }
            return ($created ? 'File created successfully.' : 'File updated successfully.') . "\nPath: " . $show($seg);
        }

        if ($action === 'mkdir') {
            $seg = lp_ai_fs_path($a['path'] ?? '', false);
            $parent = $rootId;
            $made = false;
            foreach ($seg as $name) {
                $f = lp_ai_dv_find($userDir, $parent, $name);
                if ($f && ($f['mimeType'] ?? '') !== LP_AI_FOLDER_MIME) {
                    throw new LpAiToolError('"' . $name . '" is a file, not a directory.');
                }
                if (!$f) {
                    $f = lp_ai_dv_mkfolder($userDir, $parent, $name);
                    $made = true;
                }
                $parent = (string)$f['id'];
            }
            return ($made ? 'Directory created successfully.' : 'Directory already exists.') . "\nPath: " . $show($seg);
        }

        if ($action === 'delete') {
            $seg = lp_ai_fs_path($a['path'] ?? '', false);
            $e = lp_ai_fs_entry($userDir, $rootId, $seg);
            if (!$e) {
                throw new LpAiToolError('Path not found: ' . implode('/', $seg));
            }
            if (($e['mimeType'] ?? '') === LP_AI_FOLDER_MIME) {
                $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query(['q' => "'" . $e['id'] . "' in parents and trashed = false", 'pageSize' => 1, 'fields' => 'files(id)']));
                if (!empty($d['files'])) {
                    throw new LpAiToolError('Directory is not empty: delete its contents first.');
                }
            }
            lp_ai_dv_json($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . $e['id'] . '?fields=id', ['trashed' => true]);
            return 'Deleted successfully.' . "\nPath: " . $show($seg);
        }

        if ($action === 'rename') {
            $from = lp_ai_fs_path($a['path'] ?? '', false);
            $to = lp_ai_fs_path($a['to'] ?? '', false);
            if (array_slice($to, 0, count($from)) === $from) {
                throw new LpAiToolError('Cannot move a path into itself.');
            }
            $e = lp_ai_fs_entry($userDir, $rootId, $from);
            if (!$e) {
                throw new LpAiToolError('Path not found: ' . implode('/', $from));
            }
            if (lp_ai_fs_entry($userDir, $rootId, $to)) {
                throw new LpAiToolError('Destination already exists: ' . implode('/', $to));
            }
            $locFrom = lp_ai_fs_locate($userDir, $rootId, $from, false);
            $locTo = lp_ai_fs_locate($userDir, $rootId, $to, true);
            $url = 'https://www.googleapis.com/drive/v3/files/' . $e['id'] . '?fields=id';
            if ($locTo['parent'] !== $locFrom['parent']) {
                $url .= '&addParents=' . $locTo['parent'] . '&removeParents=' . $locFrom['parent'];
            }
            lp_ai_dv_json($userDir, 'PATCH', $url, ['name' => $locTo['name']]);
            return 'Renamed successfully.' . "\nFrom: " . $show($from) . "\nTo: " . $show($to);
        }
        throw new LpAiToolError('Invalid action.');
    });
}

function lp_ai_handle_files(string $userDir): void
{
    if (!lp_ai_user_rate($userDir, 'files', 150, 60)) {
        lp_ai_tool_out(false, 'Error: too many file operations, wait a moment.');
    }
    $b = getBody();
    $b = is_array($b) ? $b : [];
    $chatId = lp_ai_chat_id($b['chatId'] ?? '');
    if ($chatId === '') {
        lp_ai_tool_out(false, 'Error: no active chat for the files tool.');
    }
    $args = is_array($b['args'] ?? null) ? $b['args'] : [];
    lp_ai_deadline_start();
    try {
        lp_ai_tool_out(true, lp_ai_files_run($userDir, $chatId, $args), 31000);
    } catch (LpAiToolError $e) {
        lp_ai_tool_out(false, 'Error: ' . $e->getMessage());
    } catch (Throwable $e) {
        error_log('[launchpad-ai] files: ' . get_class($e) . ' ' . substr($e->getMessage(), 0, 200));
        lp_ai_tool_out(false, 'Error: the file operation failed.');
    }
}

/* ------------------------------------------------------------------ */
/* memory                                                              */
/* ------------------------------------------------------------------ */

function lp_ai_mem_norm(string $s): string
{
    $s = function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
    if (class_exists('Normalizer')) {
        $n = Normalizer::normalize($s, Normalizer::FORM_D);
        if (is_string($n)) {
            $s = preg_replace('/\p{Mn}+/u', '', $n);
        }
    } else {
        $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    }
    return trim((string)preg_replace('/[^\p{L}\p{N}]+/u', ' ', (string)$s));
}

function lp_ai_mem_tokens(string $s): array
{
    static $stop = ['de', 'la', 'el', 'en', 'un', 'una', 'los', 'las', 'que', 'por', 'con', 'para', 'del', 'al', 'es', 'se', 'lo', 'mi', 'me', 'tu', 'the', 'and', 'for', 'with', 'that', 'this', 'you', 'are', 'was', 'how', 'what', 'can', 'puedes', 'quiero', 'como', 'una', 'unos', 'muy', 'mas', 'pero', 'hay', 'sobre', 'ayuda', 'hola'];
    $out = [];
    foreach (explode(' ', lp_ai_mem_norm($s)) as $t) {
        if (strlen($t) >= 3 && !in_array($t, $stop, true)) {
            $out[$t] = true;
        }
    }
    return array_slice(array_keys($out), 0, 24);
}

function lp_ai_mem_score(array $m, array $tokens, string $phrase): int
{
    $title = lp_ai_mem_norm((string)($m['title'] ?? ''));
    $content = lp_ai_mem_norm((string)($m['content'] ?? ''));
    $tags = lp_ai_mem_norm(implode(' ', (array)($m['tags'] ?? [])));
    $score = 0;
    foreach ($tokens as $t) {
        if (strpos($title, $t) !== false) {
            $score += 3;
        }
        if (strpos($tags, $t) !== false) {
            $score += 2;
        }
        if (strpos($content, $t) !== false) {
            $score += 1;
        }
    }
    if ($phrase !== '' && (strpos($title, $phrase) !== false || strpos($content, $phrase) !== false)) {
        $score += 4;
    }
    return $score;
}

function lp_ai_mem_valid(array $d): bool
{
    if (!isset($d['version']) || !is_array($d['memories'] ?? null)) {
        return false;
    }
    foreach ($d['memories'] as $m) {
        if (!is_array($m) || !preg_match('/^mem_\d{3,9}$/', (string)($m['id'] ?? '')) || !is_string($m['title'] ?? null) || !is_string($m['content'] ?? null)) {
            return false;
        }
    }
    return true;
}

function lp_ai_mem_now(): string
{
    return gmdate('Y-m-d\TH:i:s\Z');
}

/** Localiza memory.json (lo crea si $create). Devuelve [id|null]. */
function lp_ai_mem_file(string $userDir, bool $create): ?string
{
    $s = lp_ai_drive_state($userDir);
    $id = (string)($s['memory'] ?? '');
    if ($id !== '' && lp_drive_id($id) !== null) {
        return $id;
    }
    $root = lp_ai_root($userDir, $create);
    if ($root === null) {
        return null;
    }
    return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $root, $create) {
        $f = lp_ai_dv_find($userDir, $root, LP_AI_MEMORY_NAME);
        if (!$f) {
            if (!$create) {
                return null;
            }
            $init = lp_json_encode(['version' => 1, 'updated_at' => lp_ai_mem_now(), 'memories' => []]);
            $boundary = 'lp_' . bin2hex(random_bytes(8));
            $meta = json_encode(['name' => LP_AI_MEMORY_NAME, 'parents' => [$root], 'mimeType' => 'application/json']);
            $payload = "--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{$meta}\r\n--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{$init}\r\n--{$boundary}--";
            [$code, $body] = lp_ai_dv($userDir, 'POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', null, $payload, 'multipart/related; boundary=' . $boundary);
            if ($code >= 400) {
                lp_ai_dv_fail($code, $body);
            }
            $f = json_decode($body, true);
            if (empty($f['id'])) {
                throw new LpAiToolError('Could not create memory.json.');
            }
        }
        $s = lp_ai_drive_state($userDir);
        $s['memory'] = (string)$f['id'];
        lp_ai_drive_state_save($userDir, $s);
        return (string)$f['id'];
    });
}

/** Lee memory.json: [datos, versión]. */
function lp_ai_mem_read(string $userDir, string $fid): array
{
    $meta = null;
    for ($i = 0; $i < 2 && $meta === null; $i++) {
        [$code, $body] = lp_ai_dv($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $fid . '?fields=id,version,size,trashed');
        if ($code === 404) {
            // el archivo ya no existe: se olvida el ID y se vuelve a localizar
            $s = lp_ai_drive_state($userDir);
            $s['memory'] = '';
            lp_ai_drive_state_save($userDir, $s);
            $nf = lp_ai_mem_file($userDir, true);
            if ($nf === null || $nf === $fid) {
                throw new LpAiToolError('memory.json not found.');
            }
            $fid = $nf;
            continue;
        }
        if ($code >= 400) {
            lp_ai_dv_fail($code, $body);
        }
        $meta = json_decode($body, true);
    }
    if (!is_array($meta) || !empty($meta['trashed'])) {
        throw new LpAiToolError('memory.json is not available.');
    }
    $raw = lp_ai_fs_download($userDir, $fid);
    $raw = trim($raw);
    if ($raw === '') {
        $data = ['version' => 1, 'updated_at' => lp_ai_mem_now(), 'memories' => []];
    } else {
        $data = json_decode($raw, true);
        if (!is_array($data) || !lp_ai_mem_valid($data)) {
            throw new LpAiToolError('Invalid memory format.');
        }
    }
    return [$data, (string)($meta['version'] ?? ''), $fid];
}

function lp_ai_mem_version(string $userDir, string $fid): string
{
    $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $fid . '?fields=version');
    return (string)($d['version'] ?? '');
}

function lp_ai_mem_write(string $userDir, string $fid, array $data): void
{
    $data['version'] = 1;
    $data['updated_at'] = lp_ai_mem_now();
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($json === false || json_decode($json, true) === null || !lp_ai_mem_valid(json_decode($json, true))) {
        throw new LpAiToolError('Invalid memory format.');
    }
    if (strlen($json) > LP_AI_MEMORY_MAX) {
        throw new LpAiToolError('Memory is full (100 KB limit). Delete or shorten some memories first.');
    }
    [$code, $body] = lp_ai_dv($userDir, 'PATCH', 'https://www.googleapis.com/upload/drive/v3/files/' . $fid . '?uploadType=media&fields=id', null, $json, 'application/json; charset=UTF-8');
    if ($code >= 400) {
        lp_ai_dv_fail($code, $body);
    }
}

function lp_ai_mem_line(array $m): string
{
    $tags = !empty($m['tags']) ? ' #' . implode(' #', (array)$m['tags']) : '';
    return $m['id'] . ' [' . ($m['category'] ?? 'other') . '] ' . $m['title'] . ': ' . $m['content'] . $tags;
}

function lp_ai_mem_secret(string $s): bool
{
    return (bool)preg_match('/(sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.|(password|contrase(n|ñ)a|passwd|api[_ -]?key|secret|token)\s*(is|es|:|=)\s*\S{6,})/iu', $s);
}

function lp_ai_mem_clean_tags($t): array
{
    $out = [];
    foreach (array_slice(is_array($t) ? $t : [], 0, 10) as $x) {
        $x = trim(lp_clean_text($x, 24));
        if ($x !== '' && !in_array($x, $out, true)) {
            $out[] = $x;
        }
    }
    return $out;
}

/** Aplica una operación a la memoria ya leída. Devuelve [mensaje, datos modificados|null, ok]. */
function lp_ai_mem_apply(array $data, string $action, array $a, bool $confirmed): array
{
    $list = $data['memories'];
    $cat = $a['category'] ?? null;
    if ($cat !== null && (!is_string($cat) || !in_array($cat, LP_AI_MEM_CATS, true))) {
        throw new LpAiToolError('Invalid category. Use: ' . implode(', ', LP_AI_MEM_CATS) . '.');
    }
    $id = isset($a['id']) ? (string)$a['id'] : '';
    if (in_array($action, ['update', 'delete'], true) && !preg_match('/^mem_\d{3,9}$/', $id)) {
        throw new LpAiToolError('Invalid id (expected format mem_001).');
    }

    if ($action === 'list') {
        $items = array_values(array_filter($list, function ($m) use ($cat) {
            return $cat === null || ($m['category'] ?? 'other') === $cat;
        }));
        $head = "Memory loaded successfully.\nMemories found: " . count($items) . '.';
        $lines = [];
        foreach (array_slice($items, 0, 50) as $m) {
            $lines[] = lp_ai_mem_line($m);
        }
        if (count($items) > 50) {
            $lines[] = '…(showing 50 of ' . count($items) . '; use search to narrow down)';
        }
        return [$head . ($lines ? "\n" . implode("\n", $lines) : ''), null, true];
    }

    if ($action === 'search') {
        $q = trim((string)($a['query'] ?? ''));
        if ($q === '' || strlen($q) > 300) {
            throw new LpAiToolError('"query" is required (max 300 characters).');
        }
        $tokens = lp_ai_mem_tokens($q);
        $phrase = lp_ai_mem_norm($q);
        $scored = [];
        $min = max(1, (int)($a['_min'] ?? 1));
        foreach ($list as $m) {
            if ($cat !== null && ($m['category'] ?? 'other') !== $cat) {
                continue;
            }
            $sc = lp_ai_mem_score($m, $tokens, $phrase);
            if ($sc >= $min) {
                $scored[] = [$sc, $m];
            }
        }
        usort($scored, function ($x, $y) {
            return $y[0] <=> $x[0];
        });
        $scored = array_slice($scored, 0, 8);
        $lines = array_map(function ($p) {
            return lp_ai_mem_line($p[1]);
        }, $scored);
        return ["Memory loaded successfully.\nMemories found: " . count($scored) . '.' . ($lines ? "\n" . implode("\n", $lines) : ''), null, true];
    }

    if ($action === 'add') {
        $title = trim(lp_clean_text($a['title'] ?? '', 120));
        $content = trim(lp_clean_text($a['content'] ?? '', 2000));
        if ($title === '' || $content === '') {
            throw new LpAiToolError('"title" and "content" are required.');
        }
        if (lp_ai_mem_secret($title . ' ' . $content)) {
            throw new LpAiToolError('Refused: do not store passwords, tokens or API keys in memory.');
        }
        if (count($list) >= 500) {
            throw new LpAiToolError('Memory is full (500 entries). Delete some first.');
        }
        $nt = lp_ai_mem_norm($title);
        $nc = lp_ai_mem_norm($content);
        foreach ($list as $m) {
            $mt = lp_ai_mem_norm((string)$m['title']);
            $mc = lp_ai_mem_norm((string)$m['content']);
            $sim = 0.0;
            similar_text($nc, $mc, $sim);
            if ($nc === $mc || ($nt === $mt && ($cat === null || ($m['category'] ?? 'other') === $cat)) || $sim >= 88) {
                return ["Memory already exists.\nID: " . $m['id'] . "\nUse update to change it.", null, true];
            }
        }
        $max = 0;
        foreach ($list as $m) {
            $max = max($max, (int)substr((string)$m['id'], 4));
        }
        $new = 'mem_' . str_pad((string)($max + 1), 3, '0', STR_PAD_LEFT);
        $now = lp_ai_mem_now();
        $list[] = ['id' => $new, 'category' => $cat ?? 'other', 'title' => $title, 'content' => $content, 'tags' => lp_ai_mem_clean_tags($a['tags'] ?? []), 'created_at' => $now, 'updated_at' => $now];
        $data['memories'] = $list;
        return ["Memory added successfully.\nID: " . $new, $data, true];
    }

    if ($action === 'update') {
        foreach ($list as $i => $m) {
            if ($m['id'] !== $id) {
                continue;
            }
            $changed = false;
            if (array_key_exists('title', $a)) {
                $t = trim(lp_clean_text($a['title'], 120));
                if ($t === '') {
                    throw new LpAiToolError('"title" cannot be empty.');
                }
                $m['title'] = $t;
                $changed = true;
            }
            if (array_key_exists('content', $a)) {
                $c = trim(lp_clean_text($a['content'], 2000));
                if ($c === '') {
                    throw new LpAiToolError('"content" cannot be empty.');
                }
                $m['content'] = $c;
                $changed = true;
            }
            if ($cat !== null) {
                $m['category'] = $cat;
                $changed = true;
            }
            if (array_key_exists('tags', $a)) {
                $m['tags'] = lp_ai_mem_clean_tags($a['tags']);
                $changed = true;
            }
            if (!$changed) {
                throw new LpAiToolError('Nothing to update: provide title, content, category or tags.');
            }
            if (lp_ai_mem_secret($m['title'] . ' ' . $m['content'])) {
                throw new LpAiToolError('Refused: do not store passwords, tokens or API keys in memory.');
            }
            $m['updated_at'] = lp_ai_mem_now();
            $list[$i] = $m;
            $data['memories'] = $list;
            return ["Memory updated successfully.\nID: " . $id, $data, true];
        }
        return ['Memory not found.', null, false];
    }

    if ($action === 'delete') {
        foreach ($list as $i => $m) {
            if ($m['id'] === $id) {
                array_splice($list, $i, 1);
                $data['memories'] = array_values($list);
                return ["Memory deleted successfully.\nID: " . $id, $data, true];
            }
        }
        return ['Memory not found.', null, false];
    }

    if ($action === 'clear') {
        if (!$confirmed) {
            throw new LpAiToolError('clear requires explicit confirmation from the user and was not confirmed.');
        }
        $n = count($list);
        $data['memories'] = [];
        return ["Memory cleared successfully.\nRemoved: " . $n, $data, true];
    }
    throw new LpAiToolError('Invalid action. Use one of: list, search, add, update, delete, clear.');
}

/** Memoria compacta para incluir en cada prompt: [texto, mostradas, total]. Prioriza instrucciones y preferencias; presupuesto en caracteres. */
function lp_ai_mem_snapshot(string $userDir, int $budget = 6000): array
{
    $fid = lp_ai_mem_file($userDir, false);
    if ($fid === null) {
        return ['', 0, 0];
    }
    [$data] = lp_ai_mem_read($userDir, $fid);
    $list = $data['memories'];
    $rank = ['instructions' => 0, 'preferences' => 1, 'projects' => 2, 'knowledge' => 3, 'other' => 4];
    usort($list, function ($a, $b) use ($rank) {
        $ra = $rank[$a['category'] ?? 'other'] ?? 4;
        $rb = $rank[$b['category'] ?? 'other'] ?? 4;
        if ($ra !== $rb) {
            return $ra <=> $rb;
        }
        return strcmp((string)($b['updated_at'] ?? ''), (string)($a['updated_at'] ?? ''));
    });
    $lines = [];
    $used = 0;
    foreach ($list as $m) {
        $l = '- [' . $m['id'] . ' · ' . ($m['category'] ?? 'other') . '] ' . $m['title'] . ': ' . $m['content'] . (!empty($m['tags']) ? ' #' . implode(' #', (array)$m['tags']) : '');
        if ($used + strlen($l) + 1 > $budget) {
            break;
        }
        $lines[] = $l;
        $used += strlen($l) + 1;
    }
    return [implode("\n", $lines), count($lines), count($list)];
}

function lp_ai_handle_memory(string $userDir): void
{
    if (!lp_ai_user_rate($userDir, 'memory', 150, 60)) {
        lp_ai_tool_out(false, 'Error: too many memory operations, wait a moment.');
    }
    $b = getBody();
    $b = is_array($b) ? $b : [];
    $a = is_array($b['args'] ?? null) ? $b['args'] : [];
    $action = (string)($a['action'] ?? '');
    $confirmed = ($b['confirmed'] ?? false) === true;
    $recall = ($b['recall'] ?? false) === true;
    if ($action === 'snapshot') {
        lp_ai_deadline_start();
        try {
            [$txt, $shown, $total] = lp_ai_mem_snapshot($userDir);
            jsonOut(['ok' => true, 'text' => $txt, 'shown' => $shown, 'total' => $total]);
        } catch (LpAiToolError $e) {
            jsonOut(['ok' => false, 'text' => 'Error: ' . $e->getMessage()]);
        } catch (Throwable $e) {
            error_log('[launchpad-ai] memory snapshot: ' . get_class($e) . ' ' . substr($e->getMessage(), 0, 200));
            jsonOut(['ok' => false, 'text' => 'Error: the memory could not be read.']);
        }
    }
    $readOnly = in_array($action, ['list', 'search'], true);
    if ($recall && $action === 'search') {
        $a['_min'] = 3; // recuperación automática: solo coincidencias claras
    }
    lp_ai_deadline_start();
    try {
        if (!in_array($action, ['list', 'search', 'add', 'update', 'delete', 'clear'], true)) {
            throw new LpAiToolError('Invalid action. Use one of: list, search, add, update, delete, clear.');
        }
        $fid = lp_ai_mem_file($userDir, !$recall);
        if ($fid === null) {
            lp_ai_tool_out(true, "Memory loaded successfully.\nMemories found: 0.");
        }
        if ($readOnly) {
            [$data] = lp_ai_mem_read($userDir, $fid);
            [$msg, , $ok] = lp_ai_mem_apply($data, $action, $a, false);
            lp_ai_tool_out($ok, $msg);
        }
        // Escritura: bloqueo por usuario + comprobación de versión en Drive; si cambió, se relee y se reaplica
        $result = lp_with_lock($userDir, 'ai-memory', function () use ($userDir, $fid, $action, $a, $confirmed) {
            for ($try = 0; $try < 3; $try++) {
                [$data, $ver, $fid2] = lp_ai_mem_read($userDir, $fid);
                [$msg, $new, $ok] = lp_ai_mem_apply($data, $action, $a, $confirmed);
                if ($new === null) {
                    return [$ok, $msg];
                }
                if (lp_ai_mem_version($userDir, $fid2) !== $ver) {
                    continue; // otra conversación modificó el archivo: reconciliar sobre la última versión
                }
                lp_ai_mem_write($userDir, $fid2, $new);
                return [true, $msg];
            }
            throw new LpAiToolError('memory.json is being modified by another conversation. Try again.');
        });
        lp_ai_tool_out($result[0], $result[1]);
    } catch (LpAiToolError $e) {
        lp_ai_tool_out(false, ($e->getMessage() === 'Invalid memory format.' ? '' : 'Error: ') . $e->getMessage());
    } catch (Throwable $e) {
        error_log('[launchpad-ai] memory: ' . get_class($e) . ' ' . substr($e->getMessage(), 0, 200));
        lp_ai_tool_out(false, 'Error: the memory operation failed.');
    }
}
