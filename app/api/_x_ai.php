<?php
/**
 * Launchpad — IAs (bloque D): adjuntos de Drive leídos en el servidor, consumo de tokens, herramienta «noticias»
 * y preferencias nuevas (prefijo ?, dictado, herramienta de noticias, precios por modelo).
 *
 * Extensión del servidor (se carga sola por _ext.php; borrar este fichero desactiva todo el bloque D del servidor).
 * Se registra sobre el recurso «ai»: _ext.php despacha ANTES que lp_ai_route(), así que este módulo solo atiende
 * lo suyo y para el resto vuelve sin hacer nada y el núcleo (_ai.php) sigue como siempre.
 *   POST ai/chat            igual que el núcleo (mismo lp_ai_run y mismos saneadores) pero antes expande los adjuntos de
 *                           Drive (⟦lpd:ID.FIRMA⟧) leyéndolos en el servidor y después registra el consumo
 *   POST ai/news            herramienta «news» (máx. 20 noticias del feed personalizado, solo bajo petición expresa)
 *   GET|POST ai/x/prefs     preferencias (ai_ext.json)
 *   POST ai/x/attach        valida archivos de Drive y devuelve una referencia firmada (HMAC) y el coste aproximado
 *   GET  ai/x/usage         resumen de consumo por mes, proveedor y modelo (ai_usage.json)
 *   POST ai/x/usage-reset   borra el registro de consumo                       { confirm:true }
 * Seguridad: el contenido de los archivos NO pasa por el navegador ni se guarda (solo se guarda la referencia firmada,
 * que ya forma parte del historial del chat). La referencia va firmada con HMAC y ligada al usuario y al archivo, así que
 * un texto externo (página web, resultado de herramienta) no puede hacer que el servidor lea un archivo de Drive.
 * Compatible con PHP 7.4.
 */
if (defined('LP_X_AI')) {
    return;
}
define('LP_X_AI', true);

const LP_AIX_MAX_ATTACH = 5;                  // archivos de Drive por mensaje
const LP_AIX_MAX_BYTES = 10485760;            // 10 MB por archivo
const LP_AIX_FILE_CHARS = 150000;             // texto máximo por archivo
const LP_AIX_REQ_CHARS = 360000;              // texto máximo de adjuntos por solicitud
const LP_AIX_PDF_NATIVE = 3145728;            // PDF enviado tal cual al proveedor (3 MB → ≤ 4 MB en base64)
const LP_AIX_READ_SECONDS = 9;                // presupuesto de lectura de Drive por solicitud
const LP_AIX_MARK = '/\x{27E6}lpd:([A-Za-z0-9_-]{10,128})\.([a-f0-9]{32})\x{27E7}/u';
const LP_AIX_TEXT_EXT = 'txt|md|markdown|csv|tsv|json|xml|html?|css|scss|js|mjs|ts|jsx|tsx|py|java|c|cpp|h|hpp|cs|go|rs|php|rb|sh|bash|sql|ya?ml|toml|ini|log|tex|srt|vtt|conf|swift|kt|dart|lua|r';

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

/** Clave para firmar referencias. Sale de la configuración privada (token_key); sin ella, los adjuntos de Drive se desactivan. */
function lp_aix_secret(): string
{
    $s = function_exists('lp_secrets') ? lp_secrets() : [];
    $k = is_array($s) ? (string)($s['token_key'] ?? '') : '';
    if ($k === '' && function_exists('lp_config')) {
        $c = lp_config();
        $k = (string)($c['token_key'] ?? ($c['google_client_secret'] ?? ''));
    }
    return $k;
}

function lp_aix_sign(string $sub, string $fileId): string
{
    return substr(hash_hmac('sha256', 'aix1|' . $sub . '|' . $fileId, lp_aix_secret()), 0, 32);
}

function lp_aix_mark(string $sub, string $fileId): string
{
    return "\u{27E6}lpd:" . $fileId . '.' . lp_aix_sign($sub, $fileId) . "\u{27E7}";
}

/** Límite de uso POR USUARIO (un solo fichero pequeño, airl.json, que no crece y se borra al restablecer los datos). */
function lp_aix_rate(string $userDir, string $bucket, int $limit, int $windowSec): bool
{
    $file = $userDir . '/airl.json';
    return (bool)lp_with_lock($userDir, 'airl', function () use ($file, $bucket, $limit, $windowSec) {
        $now = time();
        $r = lp_read_json_file($file);
        $d = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        foreach ($d as $k => $v) {
            if (!is_array($v) || ($now - (int)($v[1] ?? 0)) > 3600) {
                unset($d[$k]);
            }
        }
        $e = (isset($d[$bucket]) && is_array($d[$bucket]) && ($now - (int)$d[$bucket][1]) <= $windowSec) ? $d[$bucket] : [0, $now];
        $ok = (int)$e[0] < $limit;
        if ($ok) {
            $e[0] = (int)$e[0] + 1;
        }
        $d[$bucket] = $e;
        lp_write_atomic($file, lp_json_encode($d));
        return $ok;
    });
}

