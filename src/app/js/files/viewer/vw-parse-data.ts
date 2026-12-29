/**
 * Launchpad — analizadores puros del visor, parte 2: texto y datos (sin DOM; tests/vw-parse-data.test.js).
 *   csv, ini, ics, vcf, eml, mbox, subs (srt/vtt/ass), playlist (m3u/pls/cue), rtf, ipynb, hex
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPViewParse = Object.assign(root.LPViewParse || {}, factory());
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad = (n, w?) => String(n).padStart(w || 2, '0');

  /* ---------------- CSV / TSV (RFC 4180) ---------------- */
  /** Detecta el separador por la primera línea con datos: el que más se repite fuera de comillas. */
  function csvDetect(sample) {
    const line = String(sample).split(/\r?\n/).find((l) => l.trim()) || '';
    let best = ',', bestN = 0;
    for (const d of [',', ';', '\t', '|']) {
      let n = 0, q = false;
      for (const c of line) { if (c === '"') q = !q; else if (c === d && !q) n++; }
      if (n > bestN) { best = d; bestN = n; }
    }
    return best;
  }
  /** → { rows: string[][], truncated } (máx. maxRows filas; máx. 1000 columnas por fila). */
  function csvParse(text, opts) {
    opts = opts || {};
    const d = opts.delimiter || csvDetect(text), maxRows = opts.maxRows || 5000;
    const rows = []; let row = [], cur = '', q = false, i = 0;
    text = String(text).replace(/^\uFEFF/, '');
    const n = text.length;
    const push = () => { if (row.length < 1000) row.push(cur); cur = ''; };
    while (i < n) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } q = false; i++; continue; }
        cur += c; i++; continue;
      }
      if (c === '"' && cur === '') { q = true; i++; continue; }
      if (c === d) { push(); i++; continue; }
      if (c === '\r' || c === '\n') {
        push(); rows.push(row); row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
        i++;
        if (rows.length >= maxRows) return { rows, truncated: i < n, delimiter: d };
        continue;
      }
      cur += c; i++;
    }
    if (cur !== '' || row.length) { push(); rows.push(row); }
    return { rows, truncated: false, delimiter: d };
  }

  /* ---------------- INI / CFG / properties / env / .desktop ---------------- */
  /** → { sections: [{ name, entries: [{ key, value }] }] }; la sección '' es la de claves sueltas. Conserva el orden. */
  function iniParse(text) {
    const sections = [{ name: '', entries: [] }]; let cur = sections[0];
    const unq = (v) => { v = v.trim(); if (v.length > 1 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) return v.slice(1, -1); return v; };
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      let l = lines[i];
      while (/\\$/.test(l) && i + 1 < lines.length) l = l.slice(0, -1) + lines[++i].trimStart(); // continuación de línea (.properties)
      const t = l.trim();
      if (!t || t[0] === '#' || t[0] === ';' || t[0] === '!') continue;
      let m = /^\[([^\]]*)\]\s*$/.exec(t);
      if (m) { cur = { name: m[1], entries: [] }; sections.push(cur); continue; }
      m = /^(?:export\s+)?([^=:\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(t) || /^([^\s=:]+)\s+(.*)$/.exec(t);
      if (m) cur.entries.push({ key: m[1].trim(), value: unq(m[2].replace(/\s+[#;]\s.*$/, (x) => (/^["']/.test(m[2].trim()) ? x : ''))) });
      else cur.entries.push({ key: t, value: '' });
    }
    return { sections: sections.filter((s, k) => k > 0 || s.entries.length) };
  }

  /* ---------------- iCalendar ---------------- */
  const unfold = (t) => String(t).replace(/\r?\n[ \t]/g, '');
  const unesc = (v) => String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
  function icsDate(v) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(v || '').trim());
    if (!m) return { raw: v || '', text: v || '' };
    const allDay = m[4] === undefined;
    return { raw: v, allDay, utc: !!m[7], iso: `${m[1]}-${m[2]}-${m[3]}` + (allDay ? '' : `T${m[4]}:${m[5]}:${m[6] || '00'}${m[7] ? 'Z' : ''}`), text: `${m[1]}-${m[2]}-${m[3]}` + (allDay ? '' : ` ${m[4]}:${m[5]}${m[7] ? ' UTC' : ''}`) };
  }
  /** → { calendar: {name}, events: [...], todos: [...] } */
  function icsParse(text) {
    const lines = unfold(text).split(/\r?\n/);
    const out = { name: '', events: [], todos: [] }; let cur = null;
    for (const l of lines) {
      const m = /^([A-Za-z-]+)((?:;[^:]*)*):(.*)$/.exec(l);
      if (!m) continue;
      const k = m[1].toUpperCase(), v = m[3];
      if (k === 'BEGIN' && (v === 'VEVENT' || v === 'VTODO')) { cur = { type: v === 'VEVENT' ? 'event' : 'todo' }; continue; }
      if (k === 'END' && cur && (v === 'VEVENT' || v === 'VTODO')) { (cur.type === 'event' ? out.events : out.todos).push(cur); cur = null; continue; }
      if (!cur) { if (k === 'X-WR-CALNAME' || k === 'NAME') out.name = unesc(v); continue; }
      if (k === 'SUMMARY') cur.summary = unesc(v);
      else if (k === 'DTSTART') cur.start = icsDate(v);
      else if (k === 'DTEND' || k === 'DUE') cur.end = icsDate(v);
      else if (k === 'LOCATION') cur.location = unesc(v);
      else if (k === 'DESCRIPTION') cur.description = unesc(v);
      else if (k === 'RRULE') cur.rrule = v;
      else if (k === 'STATUS') cur.status = v;
      else if (k === 'UID') cur.uid = v;
      else if (k === 'ORGANIZER') cur.organizer = unesc(v.replace(/^mailto:/i, ''));
      else if (k === 'URL') cur.url = v;
    }
    out.events.sort((a, b) => String((a.start || {}).iso || '').localeCompare(String((b.start || {}).iso || '')));
    return out;
  }

  /* ---------------- vCard ---------------- */
  function qpDecode(s) { return s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))); }
  function vcfParse(text) {
    const cards = []; let c = null;
    for (const l of unfold(String(text).replace(/=\r?\n/g, '')).split(/\r?\n/)) {
      const m = /^([A-Za-z0-9.-]+)((?:;[^:]*)*):(.*)$/.exec(l);
      if (!m) continue;
      const k = m[1].replace(/^[a-z0-9]+\./i, '').toUpperCase(), params = m[2], types = (/TYPE=([^;]+)/i.exec(params) || [])[1] || (params.match(/;(HOME|WORK|CELL|VOICE|FAX|PREF)/i) || [])[1] || '';
      let v = m[3];
      if (/ENCODING=QUOTED-PRINTABLE/i.test(params)) v = qpDecode(v);
      if (k === 'BEGIN' && v.toUpperCase() === 'VCARD') { c = { tel: [], email: [], adr: [], url: [] }; continue; }
      if (k === 'END' && c) { cards.push(c); c = null; continue; }
      if (!c) continue;
      const clean = (x) => unesc(x);
      if (k === 'FN') c.fn = clean(v);
      else if (k === 'N') { const p = v.split(';').map(clean); c.n = [p[3], p[1], p[2], p[0], p[4]].filter(Boolean).join(' '); }
      else if (k === 'ORG') c.org = v.split(';').map(clean).filter(Boolean).join(' · ');
      else if (k === 'TITLE') c.title = clean(v);
      else if (k === 'TEL') c.tel.push({ type: types.toLowerCase(), value: v });
      else if (k === 'EMAIL') c.email.push({ type: types.toLowerCase(), value: v });
      else if (k === 'ADR') c.adr.push({ type: types.toLowerCase(), value: v.split(';').map(clean).filter(Boolean).join(', ') });
      else if (k === 'URL') c.url.push(v);
      else if (k === 'NOTE') c.note = clean(v);
      else if (k === 'BDAY') c.bday = v;
    }
    for (const x of cards) x.name = x.fn || x.n || (x.email[0] || {}).value || '';
    return cards;
  }

  /* ---------------- correo: EML / mbox ---------------- */
  function b64Bytes(s) { const bin = typeof atob === 'function' ? atob(s.replace(/\s+/g, '')) : Buffer.from(s, 'base64').toString('binary'); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; }
  function decodeBytes(b, charset) { try { return new TextDecoder((charset || 'utf-8').toLowerCase()).decode(b); } catch (_) { return new TextDecoder('utf-8').decode(b); } }
  /** Palabras codificadas de cabecera (RFC 2047): =?utf-8?B?...?= */
  function mimeWords(s) {
    return String(s || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (m, cs, enc, data) => {
      try {
        const bytes = enc.toUpperCase() === 'B' ? b64Bytes(data) : (() => { const t = data.replace(/_/g, ' '); const a = []; for (let i = 0; i < t.length; i++) { if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { a.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; } else a.push(t.charCodeAt(i)); } return new Uint8Array(a); })();
        return decodeBytes(bytes, cs);
      } catch (_) { return m; }
    });
  }
  function parseHeaders(block) {
    const h = ({} as Record<string, any>); const lines = block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
    for (const l of lines) { const m = /^([^:\s]+):\s*(.*)$/.exec(l); if (m) { const k = m[1].toLowerCase(); h[k] = h[k] ? h[k] + ', ' + m[2] : m[2]; } }
    return h;
  }
  const hparam = (v, name) => { const m = new RegExp(name + '\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))', 'i').exec(v || ''); return m ? (m[1] !== undefined ? m[1] : m[2]) : ''; };
  function decodeBody(body, enc, charset) {
    enc = String(enc || '').toLowerCase().trim();
    if (enc === 'base64') return decodeBytes(b64Bytes(body), charset);
    if (enc === 'quoted-printable') { const t = body.replace(/=\r?\n/g, ''); const a = []; for (let i = 0; i < t.length; i++) { if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { a.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; } else a.push(t.charCodeAt(i) & 255); } return decodeBytes(new Uint8Array(a), charset); }
    return body;
  }
  /** → { headers, from, to, cc, subject, date, text, html, attachments:[{name,type,size}] } */
  function emlParse(text, depth?) {
    depth = depth || 0;
    text = String(text);
    const split = /\r?\n\r?\n/.exec(text);
    const head = split ? text.slice(0, split.index) : text, body = split ? text.slice(split.index + split[0].length) : '';
    const h = parseHeaders(head);
    const msg = { headers: h, from: mimeWords(h.from), to: mimeWords(h.to), cc: mimeWords(h.cc), subject: mimeWords(h.subject), date: h.date || '', text: '', html: '', attachments: [] };
    const walk = (hd, bd, d) => {
      const ct = (hd['content-type'] || 'text/plain').toLowerCase(), cs = hparam(hd['content-type'], 'charset') || 'utf-8';
      const disp = hd['content-disposition'] || '';
      if (ct.startsWith('multipart/') && d < 6) {
        const bnd = hparam(hd['content-type'], 'boundary');
        if (!bnd) return;
        const parts = bd.split(new RegExp('--' + bnd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:--)?\\r?\\n?'));
        parts.slice(1).forEach((p) => { if (!p.trim()) return; const sp = /\r?\n\r?\n/.exec(p); const ph = parseHeaders(sp ? p.slice(0, sp.index) : p); walk(ph, sp ? p.slice(sp.index + sp[0].length) : '', d + 1); });
        return;
      }
      const name = mimeWords(hparam(disp, 'filename') || hparam(hd['content-type'], 'name'));
      if (/attachment/i.test(disp) || (name && !ct.startsWith('text/'))) { msg.attachments.push({ name: name || '(sin nombre)', type: ct.split(';')[0], size: Math.floor((bd.replace(/\s+/g, '').length * 3) / 4) }); return; }
      if (ct.startsWith('text/html')) msg.html += decodeBody(bd, hd['content-transfer-encoding'], cs);
      else if (ct.startsWith('text/plain') || ct.startsWith('text/')) msg.text += decodeBody(bd, hd['content-transfer-encoding'], cs);
      else if (name) msg.attachments.push({ name, type: ct.split(';')[0], size: Math.floor((bd.replace(/\s+/g, '').length * 3) / 4) });
    };
    walk(h, body, depth);
    return msg;
  }
  /** mbox → lista de mensajes (máx. `max`); separa por líneas «From ». */
  function mboxParse(text, max) {
    max = max || 200;
    const msgs = []; let cur = null;
    for (const l of String(text).split(/\r?\n/)) {
      if (/^From \S+.*\d{4}\s*$/.test(l) && (cur === null || cur.blank)) { if (cur) msgs.push(cur.lines.join('\n')); cur = { lines: [], blank: true }; if (msgs.length >= max) { cur = null; break; } continue; }
      if (!cur) continue;
      cur.lines.push(l.replace(/^>From /, 'From ')); cur.blank = l === '';
    }
    if (cur) msgs.push(cur.lines.join('\n'));
    return msgs.slice(0, max).map((m) => emlParse(m));
  }

  /* ---------------- subtítulos ---------------- */
  const tsec = (s) => { const m = /^(?:(\d+):)?(\d+):(\d+)[.,](\d+)$/.exec(s.trim()); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+('0.' + m[4])) : NaN; };
  const assT = (s) => { const m = /^(\d+):(\d+):(\d+)\.(\d+)$/.exec(s.trim()); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+('0.' + m[4])) : NaN; };
  const stripTags = (s) => s.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\\N/g, '\n').replace(/\\n/g, '\n');
  /** → [{ start, end, text }] en segundos */
  function subsParse(ext, text) {
    text = String(text).replace(/^\uFEFF/, ''); ext = String(ext).toLowerCase();
    const cues = [];
    if (ext === 'ass' || ext === 'ssa') {
      let fmt = null;
      for (const l of text.split(/\r?\n/)) {
        if (/^Format:/i.test(l) && !fmt && /Start/i.test(l)) fmt = l.slice(7).split(',').map((x) => x.trim().toLowerCase());
        const m = /^Dialogue:\s*(.*)$/i.exec(l);
        if (m && fmt) { const f = m[1].split(','); const ix = (k) => fmt.indexOf(k); const textIx = ix('text'); cues.push({ start: assT(f[ix('start')]), end: assT(f[ix('end')]), text: stripTags(f.slice(textIx).join(',')).trim(), style: f[ix('style')] || '' }); }
      }
      return cues.filter((c) => isFinite(c.start));
    }
    const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
    for (const b of blocks) {
      const lines = b.split('\n').filter((x) => x !== '');
      const ti = lines.findIndex((x) => /-->/.test(x));
      if (ti < 0) continue;
      const m = /^\s*(\S+)\s+-->\s+(\S+)/.exec(lines[ti]);
      if (!m) continue;
      const start = tsec(m[1]), end = tsec(m[2]);
      if (isFinite(start) && isFinite(end)) cues.push({ start, end, text: stripTags(lines.slice(ti + 1).join('\n')).trim() });
    }
    return cues;
  }
  const clock = (s) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(Math.floor(s) % 60)}.${pad(Math.round((s % 1) * 1000), 3)}`;

  /* ---------------- listas de reproducción: m3u / pls / cue ---------------- */
  function playlistParse(ext, text) {
    ext = String(ext).toLowerCase(); const items = []; text = String(text).replace(/^\uFEFF/, '');
    if (ext === 'pls') {
      const m = {}; for (const l of text.split(/\r?\n/)) { const k = /^(File|Title|Length)(\d+)=(.*)$/i.exec(l); if (k) (m[k[2]] = m[k[2]] || {})[k[1].toLowerCase()] = k[3]; }
      return Object.keys(m).sort((a, b) => (a as any) - (b as any)).map((i) => ({ path: m[i].file || '', title: m[i].title || '', duration: m[i].length !== undefined ? +m[i].length : null }));
    }
    if (ext === 'cue') {
      let file = '', t = null;
      for (const l of text.split(/\r?\n/)) {
        let m = /^\s*FILE\s+"?([^"]*)"?/i.exec(l); if (m) { file = m[1]; continue; }
        m = /^\s*TRACK\s+(\d+)/i.exec(l); if (m) { t = { track: +m[1], path: file, title: '', performer: '', start: '' }; items.push(t); continue; }
        if (!t) continue;
        m = /^\s*TITLE\s+"?(.*?)"?\s*$/i.exec(l); if (m) { t.title = m[1]; continue; }
        m = /^\s*PERFORMER\s+"?(.*?)"?\s*$/i.exec(l); if (m) { t.performer = m[1]; continue; }
        m = /^\s*INDEX\s+01\s+(\d+:\d+:\d+)/i.exec(l); if (m) t.start = m[1];
      }
      return items;
    }
    let info = null; // m3u / m3u8
    for (const l of text.split(/\r?\n/)) {
      const t = l.trim(); if (!t) continue;
      const m = /^#EXTINF:\s*(-?[\d.]+)\s*(?:[^,]*),(.*)$/.exec(t);
      if (m) { info = { duration: +m[1], title: m[2].trim() }; continue; }
      if (t[0] === '#') continue;
      items.push({ path: t, title: info ? info.title : '', duration: info ? info.duration : null }); info = null;
    }
    return items;
  }

  /* ---------------- RTF → texto ---------------- */
  function rtfToText(rtf) {
    const s = String(rtf); const out = []; const skip = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'footnote', 'object', 'themedata', 'datastore', 'latentstyles', 'listtable', 'listoverridetable', 'generator', 'xmlnstbl', 'rsidtbl']);
    const stack = []; let skipDepth = 0, uc = 1, i = 0;
    const n = s.length;
    while (i < n) {
      const c = s[i];
      if (c === '{') { stack.push({ skip: skipDepth > 0, uc }); if (skipDepth > 0) skipDepth++; i++; continue; }
      if (c === '}') { const st = stack.pop(); if (st) { uc = st.uc; skipDepth = st.skip ? skipDepth - 1 : (skipDepth > 0 ? skipDepth - 1 : 0); } i++; continue; }
      if (c === '\\') {
        const nx = s[i + 1];
        if (nx === '\\' || nx === '{' || nx === '}') { if (!skipDepth) out.push(nx); i += 2; continue; }
        if (nx === '*') { // destino opcional: se ignora el grupo entero
          if (!skipDepth) skipDepth = 1; else skipDepth++;
          i += 2; continue;
        }
        if (nx === "'") { if (!skipDepth) out.push(String.fromCharCode(parseInt(s.substr(i + 2, 2), 16))); i += 4; continue; }
        const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(s.slice(i, i + 40));
        if (m) {
          const w = m[1], p = m[2] === undefined ? null : +m[2];
          if (skip.has(w) && !skipDepth) skipDepth = 1;
          else if (!skipDepth) {
            if (w === 'par' || w === 'line') out.push('\n'); else if (w === 'tab') out.push('\t');
            else if (w === 'u' && p !== null) { out.push(String.fromCodePoint(p < 0 ? p + 65536 : p)); i += m[0].length; i += uc; continue; }
            else if (w === 'uc' && p !== null) uc = p;
            else if (w === 'emdash') out.push('—'); else if (w === 'endash') out.push('–'); else if (w === 'bullet') out.push('•');
            else if (w === 'lquote') out.push('‘'); else if (w === 'rquote') out.push('’'); else if (w === 'ldblquote') out.push('“'); else if (w === 'rdblquote') out.push('”');
          }
          i += m[0].length; continue;
        }
        i += 2; continue;
      }
      if (!skipDepth && c !== '\r' && c !== '\n') out.push(c);
      i++;
    }
    return out.join('').replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ---------------- Jupyter ---------------- */
  /** → { cells: [{ type, source, outputs: [{ kind: 'text'|'image'|'html'|'error', text?, mime?, data? }] }], language } */
  function ipynbParse(text) {
    const nb = JSON.parse(text);
    const join = (v) => (Array.isArray(v) ? v.join('') : String(v == null ? '' : v));
    const cells = (nb.cells || (nb.worksheets && nb.worksheets[0] && nb.worksheets[0].cells) || []).map((c) => {
      const outputs = [];
      for (const o of c.outputs || []) {
        if (o.output_type === 'stream') outputs.push({ kind: 'text', text: join(o.text) });
        else if (o.output_type === 'error') outputs.push({ kind: 'error', text: (o.ename || '') + ': ' + (o.evalue || '') + '\n' + join(o.traceback).replace(/\u001b\[[0-9;]*m/g, '') });
        else if (o.data) {
          const d = o.data;
          if (d['image/png']) outputs.push({ kind: 'image', mime: 'image/png', data: join(d['image/png']).replace(/\s+/g, '') });
          else if (d['image/jpeg']) outputs.push({ kind: 'image', mime: 'image/jpeg', data: join(d['image/jpeg']).replace(/\s+/g, '') });
          else if (d['text/html']) outputs.push({ kind: 'html', text: join(d['text/html']) });
          else if (d['text/plain']) outputs.push({ kind: 'text', text: join(d['text/plain']) });
          else outputs.push({ kind: 'text', text: '[' + Object.keys(d).join(', ') + ']' });
        } else if (o.text) outputs.push({ kind: 'text', text: join(o.text) });
      }
      return { type: c.cell_type || c.type || 'code', source: join(c.source || c.input), outputs, count: c.execution_count };
    });
    return { cells, language: ((nb.metadata || {}).kernelspec || {}).language || ((nb.metadata || {}).language_info || {}).name || 'python' };
  }

  /* ---------------- hexadecimal ---------------- */
  /** Filas de un volcado hexadecimal: { offset, hex: ['4f', …], ascii } */
  function hexRows(bytes, start, count, perRow) {
    perRow = perRow || 16; const rows = [];
    for (let o = start; o < Math.min(bytes.length, start + count); o += perRow) {
      const hex = [], ch = [];
      for (let i = 0; i < perRow; i++) { const b = bytes[o + i]; if (o + i >= bytes.length || o + i >= start + count) { hex.push('  '); ch.push(' '); } else { hex.push(pad(b.toString(16), 2)); ch.push(b >= 32 && b < 127 ? String.fromCharCode(b) : '.'); } }
      rows.push({ offset: o, hex, ascii: ch.join('') });
    }
    return rows;
  }

  return { csv: { parse: csvParse, detect: csvDetect }, ini: { parse: iniParse }, ics: { parse: icsParse }, vcf: { parse: vcfParse },
    eml: { parse: emlParse, mimeWords }, mbox: { parse: mboxParse }, subs: { parse: subsParse, clock }, playlist: { parse: playlistParse },
    rtf: { toText: rtfToText }, ipynb: { parse: ipynbParse }, hex: { rows: hexRows } };
});
