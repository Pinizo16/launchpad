/**
 * Launchpad — visores básicos del Bloque 4 (se cargan al abrir un archivo de estas familias; ver viewer.js).
 *   LPVwBasic.render(viewerId, ctx) → Promise<{ destroy }|void>
 * Regla de oro: el contenido del archivo es de terceros. Se muestra como texto (textContent), como imagen/medio del navegador o
 * en un iframe con sandbox y CSP propia (sin scripts, sin red). Nunca se inserta con innerHTML sin sanear.
 */
(function () {
  'use strict';

  const h = (tag, attrs?, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v === false || v == null) continue; if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v); }
    for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  };
  const pill = (label, fn, primary?, ic?) => h('button', { type: 'button', class: 'vw-pill' + (primary ? ' primary' : ''), onclick: fn }, ic ? h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: ic }) : null, label);
  const tool = (ic, label, fn, extra?) => h('button', Object.assign({ type: 'button', class: 'vw-btn', 'aria-label': label, title: label, onclick: fn }, extra || {}), h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: ic }));
  const MB = 1048576;
  const toBlobUrl = (blob) => URL.createObjectURL(blob);

  /* CSP que se pone DENTRO de los iframes de contenido de terceros: sin scripts, sin conexiones, imágenes solo incrustadas (data:) salvo permiso */
  const frameCsp = (imgs) => "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:" + (imgs ? ' https:' : '') + '; base-uri \'none\'; form-action \'none\'';
  function sandboxFrame(html, opts) {
    opts = opts || {};
    const doc = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + frameCsp(opts.remoteImages) + '">' +
      '<base target="_blank"><style>:root{color-scheme:light dark}body{font:15px/1.55 system-ui,sans-serif;margin:16px;word-wrap:break-word}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #8884;padding:4px 8px}pre{white-space:pre-wrap}a{color:#3e63dd}</style>' + html;
    const f = h('iframe', { class: 'vw-frame', sandbox: '', referrerpolicy: 'no-referrer', title: opts.title || '' });
    f.srcdoc = doc; // sandbox vacío: sin scripts, sin formularios, sin mismo origen
    return f;
  }
  const decode = (bytes, enc?) => {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    return new TextDecoder(enc || 'utf-8').decode(bytes);
  };
  const looksBinary = (b) => { const n = Math.min(b.length, 8192); let nul = 0; for (let i = 0; i < n; i++) if (b[i] === 0) nul++; return nul > 0 && !(b[0] === 0xff && b[1] === 0xfe) && !(b[0] === 0xfe && b[1] === 0xff); };

  /* ---------------- resaltado de sintaxis (highlight.js vendorizado, por lenguaje y bajo demanda) ---------------- */
  const HL = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', json5: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', pyi: 'python', rb: 'ruby', php: 'php', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust', swift: 'swift', dart: 'dart', scala: 'scala', groovy: 'groovy', gradle: 'gradle', clj: 'clojure', erl: 'erlang', ex: 'elixir', exs: 'elixir', hs: 'haskell', ml: 'ocaml', nim: 'nim', zig: 'rust', jl: 'julia', r: 'r', pl: 'perl', coffee: 'coffeescript', f90: 'fortran', v: 'verilog', vhd: 'vhdl', asm: 'x86asm', sol: 'javascript', svelte: 'xml', vue: 'xml', graphql: 'graphql', proto: 'protobuf', tf: 'ini', css: 'css', scss: 'scss', less: 'less', sh: 'bash', bash: 'bash', zsh: 'bash', bat: 'dos', cmd: 'dos', ps1: 'powershell', vbs: 'vbscript', mk: 'makefile', cmake: 'cmake', md: 'markdown', markdown: 'markdown', html: 'xml', htm: 'xml', xml: 'xml', json: 'json', jsonl: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', env: 'bash', properties: 'properties', sql: 'sql', tex: 'latex', wat: 'wasm', lua: 'lua', diff: 'diff', adoc: 'asciidoc', nix: 'nix', lock: 'ini', desktop: 'ini', rst: 'plaintext', org: 'plaintext', log: 'plaintext', txt: 'plaintext' };
  const HL_NAMES = { dockerfile: 'dockerfile', makefile: 'makefile', '.gitignore': 'plaintext', '.editorconfig': 'ini' };
  const HL_EXTRA = new Set(['dart', 'dockerfile', 'elixir', 'erlang', 'fortran', 'gradle', 'groovy', 'haskell', 'julia', 'clojure', 'coffeescript', 'cmake', 'nim', 'ocaml', 'powershell', 'protobuf', 'scala', 'verilog', 'vhdl', 'vbscript', 'nix', 'asciidoc', 'latex', 'properties', 'nginx', 'x86asm']);
  function hlLang(info, name) { const n = String(name || '').toLowerCase(); return HL_NAMES[n] || (n.startsWith('dockerfile') ? 'dockerfile' : '') || HL[info.ext] || ''; }
  async function highlight(ctx, code, lang) {
    if (!lang || lang === 'plaintext') return null;
    try {
      await ctx.script('vendor/highlight/highlight.min.js');
      const hl = window.hljs; if (!hl) return null;
      if (!hl.getLanguage(lang) && HL_EXTRA.has(lang)) await ctx.script('vendor/highlight/languages/' + lang + '.min.js');
      if (!hl.getLanguage(lang)) return null;
      return hl.highlight(code, { language: lang, ignoreIllegals: true }).value; // hljs escapa el HTML del código
    } catch (e) { console.warn('resaltado', e); return null; }
  }

  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = t; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return Promise.resolve();
  }

  /** Busca `term` (sin distinguir mayúsculas) en `root`: selecciona la coincidencia n-ésima y la lleva a la vista. → nº de coincidencias */
  function findIn(root, term, n) {
    const sel = window.getSelection(); if (sel) sel.removeAllRanges();
    if (!term) return 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = []; let full = '';
    for (let nd; (nd = walker.nextNode());) { nodes.push({ nd, start: full.length }); full += nd.nodeValue; }
    const low = full.toLowerCase(), t = term.toLowerCase(), hits = [];
    for (let i = low.indexOf(t); i >= 0 && hits.length < 100000; i = low.indexOf(t, i + t.length)) hits.push(i);
    if (!hits.length) return 0;
    const at = hits[((n % hits.length) + hits.length) % hits.length];
    const find = (pos) => { for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k].start <= pos) return { node: nodes[k].nd, off: pos - nodes[k].start }; return null; };
    const a = find(at), b = find(at + t.length - 1);
    if (a && b) { const r = document.createRange(); r.setStart(a.node, a.off); r.setEnd(b.node, Math.min(b.node.nodeValue.length, b.off + 1)); sel.addRange(r); const el = a.node.parentElement; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest' }); }
    return hits.length;
  }

  /* ============================== IMÁGENES ============================== */
  function zoomable(ctx, makeEl, onReady?) {
    const wrap = h('div', { class: 'vw-imgwrap', tabindex: '0', 'data-vw-keys': '' });
    const el = makeEl(); el.classList.add('vw-img');
    let mode = 'fit', z = 1;
    const apply = () => { el.style.maxWidth = mode === 'fit' ? '100%' : 'none'; el.style.maxHeight = mode === 'fit' ? '100%' : 'none'; el.style.width = mode === 'fit' ? '' : (el.naturalWidth || el.width) * z + 'px'; el.style.height = mode === 'fit' ? '' : 'auto'; wrap.classList.toggle('zoomed', mode !== 'fit'); };
    const set = (m, zz?) => { mode = m; z = Math.min(16, Math.max(0.05, zz || 1)); apply(); };
    ctx.actions('').append(
      tool('fit_screen', ctx.T('vw.img.fit'), () => set('fit')), tool('zoom_in', ctx.T('vw.img.zoomIn'), () => set('zoom', (mode === 'fit' ? 1 : z) * 1.25)),
      tool('zoom_out', ctx.T('vw.img.zoomOut'), () => set('zoom', (mode === 'fit' ? 1 : z) / 1.25)), tool('pin', ctx.T('vw.img.actual'), () => set('zoom', 1)));
    wrap.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); set('zoom', (mode === 'fit' ? 1 : z) * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });
    wrap.addEventListener('dblclick', () => (mode === 'fit' ? set('zoom', 1) : set('fit')));
    wrap.addEventListener('keydown', (e) => { if (e.key === '+' || e.key === '=') set('zoom', (mode === 'fit' ? 1 : z) * 1.25); else if (e.key === '-') set('zoom', (mode === 'fit' ? 1 : z) / 1.25); else if (e.key === '0') set('fit'); else if (e.key === '1') set('zoom', 1); });
    wrap.append(el); apply();
    if (onReady) onReady(el, wrap);
    return wrap;
  }
  async function viewImage(ctx) {
    const info = ctx.info; let blobUrl = null;
    const mount = (src) => new Promise<void>((resolve, reject) => {
      const wrap = zoomable(ctx, () => h('img', { alt: ctx.file.name, decoding: 'async' }), (img) => {
        img.addEventListener('load', () => { ctx.status(img.naturalWidth + ' × ' + img.naturalHeight + ' px'); resolve(); });
        img.addEventListener('error', () => reject(new Error('img')));
        img.src = src;
      });
      ctx.body.querySelectorAll('.vw-imgwrap').forEach((x) => x.remove()); ctx.setBody(wrap);
    });
    if (!ctx.route.viaServer) {
      try { await mount(ctx.contentUrl()); return { destroy() {} }; } catch (_) { /* el navegador no lo entiende: se prueba la ruta de servidor */ }
    }
    try {
      const blob = await ctx.server('image'); blobUrl = toBlobUrl(blob); await mount(blobUrl);
      ctx.status(ctx.T('vw.viaServer') + ' · ' + ctx.body.querySelector('img').naturalWidth + ' × ' + ctx.body.querySelector('img').naturalHeight + ' px');
      return { destroy() { if (blobUrl) URL.revokeObjectURL(blobUrl); } };
    } catch (e) { if (blobUrl) URL.revokeObjectURL(blobUrl); throw e.code ? e : Object.assign(new Error(ctx.T('vw.img.cannot')), { code: 'unsupported' }); }
  }
  /** Formatos raros: decodificadores propios (PNM, TGA, PCX, XBM, XPM, WBMP, FITS, HDR, PSD, ICNS, DDS), TIFF con UTIF; si no, servidor. */
  async function viewImgDecode(ctx) {
    const ext = ctx.info.ext; let blobUrl = null;
    const P = ctx.parse.images;
    const tryClient = async () => {
      const bytes = await ctx.bytes();
      let r = null;
      if (ext === 'tif' || ext === 'tiff') {
        await ctx.script('vendor/bundles/data-parsers.js');
        const U = window.LPData.UTIF, ifds = U.decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        if (!ifds.length) throw Object.assign(new Error(ctx.T('vw.img.cannot')), { code: 'unsupported' });
        U.decodeImage(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), ifds[0]);
        r = { width: ifds[0].width, height: ifds[0].height, rgba: new Uint8ClampedArray(U.toRGBA8(ifds[0])), pages: ifds.length };
      } else r = P.decode(ext, bytes);
      return r;
    };
    if (!ctx.route.viaServer) {
      try {
        const r = await tryClient();
        if (r) {
          let node;
          if (r.png) { blobUrl = toBlobUrl(new Blob([r.png], { type: 'image/png' })); node = zoomable(ctx, () => h('img', { alt: ctx.file.name, src: blobUrl }), (img) => img.addEventListener('load', () => ctx.status(img.naturalWidth + ' × ' + img.naturalHeight + ' px'))); }
          else {
            const cv = h('canvas', { width: r.width, height: r.height, role: 'img', 'aria-label': ctx.file.name });
            cv.getContext('2d').putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
            node = zoomable(ctx, () => { cv.naturalWidth = r.width; cv.naturalHeight = r.height; return cv; });
            ctx.status(r.width + ' × ' + r.height + ' px' + (r.pages > 1 ? ' · ' + ctx.T('vw.img.pages', r.pages) : ''));
          }
          ctx.setBody(node);
          return { destroy() { if (blobUrl) URL.revokeObjectURL(blobUrl); } };
        }
      } catch (e) { if (e.code === 'too_big' || e.name === 'AbortError') throw e; console.info('decodificación en cliente no posible:', e.message); }
    }
    const blob = await ctx.server('image'); blobUrl = toBlobUrl(blob);
    ctx.setBody(zoomable(ctx, () => h('img', { alt: ctx.file.name, src: blobUrl }), (img) => img.addEventListener('load', () => ctx.status(ctx.T('vw.viaServer') + ' · ' + img.naturalWidth + ' × ' + img.naturalHeight + ' px'))));
    return { destroy() { if (blobUrl) URL.revokeObjectURL(blobUrl); } };
  }

  /* ============================== VÍDEO / AUDIO ============================== */
  const MEDIA_MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska', '3gp': 'video/3gpp', mpg: 'video/mpeg', mpeg: 'video/mpeg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', adts: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav' };
  const fmtPlayerTime = (s) => (isFinite(s) && s >= 0 ? clock(s) : '0:00');
  function buildPlayerControls(kind, ctx) {
    const playBtn = h('button', { type: 'button', class: 'lp-btn lp-play', 'aria-label': ctx.T('player.playPause') }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'play_arrow' }));
    const curEl = h('span', { class: 'lp-time lp-current', text: '0:00' });
    const seekBuf = h('div', { class: 'lp-seek-buf' });
    const seekFill = h('div', { class: 'lp-seek-fill' });
    const seek = h('div', { class: 'lp-seek', role: 'slider', tabindex: '0', 'aria-label': ctx.T('player.seek') }, h('div', { class: 'lp-seek-track' }, seekBuf, seekFill));
    const durEl = h('span', { class: 'lp-time lp-duration', text: '0:00' });
    const muteBtn = h('button', { type: 'button', class: 'lp-btn lp-mute', 'aria-label': ctx.T('player.mute') }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'volume_up' }));
    const volFill = h('div', { class: 'lp-vol-fill' });
    const vol = h('div', { class: 'lp-vol', role: 'slider', tabindex: '0', 'aria-label': ctx.T('player.volume') }, h('div', { class: 'lp-vol-track' }, volFill));
    const fsBtn = kind === 'video' ? h('button', { type: 'button', class: 'lp-btn lp-fs', 'aria-label': ctx.T('player.fullscreen') }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'fullscreen' })) : null;
    return h('div', { class: 'lp-controls' + (kind === 'audio' ? ' lp-controls-audio' : '') }, playBtn, curEl, seek, durEl, muteBtn, vol, fsBtn);
  }
  function bindPlayerControls(root, media, stage) {
    const playBtn = root.querySelector('.lp-play');
    const muteBtn = root.querySelector('.lp-mute');
    const fsBtn = root.querySelector('.lp-fs');
    const seek = root.querySelector('.lp-seek');
    const seekFill = root.querySelector('.lp-seek-fill');
    const seekBuf = root.querySelector('.lp-seek-buf');
    const vol = root.querySelector('.lp-vol');
    const volFill = root.querySelector('.lp-vol-fill');
    const curEl = root.querySelector('.lp-current');
    const durEl = root.querySelector('.lp-duration');
    const playIcon = playBtn && playBtn.querySelector('.material-symbols-outlined');
    const muteIcon = muteBtn && muteBtn.querySelector('.material-symbols-outlined');
    const offs = [];
    const on = (el, ev, fn, opts?) => { if (!el) return; el.addEventListener(ev, fn, opts); offs.push(() => el.removeEventListener(ev, fn, opts)); };

    media.controls = false;
    media.removeAttribute('controls');

    const markPortrait = () => {
      if (media.tagName !== 'VIDEO') return;
      const w = media.videoWidth || 0, hh = media.videoHeight || 0;
      root.classList.toggle('portrait-video', w > 0 && hh > w);
    };
    const syncPlay = () => { if (playIcon) playIcon.textContent = media.paused ? 'play_arrow' : 'pause'; };
    const syncMute = () => {
      if (!muteIcon) return;
      muteIcon.textContent = (media.muted || media.volume === 0) ? 'volume_off' : media.volume < 0.4 ? 'volume_down' : 'volume_up';
      if (volFill) volFill.style.width = ((media.muted ? 0 : media.volume) * 100) + '%';
    };
    const syncTime = () => {
      if (curEl) curEl.textContent = fmtPlayerTime(media.currentTime);
      if (durEl) durEl.textContent = fmtPlayerTime(media.duration);
      if (seekFill) seekFill.style.width = (isFinite(media.duration) && media.duration > 0 ? (media.currentTime / media.duration) * 100 : 0) + '%';
      if (seekBuf && media.buffered && media.buffered.length && isFinite(media.duration) && media.duration > 0) {
        try { seekBuf.style.width = ((media.buffered.end(media.buffered.length - 1) / media.duration) * 100) + '%'; } catch (_) { /* noop */ }
      }
    };
    const togglePlay = () => { if (media.paused) media.play().catch(() => {}); else media.pause(); };

    on(playBtn, 'click', togglePlay);
    if (media.tagName === 'VIDEO') on(stage, 'click', (e) => { if (!e.target.closest('.lp-controls')) togglePlay(); });
    on(muteBtn, 'click', () => { media.muted = !media.muted; syncMute(); });
    on(fsBtn, 'click', () => {
      if (!document.fullscreenElement) stage.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.();
    });

    const ratioOf = (e, el) => {
      const r = el.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      return r.width > 0 ? Math.min(1, Math.max(0, x / r.width)) : 0;
    };
    let seeking = false, voling = false;
    on(seek, 'pointerdown', (e) => { seeking = true; seek.setPointerCapture?.(e.pointerId); if (isFinite(media.duration)) media.currentTime = ratioOf(e, seek) * media.duration; });
    on(seek, 'pointermove', (e) => { if (seeking && isFinite(media.duration)) media.currentTime = ratioOf(e, seek) * media.duration; });
    on(seek, 'pointerup', () => { seeking = false; });
    on(seek, 'pointercancel', () => { seeking = false; });
    on(vol, 'pointerdown', (e) => { voling = true; vol.setPointerCapture?.(e.pointerId); media.muted = false; media.volume = ratioOf(e, vol); syncMute(); });
    on(vol, 'pointermove', (e) => { if (voling) { media.muted = false; media.volume = ratioOf(e, vol); syncMute(); } });
    on(vol, 'pointerup', () => { voling = false; });
    on(vol, 'pointercancel', () => { voling = false; });

    on(media, 'loadedmetadata', () => { markPortrait(); syncTime(); });
    on(media, 'play', syncPlay);
    on(media, 'pause', syncPlay);
    on(media, 'timeupdate', syncTime);
    on(media, 'progress', syncTime);
    on(media, 'volumechange', syncMute);
    on(media, 'ended', syncPlay);

    markPortrait(); syncPlay(); syncMute(); syncTime();
    return () => { offs.forEach((f) => f()); };
  }
  async function viewMedia(ctx) {
    const kind = ctx.route.kind === 'audio' ? 'audio' : 'video';
    const root = h('div', { class: 'vw-media ' + kind + ' media-viewer media-viewer-' + kind, 'data-player': kind });
    let blobUrl = null; let infoPanel = null; let unbind = null;
    const controls = buildPlayerControls(kind, ctx);
    const makeMedia = () => h(kind, { preload: 'metadata', playsinline: true, 'aria-label': ctx.file.name });
    const el = makeMedia();
    let stage;
    if (kind === 'audio') {
      stage = h('div', { class: 'audio-stage' },
        h('div', { class: 'audio-art' }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'music_note' })),
        h('div', { class: 'audio-meta', text: ctx.file.name }),
        el,
        controls);
    } else {
      stage = h('div', { class: 'video-stage' }, el, controls);
    }
    root.append(stage);
    unbind = bindPlayerControls(root, el, stage);
    const finish = () => { ctx.setBody(root); };
    const probeBtn = pill(ctx.T('vw.media.info'), async () => {
      if (infoPanel) { infoPanel.remove(); infoPanel = null; return; }
      infoPanel = h('div', { class: 'vw-info', role: 'status' }, ctx.T('vw.loading'));
      root.append(infoPanel);
      try { renderProbe(infoPanel, await ctx.server('probe'), ctx); } catch (e) { infoPanel.textContent = e.message; }
    }, false, 'info');
    const caps = await ctx.serverCaps();
    if (caps.serverTools && (caps.previewKinds || {}).probe) ctx.actions('').append(probeBtn);
    const viaServer = async () => {
      ctx.status(ctx.T('vw.media.converting'));
      const blob = await ctx.server(kind); blobUrl = toBlobUrl(blob); el.src = blobUrl; ctx.status(ctx.T('vw.viaServer'));
    };
    const ok = new Promise<void>((resolve, reject) => {
      el.addEventListener('loadedmetadata', () => { ctx.status(kind === 'video' && el.videoWidth ? el.videoWidth + ' × ' + el.videoHeight + ' · ' + clock(el.duration) : clock(el.duration)); resolve(); }, { once: true });
      el.addEventListener('error', () => reject(new Error('media')), { once: true });
    });
    finish();
    if (ctx.route.viaServer) await viaServer();
    else {
      const mime = MEDIA_MIME[ctx.info.ext];
      el.src = ctx.contentUrl(mime ? { as: mime } : {});
      try { await ok; } catch (_) {
        // el navegador no reproduce este códec/contenedor: se pide una versión convertida al servidor (si se puede)
        const e2 = makeMedia();
        if (unbind) unbind();
        stage.replaceChild(e2, el);
        unbind = bindPlayerControls(root, e2, stage);
        const again = new Promise((res, rej) => { e2.addEventListener('loadedmetadata', res, { once: true }); e2.addEventListener('error', () => rej(new Error('media')), { once: true }); });
        try { ctx.status(ctx.T('vw.media.converting')); const blob = await ctx.server(kind); blobUrl = toBlobUrl(blob); e2.src = blobUrl; await again; ctx.status(ctx.T('vw.viaServer') + ' · ' + (kind === 'video' && e2.videoWidth ? e2.videoWidth + ' × ' + e2.videoHeight + ' · ' : '') + clock(e2.duration)); }
        catch (e) { throw e.code ? e : Object.assign(new Error(ctx.T('vw.media.cannot')), { code: 'unsupported' }); }
      }
    }
    return { destroy() { if (unbind) unbind(); root.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch (_) { /* noop */ } }); if (blobUrl) URL.revokeObjectURL(blobUrl); } };
  }
  const clock = (s) => (isFinite(s) ? (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, '0') + ':' + String(Math.floor(s) % 60).padStart(2, '0') : '');
  function renderProbe(el, p, ctx) {
    el.textContent = '';
    const row = (k, v) => v ? h('tr', {}, h('th', { text: k }), h('td', { text: String(v) })) : null;
    const t = h('table', { class: 'vw-kv' }, row(ctx.T('vw.media.format'), p.format), row(ctx.T('vw.media.duration'), p.duration ? clock(+p.duration) : ''), row(ctx.T('vw.media.bitrate'), p.bitRate ? Math.round(p.bitRate / 1000) + ' kb/s' : ''), row(ctx.T('vw.media.size'), p.size ? ctx.fmtSize(+p.size) : ''));
    el.append(t);
    (p.streams || []).forEach((s, i) => el.append(h('div', { class: 'vw-stream' }, h('strong', { text: '#' + i + ' ' + (s.type || '') }), ' ' + [s.codec, s.profile, s.width ? s.width + '×' + s.height : '', s.fps && s.fps !== '0/0' ? s.fps.replace(/\/1$/, '') + ' fps' : '', s.sampleRate ? s.sampleRate + ' Hz' : '', s.channels ? s.channels + ' ch' : '', s.lang].filter(Boolean).join(' · '))));
    Object.entries(p.tags || {}).forEach(([k, v]) => el.append(h('div', { class: 'vw-tag' }, h('em', { text: k }), ': ', v)));
  }

  /* ============================== FUENTES ============================== */
  async function viewFont(ctx) {
    const bytes = await ctx.bytes(); const fam = 'vwfont' + Math.random().toString(36).slice(2, 8);
    let meta = ({} as Record<string, any>); try { meta = await ctx.parse.font.meta(bytes); } catch (_) { /* woff2 u otro: se intenta igualmente cargarla */ }
    const face = new FontFace(fam, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); // ArrayBuffer: no pasa por font-src
    try { await face.load(); } catch (e) { throw Object.assign(new Error(ctx.T('vw.font.cannot')), { code: 'unsupported' }); }
    document.fonts.add(face);
    const sample = h('div', { class: 'vw-fontsample', contenteditable: 'true', spellcheck: 'false', role: 'textbox', 'aria-label': ctx.T('vw.font.sample'), style: "font-family:'" + fam + "';font-size:48px" }, ctx.T('vw.font.sampleText'));
    const size = h('input', { type: 'range', min: '12', max: '160', value: '48', 'aria-label': ctx.T('vw.font.size'), oninput: (e) => { sample.style.fontSize = e.target.value + 'px'; } });
    const kv = h('table', { class: 'vw-kv' });
    [[ctx.T('vw.font.family'), meta.family], [ctx.T('vw.font.style'), meta.style], [ctx.T('vw.font.full'), meta.fullName], [ctx.T('vw.font.version'), meta.version], [ctx.T('vw.font.glyphs'), meta.glyphs], [ctx.T('vw.font.weight'), meta.weight], [ctx.T('vw.font.format'), (meta.format || ctx.info.ext).toUpperCase()], [ctx.T('vw.font.copyright'), meta.copyright]].forEach(([k, v]) => { if (v) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: String(v) }))); });
    const grid = h('div', { class: 'vw-glyphs', style: "font-family:'" + fam + "'", role: 'list' });
    let n = 0;
    for (const [a, z] of meta.ranges || []) { for (let c = a; c <= z && n < 1500; c++) { if (c < 32 || (c >= 127 && c < 160)) continue; grid.append(h('span', { role: 'listitem', title: 'U+' + c.toString(16).toUpperCase().padStart(4, '0'), text: String.fromCodePoint(c) })); n++; } if (n >= 1500) break; }
    ctx.setBody(h('div', { class: 'vw-font' }, h('div', { class: 'vw-fontbar' }, h('label', {}, ctx.T('vw.font.size') + ' ', size), h('small', { text: n >= 1500 ? ctx.T('vw.font.first', 1500) : '' })), sample, kv, n ? h('h3', { text: ctx.T('vw.font.chars') }) : null, n ? grid : null));
    return { destroy() { document.fonts.delete(face); } };
  }

  /* ============================== HTML / Google Docs / servidor→HTML ============================== */
  async function viewHtml(ctx) {
    const bytes = await ctx.bytes(); const src = decode(bytes);
    let remote = false, source = false;
    const holder = h('div', { class: 'vw-htmlwrap' });
    const draw = () => {
      holder.textContent = '';
      if (source) { const pre = h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text: src }); holder.append(pre); }
      else holder.append(sandboxFrame(src.replace(/<\/?(?:html|head|body)[^>]*>/gi, ''), { remoteImages: remote, title: ctx.file.name }));
    };
    ctx.actions('').append(pill(ctx.T('vw.html.source'), (e) => { source = !source; e.currentTarget.classList.toggle('primary', source); draw(); }), pill(ctx.T('vw.html.remote'), (e) => { remote = !remote; e.currentTarget.classList.toggle('primary', remote); draw(); }, false, 'image'));
    ctx.status(ctx.T('vw.html.note'));
    draw(); ctx.setBody(holder);
  }
  async function viewEmbed(ctx) { // documentos de Google: el servidor los exporta con CSP «sandbox»
    const f = h('iframe', { class: 'vw-frame', src: ctx.contentUrl(), title: ctx.file.name, referrerpolicy: 'no-referrer' });
    ctx.setBody(h('div', { class: 'vw-htmlwrap' }, f));
  }
  async function viewSrvHtml(ctx) { // pandoc en servidor → HTML aislado; si no hay, el texto tal cual
    try {
      const blob = await ctx.server('html'); const html = await blob.text();
      ctx.status(ctx.T('vw.viaServer'));
      ctx.setBody(h('div', { class: 'vw-htmlwrap' }, sandboxFrame(html, { title: ctx.file.name })));
    } catch (e) {
      if (ctx.route.fallback === 'text' && e.code !== 'too_big') { ctx.status(ctx.T('vw.srvhtml.asText')); return viewText(ctx); }
      throw e;
    }
  }

  /* ============================== TEXTO / CÓDIGO ============================== */
  async function viewText(ctx, forced?) {
    const size = +ctx.file.size || 0, CH = 2 * MB;
    const first = await ctx.bytes(size > CH ? { range: [0, CH] } : {});
    if (!forced && looksBinary(first)) { ctx.status(ctx.T('vw.text.binary')); return viewHex(ctx); }
    const dec = new TextDecoder(first[0] === 0xff && first[1] === 0xfe ? 'utf-16le' : 'utf-8'); let text = dec.decode(first.subarray(first[0] === 0xff && first[1] === 0xfe ? 2 : 0), { stream: size > CH });
    const lang = hlLang(ctx.info, ctx.file.name);
    const pre = h('pre', { class: 'vw-code', tabindex: '0', 'data-vw-keys': '' }); const code = h('code'); pre.append(code);
    const gutter = h('pre', { class: 'vw-gutter', 'aria-hidden': 'true' });
    const scroller = h('div', { class: 'vw-codewrap' }, gutter, pre);
    let loaded = first.length, wrap = false, hits = 0, cursor = 0;
    const paint = async () => {
      const html = text.length <= 400000 ? await highlight(ctx, text, lang) : null;
      if (html !== null) code.innerHTML = html; else code.textContent = text; // innerHTML solo con la salida de highlight.js (escapa el código)
      const n = text.split('\n').length; gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    };
    await paint();
    const search = h('input', { type: 'search', class: 'vw-search', placeholder: ctx.T('vw.text.search'), 'aria-label': ctx.T('vw.text.search') });
    const count = h('span', { class: 'vw-hits', 'aria-live': 'polite' });
    const doFind = (step) => { const t = search.value; if (!t) { hits = 0; count.textContent = ''; findIn(pre, '', 0); return; } cursor += step; hits = findIn(pre, t, cursor); count.textContent = hits ? (((cursor % hits) + hits) % hits + 1) + '/' + hits : ctx.T('vw.text.none'); };
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doFind(e.shiftKey ? -1 : 1); } });
    search.addEventListener('input', () => { cursor = 0; doFind(0); });
    const bar = h('div', { class: 'vw-toolbar' }, search, count,
      tool('keyboard_arrow_up', ctx.T('vw.text.prev'), () => doFind(-1)), tool('keyboard_arrow_down', ctx.T('vw.text.next'), () => doFind(1)),
      tool('wrap_text', ctx.T('vw.text.wrap'), (e) => { wrap = !wrap; scroller.classList.toggle('wrap', wrap); e.currentTarget.setAttribute('aria-pressed', wrap); }, { 'aria-pressed': 'false' }),
      tool('content_copy', ctx.T('vw.text.copy'), () => copyText(text).then(() => ctx.status(ctx.T('vw.text.copied')), () => ctx.status(ctx.T('vw.text.copyFail')))),
      h('span', { class: 'vw-lang', text: lang || ctx.info.label || '' }));
    const root = h('div', { class: 'vw-text' }, bar, scroller);
    const runType = ctx.info.run || '';
    let runnerFrame = null;
    if (runType === 'js' || runType === 'ts' || runType === 'lua' || runType === 'wasm' || runType === 'html' || runType === 'python') {
      const consoleBox = h('div', { class: 'vw-console', hidden: true });
      const outPre = h('pre', { class: 'vw-code-plain' });
      const closeOut = tool('close', ctx.T('vw.close'), () => { consoleBox.hidden = true; });
      consoleBox.append(h('div', { class: 'vw-toolbar' }, h('strong', { text: 'Salida (sandbox aislado)' }), closeOut), outPre);
      root.append(consoleBox);
      const showOut = (txt, isErr) => { consoleBox.hidden = false; outPre.textContent = txt; outPre.classList.toggle('vw-err', !!isErr); };
      const runInSandbox = (code) => new Promise((resolve) => {
        if (runnerFrame) { runnerFrame.remove(); runnerFrame = null; }
        const f = h('iframe', { sandbox: 'allow-scripts', src: 'sandbox/sandbox.html', style: 'display:none', title: 'sandbox' });
        runnerFrame = f;
        const id = Math.floor(Math.random() * 1e9);
        const timer = setTimeout(() => { window.removeEventListener('message', onMsg); resolve({ ok: false, logs: [], error: 'Timeout (5 s)' }); }, 7000);
        const onMsg = (ev) => {
          const d = ev.data || {};
          if (d.source !== 'lp-ai-sandbox') return;
          if (d.ready) { f.contentWindow.postMessage({ id, code, timeout: 5000 }, '*'); return; }
          if (d.id === id) { clearTimeout(timer); window.removeEventListener('message', onMsg); resolve(d); }
        };
        window.addEventListener('message', onMsg);
        document.body.append(f);
      });
      const label = runType === 'html' ? 'Vista previa' : runType === 'wasm' ? 'Inspeccionar WASM' : runType === 'python' ? 'Python (no incluido)' : 'Ejecutar';
      const runBtn = pill(label, async () => {
        if (runType === 'python') { showOut('Pyodide (Python en WASM, ~12 MB) no está incluido aún en app/vendor.', false); return; }
        if (runType === 'html') {
          consoleBox.hidden = false; outPre.textContent = ''; outPre.classList.remove('vw-err');
          const html = ctx.info.ext === 'css' || ctx.info.ext === 'scss' || ctx.info.ext === 'less'
            ? '<style>' + text.replace(/<\/style/gi, '') + '</style><h1>Vista previa</h1><p>Texto de ejemplo con los estilos cargados.</p><button>Botón</button>'
            : text;
          const prevF = consoleBox.querySelector('iframe'); if (prevF) prevF.remove();
          consoleBox.append(sandboxFrame(html, { title: ctx.file.name }));
          return;
        }
        if (runType === 'wasm') {
          try {
            const raw = await ctx.bytes({ max: 10 * MB });
            const mod = await WebAssembly.compile(raw);
            const ex = WebAssembly.Module.exports(mod).map((e) => e.kind + ' ' + e.name).join('\n') || '(sin exports)';
            const im = WebAssembly.Module.imports(mod).map((e) => e.kind + ' ' + e.module + '.' + e.name).join('\n') || '(sin imports)';
            showOut('Exports:\n' + ex + '\n\nImports:\n' + im, false);
          } catch (e) { showOut('Error WASM: ' + e.message, true); }
          return;
        }
        runBtn.disabled = true;
        try {
          let code = text;
          if (runType === 'ts' || ctx.info.ext === 'jsx') {
            await ctx.script('vendor/bundles/sucrase.js');
            const transforms = ctx.info.ext === 'jsx' ? ['jsx'] : ctx.info.ext === 'tsx' ? ['typescript', 'jsx'] : ['typescript'];
            code = window.LPSucrase.transform(text, { transforms }).code;
          }
          if (runType === 'lua') {
            await ctx.script('vendor/lua/fengari-web.js');
            const L = window.fengari;
            const out = [];
            const wrapped = 'local __lp_out = {}\nlocal print = function(...) local t={} for i=1,select("#",...) do t[#t+1]=tostring(select(i,...)) end __lp_out[#__lp_out+1]=table.concat(t,"\\t") end\n' + text + '\nreturn table.concat(__lp_out,"\\n")';
            const res = L.load(wrapped)();
            showOut(String(res == null ? '(sin salida)' : res), false);
            return;
          }
          const r = await runInSandbox(code);
          const parts = [];
          if ((r as any).logs && (r as any).logs.length) parts.push((r as any).logs.join('\n'));
          if ((r as any).ret != null) parts.push('→ ' + (r as any).ret);
          if ((r as any).error) parts.push((r as any).error);
          showOut(parts.join('\n') || '(sin salida)', !(r as any).ok);
        } catch (e) { showOut(String(e.message || e), true); }
        finally { runBtn.disabled = false; }
      }, runType !== 'python', 'play_arrow');
      ctx.actions('').append(runBtn);
    }
    const more = h('div', { class: 'vw-more', hidden: size <= CH });
    const moreBtn = pill(ctx.T('vw.text.more'), async () => {
      moreBtn.disabled = true;
      try {
        const next = await ctx.range(loaded, Math.min(size, loaded + CH)); loaded += next.length;
        text += dec.decode(next, { stream: loaded < size }); await paint();
        update();
      } catch (e) { ctx.status(e.message); } finally { moreBtn.disabled = false; }
    }, true, 'expand_more');
    const update = () => { more.hidden = loaded >= size; more.querySelector('.vw-moretxt').textContent = ctx.T('vw.text.partial', ctx.fmtSize(loaded), ctx.fmtSize(size)); };
    more.append(h('span', { class: 'vw-moretxt' }), moreBtn); root.append(more); update();
    ctx.setBody(root);
    if (size <= CH) ctx.status(text.split('\n').length + ' ' + ctx.T('vw.text.lines'));
    return { destroy() { if (runnerFrame) { runnerFrame.remove(); runnerFrame = null; } } };
  }

  /* ============================== MARKDOWN ============================== */
  async function viewMd(ctx) {
    const bytes = await ctx.bytes(); const src = decode(bytes); let raw = false;
    const out = h('div', { class: 'vw-md', tabindex: '0', 'data-vw-keys': '' });
    const draw = () => { if (raw) { out.className = 'vw-md raw'; out.textContent = src; } else { out.className = 'vw-md'; out.innerHTML = window.LPMarkdown ? window.LPMarkdown.render(src) : ''; if (!window.LPMarkdown) out.textContent = src; } }; // render() escapa y sanea (enlaces seguros, sin HTML en bruto)
    ctx.actions('').append(pill(ctx.T('vw.html.source'), (e) => { raw = !raw; e.currentTarget.classList.toggle('primary', raw); draw(); }));
    draw(); ctx.setBody(out);
  }

  /* ============================== HEXADECIMAL ============================== */
  async function viewHex(ctx) {
    const size = +ctx.file.size || 0, PAGE = 4096; let off = 0;
    const pre = h('pre', { class: 'vw-hex', tabindex: '0', 'data-vw-keys': '', 'aria-label': ctx.T('vw.hex.label') });
    const info = h('span', { class: 'vw-hexinfo', 'aria-live': 'polite' });
    const goto = h('input', { type: 'text', class: 'vw-search', placeholder: ctx.T('vw.hex.goto'), 'aria-label': ctx.T('vw.hex.goto'), size: '12' });
    const load = async (o) => {
      o = Math.max(0, Math.min(o, Math.max(0, size - 1))); o -= o % 16; off = o;
      const bytes = size ? await ctx.range(o, Math.min(size, o + PAGE)) : await ctx.bytes({ max: PAGE });
      const rows = ctx.parse.hex.rows(bytes, 0, bytes.length, 16);
      pre.textContent = rows.map((r) => (o + r.offset).toString(16).padStart(8, '0') + '  ' + r.hex.slice(0, 8).join(' ') + '  ' + r.hex.slice(8).join(' ') + '  |' + r.ascii + '|').join('\n');
      info.textContent = '0x' + o.toString(16) + ' – 0x' + (o + bytes.length).toString(16) + ' / ' + ctx.fmtSize(size || bytes.length);
      prev.disabled = o <= 0; next.disabled = o + PAGE >= size;
    };
    const prev = tool('chevron_left', ctx.T('vw.hex.prev'), () => load(off - PAGE)), next = tool('chevron_right', ctx.T('vw.hex.next'), () => load(off + PAGE));
    goto.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; const v = goto.value.trim(); const n = /^0x/i.test(v) ? parseInt(v, 16) : /^[0-9a-f]+$/i.test(v) && /[a-f]/i.test(v) ? parseInt(v, 16) : parseInt(v, 10); if (isFinite(n)) load(n); });
    pre.addEventListener('keydown', (e) => { if (e.key === 'PageDown') { e.preventDefault(); load(off + PAGE); } else if (e.key === 'PageUp') { e.preventDefault(); load(off - PAGE); } });
    ctx.setBody(h('div', { class: 'vw-hexwrap' }, h('div', { class: 'vw-toolbar' }, prev, next, info, goto), pre));
    await load(0);
  }

  /* ============================== CERTIFICADOS / CLAVES PRIVADAS ============================== */
  async function sha256Hex(bytes) { try { const d = await crypto.subtle.digest('SHA-256', bytes); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase(); } catch (_) { return ''; } }
  async function viewCert(ctx) {
    const bytes = await ctx.bytes({ max: MB });
    const r = ctx.parse.x509.file(bytes);
    if (r.privateKey) return viewSecret(ctx, bytes, true);
    const text = new TextDecoder('latin1').decode(bytes), blocks = ctx.parse.pem.blocks(text).filter((b) => /CERTIFICATE$/.test(b.label) && !/REQUEST/.test(b.label));
    const root = h('div', { class: 'vw-cert' });
    if (!r.certs.length) { root.append(h('p', { text: r.labels && r.labels.length ? ctx.T('vw.cert.other', r.labels.join(', ')) : ctx.T('vw.cert.none') })); }
    for (let i = 0; i < r.certs.length; i++) {
      const c = r.certs[i]; const card = h('section', { class: 'vw-card' });
      if (c.error) { card.append(h('p', { text: c.error })); root.append(card); continue; }
      const fp = await sha256Hex(blocks[i] ? blocks[i].der : bytes);
      const kv = h('table', { class: 'vw-kv' });
      const row = (k, v) => { if (v) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: String(v) }))); };
      const now = Date.now(), nb = Date.parse(c.notBefore), na = Date.parse(c.notAfter), state = now < nb ? ctx.T('vw.cert.notYet') : now > na ? ctx.T('vw.cert.expired') : ctx.T('vw.cert.valid');
      row(ctx.T('vw.cert.subject'), c.subjectText); row(ctx.T('vw.cert.issuer'), c.issuerText + (c.selfSigned ? ' (' + ctx.T('vw.cert.self') + ')' : ''));
      row(ctx.T('vw.cert.from'), c.notBefore); row(ctx.T('vw.cert.to'), c.notAfter + ' · ' + state); row(ctx.T('vw.cert.serial'), c.serial.toUpperCase());
      row(ctx.T('vw.cert.sigalg'), c.signatureAlgorithm); row(ctx.T('vw.cert.key'), c.publicKey.algorithm + (c.publicKey.curve ? ' ' + c.publicKey.curve : '') + (c.publicKey.bits ? ' · ' + c.publicKey.bits + ' bit' : ''));
      row(ctx.T('vw.cert.ca'), c.isCA === null ? '' : c.isCA ? ctx.T('vw.yes') : ctx.T('vw.no')); row(ctx.T('vw.cert.version'), 'v' + c.version);
      if (c.san.length) row(ctx.T('vw.cert.san'), c.san.map((s) => s.type + ': ' + s.value).join('\n'));
      row('SHA-256', fp);
      card.append(h('h3', { text: (r.certs.length > 1 ? '#' + (i + 1) + ' ' : '') + ((c.subject.find((x) => x.key === 'CN') || {}).value || c.subjectText) }), kv);
      root.append(card);
    }
    ctx.setBody(root);
  }
  async function viewSecret(ctx, preloaded, fromCert) {
    const wrap = h('div', { class: 'vw-secret', role: 'alert' });
    wrap.append(h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'lock' }), h('h3', { text: ctx.T('vw.secret.title') }), h('p', { text: ctx.T('vw.secret.body') }));
    const act = h('div', { class: 'vw-fail-act' });
    act.append(pill(ctx.T('vw.download'), () => ctx.body.closest('.vw').querySelector('.vw-dl').click(), true), pill(ctx.T('vw.secret.reveal'), () => {
      if (!window.confirm(ctx.T('vw.secret.confirm'))) return;
      ctx.body.textContent = ''; ctx.body.append(h('div', { class: 'vw-loading' }, ctx.T('vw.loading')));
      (async () => { const b = preloaded || await ctx.bytes({ max: MB }); const pem = /-----BEGIN/.test(new TextDecoder('latin1').decode(b.subarray(0, 64))); if (pem && !looksBinary(b)) { ctx.body.textContent = ''; ctx.setBody(h('pre', { class: 'vw-code-plain', tabindex: '0', text: decode(b) })); } else { ctx.body.textContent = ''; await viewHex(ctx); } })().catch((e) => ctx.fail(e));
    }));
    wrap.append(act); ctx.setBody(wrap);
    if (fromCert) ctx.status(ctx.T('vw.secret.title'));
  }
  async function viewNone(ctx) {
    const wrap = h('div', { class: 'vw-secret' }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'visibility_off' }), h('h3', { text: ctx.T('vw.err.noPreview') }), h('p', { text: ctx.T('vw.none.body') }));
    const act = h('div', { class: 'vw-fail-act' }); act.append(pill(ctx.T('vw.download'), () => ctx.body.closest('.vw').querySelector('.vw-dl').click(), true), pill(ctx.T('vw.none.hex'), () => { ctx.body.textContent = ''; viewHex(ctx).catch((e) => ctx.fail(e)); }));
    wrap.append(act); ctx.setBody(wrap);
  }

  /* ============================== VISTAS ESTRUCTURADAS ============================== */
  function rawToggle(ctx, draw) {
    let raw = false;
    const b = pill(ctx.T('vw.html.source'), (e) => { raw = !raw; e.currentTarget.classList.toggle('primary', raw); draw(raw); });
    ctx.actions('').append(b);
  }
  function makeDataTable(rows, opts) {
    opts = opts || {};
    const maxRows = opts.maxRows || 2000;
    const head = rows[0] || [];
    const bodyRows = rows.slice(1);
    let shown = bodyRows.slice(0, maxRows), sortCol = -1, sortAsc = true;
    const table = h('table', { class: 'vw-table' });
    const thead = h('thead'), tbody = h('tbody');
    const paintBody = (list) => {
      tbody.textContent = '';
      const frag = document.createDocumentFragment();
      for (const r of list.slice(0, maxRows)) {
        const tr = document.createElement('tr');
        for (let i = 0; i < head.length; i++) {
          const td = document.createElement('td');
          td.textContent = r[i] == null ? '' : String(r[i]);
          tr.append(td);
        }
        frag.append(tr);
      }
      tbody.append(frag);
    };
    const trH = h('tr');
    head.forEach((col, i) => {
      const th = h('th', { tabindex: '0', text: col == null ? '' : String(col), onclick: () => {
        if (sortCol === i) sortAsc = !sortAsc; else { sortCol = i; sortAsc = true; }
        shown.sort((a, b) => {
          const va = a[i] == null ? '' : String(a[i]), vb = b[i] == null ? '' : String(b[i]);
          const na = +va, nb = +vb;
          if (va !== '' && vb !== '' && isFinite(na) && isFinite(nb)) return sortAsc ? na - nb : nb - na;
          return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
        paintBody(shown);
      } });
      trH.append(th);
    });
    thead.append(trH); table.append(thead, tbody); paintBody(shown);
    const search = h('input', { type: 'search', class: 'vw-search', placeholder: opts.searchLabel || 'Buscar…' });
    const count = h('span', { class: 'vw-hits' }, bodyRows.length + ' filas');
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      shown = q ? bodyRows.filter((r) => r.some((c) => String(c == null ? '' : c).toLowerCase().includes(q))) : bodyRows.slice(0, maxRows);
      paintBody(shown);
      count.textContent = shown.length + (q ? ' / ' + bodyRows.length : '') + ' filas';
    });
    return h('div', { class: 'vw-tablewrap' }, h('div', { class: 'vw-toolbar' }, search, count, bodyRows.length > maxRows ? h('span', { class: 'vw-lang', text: 'máx. ' + maxRows }) : null), h('div', { class: 'vw-tablescroll' }, table));
  }

  function renderTreeNode(key, val, depth) {
    const type = val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val;
    if (type !== 'object' && type !== 'array') {
      const cls = 'vw-tv-' + type;
      return h('div', { class: 'vw-trow' }, key != null ? h('span', { class: 'vw-tk', text: key + ': ' }) : null, h('span', { class: cls, text: type === 'string' ? JSON.stringify(val) : String(val) }));
    }
    const entries = type === 'array' ? val.map((v, i) => [String(i), v]) : Object.entries(val);
    const summary = h('summary', {}, key != null ? h('span', { class: 'vw-tk', text: key + ': ' }) : null, h('span', { class: 'vw-tmeta', text: type === 'array' ? '[' + entries.length + ']' : '{' + entries.length + '}' }));
    const det = h('details', { class: 'vw-tnode', open: depth < 2 || entries.length <= 6 }, summary);
    const limit = 200;
    const body = h('div', { class: 'vw-tkids' });
    entries.slice(0, limit).forEach(([k, v]) => body.append(renderTreeNode(k, v, depth + 1)));
    if (entries.length > limit) body.append(h('div', { class: 'vw-tmeta', text: '… +' + (entries.length - limit) }));
    det.append(body);
    return det;
  }
  function xmlToObj(node) {
    const obj = {};
    if (node.attributes && node.attributes.length) {
      obj['@attrs'] = {};
      for (const a of node.attributes) obj['@attrs'][a.name] = a.value;
    }
    const kids = [...node.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.nodeValue.trim()));
    if (kids.length === 1 && kids[0].nodeType === 3) {
      if (!Object.keys(obj).length) return kids[0].nodeValue.trim();
      obj['#text'] = kids[0].nodeValue.trim();
      return obj;
    }
    for (const k of kids) {
      if (k.nodeType === 3) { obj['#text'] = (obj['#text'] || '') + k.nodeValue.trim(); continue; }
      const v = xmlToObj(k);
      if (k.nodeName in obj) { if (!Array.isArray(obj[k.nodeName])) obj[k.nodeName] = [obj[k.nodeName]]; obj[k.nodeName].push(v); }
      else obj[k.nodeName] = v;
    }
    return obj;
  }
  async function viewTree(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes); const ext = ctx.info.ext;
    const holder = h('div', { class: 'vw-treewrap' });
    let data = null, parseErr = null;
    try {
      if (ext === 'json' || ext === 'webmanifest' || ext === 'har') data = JSON.parse(text);
      else if (ext === 'jsonl') data = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 500).map((l) => JSON.parse(l));
      else if (ext === 'yaml' || ext === 'yml') { await ctx.script('vendor/bundles/data-parsers.js'); data = window.LPData.yaml.load(text); }
      else if (ext === 'toml') { await ctx.script('vendor/bundles/data-parsers.js'); data = window.LPData.parseToml(text); }
      else if (ext === 'xml' || ext === 'xsd' || ext === 'xsl' || ext === 'rss' || ext === 'atom' || ext === 'opml' || ext === 'plist') {
        const doc = new DOMParser().parseFromString(text, 'application/xml');
        if (doc.querySelector('parsererror')) throw new Error('XML inválido');
        data = { [doc.documentElement.nodeName]: xmlToObj(doc.documentElement) };
      } else if (ext === 'ini' || ext === 'cfg' || ext === 'properties' || ext === 'env' || ext === 'desktop') {
        const r = ctx.parse.ini.parse(text);
        data = {}; (r.sections || []).forEach((s) => { const k = s.name || '(general)'; data[k] = {}; (s.entries || []).forEach((e) => { data[k][e.key] = e.value; }); });
      } else { parseErr = 'text'; }
    } catch (e) { parseErr = e.message; }
    if (parseErr) return viewText(ctx, true);
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text }));
      else holder.append(h('div', { class: 'vw-tree', tabindex: '0', 'data-vw-keys': '' }, renderTreeNode(null, data, 0)));
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status(ext.toUpperCase());
  }

  async function viewTable(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const parsed = ctx.parse.csv.parse(text);
    const holder = h('div', { class: 'vw-tablehost' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text }));
      else holder.append(makeDataTable(parsed.rows || [], { searchLabel: ctx.T('vw.text.search') }));
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status((parsed.rows ? Math.max(0, parsed.rows.length - 1) : 0) + ' filas' + (parsed.delimiter ? ' · sep "' + (parsed.delimiter === '\t' ? '\\t' : parsed.delimiter) + '"' : ''));
  }

  async function viewSubs(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const cues = ctx.parse.subs.parse(ctx.info.ext, text) || [];
    const holder = h('div', { class: 'vw-listwrap' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      const list = h('div', { class: 'vw-subs' });
      cues.slice(0, 5000).forEach((c) => {
        list.append(h('div', { class: 'vw-sub' }, h('span', { class: 'vw-subtime', text: clock(c.start) + ' → ' + clock(c.end) }), h('span', { class: 'vw-subtxt', text: c.text })));
      });
      holder.append(list);
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status(cues.length + ' entradas');
  }

  async function viewCards(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes); const ext = ctx.info.ext;
    const holder = h('div', { class: 'vw-cert' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      if (ext === 'ics') {
        const cal = ctx.parse.ics.parse(text);
        if (cal.name) holder.append(h('h3', { text: cal.name }));
        (cal.events || []).forEach((ev) => {
          const kv = h('table', { class: 'vw-kv' });
          [['Inicio', ev.start && ev.start.text], ['Fin', ev.end && ev.end.text], ['Lugar', ev.location], ['Descripción', ev.description], ['Organizador', ev.organizer]].forEach(([k, v]) => { if (v) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: String(v) }))); });
          holder.append(h('section', { class: 'vw-card' }, h('h3', { text: ev.summary || '(sin título)' }), kv));
        });
        (cal.todos || []).forEach((td) => holder.append(h('section', { class: 'vw-card' }, h('h3', { text: '☑ ' + (td.summary || '(tarea)') }))));
      } else if (ext === 'vcf') {
        (ctx.parse.vcf.parse(text) || []).forEach((v) => {
          const kv = h('table', { class: 'vw-kv' });
          [['Tel', (v.tel || []).map((x) => x.value).join(', ')], ['Email', (v.email || []).map((x) => x.value).join(', ')], ['Org', v.org], ['Cargo', v.title], ['Web', (v.url || []).map((x) => x.value).join(', ')], ['Dir', (v.adr || []).map((x) => x.value).join(' / ')], ['Notas', v.note]].forEach(([k, val]) => { if (val) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: String(val) }))); });
          holder.append(h('section', { class: 'vw-card' }, h('h3', { text: v.fn || v.name || '(contacto)' }), kv));
        });
      } else if (ext === 'eml') {
        const m = ctx.parse.eml.parse(text);
        const kv = h('table', { class: 'vw-kv' });
        [['De', m.from], ['Para', m.to], ['CC', m.cc], ['Fecha', m.date]].forEach(([k, v]) => { if (v) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: v }))); });
        const card = h('section', { class: 'vw-card' }, h('h3', { text: m.subject || '(sin asunto)' }), kv);
        if (m.html) card.append(h('div', { class: 'vw-eml-html' }, sandboxFrame(m.html, { title: m.subject || ctx.file.name })));
        else card.append(h('pre', { class: 'vw-code-plain', text: m.text || '' }));
        if ((m.attachments || []).length) card.append(h('p', { class: 'vw-meta', text: 'Adjuntos: ' + m.attachments.map((a) => a.filename || a.name || 'archivo').join(', ') }));
        holder.append(card);
      } else if (ext === 'mbox') {
        const msgs = ctx.parse.mbox.parse(text) || [];
        msgs.forEach((m, i) => {
          const kv = h('table', { class: 'vw-kv' });
          [['De', m.from], ['Para', m.to], ['Fecha', m.date]].forEach(([k, v]) => { if (v) kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: v }))); });
          holder.append(h('section', { class: 'vw-card' }, h('h3', { text: '#' + (i + 1) + ' ' + (m.subject || '(sin asunto)') }), kv, m.text ? h('pre', { class: 'vw-code-plain', text: m.text.slice(0, 2000) }) : null));
        });
      }
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
  }

  async function viewPlaylist(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const items = ctx.parse.playlist.parse(ctx.info.ext, text) || [];
    const holder = h('div', { class: 'vw-listwrap' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      const tb = h('tbody');
      items.forEach((it, i) => tb.append(h('tr', {}, h('td', { text: String(i + 1) }), h('td', { text: it.title || it.path }), h('td', { text: it.duration != null ? clock(it.duration) : '' }), h('td', { class: 'vw-mono', text: it.path || '' }))));
      holder.append(h('div', { class: 'vw-tablescroll' }, h('table', { class: 'vw-table' }, h('thead', {}, h('tr', {}, h('th', { text: '#' }), h('th', { text: 'Título' }), h('th', { text: 'Duración' }), h('th', { text: 'Ruta' }))), tb)));
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status(items.length + ' pistas');
  }

  async function viewRtf(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes, 'latin1');
    const plain = ctx.parse.rtf.toText(text);
    const holder = h('div', { class: 'vw-listwrap' });
    const draw = (raw) => {
      holder.textContent = '';
      holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text: raw ? text : plain }));
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
  }

  async function viewMidi(ctx) {
    const bytes = await ctx.bytes();
    const m = ctx.parse.midi.parse(bytes);
    let ac = null, timers = [];
    const stop = () => { timers.forEach(clearTimeout); timers = []; if (ac) { try { ac.close(); } catch (_) {} ac = null; } };
    const play = () => {
      stop();
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      ac = new AC();
      const notes = [];
      (m.tracks || []).forEach((tr) => {
        if (tr.notes) tr.notes.forEach((n) => notes.push(n));
        else if (Array.isArray(tr)) tr.forEach((e) => { if (e && e.note != null && e.time != null) notes.push(e); });
      });
      notes.sort((a, b) => (a.time || 0) - (b.time || 0));
      const limit = notes.slice(0, 600);
      limit.forEach((n) => {
        const t = Math.max(0, n.time || 0), dur = Math.max(0.05, Math.min(2, n.duration || 0.25));
        const freq = 440 * Math.pow(2, ((n.note != null ? n.note : n.pitch || 60) - 69) / 12);
        const tm = setTimeout(() => {
          if (!ac) return;
          const osc = ac.createOscillator(), g = ac.createGain();
          osc.type = 'triangle'; osc.frequency.value = freq;
          g.gain.setValueAtTime(0.08, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
          osc.connect(g).connect(ac.destination); osc.start(); osc.stop(ac.currentTime + dur);
        }, t * 1000);
        timers.push(tm);
      });
    };
    const kv = h('table', { class: 'vw-kv' });
    [['Formato MIDI', m.format], ['Pistas', (m.tracks || []).length], ['PPQ / División', m.division || m.ticksPerBeat], ['Duración', m.duration != null ? clock(m.duration) : ''], ['Notas', m.noteCount]].forEach(([k, v]) => { if (v != null && v !== '') kv.append(h('tr', {}, h('th', { text: k }), h('td', { text: String(v) }))); });
    const card = h('section', { class: 'vw-card' }, h('h3', { text: ctx.file.name }), kv, h('div', { class: 'vw-fail-act' }, pill('Reproducir', play, true, 'play_arrow'), pill('Detener', stop, false, 'stop')));
    ctx.setBody(h('div', { class: 'vw-cert' }, card));
    return { destroy: stop };
  }

  async function viewGcode(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const g = ctx.parse.gcode.parse(text);
    const holder = h('div', { class: 'vw-gcodewrap' });
    const layers = g.layers || [];
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      const cv = h('canvas', { width: 720, height: 520, class: 'vw-gcode-cv' });
      const slider = h('input', { type: 'range', min: 1, max: Math.max(1, layers.length), value: Math.max(1, layers.length) });
      const lbl = h('span', { class: 'vw-hits' });
      const paint = () => {
        const c = cv.getContext('2d'); c.clearRect(0, 0, cv.width, cv.height);
        const bb = g.bbox || { minX: 0, maxX: 1, minY: 0, maxY: 1 };
        const dx = Math.max(1e-6, bb.maxX - bb.minX), dy = Math.max(1e-6, bb.maxY - bb.minY);
        const sc = Math.min((cv.width - 40) / dx, (cv.height - 40) / dy);
        const ox = (cv.width - dx * sc) / 2, oy = (cv.height - dy * sc) / 2;
        const maxL = +slider.value;
        for (let i = 0; i < Math.min(maxL, layers.length); i++) {
          const segs = layers[i].segs || [];
          c.strokeStyle = i === maxL - 1 ? '#e5484d' : 'rgba(62,99,221,0.35)';
          c.lineWidth = i === maxL - 1 ? 1.8 : 0.9;
          c.beginPath();
          for (let j = 0; j + 3 < segs.length; j += 4) {
            c.moveTo(ox + (segs[j] - bb.minX) * sc, cv.height - (oy + (segs[j + 1] - bb.minY) * sc));
            c.lineTo(ox + (segs[j + 2] - bb.minX) * sc, cv.height - (oy + (segs[j + 3] - bb.minY) * sc));
          }
          c.stroke();
        }
        lbl.textContent = 'Capa ' + maxL + ' / ' + layers.length + (layers[maxL - 1] ? ' (Z=' + layers[maxL - 1].z + ')' : '');
      };
      slider.addEventListener('input', paint); paint();
      holder.append(h('div', { class: 'vw-toolbar' }, slider, lbl, h('span', { class: 'vw-lang', text: (g.segments || 0) + ' segs' })), h('div', { class: 'vw-gcode-stage' }, cv));
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
  }

  async function viewGeo(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const geo = ctx.parse.geo.parse(ctx.info.ext, text);
    const holder = h('div', { class: 'vw-geowrap' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      const W = 800, H = 500;
      const proj = ctx.parse.geo.project(geo, W, H, 32);
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('class', 'vw-geosvg');
      (proj.items || []).forEach((it) => {
        if (it.type === 'Point' && it.pts && it.pts[0]) {
          const c = document.createElementNS(NS, 'circle');
          c.setAttribute('cx', it.pts[0][0]); c.setAttribute('cy', it.pts[0][1]); c.setAttribute('r', '5');
          c.setAttribute('fill', '#e5484d'); if (it.name) { const t = document.createElementNS(NS, 'title'); t.textContent = it.name; c.append(t); }
          svg.append(c);
        } else if (it.pts && it.pts.length) {
          const p = document.createElementNS(NS, it.type === 'Polygon' ? 'polygon' : 'polyline');
          p.setAttribute('points', it.pts.map((xy) => xy[0].toFixed(1) + ',' + xy[1].toFixed(1)).join(' '));
          p.setAttribute('fill', it.type === 'Polygon' ? 'rgba(46,157,91,0.22)' : 'none');
          p.setAttribute('stroke', it.type === 'Polygon' ? '#2e9d5b' : '#3e63dd');
          p.setAttribute('stroke-width', '2');
          svg.append(p);
        }
      });
      holder.append(svg);
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status((geo.features || []).length + ' elementos');
  }

  async function viewIpynb(ctx) {
    const bytes = await ctx.bytes(); const text = decode(bytes);
    const nb = ctx.parse.ipynb.parse(text);
    const holder = h('div', { class: 'vw-nb' });
    const draw = (raw) => {
      holder.textContent = '';
      if (raw) { holder.append(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text })); return; }
      (nb.cells || []).forEach((cell) => {
        if (cell.type === 'markdown') {
          const md = h('div', { class: 'vw-nb-md' });
          if (window.LPMarkdown) md.innerHTML = window.LPMarkdown.render(cell.source);
          else md.textContent = cell.source;
          holder.append(md);
        } else {
          const card = h('div', { class: 'vw-nb-code' }, h('pre', { class: 'vw-code-plain', text: cell.source }));
          (cell.outputs || []).forEach((o) => {
            if (o.kind === 'image' && o.src && /^data:image\//.test(o.src)) card.append(h('img', { src: o.src, class: 'vw-nb-img', alt: 'output' }));
            else if (o.text) card.append(h('pre', { class: 'vw-nb-out', text: o.text }));
          });
          holder.append(card);
        }
      });
    };
    rawToggle(ctx, draw); draw(false); ctx.setBody(holder);
    ctx.status((nb.cells || []).length + ' celdas' + (nb.language ? ' · ' + nb.language : ''));
  }

  const VIEWERS = { image: viewImage, imgdecode: viewImgDecode, media: viewMedia, font: viewFont, html: viewHtml, embed: viewEmbed, srvhtml: viewSrvHtml, text: viewText, md: viewMd, hex: viewHex, cert: viewCert, secret: viewSecret, none: viewNone, tree: viewTree, table: viewTable, subs: viewSubs, cards: viewCards, playlist: viewPlaylist, rtf: viewRtf, midi: viewMidi, gcode: viewGcode, geo: viewGeo, ipynb: viewIpynb };
  const api = {
    render(id, ctx) { const f = VIEWERS[id]; if (!f) return Promise.reject(Object.assign(new Error('Visor desconocido: ' + id), { code: 'unsupported' })); return f(ctx); },
    register(id, fn) { VIEWERS[id] = fn; },
    _h: { h, pill, tool, sandboxFrame, decode, looksBinary, highlight, hlLang, findIn, copyText, clock, frameCsp, HL, MB, VIEWERS, makeDataTable },
  };
  window.LPVwBasic = api;
})();