function lp_aix_need_rate(string $userDir, string $bucket, int $limit, int $windowSec): void
{
    if (!lp_aix_rate($userDir, $bucket, $limit, $windowSec)) {
        jsonOut(['error' => 'Demasiadas operaciones seguidas. Espera unos minutos.', 'code' => 'rate_limited'], 429);
    }
}

function lp_aix_cut(string $s, int $n): string
{
    return function_exists('mb_substr') ? mb_substr($s, 0, $n, 'UTF-8') : substr($s, 0, $n);
}

function lp_aix_len(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
}

/* ------------------------------------------------------------------ */
/* Preferencias (ai_ext.json)                                          */
/* ------------------------------------------------------------------ */

function lp_aix_prefs_default(): array
{
    return ['quickPrefix' => true, 'voice' => true, 'news' => true, 'currency' => '$', 'prices' => new stdClass()];
}

/** Lista blanca: claves conocidas, booleanos, moneda corta y precios (clave «proveedor|modelo» → {in,out} por millón). */
function lp_aix_prefs_clean($d): array
{
    $out = lp_aix_prefs_default();
    $d = is_array($d) ? $d : [];
    foreach (['quickPrefix', 'voice', 'news'] as $k) {
        if (array_key_exists($k, $d)) {
            $out[$k] = (bool)$d[$k];
        }
    }
    $cur = lp_clean_text($d['currency'] ?? '$', 4);
    $out['currency'] = $cur === '' ? '$' : $cur;
    $prices = [];
    if (is_array($d['prices'] ?? null)) {
        foreach (array_slice($d['prices'], 0, 300, true) as $key => $p) {
            $key = (string)$key;
            $parts = explode('|', $key, 2);
            if (count($parts) !== 2 || lp_clean_id($parts[0]) !== $parts[0] || $parts[0] === '' || lp_ai_clean_model($parts[1]) !== $parts[1] || $parts[1] === '' || !is_array($p)) {
                continue;
            }
            $row = [];
            foreach (['in', 'out'] as $f) {
                $v = $p[$f] ?? null;
                $row[$f] = (is_numeric($v) && $v !== '' && (float)$v >= 0) ? round(min(1000000.0, (float)$v), 6) : null;
            }
            if ($row['in'] !== null || $row['out'] !== null) {
                $prices[$key] = $row;
            }
        }
    }
    $out['prices'] = $prices ? $prices : new stdClass();
    return $out;
}

function lp_aix_prefs_load(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/ai_ext.json');
    return lp_aix_prefs_clean(($r['ok'] && is_array($r['data'])) ? $r['data'] : []);
}

/* ------------------------------------------------------------------ */
/* Consumo (ai_usage.json): meses → «proveedor|modelo» → tokens        */
/* ------------------------------------------------------------------ */

function lp_aix_month(): string
{
    try {
        $tz = new DateTimeZone(function_exists('lp_app_timezone') ? (string)lp_app_timezone() : 'Europe/Madrid');
    } catch (\Throwable $e) {
        $tz = new DateTimeZone('UTC');
    }
    return (new DateTimeImmutable('now', $tz))->format('Y-m');
}

/**
 * Suma el consumo de UNA petición al modelo hecha con la clave del usuario a través de ai/chat. No pasan por aquí las
 * llamadas internas del sistema (recomendaciones del cron): usan lp_ai_system_call(), no esta ruta. Las peticiones sin
 * streaming (título automático, resumen interno) se anotan aparte («aux») pero cuentan en el total porque las cobra el proveedor.
 */
function lp_aix_usage_add(string $userDir, string $providerId, string $model, int $in, int $out, bool $est, bool $aux): void
{
    if ($in <= 0 && $out <= 0) {
        return;
    }
    $file = $userDir . '/ai_usage.json';
    lp_with_lock($userDir, 'aiusage', function () use ($file, $providerId, $model, $in, $out, $est, $aux) {
        $r = lp_read_json_file($file);
        $d = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        $m = (isset($d['m']) && is_array($d['m'])) ? $d['m'] : [];
        $mk = lp_aix_month();
        $key = $providerId . '|' . $model;
        $e = (isset($m[$mk][$key]) && is_array($m[$mk][$key])) ? $m[$mk][$key] : ['in' => 0, 'out' => 0, 'n' => 0, 'est' => 0, 'aux' => 0];
        $e['in'] = (int)$e['in'] + $in;
        $e['out'] = (int)$e['out'] + $out;
        $e['n'] = (int)$e['n'] + 1;
        $e['est'] = (int)$e['est'] + ($est ? 1 : 0);
        $e['aux'] = (int)$e['aux'] + ($aux ? $in + $out : 0);
        $m[$mk][$key] = $e;
        // Acotado: 24 meses y 150 combinaciones por mes
        krsort($m);
        $m = array_slice($m, 0, 24, true);
        if (count($m[$mk]) > 150) {
            uasort($m[$mk], function ($a, $b) {
                return ((int)$b['in'] + (int)$b['out']) <=> ((int)$a['in'] + (int)$a['out']);
            });
            $m[$mk] = array_slice($m[$mk], 0, 150, true);
        }
        lp_write_atomic($file, lp_json_encode(['v' => 1, 'm' => $m]));
    });
}

