<?php
/**
 * Launchpad — conversión de documentos sin programas externos.
 *
 * Lee:     txt, html, docx, odt (y texto ya extraído de un PDF)
 * Escribe: txt, html, docx, odt, pdf
 *
 * Todo pasa por un modelo de bloques muy simple:
 *   ['t' => 'p'|'h'|'li', 'l' => nivel de título 1-3, 'r' => [[texto, banderas], …]]
 *   banderas: 1 = negrita, 2 = cursiva. Un "\n" dentro del texto es un salto de línea; "\t", una tabulación.
 * Se conservan títulos, párrafos, listas, negrita/cursiva y tablas (como filas separadas por tabulaciones).
 * NO se conservan imágenes, colores, columnas ni tipografías: para eso, el servidor puede usar LibreOffice
 * (soffice) en las conversiones a PDF si está instalado.
 *
 * Seguridad: XML con LIBXML_NONET y sin expandir entidades; se rechaza <!ENTITY; el tamaño descomprimido
 * de las partes ZIP se comprueba antes de leerlas (zip bombs).
 * Compatible con PHP 7.4+.
 */
if (defined('LP_CONVDOCS_LOADED')) {
    return;
}
define('LP_CONVDOCS_LOADED', true);

const LP_CDOC_NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LP_CDOC_NS_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const LP_CDOC_NS_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const LP_CDOC_NS_STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const LP_CDOC_NS_FO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
const LP_CDOC_NS_TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
const LP_CDOC_MAX_CHARS = 3000000;

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

function lp_cdoc_read_text(string $path): string
{
    $s = @file_get_contents($path, false, null, 0, 20000001);
    if ($s === false) {
        return '';
    }
    if (strncmp($s, "\xEF\xBB\xBF", 3) === 0) {
        $s = substr($s, 3);
    } elseif ((strncmp($s, "\xFF\xFE", 2) === 0 || strncmp($s, "\xFE\xFF", 2) === 0) && function_exists('mb_convert_encoding')) {
        $s = (string)@mb_convert_encoding($s, 'UTF-8', 'UTF-16');
    }
    if (preg_match('//u', $s) !== 1) {
        if (function_exists('iconv')) {
            $c = @iconv('Windows-1252', 'UTF-8//IGNORE', $s);
            $s = $c === false ? (string)@utf8_encode($s) : $c;
        } else {
            $s = (string)@utf8_encode($s);
        }
    }
    $s = str_replace(["\r\n", "\r"], "\n", $s);
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $s);
    return $s === null ? '' : $s;
}

function lp_cdoc_zip_read(string $zipPath, string $entry, int $maxBytes = 30000000): ?string
{
    if (!class_exists('ZipArchive')) {
        return null;
    }
    $z = new ZipArchive();
    if ($z->open($zipPath) !== true) {
        return null;
    }
    $st = $z->statName($entry);
    if (!$st || (int)$st['size'] > $maxBytes) {
        $z->close();
        return null;
    }
    $s = $z->getFromName($entry);
    $z->close();
    return $s === false ? null : $s;
}

function lp_cdoc_xml(string $xml): ?DOMDocument
{
    if (stripos($xml, '<!ENTITY') !== false) {
        return null;
    }
    if (PHP_VERSION_ID < 80000 && function_exists('libxml_disable_entity_loader')) {
        @libxml_disable_entity_loader(true);
    }
    $prev = libxml_use_internal_errors(true);
    $d = new DOMDocument();
    $ok = $d->loadXML($xml, LIBXML_NONET | LIBXML_NOWARNING | LIBXML_NOERROR | LIBXML_COMPACT);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    return $ok ? $d : null;
}

function lp_cdoc_xml_esc(string $s): string
{
    $c = preg_replace('/[^\x{9}\x{A}\x{D}\x{20}-\x{D7FF}\x{E000}-\x{FFFD}\x{10000}-\x{10FFFF}]/u', '', $s);
    if ($c === null) {
        $c = '';
    }
    return htmlspecialchars($c, ENT_XML1 | ENT_QUOTES, 'UTF-8');
}

function lp_cdoc_plain(array $runs): string
{
    $s = '';
    foreach ($runs as $r) {
        $s .= $r[0];
    }
    return rtrim($s, " \t");
}

function lp_cdoc_char_count(array $blocks): int
{
    $n = 0;
    foreach ($blocks as $b) {
        foreach ($b['r'] as $r) {
            $n += strlen($r[0]);
        }
    }
    return $n;
}

/* ------------------------------------------------------------------ */
/* Lectores → bloques                                                  */
/* ------------------------------------------------------------------ */

function lp_cdoc_blocks_from_txt(string $s): array
{
    $blocks = [];
    foreach (explode("\n", rtrim($s, "\n")) as $line) {
        $blocks[] = ['t' => 'p', 'l' => 0, 'r' => $line === '' ? [] : [[$line, 0]]];
    }
    return $blocks;
}

/** Texto de pdftotext: líneas cortadas por el ancho de página → se reconstruyen los párrafos. */
function lp_cdoc_blocks_from_pdftext(string $s): array
{
    $blocks = [];
    $s = str_replace("\f", "\n\n", $s);
    foreach (preg_split('/\n{2,}/', $s) ?: [] as $para) {
        $para = trim((string)preg_replace('/\s*\n\s*/', ' ', $para));
        if ($para !== '') {
            $blocks[] = ['t' => 'p', 'l' => 0, 'r' => [[$para, 0]]];
        }
    }
    return $blocks;
}

