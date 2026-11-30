<?php
/**
 * Launchpad — Pestaña de IAs.
 *  - Proveedores con la API key del propio usuario (cifrada en reposo, nunca vuelve al navegador).
 *  - Proxy de chat con streaming (OpenAI-compatible, Anthropic, Google Gemini).
 *  - Historial de conversaciones en JSON por usuario.
 *  - Biblioteca (prompts, notas, chats, archivos) en una carpeta de Google Drive.
 * Compatible con PHP 7.4+.
 */
if (defined('LP_AI_LOADED')) {
    return;
}
define('LP_AI_LOADED', true);
require_once __DIR__ . '/_ai_tools.php';
require_once __DIR__ . '/_ai_custom.php';

const LP_AI_MAX_CHATS = 400;
const LP_AI_MAX_MESSAGES = 1000;
const LP_AI_MAX_CHAT_BYTES = 9437184;      // 9 MB por conversación
const LP_AI_MAX_ATTACH_BYTES = 5242880;    // adjuntos (base64) que se conservan por conversación
const LP_AI_PROVIDER_TYPES = ['openai', 'anthropic', 'gemini', 'custom'];
const LP_AI_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const LP_AI_LIB_FOLDER_NAME = 'Launchpad IA';   // nombre ANTIGUO de la biblioteca (ahora: Launchpad AI/{notes,images,prompts})
const LP_AI_LIB_SUBS = ['notes', 'images', 'prompts'];
const LP_AI_DRIVE_FIELDS = 'id,name,mimeType,modifiedTime,size,appProperties,webViewLink,parents';

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

function lp_ai_chats_dir(string $userDir): string
{
    $d = $userDir . '/ai_chats';
    lp_mkdir($d);
    return $d;
}

function lp_ai_chat_id($v): string
{
    return (is_string($v) && preg_match('/^[A-Za-z0-9_-]{6,64}$/', $v)) ? $v : '';
}

function lp_ai_clean_model($v): string
{
    $s = is_string($v) ? trim($v) : '';
    return preg_match('#^[A-Za-z0-9._:/@+\-]{1,120}$#', $s) ? $s : '';
}

function lp_ai_bytecut(string $s, int $n): string
{
    return function_exists('mb_strcut') ? mb_strcut($s, 0, $n, 'UTF-8') : substr($s, 0, $n);
}

function lp_ai_now_ms(): int
{
    return (int)(microtime(true) * 1000);
}

function lp_ai_ts($v, int $def): int
{
    return is_numeric($v) ? max(0, (int)$v) : $def;
}

function lp_ai_default_settings(): array
{
    return [
        'insights' => ['items' => [], 'ts' => 0],
        'providers' => [],
        'active' => ['providerId' => '', 'model' => ''],
        'params' => ['temperature' => null, 'maxTokens' => null, 'contextMessages' => null],
        'personas' => [],
        'activePersona' => '',
        'autoTitle' => true,
        'showReasoning' => true,
        'streaming' => true,
        'enterToSend' => true,
        'libraryFolderId' => '',
        'libraryLegacyId' => '',
        'tools' => ['confirmJs' => false, 'memoryRecall' => true, 'progress' => true, 'maxRounds' => 30, 'maxToolCalls' => 40, 'turnSeconds' => 600],
        'search' => ['provider' => 'auto', 'searxUrl' => ''],
    ];
}

function lp_ai_settings_load(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/ai_settings.json');
    $s = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
    $out = array_merge(lp_ai_default_settings(), $s);
    if (!is_array($out['providers'])) {
        $out['providers'] = [];
    }
    return $out;
}

function lp_ai_settings_save(string $userDir, array $s): bool
{
    return lp_write_atomic($userDir . '/ai_settings.json', lp_json_encode($s));
}

function lp_ai_default_base(string $type): string
{
    if ($type === 'anthropic') {
        return 'https://api.anthropic.com/v1';
    }
    if ($type === 'gemini') {
        return 'https://generativelanguage.googleapis.com/v1beta';
    }
    return 'https://api.openai.com/v1';
}

/** URL base de proveedor: solo https, sin credenciales ni query. '' si no es válida. */
function lp_ai_clean_base_url($u): string
{
    if (!is_string($u)) {
        return '';
    }
    $u = trim($u);
    if ($u === '' || strlen($u) > 300) {
        return '';
    }
    $p = @parse_url($u);
    if (!is_array($p) || strtolower((string)($p['scheme'] ?? '')) !== 'https' || empty($p['host'])
        || isset($p['user']) || isset($p['pass']) || isset($p['query']) || isset($p['fragment'])) {
        return '';
    }
    $host = strtolower((string)$p['host']);
    if (!preg_match('/^[a-z0-9.\-\[\]:]+$/', $host)) {
        return '';
    }
    $port = isset($p['port']) ? ':' . (int)$p['port'] : '';
    $path = isset($p['path']) ? rtrim((string)$p['path'], '/') : '';
    if ($path !== '' && !preg_match('#^/[A-Za-z0-9._~\-/%]*$#', $path)) {
        return '';
    }
    return 'https://' . $host . $port . $path;
}

/** Devuelve [ajustes saneados, error|null]. */
function lp_ai_clean_settings($d, array $prev): array
{
    $out = lp_ai_default_settings();
    $out['libraryFolderId'] = (string)($prev['libraryFolderId'] ?? '');
    $out['libraryLegacyId'] = (string)($prev['libraryLegacyId'] ?? '');
    if (!is_array($d)) {
        return [$out, 'Ajustes no válidos'];
    }
    $ids = [];
    foreach ((is_array($d['providers'] ?? null) ? $d['providers'] : []) as $p) {
        if (!is_array($p) || count($out['providers']) >= 20) {
            continue;
        }
        $id = lp_clean_id($p['id'] ?? '');
        $type = (string)($p['type'] ?? '');
        if ($id === '' || !in_array($type, LP_AI_PROVIDER_TYPES, true) || isset($ids[$id])) {
            continue;
        }
        $custom = null;
        if ($type === 'custom') {
            $cc = lp_ai_custom_clean($p['custom'] ?? []);
            if (!$cc['ok']) {
                return [$out, $cc['error']];
            }
            $custom = $cc['cfg'];
            $rawBase = $cc['origin'];
        } else {
            $rawBase = trim((string)($p['baseUrl'] ?? ''));
        }
        $base = $rawBase === '' ? lp_ai_default_base($type) : lp_ai_clean_base_url($rawBase);
        if ($base === '') {
            return [$out, 'La URL base debe empezar por https:// y ser una dirección válida'];
        }
        $models = [];
        foreach (array_slice(is_array($p['models'] ?? null) ? $p['models'] : [], 0, 300) as $m) {
            $m = lp_ai_clean_model($m);
            if ($m !== '' && !in_array($m, $models, true)) {
                $models[] = $m;
            }
        }
        $ids[$id] = true;
        $orCat = (string)($p['openRouterCatalog'] ?? '');
        if ($orCat !== 'free' && $orCat !== 'all') {
            $orCat = '';
        }
        $out['providers'][] = [
            'id' => $id,
            'name' => lp_clean_text($p['name'] ?? '', 60) ?: 'IA',
            'type' => $type,
            'preset' => lp_clean_id($p['preset'] ?? ''),
            'baseUrl' => $base,
            'models' => $models,
            'defaultModel' => lp_ai_clean_model($p['defaultModel'] ?? ''),
            'openRouterCatalog' => $orCat,
        ];
        if ($custom !== null) {
            $out['providers'][count($out['providers']) - 1]['custom'] = $custom;
        }
    }
    $act = is_array($d['active'] ?? null) ? $d['active'] : [];
    $aid = lp_clean_id($act['providerId'] ?? '');
    if ($aid === '' || !isset($ids[$aid])) {
        $aid = $out['providers'] ? $out['providers'][0]['id'] : '';
    }
    $out['active'] = ['providerId' => $aid, 'model' => lp_ai_clean_model($act['model'] ?? '')];

    $pr = is_array($d['params'] ?? null) ? $d['params'] : [];
    $out['params'] = lp_ai_clean_params($pr);
    $cm = $pr['contextMessages'] ?? null;
    $out['params']['contextMessages'] = (is_numeric($cm) && (int)$cm >= 2) ? min(400, (int)$cm) : null;

    foreach (array_slice(is_array($d['personas'] ?? null) ? $d['personas'] : [], 0, 50) as $ps) {
        if (!is_array($ps)) {
            continue;
        }
        $pid = lp_clean_id($ps['id'] ?? '');
        $name = lp_clean_text($ps['name'] ?? '', 60);
        if ($pid === '' || $name === '') {
            continue;
        }
        $out['personas'][] = ['id' => $pid, 'name' => $name, 'prompt' => lp_clean_text($ps['prompt'] ?? '', 8000)];
    }
    $out['activePersona'] = lp_clean_id($d['activePersona'] ?? '');
    $out['autoTitle'] = !array_key_exists('autoTitle', $d) || (bool)$d['autoTitle'];
    $out['showReasoning'] = !array_key_exists('showReasoning', $d) || (bool)$d['showReasoning'];
    $out['streaming'] = !array_key_exists('streaming', $d) || (bool)$d['streaming'];
    $out['enterToSend'] = !array_key_exists('enterToSend', $d) || (bool)$d['enterToSend'];
    $tl = is_array($d['tools'] ?? null) ? $d['tools'] : [];
    $num = function ($v, int $def, int $min, int $max) {
        return is_numeric($v) ? max($min, min($max, (int)$v)) : $def;
    };
    $out['tools'] = [
        'confirmJs' => !empty($tl['confirmJs']),
        'memoryRecall' => !array_key_exists('memoryRecall', $tl) || (bool)$tl['memoryRecall'],
        // «Dar progreso de la respuesta»: modo rápido/complejo, listas y textos de «trabajando…» (desactivarlo ahorra tokens y solicitudes)
        'progress' => !array_key_exists('progress', $tl) || (bool)$tl['progress'],
        'maxRounds' => $num($tl['maxRounds'] ?? null, 30, 2, 60),
        'maxToolCalls' => $num($tl['maxToolCalls'] ?? null, 40, 1, 100),
        'turnSeconds' => $num($tl['turnSeconds'] ?? null, 600, 30, 1800),
    ];
    // Los tres límites con los valores antiguos por defecto (12 · 25 · 180) se pasan a los nuevos: con las rondas se necesitan más solicitudes
    if ($out['tools']['maxRounds'] === 12 && $out['tools']['maxToolCalls'] === 25 && $out['tools']['turnSeconds'] === 180) {
        $out['tools']['maxRounds'] = 30;
        $out['tools']['maxToolCalls'] = 40;
        $out['tools']['turnSeconds'] = 600;
    }
    $sr = is_array($d['search'] ?? null) ? $d['search'] : [];
    $su = trim((string)($sr['searxUrl'] ?? ''));
    if ($su !== '' && (strlen($su) > 200 || !preg_match('~^https://[A-Za-z0-9.\-]+(:\d{2,5})?(/[A-Za-z0-9._~/\-]*)?$~', $su))) {
        $su = '';
    }
    $out['search'] = [
        'provider' => in_array($sr['provider'] ?? '', ['auto', 'brave', 'tavily', 'searxng'], true) ? $sr['provider'] : 'auto',
        'searxUrl' => $su,
    ];
    // Sugerencias del panel (aceptar/rechazar en cliente)
    $ins = is_array($d['insights'] ?? null) ? $d['insights'] : [];
    $items = [];
    foreach (array_slice(is_array($ins['items'] ?? null) ? $ins['items'] : [], 0, 20) as $it) {
        if (!is_array($it)) {
            continue;
        }
        $items[] = [
            'type' => lp_clean_text($it['type'] ?? '', 40),
            'title' => lp_clean_text($it['title'] ?? '', 120),
            'detail' => lp_clean_text($it['detail'] ?? '', 300),
            'payload' => is_array($it['payload'] ?? null) ? $it['payload'] : new stdClass(),
        ];
    }
    $out['insights'] = [
        'items' => $items,
        'ts' => max(0, (int)($ins['ts'] ?? 0)),
    ];
    return [$out, null];
}

function lp_ai_clean_params($pr): array
{
    $pr = is_array($pr) ? $pr : [];
    $t = $pr['temperature'] ?? null;
    $mt = $pr['maxTokens'] ?? null;
    return [
        'temperature' => (is_numeric($t) && $t !== '') ? max(0.0, min(2.0, (float)$t)) : null,
        'maxTokens' => (is_numeric($mt) && (int)$mt >= 1) ? min(200000, (int)$mt) : null,
        'contextMessages' => null,
    ];
}

function lp_ai_find_provider(array $settings, string $id): ?array
{
    foreach ($settings['providers'] as $p) {
        if (($p['id'] ?? '') === $id) {
            return $p;
        }
    }
    return null;
}

/* ------------------------------------------------------------------ */
/* API keys (cifradas en reposo con la misma clave que los tokens)     */
/* ------------------------------------------------------------------ */

function lp_ai_keys_load(string $userDir): array
{
    $f = $userDir . '/ai_keys.json';
    if (!is_file($f)) {
        return [];
    }
    $raw = @file_get_contents($f);
    if ($raw === false) {
        return [];
    }
    try {
        $d = lp_token_decode($raw);
    } catch (Throwable $e) {
        error_log('[launchpad] ai keys: ' . $e->getMessage());
        return [];
    }
    return (is_array($d) && is_array($d['keys'] ?? null)) ? $d['keys'] : [];
}

function lp_ai_keys_save(string $userDir, array $keys): bool
{
    try {
        $enc = lp_token_encode(['keys' => $keys]);
    } catch (Throwable $e) {
        error_log('[launchpad] ai keys: ' . $e->getMessage());
        return false;
    }
    return lp_write_atomic($userDir . '/ai_keys.json', $enc);
}

function lp_ai_settings_public(string $userDir): array
{
    $s = lp_ai_settings_load($userDir);
    $keys = lp_ai_keys_load($userDir);
    $has = [];
    foreach ($s['providers'] as $p) {
        $k = $keys[$p['id']] ?? null;
        if (is_array($k) && !empty($k['key'])) {
            $has[$p['id']] = ['hint' => (string)($k['hint'] ?? '')];
        }
    }
    $s['keys'] = lp_as_map($has);
    $sk = [];
    foreach (['brave', 'tavily'] as $sp) {
        $k = $keys['web:' . $sp] ?? null;
        if (is_array($k) && !empty($k['key'])) {
            $sk[$sp] = (string)($k['hint'] ?? '');
        }
    }
    $s['searchKeys'] = lp_as_map($sk);
    unset($s['libraryFolderId'], $s['libraryLegacyId']);
    return $s;
}

/* ------------------------------------------------------------------ */
/* Salida HTTP segura (anti-SSRF)                                      */
/* ------------------------------------------------------------------ */

function lp_ai_ip_is_public(string $ip): bool
{
    if (preg_match('/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i', $ip, $m)) {
        $ip = $m[1];
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
        return false;
    }
    if (strpos($ip, ':') === false) {
        $n = ip2long($ip);
        if ($n === false) {
            return false;
        }
        // 100.64.0.0/10 (CGNAT) y 0.0.0.0/8
        if (($n & 0xFFC00000) === 0x64400000 || ($n & 0xFF000000) === 0) {
            return false;
        }
    }
    return true;
}

function lp_ai_resolve_host(string $host): array
{
    $h = trim($host, '[]');
    if (filter_var($h, FILTER_VALIDATE_IP)) {
        return [$h];
    }
    $ips = [];
    if (function_exists('dns_get_record')) {
        $recs = @dns_get_record($h, DNS_A | DNS_AAAA);
        if (is_array($recs)) {
            foreach ($recs as $r) {
                if (!empty($r['ip'])) {
                    $ips[] = $r['ip'];
                } elseif (!empty($r['ipv6'])) {
                    $ips[] = $r['ipv6'];
                }
            }
        }
    }
    if (!$ips) {
        $l = @gethostbynamel($h);
        if (is_array($l)) {
            $ips = $l;
        }
    }
    return array_values(array_unique($ips));
}

/**
 * Valida la URL del proveedor (https, host público) y devuelve las entradas
 * CURLOPT_RESOLVE que fijan la IP comprobada (evita DNS rebinding).
 */
function lp_ai_guard_url(string $url): array
{
    $p = @parse_url($url);
    if (!is_array($p) || strtolower((string)($p['scheme'] ?? '')) !== 'https' || empty($p['host']) || isset($p['user']) || isset($p['pass'])) {
        throw new RuntimeException('URL de proveedor no válida (se requiere https).');
    }
    $host = strtolower((string)$p['host']);
    $port = isset($p['port']) ? (int)$p['port'] : 443;
    if ($port < 1 || $port > 65535) {
        throw new RuntimeException('Puerto de proveedor no válido.');
    }
    $ips = lp_ai_resolve_host($host);
    if (!$ips) {
        throw new RuntimeException('No se pudo resolver el servidor del proveedor.');
    }
    foreach ($ips as $ip) {
        if (!lp_ai_ip_is_public($ip)) {
            throw new RuntimeException('El servidor del proveedor no es accesible públicamente.');
        }
    }
    if (filter_var(trim($host, '[]'), FILTER_VALIDATE_IP)) {
        return [];
    }
    $pin = $ips[0];
    foreach ($ips as $ip) {
        if (strpos($ip, ':') === false) {
            $pin = $ip;
            break;
        }
    }
    return [$host . ':' . $port . ':' . (strpos($pin, ':') !== false ? '[' . $pin . ']' : $pin)];
}

/** Petición simple (no streaming). Devuelve [código, cuerpo, error de curl]. */
function lp_ai_http(string $method, string $url, array $headers, ?string $body = null, int $timeout = 25): array
{
    $resolve = lp_ai_guard_url($url);
    $raw = '';
    $status = 0;
    $ch = curl_init($url);
    $opts = [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$status) {
            if (stripos($line, 'HTTP/') === 0) {
                $parts = explode(' ', trim($line), 3);
                $status = isset($parts[1]) ? (int)$parts[1] : 0;
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => function ($c, $chunk) use (&$raw) {
            if (strlen($raw) < 2097152) {
                $raw .= $chunk;
            }
            return strlen($chunk);
        },
    ];
    if ($body !== null) {
        $opts[CURLOPT_POSTFIELDS] = $body;
    }
    if ($resolve) {
        $opts[CURLOPT_RESOLVE] = $resolve;
    }
    curl_setopt_array($ch, $opts);
    curl_exec($ch);
    $cerr = curl_errno($ch) ? curl_error($ch) : '';
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$status > 0 ? $status : $http, $raw, $cerr];
}

/** POST en streaming. $onChunk($chunk) debe devolver false para abortar. [estado, cuerpo de error, error de curl, abortado] */
function lp_ai_stream_http(string $url, array $headers, string $body, callable $onChunk, bool $heartbeat, int $timeout = 300): array
{
    $resolve = lp_ai_guard_url($url);
    $status = 0;
    $errBody = '';
    $aborted = false;
    $lastPing = time();
    $ch = curl_init($url);
    $opts = [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $body,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$status) {
            if (stripos($line, 'HTTP/') === 0) {
                $parts = explode(' ', trim($line), 3);
                $status = isset($parts[1]) ? (int)$parts[1] : 0;
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => function ($c, $chunk) use (&$status, &$errBody, &$aborted, $onChunk) {
            if ($status >= 300 || $status === 0) {
                if (strlen($errBody) < 65536) {
                    $errBody .= substr($chunk, 0, 65536 - strlen($errBody));
                }
                return strlen($chunk);
            }
            if ($onChunk($chunk) === false) {
                $aborted = true;
                return 0;
            }
            return strlen($chunk);
        },
    ];
    if ($heartbeat) {
        $opts[CURLOPT_NOPROGRESS] = false;
        $opts[CURLOPT_PROGRESSFUNCTION] = function () use (&$lastPing) {
            if (time() - $lastPing >= 10) {
                $lastPing = time();
                echo ": ping\n\n";
                @flush();
            }
            return connection_aborted() ? 1 : 0;
        };
    }
    if ($resolve) {
        $opts[CURLOPT_RESOLVE] = $resolve;
    }
    curl_setopt_array($ch, $opts);
    curl_exec($ch);
    $cerr = curl_errno($ch) ? curl_error($ch) : '';
    $http = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$status > 0 ? $status : $http, $errBody, $cerr, $aborted];
}