function lp_aix_usage_public(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/ai_usage.json');
    $m = ($r['ok'] && is_array($r['data']) && is_array($r['data']['m'] ?? null)) ? $r['data']['m'] : [];
    krsort($m);
    $rows = [];
    foreach ($m as $month => $list) {
        foreach ((array)$list as $key => $e) {
            $p = explode('|', (string)$key, 2);
            if (count($p) !== 2 || !is_array($e)) {
                continue;
            }
            $rows[] = ['month' => (string)$month, 'providerId' => $p[0], 'model' => $p[1], 'in' => (int)$e['in'], 'out' => (int)$e['out'], 'n' => (int)$e['n'], 'est' => (int)$e['est'], 'aux' => (int)($e['aux'] ?? 0)];
        }
    }
    return ['rows' => $rows];
}

/* ------------------------------------------------------------------ */
/* Lectura de archivos de Drive en el servidor                         */
/* ------------------------------------------------------------------ */

const LP_AIX_API = 'https://www.googleapis.com/drive/v3/';

/** Clasifica un archivo: gdoc | gsheet | gslides | pdf | text | docx | odt | pptx | xlsx | '' (no soportado). */
function lp_aix_kind(string $name, string $mime): string
{
    $g = 'application/vnd.google-apps.';
    if ($mime === $g . 'document') {
        return 'gdoc';
    }
    if ($mime === $g . 'spreadsheet') {
        return 'gsheet';
    }
    if ($mime === $g . 'presentation') {
        return 'gslides';
    }
    if ($mime === 'application/pdf') {
        return 'pdf';
    }
    $ext = strtolower((string)pathinfo($name, PATHINFO_EXTENSION));
    $map = ['docx' => 'docx', 'odt' => 'odt', 'pptx' => 'pptx', 'xlsx' => 'xlsx'];
    if (isset($map[$ext])) {
        return $map[$ext];
    }
    if ($ext === 'pdf') {
        return 'pdf';
    }
    if (strpos($mime, 'text/') === 0 || $mime === 'application/json' || $mime === 'application/xml' || preg_match('/^(' . LP_AIX_TEXT_EXT . ')$/', $ext)) {
        return 'text';
    }
    return '';
}

/** Metadatos de Drive. Devuelve [array|null, errorCode]. */
function lp_aix_meta(string $userDir, string $id): array
{
    list($code, $raw) = driveCall($userDir, 'GET', LP_AIX_API . 'files/' . rawurlencode($id) . '?supportsAllDrives=true&fields=' . rawurlencode('id,name,mimeType,size,trashed'));
    if ($code >= 400) {
        $scope = function_exists('lp_drive_scope') ? lp_drive_scope() : '';
        $limited = substr($scope, -10) === 'drive.file';
        return [null, $code === 404 ? ($limited ? 'scope_file' : 'not_found') : ($code === 403 ? ($limited ? 'scope_file' : 'forbidden') : 'drive_error')];
    }
    $m = json_decode((string)$raw, true);
    if (!is_array($m) || empty($m['id']) || !empty($m['trashed'])) {
        return [null, 'not_found'];
    }
    return [$m, ''];
}

/** Descarga el contenido (export o alt=media) en memoria, con tope. Devuelve [bytes|null, errorCode]. */
function lp_aix_fetch(string $userDir, string $id, string $exportMime, int $max): array
{
    $url = $exportMime !== ''
        ? LP_AIX_API . 'files/' . rawurlencode($id) . '/export?mimeType=' . rawurlencode($exportMime)
        : LP_AIX_API . 'files/' . rawurlencode($id) . '?alt=media&supportsAllDrives=true';
    list($code, $raw) = driveCall($userDir, 'GET', $url);
    if ($code >= 400 || !is_string($raw)) {
        return [null, $code === 403 ? ($exportMime !== '' ? 'export_limit' : 'forbidden') : 'drive_error'];
    }
    if (strlen($raw) > $max) {
        return [null, 'too_large'];
    }
    return [$raw, ''];
}

function lp_aix_utf8(string $s): string
{
    if (strncmp($s, "\xEF\xBB\xBF", 3) === 0) {
        $s = substr($s, 3);
    }
    if (preg_match('//u', $s) !== 1) {
        $c = function_exists('iconv') ? @iconv('Windows-1252', 'UTF-8//IGNORE', $s) : false;
        $s = $c === false ? (string)@utf8_encode($s) : $c;
    }
    $s = str_replace(["\r\n", "\r"], "\n", $s);
    return (string)preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $s);
}

