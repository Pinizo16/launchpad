/**
 * Launchpad — Markdown seguro para las respuestas de las IAs.
 * Sin dependencias y sin DOM: todo el texto se escapa y solo se emiten etiquetas de una lista cerrada.
 * Se expone como window.LPMarkdown en el navegador y como módulo CommonJS en Node (tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPMarkdown = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function unesc(s) {
    return String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function safeUrl(u) {
    u = String(u || '').trim();
    if (!u || u.length > 2048) return null;
    if (/^https?:\/\//i.test(u)) {
      try { return new URL(u).href; } catch (_) { return null; }
    }
    if (/^mailto:[^\s<>"]+$/i.test(u)) return u;
    return null;
  }

  /* ---------------- Resaltado de código (ligero) ---------------- */
  const KEYWORDS = new Set((
    'abstract as async await break case catch class const continue def default defer del do elif else enum except export extends false ' +
    'final finally fn for from func function go goto if implements import in interface is lambda let match new nil none null of package pass ' +
    'private protected pub public raise return self static struct super switch this throw throws true try type typeof undefined use var ' +
    'void while with yield select insert update delete create table where join group order by limit values into set and or not'
  ).split(' '));
  KEYWORDS.add('None'); KEYWORDS.add('True'); KEYWORDS.add('False');
  const HL_LANGS = /^(js|javascript|jsx|ts|typescript|tsx|json|py|python|java|c|cpp|c\+\+|cs|csharp|go|rust|rs|php|rb|ruby|sh|bash|shell|zsh|sql|css|scss|kotlin|swift|yaml|yml|toml|lua|r|dart|ps1|powershell)$/;
  const HASH_LANGS = /^(py|python|sh|bash|shell|zsh|yaml|yml|rb|ruby|toml|r|ps1|powershell)$/;

  function highlight(code, lang) {
    lang = String(lang || '').toLowerCase();
    if (!HL_LANGS.test(lang)) return esc(code);
    const hash = HASH_LANGS.test(lang);
    const sql = lang === 'sql';
    const cm = (hash ? '#[^\\n]*|' : '') + (sql ? '--[^\\n]*|' : '') + (hash ? '' : '\\/\\/[^\\n]*|') + '\\/\\*[\\s\\S]*?\\*\\/';
    const re = new RegExp('(' + cm + ')|("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b)|([A-Za-z_$][\\w$]*)', 'g');
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      last = m.index + m[0].length;
      const t = esc(m[0]);
      if (m[1] !== undefined) out += '<span class="tok-c">' + t + '</span>';
      else if (m[2] !== undefined) out += '<span class="tok-s">' + t + '</span>';
      else if (m[3] !== undefined) out += '<span class="tok-n">' + t + '</span>';
      else if (KEYWORDS.has(sql ? m[4].toLowerCase() : m[4])) out += '<span class="tok-k">' + t + '</span>';
      else out += t;
    }
    return out + esc(code.slice(last));
  }

  /* ---------------- Inline ---------------- */
  function emphasis(s) {
    return s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__([^_\n]+?)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
      .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?!\w)/g, '$1<em>$2</em>');
  }

  function inline(src) {
    const codes = [];
    const stash = [];
    const keep = function (html) { return '\u0001' + (stash.push(html) - 1) + '\u0001'; };
    const anchor = function (u, label) {
      return keep('<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer nofollow">' + label + '</a>');
    };
    let s = String(src).replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (_, __, c) {
      codes.push(c.replace(/^ (.*) $/, '$1'));
      return '\u0000' + (codes.length - 1) + '\u0000';
    });
    s = esc(s);
    // Imágenes: no se cargan (evita rastreo); se muestran como enlace
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (m, alt, url) {
      const u = safeUrl(unesc(url));
      return u ? anchor(u, alt || esc(u)) : m;
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (m, txt, url) {
      const u = safeUrl(unesc(url));
      return u ? anchor(u, emphasis(txt)) : m;
    });
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, function (m, pre, url) {
      const u = safeUrl(unesc(url));
      return u ? pre + anchor(u, url) : m;
    });
    s = emphasis(s);
    s = s.replace(/\u0001(\d+)\u0001/g, function (_, i) { return stash[+i]; });
    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return '<code>' + esc(codes[+i]) + '</code>'; });
  }

  /* ---------------- Bloques ---------------- */
  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const BLOCK_START = /^\s{0,3}(#{1,6}\s|>|`{3,}|~{3,}|([-*_])(\s*\2){2,}\s*$)/;

  function indentOf(line) { return line.match(/^\s*/)[0].replace(/\t/g, '    ').length; }

  function splitRow(line) {
    let t = line.trim();
    if (t[0] === '|') t = t.slice(1);
    if (t[t.length - 1] === '|' && t[t.length - 2] !== '\\') t = t.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let k = 0; k < t.length; k++) {
      if (t[k] === '\\' && t[k + 1] === '|') { cur += '|'; k++; }
      else if (t[k] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += t[k];
    }
    cells.push(cur.trim());
    return cells;
  }

  /* ---------- contenido visual (```visual): HTML+CSS simple en un iframe sin scripts ----------
     La IA puede dibujar gráficos, tablas o tarjetas. El HTML se limpia (sin scripts, formularios, recursos externos ni
     eventos), se aísla en un iframe sandbox sin allow-scripts, con una CSP que prohíbe todo salvo estilos en línea e imágenes
     data:, y solo ve las variables de color --v-* (gris/negro/blanco que cambian con el tema). */
  function visualBlock(code) {
    return '<div class="ai-visual" data-src="' + esc(code) + '"><span class="ai-visual-ph">…</span></div>';
  }
  function cleanVisual(html) {
    return String(html || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\s*(script|iframe|object|embed|link|meta|base|form|input|button|textarea|select|audio|video|source|frame|frameset)\b[\s\S]*?(<\/\s*\1\s*>|$)/gi, '')
      .replace(/<\s*(script|iframe|object|embed|link|meta|base|form|input|button|textarea|select|audio|video|source|frame|frameset)\b[^>]*>/gi, '')
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src|xlink:href|action|formaction)\s*=\s*("\s*(?!#|data:image\/)[^"]*"|'\s*(?!#|data:image\/)[^']*')/gi, '')
      .replace(/@import[^;]*;?/gi, '')
      .replace(/url\(\s*(['"]?)\s*(?!data:image\/|#)[^)]*\)/gi, 'none')
      .replace(/expression\s*\(/gi, '(');
  }
  function themeVars() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    return ':root{--v-bg:' + g('--bg', '#fff') + ';--v-card:' + g('--bg-card', g('--bg-elevated', '#f4f4f5')) + ';--v-line:' + g('--border', '#d4d4d8') +
      ';--v-muted:' + g('--text-muted', '#71717a') + ';--v-fg:' + g('--text', '#18181b') + ';--v-accent:' + g('--accent', '#3e63dd') + ';}';
  }
  function hydrateVisual(el) {
    const src = el.getAttribute('data-src') || '';
    const sig = src + '|' + document.documentElement.dataset.theme;
    if (el._sig === sig) return;
    el._sig = sig;
    let f = el.querySelector('iframe');
    if (!f) {
      el.textContent = '';
      f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-same-origin'); // sin allow-scripts: no se ejecuta nada; same-origin solo para medir el alto
      f.setAttribute('referrerpolicy', 'no-referrer'); f.setAttribute('loading', 'lazy'); f.setAttribute('title', 'visual');
      f.addEventListener('load', () => {
        try { const d = f.contentDocument; if (d && d.documentElement) f.style.height = Math.min(900, Math.max(40, d.documentElement.scrollHeight + 2)) + 'px'; } catch (_) { /* noop */ }
      });
      el.append(f);
    }
    f.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">' +
      '<style>' + themeVars() + 'html,body{margin:0;background:transparent}body{padding:2px;font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--v-fg)}' +
      '*{box-sizing:border-box}table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--v-line);padding:6px 10px;text-align:left}th{background:var(--v-card)}svg{max-width:100%;height:auto}</style></head><body>' +
      cleanVisual(src) + '</body></html>';
  }
  let visualTimer = 0;
  function hydrateAllVisuals() {
    visualTimer = 0;
    document.querySelectorAll('.ai-visual').forEach(hydrateVisual);
  }
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    // Autónomo: funciona en el chat completo y en el rápido; el retardo evita redibujar el iframe en cada trozo del streaming
    const schedule = () => { if (!visualTimer) visualTimer = setTimeout(hydrateAllVisuals, 180); };
    const start = () => {
      new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-src', 'data-theme'] });
      schedule();
    };
    if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
  }

  function codeBlock(code, lang, opts) {
    if (String(lang || '').toLowerCase() === 'visual') return visualBlock(code);
    const label = lang ? esc(lang) : 'code';
    const copy = esc((opts && opts.copyLabel) || 'Copiar');
    return '<div class="ai-code"><div class="ai-code-head"><span class="ai-code-lang">' + label + '</span>' +
      '<button type="button" class="ai-code-copy" data-act="copy-code" title="' + copy + '" aria-label="' + copy + '">' +
      '<span class="material-symbols-outlined" aria-hidden="true">content_copy</span><span class="ai-code-copy-txt">' + copy + '</span></button></div>' +
      '<pre><code>' + highlight(code, lang) + '</code></pre></div>';
  }

  function renderList(lines, start, opts) {
    const first = ITEM.exec(lines[start]);
    const base = indentOf(lines[start]);
    const ordered = /\d/.test(first[2]);
    const startNum = ordered ? parseInt(first[2], 10) : 1;
    const items = [];
    let i = start;
    while (i < lines.length) {
      const m = ITEM.exec(lines[i]);
      if (!m || indentOf(lines[i]) >= base + 2 || indentOf(lines[i]) < base - 1 || (/\d/.test(m[2]) !== ordered)) break;
      const content = [m[3]];
      const markerW = indentOf(lines[i]) + m[2].length + 1;
      i++;
      while (i < lines.length) {
        const ln = lines[i];
        if (/^\s*$/.test(ln)) {
          let j = i + 1;
          while (j < lines.length && /^\s*$/.test(lines[j])) j++;
          if (j < lines.length && indentOf(lines[j]) >= base + 2) {
            for (let k = i; k < j; k++) content.push('');
            i = j;
            continue;
          }
          break;
        }
        const ind = indentOf(ln);
        if (ind >= base + 2) {
          const cut = Math.min(ind, markerW);
          content.push(ln.replace(/\t/g, '    ').slice(cut));
          i++;
        } else if (!ITEM.test(ln) && !BLOCK_START.test(ln) && content[content.length - 1] !== '') {
          content.push(ln.trim()); // continuación perezosa
          i++;
        } else break;
      }
      items.push(content.join('\n'));
      // blancos entre elementos
      let j = i;
      while (j < lines.length && /^\s*$/.test(lines[j])) j++;
      if (j < lines.length && j > i) {
        const mm = ITEM.exec(lines[j]);
        if (mm && indentOf(lines[j]) < base + 2 && indentOf(lines[j]) >= base - 1 && (/\d/.test(mm[2]) === ordered)) i = j;
      }
    }
    const tag = ordered ? 'ol' : 'ul';
    const startAttr = ordered && startNum !== 1 ? ' start="' + startNum + '"' : '';
    const html = items.map(function (txt) {
      let task = '';
      const tm = /^\[( |x|X)\]\s+/.exec(txt);
      if (tm) {
        task = '<input type="checkbox" disabled' + (tm[1] === ' ' ? '' : ' checked') + '> ';
        txt = txt.slice(tm[0].length);
      }
      let inner = render(txt, opts);
      if (inner.indexOf('<p>') === 0 && (inner.match(/<p>/g) || []).length === 1) {
        const end = inner.indexOf('</p>');
        inner = inner.slice(3, end) + inner.slice(end + 4).replace(/^\n/, '');
      }
      return '<li' + (tm ? ' class="ai-task"' : '') + '>' + task + inner + '</li>';
    }).join('');
    return { html: '<' + tag + startAttr + '>' + html + '</' + tag + '>', next: i };
  }

  function render(src, opts) {
    const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m = FENCE.exec(line);
      if (m) {
        const ch = m[1][0];
        const len = m[1].length;
        const closeRe = new RegExp('^\\s{0,3}' + (ch === '`' ? '`' : '~') + '{' + len + ',}\\s*$');
        const buf = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push(codeBlock(buf.join('\n'), m[2], opts));
        continue;
      }
      if (/^\s*$/.test(line)) { i++; continue; }
      m = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
      if (m) { out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); i++; continue; }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s{0,3}>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
        out.push('<blockquote>' + render(buf.join('\n'), opts) + '</blockquote>');
        continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        const head = splitRow(line);
        const aligns = splitRow(lines[i + 1]).map(function (c) {
          return /^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : /^:-+$/.test(c) ? 'left' : '';
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 && !/^\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
        const cell = function (tag, c, k) {
          return '<' + tag + (aligns[k] ? ' class="ai-ta-' + aligns[k] + '"' : '') + '>' + inline(c) + '</' + tag + '>';
        };
        out.push('<div class="ai-table-wrap"><table><thead><tr>' + head.map(function (c, k) { return cell('th', c, k); }).join('') +
          '</tr></thead><tbody>' + rows.map(function (r) {
            return '<tr>' + head.map(function (_, k) { return cell('td', r[k] || '', k); }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>');
        continue;
      }
      if (ITEM.test(line)) {
        const r = renderList(lines, i, opts);
        out.push(r.html);
        i = r.next;
        continue;
      }
      // Párrafo
      const buf = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !BLOCK_START.test(lines[i]) && !ITEM.test(lines[i]) &&
        !(lines[i].indexOf('|') >= 0 && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) {
        buf.push(lines[i]); i++;
      }
      out.push('<p>' + buf.map(function (l, k) {
        const hard = / {2,}$/.test(l) && k < buf.length - 1;
        return inline(l.trim()) + (hard ? '<br>' : '');
      }).join('\n') + '</p>');
    }
    return out.join('\n');
  }

  /** Texto plano aproximado (para títulos, vistas previas). */
  function toPlain(src) {
    return String(src || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`~\[\]()!|-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  return { render: render, inline: inline, highlight: highlight, safeUrl: safeUrl, esc: esc, toPlain: toPlain };
});

/**
 * Formato en vivo del cuadro de escritura. Devuelve el mismo texto, carácter a carácter, envuelto en <span>:
 * así coincide con el <textarea> que lleva encima.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports.input = factory(module.exports);
  else root.LPInputMd = factory(root.LPMarkdown);
})(typeof self !== 'undefined' ? self : this, function (MD) {
  'use strict';
  const HAS = /(^|\n)[ \t]*(#{1,6} |[-*+] |\d+[.)] |> |```)|`[^`\n]+`|\*\*[^\n]+?\*\*|~~[^\n]+?~~|(^|[^\w*])[*_][^\s*_][^\n*_]*[*_](?![\w*])|\[[^\]\n]+\]\([^)\s]+\)/;
  const INLINE = /(`[^`]+`)|(\*\*)([^\n]+?)\*\*|(~~)([^\n]+?)~~|(^|[^\w*])([*_])([^\s*_](?:[^*_]*[^\s*_])?)\7(?![\w*])|(\[)([^\]]+)(\]\([^)\s]+\))/g;
  const mk = (s) => '<span class="mk">' + s + '</span>';
  function inline(s) {
    return s.replace(INLINE, (m, code, b, bt, st, stt, pre, i, it, lo, lt, lc) => {
      if (code) return mk('`') + '<span class="c">' + code.slice(1, -1) + '</span>' + mk('`');
      if (b) return mk('**') + '<span class="b">' + inline(bt) + '</span>' + mk('**');
      if (st) return mk('~~') + '<span class="s">' + inline(stt) + '</span>' + mk('~~');
      if (i) return pre + mk(i) + '<span class="i">' + it + '</span>' + mk(i);
      return mk(lo) + '<span class="a">' + lt + '</span>' + mk(lc);
    });
  }
  function paint(text) {
    let fence = false;
    return String(text).split('\n').map((raw) => {
      const line = MD.esc(raw);
      if (/^[ \t]*```/.test(raw)) { fence = !fence; return mk(line); }
      if (fence) return '<span class="c">' + line + '</span>';
      let m = /^([ \t]*)(#{1,6} )(.*)$/.exec(line);
      if (m) return m[1] + mk(m[2]) + '<span class="h">' + inline(m[3]) + '</span>';
      m = /^([ \t]*)([-*+] |\d+[.)] )(.*)$/.exec(line);
      if (m) return m[1] + '<span class="li">' + m[2] + '</span>' + inline(m[3]);
      m = /^([ \t]*&gt; )(.*)$/.exec(line);
      if (m) return mk(m[1]) + '<span class="q">' + inline(m[2]) + '</span>';
      return inline(line);
    }).join('\n') + '\u200b';
  }
  return { paint: paint, hasMarkdown: (s) => HAS.test(String(s || '')) };
});
