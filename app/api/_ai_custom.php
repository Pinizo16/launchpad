<?php
/**
 * Launchpad — proveedor «Otros»: APIs de IA no oficiales definidas por una plantilla de código (type = "custom").
 *
 * Campos: web (url), tipo de petición (GET|POST), tipo de entrada (Content-Type), API key (cifrada aparte),
 *         código estilo Guzzle (PHP) con marcadores y ruta de la respuesta (opcional).
 *
 * El código NO se ejecuta: se LEE con un analizador propio que solo admite textos, números, true/false/null y listas
 * (`$client->request('{{request-type}}', '{{web}}', ['headers' => [...], 'json' => [...]])`). Claves admitidas:
 * headers, json, form_params, query, body.
 *
 * Marcadores: {{request-type}} {{web}} {{entry-type}} {{token}} (= {{key}}) {{prompt}} {{system}} {{last}}
 *             {{messages}} {{model}} {{temperature}} {{max_tokens}}.
 * Compatibilidad: los proveedores guardados con la plantilla antigua (headers/bodyType/body) siguen funcionando.
 * Seguridad: https y hosts públicos (lp_ai_guard_url), sin variables ni llamadas PHP, cabeceras con key/token/auth
 * solo mediante {{token}}. Sin streaming (un bloque); solo texto.
 */
if (defined('LP_AI_CUSTOM_LOADED')) {
    return;
}
define('LP_AI_CUSTOM_LOADED', true);

const LP_AI_CUSTOM_AUTO_PATHS = [
    'data.reply_text', 'data.message', 'data.text', 'data.answer', 'data.response', 'data.content', 'data.result', 'data.output', 'data.reply',
    'reply_text', 'message', 'text', 'answer', 'response', 'content', 'result', 'output', 'reply', 'completion', 'generated_text',
    'choices.0.message.content', 'choices.0.text', 'data.choices.0.message.content',
    'candidates.0.content.parts.0.text', 'data.candidates.0.content.parts.0.text', 'content.0.text',
];
const LP_AI_CUSTOM_BODY_MAX = 200000;
const LP_AI_CUSTOM_PH = 'key|token|model|prompt|system|last|temperature|max_tokens|web|request-type|entry-type';

/** Valida y normaliza la configuración. Devuelve ['ok','error','cfg','origin']. */
function lp_ai_custom_clean_legacy($c): array
{
    $fail = function (string $m): array {
        return ['ok' => false, 'error' => $m, 'cfg' => [], 'origin' => ''];
    };
    $c = is_array($c) ? $c : [];
    $url = trim((string)($c['url'] ?? ''));
    if ($url === '' || strlen($url) > 500 || !preg_match('~^https://[^\s]+$~i', $url)) {
        return $fail('La URL del endpoint debe empezar por https:// y no tener espacios.');
    }
    $p = parse_url(str_replace(['{{', '}}'], ['', ''], $url));
    if (!is_array($p) || empty($p['host'])) {
        return $fail('La URL del endpoint no es válida.');
    }
    $origin = 'https://' . strtolower($p['host']) . (isset($p['port']) ? ':' . (int)$p['port'] : '');
    $lines = [];
    foreach (preg_split('/\r?\n/', (string)($c['headers'] ?? '')) as $ln) {
        $ln = trim($ln);
        if ($ln === '') {
            continue;
        }
        if (count($lines) >= 20) {
            return $fail('Máximo 20 cabeceras.');
        }
        if (!preg_match('/^([A-Za-z][A-Za-z0-9\-_]{0,59})\s*:\s*(.{0,500})$/', $ln, $m)) {
            return $fail('Cabecera no válida: "' . substr($ln, 0, 40) . '". Usa el formato Nombre: valor');
        }
        $name = $m[1];
        $val = trim(preg_replace('/[\x00-\x1F\x7F]/', '', $m[2]));
        if (preg_match('/^(host|content-length|transfer-encoding|connection|expect|te|upgrade)$/i', $name)) {
            return $fail('La cabecera ' . $name . ' no se puede definir.');
        }
        if (preg_match('/(key|token|auth|secret|password|bearer)/i', $name) && strpos($val, '{{key}}') === false) {
            return $fail('La cabecera ' . $name . ' debe usar {{key}} (la clave se guarda cifrada aparte; no pegues secretos aquí).');
        }
        $lines[] = $name . ': ' . $val;
    }
    $bt = (string)($c['bodyType'] ?? 'json');
    if (!in_array($bt, ['json', 'form', 'query', 'text'], true)) {
        $bt = 'json';
    }
    $body = (string)($c['body'] ?? '');
    if (strlen($body) > 8000) {
        return $fail('La plantilla del cuerpo es demasiado larga (máx. 8000 caracteres).');
    }
    if (($bt === 'json' || $bt === 'query') && trim($body) !== '') {
        $j = json_decode($body, true);
        if (!is_array($j)) {
            return $fail('El cuerpo debe ser un objeto JSON válido (usa {{prompt}} entre comillas, p. ej. {"message":"{{prompt}}"}).');
        }
    }
    $path = trim((string)($c['responsePath'] ?? ''));
    if ($path !== '' && (strlen($path) > 120 || !preg_match('/^[A-Za-z0-9_.\-\[\]]+$/', $path))) {
        return $fail('La ruta de la respuesta no es válida (ejemplo: data.message o choices.0.message.content).');
    }
    $plain = [];
    foreach (array_slice(is_array($c['plainModels'] ?? null) ? $c['plainModels'] : [], 0, 20) as $pm) {
        $pm = lp_ai_clean_model($pm);
        if ($pm !== '' && !in_array($pm, $plain, true)) {
            $plain[] = $pm;
        }
    }
    $cfg = ['url' => $url, 'headers' => implode("\n", $lines), 'bodyType' => $bt, 'body' => $body, 'responsePath' => $path];
    if (is_array($c['plainModels'] ?? null)) {
        $cfg['plainModels'] = $plain;
    }
    return ['ok' => true, 'error' => '', 'origin' => $origin, 'cfg' => $cfg];
}