/** pptx → texto por diapositiva (solo lectura de <a:t>, sin ejecutar nada). */
function lp_aix_pptx_text(string $bin): ?string
{
    if (!class_exists('ZipArchive')) {
        return null;
    }
    $tmp = tempnam(sys_get_temp_dir(), 'aix');
    if ($tmp === false) {
        return null;
    }
    $out = null;
    try {
        file_put_contents($tmp, $bin);
        $z = new ZipArchive();
        if ($z->open($tmp) === true) {
            $slides = [];
            for ($i = 0; $i < $z->numFiles; $i++) {
                $n = (string)$z->getNameIndex($i);
                if (preg_match('~^ppt/slides/slide(\d+)\.xml$~', $n, $m)) {
                    $slides[(int)$m[1]] = $n;
                }
            }
            ksort($slides);
            $parts = [];
            foreach (array_slice($slides, 0, 200, true) as $num => $n) {
                $st = $z->statName($n);
                if (!$st || (int)$st['size'] > 5000000) {
                    continue;
                }
                $x = (string)$z->getFromName($n);
                if (stripos($x, '<!ENTITY') !== false) {
                    continue;
                }
                preg_match_all('~<a:t(?:\s[^>]*)?>(.*?)</a:t>~s', $x, $mm);
                $t = trim(html_entity_decode(implode(' ', $mm[1]), ENT_QUOTES | ENT_XML1, 'UTF-8'));
                if ($t !== '') {
                    $parts[] = '## Slide ' . $num . "\n" . $t;
                }
            }
            $z->close();
            $out = implode("\n\n", $parts);
        }
    } catch (\Throwable $e) {
        $out = null;
    }
    @unlink($tmp);
    return $out;
}

/** xlsx → CSV de la primera hoja (valores y cadenas compartidas; sin fórmulas ni formato). */
function lp_aix_xlsx_text(string $bin): ?string
{
    if (!class_exists('ZipArchive')) {
        return null;
    }
    $tmp = tempnam(sys_get_temp_dir(), 'aix');
    if ($tmp === false) {
        return null;
    }
    $out = null;
    try {
        file_put_contents($tmp, $bin);
        $z = new ZipArchive();
        if ($z->open($tmp) === true) {
            $ss = [];
            $st = $z->statName('xl/sharedStrings.xml');
            if ($st && (int)$st['size'] <= 8000000) {
                $x = (string)$z->getFromName('xl/sharedStrings.xml');
                if (stripos($x, '<!ENTITY') === false && preg_match_all('~<si>(.*?)</si>~s', $x, $items)) {
                    foreach ($items[1] as $it) {
                        preg_match_all('~<t(?:\s[^>]*)?>(.*?)</t>~s', $it, $tt);
                        $ss[] = html_entity_decode(implode('', $tt[1]), ENT_QUOTES | ENT_XML1, 'UTF-8');
                    }
                }
            }
            $sheet = $z->statName('xl/worksheets/sheet1.xml');
            if ($sheet && (int)$sheet['size'] <= 15000000) {
                $x = (string)$z->getFromName('xl/worksheets/sheet1.xml');
                $rows = [];
                if (stripos($x, '<!ENTITY') === false && preg_match_all('~<row\b[^>]*>(.*?)</row>~s', $x, $rs)) {
                    foreach (array_slice($rs[1], 0, 5000) as $r) {
                        $cells = [];
                        preg_match_all('~<c\b([^>]*?)(?:/>|>(.*?)</c>)~s', $r, $cs, PREG_SET_ORDER);
                        foreach ($cs as $c) {
                            $attrs = $c[1];
                            $inner = $c[2] ?? '';
                            $col = preg_match('~\br="([A-Z]+)\d+"~', $attrs, $cm) ? $cm[1] : '';
                            $idx = 0;
                            foreach (str_split($col) as $ch) {
                                $idx = $idx * 26 + (ord($ch) - 64);
                            }
                            $val = preg_match('~<v>(.*?)</v>~s', $inner, $vm) ? $vm[1] : (preg_match('~<t(?:\s[^>]*)?>(.*?)</t>~s', $inner, $tm) ? $tm[1] : '');
                            if (preg_match('~\bt="s"~', $attrs)) {
                                $val = $ss[(int)$val] ?? '';
                            } else {
                                $val = html_entity_decode($val, ENT_QUOTES | ENT_XML1, 'UTF-8');
                            }
                            if ($idx > 0 && $idx <= 200) {
                                $cells[$idx - 1] = '"' . str_replace('"', '""', $val) . '"';
                            }
                        }
                        if ($cells) {
                            $max = max(array_keys($cells));
                            $line = [];
                            for ($i = 0; $i <= $max; $i++) {
                                $line[] = $cells[$i] ?? '';
                            }
                            $rows[] = implode(',', $line);
                        }
                    }
                }
                $out = implode("\n", $rows);
            }
            $z->close();
        }
    } catch (\Throwable $e) {
        $out = null;
    }
    @unlink($tmp);
    return $out;
}

/** docx/odt → texto con los motores de _convert_docs.php. */
function lp_aix_office_text(string $userDir, string $bin, string $kind): ?string
{
    if (!function_exists('lp_cdoc_convert')) {
        return null;
    }
    $in = $userDir . '/aix_' . bin2hex(random_bytes(6)) . '.' . $kind;
    $out = $in . '.txt';
    $text = null;
    try {
        if (@file_put_contents($in, $bin) === strlen($bin)) {
            $r = lp_cdoc_convert($in, $kind, $out, 'txt', 'doc');
            if (!empty($r['ok']) && is_file($out)) {
                $text = (string)file_get_contents($out);
            }
        }
    } catch (\Throwable $e) {
        $text = null;
    }
    @unlink($in);
    @unlink($out);
    return $text;
}

