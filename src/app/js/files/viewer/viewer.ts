/**
 * Launchpad — visor de archivos (Bloque 4). Armazón: modal con navegación anterior/siguiente, descarga, «abrir en Drive»,
 * límite de tamaño configurable, carga con progreso y cancelación, errores claros y respaldo en servidor.
 *   LPViewer.open({ files, index, helpers }) · LPViewer.close()
 * Los visores concretos viven en vw-basic.js / vw-docs.js / vw-archive.js / vw-3d.js y se cargan al necesitarlos
 * (cada uno: `render(viewerId, ctx)`). Los analizadores puros están en vw-parse*.js. Todo contenido de terceros se muestra
 * en iframe con sandbox o como texto/elementos creados con textContent; nunca se ejecuta HTML/JS del archivo en este origen.
 */
(function () {
  'use strict';

  const T = (k, ...a) => (window.LPI18n && window.LPI18n.t ? window.LPI18n.t(k, ...a) : k);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const apiUrl = (path, params?) => 'api/index.php?path=' + encodeURIComponent(path) + (params ? '&' + new URLSearchParams(params).toString() : '');
  const fmtSize = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
  const MB = 1048576;

  /* ---------- configuración (localStorage; el navegador puede no tenerlo) ---------- */
  const CFG_KEY = 'lp_viewer_cfg';
  const LIMITS_MB = [5, 25, 100, 250];
  function loadCfg() { try { const c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); return { maxMB: LIMITS_MB.includes(c.maxMB) ? c.maxMB : 25 }; } catch (_) { return { maxMB: 25 }; } }
  function saveCfg(c) { try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (_) { /* sin almacenamiento */ } }
  let cfg = loadCfg();

  /* ---------- enrutado por tipo (función pura: se prueba con todo el corpus) ---------- */
  const GROUP = {
    image: 'vw-basic', media: 'vw-basic', font: 'vw-basic', html: 'vw-basic', text: 'vw-basic', md: 'vw-basic', hex: 'vw-basic', cert: 'vw-basic', secret: 'vw-basic', subs: 'vw-basic',
    cards: 'vw-basic', tree: 'vw-basic', table: 'vw-basic', playlist: 'vw-basic', rtf: 'vw-basic', midi: 'vw-basic', gcode: 'vw-basic', geo: 'vw-basic', ipynb: 'vw-basic', embed: 'vw-basic',
    srvhtml: 'vw-basic', imgdecode: 'vw-basic', gz: 'vw-archive',
    pdf: 'vw-docs', docx: 'vw-docs', sheet: 'vw-docs', epub: 'vw-docs', pptx: 'vw-docs', sqlite: 'vw-docs', parquet: 'vw-docs', npy: 'vw-docs', office: 'vw-docs',
    archive: 'vw-archive', comic: 'vw-archive', three: 'vw-3d', none: 'vw-basic',
  };
  const TREE_EXT = new Set(['json', 'jsonl', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'properties', 'env', 'plist', 'webmanifest', 'xml', 'xsd', 'xsl', 'desktop', 'har', 'rss', 'atom', 'opml']);
  const TEXT_AS_DATA = new Set(['m3u', 'pls', 'cue']);
  /**
   * Decide qué visor usa un archivo. → { viewer, kind?, note? }
   *  viewer: id de visor (ver GROUP). kind: tipo de vista previa en servidor que sirve de alternativa ('image' | 'video' | 'audio' | 'pdf' | 'html').
   */
  function pick(info, file) {
    const mime = String((file && file.mime) || '');
    if (mime.startsWith('application/vnd.google-apps.') && mime !== 'application/vnd.google-apps.folder') return { viewer: 'embed' };
    const ext = info.ext || '', prev = info.prev || 'none', p = prev.split(':'), how = p[0], what = p[1];
    if (how === 'native') {
      if (what === 'image') return { viewer: 'image', kind: 'image' };
      if (what === 'video') return { viewer: 'media', kind: 'video' };
      if (what === 'audio') return { viewer: 'media', kind: 'audio' };
      if (what === 'font') return { viewer: 'font' };
      if (what === 'html-sandbox') return { viewer: 'html' };
    }
    if (how === 'lib') {
      switch (what) {
        case 'pdfjs': return { viewer: 'pdf' };
        case 'docx': return ext === 'docx' || ext === 'dotx' ? { viewer: 'docx' } : ext === 'rtf' ? { viewer: 'rtf' } : { viewer: 'office', kind: 'pdf', pandoc: ext === 'odt' };
        case 'sheet': return ext === 'csv' || ext === 'tsv' ? { viewer: 'table' } : { viewer: 'sheet' };
        case 'epub': return ext === 'epub' ? { viewer: 'epub' } : { viewer: 'srvhtml', kind: 'html', fallback: 'text' };
        case 'markdown': return { viewer: 'md' };
        case 'notebook': return { viewer: 'ipynb' };
        case 'tree': return TREE_EXT.has(ext) ? { viewer: 'tree' } : { viewer: 'text' };
        case 'table': return ext === 'parquet' ? { viewer: 'parquet' } : ext === 'csv' || ext === 'tsv' ? { viewer: 'table' } : { viewer: 'hex', note: 'noclient' };
        case 'sqlite': return { viewer: 'sqlite' };
        case 'hdf5': return ext === 'npy' ? { viewer: 'npy' } : { viewer: 'hex', note: 'noclient' };
        case 'map': return { viewer: 'geo' };
        case 'cards': return { viewer: 'cards' };
        case 'subtitles': return { viewer: 'subs' };
        case 'archive': return { viewer: 'archive' };
        case 'archive-comic': return { viewer: 'comic' };
        case 'three': return { viewer: 'three' };
        case 'gcode': return { viewer: 'gcode' };
        case 'midi': return { viewer: 'midi' };
        case 'image-decode': return { viewer: 'imgdecode', kind: 'image' };
        default: break;
      }
    }
    if (how === 'server') {
      if (what === 'ffmpeg') return info.cat === 'video' ? { viewer: 'media', kind: 'video' } : { viewer: 'media', kind: 'audio' };
      if (what === 'imagemagick') return { viewer: 'imgdecode', kind: 'image' };
      if (what === 'libreoffice') return ext === 'pptx' || ext === 'potx' ? { viewer: 'pptx', kind: 'pdf' } : { viewer: 'office', kind: 'pdf' };
      if (what === 'pandoc') return TEXT_AS_DATA.has(ext) ? { viewer: 'playlist' } : { viewer: 'srvhtml', kind: 'html', fallback: 'text' };
      if (what === 'decompress') return { viewer: 'gz' };
    }
    if (how === 'text') return TEXT_AS_DATA.has(ext) ? { viewer: 'playlist' } : ext === 'txt' || ext === 'log' || info.cat === 'code' || info.cat === 'data' || info.cat === 'document' || info.cat === 'model3d' ? { viewer: 'text' } : { viewer: 'text' };
    if (how === 'hex') return { viewer: 'hex' };
    if (how === 'cert') return { viewer: 'cert' };
    if (how === 'secret') return { viewer: 'secret' };
    return { viewer: 'none' };
  }

  /* ---------- estado ---------- */
  let cur = null; // { el, files, index, token, abort, destroy, opener, inerted, helpers }
  let capsP = null;
  const serverCaps = () => (capsP = capsP || fetch(apiUrl('drive/tools'), { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => j || { serverTools: false, previewKinds: {}, env: 'unknown' }));

  /* ---------- carga de bytes con progreso y tope ---------- */
  function failure(code, message, extra?) { const e = new Error(message); (e as any).code = code; (e as any).lp = true; return Object.assign(e, extra || {}); }
  async function readError(r) {
    let j = null; try { j = await r.json(); } catch (_) { /* no era JSON */ }
    const code = (j && j.code) || (r.status === 404 ? 'not_found' : r.status === 413 ? 'too_big' : r.status === 429 ? 'busy' : 'http_' + r.status);
    return failure(code, (j && (j.error || j.message)) || T('vw.err.http', r.status), { status: r.status });
  }
  /** Descarga el contenido (o un rango). opts: { max, range:[a,b), onProgress } */
  async function fetchBytes(file, signal, opts) {
    opts = opts || {};
    const headers = opts.range ? { Range: 'bytes=' + opts.range[0] + '-' + (opts.range[1] - 1) } : {};
    const r = await fetch(apiUrl('drive/content', { id: file.id }), { credentials: 'include', signal, headers });
    if (!r.ok && r.status !== 206) throw await readError(r);
    const total = +r.headers.get('content-length') || file.size || 0;
    if (opts.max && !opts.range && total > opts.max) { try { r.body && r.body.cancel(); } catch (_) { /* noop */ } throw failure('too_big', T('vw.tooBig', fmtSize(total), fmtSize(opts.max)), { size: total }); }
    if (!r.body || !r.body.getReader) return new Uint8Array(await r.arrayBuffer());
    const reader = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (opts.max && got > opts.max) { reader.cancel().catch(() => {}); throw failure('too_big', T('vw.tooBig', fmtSize(got), fmtSize(opts.max)), { size: got }); }
      chunks.push(value);
      if (opts.onProgress) opts.onProgress(got, total);
    }
    const out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  /** Vista previa generada por el servidor (ffmpeg, ImageMagick, LibreOffice, pandoc, ffprobe). */
  async function serverPreview(file, kind, signal) {
    const caps = await serverCaps();
    if (!caps.serverTools) throw failure('tools_disabled', T('vw.serverOff'));
    if (!(caps.previewKinds || {})[kind] && kind !== 'probe') throw failure('tool_missing', T('vw.serverMissing', kind));
    const r = await fetch(apiUrl('drive/preview', { id: file.id, as: kind }), { credentials: 'include', signal });
    if (!r.ok) throw await readError(r);
    return kind === 'probe' ? r.json() : r.blob();
  }

  /* ---------- DOM ---------- */
  const icon = (n) => '<span class="material-symbols-outlined" aria-hidden="true">' + n + '</span>';
  function btn(cls, ic, label, extra?) { return '<button type="button" class="vw-btn ' + cls + '" aria-label="' + esc(label) + '" title="' + esc(label) + '"' + (extra || '') + '>' + icon(ic) + '</button>'; }

  function setInert(v) {
    if (v) [...document.body.children].forEach((c) => { if (c === cur.el || (c as HTMLElement).inert || /^(SCRIPT|STYLE|LINK)$/.test(c.tagName) || c.id === 'toastContainer' || c.classList.contains('lp-ring')) return; (c as HTMLElement).inert = true; cur.inerted.push(c); });
    else { cur.inerted.forEach((c) => { c.inert = false; }); cur.inerted = []; }
  }

  function open(opts) {
    close(true);
    const files = (opts.files || []).filter((f) => f && f.type !== 'folder');
    let index = files.findIndex((f) => f.id === (opts.files[opts.index] || {}).id);
    if (index < 0) index = Math.min(Math.max(0, opts.index || 0), files.length - 1);
    if (!files.length) return;
    const el = document.createElement('div');
    el.className = 'vw'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', T('vw.title'));
    el.innerHTML = '<header class="vw-head"><div class="vw-title"><span class="vw-ic material-symbols-outlined" aria-hidden="true">draft</span><span class="vw-name"></span><span class="vw-meta"></span></div>' +
      '<div class="vw-nav">' + btn('vw-prev', 'chevron_left', T('vw.prev')) + '<span class="vw-count" aria-live="polite"></span>' + btn('vw-next', 'chevron_right', T('vw.next')) + '</div>' +
      '<div class="vw-actions"><span class="vw-slot"></span>' + btn('vw-dl', 'download', T('vw.download')) + btn('vw-drive', 'open_in_new', T('vw.openDrive')) + btn('vw-cfg', 'tune', T('vw.settings'), ' aria-haspopup="true" aria-expanded="false"') + btn('vw-x', 'close', T('vw.close')) + '</div></header>' +
      '<div class="vw-cfgpop" hidden></div><div class="vw-body" tabindex="-1"></div><footer class="vw-foot"><span class="vw-status" role="status" aria-live="polite"></span></footer>';
    document.body.append(el);
    document.body.classList.add('vw-open');
    cur = { el, files, index, token: 0, abort: null, destroy: null, opener: document.activeElement, inerted: [], helpers: opts.helpers || {}, onClose: opts.onClose };
    setInert(true);
    const q = (s) => el.querySelector(s);
    q('.vw-x').addEventListener('click', () => close());
    q('.vw-prev').addEventListener('click', () => go(-1));
    q('.vw-next').addEventListener('click', () => go(1));
    q('.vw-dl').addEventListener('click', () => { const a = document.createElement('a'); a.href = apiUrl('drive/content', { id: cur.files[cur.index].id, download: 1 }); a.download = ''; document.body.append(a); a.click(); a.remove(); });
    q('.vw-drive').addEventListener('click', () => { const f = cur.files[cur.index]; if (cur.helpers.openInDrive) cur.helpers.openInDrive(f); else window.open(f.webViewLink || ('https://drive.google.com/file/d/' + encodeURIComponent(f.id) + '/view'), '_blank', 'noopener'); });
    q('.vw-cfg').addEventListener('click', toggleCfg);
    el.addEventListener('keydown', onKey);
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    requestAnimationFrame(() => el.classList.add('show'));
    show(index);
    q('.vw-body').focus({ preventScroll: true });
  }

  function toggleCfg() {
    const pop = cur.el.querySelector('.vw-cfgpop'), b = cur.el.querySelector('.vw-cfg');
    if (!pop.hidden) { pop.hidden = true; b.setAttribute('aria-expanded', 'false'); return; }
    pop.innerHTML = '<label>' + esc(T('vw.limit')) + ' <select class="vw-limit">' + LIMITS_MB.map((m) => '<option value="' + m + '"' + (m === cfg.maxMB ? ' selected' : '') + '>' + m + ' MB</option>').join('') + '</select></label>';
    pop.hidden = false; b.setAttribute('aria-expanded', 'true');
    pop.querySelector('select').addEventListener('change', (e) => { cfg = { maxMB: +e.target.value }; saveCfg(cfg); pop.hidden = true; b.setAttribute('aria-expanded', 'false'); show(cur.index); });
    pop.querySelector('select').focus();
  }

  function onKey(e) {
    if (!cur) return;
    const tag = (e.target && e.target.tagName) || '';
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (e.target && e.target.isContentEditable);
    if (e.key === 'Escape') { const pop = cur.el.querySelector('.vw-cfgpop'); if (!pop.hidden) { pop.hidden = true; cur.el.querySelector('.vw-cfg').setAttribute('aria-expanded', 'false'); } else close(); e.preventDefault(); e.stopPropagation(); return; }
    if (!typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey && !(e.target.closest && e.target.closest('[data-vw-keys]'))) { go(e.key === 'ArrowLeft' ? -1 : 1); e.preventDefault(); return; }
    if (e.key === 'Tab') { // el foco se queda dentro del visor
      const f = [...cur.el.querySelectorAll('button:not([disabled]),[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.hidden && !x.closest('[hidden]') && !x.disabled);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (!cur.el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }

  function go(d) {
    if (!cur || cur.files.length < 2) return;
    const n = (cur.index + d + cur.files.length) % cur.files.length;
    show(n);
  }

  function close(silent?) {
    if (!cur) return;
    const c = cur; cur = null;
    try { if (c.abort) c.abort.abort(); } catch (_) { /* noop */ }
    try { if (c.destroy) c.destroy(); } catch (e) { console.error(e); }
    c.inerted.forEach((x) => { x.inert = false; });
    document.body.classList.remove('vw-open');
    c.el.classList.remove('show'); c.el.remove();
    if (!silent) { try { if (c.opener && c.opener.focus) c.opener.focus({ preventScroll: true }); } catch (_) { /* noop */ } if (c.onClose) c.onClose(); }
  }

  /* ---------- mostrar un archivo ---------- */
  async function show(i) {
    const c = cur; if (!c) return;
    c.index = i; const my = ++c.token;
    try { if (c.abort) c.abort.abort(); } catch (_) { /* noop */ }
    try { if (c.destroy) c.destroy(); } catch (e) { console.error(e); }
    c.destroy = null; c.abort = new AbortController();
    const file = c.files[i], FT = window.LPFileTypes;
    const info = FT ? FT.info(file.name, file.mime) : { ext: '', prev: 'none', icon: 'draft', color: '', cat: 'other', label: '' };
    const q = (s) => c.el.querySelector(s);
    q('.vw-name').textContent = file.name; q('.vw-ic').textContent = info.icon; q('.vw-ic').style.color = info.color ? '#' + info.color : '';
    q('.vw-meta').textContent = [info.label, file.size ? fmtSize(+file.size) : ''].filter(Boolean).join(' · ');
    q('.vw-count').textContent = c.files.length > 1 ? T('vw.counter', i + 1, c.files.length) : '';
    q('.vw-prev').disabled = q('.vw-next').disabled = c.files.length < 2;
    q('.vw-slot').innerHTML = ''; q('.vw-status').textContent = '';
    const body = q('.vw-body'); body.innerHTML = ''; body.className = 'vw-body'; body.scrollTop = 0;
    body.innerHTML = '<div class="vw-loading" role="status"><span class="vw-spin" aria-hidden="true"></span><span class="vw-loadtxt">' + esc(T('vw.loading')) + '</span></div>';
    const route = pick(info, file);
    const ctx = makeCtx(c, my, file, info, route, body);
    try {
      const mod = await window.LPExt.load(GROUP[route.viewer] || 'vw-basic');
      if (!alive(c, my)) return;
      const inst = await mod.render(route.viewer, ctx);
      if (!alive(c, my)) { if (inst && inst.destroy) inst.destroy(); return; }
      c.destroy = inst && inst.destroy ? inst.destroy : null;
      const ld = body.querySelector('.vw-loading'); if (ld) ld.remove();
    } catch (e) {
      if (!alive(c, my) || (e && e.name === 'AbortError')) return;
      console.error(e);
      ctx.fail(e);
    }
  }
  const alive = (c, my) => cur === c && c.token === my;

  /** Contexto que reciben los visores. */
  function makeCtx(c, my, file, info, route, body) {
    const signal = c.abort.signal;
    const ctx = {
      file, info, route, body, signal, T, esc, icon, fmtSize, apiUrl, cfg, MB, helpers: c.helpers,
      parse: window.LPViewParse, ext: window.LPExt,
      maxBytes: () => cfg.maxMB * MB,
      alive: () => alive(c, my),
      status: (t) => { if (alive(c, my)) c.el.querySelector('.vw-status').textContent = t || ''; },
      actions: (html) => { if (alive(c, my)) c.el.querySelector('.vw-slot').innerHTML = html; return c.el.querySelector('.vw-slot'); },
      contentUrl: (extra) => apiUrl('drive/content', Object.assign({ id: file.id }, extra || {})),
      bytes: (o) => fetchBytes(file, signal, Object.assign({ max: cfg.maxMB * MB, onProgress: (g, t) => { const lt = body.querySelector('.vw-loadtxt'); if (lt) lt.textContent = t ? T('vw.loadingMB', (g / MB).toFixed(1), (t / MB).toFixed(1)) : T('vw.loadingMBn', (g / MB).toFixed(1)); } }, o || {})),
      /** Para formatos grandes (zip, vídeo…): solo los bytes [a, b). */
      range: (a, b) => fetchBytes(file, signal, { range: [a, b] }),
      server: (kind) => serverPreview(file, kind, signal),
      serverCaps,
      setBody: (node) => { const ld = body.querySelector('.vw-loading'); if (ld) ld.remove(); body.append(node); },
      done: () => { const ld = body.querySelector('.vw-loading'); if (ld) ld.remove(); },
      script: (p) => window.LPExt.script(p), esm: (p) => window.LPExt.esm(p), url: (p) => window.LPExt.url(p),
      sibling: (name) => c.files.find((f) => f.name === name),
      /** Tarjeta de error con alternativas. */
      fail: (e, extra?) => {
        if (!alive(c, my)) return;
        const code = (e && e.code) || 'generic';
        const msg = code === 'too_big' ? e.message : code === 'encrypted' ? T('vw.err.encrypted') : code === 'unsupported' || code === 'bad_format' ? (e.message || T('vw.err.badFormat')) : (e && e.message) || T('vw.err.generic');
        body.innerHTML = '';
        const card = document.createElement('div'); card.className = 'vw-fail'; card.setAttribute('role', 'alert');
        card.innerHTML = '<span class="material-symbols-outlined vw-fail-ic" aria-hidden="true">' + (code === 'too_big' ? 'unarchive' : 'error') + '</span><p class="vw-fail-msg"></p><div class="vw-fail-act"></div>';
        card.querySelector('.vw-fail-msg').textContent = msg;
        const act = card.querySelector('.vw-fail-act');
        const add = (label, fn, primary?) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'vw-pill' + (primary ? ' primary' : ''); b.textContent = label; b.addEventListener('click', fn); act.append(b); return b; };
        const canServer = route.kind && code !== 'too_big' && code !== 'encrypted' && !(extra && extra.noServer);
        if (code === 'too_big') {
          const next = LIMITS_MB.find((m) => m * MB > (e.size || 0));
          if (next && next !== cfg.maxMB) add(T('vw.raiseLimit', next), () => { cfg = { maxMB: next }; saveCfg(cfg); show(c.index); }, true);
        }
        if (canServer && code !== 'tools_disabled' && code !== 'tool_missing') add(T('vw.tryServer'), () => { c.serverFor = c.serverFor || {}; c.serverFor[file.id] = true; show(c.index); }, true);
        add(T('vw.download'), () => c.el.querySelector('.vw-dl').click());
        add(T('vw.openDrive'), () => c.el.querySelector('.vw-drive').click());
        body.append(card);
        const st = c.el.querySelector('.vw-status'); st.textContent = '';
      },
    };
    // «Intentar con el servidor» vuelve a abrir el archivo forzando la ruta de servidor
    if (c.serverFor && c.serverFor[file.id]) ctx.route.viaServer = true;
    return ctx;
  }

  /** Visores ya implementados (el resto cae al visor antiguo o a «sin vista previa»). Se amplía al añadir visores en vw-*.js. */
  const IMPLEMENTED = new Set([
    'image', 'imgdecode', 'media', 'font', 'html', 'embed', 'srvhtml', 'text', 'md', 'hex', 'cert', 'secret', 'none',
    'tree', 'table', 'subs', 'cards', 'playlist', 'rtf', 'midi', 'gcode', 'geo', 'ipynb',
    'pdf', 'docx', 'sheet', 'office', 'pptx', 'epub', 'sqlite', 'parquet', 'npy',
    'archive', 'comic', 'gz', 'three',
  ]);
  window.LPViewer = { open, close, isOpen: () => !!cur, supports: (id) => IMPLEMENTED.has(id), config: () => Object.assign({}, cfg), _t: { pick, GROUP, TREE_EXT, LIMITS_MB, fmtSize, IMPLEMENTED } };
})();