/** Mensaje legible a partir de la respuesta de error de un proveedor. */
function lp_ai_error_info(string $body, int $status, string $cerr = ''): array
{
    if ($status === 0) {
        return ['message' => 'No se pudo conectar con el proveedor' . ($cerr !== '' ? ' (' . $cerr . ')' : ''), 'status' => 0];
    }
    $msg = '';
    $j = json_decode($body, true);
    if (is_array($j)) {
        if (isset($j['error']) && is_array($j['error'])) {
            $msg = (string)($j['error']['message'] ?? '');
        } elseif (isset($j['error']) && is_string($j['error'])) {
            $msg = $j['error'];
        } elseif (isset($j['message']) && is_string($j['message'])) {
            $msg = $j['message'];
        } elseif (isset($j['detail'])) {
            $msg = is_string($j['detail']) ? $j['detail'] : lp_json_encode($j['detail']);
        }
        if ($msg === '' && isset($j[0]['error']['message'])) {
            $msg = (string)$j[0]['error']['message']; // Gemini a veces envuelve en lista
        }
    }
    if ($msg === '') {
        $msg = trim(strip_tags(substr($body, 0, 300)));
    }
    $msg = lp_clean_text($msg, 600);
    if ($status === 401 || $status === 403) {
        $pre = 'El proveedor rechazó la API key o no tiene permisos (' . $status . ')';
    } elseif ($status === 404) {
        $pre = 'No encontrado: revisa el modelo o la URL base (404)';
    } elseif ($status === 429) {
        $pre = 'Límite de uso o cuota del proveedor (429)';
    } elseif ($status >= 500) {
        $pre = 'Error del proveedor (' . $status . ')';
    } else {
        $pre = 'El proveedor devolvió un error (' . $status . ')';
    }
    return ['message' => $msg !== '' ? $pre . ': ' . $msg : $pre, 'status' => $status, 'raw' => $msg];
}

/* ------------------------------------------------------------------ */
/* Construcción de peticiones por proveedor                            */
/* ------------------------------------------------------------------ */

/** Limpia los mensajes recibidos del cliente: [{role,text,images[],docs[]}] */
function lp_ai_clean_chat_messages($list): array
{
    $out = [];
    if (!is_array($list)) {
        return $out;
    }
    $mediaTotal = 0;
    foreach (array_slice($list, -400) as $m) {
        if (!is_array($m)) {
            continue;
        }
        $role = ($m['role'] ?? '') === 'assistant' ? 'assistant' : (($m['role'] ?? '') === 'user' ? 'user' : '');
        if ($role === '') {
            continue;
        }
        $text = lp_clean_text($m['text'] ?? '', 400000);
        $images = [];
        $docs = [];
        if ($role === 'user') {
            foreach (array_slice(is_array($m['images'] ?? null) ? $m['images'] : [], 0, 8) as $im) {
                $mime = is_array($im) ? (string)($im['mime'] ?? '') : '';
                $data = is_array($im) ? (string)($im['data'] ?? '') : '';
                if (!in_array($mime, LP_AI_IMAGE_MIMES, true) || $data === '' || strlen($data) > 4194304 || $mediaTotal + strlen($data) > 5500000) {
                    continue;
                }
                if (base64_decode($data, true) === false) {
                    continue;
                }
                $mediaTotal += strlen($data);
                $images[] = ['mime' => $mime, 'data' => $data];
            }
            foreach (array_slice(is_array($m['docs'] ?? null) ? $m['docs'] : [], 0, 3) as $dc) {
                $data = is_array($dc) ? (string)($dc['data'] ?? '') : '';
                if (!is_array($dc) || ($dc['mime'] ?? '') !== 'application/pdf' || $data === '' || strlen($data) > 4194304 || $mediaTotal + strlen($data) > 5500000) {
                    continue;
                }
                if (base64_decode($data, true) === false) {
                    continue;
                }
                $mediaTotal += strlen($data);
                $docs[] = ['mime' => 'application/pdf', 'data' => $data, 'name' => lp_clean_text($dc['name'] ?? 'documento.pdf', 120)];
            }
        }
        if ($text === '' && !$images && !$docs) {
            continue;
        }
        $out[] = ['role' => $role, 'text' => $text, 'images' => $images, 'docs' => $docs];
    }
    return lp_ai_normalize_turns($out);
}

/** Quita asistentes iniciales y fusiona turnos consecutivos del mismo rol. */
function lp_ai_normalize_turns(array $msgs): array
{
    $out = [];
    foreach ($msgs as $m) {
        if (!$out && $m['role'] !== 'user') {
            continue;
        }
        $last = count($out) - 1;
        if ($last >= 0 && $out[$last]['role'] === $m['role']) {
            $out[$last]['text'] = trim($out[$last]['text'] . "\n\n" . $m['text']);
            $out[$last]['images'] = array_merge($out[$last]['images'], $m['images']);
            $out[$last]['docs'] = array_merge($out[$last]['docs'], $m['docs']);
        } else {
            $out[] = $m;
        }
    }
    return $out;
}

function lp_ai_openai_messages(string $system, array $msgs): array
{
    $out = [];
    if ($system !== '') {
        $out[] = ['role' => 'system', 'content' => $system];
    }
    foreach ($msgs as $m) {
        if ($m['images']) {
            $parts = [];
            if ($m['text'] !== '') {
                $parts[] = ['type' => 'text', 'text' => $m['text']];
            }
            foreach ($m['images'] as $im) {
                $parts[] = ['type' => 'image_url', 'image_url' => ['url' => 'data:' . $im['mime'] . ';base64,' . $im['data']]];
            }
            $out[] = ['role' => $m['role'], 'content' => $parts];
        } else {
            $out[] = ['role' => $m['role'], 'content' => $m['text']];
        }
    }
    return $out;
}

function lp_ai_anthropic_messages(array $msgs): array
{
    $out = [];
    foreach ($msgs as $m) {
        if ($m['images'] || $m['docs']) {
            $blocks = [];
            foreach ($m['images'] as $im) {
                $blocks[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => $im['mime'], 'data' => $im['data']]];
            }
            foreach ($m['docs'] as $dc) {
                $blocks[] = ['type' => 'document', 'source' => ['type' => 'base64', 'media_type' => 'application/pdf', 'data' => $dc['data']]];
            }
            if ($m['text'] !== '') {
                $blocks[] = ['type' => 'text', 'text' => $m['text']];
            }
            $out[] = ['role' => $m['role'], 'content' => $blocks];
        } else {
            $out[] = ['role' => $m['role'], 'content' => $m['text']];
        }
    }
    return $out;
}

function lp_ai_gemini_contents(array $msgs): array
{
    $out = [];
    foreach ($msgs as $m) {
        $parts = [];
        foreach ($m['images'] as $im) {
            $parts[] = ['inline_data' => ['mime_type' => $im['mime'], 'data' => $im['data']]];
        }
        foreach ($m['docs'] as $dc) {
            $parts[] = ['inline_data' => ['mime_type' => 'application/pdf', 'data' => $dc['data']]];
        }
        if ($m['text'] !== '') {
            $parts[] = ['text' => $m['text']];
        }
        $out[] = ['role' => $m['role'] === 'assistant' ? 'model' : 'user', 'parts' => $parts];
    }
    return $out;
}

function lp_ai_build_request(array $prov, string $key, array $req, array $flags): array
{
    $type = $prov['type'];
    $base = rtrim((string)$prov['baseUrl'], '/');
    $host = strtolower((string)parse_url($base, PHP_URL_HOST));
    $params = $req['params'];
    $headers = ['Accept: text/event-stream'];
    $useTemp = !empty($flags['temp']) && $params['temperature'] !== null;

    if ($type === 'anthropic') {
        $url = $base . '/messages';
        $headers[] = 'x-api-key: ' . $key;
        $headers[] = 'anthropic-version: 2023-06-01';
        $maxT = $flags['maxTokens'] !== null ? (int)$flags['maxTokens'] : 8192;
        $body = [
            'model' => $req['model'],
            'max_tokens' => $maxT,
            'messages' => lp_ai_anthropic_messages($req['messages']),
            'stream' => true,
        ];
        if ($req['system'] !== '') {
            $body['system'] = $req['system'];
        }
        // Razonamiento: sin este parámetro Anthropic no envía "thinking" aunque el modelo lo soporte
        $think = (string)($flags['think'] ?? 'off');
        if ($think === 'enabled' && $maxT >= 2048) {
            $budget = min(10000, max(1024, (int)floor($maxT * 0.6)));
            if ($budget >= $maxT) {
                $budget = $maxT - 1;
            }
            $body['thinking'] = ['type' => 'enabled', 'budget_tokens' => $budget];
        } elseif ($think === 'adaptive_summary') {
            $body['thinking'] = ['type' => 'adaptive', 'display' => 'summarized'];
        } elseif ($think === 'adaptive') {
            $body['thinking'] = ['type' => 'adaptive'];
        }
        // Con thinking activo la API solo admite temperature 1 (o ausente)
        if ($useTemp && !isset($body['thinking'])) {
            $body['temperature'] = min(1.0, (float)$params['temperature']);
        }
    } elseif ($type === 'gemini') {
        $mid = preg_replace('#^models/#', '', $req['model']);
        $url = $base . '/models/' . rawurlencode((string)$mid) . ':streamGenerateContent?alt=sse';
        $headers[] = 'x-goog-api-key: ' . $key;
        $body = ['contents' => lp_ai_gemini_contents($req['messages'])];
        if ($req['system'] !== '') {
            $body['systemInstruction'] = ['parts' => [['text' => $req['system']]]];
        }
        $gc = [];
        if ($useTemp) {
            $gc['temperature'] = (float)$params['temperature'];
        }
        if ($flags['maxTokens'] !== null) {
            $gc['maxOutputTokens'] = (int)$flags['maxTokens'];
        }
        if (($flags['think'] ?? 'off') === 'on') {
            $gc['thinkingConfig'] = ['includeThoughts' => true];
        }
        if ($gc) {
            $body['generationConfig'] = $gc;
        }
    } else {
        $url = $base . '/chat/completions';
        $headers[] = 'Authorization: Bearer ' . $key;
        if ($host === 'openrouter.ai' || substr($host, -14) === '.openrouter.ai') {
            $headers[] = 'HTTP-Referer: https://launchpad.local';
            $headers[] = 'X-Title: Launchpad';
        }
        $body = [
            'model' => $req['model'],
            'messages' => lp_ai_openai_messages($req['system'], $req['messages']),
            'stream' => true,
        ];
        if (!empty($flags['streamOpts'])) {
            $body['stream_options'] = ['include_usage' => true];
        }
        if ($useTemp) {
            $body['temperature'] = (float)$params['temperature'];
        }
        if ($flags['maxTokens'] !== null) {
            $body[$flags['maxKey']] = (int)$flags['maxTokens'];
        }
        $think = (string)($flags['think'] ?? 'off');
        if ($think === 'openrouter') {
            $body['reasoning'] = ['effort' => 'medium'];
        } elseif ($think === 'groq') {
            $body['reasoning_format'] = 'parsed';
        }
    }
    $json = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) {
        throw new RuntimeException('No se pudo preparar la petición.');
    }
    $headers[] = 'Content-Type: application/json';
    return ['url' => $url, 'headers' => $headers, 'body' => $json];
}

/* ------------------------------------------------------------------ */
/* Ejecución con eventos normalizados                                  */
/* ------------------------------------------------------------------ */

/**
 * Modos de "razonamiento" a probar, de más a menos específico. Si el proveedor rechaza uno
 * (el modelo no lo soporta), lp_ai_run pasa al siguiente y al final lo desactiva.
 */
function lp_ai_think_modes(string $type, string $host): array
{
    if ($type === 'anthropic') {
        return ['enabled', 'adaptive_summary', 'adaptive'];
    }
    if ($type === 'gemini') {
        return ['on'];
    }
    if ($host === 'openrouter.ai' || substr($host, -14) === '.openrouter.ai') {
        return ['openrouter'];
    }
    if ($host === 'api.groq.com') {
        return ['groq'];
    }
    // DeepSeek, xAI, Together, Ollama… envían el razonamiento por sí solos (campo o etiquetas)
    return [];
}

/** Corta un string sin partir un carácter UTF-8 a la mitad. */
function lp_ai_cut_utf8(string $s, int $len): string
{
    if ($len <= 0) {
        return '';
    }
    return function_exists('mb_strcut') ? mb_strcut($s, 0, $len, 'UTF-8') : substr($s, 0, $len);
}

/**
 * Separa el razonamiento que algunos modelos mezclan en el contenido entre <think>…</think>
 * (DeepSeek-R1, Qwen, etc. servidos por Ollama, Groq, OpenRouter…).
 * Devuelve [$feed($texto), $flush()]; $out('think'|'delta', $texto) recibe cada trozo.
 */
function lp_ai_think_splitter(callable $out): array
{
    $mode = 'start';   // start: aún no se sabe si empieza con <think> · think · text
    $buf = '';
    $close = '</think>';
    $feed = function (string $text) use (&$mode, &$buf, &$close, $out) {
        $buf .= $text;
        for (;;) {
            if ($mode === 'text') {
                if ($buf !== '') {
                    $out('delta', $buf);
                    $buf = '';
                }
                return;
            }
            if ($mode === 'start') {
                $t = ltrim($buf);
                if ($t === '') {
                    return;
                }
                foreach (['<think>' => '</think>', '<thinking>' => '</thinking>'] as $open => $cl) {
                    if (strpos($t, $open) === 0) {
                        $mode = 'think';
                        $close = $cl;
                        $buf = substr($t, strlen($open));
                        continue 2;
                    }
                }
                foreach (['<think>', '<thinking>'] as $open) {
                    if (strlen($t) < strlen($open) && strpos($open, $t) === 0) {
                        return;   // puede ser el comienzo de la etiqueta: se espera al siguiente trozo
                    }
                }
                $mode = 'text';
                continue;
            }
            // modo think
            $pos = strpos($buf, $close);
            if ($pos === false) {
                $keep = strlen($close) - 1;
                if (strlen($buf) > $keep) {
                    $piece = lp_ai_cut_utf8($buf, strlen($buf) - $keep);
                    if ($piece !== '') {
                        $out('think', $piece);
                        $buf = substr($buf, strlen($piece));
                    }
                }
                return;
            }
            $before = substr($buf, 0, $pos);
            if ($before !== '') {
                $out('think', $before);
            }
            $buf = ltrim(substr($buf, $pos + strlen($close)), "\r\n");
            $mode = 'text';
        }
    };
    $flush = function () use (&$mode, &$buf, $out) {
        if ($buf === '') {
            return;
        }
        $out($mode === 'think' ? 'think' : 'delta', $buf);
        $buf = '';
    };
    return [$feed, $flush];
}

/**
 * Eventos emitidos a $emit:
 *  {t:'delta',text} {t:'think',text} {t:'usage',in,out} {t:'done',stop} {t:'error',message,status}
 */
function lp_ai_run(array $prov, string $key, array $req, callable $emit, bool $heartbeat): void
{
    $type = $prov['type'];
    if ($type === 'custom') {
        lp_ai_run_custom($prov, $key, $req, $emit, $heartbeat);
        return;
    }
    $host = strtolower((string)parse_url((string)$prov['baseUrl'], PHP_URL_HOST));
    $flags = [
        'temp' => $req['params']['temperature'] !== null,
        'maxTokens' => $req['params']['maxTokens'],
        'maxKey' => ($type === 'openai' && $host === 'api.openai.com') ? 'max_completion_tokens' : 'max_tokens',
        'streamOpts' => true,
    ];
    // Razonamiento: solo si la petición lo pide (chat sí; títulos y sugerencias no)
    $thinkModes = !empty($req['reasoning']) ? lp_ai_think_modes($type, $host) : [];
    $thinkIdx = 0;
    $flags['think'] = $thinkModes[0] ?? 'off';

    for ($attempt = 0; $attempt < 8; $attempt++) {
        $usage = null;
        $stop = '';
        $gotAny = false;
        $failed = false;
        $buf = '';

        list($feed, $flushThink) = lp_ai_think_splitter(function ($kind, $txt) use ($emit, &$gotAny) {
            if ($kind === 'think') {
                $emit(['t' => 'think', 'text' => $txt]);
            } else {
                $gotAny = true;
                $emit(['t' => 'delta', 'text' => $txt]);
            }
        });

        $handle = function (array $j) use ($type, $emit, $feed, &$usage, &$stop, &$gotAny, &$failed) {
            if ($type === 'anthropic') {
                $t = (string)($j['type'] ?? '');
                if ($t === 'message_start') {
                    $u = $j['message']['usage'] ?? [];
                    $usage = ['in' => (int)($u['input_tokens'] ?? 0) + (int)($u['cache_read_input_tokens'] ?? 0) + (int)($u['cache_creation_input_tokens'] ?? 0), 'out' => 0];
                } elseif ($t === 'content_block_delta') {
                    $d = $j['delta'] ?? [];
                    if (($d['type'] ?? '') === 'text_delta' && is_string($d['text'] ?? null) && $d['text'] !== '') {
                        $gotAny = true;
                        $emit(['t' => 'delta', 'text' => $d['text']]);
                    } elseif (($d['type'] ?? '') === 'thinking_delta' && is_string($d['thinking'] ?? null)) {
                        $emit(['t' => 'think', 'text' => $d['thinking']]);
                    }
                } elseif ($t === 'message_delta') {
                    $u = $j['usage'] ?? [];
                    if (!is_array($usage)) {
                        $usage = ['in' => 0, 'out' => 0];
                    }
                    if (isset($u['output_tokens'])) {
                        $usage['out'] = (int)$u['output_tokens'];
                    }
                    if (!empty($u['input_tokens'])) {
                        $usage['in'] = (int)$u['input_tokens'];
                    }
                    if (!empty($j['delta']['stop_reason'])) {
                        $stop = (string)$j['delta']['stop_reason'];
                    }
                } elseif ($t === 'error') {
                    $failed = true;
                    $emit(['t' => 'error', 'message' => lp_clean_text($j['error']['message'] ?? 'Error del proveedor', 600), 'status' => 0]);
                    return false;
                }
                return true;
            }
            if ($type === 'gemini') {
                if (isset($j['error'])) {
                    $failed = true;
                    $emit(['t' => 'error', 'message' => lp_clean_text($j['error']['message'] ?? 'Error del proveedor', 600), 'status' => (int)($j['error']['code'] ?? 0)]);
                    return false;
                }
                if (isset($j['promptFeedback']['blockReason'])) {
                    $failed = true;
                    $emit(['t' => 'error', 'message' => 'El proveedor bloqueó la solicitud: ' . lp_clean_text($j['promptFeedback']['blockReason'], 80), 'status' => 0]);
                    return false;
                }
                $c = $j['candidates'][0] ?? null;
                if (is_array($c)) {
                    foreach ((is_array($c['content']['parts'] ?? null) ? $c['content']['parts'] : []) as $part) {
                        if (!is_array($part) || !is_string($part['text'] ?? null) || $part['text'] === '') {
                            continue;
                        }
                        if (!empty($part['thought'])) {
                            $emit(['t' => 'think', 'text' => $part['text']]);
                        } else {
                            $gotAny = true;
                            $emit(['t' => 'delta', 'text' => $part['text']]);
                        }
                    }
                    if (!empty($c['finishReason'])) {
                        $stop = (string)$c['finishReason'];
                    }
                }
                if (is_array($j['usageMetadata'] ?? null)) {
                    $um = $j['usageMetadata'];
                    $usage = ['in' => (int)($um['promptTokenCount'] ?? 0), 'out' => (int)($um['candidatesTokenCount'] ?? 0) + (int)($um['thoughtsTokenCount'] ?? 0)];
                }
                return true;
            }
            // OpenAI-compatible
            if (isset($j['error'])) {
                $failed = true;
                $m = is_array($j['error']) ? (string)($j['error']['message'] ?? 'Error del proveedor') : (string)$j['error'];
                $emit(['t' => 'error', 'message' => lp_clean_text($m, 600), 'status' => 0]);
                return false;
            }
            if (is_array($j['usage'] ?? null) && (isset($j['usage']['prompt_tokens']) || isset($j['usage']['completion_tokens']))) {
                $usage = ['in' => (int)($j['usage']['prompt_tokens'] ?? 0), 'out' => (int)($j['usage']['completion_tokens'] ?? 0)];
            }
            $ch = $j['choices'][0] ?? null;
            if (is_array($ch)) {
                $d = is_array($ch['delta'] ?? null) ? $ch['delta'] : (is_array($ch['message'] ?? null) ? $ch['message'] : []);
                $sentThink = false;
                foreach (['reasoning_content', 'reasoning'] as $rk) {
                    if (is_string($d[$rk] ?? null) && $d[$rk] !== '') {
                        $emit(['t' => 'think', 'text' => $d[$rk]]);
                        $sentThink = true;
                        break;
                    }
                }
                // OpenRouter: si solo llega reasoning_details, se extrae el texto de ahí
                if (!$sentThink && is_array($d['reasoning_details'] ?? null)) {
                    foreach ($d['reasoning_details'] as $rd) {
                        if (!is_array($rd)) {
                            continue;
                        }
                        $rt = is_string($rd['text'] ?? null) ? $rd['text'] : (is_string($rd['summary'] ?? null) ? $rd['summary'] : '');
                        if ($rt !== '') {
                            $emit(['t' => 'think', 'text' => $rt]);
                        }
                    }
                }
                $content = $d['content'] ?? null;
                if (is_array($content)) {
                    // Mistral (Magistral) y otros: lista de bloques {type:'thinking'|'text'}
                    foreach ($content as $chunk) {
                        if (!is_array($chunk)) {
                            continue;
                        }
                        $ct = (string)($chunk['type'] ?? '');
                        if ($ct === 'thinking') {
                            $tt = '';
                            if (is_string($chunk['thinking'] ?? null)) {
                                $tt = $chunk['thinking'];
                            } elseif (is_array($chunk['thinking'] ?? null)) {
                                foreach ($chunk['thinking'] as $sub) {
                                    if (is_array($sub) && is_string($sub['text'] ?? null)) {
                                        $tt .= $sub['text'];
                                    } elseif (is_string($sub)) {
                                        $tt .= $sub;
                                    }
                                }
                            }
                            if ($tt !== '') {
                                $emit(['t' => 'think', 'text' => $tt]);
                            }
                        } elseif ($ct === 'text' && is_string($chunk['text'] ?? null) && $chunk['text'] !== '') {
                            $feed($chunk['text']);
                        }
                    }
                } elseif (is_string($content) && $content !== '') {
                    $feed($content);
                }
                if (!empty($ch['finish_reason'])) {
                    $stop = (string)$ch['finish_reason'];
                }
            }
            return true;
        };

        $onChunk = function ($chunk) use (&$buf, $handle) {
            $buf .= $chunk;
            $buf = str_replace("\r\n", "\n", $buf);
            while (($pos = strpos($buf, "\n\n")) !== false) {
                $event = substr($buf, 0, $pos);
                $buf = substr($buf, $pos + 2);
                $data = '';
                foreach (explode("\n", $event) as $line) {
                    if (strpos($line, 'data:') === 0) {
                        $data .= ($data === '' ? '' : "\n") . ltrim(substr($line, 5), ' ');
                    }
                }
                if ($data === '' || $data === '[DONE]') {
                    continue;
                }
                $j = json_decode($data, true);
                if (is_array($j) && $handle($j) === false) {
                    return false;
                }
            }
            return true;
        };

        try {
            $built = lp_ai_build_request($prov, $key, $req, $flags);
            list($status, $errBody, $cerr, $aborted) = lp_ai_stream_http($built['url'], $built['headers'], $built['body'], $onChunk, $heartbeat);
        } catch (Throwable $e) {
            $emit(['t' => 'error', 'message' => lp_clean_text($e->getMessage(), 300), 'status' => 0]);
            return;
        }
        if ($failed || $aborted) {
            return;
        }
        if ($status >= 200 && $status < 300) {
            // Algunos servidores ignoran stream:true y devuelven JSON completo
            if (!$gotAny && trim($buf) !== '') {
                $j = json_decode($buf, true);
                if (is_array($j)) {
                    $handle($j);
                }
            }
            $flushThink();
            if (is_array($usage)) {
                $emit(['t' => 'usage', 'in' => (int)$usage['in'], 'out' => (int)$usage['out']]);
            }
            $emit(['t' => 'done', 'stop' => $stop]);
            return;
        }

        $info = lp_ai_error_info($errBody, $status, $cerr);
        $low = strtolower((string)($info['raw'] ?? ''));
        $changed = false;
        if ($flags['temp'] && strpos($low, 'temperature') !== false) {
            $flags['temp'] = false;
            $changed = true;
        }
        if ($type === 'openai') {
            if ($flags['maxTokens'] !== null) {
                if ($flags['maxKey'] === 'max_tokens' && strpos($low, 'max_completion_tokens') !== false) {
                    $flags['maxKey'] = 'max_completion_tokens';
                    $changed = true;
                } elseif ($flags['maxKey'] === 'max_completion_tokens' && strpos($low, 'max_tokens') !== false && strpos($low, 'max_completion_tokens') === false) {
                    $flags['maxKey'] = 'max_tokens';
                    $changed = true;
                }
            }
            if ($flags['streamOpts'] && strpos($low, 'stream_options') !== false) {
                $flags['streamOpts'] = false;
                $changed = true;
            }
        }
        if ($type === 'anthropic' && preg_match('/max_tokens:\s*\d+\s*>\s*(\d+)/', (string)($info['raw'] ?? ''), $mm)) {
            $cap = (int)$mm[1];
            $cur = $flags['maxTokens'] !== null ? (int)$flags['maxTokens'] : 8192;
            if ($cap > 0 && $cur > $cap) {
                $flags['maxTokens'] = $cap;
                $changed = true;
            }
        }
        if (!$changed && ($flags['think'] ?? 'off') !== 'off'
            && preg_match('/thinking|budget_tokens|reasoning|thought|adaptive|display|unrecognized|unknown (field|parameter|argument)|extra inputs|additional properties|not permitted|unsupported/', $low)) {
            // El modelo no admite este modo de razonamiento: se prueba el siguiente (o ninguno)
            $thinkIdx++;
            $flags['think'] = $thinkModes[$thinkIdx] ?? 'off';
            $changed = true;
        }
        if ($changed) {
            continue;
        }
        $emit(['t' => 'error', 'message' => $info['message'], 'status' => $status]);
        return;
    }
    $emit(['t' => 'error', 'message' => 'El proveedor rechazó la petición tras varios intentos.', 'status' => 0]);
}