/** PDF → texto con pdftotext (si el servidor lo tiene). */
function lp_aix_pdf_text(string $userDir, string $bin): ?string
{
    if (!function_exists('lp_conv_caps') || !function_exists('lp_conv_run_capture')) {
        return null;
    }
    $caps = lp_conv_caps();
    if (empty($caps['pdftotext'])) {
        return null;
    }
    $in = $userDir . '/aix_' . bin2hex(random_bytes(6)) . '.pdf';
    $text = null;
    if (@file_put_contents($in, $bin) === strlen($bin)) {
        $text = lp_conv_run_capture([$caps['pdftotext'], '-enc', 'UTF-8', '-nopgbrk', $in, '-'], 20);
    }
    @unlink($in);
    return is_string($text) && trim($text) !== '' ? $text : null;
}

/**
 * Lee un archivo de Drive y lo deja listo para el modelo.
 * @param string $provType openai|anthropic|gemini|custom (decide si un PDF puede ir como documento nativo)
 * @return array{ok:bool,text:string,doc:?array,note:string,chars:int,error:string}
 */
function lp_aix_read(string $userDir, array $meta, string $provType, bool $wantNative = true): array
{
    $res = ['ok' => false, 'text' => '', 'doc' => null, 'note' => '', 'chars' => 0, 'error' => ''];
    $id = (string)$meta['id'];
    $name = (string)($meta['name'] ?? 'archivo');
    $mime = (string)($meta['mimeType'] ?? '');
    $size = isset($meta['size']) && is_numeric($meta['size']) ? (int)$meta['size'] : 0;
    $kind = lp_aix_kind($name, $mime);
    if ($kind === '') {
        $res['error'] = 'unsupported';
        return $res;
    }
    if ($size > LP_AIX_MAX_BYTES) {
        $res['error'] = 'too_large';
        return $res;
    }
    $export = ['gdoc' => 'text/plain', 'gsheet' => 'text/csv', 'gslides' => 'text/plain'][$kind] ?? '';
    list($bin, $err) = lp_aix_fetch($userDir, $id, $export, LP_AIX_MAX_BYTES);
    if ($bin === null) {
        $res['error'] = $err;
        return $res;
    }
    $text = null;
    switch ($kind) {
        case 'gdoc':
        case 'gsheet':
        case 'gslides':
        case 'text':
            $text = lp_aix_utf8($bin);
            if ($kind === 'gsheet') {
                $res['note'] = 'first_sheet';
            }
            break;
        case 'pdf':
            $native = $wantNative && in_array($provType, ['anthropic', 'gemini'], true) && strlen($bin) <= LP_AIX_PDF_NATIVE;
            if ($native) {
                $res['doc'] = ['mime' => 'application/pdf', 'data' => base64_encode($bin), 'name' => lp_clean_text($name, 120)];
                $res['ok'] = true;
                $res['note'] = 'native_pdf';
                $res['chars'] = (int)round(strlen($bin) / 5);
                return $res;
            }
            $text = lp_aix_pdf_text($userDir, $bin);
            if ($text === null) {
                $res['error'] = 'pdf_no_text';
                return $res;
            }
            $text = lp_aix_utf8($text);
            break;
        case 'docx':
        case 'odt':
            $text = lp_aix_office_text($userDir, $bin, $kind);
            break;
        case 'pptx':
            $text = lp_aix_pptx_text($bin);
            break;
        case 'xlsx':
            $text = lp_aix_xlsx_text($bin);
            $res['note'] = 'first_sheet';
            break;
    }
    if ($text === null || trim($text) === '') {
        $res['error'] = 'no_text';
        return $res;
    }
    $res['chars'] = lp_aix_len($text);
    if ($res['chars'] > LP_AIX_FILE_CHARS) {
        $text = lp_aix_cut($text, LP_AIX_FILE_CHARS);
        $res['note'] = 'truncated';
    }
    $res['text'] = $text;
    $res['ok'] = true;
    return $res;
}

function lp_aix_error_text(string $code): string
{
    $m = [
        'unsupported' => 'unsupported file type',
        'too_large' => 'larger than 10 MB',
        'not_found' => 'not found or in the trash',
        'forbidden' => 'no permission to read it',
        'scope_file' => 'Launchpad has no access to this file with the current Google Drive permission (drive.file only allows files created or opened with Launchpad)',
        'export_limit' => 'Google could not export it (limit of 10 MB or no permission)',
        'pdf_no_text' => 'a PDF that this provider cannot read natively needs pdftotext on the server, which is not available',
        'no_text' => 'no text could be extracted',
        'time' => 'skipped: read time limit reached',
        'drive_error' => 'Google Drive returned an error',
        'bad_ref' => 'invalid reference',
    ];
    return $m[$code] ?? $code;
}

/**
 * Sustituye en los mensajes de usuario cada referencia firmada por el contenido del archivo (leído aquí, en el servidor).
 * Las referencias no válidas o de otro usuario no se expanden. Devuelve cuántos archivos se leyeron.
 */
