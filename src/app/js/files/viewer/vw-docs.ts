/**
 * Launchpad — visores de documentos y datos binarios (Bloque 4).
 *   LPVwDocs.render(viewerId, ctx) → Promise<{ destroy }|void>
 * Maneja: pdf, docx, sheet, epub, pptx, office, sqlite, parquet, npy.
 * Todo el contenido de terceros se muestra con textContent o dentro de iframe sandbox (sin scripts).
 */
(function () {
  'use strict';

  const H = () => window.LPVwBasic._h;
  const h = (...a) => H().h(...a);
  const pill = (...a) => H().pill(...a);
  const tool = (...a) => H().tool(...a);
  const sandboxFrame = (...a) => H().sandboxFrame(...a);
  const makeDataTable = (...a) => H().makeDataTable(...a);

  /* ============================== PDF (pdf.js) ============================== */
  async function renderPdfBytes(ctx, bytes) {
    const pdfjs = await ctx.esm('vendor/pdfjs/pdf.min.mjs');
    if (pdfjs.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = ctx.url('vendor/pdfjs/pdf.worker.min.mjs');
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    let pageNum = 1, zoom = 1.25, busy = false, dead = false;
    const cv = h('canvas', { class: 'vw-pdf-cv' });
    const stage = h('div', { class: 'vw-pdf-stage' }, cv);
    const info = h('span', { class: 'vw-hits' });
    const pIn = h('input', { type: 'number', min: 1, max: doc.numPages, value: 1, class: 'vw-search vw-pnum', 'aria-label': 'Página' });
    const paint = async () => {
      if (busy || dead) return;
      busy = true;
      try {
        const page = await doc.getPage(pageNum);
        const vp = page.getViewport({ scale: zoom });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        cv.width = Math.floor(vp.width * dpr); cv.height = Math.floor(vp.height * dpr);
        cv.style.width = Math.floor(vp.width) + 'px'; cv.style.height = Math.floor(vp.height) + 'px';
        const c2 = cv.getContext('2d'); c2.setTransform(dpr, 0, 0, dpr, 0, 0);
        await page.render({ canvasContext: c2, viewport: vp }).promise;
        pIn.value = pageNum;
        info.textContent = '/ ' + doc.numPages + ' · ' + Math.round(zoom * 100) + '%';
        prev.disabled = pageNum <= 1; next.disabled = pageNum >= doc.numPages;
        ctx.status(pageNum + ' / ' + doc.numPages);
      } finally { busy = false; }
    };
    const prev = tool('chevron_left', 'Anterior', () => { if (pageNum > 1) { pageNum--; paint(); } });
    const next = tool('chevron_right', 'Siguiente', () => { if (pageNum < doc.numPages) { pageNum++; paint(); } });
    const zOut = tool('zoom_out', 'Alejar', () => { zoom = Math.max(0.4, zoom / 1.2); paint(); });
    const zIn = tool('zoom_in', 'Acercar', () => { zoom = Math.min(4, zoom * 1.2); paint(); });
    pIn.addEventListener('change', () => { const n = Math.min(doc.numPages, Math.max(1, +pIn.value || 1)); pageNum = n; paint(); });
    const wrap = h('div', { class: 'vw-pdfwrap', 'data-vw-keys': '' }, h('div', { class: 'vw-toolbar' }, prev, pIn, info, next, zOut, zIn), stage);
    ctx.setBody(wrap);
    await paint();
    return { destroy() { dead = true; try { doc.destroy(); } catch (_) {} } };
  }
  async function viewPdf(ctx) {
    const bytes = await ctx.bytes();
    return renderPdfBytes(ctx, bytes);
  }

  /* ============================== DOCX (mammoth) ============================== */
  async function viewDocx(ctx) {
    const bytes = await ctx.bytes();
    await ctx.script('vendor/mammoth/mammoth.browser.min.js');
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const res = await window.mammoth.convertToHtml({ arrayBuffer: ab });
    const html = res.value || '';
    const f = sandboxFrame(html, { title: ctx.file.name });
    ctx.setBody(h('div', { class: 'vw-htmlwrap' }, f));
    ctx.status((res.messages && res.messages.length ? res.messages.length + ' avisos' : 'DOCX'));
  }

  /* ============================== HOJAS (SheetJS) ============================== */
  async function viewSheet(ctx) {
    const bytes = await ctx.bytes();
    await ctx.script('vendor/xlsx/xlsx.full.min.js');
    const wb = window.XLSX.read(bytes, { type: 'array' });
    const names = wb.SheetNames || [];
    if (!names.length) throw Object.assign(new Error('Sin hojas'), { code: 'bad_format' });
    const tabs = h('div', { class: 'vw-tabs' });
    const stage = h('div', { class: 'vw-tablehost' });
    const showSheet = (name) => {
      [...tabs.children].forEach((b) => b.classList.toggle('primary', b.dataset.sheet === name));
      const ws = wb.Sheets[name];
      const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      stage.textContent = '';
      stage.append(makeDataTable(rows, { maxRows: 2000, searchLabel: ctx.T('vw.text.search') }));
      ctx.status(name + ' · ' + Math.max(0, rows.length - 1) + ' filas');
    };
    names.forEach((n) => tabs.append(h('button', { type: 'button', class: 'vw-pill', 'data-sheet': n, text: n, onclick: () => showSheet(n) })));
    ctx.setBody(h('div', { class: 'vw-sheetwrap' }, names.length > 1 ? tabs : null, stage));
    showSheet(names[0]);
  }

  /* ============================== OFFICE → PDF (servidor) ============================== */
  async function viewOffice(ctx) {
    if (ctx.route.pandoc && !ctx.route.viaServer) {
      try {
        const blob = await ctx.server('html');
        ctx.status(ctx.T('vw.viaServer'));
        ctx.setBody(h('div', { class: 'vw-htmlwrap' }, sandboxFrame(await blob.text(), { title: ctx.file.name })));
        return;
      } catch (_) { /* fallback to pdf */ }
    }
    const blob = await ctx.server('pdf');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    ctx.status(ctx.T('vw.viaServer'));
    return renderPdfBytes(ctx, bytes);
  }

  /* ============================== PPTX (servidor PDF o texto de diapositivas) ============================== */
  async function viewPptx(ctx) {
    try {
      const caps = await ctx.serverCaps();
      if (caps.serverTools && (caps.previewKinds || {}).pdf) {
        const blob = await ctx.server('pdf');
        ctx.status(ctx.T('vw.viaServer'));
        return renderPdfBytes(ctx, new Uint8Array(await blob.arrayBuffer()));
      }
    } catch (_) { /* fallback texto */ }
    const bytes = await ctx.bytes();
    const getRange = ctx.parse.zip.fromBytes(bytes);
    const raw = await ctx.parse.zip.list(getRange, bytes.length);
    const entries = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
    const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
      .sort((a, b) => (+(/\d+/.exec(a.name) || [0])[0]) - (+(/\d+/.exec(b.name) || [0])[0]));
    const root = h('div', { class: 'vw-cert' });
    if (!slides.length) throw Object.assign(new Error('No se encontraron diapositivas'), { code: 'bad_format' });
    const dec = new TextDecoder('utf-8');
    for (let i = 0; i < slides.length; i++) {
      const xml = dec.decode(await ctx.parse.zip.extract(getRange, slides[i]));
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const texts = [...doc.getElementsByTagName('*')].filter((n) => n.localName === 't').map((n) => n.textContent).filter(Boolean);
      root.append(h('section', { class: 'vw-card' }, h('h3', { text: 'Diapositiva ' + (i + 1) }), h('p', { class: 'vw-code-plain', text: texts.join(' ') })));
    }
    ctx.setBody(root);
    ctx.status(slides.length + ' diapositivas (solo texto)');
  }

  /* ============================== EPUB (zip en memoria) ============================== */
  async function viewEpub(ctx) {
    const bytes = await ctx.bytes();
    const getRange = ctx.parse.zip.fromBytes(bytes);
    const raw = await ctx.parse.zip.list(getRange, bytes.length);
    const entries = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
    const byName = new Map(entries.map((e) => [e.name.replace(/\\/g, '/'), e]));
    const dec = new TextDecoder('utf-8');
    let chapters = [];
    const container = byName.get('META-INF/container.xml');
    if (container) {
      const cXml = dec.decode(await ctx.parse.zip.extract(getRange, container));
      const m = /full-path="([^"]+)"/.exec(cXml);
      if (m && byName.get(m[1])) {
        const opfPath = m[1], base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
        const opf = new DOMParser().parseFromString(dec.decode(await ctx.parse.zip.extract(getRange, byName.get(opfPath))), 'application/xml');
        const manifest = {};
        [...opf.getElementsByTagName('*')].filter((n) => n.localName === 'item').forEach((it) => { manifest[it.getAttribute('id')] = base + (it.getAttribute('href') || ''); });
        [...opf.getElementsByTagName('*')].filter((n) => n.localName === 'itemref').forEach((ref) => { const p = manifest[ref.getAttribute('idref')]; if (p && byName.get(p)) chapters.push(p); });
      }
    }
    if (!chapters.length) chapters = entries.filter((e) => /\.(x?html?)$/i.test(e.name)).map((e) => e.name).sort();
    if (!chapters.length) throw Object.assign(new Error('EPUB sin capítulos legibles'), { code: 'bad_format' });
    let idx = 0;
    const holder = h('div', { class: 'vw-htmlwrap' });
    const lbl = h('span', { class: 'vw-hits' });
    const paint = async () => {
      const html = dec.decode(await ctx.parse.zip.extract(getRange, byName.get(chapters[idx])));
      holder.textContent = '';
      holder.append(sandboxFrame(html.replace(/<\/?(?:html|head|body)[^>]*>/gi, ''), { title: chapters[idx] }));
      lbl.textContent = (idx + 1) + ' / ' + chapters.length;
      prev.disabled = idx <= 0; next.disabled = idx >= chapters.length - 1;
      ctx.status(chapters[idx]);
    };
    const prev = tool('chevron_left', 'Anterior', () => { if (idx > 0) { idx--; paint(); } });
    const next = tool('chevron_right', 'Siguiente', () => { if (idx < chapters.length - 1) { idx++; paint(); } });
    ctx.actions('').append(prev, lbl, next);
    ctx.setBody(holder);
    await paint();
  }

  /* ============================== SQLITE / SQL (sql.js WASM en memoria) ============================== */
  async function viewSqlite(ctx) {
    const bytes = await ctx.bytes();
    await ctx.script('vendor/sqljs/sql-wasm.js');
    const SQL = await window.initSqlJs({ locateFile: () => ctx.url('vendor/sqljs/sql-wasm.wasm') });
    const isScript = ctx.info.ext === 'sql';
    const db = isScript ? new SQL.Database() : new SQL.Database(bytes);
    if (isScript) {
      const sqlText = new TextDecoder('utf-8').decode(bytes);
      try { db.run(sqlText); } catch (_) { /* puede requerir consultas separadas */ }
    }
    const ta = h('textarea', { class: 'vw-sql-in', rows: 3, placeholder: 'SELECT * FROM sqlite_master;' });
    const tablesBar = h('div', { class: 'vw-tabs' });
    const out = h('div', { class: 'vw-tablehost' });
    const run = (q) => {
      out.textContent = '';
      try {
        const res = db.exec(q);
        if (!res.length) { out.append(h('p', { class: 'vw-meta', style: 'padding:16px', text: 'Consulta ejecutada (0 filas devueltas).' })); return; }
        const r = res[0];
        out.append(makeDataTable([r.columns].concat(r.values), { maxRows: 2000 }));
        ctx.status(r.values.length + ' filas');
      } catch (e) {
        out.append(h('pre', { class: 'vw-code-plain vw-err', text: String(e.message || e) }));
      }
    };
    const refreshTables = () => {
      tablesBar.textContent = '';
      try {
        const r = db.exec("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name");
        const names = r[0] ? r[0].values.map((v) => v[0]) : [];
        names.forEach((n) => tablesBar.append(h('button', { type: 'button', class: 'vw-pill', text: n, onclick: () => { const q = 'SELECT * FROM "' + String(n).replace(/"/g, '""') + '" LIMIT 500;'; ta.value = q; run(q); } })));
        if (names.length && !ta.value) { ta.value = 'SELECT * FROM "' + String(names[0]).replace(/"/g, '""') + '" LIMIT 500;'; run(ta.value); }
        else if (!names.length && isScript) { ta.value = new TextDecoder('utf-8').decode(bytes).slice(0, 4000); }
      } catch (_) {}
    };
    const runBtn = pill('Ejecutar SQL', () => run(ta.value), true, 'play_arrow');
    const bar = h('div', { class: 'vw-sqlbar' }, ta, runBtn);
    ctx.setBody(h('div', { class: 'vw-sqlwrap' }, tablesBar, bar, out));
    refreshTables();
    return { destroy() { try { db.close(); } catch (_) {} } };
  }

  /* ============================== PARQUET ============================== */
  async function viewParquet(ctx) {
    const bytes = await ctx.bytes();
    await ctx.script('vendor/bundles/data-parsers.js');
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const meta = window.LPData.parquetMetadata(ab);
    const objs = await window.LPData.parquetReadObjects({ file: { byteLength: ab.byteLength, slice: (a, b) => ab.slice(a, b) }, rowEnd: 1000, compressors: window.LPData.compressors });
    const cols = objs.length ? Object.keys(objs[0]) : [];
    const rows = [cols].concat(objs.map((o) => cols.map((c) => o[c] == null ? '' : (typeof o[c] === 'object' ? JSON.stringify(o[c]) : String(o[c])))));
    ctx.setBody(h('div', { class: 'vw-tablehost' }, makeDataTable(rows, { maxRows: 1000 })));
    ctx.status((meta && meta.num_rows != null ? meta.num_rows : objs.length) + ' filas');
  }

  /* ============================== NUMPY (.npy) ============================== */
  async function viewNpy(ctx) {
    const bytes = await ctx.bytes();
    if (bytes.length < 10 || bytes[0] !== 0x93 || String.fromCharCode(...bytes.subarray(1, 6)) !== 'NUMPY') {
      throw Object.assign(new Error('No es un archivo .npy válido'), { code: 'bad_format' });
    }
    const major = bytes[6];
    const hLen = major === 1 ? (bytes[8] | (bytes[9] << 8)) : new DataView(bytes.buffer, bytes.byteOffset + 8, 4).getUint32(0, true);
    const hStart = major === 1 ? 10 : 12;
    const hdr = new TextDecoder('latin1').decode(bytes.subarray(hStart, hStart + hLen)).trim();
    const dStart = hStart + hLen;
    const descr = (/'descr'\s*:\s*'([^']+)'/.exec(hdr) || [])[1] || '';
    const shape = (/'shape'\s*:\s*\(([^)]*)\)/.exec(hdr) || [])[1] || '';
    const fortran = /'fortran_order'\s*:\s*True/.test(hdr);
    const dv = new DataView(bytes.buffer, bytes.byteOffset + dStart, bytes.byteLength - dStart);
    const le = !descr.startsWith('>');
    let sample = [];
    const count = Math.min(200, Math.floor(dv.byteLength / 8));
    try {
      if (descr.endsWith('f4')) for (let i = 0; i < Math.min(200, Math.floor(dv.byteLength / 4)); i++) sample.push(dv.getFloat32(i * 4, le));
      else if (descr.endsWith('f8')) for (let i = 0; i < count; i++) sample.push(dv.getFloat64(i * 8, le));
      else if (descr.endsWith('i4')) for (let i = 0; i < Math.min(200, Math.floor(dv.byteLength / 4)); i++) sample.push(dv.getInt32(i * 4, le));
      else if (descr.endsWith('u1')) for (let i = 0; i < Math.min(200, dv.byteLength); i++) sample.push(dv.getUint8(i));
    } catch (_) {}
    const kv = h('table', { class: 'vw-kv' },
      h('tr', {}, h('th', { text: 'dtype' }), h('td', { text: descr })),
      h('tr', {}, h('th', { text: 'shape' }), h('td', { text: '(' + shape + ')' })),
      h('tr', {}, h('th', { text: 'orden' }), h('td', { text: fortran ? 'Fortran (columnas)' : 'C (filas)' })),
      h('tr', {}, h('th', { text: 'bytes datos' }), h('td', { text: String(bytes.byteLength - dStart) }))
    );
    ctx.setBody(h('div', { class: 'vw-cert' }, h('section', { class: 'vw-card' }, h('h3', { text: ctx.file.name }), kv,
      sample.length ? h('pre', { class: 'vw-code-plain', text: 'Muestra (' + sample.length + ' valores):\n' + sample.join(', ') }) : null)));
  }

  const VIEWERS = { pdf: viewPdf, docx: viewDocx, sheet: viewSheet, office: viewOffice, pptx: viewPptx, epub: viewEpub, sqlite: viewSqlite, parquet: viewParquet, npy: viewNpy };
  window.LPVwDocs = {
    async render(id, ctx) {
      if (!window.LPVwBasic) await ctx.ext.load('vw-basic');
      const f = VIEWERS[id];
      if (!f) throw Object.assign(new Error('Visor de documento desconocido: ' + id), { code: 'unsupported' });
      return f(ctx);
    },
  };
})();