function lp_ai_sse_begin(): void
{
    static $started = false;
    if ($started) {
        return;
    }
    $started = true;
    while (ob_get_level() > 0) {
        @ob_end_clean();
    }
    @ini_set('zlib.output_compression', '0');
    header('Content-Type: text/event-stream; charset=utf-8');
    header('Cache-Control: no-store, no-transform');
    header('X-Accel-Buffering: no');
    header('X-LiteSpeed-Cache-Control: no-cache');
    echo ':' . str_repeat(' ', 2048) . "\n\n"; // relleno para saltar buffers intermedios
    @flush();
}

function lp_ai_sse_send(array $ev): void
{
    lp_ai_sse_begin();
    echo 'data: ' . lp_json_encode($ev) . "\n\n";
    @flush();
}

/* ------------------------------------------------------------------ */
/* Endpoints: ajustes, claves, modelos, chat                           */
/* ------------------------------------------------------------------ */

function lp_ai_handle_settings(string $method, string $userDir): void
{
    if ($method === 'GET') {
        jsonOut(lp_ai_settings_public($userDir));
    }
    if ($method !== 'POST') {
        jsonOut(['error' => 'Método no permitido'], 405);
    }
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Invalid JSON'], 400);
    }
    lp_with_lock($userDir, 'ai-settings', function () use ($userDir, $body) {
        $prev = lp_ai_settings_load($userDir);
        list($clean, $err) = lp_ai_clean_settings($body, $prev);
        if ($err !== null) {
            jsonOut(['error' => $err], 400);
        }
        // Proveedores eliminados: se borra también su clave
        $keep = [];
        foreach ($clean['providers'] as $p) {
            $keep[$p['id']] = true;
        }
        $keys = lp_ai_keys_load($userDir);
        $dirty = false;
        foreach (array_keys($keys) as $kid) {
            if (!isset($keep[$kid])) {
                unset($keys[$kid]);
                $dirty = true;
            }
        }
        if ($dirty) {
            lp_ai_keys_save($userDir, $keys);
        }
        if (!lp_ai_settings_save($userDir, $clean)) {
            jsonOut(['error' => 'No se pudo guardar. Revisa permisos de data/users/.'], 500);
        }
    });
    jsonOut(lp_ai_settings_public($userDir));
}

function lp_ai_handle_key(string $userDir): void
{
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Invalid JSON'], 400);
    }
    $pid = lp_clean_id($body['providerId'] ?? '');
    $key = is_string($body['key'] ?? null) ? trim($body['key']) : '';
    $settings = lp_ai_settings_load($userDir);
    if ($pid === '' || !lp_ai_find_provider($settings, $pid)) {
        jsonOut(['error' => 'Proveedor no encontrado. Guarda primero el proveedor.'], 404);
    }
    if ($key !== '' && !preg_match('/^[\x21-\x7E]{8,500}$/', $key)) {
        jsonOut(['error' => 'La API key no es válida (sin espacios, entre 8 y 500 caracteres).'], 400);
    }
    $ok = lp_with_lock($userDir, 'ai-keys', function () use ($userDir, $pid, $key) {
        $keys = lp_ai_keys_load($userDir);
        if ($key === '') {
            unset($keys[$pid]);
        } else {
            $keys[$pid] = ['key' => $key, 'hint' => substr($key, -4), 'savedAt' => time()];
        }
        return lp_ai_keys_save($userDir, $keys);
    });
    if (!$ok) {
        jsonOut(['error' => 'No se pudo guardar la clave. Comprueba que token_key esté configurado en el servidor.'], 500);
    }
    jsonOut(['ok' => true, 'hint' => $key === '' ? null : substr($key, -4)]);
}

function lp_ai_provider_and_key(string $userDir, string $pid): array
{
    $settings = lp_ai_settings_load($userDir);
    $prov = lp_ai_find_provider($settings, $pid);
    if (!$prov) {
        jsonOut(['error' => 'Proveedor no configurado', 'code' => 'ai_no_provider'], 400);
    }
    $keys = lp_ai_keys_load($userDir);
    $key = (string)($keys[$prov['id']]['key'] ?? '');
    if ($key === '') {
        jsonOut(['error' => 'Falta la API key de este proveedor', 'code' => 'ai_no_key'], 400);
    }
    return [$prov, $key, $settings];
}

function lp_ai_handle_models(string $userDir): void
{
    list($prov, $key) = lp_ai_provider_and_key($userDir, lp_clean_id($_GET['provider'] ?? ''));
    if ($prov['type'] === 'custom') {
        $ms = [];
        foreach ((array)($prov['models'] ?? []) as $m) {
            $ms[] = ['id' => $m, 'name' => $m];
        }
        jsonOut(['ok' => true, 'models' => $ms]);
    }
    $base = rtrim((string)$prov['baseUrl'], '/');
    if ($prov['type'] === 'anthropic') {
        $url = $base . '/models?limit=100';
        $headers = ['x-api-key: ' . $key, 'anthropic-version: 2023-06-01'];
    } elseif ($prov['type'] === 'gemini') {
        $url = $base . '/models?pageSize=200';
        $headers = ['x-goog-api-key: ' . $key];
    } else {
        $url = $base . '/models';
        $headers = ['Authorization: Bearer ' . $key];
    }
    try {
        list($code, $raw, $cerr) = lp_ai_http('GET', $url, $headers, null, 25);
    } catch (Throwable $e) {
        jsonOut(['error' => lp_clean_text($e->getMessage(), 300)], 400);
    }
    if ($code < 200 || $code >= 300) {
        $info = lp_ai_error_info((string)$raw, $code, $cerr);
        jsonOut(['error' => $info['message'], 'code' => 'ai_upstream'], 502);
    }
    $j = json_decode((string)$raw, true);
    $models = [];
    $list = [];
    if (is_array($j)) {
        $list = is_array($j['data'] ?? null) ? $j['data'] : (is_array($j['models'] ?? null) ? $j['models'] : (isset($j[0]) ? $j : []));
    }
    $isOpenAI = $prov['type'] === 'openai' && strtolower((string)parse_url($base, PHP_URL_HOST)) === 'api.openai.com';
    foreach ($list as $m) {
        if (is_string($m)) {
            $id = $m;
            $name = $m;
        } elseif (is_array($m)) {
            $id = (string)($m['id'] ?? ($m['name'] ?? ''));
            $name = (string)($m['display_name'] ?? ($m['displayName'] ?? $id));
            if ($prov['type'] === 'gemini') {
                $methods = is_array($m['supportedGenerationMethods'] ?? null) ? $m['supportedGenerationMethods'] : [];
                if ($methods && !in_array('generateContent', $methods, true)) {
                    continue;
                }
                $id = preg_replace('#^models/#', '', $id);
            }
        } else {
            continue;
        }
        $id = lp_ai_clean_model($id);
        if ($id === '') {
            continue;
        }
        if ($isOpenAI && preg_match('/embed|whisper|tts|dall-e|moderation|davinci|babbage|transcribe|audio|realtime|image|search-preview/i', $id)) {
            continue;
        }
        $models[$id] = ['id' => $id, 'name' => lp_clean_text($name, 120)];
    }
    ksort($models);
    jsonOut(['ok' => true, 'models' => array_values($models)]);
}

function lp_ai_handle_chat(string $userDir): void
{
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Solicitud no válida'], 400);
    }
    if (!lp_rate_limit('ai_chat', 120, 60)) {
        jsonOut(['error' => 'Demasiadas peticiones seguidas. Espera un momento.'], 429);
    }
    list($prov, $key) = lp_ai_provider_and_key($userDir, lp_clean_id($body['providerId'] ?? ''));
    $model = lp_ai_clean_model($body['model'] ?? '');
    if ($model === '') {
        jsonOut(['error' => 'Elige un modelo'], 400);
    }
    $msgs = lp_ai_clean_chat_messages($body['messages'] ?? []);
    if (!$msgs) {
        jsonOut(['error' => 'No hay mensajes que enviar'], 400);
    }
    $stream = !array_key_exists('stream', $body) || $body['stream'] !== false;
    // Razonamiento visible: por defecto sí en el chat en streaming; en peticiones sin streaming
    // (p. ej. el título automático) solo si se pide expresamente.
    $wantReasoning = $stream
        ? (!array_key_exists('reasoning', $body) || $body['reasoning'] !== false)
        : (($body['reasoning'] ?? false) === true);
    $req = [
        'model' => $model,
        'system' => lp_clean_text($body['system'] ?? '', 12000),
        'messages' => $msgs,
        'params' => lp_ai_clean_params($body['params'] ?? []),
        'reasoning' => $wantReasoning,
    ];
    @set_time_limit(300);
    @ignore_user_abort(false);

    if ($stream) {
        lp_ai_sse_begin();
        lp_ai_run($prov, $key, $req, function ($ev) {
            lp_ai_sse_send($ev);
        }, true);
        exit;
    }
    $text = '';
    $thinking = '';
    $usage = null;
    $err = null;
    lp_ai_run($prov, $key, $req, function ($ev) use (&$text, &$thinking, &$usage, &$err) {
        if ($ev['t'] === 'delta') {
            $text .= $ev['text'];
        } elseif ($ev['t'] === 'think') {
            $thinking .= $ev['text'];
        } elseif ($ev['t'] === 'usage') {
            $usage = ['in' => $ev['in'], 'out' => $ev['out']];
        } elseif ($ev['t'] === 'error') {
            $err = $ev;
        }
    }, false);
    if ($err !== null) {
        jsonOut(['error' => $err['message'], 'code' => 'ai_upstream'], 502);
    }
    jsonOut(['ok' => true, 'text' => $text, 'thinking' => $thinking, 'usage' => $usage]);
}

/* ------------------------------------------------------------------ */
/* Historial de conversaciones                                         */
/* ------------------------------------------------------------------ */

function lp_ai_chat_meta(array $c): array
{
    $snippet = '';
    foreach ($c['messages'] as $m) {
        if (($m['role'] ?? '') === 'user' && ($m['content'] ?? '') !== '') {
            $snippet = lp_clean_text($m['content'], 140);
            break;
        }
    }
    return [
        'id' => $c['id'],
        'title' => $c['title'],
        'createdAt' => $c['createdAt'],
        'updatedAt' => $c['updatedAt'],
        'pinned' => !empty($c['pinned']),
        'providerId' => $c['providerId'],
        'model' => $c['model'],
        'count' => count($c['messages']),
        'snippet' => $snippet,
    ];
}

function lp_ai_index_load(string $dir): array
{
    $r = lp_read_json_file($dir . '/index.json');
    if ($r['ok'] && is_array($r['data']) && isset($r['data']['chats']) && is_array($r['data']['chats'])) {
        return $r['data']['chats'];
    }
    $out = [];
    foreach ((array)glob($dir . '/*.json') as $f) {
        if (basename($f) === 'index.json') {
            continue;
        }
        $rr = lp_read_json_file($f);
        if ($rr['ok'] && is_array($rr['data']) && !empty($rr['data']['id']) && is_array($rr['data']['messages'] ?? null)) {
            $out[$rr['data']['id']] = lp_ai_chat_meta($rr['data']);
        }
    }
    return $out;
}

function lp_ai_index_save(string $dir, array $map): bool
{
    return lp_write_atomic($dir . '/index.json', lp_json_encode(['chats' => $map]));
}

function lp_ai_clean_attachments($list): array
{
    $out = [];
    if (!is_array($list)) {
        return $out;
    }
    foreach (array_slice($list, 0, 10) as $a) {
        if (!is_array($a)) {
            continue;
        }
        $kind = (string)($a['kind'] ?? '');
        if (!in_array($kind, ['image', 'pdf', 'text'], true)) {
            continue;
        }
        $item = [
            'kind' => $kind,
            'name' => lp_clean_text($a['name'] ?? 'archivo', 160) ?: 'archivo',
            'mime' => lp_clean_text($a['mime'] ?? '', 80),
            'size' => max(0, (int)($a['size'] ?? 0)),
        ];
        if ($kind === 'text') {
            $item['text'] = lp_clean_text($a['text'] ?? '', 300000);
        } else {
            $data = is_string($a['data'] ?? null) ? $a['data'] : '';
            $okMime = $kind === 'image' ? in_array($item['mime'], LP_AI_IMAGE_MIMES, true) : $item['mime'] === 'application/pdf';
            if ($data !== '' && $okMime && strlen($data) <= 4194304 && base64_decode($data, true) !== false) {
                $item['data'] = $data;
            } else {
                $item['dropped'] = true;
            }
        }
        if (!empty($a['dropped'])) {
            unset($item['data']);
            $item['dropped'] = true;
        }
        $out[] = $item;
    }
    return $out;
}

function lp_ai_clean_chat($d): ?array
{
    if (!is_array($d)) {
        return null;
    }
    $id = lp_ai_chat_id($d['id'] ?? '');
    if ($id === '') {
        return null;
    }
    $now = lp_ai_now_ms();
    $c = [
        'id' => $id,
        'title' => lp_clean_text($d['title'] ?? '', 120),
        'createdAt' => lp_ai_ts($d['createdAt'] ?? $now, $now),
        'updatedAt' => $now,
        'pinned' => !empty($d['pinned']),
        'providerId' => lp_clean_id($d['providerId'] ?? ''),
        'model' => lp_ai_clean_model($d['model'] ?? ''),
        'personaId' => lp_clean_id($d['personaId'] ?? ''),
        'system' => lp_clean_text($d['system'] ?? '', 12000),
        'messages' => [],
    ];
    $seen = [];
    foreach (array_slice(is_array($d['messages'] ?? null) ? $d['messages'] : [], 0, LP_AI_MAX_MESSAGES) as $m) {
        if (!is_array($m)) {
            continue;
        }
        $role = (string)($m['role'] ?? '');
        if ($role !== 'user' && $role !== 'assistant') {
            continue;
        }
        $mid = lp_ai_chat_id($m['id'] ?? '');
        if ($mid === '' || isset($seen[$mid])) {
            $mid = 'm' . bin2hex(random_bytes(6));
        }
        $seen[$mid] = true;
        $msg = [
            'id' => $mid,
            'role' => $role,
            'content' => lp_clean_text($m['content'] ?? '', 300000),
            'ts' => lp_ai_ts($m['ts'] ?? $now, $now),
        ];
        if ($role === 'assistant') {
            $msg['model'] = lp_ai_clean_model($m['model'] ?? '');
            $msg['provider'] = lp_clean_text($m['provider'] ?? '', 60);
            if (is_string($m['thinking'] ?? null) && $m['thinking'] !== '') {
                $msg['thinking'] = lp_clean_text($m['thinking'], 30000);
            }
            if (is_array($m['steps'] ?? null)) {
                $steps = lp_ai_clean_steps($m['steps']);
                if ($steps) {
                    $msg['steps'] = $steps;
                }
            }
            if (isset($m['ms'])) {
                $msg['ms'] = max(0, min(36000000, (int)$m['ms']));
            }
            if (in_array((int)($m['v'] ?? 0), [2, 3], true)) {
                $msg['v'] = (int)$m['v']; // mensaje con solicitudes cronometradas y tokens (3: modo base/complejo)
            }
            if (!empty($m['complex'])) {
                $msg['complex'] = true; // esta respuesta activó el modo complejo: la conversación lo recuerda
            }
            if (in_array($m['limit'] ?? '', ['rounds', 'tools', 'time'], true)) {
                $msg['limit'] = $m['limit'];
            }
            if (is_array($m['usage'] ?? null)) {
                $msg['usage'] = ['in' => max(0, (int)($m['usage']['in'] ?? 0)), 'out' => max(0, (int)($m['usage']['out'] ?? 0))];
                if (!empty($m['usage']['est'])) {
                    $msg['usage']['est'] = true;
                }
            }
            if (!empty($m['stopped'])) {
                $msg['stopped'] = true;
            }
            if (is_string($m['stop'] ?? null) && $m['stop'] !== '') {
                $msg['stop'] = lp_clean_text($m['stop'], 40);
            }
        }
        $att = lp_ai_clean_attachments($m['attachments'] ?? []);
        if ($att) {
            $msg['attachments'] = $att;
        }
        if (($msg['role'] ?? '') === 'user' && is_array($m['useTools'] ?? null)) {
            $ut = [];
            foreach (array_slice($m['useTools'], 0, 5) as $t) {
                if (in_array($t, ['js', 'wikidata', 'files', 'memory', 'web'], true) && !in_array($t, $ut, true)) {
                    $ut[] = $t;
                }
            }
            if ($ut) {
                $msg['useTools'] = $ut;
            }
        }
        if ($msg['content'] === '' && !$att) {
            continue;
        }
        $c['messages'][] = $msg;
    }
    // Presupuesto de adjuntos: se descartan primero los más antiguos
    $total = 0;
    foreach ($c['messages'] as $m) {
        foreach (($m['attachments'] ?? []) as $a) {
            $total += isset($a['data']) ? strlen($a['data']) : 0;
        }
    }
    $nMsgs = count($c['messages']);
    for ($i = 0; $i < $nMsgs && $total > LP_AI_MAX_ATTACH_BYTES; $i++) {
        if (empty($c['messages'][$i]['attachments'])) {
            continue;
        }
        foreach ($c['messages'][$i]['attachments'] as $j => $a) {
            if ($total <= LP_AI_MAX_ATTACH_BYTES) {
                break;
            }
            if (isset($a['data'])) {
                $total -= strlen($a['data']);
                unset($c['messages'][$i]['attachments'][$j]['data']);
                $c['messages'][$i]['attachments'][$j]['dropped'] = true;
            }
        }
    }
    return $c;
}