function lp_aix_expand(array &$messages, string $sub, string $userDir, string $provType): int
{
    $deadline = microtime(true) + LP_AIX_READ_SECONDS;
    $cache = [];
    $budget = LP_AIX_REQ_CHARS;
    $reads = 0;
    foreach ($messages as $i => $m) {
        if (!is_array($m) || ($m['role'] ?? '') !== 'user' || !is_string($m['text'] ?? null) || strpos($m['text'], "\u{27E6}lpd:") === false) {
            continue;
        }
        if (strpos($m['text'], '<tool_result') !== false) {
            continue; // los resultados de herramientas nunca expanden referencias
        }
        $docs = is_array($m['docs'] ?? null) ? $m['docs'] : [];
        $text = preg_replace_callback(LP_AIX_MARK, function ($mm) use ($sub, $userDir, $provType, &$cache, &$budget, &$reads, &$docs, $deadline) {
            $id = $mm[1];
            if (!hash_equals(lp_aix_sign($sub, $id), $mm[2])) {
                return '[Drive file: ' . lp_aix_error_text('bad_ref') . ']';
            }
            if (!isset($cache[$id])) {
                if (microtime(true) > $deadline || $reads >= 12) {
                    $cache[$id] = ['ok' => false, 'error' => 'time'];
                } else {
                    list($meta, $err) = lp_aix_meta($userDir, $id);
                    $cache[$id] = $meta === null ? ['ok' => false, 'error' => $err] : lp_aix_read($userDir, $meta, $provType);
                    $reads++;
                }
            }
            $r = $cache[$id];
            if (empty($r['ok'])) {
                return '[Drive file could not be read: ' . lp_aix_error_text((string)($r['error'] ?? 'drive_error')) . ']';
            }
            if (!empty($r['doc'])) {
                if (count($docs) < 3) {
                    $docs[] = $r['doc'];
                    return '[PDF attached to this message as a document]';
                }
                return '[PDF omitted: too many documents in this message]';
            }
            $t = (string)$r['text'];
            if (lp_aix_len($t) > $budget) {
                $t = lp_aix_cut($t, max(0, $budget));
                $r['note'] = 'truncated';
            }
            $budget -= lp_aix_len($t);
            $suffix = $r['note'] === 'truncated' ? "\n[…content truncated]" : ($r['note'] === 'first_sheet' ? "\n[only the first sheet is included]" : '');
            return $t . $suffix;
        }, $m['text']);
        if (is_string($text)) {
            $messages[$i]['text'] = $text;
        }
        if ($docs) {
            $messages[$i]['docs'] = $docs;
        }
    }
    return $reads;
}

/* ------------------------------------------------------------------ */
/* Chat: igual que el núcleo + adjuntos de Drive + consumo             */
/* ------------------------------------------------------------------ */

function lp_aix_handle_chat(string $userSub, string $userDir): void
{
    $body = getBody();
    if (!is_array($body)) {
        jsonOut(['error' => 'Solicitud no válida'], 400);
    }
    if (!lp_rate_limit('ai_chat', 120, 60)) {
        jsonOut(['error' => 'Demasiadas peticiones seguidas. Espera un momento.', 'code' => 'rate_limited'], 429);
    }
    $pid = lp_clean_id($body['providerId'] ?? '');
    list($prov, $key) = lp_ai_provider_and_key($userDir, $pid);
    $model = lp_ai_clean_model($body['model'] ?? '');
    if ($model === '') {
        jsonOut(['error' => 'Elige un modelo'], 400);
    }
    $raw = is_array($body['messages'] ?? null) ? $body['messages'] : [];
    if (lp_aix_secret() !== '') {
        lp_aix_expand($raw, $userSub, $userDir, (string)($prov['type'] ?? ''));
    }
    $msgs = lp_ai_clean_chat_messages($raw);
    if (!$msgs) {
        jsonOut(['error' => 'No hay mensajes que enviar'], 400);
    }
    $stream = !array_key_exists('stream', $body) || $body['stream'] !== false;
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
    $inChars = lp_aix_len((string)$req['system']);
    foreach ($msgs as $m) {
        $inChars += lp_aix_len((string)$m['text']);
    }
    $outChars = 0;
    $usage = null;
    $recorded = false;
    $record = function () use (&$usage, &$recorded, &$inChars, &$outChars, $userDir, $pid, $model, $stream) {
        if ($recorded) {
            return;
        }
        $recorded = true;
        try {
            if (is_array($usage)) {
                lp_aix_usage_add($userDir, $pid, $model, (int)$usage['in'], (int)$usage['out'], false, !$stream);
            } elseif ($outChars > 0) {
                lp_aix_usage_add($userDir, $pid, $model, (int)ceil($inChars / 4), (int)ceil($outChars / 4), true, !$stream);
            }
        } catch (\Throwable $e) {
            error_log('[launchpad aix] usage: ' . $e->getMessage());
        }
    };
    @set_time_limit(300);
    @ignore_user_abort(false);
    if ($stream) {
        register_shutdown_function($record); // también si el navegador corta la conexión a mitad de la respuesta
        lp_ai_sse_begin();
        lp_ai_run($prov, $key, $req, function ($ev) use (&$usage, &$outChars) {
            if (($ev['t'] ?? '') === 'usage') {
                $usage = ['in' => (int)$ev['in'], 'out' => (int)$ev['out']];
            } elseif (($ev['t'] ?? '') === 'delta') {
                $outChars += lp_aix_len((string)($ev['text'] ?? ''));
            }
            lp_ai_sse_send($ev);
        }, true);
        $record();
        exit;
    }
    $text = '';
    $thinking = '';
    $err = null;
    lp_ai_run($prov, $key, $req, function ($ev) use (&$text, &$thinking, &$usage, &$err, &$outChars) {
        if ($ev['t'] === 'delta') {
            $text .= $ev['text'];
            $outChars += lp_aix_len((string)$ev['text']);
        } elseif ($ev['t'] === 'think') {
            $thinking .= $ev['text'];
        } elseif ($ev['t'] === 'usage') {
            $usage = ['in' => (int)$ev['in'], 'out' => (int)$ev['out']];
        } elseif ($ev['t'] === 'error') {
            $err = $ev;
        }
    }, false);
    $record();
    if ($err !== null) {
        jsonOut(['error' => $err['message'], 'code' => 'ai_upstream'], 502);
    }
    jsonOut(['ok' => true, 'text' => $text, 'thinking' => $thinking, 'usage' => $usage]);
}