function lp_ai_custom_vars(array $req, string $key): array
{
    $sys = trim((string)($req['system'] ?? ''));
    $msgs = [];
    foreach (lp_ai_normalize_turns($req['messages']) as $t) {
        $text = (string)$t['text'];
        if (!empty($t['images']) || !empty($t['docs'])) {
            $text .= "\n[attachment omitted: this API accepts text only]";
        }
        $msgs[] = ['role' => $t['role'] === 'assistant' ? 'assistant' : 'user', 'content' => $text];
    }
    $last = '';
    foreach (array_reverse($msgs) as $m) {
        if ($m['role'] === 'user') {
            $last = $m['content'];
            break;
        }
    }
    if (count($msgs) === 1) {
        $prompt = ($sys !== '' ? $sys . "\n\n---\n\n" : '') . $msgs[0]['content'];
    } else {
        $prompt = $sys !== '' ? $sys . "\n\n---\n\n" : '';
        foreach ($msgs as $m) {
            $prompt .= ($m['role'] === 'assistant' ? '### Assistant' : '### User') . "\n" . $m['content'] . "\n\n";
        }
        $prompt = rtrim($prompt);
    }
    $p = is_array($req['params'] ?? null) ? $req['params'] : [];
    return ['key' => $key, 'model' => (string)($req['model'] ?? ''), 'prompt' => $prompt, 'system' => $sys, 'last' => $last, 'messages' => $msgs,
        'temperature' => $p['temperature'] ?? null, 'max_tokens' => $p['maxTokens'] ?? null];
}

const LP_AI_CUSTOM_SKIP = "\0skip\0";

function lp_ai_custom_subst_str(string $s, array $v, ?callable $enc = null): string
{
    return (string)preg_replace_callback('/\{\{\s*(' . LP_AI_CUSTOM_PH . ')\s*\}\}/', function ($m) use ($v, $enc) {
        $val = $v[$m[1] === 'token' ? 'key' : $m[1]] ?? '';
        $val = is_scalar($val) ? (string)$val : '';
        return $enc ? $enc($val) : $val;
    }, $s);
}