function lp_ai_chat_read(string $dir, string $id): ?array
{
    $r = lp_read_json_file($dir . '/' . $id . '.json');
    return ($r['ok'] && is_array($r['data'])) ? $r['data'] : null;
}

function lp_ai_handle_chat_save(string $userDir): void
{
    $body = getBody();
    $c = lp_ai_clean_chat(is_array($body) ? ($body['chat'] ?? null) : null);
    if ($c === null) {
        jsonOut(['error' => 'Conversación no válida'], 400);
    }
    $json = lp_json_encode($c);
    if (strlen($json) > LP_AI_MAX_CHAT_BYTES) {
        jsonOut(['error' => 'La conversación es demasiado grande para guardarla. Empieza un chat nuevo.', 'code' => 'chat_too_big'], 413);
    }
    $dir = lp_ai_chats_dir($userDir);
    $meta = lp_with_lock($dir, 'index', function () use ($dir, $c, $json) {
        $map = lp_ai_index_load($dir);
        if (!isset($map[$c['id']]) && count($map) >= LP_AI_MAX_CHATS) {
            jsonOut(['error' => 'Has alcanzado el máximo de ' . LP_AI_MAX_CHATS . ' conversaciones. Elimina algunas para continuar.', 'code' => 'chat_limit'], 409);
        }
        if (!lp_write_atomic($dir . '/' . $c['id'] . '.json', $json)) {
            jsonOut(['error' => 'No se pudo guardar la conversación.'], 500);
        }
        $meta = lp_ai_chat_meta($c);
        $map[$c['id']] = $meta;
        lp_ai_index_save($dir, $map);
        return $meta;
    });
    jsonOut(['ok' => true, 'meta' => $meta]);
}

function lp_ai_handle_chat_meta(string $userDir): void
{
    $body = getBody();
    $id = lp_ai_chat_id(is_array($body) ? ($body['id'] ?? '') : '');
    if ($id === '') {
        jsonOut(['error' => 'Identificador no válido'], 400);
    }
    $dir = lp_ai_chats_dir($userDir);
    $meta = lp_with_lock($dir, 'index', function () use ($dir, $id, $body) {
        $c = lp_ai_chat_read($dir, $id);
        if (!$c) {
            jsonOut(['error' => 'Conversación no encontrada'], 404);
        }
        if (array_key_exists('title', $body)) {
            $c['title'] = lp_clean_text($body['title'], 120);
        }
        if (array_key_exists('pinned', $body)) {
            $c['pinned'] = (bool)$body['pinned'];
        }
        if (!lp_write_atomic($dir . '/' . $id . '.json', lp_json_encode($c))) {
            jsonOut(['error' => 'No se pudo guardar.'], 500);
        }
        $map = lp_ai_index_load($dir);
        $map[$id] = lp_ai_chat_meta($c);
        lp_ai_index_save($dir, $map);
        return $map[$id];
    });
    jsonOut(['ok' => true, 'meta' => $meta]);
}

function lp_ai_handle_chat_delete(string $userDir): void
{
    $body = getBody();
    $body = is_array($body) ? $body : [];
    $dir = lp_ai_chats_dir($userDir);
    lp_with_lock($dir, 'index', function () use ($dir, $body) {
        if (!empty($body['all'])) {
            if (($body['confirm'] ?? '') !== 'DELETE') {
                jsonOut(['error' => 'Envía confirm: DELETE'], 400);
            }
            foreach ((array)glob($dir . '/*.json') as $f) {
                @unlink($f);
            }
            return;
        }
        $id = lp_ai_chat_id($body['id'] ?? '');
        if ($id === '') {
            jsonOut(['error' => 'Identificador no válido'], 400);
        }
        @unlink($dir . '/' . $id . '.json');
        $map = lp_ai_index_load($dir);
        unset($map[$id]);
        lp_ai_index_save($dir, $map);
    });
    jsonOut(['ok' => true]);
}

function lp_ai_handle_search(string $userDir): void
{
    $q = lp_clean_text($_GET['q'] ?? '', 100);
    $len = function_exists('mb_strlen') ? mb_strlen($q, 'UTF-8') : strlen($q);
    if ($len < 2) {
        jsonOut(['results' => []]);
    }
    $dir = lp_ai_chats_dir($userDir);
    $needle = substr(lp_json_encode($q), 1, -1);
    $find = function ($hay, $n) {
        return function_exists('mb_stripos') ? mb_stripos($hay, $n, 0, 'UTF-8') : stripos($hay, $n);
    };
    $results = [];
    $scanned = 0;
    foreach ((array)glob($dir . '/*.json') as $f) {
        if (basename($f) === 'index.json') {
            continue;
        }
        if (++$scanned > 500 || count($results) >= 30) {
            break;
        }
        $raw = @file_get_contents($f);
        if ($raw === false || stripos($raw, $needle) === false) {
            continue;
        }
        $c = json_decode($raw, true);
        if (!is_array($c) || empty($c['id'])) {
            continue;
        }
        $snippet = '';
        $hit = $find((string)($c['title'] ?? ''), $q) !== false;
        foreach ((array)($c['messages'] ?? []) as $m) {
            $txt = (string)($m['content'] ?? '');
            $pos = $find($txt, $q);
            if ($pos !== false) {
                $hit = true;
                $start = max(0, (int)$pos - 50);
                $snippet = function_exists('mb_substr') ? mb_substr($txt, $start, 160, 'UTF-8') : substr($txt, $start, 160);
                break;
            }
        }
        if (!$hit) {
            continue;
        }
        $meta = lp_ai_chat_meta(array_merge(['title' => '', 'createdAt' => 0, 'updatedAt' => 0, 'providerId' => '', 'model' => '', 'messages' => []], $c));
        $meta['match'] = $snippet;
        $results[] = $meta;
    }
    usort($results, function ($a, $b) {
        return $b['updatedAt'] <=> $a['updatedAt'];
    });
    jsonOut(['results' => $results]);
}

/* ------------------------------------------------------------------ */
/* Biblioteca en Google Drive                                          */
/* ------------------------------------------------------------------ */

function lp_ai_folder_info(string $fid): array
{
    return ['id' => $fid, 'link' => 'https://drive.google.com/drive/folders/' . $fid];
}

/**
 * La biblioteca vive en «Launchpad/AI» (la misma carpeta que usan la memoria y los archivos de la IA):
 *   Launchpad/AI/notes    notas, chats guardados y documentos subidos
 *   Launchpad/AI/images   imágenes subidas
 *   Launchpad/AI/prompts  prompts
 * Antes era una carpeta aparte «Launchpad IA» (plana). Se migra sola, por tandas, en cada carga de la biblioteca.
 * Si el usuario eligió su PROPIA carpeta, se respeta (modo «custom», plano).
 */
function lp_ai_lib_fail(Throwable $e): void
{
    jsonOut(['error' => $e->getMessage(), 'code' => 'drive_error'], 502);
}

/** Ids de notes/images/prompts. $verify=true comprueba en Drive y crea lo que falte; false usa los ids guardados. */
function lp_ai_lib_subfolders(string $userDir, bool $verify): array
{
    $st = lp_ai_drive_state($userDir);
    $have = is_array($st['libSub'] ?? null) ? $st['libSub'] : [];
    $complete = true;
    foreach (LP_AI_LIB_SUBS as $n) {
        if (empty($have[$n]) || lp_drive_id($have[$n]) === null) {
            $complete = false;
        }
    }
    if ($complete && !$verify) {
        return ['root' => (string)($st['root'] ?? ''), 'subs' => $have];
    }
    try {
        $root = lp_ai_root($userDir);
        return lp_with_lock($userDir, 'ai-drive', function () use ($userDir, $root) {
            $found = [];
            $d = lp_ai_dv_json($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
                'q' => "'" . $root . "' in parents and mimeType = '" . LP_AI_FOLDER_MIME . "' and trashed = false and (name = 'notes' or name = 'images' or name = 'prompts')",
                'pageSize' => 50, 'fields' => 'files(id,name)', 'orderBy' => 'createdTime',
            ]));
            foreach ((array)($d['files'] ?? []) as $f) {
                $n = (string)($f['name'] ?? '');
                if (in_array($n, LP_AI_LIB_SUBS, true) && !isset($found[$n])) {
                    $found[$n] = (string)$f['id'];
                }
            }
            foreach (LP_AI_LIB_SUBS as $n) {
                if (!isset($found[$n])) {
                    $f = lp_ai_dv_mkfolder($userDir, $root, $n);
                    $found[$n] = (string)$f['id'];
                }
            }
            $st = lp_ai_drive_state($userDir);
            $st['libSub'] = $found;
            lp_ai_drive_state_save($userDir, $st);
            return ['root' => $root, 'subs' => $found];
        });
    } catch (LpAiToolError $e) {
        lp_ai_lib_fail($e);
    }
    return ['root' => '', 'subs' => []];
}

function lp_ai_lib_set_settings(string $userDir, array $changes): void
{
    lp_with_lock($userDir, 'ai-settings', function () use ($userDir, $changes) {
        $s = lp_ai_settings_load($userDir);
        foreach ($changes as $k => $v) {
            $s[$k] = $v;
        }
        lp_ai_settings_save($userDir, $s);
    });
}

/**
 * Contexto de la biblioteca.
 * $verify=true (carga de la lista): comprueba carpetas en Drive, crea lo que falte y detecta la carpeta antigua.
 * $verify=false (leer/guardar/borrar): usa los ids guardados, sin llamadas extra a Drive.
 * @return array{mode:string,root:string,subs:array,legacy:string,allowed:string[],custom:string}
 */
function lp_ai_lib_context(string $userDir, bool $verify): array
{
    $s = lp_ai_settings_load($userDir);
    $custom = (string)($s['libraryFolderId'] ?? '');
    $legacy = (string)($s['libraryLegacyId'] ?? '');
    if ($custom !== '' && lp_drive_id($custom) === null) {
        $custom = '';
    }
    if ($custom !== '' && $verify) {
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $custom . '?fields=id,name,mimeType,trashed');
        $f = json_decode((string)$raw, true);
        $gone = $code === 404 || (is_array($f) && (!empty($f['trashed']) || ($f['mimeType'] ?? '') !== 'application/vnd.google-apps.folder'));
        if ($code >= 400 && $code !== 404) {
            jsonOut(['error' => driveError($raw, 'No se pudo comprobar la carpeta de la biblioteca'), 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
        }
        if ($gone) {
            lp_ai_lib_set_settings($userDir, ['libraryFolderId' => '']);
            $custom = '';
        } elseif (is_array($f) && ($f['name'] ?? '') === LP_AI_LIB_FOLDER_NAME) {
            // La carpeta antigua «Launchpad IA»: la biblioteca pasa a Launchpad AI y sus archivos se mueven
            lp_ai_lib_set_settings($userDir, ['libraryFolderId' => '', 'libraryLegacyId' => $custom]);
            $legacy = $custom;
            $custom = '';
        }
    }
    if ($custom !== '') {
        return ['mode' => 'custom', 'root' => $custom, 'subs' => [], 'legacy' => '', 'allowed' => [$custom], 'custom' => $custom];
    }
    $sf = lp_ai_lib_subfolders($userDir, $verify);
    $allowed = array_values($sf['subs']);
    if ($legacy !== '' && lp_drive_id($legacy) !== null) {
        $allowed[] = $legacy;
    } else {
        $legacy = '';
    }
    return ['mode' => 'managed', 'root' => $sf['root'], 'subs' => $sf['subs'], 'legacy' => $legacy, 'allowed' => $allowed, 'custom' => ''];
}

/** Carpeta de destino para un archivo nuevo. */
function lp_ai_lib_target(array $ctx, string $kind, string $mime): string
{
    if ($ctx['mode'] === 'custom') {
        return $ctx['custom'];
    }
    if (strpos($mime, 'image/') === 0) {
        return (string)$ctx['subs']['images'];
    }
    return (string)$ctx['subs'][$kind === 'prompt' ? 'prompts' : 'notes'];
}

/**
 * Mueve (por tandas, con límite de tiempo) los archivos de la carpeta antigua a la nueva estructura.
 * Cuando queda vacía la envía a la papelera de Drive (recuperable) y deja de ser «legacy».
 */
function lp_ai_lib_migrate(string $userDir, array $ctx, float $deadline): void
{
    $legacy = $ctx['legacy'];
    if ($legacy === '' || $ctx['mode'] !== 'managed') {
        return;
    }
    $clear = function () use ($userDir) {
        lp_ai_lib_set_settings($userDir, ['libraryLegacyId' => '']);
    };
    for ($round = 0; $round < 20; $round++) {
        if (microtime(true) > $deadline) {
            return;
        }
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
            'q' => "'" . $legacy . "' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'",
            'pageSize' => 25, 'fields' => 'files(id,name,mimeType,appProperties)',
        ]));
        if ($code === 404) {
            $clear();
            return;
        }
        if ($code >= 400) {
            return; // se reintenta en la próxima carga
        }
        $files = (array)((json_decode((string)$raw, true) ?: [])['files'] ?? []);
        if (!$files) {
            // ¿queda algo más (subcarpetas)? Si no, la carpeta antigua ya sobra
            list($c2, $r2) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query([
                'q' => "'" . $legacy . "' in parents and trashed = false", 'pageSize' => 1, 'fields' => 'files(id)',
            ]));
            if ($c2 < 400 && !((json_decode((string)$r2, true) ?: [])['files'] ?? [])) {
                driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . $legacy, ['trashed' => true]);
                $clear();
            } elseif ($c2 < 400) {
                $clear(); // con subcarpetas ajenas dentro: no se toca, pero se deja de migrar
            }
            return;
        }
        foreach ($files as $f) {
            if (microtime(true) > $deadline) {
                return;
            }
            $id = (string)($f['id'] ?? '');
            if (lp_drive_id($id) === null) {
                continue;
            }
            $kind = (string)(($f['appProperties']['lp_kind'] ?? ''));
            $target = lp_ai_lib_target($ctx, $kind, (string)($f['mimeType'] ?? ''));
            driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . $id . '?addParents=' . rawurlencode($target) . '&removeParents=' . rawurlencode($legacy) . '&fields=id', ['name' => (string)($f['name'] ?? 'archivo')]);
        }
    }
}

function lp_ai_lib_item(array $f): array
{
    $ap = is_array($f['appProperties'] ?? null) ? $f['appProperties'] : [];
    $kind = in_array($ap['lp_kind'] ?? '', ['prompt', 'note', 'chat'], true) ? (string)$ap['lp_kind'] : 'file';
    $tags = [];
    foreach (explode(',', (string)($ap['lp_tags'] ?? '')) as $t) {
        $t = trim($t);
        if ($t !== '') {
            $tags[] = $t;
        }
    }
    return [
        'id' => (string)($f['id'] ?? ''),
        'name' => (string)($f['name'] ?? ''),
        'kind' => $kind,
        'tags' => array_slice($tags, 0, 10),
        'mime' => (string)($f['mimeType'] ?? ''),
        'size' => (int)($f['size'] ?? 0),
        'modified' => (string)($f['modifiedTime'] ?? ''),
        'link' => (string)($f['webViewLink'] ?? ''),
        'src' => (string)($ap['lp_src'] ?? ''),
        'image' => strpos((string)($f['mimeType'] ?? ''), 'image/') === 0,
    ];
}

/** Comprueba que el archivo existe, no está en la papelera y está en una carpeta de la biblioteca. */
function lp_ai_lib_file(string $userDir, string $fileId, array $allowedFolders): array
{
    list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $fileId . '?fields=' . rawurlencode(LP_AI_DRIVE_FIELDS . ',trashed'));
    if ($code >= 400) {
        jsonOut(['error' => driveError($raw, 'Archivo no encontrado'), 'code' => 'drive_error'], $code === 404 ? 404 : 400);
    }
    $f = json_decode((string)$raw, true);
    if (!is_array($f) || !empty($f['trashed']) || !array_intersect($allowedFolders, (array)($f['parents'] ?? []))) {
        jsonOut(['error' => 'El archivo no pertenece a la biblioteca'], 403);
    }
    return $f;
}

function lp_ai_drive_multipart(string $userDir, ?string $fileId, array $meta, string $content, array $query = []): array
{
    $token = getValidAccessToken($userDir);
    if (!$token) {
        jsonOut(['error' => 'Sin token de Google. Vuelve a iniciar sesión.', 'code' => 'token_missing'], 401);
    }
    $boundary = 'lp_' . bin2hex(random_bytes(8));
    $body = "--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
        . json_encode($meta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)
        . "\r\n--{$boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n" . $content . "\r\n--{$boundary}--";
    $fields = rawurlencode(LP_AI_DRIVE_FIELDS);
    $url = $fileId === null
        ? 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=' . $fields
        : 'https://www.googleapis.com/upload/drive/v3/files/' . $fileId . '?uploadType=multipart&fields=' . $fields;
    if ($query) {
        $url .= '&' . http_build_query($query); // p. ej. addParents/removeParents al cambiar de tipo
    }
    $method = $fileId === null ? 'POST' : 'PATCH';
    $ct = 'multipart/related; boundary=' . $boundary;
    list($code, $raw) = lp_http($method, $url, ['Authorization: Bearer ' . $token], $body, 60, $ct);
    if ($code === 401) {
        $t = refreshAccessToken($userDir);
        if ($t) {
            list($code, $raw) = lp_http($method, $url, ['Authorization: Bearer ' . $t], $body, 60, $ct);
        }
    }
    return [$code, $raw];
}

function lp_ai_lib_props(array $body): array
{
    $kind = in_array($body['kind'] ?? '', ['prompt', 'note', 'chat'], true) ? (string)$body['kind'] : 'note';
    $tags = [];
    foreach (array_slice(is_array($body['tags'] ?? null) ? $body['tags'] : [], 0, 10) as $t) {
        $t = trim(str_replace(',', ' ', lp_clean_text($t, 24)));
        if ($t !== '' && !in_array($t, $tags, true)) {
            $tags[] = $t;
        }
    }
    $props = ['lp_kind' => $kind];
    $joined = lp_ai_bytecut(implode(',', $tags), 100);
    $props['lp_tags'] = $joined === '' ? '-' : $joined;
    $src = lp_ai_bytecut(lp_clean_text($body['src'] ?? '', 60), 100);
    if ($src !== '') {
        $props['lp_src'] = $src;
    }
    return $props;
}

function lp_ai_lib_folder_payload(array $ctx): array
{
    return [
        'folder' => lp_ai_folder_info($ctx['root']),
        'folders' => $ctx['mode'] === 'managed' ? $ctx['subs'] : null,
        'managed' => $ctx['mode'] === 'managed',
    ];
}