/* ------------------------------------------------------------------ */
/* Herramienta «news»                                                  */
/* ------------------------------------------------------------------ */

/** Hasta 20 noticias del feed personalizado del usuario (mismos filtros que la pestaña Noticias). Devuelve [ok, texto]. */
function lp_aix_news_tool(string $userSub, string $userDir): array
{
    if (!function_exists('lp_news_select') && is_file(__DIR__ . '/_news.php')) {
        require_once __DIR__ . '/_news.php';
    }
    if (!function_exists('lp_news_select')) {
        return [false, 'Error: the news module is not available.'];
    }
    $now = time();
    $config = lp_news_read_user($userDir, 'config', []);
    if (!lp_news_enabled($config)) {
        return [false, 'News are not enabled for this user (the Noticias tab and the news widget of the home panel are both off). Tell the user they can enable them in Settings.'];
    }
    $prefs = lp_news_prefs($config);
    lp_news_ensure_fresh(false);
    $pool = lp_news_pool();
    $fs = null;
    $dayKey = lp_news_user_dayKey($config, $now);
    if ($prefs['personalize']) {
        $fs = lp_news_read_user($userDir, 'news_feed', []);
        $stale = ($fs['dayKey'] ?? '') !== $dayKey || ((int)($fs['poolN'] ?? 0) === 0 && count($pool['items']) > 0);
        if ($stale) {
            // El ranking del día aún no existe: se calcula ahora, bajo demanda, con el mismo bloqueo que usa Noticias
            $lock = lp_news_lock_try($userDir . '/.lock-newscompute');
            if ($lock === null) {
                return [false, 'The daily news ranking is being computed right now. Try again in a few seconds.'];
            }
            try {
                $again = lp_news_read_user($userDir, 'news_feed', []);
                if (($again['dayKey'] ?? '') === $dayKey && !((int)($again['poolN'] ?? 0) === 0 && count($pool['items']) > 0)) {
                    $fs = $again;
                } else {
                    $fs = lp_news_compute_user($userDir, $config, $dayKey, $now);
                    lp_news_index_done($userSub, $dayKey);
                }
            } catch (\Throwable $e) {
                error_log('[launchpad aix] news compute: ' . $e->getMessage());
                $fs = null;
            } finally {
                lp_news_unlock($lock);
            }
        }
    }
    $st = lp_news_user_state($userDir);
    list($sel) = lp_news_select($pool, $prefs, $st, $fs, ['now' => $now, 'general' => false, 'sort' => $prefs['sort'], 'topic' => '']);
    $catalog = lp_news_catalog();
    $tzName = lp_user_timezone($config, null);
    try {
        $tz = new DateTimeZone($tzName);
    } catch (\Throwable $e) {
        $tz = new DateTimeZone('Europe/Madrid');
    }
    $lines = [];
    foreach (array_slice($sel, 0, 20) as $i => $c) {
        $row = lp_news_out_item($c, $catalog);
        $when = (new DateTimeImmutable('@' . (int)($row['ts'] / 1000)))->setTimezone($tz)->format('d/m H:i');
        $desc = $row['desc'] !== '' ? "\n   " . lp_aix_cut($row['desc'], 220) : '';
        $lines[] = ($i + 1) . '. ' . $row['title'] . ' — ' . $row['source'] . ' · ' . $when . $desc . "\n   " . $row['url'];
    }
    if (!$lines) {
        return [true, 'No news match the user\'s current settings (blocked sources, hidden topics and maximum age are respected).'];
    }
    $head = 'Recommended news for the user (' . count($lines) . ', local time ' . $tzName . '). Summarize them and cite each one with its link.';
    return [true, $head . "\n\n" . implode("\n", $lines)];
}

/* ------------------------------------------------------------------ */
/* Enrutador                                                           */
/* ------------------------------------------------------------------ */