function lp_ai_custom_subst($node, array $v)
{
    if (is_string($node)) {
        if (preg_match('/^\{\{\s*messages\s*\}\}$/', $node)) {
            return $v['messages'];
        }
        if (preg_match('/^\{\{\s*(temperature|max_tokens)\s*\}\}$/', $node, $m)) {
            return $v[$m[1]] === null ? LP_AI_CUSTOM_SKIP : $v[$m[1]];
        }
        return lp_ai_custom_subst_str($node, $v);
    }
    if (is_array($node)) {
        $o = [];
        foreach ($node as $k => $x) {
            $r = lp_ai_custom_subst($x, $v);
            if ($r !== LP_AI_CUSTOM_SKIP) {
                $o[$k] = $r;
            }
        }
        return $o;
    }
    return $node;
}

/** Construye la petición HTTP: ['url','headers','body']. */
function lp_ai_custom_build(array $c, string $key, array $req): array
{
    $v = lp_ai_custom_vars($req, $key);
    $url = lp_ai_custom_subst_str((string)$c['url'], $v, 'rawurlencode');
    $bt = (string)($c['bodyType'] ?? 'json');
    $tpl = (string)($c['body'] ?? '');
    $body = '';
    $ct = '';
    if ($bt === 'json') {
        $t = trim($tpl) === '' ? ['prompt' => '{{prompt}}'] : json_decode($tpl, true);
        $body = json_encode(lp_ai_custom_subst(is_array($t) ? $t : [], $v), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $ct = 'application/json; charset=UTF-8';
    } elseif ($bt === 'form') {
        $body = lp_ai_custom_subst_str($tpl, $v, 'rawurlencode');
        $ct = 'application/x-www-form-urlencoded';
    } elseif ($bt === 'text') {
        $body = lp_ai_custom_subst_str($tpl, $v);
        $ct = 'text/plain; charset=UTF-8';
    } else { // query: los campos del objeto JSON van en la URL
        $t = trim($tpl) === '' ? ['prompt' => '{{prompt}}'] : json_decode($tpl, true);
        $flat = [];
        foreach ((array)lp_ai_custom_subst(is_array($t) ? $t : [], $v) as $k => $x) {
            if (is_scalar($x)) {
                $flat[$k] = is_bool($x) ? ($x ? 'true' : 'false') : $x;
            }
        }
        $url .= (strpos($url, '?') === false ? '?' : '&') . http_build_query($flat, '', '&', PHP_QUERY_RFC3986);
    }
    if ($body === false || strlen($body) > LP_AI_CUSTOM_BODY_MAX || strlen($url) > 7500) {
        throw new RuntimeException('La conversación es demasiado grande para enviarla a esta API.');
    }
    $headers = ['Accept: application/json, text/plain;q=0.8'];
    if ($ct !== '') {
        $headers[] = 'Content-Type: ' . $ct;
    }
    foreach (preg_split('/\r?\n/', (string)($c['headers'] ?? '')) as $ln) {
        if (trim($ln) === '') {
            continue;
        }
        $ln = preg_replace('/[\x00-\x1F\x7F]/', '', lp_ai_custom_subst_str($ln, $v));
        $name = strtolower(trim(explode(':', $ln, 2)[0]));
        $headers = array_values(array_filter($headers, function ($h) use ($name) {
            return strtolower(trim(explode(':', $h, 2)[0])) !== $name;
        }));
        $headers[] = $ln;
    }
    return ['url' => $url, 'headers' => $headers, 'body' => $body];
}

/* ------------------------------------------------------------------ */
/* Analizador de listas estilo PHP (sin ejecutar código)               */
/* ------------------------------------------------------------------ */

class LpAiPhpLit
{
    private $s;
    private $i = 0;
    private $n;

    public function __construct(string $s, int $pos = 0)
    {
        $this->s = $s;
        $this->n = strlen($s);
        $this->i = $pos;
    }

    public function pos(): int
    {
        return $this->i;
    }

    private function fail(string $m): void
    {
        throw new RuntimeException($m);
    }

    public function ws(): void
    {
        while ($this->i < $this->n) {
            $c = $this->s[$this->i];
            if (ctype_space($c)) {
                $this->i++;
            } elseif ($c === '#' || ($c === '/' && ($this->s[$this->i + 1] ?? '') === '/')) {
                $j = strpos($this->s, "\n", $this->i);
                $this->i = $j === false ? $this->n : $j + 1;
            } elseif ($c === '/' && ($this->s[$this->i + 1] ?? '') === '*') {
                $j = strpos($this->s, '*/', $this->i + 2);
                $this->i = $j === false ? $this->n : $j + 2;
            } else {
                break;
            }
        }
    }

    public function peek(): string
    {
        $this->ws();
        return $this->i < $this->n ? $this->s[$this->i] : '';
    }

    public function expect(string $ch): void
    {
        if ($this->peek() !== $ch) {
            $this->fail("Se esperaba '" . $ch . "' en el código (cerca de «" . substr($this->s, $this->i, 20) . "»).");
        }
        $this->i++;
    }

    public function value()
    {
        $c = $this->peek();
        if ($c === "'" || $c === '"') {
            return $this->str();
        }
        if ($c === '[') {
            $this->i++;
            return $this->items(']');
        }
        if (preg_match('/\Garray\s*\(/Ai', $this->s, $m, 0, $this->i)) {
            $this->i += strlen($m[0]);
            return $this->items(')');
        }
        if (preg_match('/\G-?\d+(?:\.\d+)?/A', $this->s, $m, 0, $this->i)) {
            $this->i += strlen($m[0]);
            return strpos($m[0], '.') !== false ? (float)$m[0] : (int)$m[0];
        }
        if (preg_match('/\G(true|false|null)\b/Ai', $this->s, $m, 0, $this->i)) {
            $this->i += strlen($m[0]);
            $w = strtolower($m[1]);
            return $w === 'true' ? true : ($w === 'false' ? false : null);
        }
        $this->fail('El código solo admite textos entre comillas, números, true/false/null y listas [ ]. No se admiten variables ($…), llamadas a funciones ni operaciones (cerca de «' . substr($this->s, $this->i, 24) . '»).');
        return null;
    }

    public function str(): string
    {
        $q = $this->s[$this->i++];
        $out = '';
        while ($this->i < $this->n) {
            $c = $this->s[$this->i];
            if ($c === '\\') {
                $nx = $this->s[$this->i + 1] ?? '';
                if ($q === "'") {
                    if ($nx === "'" || $nx === '\\') {
                        $out .= $nx;
                        $this->i += 2;
                        continue;
                    }
                    $out .= '\\';
                    $this->i++;
                    continue;
                }
                $map = ['n' => "\n", 'r' => "\r", 't' => "\t", '\\' => '\\', '"' => '"', '$' => '$', '/' => '/'];
                if (isset($map[$nx])) {
                    $out .= $map[$nx];
                    $this->i += 2;
                    continue;
                }
                $out .= '\\';
                $this->i++;
                continue;
            }
            if ($c === $q) {
                $this->i++;
                return $out;
            }
            if ($q === '"' && $c === '$' && preg_match('/\G\$[A-Za-z_{]/A', $this->s, $m, 0, $this->i)) {
                $this->fail('Las variables PHP ($…) no se admiten: usa los marcadores {{prompt}}, {{token}}…');
            }
            $out .= $c;
            $this->i++;
        }
        $this->fail('Falta cerrar unas comillas en el código.');
        return '';
    }

    private function items(string $close): array
    {
        $out = [];
        $auto = 0;
        while (true) {
            if ($this->peek() === $close) {
                $this->i++;
                return $out;
            }
            if ($this->i >= $this->n) {
                $this->fail('Falta cerrar una lista [ ] en el código.');
            }
            $v = $this->value();
            $this->ws();
            if (substr($this->s, $this->i, 2) === '=>') {
                $this->i += 2;
                if (!is_string($v) && !is_int($v)) {
                    $this->fail('Las claves de las listas deben ser textos o números.');
                }
                $out[$v] = $this->value();
                if (is_int($v)) {
                    $auto = max($auto, $v + 1);
                }
            } else {
                $out[$auto++] = $v;
            }
            if ($this->peek() === ',') {
                $this->i++;
            } elseif ($this->peek() !== $close) {
                $this->fail("Se esperaba ',' o '" . $close . "' en el código (cerca de «" . substr($this->s, $this->i, 20) . "»).");
            }
            if (count($out) > 200) {
                $this->fail('La lista es demasiado larga.');
            }
        }
    }
}

/** Lee el código estilo Guzzle. Devuelve ['method','url','headers','json','form','query','body'] (valores aún con marcadores). */
function lp_ai_custom_code_parse(string $code): array
{
    if (strlen($code) > 8000) {
        throw new RuntimeException('El código es demasiado largo (máx. 8000 caracteres).');
    }
    $res = ['method' => '', 'url' => '', 'headers' => [], 'json' => null, 'form' => null, 'query' => null, 'body' => null];
    $opts = null;
    if (preg_match('/->\s*request\s*\(/i', $code, $m, PREG_OFFSET_CAPTURE)) {
        $p = new LpAiPhpLit($code, $m[0][1] + strlen($m[0][0]));
        $a1 = $p->value();
        $p->expect(',');
        $a2 = $p->value();
        $res['method'] = is_string($a1) ? $a1 : '';
        $res['url'] = is_string($a2) ? $a2 : '';
        if ($p->peek() === ',') {
            $p->expect(',');
            $opts = $p->value();
        }
    } else {
        $pos = strpos($code, '[');
        if ($pos === false) {
            throw new RuntimeException('No se encontró la llamada $client->request(…) ni una lista [ ] con las opciones.');
        }
        $p = new LpAiPhpLit($code, $pos);
        $opts = $p->value();
    }
    if ($opts === null) {
        return $res;
    }
    if (!is_array($opts)) {
        throw new RuntimeException('El tercer parámetro de request() debe ser una lista [ ] con headers, json, form_params, query o body.');
    }
    foreach ($opts as $k => $v) {
        $k = (string)$k;
        if ($k === 'headers' && is_array($v)) {
            foreach ($v as $hn => $hv) {
                if (is_string($hn) && (is_string($hv) || is_numeric($hv))) {
                    $res['headers'][$hn] = (string)$hv;
                }
            }
        } elseif ($k === 'json' && is_array($v)) {
            $res['json'] = $v;
        } elseif ($k === 'form_params' && is_array($v)) {
            $res['form'] = $v;
        } elseif ($k === 'query' && is_array($v)) {
            $res['query'] = $v;
        } elseif ($k === 'body' && is_string($v)) {
            $res['body'] = $v;
        }
    }
    return $res;
}

/** Limpieza de la configuración (código nuevo o plantilla antigua). Devuelve ['ok','error','cfg','origin']. */
function lp_ai_custom_clean($c): array
{
    $c = is_array($c) ? $c : [];
    if (trim((string)($c['code'] ?? '')) === '') {
        return lp_ai_custom_clean_legacy($c);
    }
    $fail = function (string $m): array {
        return ['ok' => false, 'error' => $m, 'cfg' => [], 'origin' => ''];
    };
    $url = trim((string)($c['url'] ?? ''));
    if ($url === '' || strlen($url) > 500 || !preg_match('~^https://[^\s]+$~i', $url)) {
        return $fail('La web debe empezar por https:// y no tener espacios.');
    }
    $pu = parse_url(str_replace(['{{', '}}'], ['', ''], $url));
    if (!is_array($pu) || empty($pu['host'])) {
        return $fail('La web no es válida.');
    }
    $origin = 'https://' . strtolower($pu['host']) . (isset($pu['port']) ? ':' . (int)$pu['port'] : '');
    $method = strtoupper(trim((string)($c['method'] ?? 'POST')));
    if (!in_array($method, ['GET', 'POST'], true)) {
        $method = 'POST';
    }
    $entry = (string)($c['entryType'] ?? 'application/json');
    if (!in_array($entry, ['application/json', 'application/x-www-form-urlencoded', 'text/plain'], true)) {
        $entry = 'application/json';
    }
    $code = str_replace("\r", '', (string)$c['code']);
    try {
        $p = lp_ai_custom_code_parse($code);
    } catch (RuntimeException $e) {
        return $fail($e->getMessage());
    }
    $bodies = (int)($p['json'] !== null) + (int)($p['form'] !== null) + (int)($p['body'] !== null);
    if ($bodies > 1) {
        return $fail("Usa solo una de estas claves en el código: 'json', 'form_params' o 'body'.");
    }
    if ($method === 'GET' && $bodies > 0) {
        return $fail("Con GET los datos van en 'query' (no en 'json', 'form_params' ni 'body').");
    }
    foreach ($p['headers'] as $hn => $hv) {
        if (!preg_match('/^[A-Za-z][A-Za-z0-9\-_]{0,59}$/', $hn)) {
            return $fail('Cabecera no válida: ' . substr($hn, 0, 40));
        }
        if (preg_match('/^(host|content-length|transfer-encoding|connection|expect|te|upgrade)$/i', $hn)) {
            return $fail('La cabecera ' . $hn . ' no se puede definir.');
        }
        if (strlen($hv) > 500) {
            return $fail('La cabecera ' . $hn . ' es demasiado larga.');
        }
        if (preg_match('/(key|token|auth|secret|password|bearer)/i', $hn) && !preg_match('/\{\{\s*(token|key)\s*\}\}/', $hv)) {
            return $fail('La cabecera ' . $hn . ' debe usar {{token}} (la API key se guarda cifrada aparte; no la pegues en el código).');
        }
    }
    $path = trim((string)($c['responsePath'] ?? ''));
    if ($path !== '' && (strlen($path) > 120 || !preg_match('/^[A-Za-z0-9_.\-\[\]]+$/', $path))) {
        return $fail('La ruta de la respuesta no es válida (ejemplo: data.message o choices.0.message.content).');
    }
    return ['ok' => true, 'error' => '', 'origin' => $origin, 'cfg' => ['url' => $url, 'method' => $method, 'entryType' => $entry, 'code' => $code, 'responsePath' => $path, 'simple' => !empty($c['simple'])]];
}

/** Construye la petición a partir del código: ['method','url','headers','body']. */
function lp_ai_custom_build_code(array $c, string $key, array $req): array
{
    $p = lp_ai_custom_code_parse((string)$c['code']);
    $v = lp_ai_custom_vars($req, $key);
    $v['request-type'] = (string)($c['method'] ?? 'POST');
    $v['entry-type'] = (string)($c['entryType'] ?? 'application/json');
    $rawUrl = trim((string)($c['url'] ?? '')) !== '' ? (string)$c['url'] : (string)$p['url'];
    $url = lp_ai_custom_subst_str($rawUrl, $v, 'rawurlencode');
    $v['web'] = $url;
    $method = strtoupper($v['request-type']);
    if (!in_array($method, ['GET', 'POST'], true)) {
        $method = 'POST';
    }
    $headers = ['Accept: application/json, text/plain;q=0.8'];
    $hasCt = false;
    foreach ($p['headers'] as $hn => $hv) {
        $ln = preg_replace('/[\x00-\x1F\x7F]/', '', $hn . ': ' . lp_ai_custom_subst_str($hv, $v));
        $lname = strtolower($hn);
        if ($lname === 'content-type') {
            $hasCt = true;
        }
        $headers = array_values(array_filter($headers, function ($h) use ($lname) {
            return strtolower(trim(explode(':', $h, 2)[0])) !== $lname;
        }));
        $headers[] = $ln;
    }
    $body = '';
    $ct = '';
    if ($method === 'POST') {
        if ($p['json'] !== null) {
            $body = json_encode(lp_ai_custom_subst($p['json'], $v), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            $ct = 'application/json';
        } elseif ($p['form'] !== null) {
            $body = http_build_query(lp_ai_custom_subst($p['form'], $v), '', '&');
            $ct = 'application/x-www-form-urlencoded';
        } elseif ($p['body'] !== null) {
            $body = lp_ai_custom_subst_str($p['body'], $v);
            $ct = $v['entry-type'];
        }
        if ($ct !== '' && !$hasCt) {
            $headers[] = 'Content-Type: ' . $ct . ($ct === 'application/json' ? '; charset=UTF-8' : '');
        }
    }
    if ($p['query'] !== null) {
        $flat = [];
        foreach ((array)lp_ai_custom_subst($p['query'], $v) as $k => $x) {
            $flat[$k] = is_bool($x) ? ($x ? 'true' : 'false') : $x;
        }
        $url .= (strpos($url, '?') === false ? '?' : '&') . http_build_query($flat, '', '&', PHP_QUERY_RFC3986);
    }
    if ($body === false || strlen($body) > LP_AI_CUSTOM_BODY_MAX || strlen($url) > 7500) {
        throw new RuntimeException('La conversación es demasiado grande para enviarla a esta API (prueba «Simplificar entrada» o reduce el contexto).');
    }
    return ['method' => $method, 'url' => $url, 'headers' => $headers, 'body' => $body];
}

/** Construye la petición según el formato de la configuración (código nuevo o plantilla antigua). */
function lp_ai_custom_make(array $c, string $key, array $req): array
{
    if (trim((string)($c['code'] ?? '')) !== '') {
        return lp_ai_custom_build_code($c, $key, $req);
    }
    $b = lp_ai_custom_build($c, $key, $req);
    $b['method'] = 'POST';
    return $b;
}

/** Envía la petición. Devuelve [estado, cuerpo (o cuerpo del error), error de curl, abortado]. */
function lp_ai_custom_exec(array $b, bool $heartbeat, int $timeout): array
{
    if (($b['method'] ?? 'POST') === 'GET') {
        $GLOBALS['lp_ai_web_deadline'] = microtime(true) + $timeout + 5;
        try {
            [$st, $body] = lp_ai_web_http($b['url'], $b['headers'], null, $timeout);
        } catch (LpAiToolError $e) {
            throw new RuntimeException($e->getMessage());
        }
        return [$st, $body, '', false];
    }
    $buf = '';
    list($status, $errBody, $cerr, $aborted) = lp_ai_stream_http($b['url'], $b['headers'], $b['body'], function ($chunk) use (&$buf) {
        if (strlen($buf) < 2000000) {
            $buf .= $chunk;
        }
        return true;
    }, $heartbeat, $timeout);
    return [$status, ($status >= 200 && $status < 300) ? $buf : (string)$errBody, (string)$cerr, (bool)$aborted];
}

function lp_ai_custom_path_get($data, string $path)
{
    $path = preg_replace('/\[(\d+)\]/', '.$1', $path);
    foreach (explode('.', (string)$path) as $seg) {
        if ($seg === '') {
            continue;
        }
        if (is_array($data) && array_key_exists($seg, $data)) {
            $data = $data[$seg];
        } else {
            return null;
        }
    }
    return $data;
}

function lp_ai_custom_text($v): string
{
    if (is_string($v)) {
        return $v;
    }
    if (is_array($v)) {
        foreach (['content', 'text', 'message', 'answer'] as $k) {
            if (isset($v[$k]) && is_string($v[$k])) {
                return $v[$k];
            }
        }
        $parts = [];
        foreach ($v as $x) {
            $t = is_string($x) ? $x : (is_array($x) && isset($x['text']) && is_string($x['text']) ? $x['text'] : '');
            if ($t !== '') {
                $parts[] = $t;
            }
        }
        return implode("\n", $parts);
    }
    return '';
}

/** Devuelve [texto, mensaje de error de la API si lo hay]. */
function lp_ai_custom_extract(string $body, string $path): array
{
    $j = json_decode($body, true);
    if (!is_array($j)) {
        return [trim($body), ''];
    }
    $text = '';
    if ($path !== '' && $path !== 'auto') {
        $text = lp_ai_custom_text(lp_ai_custom_path_get($j, $path));
    } else {
        foreach (LP_AI_CUSTOM_AUTO_PATHS as $p) {
            $t = trim(lp_ai_custom_text(lp_ai_custom_path_get($j, $p)));
            if ($t !== '') {
                $text = $t;
                break;
            }
        }
    }
    $err = '';
    if (trim($text) === '') {
        $e = $j['error'] ?? ($j['message'] ?? ($j['detail'] ?? ($j['data']['error'] ?? '')));
        $err = is_string($e) ? $e : (is_array($e) ? lp_ai_custom_text($e) : '');
        if ($err === '' && isset($j['status']) && is_string($j['status']) && strtoupper($j['status']) !== 'OK') {
            $err = 'status ' . $j['status'];
        }
    }
    return [$text, lp_clean_text($err, 300)];
}

/** Ejecuta la API personalizada (sin streaming): emite el texto completo como un único delta. */
function lp_ai_run_custom(array $prov, string $key, array $req, callable $emit, bool $heartbeat): void
{
    $c = is_array($prov['custom'] ?? null) ? $prov['custom'] : [];
    try {
        $built = lp_ai_custom_make($c, $key, $req);
        [$status, $body, $cerr, $aborted] = lp_ai_custom_exec($built, $heartbeat, 120);
    } catch (Throwable $e) {
        $emit(['t' => 'error', 'message' => lp_clean_text($e->getMessage(), 300), 'status' => 0]);
        return;
    }
    if ($aborted) {
        return;
    }
    if ($status < 200 || $status >= 300) {
        $info = lp_ai_error_info((string)$body, (int)$status, (string)$cerr);
        $emit(['t' => 'error', 'message' => $info['message'], 'status' => (int)$status]);
        return;
    }
    [$text, $apiErr] = lp_ai_custom_extract((string)$body, (string)($c['responsePath'] ?? ''));
    if (trim($text) === '') {
        $emit(['t' => 'error', 'message' => 'La API respondió, pero no se encontró texto en la respuesta' . ($apiErr !== '' ? ': ' . $apiErr : '. Revisa la ruta de la respuesta con el botón «Probar la API» en Ajustes.'), 'status' => 0]);
        return;
    }
    $emit(['t' => 'delta', 'text' => $text]);
    $emit(['t' => 'done', 'stop' => 'stop']);
}

/** POST ai/custom-test {providerId?, key?, custom:{…}} → respuesta cruda (sin la clave) y texto extraído. */
function lp_ai_handle_custom_test(string $userDir): void
{
    if (!lp_rate_limit('ai_custom_test', 12, 60)) {
        jsonOut(['error' => 'Demasiadas pruebas seguidas. Espera un momento.'], 429);
    }
    $b = getBody();
    $b = is_array($b) ? $b : [];
    $cc = lp_ai_custom_clean($b['custom'] ?? []);
    if (!$cc['ok']) {
        jsonOut(['error' => $cc['error']], 400);
    }
    $key = is_string($b['key'] ?? null) ? trim($b['key']) : '';
    if ($key === '') {
        $keys = lp_ai_keys_load($userDir);
        $key = (string)($keys[lp_clean_id($b['providerId'] ?? '')]['key'] ?? '');
    }
    $cfgAll = json_encode($cc['cfg']);
    $needsKey = preg_match('/\{\{\s*(key|token)\s*\}\}/', (string)$cfgAll) === 1;
    if ($needsKey && $key === '') {
        jsonOut(['error' => 'Escribe la API key para probar la API.'], 400);
    }
    $req = ['model' => lp_ai_clean_model($b['model'] ?? '') ?: 'default', 'system' => '', 'messages' => [['role' => 'user', 'text' => 'Reply with only the word: OK', 'images' => [], 'docs' => []]], 'params' => ['temperature' => null, 'maxTokens' => null]];
    @set_time_limit(150);
    try {
        $built = lp_ai_custom_make($cc['cfg'], $key, $req);
        [$status, $body, $cerr] = lp_ai_custom_exec($built, false, 60);
    } catch (Throwable $e) {
        jsonOut(['ok' => false, 'error' => lp_clean_text($e->getMessage(), 300)]);
    }
    $buf = (string)$body;
    $raw = $buf;
    if ($key !== '') {
        $raw = str_replace($key, '••••', $raw);
    }
    $raw = lp_ai_cut_utf8($raw, 1800);
    if ($status < 200 || $status >= 300) {
        jsonOut(['ok' => false, 'status' => (int)$status, 'error' => 'HTTP ' . (int)$status . ($cerr ? ' · ' . lp_clean_text((string)$cerr, 120) : ''), 'raw' => $raw]);
    }
    [$text, $apiErr] = lp_ai_custom_extract($buf, $cc['cfg']['responsePath']);
    jsonOut(['ok' => trim($text) !== '', 'status' => (int)$status, 'text' => lp_ai_cut_utf8($text, 600), 'error' => trim($text) === '' ? ($apiErr !== '' ? $apiErr : 'No se encontró texto: indica la ruta de la respuesta (p. ej. data.message).') : '', 'raw' => $raw]);
}