function lp_cdoc_ctx_add(array &$ctx, string $text, int $flags): void
{
    $n = count($ctx['runs']);
    if ($n > 0 && $ctx['runs'][$n - 1][1] === $flags) {
        $ctx['runs'][$n - 1][0] .= $text;
    } else {
        $ctx['runs'][] = [$text, $flags];
    }
}

function lp_cdoc_ctx_flush(array &$ctx): void
{
    $runs = $ctx['runs'];
    $ctx['runs'] = [];
    if (!$runs) {
        return;
    }
    $runs[0][0] = ltrim($runs[0][0]);
    $last = count($runs) - 1;
    $runs[$last][0] = rtrim($runs[$last][0], " \t");
    $empty = true;
    foreach ($runs as $r) {
        if (trim($r[0]) !== '') {
            $empty = false;
            break;
        }
    }
    if ($empty) {
        return;
    }
    $ctx['blocks'][] = [
        't' => $ctx['h'] > 0 ? 'h' : ($ctx['li'] ? 'li' : 'p'),
        'l' => $ctx['h'],
        'r' => $runs,
    ];
}

function lp_cdoc_html_walk(DOMNode $n, int $flags, array &$ctx): void
{
    static $skip = ['script', 'style', 'head', 'title', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas', 'select', 'button'];
    static $blockTags = ['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'blockquote', 'ul', 'ol', 'table', 'tr', 'thead', 'tbody', 'tfoot', 'figure', 'figcaption', 'form', 'fieldset', 'dl', 'dt', 'dd', 'address', 'hr'];
    foreach ($n->childNodes as $c) {
        if ($c->nodeType === XML_TEXT_NODE || $c->nodeType === XML_CDATA_SECTION_NODE) {
            $t = (string)$c->nodeValue;
            if (empty($ctx['pre'])) {
                $t = (string)preg_replace('/\s+/u', ' ', $t);
            }
            if ($t !== '') {
                lp_cdoc_ctx_add($ctx, $t, $flags);
            }
            continue;
        }
        if ($c->nodeType !== XML_ELEMENT_NODE) {
            continue;
        }
        $tag = strtolower($c->nodeName);
        if (in_array($tag, $skip, true)) {
            continue;
        }
        if ($tag === 'br') {
            lp_cdoc_ctx_add($ctx, "\n", $flags);
            continue;
        }
        $f = $flags;
        if ($tag === 'b' || $tag === 'strong') {
            $f |= 1;
        }
        if ($tag === 'i' || $tag === 'em' || $tag === 'cite') {
            $f |= 2;
        }
        if (preg_match('/^h([1-6])$/', $tag, $m)) {
            lp_cdoc_ctx_flush($ctx);
            $ctx['h'] = min(3, (int)$m[1]);
            lp_cdoc_html_walk($c, $flags, $ctx);
            lp_cdoc_ctx_flush($ctx);
            $ctx['h'] = 0;
            continue;
        }
        if ($tag === 'li') {
            lp_cdoc_ctx_flush($ctx);
            $ctx['li'] = true;
            lp_cdoc_html_walk($c, $f, $ctx);
            lp_cdoc_ctx_flush($ctx);
            $ctx['li'] = false;
            continue;
        }
        if ($tag === 'td' || $tag === 'th') {
            lp_cdoc_html_walk($c, $f, $ctx);
            lp_cdoc_ctx_add($ctx, "\t", $flags);
            continue;
        }
        if ($tag === 'pre') {
            lp_cdoc_ctx_flush($ctx);
            $ctx['pre'] = true;
            lp_cdoc_html_walk($c, $f, $ctx);
            lp_cdoc_ctx_flush($ctx);
            $ctx['pre'] = false;
            continue;
        }
        if (in_array($tag, $blockTags, true)) {
            lp_cdoc_ctx_flush($ctx);
            lp_cdoc_html_walk($c, $f, $ctx);
            lp_cdoc_ctx_flush($ctx);
            continue;
        }
        lp_cdoc_html_walk($c, $f, $ctx); // en línea (span, a, font…)
    }
}

function lp_cdoc_blocks_from_html(string $html): ?array
{
    if (!class_exists('DOMDocument')) {
        return null;
    }
    $prev = libxml_use_internal_errors(true);
    $dom = new DOMDocument();
    $dom->loadHTML('<?xml encoding="UTF-8">' . $html, LIBXML_NONET | LIBXML_NOWARNING | LIBXML_NOERROR);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    $body = $dom->getElementsByTagName('body')->item(0);
    if (!$body) {
        return [];
    }
    $ctx = ['blocks' => [], 'runs' => [], 'li' => false, 'h' => 0, 'pre' => false];
    lp_cdoc_html_walk($body, 0, $ctx);
    lp_cdoc_ctx_flush($ctx);
    return $ctx['blocks'];
}

/* ---- DOCX ---- */

function lp_cdoc_docx_flags(DOMNode $r): int
{
    $f = 0;
    foreach ($r->childNodes as $pr) {
        if ($pr->localName !== 'rPr') {
            continue;
        }
        foreach ($pr->childNodes as $x) {
            if ($x->localName !== 'b' && $x->localName !== 'i') {
                continue;
            }
            $v = strtolower((string)$x->getAttributeNS(LP_CDOC_NS_W, 'val'));
            if ($v === '0' || $v === 'false' || $v === 'off') {
                continue;
            }
            $f |= $x->localName === 'b' ? 1 : 2;
        }
    }
    return $f;
}

function lp_cdoc_docx_runs(DOMNode $n, array &$runs): void
{
    foreach ($n->childNodes as $c) {
        if ($c->nodeType !== XML_ELEMENT_NODE) {
            continue;
        }
        $name = $c->localName;
        if ($name === 'r') {
            $f = lp_cdoc_docx_flags($c);
            foreach ($c->childNodes as $x) {
                if ($x->nodeType !== XML_ELEMENT_NODE) {
                    continue;
                }
                $xn = $x->localName;
                $t = null;
                if ($xn === 't') {
                    $t = (string)$x->textContent;
                } elseif ($xn === 'tab') {
                    $t = "\t";
                } elseif ($xn === 'br' || $xn === 'cr') {
                    $t = "\n";
                } elseif ($xn === 'noBreakHyphen') {
                    $t = '-';
                }
                if ($t !== null && $t !== '') {
                    $k = count($runs);
                    if ($k > 0 && $runs[$k - 1][1] === $f) {
                        $runs[$k - 1][0] .= $t;
                    } else {
                        $runs[] = [$t, $f];
                    }
                }
            }
        } elseif (in_array($name, ['hyperlink', 'smartTag', 'ins', 'sdt', 'sdtContent', 'fldSimple'], true)) {
            lp_cdoc_docx_runs($c, $runs);
        }
    }
}

function lp_cdoc_docx_par(DOMElement $p): array
{
    $t = 'p';
    $l = 0;
    foreach ($p->childNodes as $c) {
        if ($c->localName !== 'pPr') {
            continue;
        }
        foreach ($c->childNodes as $pp) {
            if ($pp->localName === 'pStyle') {
                $v = (string)$pp->getAttributeNS(LP_CDOC_NS_W, 'val');
                if (preg_match('/^(?:heading|t[ií]tulo|titre|[uü]berschrift|titolo)\s*([1-9])$/iu', $v, $m)) {
                    $t = 'h';
                    $l = min(3, (int)$m[1]);
                } elseif (strcasecmp($v, 'Title') === 0) {
                    $t = 'h';
                    $l = 1;
                } elseif (stripos($v, 'ListParagraph') !== false && $t === 'p') {
                    $t = 'li';
                }
            } elseif ($pp->localName === 'numPr' && $t === 'p') {
                $t = 'li';
            }
        }
    }
    $runs = [];
    lp_cdoc_docx_runs($p, $runs);
    return ['t' => $t, 'l' => $l, 'r' => $runs];
}

function lp_cdoc_docx_container(DOMNode $n, array &$blocks): void
{
    foreach ($n->childNodes as $c) {
        if ($c->nodeType !== XML_ELEMENT_NODE) {
            continue;
        }
        $name = $c->localName;
        if ($name === 'p') {
            $blocks[] = lp_cdoc_docx_par($c);
        } elseif ($name === 'tbl') {
            foreach ($c->childNodes as $tr) {
                if ($tr->localName !== 'tr') {
                    continue;
                }
                $row = [];
                foreach ($tr->childNodes as $tc) {
                    if ($tc->localName !== 'tc') {
                        continue;
                    }
                    foreach ($tc->childNodes as $p) {
                        if ($p->localName === 'p') {
                            $pb = lp_cdoc_docx_par($p);
                            foreach ($pb['r'] as $r) {
                                $row[] = $r;
                            }
                            $row[] = [' ', 0];
                        }
                    }
                    $row[] = ["\t", 0];
                }
                if ($row) {
                    $blocks[] = ['t' => 'p', 'l' => 0, 'r' => $row];
                }
            }
        } elseif (in_array($name, ['sdt', 'sdtContent', 'customXml'], true)) {
            lp_cdoc_docx_container($c, $blocks);
        }
    }
}

function lp_cdoc_blocks_from_docx(string $path): ?array
{
    $xml = lp_cdoc_zip_read($path, 'word/document.xml');
    if ($xml === null) {
        return null;
    }
    $d = lp_cdoc_xml($xml);
    if (!$d) {
        return null;
    }
    $body = $d->getElementsByTagNameNS(LP_CDOC_NS_W, 'body')->item(0);
    if (!$body) {
        return null;
    }
    $blocks = [];
    lp_cdoc_docx_container($body, $blocks);
    return $blocks;
}

/* ---- ODT ---- */

function lp_cdoc_odt_runs(DOMNode $n, array $styles, int $inherit, array &$runs): void
{
    foreach ($n->childNodes as $c) {
        $t = null;
        $f = $inherit;
        if ($c->nodeType === XML_TEXT_NODE) {
            $t = (string)$c->nodeValue;
        } elseif ($c->nodeType === XML_ELEMENT_NODE) {
            $name = $c->localName;
            if ($name === 's') {
                $cnt = (int)$c->getAttributeNS(LP_CDOC_NS_TEXT, 'c');
                $t = str_repeat(' ', $cnt > 0 ? min($cnt, 200) : 1);
            } elseif ($name === 'tab') {
                $t = "\t";
            } elseif ($name === 'line-break') {
                $t = "\n";
            } else {
                $sn = (string)$c->getAttributeNS(LP_CDOC_NS_TEXT, 'style-name');
                if ($name === 'span' && isset($styles[$sn])) {
                    $f |= $styles[$sn];
                }
                lp_cdoc_odt_runs($c, $styles, $f, $runs);
                continue;
            }
        } else {
            continue;
        }
        if ($t !== null && $t !== '') {
            $k = count($runs);
            if ($k > 0 && $runs[$k - 1][1] === $f) {
                $runs[$k - 1][0] .= $t;
            } else {
                $runs[] = [$t, $f];
            }
        }
    }
}

function lp_cdoc_odt_container(DOMNode $n, array $styles, array &$blocks, bool $inList): void
{
    foreach ($n->childNodes as $c) {
        if ($c->nodeType !== XML_ELEMENT_NODE) {
            continue;
        }
        $name = $c->localName;
        if ($name === 'h' || $name === 'p') {
            $sn = (string)$c->getAttributeNS(LP_CDOC_NS_TEXT, 'style-name');
            $inherit = $styles[$sn] ?? 0;
            $runs = [];
            lp_cdoc_odt_runs($c, $styles, $inherit, $runs);
            if ($name === 'h') {
                $lvl = (int)$c->getAttributeNS(LP_CDOC_NS_TEXT, 'outline-level');
                $blocks[] = ['t' => 'h', 'l' => max(1, min(3, $lvl > 0 ? $lvl : 1)), 'r' => $runs];
            } else {
                $blocks[] = ['t' => $inList ? 'li' : 'p', 'l' => 0, 'r' => $runs];
            }
        } elseif ($name === 'list' || $name === 'list-item' || $name === 'list-header') {
            lp_cdoc_odt_container($c, $styles, $blocks, true);
        } elseif ($name === 'table') {
            foreach ($c->getElementsByTagNameNS(LP_CDOC_NS_TABLE, 'table-row') as $tr) {
                $row = [];
                foreach ($tr->childNodes as $tc) {
                    if ($tc->nodeType !== XML_ELEMENT_NODE || $tc->localName !== 'table-cell') {
                        continue;
                    }
                    foreach ($tc->childNodes as $p) {
                        if ($p->nodeType === XML_ELEMENT_NODE && ($p->localName === 'p' || $p->localName === 'h')) {
                            lp_cdoc_odt_runs($p, $styles, 0, $row);
                            $row[] = [' ', 0];
                        }
                    }
                    $row[] = ["\t", 0];
                }
                if ($row) {
                    $blocks[] = ['t' => 'p', 'l' => 0, 'r' => $row];
                }
            }
        } else {
            lp_cdoc_odt_container($c, $styles, $blocks, $inList);
        }
    }
}

function lp_cdoc_blocks_from_odt(string $path): ?array
{
    $xml = lp_cdoc_zip_read($path, 'content.xml');
    if ($xml === null) {
        return null;
    }
    $d = lp_cdoc_xml($xml);
    if (!$d) {
        return null;
    }
    $styles = [];
    foreach ($d->getElementsByTagNameNS(LP_CDOC_NS_STYLE, 'style') as $s) {
        $name = (string)$s->getAttributeNS(LP_CDOC_NS_STYLE, 'name');
        $flags = 0;
        foreach ($s->childNodes as $tp) {
            if ($tp->nodeType === XML_ELEMENT_NODE && $tp->localName === 'text-properties') {
                if ($tp->getAttributeNS(LP_CDOC_NS_FO, 'font-weight') === 'bold') {
                    $flags |= 1;
                }
                if ($tp->getAttributeNS(LP_CDOC_NS_FO, 'font-style') === 'italic') {
                    $flags |= 2;
                }
            }
        }
        if ($name !== '') {
            $styles[$name] = $flags;
        }
    }
    $text = $d->getElementsByTagNameNS(LP_CDOC_NS_OFFICE, 'text')->item(0);
    if (!$text) {
        return null;
    }
    $blocks = [];
    lp_cdoc_odt_container($text, $styles, $blocks, false);
    return $blocks;
}

/* ------------------------------------------------------------------ */
/* Escritores                                                          */
/* ------------------------------------------------------------------ */

function lp_cdoc_write_txt(array $blocks, bool $spaced): string
{
    $out = [];
    foreach ($blocks as $b) {
        $s = lp_cdoc_plain($b['r']);
        if ($b['t'] === 'li' && $s !== '') {
            $s = '• ' . $s;
        }
        $out[] = $s;
        if ($spaced && $s !== '') {
            $out[] = '';
        }
    }
    return rtrim(implode("\n", $out), "\n") . "\n";
}

function lp_cdoc_runs_html(array $runs, bool $allowBold = true): string
{
    $h = '';
    foreach ($runs as $r) {
        $t = htmlspecialchars((string)$r[0], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $t = str_replace(["\n", "\t"], ['<br>', '&emsp;'], $t);
        if ($allowBold && ($r[1] & 1)) {
            $t = '<strong>' . $t . '</strong>';
        }
        if ($r[1] & 2) {
            $t = '<em>' . $t . '</em>';
        }
        $h .= $t;
    }
    return $h;
}

function lp_cdoc_write_html(array $blocks, string $title): string
{
    $h = '<!DOCTYPE html>' . "\n" . '<html lang="es"><head><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>' . htmlspecialchars($title, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</title>'
        . '<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:780px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#1a1d23}h1,h2,h3{line-height:1.25}</style>'
        . '</head><body>' . "\n";
    $inList = false;
    foreach ($blocks as $b) {
        $isLi = $b['t'] === 'li';
        if ($inList && !$isLi) {
            $h .= "</ul>\n";
            $inList = false;
        }
        if (lp_cdoc_plain($b['r']) === '') {
            continue;
        }
        if ($isLi) {
            if (!$inList) {
                $h .= "<ul>\n";
                $inList = true;
            }
            $h .= '<li>' . lp_cdoc_runs_html($b['r']) . "</li>\n";
        } elseif ($b['t'] === 'h') {
            $l = max(1, min(3, (int)$b['l']));
            $h .= '<h' . $l . '>' . lp_cdoc_runs_html($b['r'], false) . '</h' . $l . ">\n";
        } else {
            $h .= '<p>' . lp_cdoc_runs_html($b['r']) . "</p>\n";
        }
    }
    if ($inList) {
        $h .= "</ul>\n";
    }
    return $h . '</body></html>' . "\n";
}

/** Divide un texto en trozos de texto / "\n" / "\t" para emitirlos como nodos distintos. */
function lp_cdoc_split_ctl(string $text): array
{
    return preg_split('/(\n|\t)/', $text, -1, PREG_SPLIT_DELIM_CAPTURE | PREG_SPLIT_NO_EMPTY) ?: [];
}

function lp_cdoc_docx_run_xml(array $r): string
{
    $rpr = '';
    if ($r[1] & 1) {
        $rpr .= '<w:b/>';
    }
    if ($r[1] & 2) {
        $rpr .= '<w:i/>';
    }
    $rpr = $rpr !== '' ? '<w:rPr>' . $rpr . '</w:rPr>' : '';
    $x = '';
    foreach (lp_cdoc_split_ctl((string)$r[0]) as $piece) {
        if ($piece === "\n") {
            $x .= '<w:r>' . $rpr . '<w:br/></w:r>';
        } elseif ($piece === "\t") {
            $x .= '<w:r>' . $rpr . '<w:tab/></w:r>';
        } else {
            $x .= '<w:r>' . $rpr . '<w:t xml:space="preserve">' . lp_cdoc_xml_esc($piece) . '</w:t></w:r>';
        }
    }
    return $x;
}

function lp_cdoc_write_docx(array $blocks, string $out): bool
{
    $body = '';
    foreach ($blocks as $b) {
        $ppr = '';
        $pre = '';
        if ($b['t'] === 'h') {
            $ppr = '<w:pPr><w:pStyle w:val="Heading' . max(1, min(3, (int)$b['l'])) . '"/></w:pPr>';
        } elseif ($b['t'] === 'li') {
            $ppr = '<w:pPr><w:pStyle w:val="ListParagraph"/></w:pPr>';
            $pre = '<w:r><w:t xml:space="preserve">• </w:t></w:r>';
        }
        $runs = '';
        foreach ($b['r'] as $r) {
            $runs .= lp_cdoc_docx_run_xml($r);
        }
        $body .= '<w:p>' . $ppr . $pre . $runs . '</w:p>';
    }
    $w = 'xmlns:w="' . LP_CDOC_NS_W . '"';
    $head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' . "\n";
    $document = $head . '<w:document ' . $w . '><w:body>' . $body
        . '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
        . '</w:body></w:document>';
    $hs = function (int $n, int $size, int $before) {
        return '<w:style w:type="paragraph" w:styleId="Heading' . $n . '"><w:name w:val="heading ' . $n . '"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
            . '<w:pPr><w:keepNext/><w:spacing w:before="' . $before . '" w:after="120"/><w:outlineLvl w:val="' . ($n - 1) . '"/></w:pPr>'
            . '<w:rPr><w:b/><w:sz w:val="' . $size . '"/></w:rPr></w:style>';
    };
    $styles = $head . '<w:styles ' . $w . '><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>'
        . '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
        . '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
        . $hs(1, 36, 360) . $hs(2, 30, 280) . $hs(3, 26, 200)
        . '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:style>'
        . '</w:styles>';
    $types = $head . '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        . '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        . '<Default Extension="xml" ContentType="application/xml"/>'
        . '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        . '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        . '</Types>';
    $rels = $head . '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        . '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
    $docRels = $head . '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        . '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
    return lp_cdoc_zip_write($out, [
        '[Content_Types].xml' => $types,
        '_rels/.rels' => $rels,
        'word/document.xml' => $document,
        'word/styles.xml' => $styles,
        'word/_rels/document.xml.rels' => $docRels,
    ], null);
}

function lp_cdoc_odt_text_xml(string $text): string
{
    $x = '';
    foreach (lp_cdoc_split_ctl($text) as $piece) {
        if ($piece === "\n") {
            $x .= '<text:line-break/>';
        } elseif ($piece === "\t") {
            $x .= '<text:tab/>';
        } else {
            $e = lp_cdoc_xml_esc($piece);
            $e = preg_replace_callback('/ {2,}/', function ($m) {
                return ' <text:s text:c="' . (strlen($m[0]) - 1) . '"/>';
            }, $e);
            $x .= $e === null ? '' : $e;
        }
    }
    return $x;
}

function lp_cdoc_write_odt(array $blocks, string $out): bool
{
    $body = '';
    foreach ($blocks as $b) {
        $inner = '';
        foreach ($b['r'] as $r) {
            $t = lp_cdoc_odt_text_xml((string)$r[0]);
            if ($t === '') {
                continue;
            }
            $st = ($r[1] & 1 ? 'B' : '') . ($r[1] & 2 ? 'I' : '');
            $inner .= $st !== '' ? '<text:span text:style-name="' . $st . '">' . $t . '</text:span>' : $t;
        }
        if ($b['t'] === 'h') {
            $l = max(1, min(3, (int)$b['l']));
            $body .= '<text:h text:style-name="Heading_20_' . $l . '" text:outline-level="' . $l . '">' . $inner . '</text:h>';
        } elseif ($b['t'] === 'li') {
            $body .= '<text:p>• ' . $inner . '</text:p>';
        } else {
            $body .= '<text:p>' . $inner . '</text:p>';
        }
    }
    $head = '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
    $ns = 'xmlns:office="' . LP_CDOC_NS_OFFICE . '" xmlns:text="' . LP_CDOC_NS_TEXT . '" xmlns:style="' . LP_CDOC_NS_STYLE . '" xmlns:fo="' . LP_CDOC_NS_FO . '"';
    $content = $head . '<office:document-content ' . $ns . ' office:version="1.2"><office:automatic-styles>'
        . '<style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>'
        . '<style:style style:name="I" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>'
        . '<style:style style:name="BI" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic"/></style:style>'
        . '</office:automatic-styles><office:body><office:text>' . $body . '</office:text></office:body></office:document-content>';
    $hs = function (int $n, string $size) {
        return '<style:style style:name="Heading_20_' . $n . '" style:display-name="Heading ' . $n . '" style:family="paragraph">'
            . '<style:paragraph-properties fo:margin-top="0.4cm" fo:margin-bottom="0.2cm" fo:keep-with-next="always"/>'
            . '<style:text-properties fo:font-size="' . $size . '" fo:font-weight="bold"/></style:style>';
    };
    $styles = $head . '<office:document-styles ' . $ns . ' office:version="1.2"><office:styles>'
        . $hs(1, '18pt') . $hs(2, '15pt') . $hs(3, '13pt')
        . '</office:styles></office:document-styles>';
    $manifest = $head . '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">'
        . '<manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.text"/>'
        . '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
        . '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>'
        . '</manifest:manifest>';
    return lp_cdoc_zip_write($out, [
        'content.xml' => $content,
        'styles.xml' => $styles,
        'META-INF/manifest.xml' => $manifest,
    ], 'application/vnd.oasis.opendocument.text');
}

function lp_cdoc_zip_write(string $out, array $files, ?string $mimetype): bool
{
    if (!class_exists('ZipArchive')) {
        return false;
    }
    $z = new ZipArchive();
    if ($z->open($out, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        return false;
    }
    if ($mimetype !== null) {
        // ODF exige que "mimetype" sea la primera entrada y vaya sin comprimir
        $z->addFromString('mimetype', $mimetype);
        if (method_exists($z, 'setCompressionName')) {
            $z->setCompressionName('mimetype', ZipArchive::CM_STORE);
        }
    }
    foreach ($files as $name => $content) {
        $z->addFromString((string)$name, (string)$content);
    }
    return $z->close();
}

/* ------------------------------------------------------------------ */
/* PDF (escritor propio: texto con Helvetica estándar, sin dependencias) */
/* ------------------------------------------------------------------ */

/** Anchos de Helvetica (1/1000 em) para ASCII 32..126. */
function lp_cpdf_widths(): array
{
    return [
        278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
        278, 278, 584, 584, 584, 556, 1015,
        667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
        278, 278, 278, 469, 556, 333,
        556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
        334, 260, 334, 584,
    ];
}

function lp_cpdf_text_width(string $s, float $size, bool $bold): float
{
    static $w = null;
    if ($w === null) {
        $w = lp_cpdf_widths();
    }
    $sum = 0;
    $n = strlen($s);
    for ($i = 0; $i < $n; $i++) {
        $c = ord($s[$i]);
        if ($c >= 32 && $c <= 126) {
            $sum += $w[$c - 32];
        } elseif ($c >= 0xC0 && $c <= 0xDF) {
            $sum += 667; // mayúsculas acentuadas
        } elseif ($c === 0x97) {
            $sum += 1000;
        } else {
            $sum += 556;
        }
    }
    return $sum / 1000 * $size * ($bold ? 1.06 : 1.0);
}

function lp_cpdf_cp1252(string $s): string
{
    $r = null;
    if (function_exists('mb_convert_encoding')) {
        $r = @mb_convert_encoding($s, 'Windows-1252', 'UTF-8');
    } elseif (function_exists('iconv')) {
        $r = @iconv('UTF-8', 'CP1252//TRANSLIT//IGNORE', $s);
    }
    if (!is_string($r)) {
        $r = (string)preg_replace('/[^\x20-\x7E]/', '?', $s);
    }
    return (string)preg_replace('/[\x00-\x08\x0B-\x1F\x7F]/', '', $r);
}

function lp_cpdf_esc(string $s): string
{
    return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $s);
}

function lp_cpdf_n(float $x): string
{
    return number_format($x, 2, '.', '');
}

function lp_cpdf_stream(string $dict, string $data, bool $compress): string
{
    if ($compress && function_exists('gzcompress')) {
        $z = gzcompress($data, 6);
        if ($z !== false) {
            $data = $z;
            $dict .= ' /Filter /FlateDecode';
        }
    }
    return '<< ' . $dict . ' /Length ' . strlen($data) . " >>\nstream\n" . $data . "\nendstream";
}

function lp_cpdf_assemble(array $objs): string
{
    $out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    $off = [];
    foreach ($objs as $id => $body) {
        $off[$id] = strlen($out);
        $out .= $id . " 0 obj\n" . $body . "\nendobj\n";
    }
    $xref = strlen($out);
    $n = count($objs) + 1;
    $out .= "xref\n0 " . $n . "\n0000000000 65535 f \n";
    for ($i = 1; $i < $n; $i++) {
        $out .= sprintf('%010d 00000 n ', $off[$i]) . "\n";
    }
    return $out . "trailer\n<< /Size " . $n . " /Root 1 0 R >>\nstartxref\n" . $xref . "\n%%EOF\n";
}

/** Un PDF de una página con un JPEG ajustado y centrado. */
function lp_cpdf_from_jpeg(string $jpeg, int $w, int $h): string
{
    $land = $w > $h;
    $pw = $land ? 841.89 : 595.28;
    $ph = $land ? 595.28 : 841.89;
    $m = 28.0;
    $scale = min(($pw - 2 * $m) / max(1, $w), ($ph - 2 * $m) / max(1, $h));
    $dw = $w * $scale;
    $dh = $h * $scale;
    $x = ($pw - $dw) / 2;
    $y = ($ph - $dh) / 2;
    $content = 'q ' . lp_cpdf_n($dw) . ' 0 0 ' . lp_cpdf_n($dh) . ' ' . lp_cpdf_n($x) . ' ' . lp_cpdf_n($y) . ' cm /Im0 Do Q';
    $objs = [];
    $objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    $objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
    $objs[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' . lp_cpdf_n($pw) . ' ' . lp_cpdf_n($ph) . '] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>';
    $objs[4] = lp_cpdf_stream('', $content, true);
    $objs[5] = lp_cpdf_stream('/Type /XObject /Subtype /Image /Width ' . $w . ' /Height ' . $h . ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', $jpeg, false);
    return lp_cpdf_assemble($objs);
}

/** Maqueta bloques como texto en A4 con Helvetica (negrita/cursiva/títulos/listas). */
function lp_cpdf_from_blocks(array $blocks): string
{
    $pageW = 595.28;
    $pageH = 841.89;
    $m = 56.0;
    $pages = [];
    $cur = '';
    $y = $pageH - $m;
    $newPage = function () use (&$pages, &$cur, &$y, $pageH, $m) {
        if ($cur !== '') {
            $pages[] = $cur;
        }
        $cur = '';
        $y = $pageH - $m;
    };
    foreach ($blocks as $b) {
        $isH = $b['t'] === 'h';
        $isLi = $b['t'] === 'li';
        $size = 11.0;
        if ($isH) {
            $size = [1 => 20.0, 2 => 16.0, 3 => 13.0][max(1, min(3, (int)$b['l']))];
        }
        $lead = $size * 1.35;
        $indent = $isLi ? 16.0 : 0.0;
        $maxW = $pageW - 2 * $m - $indent;
        // Tokens: [palabra CP1252, fuente 1..4] o "\n"
        $tokens = [];
        if ($isLi) {
            $tokens[] = ["\x95", 1];
        }
        foreach ($b['r'] as $r) {
            $font = 1 + (($r[1] & 1) || $isH ? 1 : 0) + (($r[1] & 2) ? 2 : 0);
            foreach (lp_cdoc_split_ctl((string)$r[0]) as $piece) {
                if ($piece === "\n") {
                    $tokens[] = ["\n", $font];
                    continue;
                }
                $piece = str_replace("\t", '    ', $piece);
                foreach (preg_split('/ +/', $piece, -1, PREG_SPLIT_NO_EMPTY) ?: [] as $word) {
                    $tokens[] = [lp_cpdf_cp1252($word), $font];
                }
            }
        }
        // Reparto en líneas
        $lines = [];
        $line = [];
        $lineW = 0.0;
        $sp = lp_cpdf_text_width(' ', $size, false);
        foreach ($tokens as $tk) {
            if ($tk[0] === "\n") {
                $lines[] = $line;
                $line = [];
                $lineW = 0.0;
                continue;
            }
            $bold = $tk[1] === 2 || $tk[1] === 4;
            $word = $tk[0];
            $ww = lp_cpdf_text_width($word, $size, $bold);
            while ($ww > $maxW && strlen($word) > 1) { // palabra más larga que la línea: se trocea
                $cut = strlen($word);
                while ($cut > 1 && lp_cpdf_text_width(substr($word, 0, $cut), $size, $bold) > $maxW) {
                    $cut--;
                }
                if ($line) {
                    $lines[] = $line;
                    $line = [];
                    $lineW = 0.0;
                }
                $lines[] = [[substr($word, 0, $cut), $tk[1], 0.0]];
                $word = substr($word, $cut);
                $ww = lp_cpdf_text_width($word, $size, $bold);
            }
            $add = ($line ? $sp : 0.0) + $ww;
            if ($line && $lineW + $add > $maxW) {
                $lines[] = $line;
                $line = [];
                $lineW = 0.0;
                $add = $ww;
            }
            $line[] = [$word, $tk[1], $line ? $sp : 0.0];
            $lineW += $add;
        }
        $lines[] = $line;
        if ($isH) {
            $y -= $size * 0.6;
        }
        foreach ($lines as $ln) {
            $y -= $lead;
            if ($y < $m) {
                $newPage();
                $y -= $lead;
            }
            $x = $m + $indent;
            foreach ($ln as $seg) {
                $x += $seg[2];
                $content = 'BT /F' . $seg[1] . ' ' . lp_cpdf_n($size) . ' Tf 1 0 0 1 ' . lp_cpdf_n($x) . ' ' . lp_cpdf_n($y) . ' Tm (' . lp_cpdf_esc($seg[0]) . ") Tj ET\n";
                $cur .= $content;
                $x += lp_cpdf_text_width($seg[0], $size, $seg[1] === 2 || $seg[1] === 4);
            }
        }
        $y -= $isH ? $size * 0.3 : $size * 0.45;
    }
    if ($cur !== '' || !$pages) {
        $pages[] = $cur;
    }
    $objs = [];
    $objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    $kids = [];
    $np = count($pages);
    for ($i = 0; $i < $np; $i++) {
        $kids[] = (7 + 2 * $i) . ' 0 R';
    }
    $objs[2] = '<< /Type /Pages /Kids [' . implode(' ', $kids) . '] /Count ' . $np . ' >>';
    $objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    $objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    $objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>';
    $objs[6] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-BoldOblique /Encoding /WinAnsiEncoding >>';
    foreach ($pages as $i => $content) {
        $pid = 7 + 2 * $i;
        $objs[$pid] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' . lp_cpdf_n($pageW) . ' ' . lp_cpdf_n($pageH) . '] '
            . '/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ' . ($pid + 1) . ' 0 R >>';
        $objs[$pid + 1] = lp_cpdf_stream('', $content, true);
    }
    return lp_cpdf_assemble($objs);
}

/* ------------------------------------------------------------------ */
/* Punto de entrada                                                    */
/* ------------------------------------------------------------------ */

/**
 * @param string $srcKind txt|html|docx|odt|pdftext
 * @param string $to      txt|html|docx|odt|pdf
 * @return array{ok:bool,error?:string,note?:string}
 */
function lp_cdoc_convert(string $src, string $srcKind, string $out, string $to, string $title): array
{
    switch ($srcKind) {
        case 'txt':
            $blocks = lp_cdoc_blocks_from_txt(lp_cdoc_read_text($src));
            break;
        case 'pdftext':
            $blocks = lp_cdoc_blocks_from_pdftext(lp_cdoc_read_text($src));
            break;
        case 'html':
            $blocks = lp_cdoc_blocks_from_html(lp_cdoc_read_text($src));
            if ($blocks === null) {
                return ['ok' => false, 'error' => 'El servidor no tiene la extensión DOM de PHP, necesaria para leer HTML.'];
            }
            break;
        case 'docx':
        case 'odt':
            if (!class_exists('ZipArchive') || !class_exists('DOMDocument')) {
                return ['ok' => false, 'error' => 'El servidor no tiene las extensiones ZIP/DOM de PHP, necesarias para leer ' . strtoupper($srcKind) . '.'];
            }
            $blocks = $srcKind === 'docx' ? lp_cdoc_blocks_from_docx($src) : lp_cdoc_blocks_from_odt($src);
            if ($blocks === null) {
                return ['ok' => false, 'error' => 'No se pudo leer el documento (¿está dañado o protegido con contraseña?).'];
            }
            break;
        default:
            return ['ok' => false, 'error' => 'Formato de origen no soportado.'];
    }
    if (lp_cdoc_char_count($blocks) > LP_CDOC_MAX_CHARS) {
        return ['ok' => false, 'error' => 'El documento es demasiado largo para convertirlo en el servidor.'];
    }
    $spaced = $srcKind !== 'txt';
    $ok = false;
    $note = '';
    switch ($to) {
        case 'txt':
            $data = lp_cdoc_write_txt($blocks, $spaced);
            $ok = @file_put_contents($out, $data) === strlen($data);
            break;
        case 'html':
            $data = lp_cdoc_write_html($blocks, $title);
            $ok = @file_put_contents($out, $data) === strlen($data);
            break;
        case 'docx':
            if (!class_exists('ZipArchive')) {
                return ['ok' => false, 'error' => 'El servidor no tiene la extensión ZIP de PHP, necesaria para crear DOCX.'];
            }
            $ok = lp_cdoc_write_docx($blocks, $out);
            break;
        case 'odt':
            if (!class_exists('ZipArchive')) {
                return ['ok' => false, 'error' => 'El servidor no tiene la extensión ZIP de PHP, necesaria para crear ODT.'];
            }
            $ok = lp_cdoc_write_odt($blocks, $out);
            break;
        case 'pdf':
            $data = lp_cpdf_from_blocks($blocks);
            $ok = @file_put_contents($out, $data) === strlen($data);
            $note = 'pdf_basic';
            break;
        default:
            return ['ok' => false, 'error' => 'Formato de destino no soportado.'];
    }
    if (!$ok || !is_file($out) || filesize($out) <= 0) {
        @unlink($out);
        return ['ok' => false, 'error' => 'No se pudo crear el documento convertido.'];
    }
    $res = ['ok' => true];
    if ($note !== '') {
        $res['note'] = $note;
    }
    return $res;
}