function lp_ai_handle_library(string $method, string $sub, string $userDir): void
{
    if ($sub === '' && $method === 'GET') {
        @set_time_limit(60);
        $t0 = microtime(true);
        $ctx = lp_ai_lib_context($userDir, true);
        // Migración desde «Launchpad IA»: una tanda de ~12 s por carga; el resto, en las siguientes
        lp_ai_lib_migrate($userDir, $ctx, $t0 + 12);
        $ctx = lp_ai_lib_context($userDir, false);
        $parents = [];
        foreach ($ctx['allowed'] as $pid) {
            $parents[] = "'" . $pid . "' in parents";
        }
        $items = [];
        $page = '';
        for ($i = 0; $i < 5; $i++) {
            $params = [
                'q' => '(' . implode(' or ', $parents) . ") and trashed = false and mimeType != 'application/vnd.google-apps.folder'",
                'pageSize' => 200,
                'orderBy' => 'modifiedTime desc',
                'fields' => 'nextPageToken,files(' . LP_AI_DRIVE_FIELDS . ')',
            ];
            if ($page !== '') {
                $params['pageToken'] = $page;
            }
            list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
            if ($code >= 400) {
                jsonOut(['error' => driveError($raw, 'No se pudo leer la biblioteca'), 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
            }
            $d = json_decode((string)$raw, true) ?: [];
            foreach ((array)($d['files'] ?? []) as $f) {
                $items[] = lp_ai_lib_item($f);
            }
            $page = (string)($d['nextPageToken'] ?? '');
            if ($page === '') {
                break;
            }
        }
        jsonOut(['ok' => true, 'items' => $items] + lp_ai_lib_folder_payload($ctx));
    }

    if ($sub === 'save' && $method === 'POST') {
        $body = getBody();
        if (!is_array($body)) {
            jsonOut(['error' => 'Invalid JSON'], 400);
        }
        $name = lp_clean_text($body['name'] ?? '', 150);
        $clean = preg_replace('/[\\\\\\/:*?"<>|\x00-\x1F]+/u', ' ', $name);
        $name = trim((string)preg_replace('/\s+/u', ' ', $clean === null ? $name : $clean));
        if ($name === '') {
            jsonOut(['error' => 'Ponle un nombre'], 400);
        }
        if (!preg_match('/\.(md|markdown|txt)$/i', $name)) {
            $name .= '.md';
        }
        $content = lp_clean_text($body['content'] ?? '', 1000000);
        $ctx = lp_ai_lib_context($userDir, false);
        $props = lp_ai_lib_props($body);
        $target = lp_ai_lib_target($ctx, (string)$props['lp_kind'], 'text/markdown');
        $existing = isset($body['id']) && is_string($body['id']) && $body['id'] !== '' ? needDriveId($body['id'], false) : null;
        if ($existing !== null) {
            $cur = lp_ai_lib_file($userDir, $existing, $ctx['allowed']);
            $query = [];
            $parents = (array)($cur['parents'] ?? []);
            if ($ctx['mode'] === 'managed' && !in_array($target, $parents, true)) {
                // Cambió el tipo (p. ej. nota → prompt): el archivo se mueve a su carpeta
                $query = ['addParents' => $target, 'removeParents' => implode(',', array_intersect($parents, $ctx['allowed']))];
            }
            list($code, $raw) = lp_ai_drive_multipart($userDir, $existing, ['name' => $name, 'appProperties' => $props], $content, $query);
        } else {
            list($code, $raw) = lp_ai_drive_multipart($userDir, null, ['name' => $name, 'parents' => [$target], 'mimeType' => 'text/markdown', 'appProperties' => $props], $content);
        }
        if ($code >= 400) {
            jsonOut(['error' => driveError($raw, 'No se pudo guardar en Drive'), 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
        }
        $f = json_decode((string)$raw, true);
        jsonOut(['ok' => true, 'item' => lp_ai_lib_item(is_array($f) ? $f : [])]);
    }

    if ($sub === 'read' && $method === 'GET') {
        $ctx = lp_ai_lib_context($userDir, false); // sin comprobar carpetas en Drive: 2 llamadas en vez de 3
        $id = needDriveId($_GET['id'] ?? '', false);
        $f = lp_ai_lib_file($userDir, $id, $ctx['allowed']);
        $mime = (string)($f['mimeType'] ?? '');
        $name = (string)($f['name'] ?? '');
        if (strpos($mime, 'application/vnd.google-apps.') === 0) {
            if ($mime === 'application/vnd.google-apps.document') {
                $url = 'https://www.googleapis.com/drive/v3/files/' . $id . '/export?mimeType=' . rawurlencode('text/plain');
            } elseif ($mime === 'application/vnd.google-apps.spreadsheet') {
                $url = 'https://www.googleapis.com/drive/v3/files/' . $id . '/export?mimeType=' . rawurlencode('text/csv');
            } else {
                jsonOut(['error' => 'Este tipo de archivo no se puede usar como contexto'], 415);
            }
        } else {
            $textLike = strpos($mime, 'text/') === 0
                || in_array($mime, ['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'application/x-sh'], true)
                || preg_match('/\.(md|markdown|txt|csv|tsv|json|xml|html?|css|js|ts|jsx|tsx|py|java|c|cpp|h|cs|go|rs|php|rb|sh|sql|ya?ml|toml|ini|log|tex|srt|vtt)$/i', $name);
            if (!$textLike) {
                jsonOut(['error' => 'Solo se pueden usar archivos de texto como contexto'], 415);
            }
            if ((int)($f['size'] ?? 0) > 1048576) {
                jsonOut(['error' => 'El archivo supera 1 MB'], 413);
            }
            $url = 'https://www.googleapis.com/drive/v3/files/' . $id . '?alt=media';
        }
        list($code, $raw) = driveCall($userDir, 'GET', $url);
        if ($code >= 400 || $raw === false) {
            jsonOut(['error' => driveError($raw, 'No se pudo leer el archivo'), 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
        }
        $text = function_exists('mb_convert_encoding') ? (string)mb_convert_encoding((string)$raw, 'UTF-8', 'UTF-8') : (string)$raw;
        $truncated = strlen($text) > 300000;
        if ($truncated) {
            $text = function_exists('mb_substr') ? mb_substr($text, 0, 300000, 'UTF-8') : substr($text, 0, 300000);
        }
        jsonOut(['ok' => true, 'name' => $name, 'content' => $text, 'truncated' => $truncated, 'item' => lp_ai_lib_item($f)]);
    }

    if ($sub === 'delete' && $method === 'POST') {
        $body = getBody() ?: [];
        $ctx = lp_ai_lib_context($userDir, false);
        $id = needDriveId($body['id'] ?? '', false);
        lp_ai_lib_file($userDir, $id, $ctx['allowed']);
        list($code, $raw) = driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . $id, ['trashed' => true]);
        if ($code >= 400) {
            jsonOut(['error' => driveError($raw, 'No se pudo eliminar'), 'code' => 'drive_error'], $code >= 500 ? 502 : 400);
        }
        jsonOut(['ok' => true]);
    }

    if ($sub === 'folder' && $method === 'POST') {
        $body = getBody() ?: [];
        $mode = (string)($body['mode'] ?? '');
        if ($mode === 'set') {
            $id = needDriveId($body['id'] ?? '', false);
            list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . $id . '?fields=id,mimeType,trashed');
            $f = json_decode((string)$raw, true);
            if ($code >= 400 || !is_array($f) || !empty($f['trashed']) || ($f['mimeType'] ?? '') !== 'application/vnd.google-apps.folder') {
                jsonOut(['error' => $code >= 400 ? driveError($raw, 'No se pudo acceder a esa carpeta') : 'Elige una carpeta válida de Drive'], 400);
            }
            lp_ai_lib_set_settings($userDir, ['libraryFolderId' => $id, 'libraryLegacyId' => '']);
            jsonOut(['ok' => true, 'folder' => lp_ai_folder_info($id), 'folders' => null, 'managed' => false]);
        }
        if ($mode === 'reset') {
            lp_ai_lib_set_settings($userDir, ['libraryFolderId' => '']);
            jsonOut(['ok' => true] + lp_ai_lib_folder_payload(lp_ai_lib_context($userDir, true)));
        }
        jsonOut(['error' => 'Modo no válido'], 400);
    }
    jsonOut(['error' => 'Ruta de biblioteca desconocida'], 404);
}

/* ------------------------------------------------------------------ */
/* Datos del usuario                                                   */
/* ------------------------------------------------------------------ */

function lp_ai_handle_wipe(string $userDir): void
{
    $body = getBody() ?: [];
    if (($body['confirm'] ?? '') !== 'DELETE') {
        jsonOut(['error' => 'Envía confirm: DELETE'], 400);
    }
    $what = (string)($body['what'] ?? '');
    if (!in_array($what, ['chats', 'keys', 'all'], true)) {
        jsonOut(['error' => 'Opción no válida'], 400);
    }
    if ($what === 'chats' || $what === 'all') {
        $dir = lp_ai_chats_dir($userDir);
        lp_with_lock($dir, 'index', function () use ($dir) {
            foreach ((array)glob($dir . '/*.json') as $f) {
                @unlink($f);
            }
        });
    }
    if ($what === 'keys' || $what === 'all') {
        @unlink($userDir . '/ai_keys.json');
    }
    if ($what === 'all') {
        $s = lp_ai_settings_load($userDir);
        $keepFolder = (string)($s['libraryFolderId'] ?? '');
        $keepLegacy = (string)($s['libraryLegacyId'] ?? '');
        $d = lp_ai_default_settings();
        $d['libraryFolderId'] = $keepFolder;
        $d['libraryLegacyId'] = $keepLegacy;
        lp_ai_settings_save($userDir, $d);
    }
    jsonOut(['ok' => true]);
}


function lp_ai_system_openrouter_key(): string
{
    $s = function_exists('lp_secrets') ? lp_secrets() : [];
    $k = '';
    if (is_array($s)) {
        $k = (string)($s['openrouter_system_key'] ?? $s['openrouter_api_key'] ?? '');
    }
    return trim($k);
}

/* ------------------------------------------------------------------ */
/* Recomendaciones de cambios por IA (sugerencias del panel)           */
/* ------------------------------------------------------------------ */

if (!defined('LP_AI_REC_INTERVAL')) {
    define('LP_AI_REC_INTERVAL', 7 * 86400);   // el cron regenera como mucho cada 7 días
}
if (!defined('LP_AI_REC_MAX_ITEMS')) {
    define('LP_AI_REC_MAX_ITEMS', 10);
}
if (!defined('LP_AI_REC_REJECT_DAYS')) {
    define('LP_AI_REC_REJECT_DAYS', 60);       // lo que el usuario rechaza no se vuelve a proponer en este tiempo
}
if (!defined('LP_AI_REC_UNUSED_DAYS')) {
    define('LP_AI_REC_UNUSED_DAYS', 90);       // un atajo sin usar tanto tiempo puede proponerse para eliminar
}

function lp_ai_suggestions_path(string $userDir): string
{
    return $userDir . '/ai_suggestions.json';
}

function lp_ai_suggestions_empty(): array
{
    return ['generatedAt' => 0, 'lastRun' => 0, 'seen' => true, 'items' => [], 'rejected' => [], 'debug' => null];
}

function lp_ai_suggestions_load(string $userDir): array
{
    $f = lp_ai_suggestions_path($userDir);
    if (!is_file($f)) {
        return lp_ai_suggestions_empty();
    }
    $j = json_decode((string)@file_get_contents($f), true);
    if (!is_array($j)) {
        return lp_ai_suggestions_empty();
    }
    $items = [];
    foreach (array_slice(is_array($j['items'] ?? null) ? $j['items'] : [], 0, 30) as $it) {
        if (!is_array($it)) {
            continue;
        }
        $items[] = [
            'id' => lp_clean_id($it['id'] ?? '') ?: ('sg' . bin2hex(random_bytes(4))),
            'kind' => lp_clean_text($it['kind'] ?? 'add', 20),
            'type' => lp_clean_text($it['type'] ?? 'add_link', 40),
            'title' => lp_clean_text($it['title'] ?? '', 160),
            'detail' => lp_clean_text($it['detail'] ?? '', 400),
            'payload' => is_array($it['payload'] ?? null) ? $it['payload'] : [],
            'key' => lp_clean_text($it['key'] ?? '', 200),
        ];
    }
    $rejected = [];
    $nowTs = time();
    foreach ((is_array($j['rejected'] ?? null) ? $j['rejected'] : []) as $rk => $rts) {
        $rts = (int)$rts;
        if ($rts > 0 && ($nowTs - $rts) < LP_AI_REC_REJECT_DAYS * 86400 && count($rejected) < 300) {
            $rejected[lp_clean_text((string)$rk, 200)] = $rts;
        }
    }
    $generatedAt = max(0, (int)($j['generatedAt'] ?? 0));
    return [
        'generatedAt' => $generatedAt,
        // lastRun vive aquí (no en config) para que el cliente no lo pise al guardar ajustes
        'lastRun' => max(0, (int)($j['lastRun'] ?? 0)),
        'seen' => !empty($j['seen']),
        'items' => $items,
        'rejected' => $rejected,
        'debug' => is_array($j['debug'] ?? null) ? $j['debug'] : null,
    ];
}

function lp_ai_suggestions_save(string $userDir, array $data): bool
{
    return lp_write_atomic(lp_ai_suggestions_path($userDir), lp_json_encode([
        'generatedAt' => max(0, (int)($data['generatedAt'] ?? 0)),
        'lastRun' => max(0, (int)($data['lastRun'] ?? 0)),
        'seen' => !empty($data['seen']),
        'items' => array_values(is_array($data['items'] ?? null) ? $data['items'] : []),
        'rejected' => is_array($data['rejected'] ?? null) ? $data['rejected'] : [],
        'debug' => is_array($data['debug'] ?? null) ? $data['debug'] : null,
    ]));
}

function lp_ai_parse_suggestions_text(string $text): array
{
    $s = trim($text);
    if ($s === '') {
        return [];
    }
    $s = preg_replace('/^```(?:json)?\s*/i', '', $s);
    $s = preg_replace('/\s*```$/', '', $s);
    // Si el modelo escribe texto antes del JSON, se intenta anclar en {"suggestions"
    $anchor = strpos($s, '{"suggestions"');
    $start = $anchor !== false ? $anchor : strpos($s, '{');
    $end = strrpos($s, '}');
    if ($start === false || $end === false || $end <= $start) {
        $start = strpos($s, '[');
        $end = strrpos($s, ']');
        if ($start === false || $end === false || $end <= $start) {
            return [];
        }
    }
    $s = substr($s, $start, $end - $start + 1);
    $data = json_decode($s, true);
    if (!is_array($data)) {
        return [];
    }
    $arr = [];
    if (isset($data[0])) {
        $arr = $data;
    } elseif (isset($data['suggestions']) && is_array($data['suggestions'])) {
        $arr = $data['suggestions'];
    } elseif (isset($data['items']) && is_array($data['items'])) {
        $arr = $data['items'];
    }
    $out = [];
    foreach (array_slice($arr, 0, 30) as $it) {
        if (!is_array($it)) {
            continue;
        }
        $type = lp_clean_text($it['type'] ?? 'add_link', 40);
        $kind = lp_clean_text($it['kind'] ?? '', 20);
        $payload = is_array($it['payload'] ?? null) ? $it['payload'] : $it;
        unset($payload['type'], $payload['kind'], $payload['title'], $payload['detail'], $payload['reason']);
        $out[] = [
            'kind' => $kind,
            'type' => $type,
            'title' => lp_clean_text($it['title'] ?? '', 160),
            'detail' => lp_clean_text($it['detail'] ?? $it['reason'] ?? '', 400),
            'payload' => $payload,
        ];
    }
    return $out;
}

/** Host sin "www." en minúsculas ('' si la URL no es válida). */
function lp_ai_host(string $url): string
{
    $h = strtolower((string)parse_url($url, PHP_URL_HOST));
    return preg_replace('/^www\./', '', $h) ?? $h;
}

/** Clave para comparar URLs: host + ruta sin barra final. */
function lp_ai_url_key(string $url): string
{
    $p = @parse_url($url);
    if (!is_array($p) || empty($p['host'])) {
        return '';
    }
    $host = preg_replace('/^www\./', '', strtolower((string)$p['host']));
    $path = rtrim((string)($p['path'] ?? ''), '/');
    return $host . $path;
}

function lp_ai_img_summary(string $img): string
{
    if ($img === '') {
        return '';
    }
    if (strpos($img, 'data:') === 0) {
        return 'custom-upload';
    }
    if (strpos($img, 'api/index.php') === 0) {
        return 'drive-file';
    }
    return substr($img, 0, 160);
}

/** Icono "vivo" del sitio (el servicio de favicons siempre devuelve el logo actual). */
function lp_ai_favicon_url(string $url): string
{
    $host = lp_ai_host($url);
    if ($host === '') {
        return '';
    }
    return 'https://www.google.com/s2/favicons?sz=128&domain=' . rawurlencode($host);
}

/**
 * Recoge los datos del panel y construye (a) el snapshot que se envía a la IA y
 * (b) un índice interno para validar lo que responda.
 * @return array{0: array, 1: array}
 */
function lp_ai_collect_panel(string $userDir): array
{
    $nowMs = (int)(microtime(true) * 1000);
    $day = 86400000;
    $links = loadJSON($userDir, 'links');
    $sections = loadJSON($userDir, 'sections');
    $groups = loadJSON($userDir, 'groups');
    $usage = loadJSON($userDir, 'usage');
    $searches = loadJSON($userDir, 'searches');
    $config = loadJSON($userDir, 'config');
    $links = is_array($links) ? $links : [];
    $sections = is_array($sections) ? $sections : [];
    $groups = is_array($groups) ? $groups : [];
    $usage = is_array($usage) ? $usage : [];
    $searches = is_array($searches) ? $searches : [];
    $history = loadJSON($userDir, 'history');
    $history = is_array($history) ? $history : [];

    $daysAgo = function ($ms) use ($nowMs, $day) {
        $ms = (int)$ms;
        return $ms > 0 ? max(0, (int)floor(($nowMs - $ms) / $day)) : null;
    };

    // ---- Secciones y atajos (con su uso) ----
    $secOut = [];
    $sectionLinks = [];  // id sección => [{id,name,uses}] en el orden actual
    $sectionNames = [];  // id sección => nombre
    $linkByKey = [];     // clave de URL => {id,name}
    $secIndex = [];      // id|nombre en minúsculas => id
    $linkIndex = [];     // id => info
    $linkNames = [];
    $linkKeys = [];
    $total = 0;
    foreach ($sections as $s) {
        if (!is_array($s)) {
            continue;
        }
        $sid = (string)($s['id'] ?? '');
        if ($sid === '') {
            continue;
        }
        $sname = (string)($s['name'] ?? $sid);
        $secIndex[strtolower($sid)] = $sid;
        $secIndex[strtolower($sname)] = $sid;
        $list = [];
        foreach (array_slice(is_array($links[$sid] ?? null) ? $links[$sid] : [], 0, 60) as $l) {
            if (!is_array($l) || ++$total > 300) {
                continue;
            }
            $url = (string)($l['url'] ?? '');
            $u = is_array($usage[$url] ?? null) ? $usage[$url] : [];
            $uses = (int)($u['count'] ?? 0);
            $lastUsed = (int)($u['lastUsed'] ?? 0);
            $added = (int)($l['added'] ?? 0);
            $info = [
                'id' => (string)($l['id'] ?? ''),
                'name' => (string)($l['name'] ?? ''),
                'url' => $url,
                'img' => (string)($l['img'] ?? ''),
                'uses' => $uses,
                'lastUsedMs' => $lastUsed,
                'addedMs' => $added,
                'section' => $sid,
            ];
            $list[] = [
                'id' => $info['id'],
                'name' => $info['name'],
                'url' => $url,
                'icon' => lp_ai_img_summary($info['img']),
                'uses' => $uses,
                'daysSinceLastUse' => $daysAgo($lastUsed),
                'daysInPanel' => $daysAgo($added),
            ];
            if ($info['id'] !== '') {
                $linkIndex[$info['id']] = $info;
            }
            $linkNames[] = strtolower($info['name']);
            $k = lp_ai_url_key($url);
            if ($k !== '') {
                $linkKeys[$k] = true;
                $linkByKey[$k] = ['id' => $info['id'], 'name' => $info['name']];
            }
        }
        $sectionNames[$sid] = $sname;
        $sectionLinks[$sid] = [];
        foreach ($list as $li) {
            $sectionLinks[$sid][] = ['id' => $li['id'], 'name' => $li['name'], 'uses' => $li['uses']];
        }
        $secOut[] = ['id' => $sid, 'name' => $sname, 'linkCount' => count($list), 'links' => $list];
    }

    // ---- Búsquedas: frecuencia y regularidad por término ----
    $stats = [];   // término => [count, days(set de yyyy-mm-dd en los últimos 14 días), last]
    foreach ($searches as $s) {
        $q = '';
        $ts = 0;
        if (is_string($s)) {
            $q = $s;
        } elseif (is_array($s)) {
            $q = (string)($s['q'] ?? '');
            $ts = (int)($s['ts'] ?? 0);
        }
        $k = strtolower(trim($q));
        if ($k === '' || strlen($k) > 60) {
            continue;
        }
        if (!isset($stats[$k])) {
            $stats[$k] = ['count' => 0, 'days' => [], 'last' => 0];
        }
        $stats[$k]['count']++;
        if ($ts > 0) {
            $stats[$k]['last'] = max($stats[$k]['last'], $ts);
            if ($nowMs - $ts <= 14 * $day) {
                $stats[$k]['days'][gmdate('Y-m-d', (int)($ts / 1000))] = true;
            }
        }
    }
    uasort($stats, function ($a, $b) {
        return $b['count'] <=> $a['count'];
    });
    $top = [];
    foreach (array_slice($stats, 0, 30, true) as $q => $st) {
        $top[] = [
            'q' => (string)$q,
            'count' => $st['count'],
            'daysSearchedLast14' => count($st['days']),
            'daysSinceLastSearch' => $daysAgo($st['last']),
        ];
    }
    $matchesLink = function (string $q) use ($linkNames, $linkKeys) {
        foreach ($linkNames as $n) {
            if ($n !== '' && (strpos($n, $q) !== false || strpos($q, $n) !== false)) {
                return true;
            }
        }
        $flat = str_replace(' ', '', $q);
        foreach (array_keys($linkKeys) as $k) {
            if ($flat !== '' && strpos($k, $flat) !== false) {
                return true;
            }
        }
        return false;
    };
    $missing = [];
    foreach ($top as $t) {
        if (!$matchesLink($t['q'])) {
            $missing[] = $t;
        }
    }

    // ---- Grupos: qué se busca justo después de abrirlos ----
    $groupOut = [];
    $groupIndex = [];
    foreach (array_slice($groups, 0, 20) as $g) {
        if (!is_array($g)) {
            continue;
        }
        $gid = (string)($g['id'] ?? '');
        $gname = (string)($g['name'] ?? '');
        if ($gid === '') {
            continue;
        }
        $gl = [];
        $gLinks = [];
        $gKeys = [];
        $gNames = [];
        foreach (array_slice(is_array($g['links'] ?? null) ? $g['links'] : [], 0, 30) as $l) {
            if (!is_array($l)) {
                continue;
            }
            $gUrl = (string)($l['url'] ?? '');
            $gu = is_array($usage[$gUrl] ?? null) ? $usage[$gUrl] : [];
            $gl[] = [
                'name' => (string)($l['name'] ?? ''),
                'url' => $gUrl,
                'uses' => (int)($gu['count'] ?? 0),
                'daysSinceLastUse' => $daysAgo($gu['lastUsed'] ?? 0),
            ];
            $gLinks[] = ['name' => (string)($l['name'] ?? ''), 'url' => $gUrl, 'img' => (string)($l['img'] ?? ''), 'lastUsedMs' => (int)($gu['lastUsed'] ?? 0)];
            $gNames[] = strtolower((string)($l['name'] ?? ''));
            $kk = lp_ai_url_key((string)($l['url'] ?? ''));
            if ($kk !== '') {
                $gKeys[$kk] = true;
            }
        }
        $log = [];
        foreach (array_slice(is_array($g['openLog'] ?? null) ? $g['openLog'] : [], 0, 40) as $ts) {
            if (is_numeric($ts) && (int)$ts > 0) {
                $log[] = (int)$ts;
            }
        }
        $after = [];
        foreach ($log as $openTs) {
            foreach ($searches as $s) {
                if (!is_array($s)) {
                    continue;
                }
                $ts = (int)($s['ts'] ?? 0);
                if ($ts >= $openTs && $ts <= $openTs + 30 * 60000) {
                    $q = strtolower(trim((string)($s['q'] ?? '')));
                    if ($q !== '' && strlen($q) <= 60) {
                        $after[$q] = ($after[$q] ?? 0) + 1;
                    }
                }
            }
        }
        arsort($after);
        $afterOut = [];
        foreach ($after as $q => $c) {
            $q = (string)$q;
            if ($c < 2) {
                continue;   // "sueles" = al menos dos veces
            }
            $inGroup = false;
            foreach ($gNames as $n) {
                if ($n !== '' && (strpos($n, $q) !== false || strpos($q, $n) !== false)) {
                    $inGroup = true;
                    break;
                }
            }
            if (!$inGroup) {
                $flat = str_replace(' ', '', $q);
                foreach (array_keys($gKeys) as $k) {
                    if ($flat !== '' && strpos($k, $flat) !== false) {
                        $inGroup = true;
                        break;
                    }
                }
            }
            if (!$inGroup) {
                $afterOut[] = ['q' => $q, 'times' => $c];
            }
            if (count($afterOut) >= 5) {
                break;
            }
        }
        $groupOut[] = [
            'id' => $gid,
            'name' => $gname,
            'linkCount' => count($gl),
            'links' => $gl,
            'opens' => (int)($g['opens'] ?? 0),
            'daysSinceLastOpen' => $daysAgo($g['lastOpened'] ?? 0),
            'searchedAfterOpening' => $afterOut,
        ];
        $groupIndex[$gid] = [
            'id' => $gid,
            'name' => $gname,
            'keys' => $gKeys,
            'links' => $gLinks,
            'lastOpened' => (int)($g['lastOpened'] ?? 0),
        ];
        $groupIndex['name:' . strtolower($gname)] = $groupIndex[$gid];
    }

    list($tabsOut, $tabsCtx) = lp_ai_tab_info(is_array($config) ? $config : [], $stats);
    $snap = [
        'sections' => $secOut,
        'groups' => $groupOut,
        'topSearches' => $top,
        'missingFromShortcuts' => $missing,
        'openedTogether' => lp_ai_co_opened($history, $linkByKey),
        'sidebarTabs' => $tabsOut,
        'unusedThresholdDays' => LP_AI_REC_UNUSED_DAYS,
        'language' => (is_array($config) && ($config['language'] ?? '') === 'en') ? 'en' : 'es',
    ];
    $ctx = [
        'nowMs' => $nowMs,
        'links' => $linkIndex,
        'linkKeys' => $linkKeys,
        'sections' => $secIndex,
        'sectionNames' => $sectionNames,
        'sectionLinks' => $sectionLinks,
        'firstSection' => $secOut ? (string)$secOut[0]['id'] : '',
        'defaultSection' => lp_clean_id(is_array($config) ? ($config['defaultSection'] ?? '') : ''),
        'groups' => $groupIndex,
        'tabs' => $tabsCtx,
        'chats' => [],
        'rejected' => lp_ai_suggestions_load($userDir)['rejected'],
        'language' => $snap['language'],
    ];
    return [$snap, $ctx];
}

/** Compatibilidad: solo el snapshot. */
function lp_ai_build_panel_snapshot(string $userDir): array
{
    list($snap) = lp_ai_collect_panel($userDir);
    return $snap;
}

function lp_ai_lower(string $s): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}

/** Pestañas de la barra lateral que se pueden recomendar activar. */
function lp_ai_tab_catalog(): array
{
    return [
        'clock' => [
            'default' => lp_default_tabs()['clock'], 'es' => 'Reloj', 'en' => 'Clock',
            'whatEs' => 'reloj, alarmas, temporizador y cronómetro', 'whatEn' => 'clock, alarms, timer and stopwatch',
            'kw' => ['alarma', 'temporizador', 'cronometro', 'cronómetro', 'timer', 'alarm', 'stopwatch', 'pomodoro', 'reloj', 'clock'],
        ],
        'calculator' => [
            'default' => lp_default_tabs()['calculator'], 'es' => 'Calculadora', 'en' => 'Calculator',
            'whatEs' => 'una calculadora integrada', 'whatEn' => 'a built-in calculator',
            'kw' => ['calculadora', 'calculator', 'calcular'],
        ],
        'ai' => [
            'default' => lp_default_tabs()['ai'], 'es' => 'IAs', 'en' => 'AI',
            'whatEs' => 'un chat con IA integrado', 'whatEn' => 'a built-in AI chat',
            'kw' => ['chatgpt', 'claude', 'gemini', 'copilot', 'perplexity', 'deepseek', 'mistral'],
        ],
        'stats' => [
            'default' => lp_default_tabs()['stats'], 'es' => 'Estadísticas', 'en' => 'Stats',
            'whatEs' => 'estadísticas de uso del panel', 'whatEn' => 'panel usage statistics',
            'kw' => ['estadisticas', 'estadísticas', 'stats'],
        ],
        'files' => [
            'default' => lp_default_tabs()['files'], 'es' => 'Archivos', 'en' => 'Files',
            'whatEs' => 'tus archivos de Drive', 'whatEn' => 'your Drive files',
            'kw' => ['archivos'],
        ],
        'groups' => [
            'default' => lp_default_tabs()['groups'], 'es' => 'Grupos', 'en' => 'Groups',
            'whatEs' => 'grupos de enlaces', 'whatEn' => 'link groups',
            'kw' => [],
        ],
    ];
}

/**
 * Estado de las pestañas y búsquedas que sugieren activar alguna desactivada.
 * @return array{0: array, 1: array}
 */
function lp_ai_tab_info(array $config, array $stats): array
{
    $tabs = is_array($config['sidebarTabs'] ?? null) ? $config['sidebarTabs'] : [];
    $out = [];
    $ctx = [];
    foreach (lp_ai_tab_catalog() as $key => $info) {
        $enabled = array_key_exists($key, $tabs) ? ($tabs[$key] !== false) : $info['default'];
        $total = 0;
        $matches = [];
        if (!$enabled) {
            foreach ($stats as $q => $st) {
                $q = (string)$q;
                foreach ($info['kw'] as $kw) {
                    if (strpos($q, $kw) !== false) {
                        $total += (int)$st['count'];
                        $matches[] = ['q' => $q, 'count' => (int)$st['count']];
                        break;
                    }
                }
            }
        }
        usort($matches, function ($a, $b) {
            return $b['count'] <=> $a['count'];
        });
        $matches = array_slice($matches, 0, 3);
        $out[] = [
            'tab' => $key,
            'enabled' => $enabled,
            'what' => $info['whatEn'],
            'searchesMatching' => $matches,
            'timesSearched' => $total,
        ];
        $ctx[$key] = [
            'enabled' => $enabled,
            'total' => $total,
            'top' => $matches ? $matches[0]['q'] : '',
            'es' => $info['es'], 'en' => $info['en'],
            'whatEs' => $info['whatEs'], 'whatEn' => $info['whatEn'],
        ];
    }
    return [$out, $ctx];
}

/** Pares de atajos que el usuario abre con pocos minutos de diferencia (≥ 3 veces). */
function lp_ai_co_opened(array $history, array $linkByKey): array
{
    $ev = [];
    foreach (array_slice($history, 0, 500) as $h) {
        if (!is_array($h)) {
            continue;
        }
        $ts = (int)($h['timestamp'] ?? 0);
        $k = lp_ai_url_key((string)($h['url'] ?? ''));
        if ($ts > 0 && $k !== '' && isset($linkByKey[$k])) {
            $ev[] = [$ts, $k];
        }
    }
    usort($ev, function ($a, $b) {
        return $a[0] <=> $b[0];
    });
    $pairs = [];
    $n = count($ev);
    for ($i = 0; $i < $n; $i++) {
        for ($j = $i + 1; $j < $n && ($ev[$j][0] - $ev[$i][0]) <= 15 * 60000; $j++) {
            if ($ev[$i][1] === $ev[$j][1]) {
                continue;
            }
            $a = $ev[$i][1];
            $b = $ev[$j][1];
            $pk = $a < $b ? ($a . "\t" . $b) : ($b . "\t" . $a);
            $pairs[$pk] = ($pairs[$pk] ?? 0) + 1;
        }
    }
    arsort($pairs);
    $out = [];
    foreach ($pairs as $pk => $times) {
        if ($times < 3) {
            break;
        }
        $parts = explode("\t", (string)$pk, 2);
        if (count($parts) !== 2 || !isset($linkByKey[$parts[0]], $linkByKey[$parts[1]])) {
            continue;
        }
        $out[] = ['links' => [$linkByKey[$parts[0]], $linkByKey[$parts[1]]], 'timesOpenedWithin15Min' => $times];
        if (count($out) >= 5) {
            break;
        }
    }
    return $out;
}

/**
 * Chats cuyo título es todavía el automático (el principio del primer mensaje).
 * Solo se envía el PRIMER mensaje del usuario, nunca el resto de la conversación.
 */
function lp_ai_chat_candidates(string $userDir): array
{
    if (!function_exists('lp_ai_chats_dir') || !function_exists('lp_ai_index_load')) {
        return [];
    }
    $map = lp_ai_index_load(lp_ai_chats_dir($userDir));
    $list = array_values($map);
    usort($list, function ($a, $b) {
        return ((int)($b['updatedAt'] ?? 0)) <=> ((int)($a['updatedAt'] ?? 0));
    });
    $out = [];
    foreach (array_slice($list, 0, 60) as $m) {
        $title = trim((string)($m['title'] ?? ''));
        $snip = trim((string)($m['snippet'] ?? ''));
        $id = (string)($m['id'] ?? '');
        if ($id === '' || $title === '' || $snip === '') {
            continue;
        }
        $t = lp_ai_lower(rtrim($title, "… ."));
        if ($t === '' || strpos(lp_ai_lower($snip), $t) !== 0) {
            continue;   // ya tiene un título distinto al automático
        }
        $out[] = ['id' => $id, 'title' => $title, 'firstPrompt' => lp_clean_text($snip, 140)];
        if (count($out) >= 6) {
            break;
        }
    }
    return $out;
}

/** Títulos nuevos para esos chats (llamada simple a la IA, solo con el primer mensaje). */
function lp_ai_fallback_chat_titles(array $cands, string $lang, array &$dbg): array
{
    if (!$cands) {
        return [];
    }
    $input = [];
    foreach ($cands as $c) {
        $input[] = ['id' => $c['id'], 'firstPrompt' => $c['firstPrompt']];
    }
    $system = 'You write short titles for chat conversations. Input: a JSON list of {id, firstPrompt}. '
        . 'For each item write a concise, descriptive title (max 6 words, no quotes, no trailing punctuation) '
        . 'in the SAME language as its firstPrompt, based ONLY on that first prompt. '
        . 'Reply with ONLY a JSON object: {"titles":[{"id":"...","title":"..."}]} and nothing else.';
    list($text, $err) = lp_ai_system_call($system, lp_json_encode(['chats' => $input]), 900);
    $dbg['titles_raw'] = $err !== null ? ('error: ' . $err) : substr((string)$text, 0, 1200);
    if ($text === null) {
        return [];
    }
    $t = trim((string)$text);
    $a = strpos($t, '{');
    $b = strrpos($t, '}');
    if ($a === false || $b === false || $b <= $a) {
        return [];
    }
    $j = json_decode(substr($t, $a, $b - $a + 1), true);
    $out = [];
    foreach (array_slice(is_array($j['titles'] ?? null) ? $j['titles'] : [], 0, 6) as $r) {
        if (!is_array($r)) {
            continue;
        }
        $out[] = [
            'kind' => 'change',
            'type' => 'rename_chat',
            'title' => '',
            'detail' => '',
            'payload' => ['id' => (string)($r['id'] ?? ''), 'title' => (string)($r['title'] ?? '')],
        ];
    }
    return $out;
}

/** Sugerencias que se deducen solo de los datos (red de seguridad si el modelo no propone nada). */
function lp_ai_rule_suggestions(array $ctx): array
{
    $out = [];
    foreach (($ctx['tabs'] ?? []) as $key => $t) {
        if (empty($t['enabled']) && (int)$t['total'] >= 2) {
            $out[] = ['kind' => 'change', 'type' => 'enable_tab', 'title' => '', 'detail' => '', 'payload' => ['tab' => (string)$key]];
        }
    }
    foreach (($ctx['sectionLinks'] ?? []) as $sid => $list) {
        if (count($list) >= 3) {
            $out[] = ['kind' => 'change', 'type' => 'reorder_section_links', 'title' => '', 'detail' => '', 'payload' => ['section' => (string)$sid]];
        }
    }
    $stale = [];
    foreach (($ctx['links'] ?? []) as $l) {
        $since = $l['lastUsedMs'] > 0 ? $l['lastUsedMs'] : $l['addedMs'];
        if ($since > 0) {
            $days = (int)floor(($ctx['nowMs'] - $since) / 86400000);
            if ($days >= LP_AI_REC_UNUSED_DAYS) {
                $stale[] = [$days, $l['id']];
            }
        }
    }
    usort($stale, function ($a, $b) {
        return $b[0] <=> $a[0];
    });
    foreach (array_slice($stale, 0, 3) as $s) {
        $out[] = ['kind' => 'remove', 'type' => 'remove_link', 'title' => '', 'detail' => '', 'payload' => ['id' => $s[1]]];
    }
    return $out;
}

function lp_ai_find_link(array $ctx, array $p)
{
    $id = lp_clean_id($p['id'] ?? '');
    if ($id !== '' && isset($ctx['links'][$id])) {
        return $ctx['links'][$id];
    }
    $nm = strtolower(lp_clean_text($p['name'] ?? '', 120));
    if ($nm !== '') {
        foreach ($ctx['links'] as $cand) {
            if (strtolower($cand['name']) === $nm) {
                return $cand;
            }
        }
    }
    return null;
}

function lp_ai_find_group(array $ctx, array $p)
{
    $raw = $p['group'] ?? ($p['groupId'] ?? '');
    $gid = is_scalar($raw) ? lp_clean_id((string)$raw) : '';
    if ($gid !== '' && isset($ctx['groups'][$gid])) {
        return $ctx['groups'][$gid];
    }
    $gn = strtolower(lp_clean_text(is_scalar($raw) ? (string)$raw : '', 80));
    if ($gn === '') {
        $gn = strtolower(lp_clean_text($p['groupName'] ?? '', 80));
    }
    return $gn !== '' ? ($ctx['groups']['name:' . $gn] ?? null) : null;
}

/** id de sección a partir de id o nombre ('' si no existe). */
function lp_ai_find_section(array $ctx, $v): string
{
    $k = strtolower(lp_clean_text(is_scalar($v) ? (string)$v : '', 80));
    return $k !== '' ? (string)($ctx['sections'][$k] ?? '') : '';
}

/** ids de atajos válidos de una lista (sin repetir, máx. $max). */
function lp_ai_valid_link_ids(array $ctx, $ids, int $max = 12): array
{
    $out = [];
    foreach ((is_array($ids) ? $ids : []) as $v) {
        $id = is_scalar($v) ? lp_clean_id((string)$v) : '';
        if ($id !== '' && isset($ctx['links'][$id]) && !in_array($id, $out, true)) {
            $out[] = $id;
        }
        if (count($out) >= $max) {
            break;
        }
    }
    return $out;
}

/**
 * Valida lo que devuelve la IA (y las reglas) contra los datos reales del usuario: descarta tipos
 * desconocidos, cosas que ya existen, destinos inexistentes, eliminaciones sin base y lo que el
 * usuario rechazó hace poco. Los textos que afirman datos (uso, fechas) los escribe el servidor.
 */
function lp_ai_validate_suggestions(array $raw, array $ctx): array
{
    $en = ($ctx['language'] ?? 'es') === 'en';
    $L = function (string $es, string $enTxt) use ($en) {
        return $en ? $enTxt : $es;
    };
    $caps = ['add_link' => 4, 'rename_chat' => 3, 'remove_link' => 3, 'reorder_section_links' => 2, 'enable_tab' => 2];
    $count = [];
    $out = [];
    $seen = [];
    foreach ($raw as $it) {
        if (count($out) >= LP_AI_REC_MAX_ITEMS) {
            break;
        }
        $type = strtolower((string)($it['type'] ?? ''));
        $p = is_array($it['payload'] ?? null) ? $it['payload'] : [];
        $title = lp_clean_text($it['title'] ?? '', 160);
        $detail = lp_clean_text($it['detail'] ?? '', 400);
        $item = null;

        if ($type === 'add_link') {
            $name = lp_clean_text($p['name'] ?? '', 80);
            $url = lp_safe_http_url($p['url'] ?? null);
            if ($name === '' || $url === null) {
                continue;
            }
            $key = lp_ai_url_key($url);
            if ($key === '' || isset($ctx['linkKeys'][$key])) {
                continue;
            }
            $sid = lp_ai_find_section($ctx, $p['section'] ?? '');
            if ($sid === '') {
                $sid = (string)($ctx['firstSection'] ?? '');   // lo que se muestra es lo que se aplicará
            }
            $item = [
                'kind' => 'add', 'type' => 'add_link',
                'title' => $title !== '' ? $title : $name, 'detail' => $detail,
                'payload' => ['name' => $name, 'url' => $url, 'section' => $sid, 'sectionName' => (string)($ctx['sectionNames'][$sid] ?? '')],
                '_k' => 'add:' . $key,
            ];
        } elseif ($type === 'update_link') {
            $link = lp_ai_find_link($ctx, $p);
            if ($link === null) {
                continue;
            }
            $newName = lp_clean_text($p['newName'] ?? ($p['name'] ?? ''), 120);
            $newUrl = isset($p['url']) ? lp_safe_http_url($p['url']) : null;
            $newSec = lp_ai_find_section($ctx, $p['section'] ?? '');
            $change = [];
            if ($newName !== '' && strtolower($newName) !== strtolower($link['name'])) {
                $change['name'] = $newName;
            }
            if ($newUrl !== null && lp_ai_url_key($newUrl) !== '' && lp_ai_url_key($newUrl) !== lp_ai_url_key($link['url'])) {
                $change['url'] = $newUrl;
            }
            if ($newSec !== '' && $newSec !== $link['section']) {
                $change['section'] = $newSec;
                $change['sectionName'] = (string)($ctx['sectionNames'][$newSec] ?? '');
            }
            if (!$change) {
                continue;
            }
            $item = [
                'kind' => 'change', 'type' => 'update_link',
                'title' => $title !== '' ? $title : $link['name'], 'detail' => $detail,
                'payload' => array_merge(['id' => $link['id'], 'currentName' => $link['name']], $change),
                '_k' => 'upd:' . $link['id'],
            ];
        } elseif ($type === 'update_link_img') {
            $link = lp_ai_find_link($ctx, $p);
            if ($link === null) {
                continue;
            }
            $img = lp_ai_favicon_url($link['url']);
            if ($img === '' || $img === $link['img']) {
                continue;
            }
            $item = [
                'kind' => 'change', 'type' => 'update_link_img',
                'title' => $title !== '' ? $title : $link['name'], 'detail' => $detail,
                'payload' => ['id' => $link['id'], 'name' => $link['name'], 'img' => $img],
                '_k' => 'img:' . $link['id'],
            ];
        } elseif ($type === 'remove_link') {
            $link = lp_ai_find_link($ctx, $p);
            if ($link === null) {
                continue;
            }
            $since = $link['lastUsedMs'] > 0 ? $link['lastUsedMs'] : $link['addedMs'];
            if ($since <= 0) {
                continue;   // sin datos de uso o de alta no se propone eliminar
            }
            $days = (int)floor(($ctx['nowMs'] - $since) / 86400000);
            if ($days < LP_AI_REC_UNUSED_DAYS) {
                continue;
            }
            $months = max(1, (int)floor($days / 30));
            if ($link['lastUsedMs'] > 0) {
                $detail = $L('Hace ' . $months . ' ' . ($months === 1 ? 'mes' : 'meses') . ' que no lo utilizas.',
                    'You haven’t used it in ' . $months . ' month' . ($months === 1 ? '' : 's') . '.');
            } else {
                $detail = $L('No lo has utilizado desde que lo añadiste, hace ' . $months . ' meses.',
                    'You haven’t used it since you added it ' . $months . ' months ago.');
            }
            $item = [
                'kind' => 'remove', 'type' => 'remove_link',
                'title' => $title !== '' ? $title : $link['name'], 'detail' => $detail,
                'payload' => ['id' => $link['id'], 'name' => $link['name']],
                '_k' => 'rm:' . $link['id'],
            ];
        } elseif ($type === 'add_to_group') {
            $group = lp_ai_find_group($ctx, $p);
            $name = lp_clean_text($p['name'] ?? '', 80);
            $url = lp_safe_http_url($p['url'] ?? null);
            if ($group === null || $name === '' || $url === null) {
                continue;
            }
            $key = lp_ai_url_key($url);
            if ($key === '' || isset($group['keys'][$key])) {
                continue;
            }
            $item = [
                'kind' => 'change', 'type' => 'add_to_group',
                'title' => $title !== '' ? $title : $L('Grupo «' . $group['name'] . '»: ' . $name, 'Group “' . $group['name'] . '”: ' . $name),
                'detail' => $detail,
                'payload' => ['group' => $group['id'], 'groupName' => $group['name'], 'name' => $name, 'url' => $url],
                '_k' => 'grp:' . $group['id'] . ':' . $key,
            ];
        } elseif ($type === 'add_group') {
            $name = lp_clean_text($p['name'] ?? '', 80);
            $ids = lp_ai_valid_link_ids($ctx, $p['linkIds'] ?? ($p['links'] ?? []));
            if ($name === '' || count($ids) < 2 || isset($ctx['groups']['name:' . strtolower($name)])) {
                continue;
            }
            $links = [];
            foreach ($ids as $id) {
                $l = $ctx['links'][$id];
                $links[] = ['name' => $l['name'], 'url' => $l['url'], 'img' => $l['img']];
            }
            $item = [
                'kind' => 'add', 'type' => 'add_group',
                'title' => $title !== '' ? $title : $L('Grupo «' . $name . '»', 'Group “' . $name . '”'),
                'detail' => $detail,
                'payload' => ['name' => $name, 'links' => $links],
                '_k' => 'grpnew:' . strtolower($name),
            ];
        } elseif ($type === 'update_group') {
            $group = lp_ai_find_group($ctx, $p);
            if ($group === null) {
                continue;
            }
            $newName = lp_clean_text($p['newName'] ?? ($p['name'] ?? ''), 80);
            if ($newName === '' || strtolower($newName) === strtolower($group['name']) || isset($ctx['groups']['name:' . strtolower($newName)])) {
                $newName = '';
            }
            $remove = [];
            $oldest = 0;
            foreach ((is_array($p['removeUrls'] ?? null) ? $p['removeUrls'] : []) as $u) {
                $uk = lp_ai_url_key(is_scalar($u) ? (string)$u : '');
                if ($uk === '') {
                    continue;
                }
                foreach ($group['links'] as $gl) {
                    if (lp_ai_url_key($gl['url']) === $uk && $gl['lastUsedMs'] > 0) {
                        $d = (int)floor(($ctx['nowMs'] - $gl['lastUsedMs']) / 86400000);
                        if ($d >= LP_AI_REC_UNUSED_DAYS) {
                            $remove[] = ['url' => $gl['url'], 'name' => $gl['name']];
                            $oldest = max($oldest, $d);
                        }
                    }
                }
            }
            if ($newName === '' && !$remove) {
                continue;
            }
            if ($remove) {
                $names = implode(', ', array_map(function ($r) {
                    return $r['name'];
                }, $remove));
                $months = max(1, (int)floor($oldest / 30));
                $detail = $L('Hace más de ' . $months . ' meses que no usas: ' . $names . '.', 'You haven’t used these in over ' . $months . ' months: ' . $names . '.');
            } elseif ($detail === '') {
                $detail = $L('Un nombre más claro para el grupo.', 'A clearer name for the group.');
            }
            $item = [
                'kind' => 'change', 'type' => 'update_group',
                'title' => $title !== '' ? $title : $L('Grupo «' . $group['name'] . '»', 'Group “' . $group['name'] . '”'),
                'detail' => $detail,
                'payload' => ['group' => $group['id'], 'groupName' => $group['name'], 'newName' => $newName, 'removeUrls' => array_map(function ($r) {
                    return $r['url'];
                }, $remove)],
                '_k' => 'grpupd:' . $group['id'],
            ];
        } elseif ($type === 'remove_group') {
            $group = lp_ai_find_group($ctx, $p);
            if ($group === null) {
                continue;
            }
            if (!$group['links']) {
                $detail = $L('El grupo está vacío.', 'The group is empty.');
            } elseif ($group['lastOpened'] > 0 && (int)floor(($ctx['nowMs'] - $group['lastOpened']) / 86400000) >= LP_AI_REC_UNUSED_DAYS) {
                $months = max(1, (int)floor(($ctx['nowMs'] - $group['lastOpened']) / 86400000 / 30));
                $detail = $L('Hace ' . $months . ' meses que no abres este grupo.', 'You haven’t opened this group in ' . $months . ' months.');
            } else {
                continue;
            }
            $item = [
                'kind' => 'remove', 'type' => 'remove_group',
                'title' => $title !== '' ? $title : $L('Grupo «' . $group['name'] . '»', 'Group “' . $group['name'] . '”'),
                'detail' => $detail,
                'payload' => ['group' => $group['id'], 'groupName' => $group['name']],
                '_k' => 'grprm:' . $group['id'],
            ];
        } elseif ($type === 'add_section') {
            $name = lp_clean_text($p['name'] ?? '', 60);
            $ids = lp_ai_valid_link_ids($ctx, $p['linkIds'] ?? ($p['links'] ?? []));
            if ($name === '' || count($ids) < 2 || isset($ctx['sections'][strtolower($name)])) {
                continue;
            }
            $item = [
                'kind' => 'add', 'type' => 'add_section',
                'title' => $title !== '' ? $title : $L('Sección «' . $name . '»', 'Section “' . $name . '”'),
                'detail' => $detail,
                'payload' => ['name' => $name, 'linkIds' => $ids, 'count' => count($ids)],
                '_k' => 'secnew:' . strtolower($name),
            ];
        } elseif ($type === 'reorder_section_links') {
            $sid = lp_ai_find_section($ctx, $p['section'] ?? '');
            $list = $sid !== '' ? ($ctx['sectionLinks'][$sid] ?? []) : [];
            if (count($list) < 3) {
                continue;
            }
            $idx = [];
            foreach ($list as $i => $l) {
                $idx[] = [$i, $l];
            }
            usort($idx, function ($a, $b) {
                $c = $b[1]['uses'] <=> $a[1]['uses'];
                return $c !== 0 ? $c : ($a[0] <=> $b[0]);
            });
            $order = [];
            foreach ($idx as $x) {
                $order[] = $x[1]['id'];
            }
            $cur = [];
            foreach ($list as $l) {
                $cur[] = $l['id'];
            }
            $top = $idx[0][1];
            $pos = array_search($top['id'], $cur, true);
            if ($order === $cur || $top['uses'] < 3 || $pos === false || $pos < 2) {
                continue;   // ya está bien colocado o no hay datos suficientes
            }
            $sname = (string)($ctx['sectionNames'][$sid] ?? $sid);
            $detail = $L('«' . $top['name'] . '» es lo que más usas aquí y está en el puesto ' . ($pos + 1) . '; ordena la sección por uso.',
                '“' . $top['name'] . '” is what you use most here and sits at position ' . ($pos + 1) . '; sort the section by usage.');
            $item = [
                'kind' => 'change', 'type' => 'reorder_section_links',
                'title' => $title !== '' ? $title : $L('Ordenar «' . $sname . '» por uso', 'Sort “' . $sname . '” by usage'),
                'detail' => $detail,
                'payload' => ['section' => $sid, 'sectionName' => $sname, 'order' => $order],
                '_k' => 'ord:' . $sid,
            ];
        } elseif ($type === 'remove_section') {
            $sid = lp_ai_find_section($ctx, $p['section'] ?? '');
            if ($sid === '' || count($ctx['sectionNames']) < 2 || $sid === ($ctx['defaultSection'] ?? '')) {
                continue;
            }
            $list = $ctx['sectionLinks'][$sid] ?? [];
            if (count($list) > 3) {
                continue;
            }
            $to = lp_ai_find_section($ctx, $p['moveTo'] ?? ($p['move_to'] ?? ''));
            if ($list && ($to === '' || $to === $sid)) {
                continue;
            }
            $sname = (string)($ctx['sectionNames'][$sid] ?? $sid);
            $tname = $to !== '' ? (string)($ctx['sectionNames'][$to] ?? $to) : '';
            $n = count($list);
            $detail = $n === 0
                ? $L('La sección está vacía.', 'The section is empty.')
                : $L('Solo tiene ' . $n . ' atajo' . ($n === 1 ? '' : 's') . '; los pasamos a «' . $tname . '».',
                    'It only has ' . $n . ' shortcut' . ($n === 1 ? '' : 's') . '; we’ll move them to “' . $tname . '”.');
            $item = [
                'kind' => 'remove', 'type' => 'remove_section',
                'title' => $title !== '' ? $title : $L('Sección «' . $sname . '»', 'Section “' . $sname . '”'),
                'detail' => $detail,
                'payload' => ['section' => $sid, 'sectionName' => $sname, 'moveTo' => $n ? $to : '', 'moveToName' => $tname],
                '_k' => 'secrm:' . $sid,
            ];
        } elseif ($type === 'rename_chat') {
            $id = is_scalar($p['id'] ?? null) ? (string)$p['id'] : '';
            $new = lp_clean_text($p['title'] ?? '', 60);
            // trim por caracteres (no por bytes) para no romper UTF-8 como «¿»
            $new = trim((string)preg_replace('/^[\s"\x27«».]+|[\s"\x27«».]+$/u', '', $new));
            if ($id === '' || !isset($ctx['chats'][$id]) || $new === '' || strtolower($new) === strtolower((string)$ctx['chats'][$id])) {
                continue;
            }
            $old = (string)$ctx['chats'][$id];
            $item = [
                'kind' => 'change', 'type' => 'rename_chat',
                'title' => $L('Chat: «' . $new . '»', 'Chat: “' . $new . '”'),
                'detail' => $L('Ahora se llama «' . $old . '»; un título más claro basado en tu primer mensaje.',
                    'It is currently called “' . $old . '”; a clearer title based on your first message.'),
                'payload' => ['id' => $id, 'title' => $new, 'oldTitle' => $old],
                '_k' => 'chat:' . $id,
            ];
        } elseif ($type === 'enable_tab') {
            $tab = strtolower(lp_clean_text($p['tab'] ?? '', 20));
            $t = $ctx['tabs'][$tab] ?? null;
            if ($t === null || !empty($t['enabled']) || (int)$t['total'] < 2 || $t['top'] === '') {
                continue;   // solo si hay búsquedas que lo respalden
            }
            $tn = $en ? $t['en'] : $t['es'];
            $item = [
                'kind' => 'change', 'type' => 'enable_tab',
                'title' => $L('Activar la pestaña «' . $tn . '»', 'Turn on the “' . $tn . '” tab'),
                'detail' => $L('Has buscado «' . $t['top'] . '» y términos parecidos ' . $t['total'] . ' veces; la pestaña ' . $tn . ' incluye ' . $t['whatEs'] . '.',
                    'You searched “' . $t['top'] . '” and similar terms ' . $t['total'] . ' times; the ' . $tn . ' tab includes ' . $t['whatEn'] . '.'),
                'payload' => ['tab' => $tab, 'tabName' => $tn],
                '_k' => 'tab:' . $tab,
            ];
        }
        if ($item === null || isset($seen[$item['_k']])) {
            continue;
        }
        $rej = (int)($ctx['rejected'][$item['_k']] ?? 0);
        if ($rej > 0 && (time() - $rej) < LP_AI_REC_REJECT_DAYS * 86400) {
            continue;   // el usuario lo rechazó hace poco
        }
        $cap = $caps[$item['type']] ?? 3;
        if (($count[$item['type']] ?? 0) >= $cap) {
            continue;
        }
        $count[$item['type']] = ($count[$item['type']] ?? 0) + 1;
        $seen[$item['_k']] = true;
        $item['key'] = $item['_k'];
        unset($item['_k']);
        $item['id'] = 'sg' . bin2hex(random_bytes(4));
        $out[] = $item;
    }
    return $out;
}

function lp_ai_system_model(): string
{
    $s = function_exists('lp_secrets') ? lp_secrets() : [];
    $m = is_array($s) ? trim((string)($s['openrouter_system_model'] ?? '')) : '';
    return $m !== '' ? $m : 'openrouter/free';
}

function lp_ai_recommendation_prompt(string $lang): string
{
    $langName = $lang === 'en' ? 'English' : 'Spanish';
    return 'You review a personal start page (Launchpad) and propose a SMALL number of concrete, genuinely useful changes, '
        . 'based ONLY on the JSON snapshot you receive. '
        . 'Reply with ONLY a valid JSON object (no markdown fences, no commentary, no reasoning text): '
        . '{"suggestions":[{"kind":"add|change|remove","type":"<type>","title":"...","detail":"...","payload":{...}}]}. '
        . "\n\nTypes (payload ids must come from the snapshot):\n"
        . '1) add_link (add): {"name","url","section"}; url = official https URL; section = id of the most fitting existing section. For terms in missingFromShortcuts searched 2+ times (count >= 2); merge typos/variants into ONE suggestion with the correct name. detail: how often they search it (daysSearchedLast14 >= 4 = almost daily) and that one click is quicker. Do NOT name any section in detail.' . "\n"
        . '2) update_link (change): {"id","name"?,"url"?,"section"?}; fix a clearly outdated/wrong name or URL (e.g. a site that moved domain) or move a shortcut to a clearly better section.' . "\n"
        . '3) update_link_img (change): {"id"}; ONLY when the brand clearly changed its logo and the shortcut icon is outdated.' . "\n"
        . '4) remove_link (remove): {"id"}; ONLY if daysSinceLastUse (or daysInPanel if never used) >= unusedThresholdDays.' . "\n"
        . '5) add_group (add): {"name","linkIds":[ids]}; for shortcuts listed together in openedTogether that are not in a group yet.' . "\n"
        . '6) add_to_group (change): {"group","name","url"}; ONLY for entries in a group’s searchedAfterOpening.' . "\n"
        . '7) update_group (change): {"group","name"?,"removeUrls"?:[urls]}; rename a vague group name, or remove links unused for >= unusedThresholdDays.' . "\n"
        . '8) remove_group (remove): {"group"}; only if empty or not opened for >= unusedThresholdDays.' . "\n"
        . '9) add_section (add): {"name","linkIds":[ids]}; when 3+ shortcuts clearly share a theme that has no section.' . "\n"
        . '10) reorder_section_links (change): {"section"}; when the most used shortcut is buried (the server computes the new order).' . "\n"
        . '11) remove_section (remove): {"section","moveTo"}; a section with at most 3 shortcuts that is unnecessary; moveTo = id of another section that fits them.' . "\n"
        . '12) enable_tab (change): {"tab"}; ONLY for sidebarTabs that are disabled and whose searchesMatching show the user wants that feature (e.g. searches for online alarms or timers -> clock).' . "\n"
        . "\nRules: never invent data; never suggest something that already exists; at most " . LP_AI_REC_MAX_ITEMS . ' suggestions; quality over quantity; '
        . 'if truly nothing applies return {"suggestions":[]}, but do not return an empty list when missingFromShortcuts has terms searched 2 or more times. '
        . 'title is short (the app/site name, or “Group X: App”). detail is ONE friendly sentence addressed to the user. '
        . 'Write title and detail in ' . $langName . '.'
        . "\n\nExamples (Spanish):\n"
        . '{"kind":"add","type":"add_link","title":"Affinity","detail":"Lo buscas casi cada día, ¿qué tal un clic diario?","payload":{"name":"Affinity","url":"https://affinity.serif.com/","section":"<section id>"}}' . "\n"
        . '{"kind":"change","type":"add_to_group","title":"Grupo «Diseño»: Affinity","detail":"Sueles buscar Affinity cuando abres este grupo; añade la app al grupo.","payload":{"group":"<group id>","name":"Affinity","url":"https://affinity.serif.com/"}}' . "\n"
        . '{"kind":"remove","type":"remove_link","title":"Adobe","detail":"Hace 6 meses que no lo utilizas.","payload":{"id":"<link id>"}}' . "\n"
        . '{"kind":"change","type":"enable_tab","title":"Pestaña Reloj","detail":"Buscas alarmas online; la pestaña Reloj las incluye.","payload":{"tab":"clock"}}';
}


/** Llamada simple (sin streaming) a la IA del sistema. Devuelve [texto|null, error|null]. */
function lp_ai_system_call(string $system, string $userMsg, int $maxTokens = 1500): array
{
    $key = lp_ai_system_openrouter_key();
    if ($key === '') {
        return [null, 'no system key'];
    }
    $model = lp_ai_system_model();
    $prov = [
        'id' => 'system-openrouter',
        'name' => 'OpenRouter (system)',
        'type' => 'openai',
        'baseUrl' => 'https://openrouter.ai/api/v1',
        'models' => [$model],
        'defaultModel' => $model,
    ];
    $req = [
        'model' => $model,
        'system' => $system,
        'messages' => [['role' => 'user', 'text' => $userMsg, 'images' => [], 'docs' => []]],
        'params' => ['temperature' => 0.1, 'maxTokens' => $maxTokens, 'contextMessages' => null],
        'reasoning' => false,
    ];
    @set_time_limit(90);
    $text = '';
    $err = null;
    lp_ai_run($prov, $key, $req, function ($ev) use (&$text, &$err) {
        if (($ev['t'] ?? '') === 'delta') {
            $text .= (string)($ev['text'] ?? '');
        } elseif (($ev['t'] ?? '') === 'error') {
            $err = $ev;
        }
    }, false);
    if ($err !== null) {
        return [null, (string)($err['message'] ?? 'upstream')];
    }
    return [$text, null];
}

/**
 * Segundo paso, más simple que el prompt principal: la IA solo identifica qué webs/apps son
 * las búsquedas repetidas sin atajo (agrupando erratas y variantes) y da su URL oficial.
 * El servidor construye las sugerencias "añadir" con esos datos.
 */
function lp_ai_fallback_add_links(array $snap, array &$dbg): array
{
    $cands = [];
    foreach (($snap['missingFromShortcuts'] ?? []) as $m) {
        $q = strtolower(trim((string)($m['q'] ?? '')));
        if ($q !== '') {
            $cands[$q] = $m;
        }
    }
    if (!$cands) {
        return [];
    }
    $list = array_slice(array_keys($cands), 0, 15);
    $system = 'You identify websites, apps and online services. Input: a JSON list of search queries a user typed '
        . '(they may contain typos, variants of the same thing, or domain names). Group the queries that refer to the same '
        . 'website, app or service. For each group that is a real, well-known website/app/service, return '
        . '{"queries":[the input queries of that group],"name":"Proper name","url":"official https URL"}. '
        . 'Skip anything that is not clearly a website/app/service (random words, questions, generic topics). '
        . 'If a query is a domain name, use https://<domain>. Reply with ONLY a JSON object: {"results":[...]} and nothing else.';
    list($text, $err) = lp_ai_system_call($system, lp_json_encode(['queries' => $list]), 1200);
    $dbg['fallback_raw'] = $err !== null ? ('error: ' . $err) : substr((string)$text, 0, 1500);
    if ($text === null) {
        return [];
    }
    $t = trim((string)$text);
    $a = strpos($t, '{');
    $b = strrpos($t, '}');
    if ($a === false || $b === false || $b <= $a) {
        return [];
    }
    $j = json_decode(substr($t, $a, $b - $a + 1), true);
    $results = is_array($j['results'] ?? null) ? $j['results'] : [];
    $en = ($snap['language'] ?? 'es') === 'en';
    $out = [];
    foreach (array_slice($results, 0, 10) as $r) {
        if (!is_array($r)) {
            continue;
        }
        $name = lp_clean_text($r['name'] ?? '', 80);
        $url = lp_safe_http_url($r['url'] ?? null);
        if ($name === '' || $url === null) {
            continue;
        }
        $total = 0;
        $days = 0;
        foreach ((is_array($r['queries'] ?? null) ? $r['queries'] : []) as $q) {
            $q = strtolower(trim((string)$q));
            if (isset($cands[$q])) {
                $total += (int)$cands[$q]['count'];
                $days = max($days, (int)$cands[$q]['daysSearchedLast14']);
            }
        }
        if ($total < 2) {
            continue;   // una sola búsqueda suelta no es un hábito
        }
        if ($days >= 4) {
            $detail = $en ? 'You search for it almost every day, how about a one-click shortcut?' : 'Lo buscas casi cada día, ¿qué tal un clic diario?';
        } else {
            $detail = $en ? ('You have searched for it ' . $total . ' times recently, how about a shortcut?') : ('Lo has buscado ' . $total . ' veces últimamente, ¿qué tal un acceso directo?');
        }
        $out[] = [
            'kind' => 'add',
            'type' => 'add_link',
            'title' => $name,
            'detail' => $detail,
            'payload' => ['name' => $name, 'url' => $url, 'section' => ''],
        ];
    }
    return $out;
}

function lp_ai_run_recommendations(string $userDir, bool $debug = false): array
{
    $key = lp_ai_system_openrouter_key();
    if ($key === '') {
        return ['ok' => false, 'error' => 'openrouter_system_key no configurada', 'items' => []];
    }
    list($snap, $ctx) = lp_ai_collect_panel($userDir);
    $cands = lp_ai_chat_candidates($userDir);
    foreach ($cands as $c) {
        $ctx['chats'][$c['id']] = $c['title'];
    }
    // Sin atajos, búsquedas ni chats no hay nada que analizar
    if (!$snap['topSearches'] && !$snap['sections'] && !$cands) {
        return ['ok' => true, 'items' => [], 'text' => '', 'model' => '', 'skipped' => 'empty'];
    }
    $snapJson = lp_json_encode($snap);
    if (strlen($snapJson) > 48000) {
        foreach ($snap['sections'] as $i => $sec) {
            $snap['sections'][$i]['links'] = array_slice($sec['links'], 0, 25);
        }
        $snapJson = lp_json_encode($snap);
    }
    $lang = $snap['language'] ?? 'es';
    $system = lp_ai_recommendation_prompt($lang);
    $userMsg = "Snapshot JSON:\n" . $snapJson;
    list($text, $err) = lp_ai_system_call($system, $userMsg, 3000);
    if ($text === null) {
        return ['ok' => false, 'error' => (string)$err, 'items' => [], 'debug' => $debug ? ['system' => $system, 'user' => $userMsg, 'raw' => ''] : null];
    }
    $parsed = lp_ai_parse_suggestions_text($text);
    $first = lp_ai_validate_suggestions($parsed, $ctx);
    $hasAdd = false;
    foreach ($first as $it0) {
        if (($it0['type'] ?? '') === 'add_link') {
            $hasAdd = true;
        }
    }
    // Pasos de apoyo, más simples y fiables que el prompt general con modelos pequeños
    $fbDebug = [];
    $raw = $parsed;
    $fbAdd = [];
    if (!$hasAdd) {
        $fbAdd = lp_ai_fallback_add_links($snap, $fbDebug);
        $raw = array_merge($raw, $fbAdd);
    }
    $titles = lp_ai_fallback_chat_titles($cands, $lang, $fbDebug);
    $raw = array_merge($raw, $titles, lp_ai_rule_suggestions($ctx));
    $items = lp_ai_validate_suggestions($raw, $ctx);
    $model = lp_ai_system_model();
    $out = ['ok' => true, 'items' => $items, 'text' => $text, 'model' => $model];
    if ($debug) {
        $byType = [];
        foreach ($items as $it) {
            $byType[$it['type']] = ($byType[$it['type']] ?? 0) + 1;
        }
        $out['debug'] = [
            'system' => $system,
            'user' => $userMsg,
            'raw' => $text,
            'proposed' => count($parsed),
            'accepted' => count($items),
            'by_type' => $byType,
            'fallback_used' => count($fbAdd) > 0,
            'fallback_raw' => $fbDebug['fallback_raw'] ?? null,
            'titles_raw' => $fbDebug['titles_raw'] ?? null,
            'chat_candidates' => count($cands),
            'missingFromShortcuts' => $snap['missingFromShortcuts'] ?? [],
            'topSearches' => $snap['topSearches'] ?? [],
        ];
    }
    return $out;
}

/** Guarda el resultado de un análisis: solo se almacena si hay al menos un cambio recomendado. */
function lp_ai_store_recommendations(string $userDir, array $items, bool $debugData = false, $debug = null): void
{
    $prev = lp_ai_suggestions_load($userDir);
    $now = time();
    if ($items) {
        lp_ai_suggestions_save($userDir, [
            'generatedAt' => $now,
            'lastRun' => $now,
            'seen' => false,
            'items' => $items,
            'rejected' => $prev['rejected'],
            'debug' => $debugData ? $debug : null,
        ]);
        return;
    }
    // Sin cambios: se conserva lo pendiente (si lo hay) y se anota que ya se analizó
    $prev['lastRun'] = $now;
    if ($debugData) {
        $prev['debug'] = $debug;
    }
    lp_ai_suggestions_save($userDir, $prev);
}

function lp_ai_handle_insights(string $userDir): void
{
    if (!lp_rate_limit('ai_insights', 12, 60)) {
        jsonOut(['error' => 'Demasiadas peticiones de análisis. Espera un momento.'], 429);
    }
    $body = getBody();
    $debug = is_array($body) && !empty($body['debug']);
    $r = lp_ai_run_recommendations($userDir, true);
    if (empty($r['ok'])) {
        jsonOut(['error' => $r['error'] ?? 'error', 'code' => 'ai_insights', 'debug' => $r['debug'] ?? null], 502);
    }
    $items = $r['items'] ?? [];
    lp_ai_store_recommendations($userDir, $items, $debug, $r['debug'] ?? null);
    jsonOut([
        'ok' => true,
        'text' => $r['text'] ?? '',
        'items' => $items,
        'model' => $r['model'] ?? '',
        'via' => 'openrouter_system_key',
        'debug' => $r['debug'] ?? null,
    ]);
}

function lp_ai_handle_suggestions_get(string $userDir): void
{
    $s = lp_ai_suggestions_load($userDir);
    jsonOut([
        'ok' => true,
        'generatedAt' => $s['generatedAt'],
        'seen' => $s['seen'],
        'items' => $s['items'],
    ]);
}

/** Cuerpo: {seen:true} | {acceptId:"sg…"} | {clear:true} (rechaza todo lo pendiente). */
function lp_ai_handle_suggestions_post(string $userDir): void
{
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Invalid JSON'], 400);
    }
    $s = lp_ai_suggestions_load($userDir);
    if (!empty($body['seen'])) {
        $s['seen'] = true;
    }
    if (isset($body['acceptId'])) {
        $id = lp_clean_id($body['acceptId']);
        $s['items'] = array_values(array_filter($s['items'], function ($it) use ($id) {
            return ($it['id'] ?? '') !== $id;
        }));
        if (!$s['items']) {
            $s['seen'] = true;
        }
    }
    if (!empty($body['clear'])) {
        // Lo que se descarta sin aceptar no se vuelve a proponer durante un tiempo
        foreach ($s['items'] as $it) {
            if (!empty($it['key'])) {
                $s['rejected'][$it['key']] = time();
            }
        }
        $s['items'] = [];
        $s['seen'] = true;
    }
    lp_ai_suggestions_save($userDir, $s);
    jsonOut(['ok' => true, 'items' => $s['items'], 'seen' => $s['seen']]);
}

/**
 * Cron: para cada usuario con "recomendaciones de cambios por IA" activas y sin análisis
 * en los últimos 7 días, envía un prompt y guarda la respuesta si hay algún cambio.
 */
function lp_cron_ai_recommendations(bool $debug = false, bool $force = false): array
{
    $usersDir = lp_users_dir();
    $scanned = 0;
    $ran = 0;
    $saved = 0;
    $skipped = 0;
    $failed = 0;
    $details = [];
    $reasons = [];   // motivo por el que se omitió cada usuario (siempre se devuelve)
    if (!is_dir($usersDir)) {
        return compact('scanned', 'ran', 'saved', 'skipped', 'failed') + ['ok' => false, 'error' => 'users dir'];
    }
    if (lp_ai_system_openrouter_key() === '') {
        return compact('scanned', 'ran', 'saved', 'skipped', 'failed') + ['ok' => false, 'error' => 'no system key'];
    }
    $now = time();
    $started = microtime(true);
    $maxRuns = 20;        // los que falten se procesan en la siguiente ejecución del cron
    $budgetSeconds = 200;
    @set_time_limit($budgetSeconds + 60);
    foreach (glob($usersDir . '/*', GLOB_ONLYDIR) ?: [] as $dir) {
        $scanned++;
        if (!is_file($dir . '/config.json')) {
            $skipped++;
            $reasons[] = ['user' => basename($dir), 'reason' => 'sin config.json'];
            continue;
        }
        $cfg = loadJSON($dir, 'config');
        if (!is_array($cfg) || empty($cfg['aiRecommendations'])) {
            $skipped++;
            $reasons[] = ['user' => basename($dir), 'reason' => 'checkbox desactivado en config.json (aiRecommendations no es true)'];
            continue;
        }
        $sug = lp_ai_suggestions_load($dir);
        $last = (int)$sug['lastRun'];
        if (!$force && $last > 0 && ($now - $last) < LP_AI_REC_INTERVAL) {
            $skipped++;
            $reasons[] = ['user' => basename($dir), 'reason' => 'analizado hace menos de 7 días', 'lastRun' => date('c', $last), 'nextRun' => date('c', $last + LP_AI_REC_INTERVAL)];
            continue;
        }
        if ($ran >= $maxRuns || (microtime(true) - $started) > $budgetSeconds) {
            $skipped++;
            $reasons[] = ['user' => basename($dir), 'reason' => 'límite por ejecución; se procesará en la próxima'];
            continue;
        }
        $ran++;
        $r = lp_ai_run_recommendations($dir, $debug);
        if (empty($r['ok'])) {
            // No se anota lastRun: se reintenta en la próxima ejecución
            $failed++;
            if ($debug) {
                $details[] = ['user' => basename($dir), 'error' => $r['error'] ?? ''];
            }
            continue;
        }
        $items = $r['items'] ?? [];
        lp_ai_store_recommendations($dir, $items, $debug, $r['debug'] ?? null);
        if ($items) {
            $saved++;
        }
        if ($debug) {
            $dbg = is_array($r['debug'] ?? null) ? $r['debug'] : [];
            $details[] = [
                'user' => basename($dir),
                'items' => count($items),
                'proposed_by_ai' => $dbg['proposed'] ?? null,
                'accepted_after_validation' => $dbg['accepted'] ?? null,
                'fallback_used' => $dbg['fallback_used'] ?? null,
                'fallback_raw' => $dbg['fallback_raw'] ?? null,
                'model' => $r['model'] ?? '',
                'skipped' => $r['skipped'] ?? null,
                'ai_raw_reply' => substr((string)($dbg['raw'] ?? ($r['text'] ?? '')), 0, 2000),
                'missingFromShortcuts' => $dbg['missingFromShortcuts'] ?? [],
            ];
        }
        usleep(250000);   // pausa breve entre usuarios
    }
    $out = ['ok' => true, 'scanned' => $scanned, 'ran' => $ran, 'saved' => $saved, 'skipped' => $skipped, 'failed' => $failed, 'skipped_reasons' => $reasons];
    if ($debug) {
        $out['details'] = $details;
    }
    return $out;
}


/* ------------------------------------------------------------------ */
/* Enrutado                                                            */
/* ------------------------------------------------------------------ */


/** Pasos (rondas) de una respuesta: razonamiento, nombre del chat, herramientas usadas con su resultado y tiempos. */
function lp_ai_clean_steps($list): array
{
    $out = [];
    if (!is_array($list)) {
        return $out;
    }
    foreach (array_slice($list, 0, 100) as $s) {
        if (!is_array($s)) {
            continue;
        }
        $step = [
            'reasoning' => lp_clean_text($s['reasoning'] ?? '', 8000),
            'ms' => max(0, min(36000000, (int)($s['ms'] ?? 0))),
            'tools' => [],
        ];
        // Modo complejo: lista de la ronda, marca, notas de trabajo, texto de «trabajando…», tiempos y tokens de la solicitud
        $at = (int)($s['at'] ?? 0);
        if ($at > 0) {
            $step['at'] = $at;
            $step['end'] = max($at, (int)($s['end'] ?? $at));
        }
        if (!empty($s['complex'])) {
            $step['complex'] = true; // la IA pidió el modo complejo (<complex/>) en esta solicitud
        }
        $stx = lp_clean_text($s['status'] ?? '', 90);
        if ($stx !== '') {
            $step['status'] = $stx;
        }
        $wk = lp_clean_text($s['work'] ?? '', 4000);
        if ($wk !== '') {
            $step['work'] = $wk;
        }
        if (is_string($s['done'] ?? null) && preg_match('/^\d{1,2}[a-z]?$/', $s['done'])) {
            $step['done'] = $s['done'];
        }
        if (!empty($s['next'])) {
            $step['next'] = true;
        }
        if (is_array($s['usage'] ?? null)) {
            $step['usage'] = ['in' => max(0, (int)($s['usage']['in'] ?? 0)), 'out' => max(0, (int)($s['usage']['out'] ?? 0))];
            if (!empty($s['usage']['est'])) {
                $step['usage']['est'] = true;
            }
        }
        if (is_array($s['list'] ?? null)) {
            $li = [];
            foreach (array_slice($s['list'], 0, 24) as $it) {
                if (!is_array($it) || !is_string($it['id'] ?? null) || !preg_match('/^\d{1,2}[a-z]?$/', $it['id'])) {
                    continue;
                }
                $tx = lp_clean_text($it['t'] ?? '', 160);
                if ($tx !== '') {
                    $li[] = ['id' => $it['id'], 't' => $tx, 'l' => !empty($it['l']) ? 1 : 0];
                }
            }
            if ($li) {
                $step['list'] = $li;
            }
        }
        if (!empty($s['auto'])) {
            $step['auto'] = true;
        }
        $nt = lp_clean_text($s['notice'] ?? '', 800);
        if ($nt !== '') {
            $step['notice'] = $nt;
            $step['draft'] = lp_clean_text($s['draft'] ?? '', 6000);
        }
        $cn = lp_clean_text($s['chatName'] ?? '', 80);
        if ($cn !== '') {
            $step['chatName'] = $cn;
        }
        if (is_array($s['tools'] ?? null)) {
            foreach (array_slice($s['tools'], 0, 12) as $t) {
                if (!is_array($t)) {
                    continue;
                }
                $name = preg_replace('/[^a-z_]/', '', strtolower((string)($t['name'] ?? '')));
                if ($name === '') {
                    continue;
                }
                $step['tools'][] = [
                    'name' => substr($name, 0, 20),
                    'input' => lp_clean_text($t['input'] ?? '', 30000),
                    'output' => lp_clean_text($t['output'] ?? '', 31000),
                    'auto' => !empty($t['auto']),
                    'status' => (($t['status'] ?? '') === 'error') ? 'error' : 'ok',
                    'ms' => max(0, min(3600000, (int)($t['ms'] ?? 0))),
                ];
            }
        }
        $out[] = $step;
    }
    return $out;
}

/* ------------------------------------------------------------------ */
/* Herramienta "wikidata" de la IA: devuelve SOLO lo que se pide       */
/* ------------------------------------------------------------------ */

function lp_ai_wd_api(array $params): ?array
{
    $params['format'] = 'json';
    $params['formatversion'] = '2';
    $url = 'https://www.wikidata.org/w/api.php?' . http_build_query($params);
    [$status, $body, $cerr] = lp_ai_http('GET', $url, ['Accept: application/json', 'User-Agent: Launchpad/1.0 (personal start page; read-only Wikidata lookup)'], null, 6);
    if ($status !== 200 || $cerr !== '') {
        return null;
    }
    $j = json_decode($body, true);
    return is_array($j) ? $j : null;
}

/** Valor legible de un enunciado; los Q-id se devuelven como {Qn} y se resuelven después. */
function lp_ai_wd_snak($snak, array &$need): string
{
    if (!is_array($snak) || ($snak['snaktype'] ?? '') !== 'value') {
        return '';
    }
    $dv = $snak['datavalue'] ?? [];
    $v = is_array($dv) ? ($dv['value'] ?? null) : null;
    $type = is_array($dv) ? (string)($dv['type'] ?? '') : '';
    switch ($type) {
        case 'string':
            return is_string($v) ? $v : '';
        case 'wikibase-entityid':
            $q = is_array($v) ? (string)($v['id'] ?? '') : '';
            if (preg_match('/^[QP]\d+$/', $q)) {
                $need[$q] = true;
                return '{' . $q . '}';
            }
            return '';
        case 'time':
            $tm = is_array($v) ? (string)($v['time'] ?? '') : '';
            $prec = is_array($v) ? (int)($v['precision'] ?? 11) : 11;
            if (preg_match('/^([+-])(\d+)-(\d\d)-(\d\d)/', $tm, $m)) {
                $y = str_pad(ltrim($m[2], '0') === '' ? '0' : ltrim($m[2], '0'), 4, '0', STR_PAD_LEFT);
                $sign = $m[1] === '-' ? '-' : '';
                if ($prec >= 11) {
                    return $sign . $y . '-' . $m[3] . '-' . $m[4];
                }
                if ($prec === 10) {
                    return $sign . $y . '-' . $m[3];
                }
                return $sign . $y;
            }
            return $tm;
        case 'quantity':
            $a = is_array($v) ? ltrim((string)($v['amount'] ?? ''), '+') : '';
            $u = is_array($v) ? (string)($v['unit'] ?? '') : '';
            if (preg_match('#/(Q\d+)$#', $u, $m)) {
                $need[$m[1]] = true;
                return $a . ' {' . $m[1] . '}';
            }
            return $a;
        case 'monolingualtext':
            return is_array($v) ? (string)($v['text'] ?? '') : '';
        case 'globecoordinate':
            return is_array($v) ? round((float)($v['latitude'] ?? 0), 5) . ', ' . round((float)($v['longitude'] ?? 0), 5) : '';
    }
    return '';
}

function lp_ai_route(string $method, array $segments, string $userDir): void
{
    // Ninguna ruta de IA escribe en la sesión: se libera para no bloquear otras peticiones
    if (function_exists('session_status') && session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    $action = (string)($segments[1] ?? '');
    $sub = (string)($segments[2] ?? '');

    switch ($action) {
        case 'settings':
            lp_ai_handle_settings($method, $userDir);
            break;
        case 'key':
            if ($method === 'POST') {
                lp_ai_handle_key($userDir);
            }
            break;
        case 'models':
            if ($method === 'GET') {
                lp_ai_handle_models($userDir);
            }
            break;
        case 'chat':
            if ($method === 'POST') {
                lp_ai_handle_chat($userDir);
            }
            break;
        case 'wikidata':
            if ($method === 'POST') {
                lp_ai_handle_wikidata($userDir);
            }
            break;
        case 'files':
            if ($method === 'POST') {
                lp_ai_handle_files($userDir);
            }
            break;
        case 'custom-test':
            if ($method === 'POST') {
                lp_ai_handle_custom_test($userDir);
            }
            break;
        case 'web':
            if ($method === 'POST') {
                lp_ai_handle_web($userDir);
            }
            break;
        case 'searchkey':
            if ($method === 'POST') {
                lp_ai_handle_searchkey($userDir);
            }
            break;
        case 'memory':
            if ($method === 'POST') {
                lp_ai_handle_memory($userDir);
            }
            break;
        case 'insights':
            if ($method === 'POST') {
                lp_ai_handle_insights($userDir);
            }
            break;
        case 'suggestions':
            if ($method === 'GET') {
                lp_ai_handle_suggestions_get($userDir);
            } elseif ($method === 'POST') {
                lp_ai_handle_suggestions_post($userDir);
            }
            break;
        case 'chats':
            if ($method === 'GET') {
                $map = lp_ai_index_load(lp_ai_chats_dir($userDir));
                $list = array_values($map);
                usort($list, function ($a, $b) {
                    return ((int)($b['updatedAt'] ?? 0)) <=> ((int)($a['updatedAt'] ?? 0));
                });
                jsonOut(['chats' => $list]);
            }
            break;
        case 'chat-get':
            if ($method === 'GET') {
                $id = lp_ai_chat_id($_GET['id'] ?? '');
                $c = $id === '' ? null : lp_ai_chat_read(lp_ai_chats_dir($userDir), $id);
                if (!$c) {
                    jsonOut(['error' => 'Conversación no encontrada'], 404);
                }
                jsonOut(['chat' => $c]);
            }
            break;
        case 'chat-save':
            if ($method === 'POST') {
                lp_ai_handle_chat_save($userDir);
            }
            break;
        case 'chat-meta':
            if ($method === 'POST') {
                lp_ai_handle_chat_meta($userDir);
            }
            break;
        case 'chat-delete':
            if ($method === 'POST') {
                lp_ai_handle_chat_delete($userDir);
            }
            break;
        case 'search':
            if ($method === 'GET') {
                lp_ai_handle_search($userDir);
            }
            break;
        case 'library':
            lp_ai_handle_library($method, $sub, $userDir);
            break;
        case 'wipe':
            if ($method === 'POST') {
                lp_ai_handle_wipe($userDir);
            }
            break;
    }
    jsonOut(['error' => 'Ruta de IA desconocida'], 404);
}