function lp_aix_attach_info(string $userSub, string $userDir): void
{
    if (lp_aix_secret() === '') {
        jsonOut(['error' => 'El servidor no tiene configurada la clave (token_key) para firmar referencias de Drive.', 'code' => 'secret_missing'], 503);
    }
    lp_aix_need_rate($userDir, 'attach', 40, 600);
    $body = getBody() ?: [];
    $ids = is_array($body['ids'] ?? null) ? array_slice($body['ids'], 0, LP_AIX_MAX_ATTACH) : [];
    if (!$ids) {
        jsonOut(['error' => 'ids requeridos'], 400);
    }
    $provType = in_array($body['providerType'] ?? '', ['openai', 'anthropic', 'gemini', 'custom'], true) ? (string)$body['providerType'] : '';
    $items = [];
    $seen = [];
    foreach ($ids as $raw) {
        $id = lp_drive_id($raw);
        if ($id === null || $id === 'root' || isset($seen[$id])) {
            continue;
        }
        $seen[$id] = true;
        list($meta, $err) = lp_aix_meta($userDir, $id);
        if ($meta === null) {
            $items[] = ['id' => $id, 'ok' => false, 'error' => $err, 'message' => lp_aix_error_text($err)];
            continue;
        }
        $name = lp_clean_text($meta['name'] ?? 'archivo', 160) ?: 'archivo';
        $size = isset($meta['size']) && is_numeric($meta['size']) ? (int)$meta['size'] : 0;
        $kind = lp_aix_kind($name, (string)($meta['mimeType'] ?? ''));
        if ($kind === '' || $size > LP_AIX_MAX_BYTES) {
            $e = $kind === '' ? 'unsupported' : 'too_large';
            $items[] = ['id' => $id, 'name' => $name, 'ok' => false, 'error' => $e, 'message' => lp_aix_error_text($e)];
            continue;
        }
        // Lectura de comprobación: el texto se mide y se descarta; nunca se devuelve al navegador
        $r = lp_aix_read($userDir, $meta, $provType);
        if (!$r['ok']) {
            $items[] = ['id' => $id, 'name' => $name, 'ok' => false, 'error' => $r['error'], 'message' => lp_aix_error_text($r['error'])];
            continue;
        }
        $items[] = [
            'id' => $id, 'name' => $name, 'ok' => true, 'kind' => $kind, 'size' => $size,
            'mime' => lp_clean_text($meta['mimeType'] ?? '', 120),
            'ref' => lp_aix_mark($userSub, $id),
            'tokens' => $r['note'] === 'native_pdf' ? (int)$r['chars'] : (int)ceil($r['chars'] / 4),
            'approx' => $r['note'] === 'native_pdf',
            'note' => $r['note'],
        ];
    }
    jsonOut(['ok' => true, 'items' => $items, 'max' => LP_AIX_MAX_ATTACH]);
}

lp_ext_route('ai', function ($method, $segments, $userSub, $userDir) {
    $action = (string)($segments[1] ?? '');
    $sub = (string)($segments[2] ?? '');
    if ($action === 'chat' && $method === 'POST') {
        if (function_exists('session_status') && session_status() === PHP_SESSION_ACTIVE) {
            session_write_close();
        }
        lp_aix_handle_chat((string)$userSub, (string)$userDir);
    }
    if ($action === 'news' && $method === 'POST') {
        if (function_exists('session_status') && session_status() === PHP_SESSION_ACTIVE) {
            session_write_close();
        }
        $prefs = lp_aix_prefs_load((string)$userDir);
        if (empty($prefs['news'])) {
            jsonOut(['ok' => false, 'text' => 'Error: the news tool is disabled in the user\'s AI settings.']);
        }
        lp_aix_need_rate((string)$userDir, 'news', 30, 600);
        list($ok, $text) = lp_aix_news_tool((string)$userSub, (string)$userDir);
        jsonOut(['ok' => $ok, 'text' => $text]);
    }
    if ($action !== 'x') {
        return; // no es de este módulo: sigue _ai.php
    }
    if ($sub === 'prefs' && $method === 'GET') {
        jsonOut(lp_aix_prefs_load((string)$userDir));
    }
    if ($sub === 'prefs' && $method === 'POST') {
        $body = getBody();
        if (!is_array($body)) {
            jsonOut(['error' => 'Invalid JSON'], 400);
        }
        lp_aix_need_rate((string)$userDir, 'prefs', 120, 600);
        $clean = lp_aix_prefs_clean($body);
        if (!lp_write_atomic($userDir . '/ai_ext.json', lp_json_encode($clean))) {
            jsonOut(['error' => 'No se pudo guardar. Revisa permisos de data/users/.'], 500);
        }
        jsonOut($clean);
    }
    if ($sub === 'attach' && $method === 'POST') {
        lp_aix_attach_info((string)$userSub, (string)$userDir);
    }
    if ($sub === 'usage' && $method === 'GET') {
        jsonOut(lp_aix_usage_public((string)$userDir));
    }
    if ($sub === 'usage-reset' && $method === 'POST') {
        $body = getBody() ?: [];
        if (($body['confirm'] ?? false) !== true) {
            jsonOut(['error' => 'Falta la confirmación', 'code' => 'confirm_required'], 400);
        }
        @unlink($userDir . '/ai_usage.json');
        jsonOut(['ok' => true]);
    }
});

// «Restablecer datos»: borra preferencias, consumo y contador de límites de este módulo
lp_ext_on('wipe', function ($userSub, $userDir) {
    foreach (['ai_ext.json', 'ai_usage.json', 'airl.json'] as $f) {
        @unlink((string)$userDir . '/' . $f);
    }
});
