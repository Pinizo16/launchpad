/**
 * Launchpad — Apariencia (Bloque F1): temas, paletas personalizadas y fondos.
 *   window.LPAppearance = { init, apply, mountSettings, core, ... }   (en Node: module.exports con el mismo contenido)
 *
 * Datos (state.config.appearance, saneados en el servidor por _appearance.php / appearance.rs):
 *   preset  id de la paleta (integrada o personalizada); '' = colores base de claro / oscuro
 *   custom  hasta 8 temas propios { id, name, base: 'dark' | 'light', colors: { bg, card, text, accent } }
 *   bg      { type: none | color | gradient | image, color, from, to, angle, src: remote | drive, url, fileId, opacity, blur }
 * El modo (claro / oscuro / sistema) sigue siendo state.config.theme y lo aplica app.js (applyTheme); aquí solo se capa encima la paleta.
 *
 * Una paleta solo se aplica cuando su base coincide con el modo activo; elegir una paleta fija el modo de su base.
 * La imagen de fondo LOCAL se guarda únicamente en este navegador (IndexedDB); en otro dispositivo se ve el fondo de color.
 * CSP: no hay estilos en línea; todo se escribe con CSSOM (style.setProperty), que la política permite.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LPAppearance = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* =============================== núcleo puro (sin DOM) =============================== */

  const COLOR_KEYS = ['bg', 'card', 'text', 'accent'];
  const MAX_CUSTOM = 8;
  const CACHE_KEY = 'lp_appearance_v1';

  const PRESETS = [
    { id: 'midnight', base: 'dark', colors: { bg: '#0b1020', card: '#141b34', text: '#e6e9f5', accent: '#7c8cff' } },
    { id: 'ocean', base: 'dark', colors: { bg: '#06141b', card: '#0d2530', text: '#dff3f7', accent: '#22d3ee' } },
    { id: 'forest', base: 'dark', colors: { bg: '#0c1511', card: '#14231c', text: '#e3f1e8', accent: '#34d399' } },
    { id: 'sunset', base: 'dark', colors: { bg: '#1a0f14', card: '#2a1820', text: '#fbe9e4', accent: '#fb923c' } },
    { id: 'graphite', base: 'dark', colors: { bg: '#111214', card: '#1b1d20', text: '#ececec', accent: '#94a3b8' } },
    { id: 'contrast', base: 'dark', colors: { bg: '#000000', card: '#0b0b0b', text: '#ffffff', accent: '#ffd400' } },
    { id: 'rose', base: 'light', colors: { bg: '#fdf2f5', card: '#ffffff', text: '#3b1a24', accent: '#c2185b' } },
    { id: 'sand', base: 'light', colors: { bg: '#f6f1e7', card: '#fffdf8', text: '#2d2a22', accent: '#9a6410' } },
    { id: 'sky', base: 'light', colors: { bg: '#eef6ff', card: '#ffffff', text: '#12263f', accent: '#2563eb' } },
  ];

  const HEX = /^#[0-9a-fA-F]{6}$/;
  const isHex = (v) => typeof v === 'string' && HEX.test(v);

  function parseHex(h) {
    if (!isHex(h)) return null;
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function toHex(rgb) {
    return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  /** Mezcla a (t = 0) con b (t = 1). Si alguno no es #rrggbb devuelve a. */
  function mix(a, b, t) {
    const A = parseHex(a), B = parseHex(b);
    if (!A || !B) return a;
    return toHex(A.map((v, i) => v + (B[i] - v) * t));
  }
  function luminance(h) {
    const c = parseHex(h);
    if (!c) return 0;
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  /** Relación de contraste WCAG entre dos colores (1 a 21). */
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  function validColors(c) {
    return !!c && COLOR_KEYS.every((k) => isHex(c[k]));
  }

  /** Variables CSS (todas #rrggbb) que una paleta de cuatro colores sobrescribe en <body>. */
  function deriveVars(colors, base) {
    const { bg, card, text, accent } = colors;
    const dark = base !== 'light';
    return {
      '--bg': bg,
      '--bg-elevated': mix(bg, card, 0.6),
      '--bg-card': card,
      '--bg-hover': mix(card, text, 0.08),
      '--border': mix(card, text, 0.13),
      '--text': text,
      '--text-muted': mix(text, bg, 0.36),
      '--text-dim': mix(text, bg, 0.58),
      '--accent': accent,
      '--accent-hover': dark ? mix(accent, '#ffffff', 0.2) : mix(accent, '#000000', 0.14),
      '--sidebar-bg': mix(bg, card, 0.4),
    };
  }

  function builtin(id) { return PRESETS.find((p) => p.id === id) || null; }

  /** Paleta efectiva { id, base, colors } de una configuración, o null (colores base). */
  function findPalette(cfg) {
    const id = cfg && cfg.preset;
    if (!id) return null;
    const b = builtin(id);
    if (b) return b;
    const c = ((cfg && cfg.custom) || []).find((x) => x && x.id === id && validColors(x.colors));
    return c ? { id: c.id, base: c.base === 'light' ? 'light' : 'dark', colors: c.colors, name: c.name } : null;
  }

  function defaultBg() {
    return { type: 'none', color: '#1c1f26', from: '#312e81', to: '#0f172a', angle: 135, src: 'remote', url: '', fileId: '', opacity: 100, blur: 0 };
  }
  const clampInt = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };

  function normalizeBg(b) {
    const d = defaultBg();
    if (!b || typeof b !== 'object') return d;
    return {
      type: ['none', 'color', 'gradient', 'image'].includes(b.type) ? b.type : 'none',
      color: isHex(b.color) ? b.color.toLowerCase() : d.color,
      from: isHex(b.from) ? b.from.toLowerCase() : d.from,
      to: isHex(b.to) ? b.to.toLowerCase() : d.to,
      angle: clampInt(b.angle, 0, 360, d.angle),
      src: b.src === 'drive' ? 'drive' : 'remote',
      url: safeBgUrl(b.url),
      fileId: safeFileId(b.fileId),
      opacity: clampInt(b.opacity, 5, 100, 100),
      blur: clampInt(b.blur, 0, 40, 0),
    };
  }

  /** Id de archivo de Drive (nunca «root», que es una carpeta). */
  function safeFileId(v) { return typeof v === 'string' && v !== 'root' && /^[A-Za-z0-9_-]{10,128}$/.test(v) ? v : ''; }
  /** URL (mismo origen) con la que se lee un archivo de Drive. */
  const driveUrl = (id) => 'api/index.php?path=drive%2Fcontent&id=' + encodeURIComponent(id);

  /** URL https válida para url("…") de CSS (sin espacios, comillas ni barras invertidas); '' si no lo es. */
  function safeBgUrl(u) {
    if (typeof u !== 'string') return '';
    const s = u.trim();
    if (!s || s.length > 2000 || !/^https:\/\/[^\s"'\\<>]+$/i.test(s)) return '';
    try { return new URL(s).hostname ? s : ''; } catch (_) { return ''; }
  }

  function normalizeAppearance(a) {
    const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
    const custom = (Array.isArray(o.custom) ? o.custom : [])
      .filter((c) => c && typeof c.id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(c.id) && validColors(c.colors))
      .slice(0, MAX_CUSTOM)
      .map((c) => ({ id: c.id, name: String(c.name || 'Tema').slice(0, 40), base: c.base === 'light' ? 'light' : 'dark', colors: COLOR_KEYS.reduce((m, k) => { m[k] = c.colors[k].toLowerCase(); return m; }, {}) }));
    return { preset: typeof o.preset === 'string' ? o.preset : '', custom, bg: normalizeBg(o.bg) };
  }

  /** Descripción del fondo para CSS: { kind, color|from+to+angle|url, opacity, blur } o null si no hay fondo visible. */
  function bgSpec(bg) {
    const b = normalizeBg(bg);
    const base = { opacity: b.opacity, blur: b.blur };
    if (b.type === 'color') return { kind: 'color', color: b.color, ...base };
    if (b.type === 'gradient') return { kind: 'gradient', from: b.from, to: b.to, angle: b.angle, ...base };
    if (b.type === 'image') {
      const url = b.src === 'drive' ? (b.fileId ? driveUrl(b.fileId) : '') : b.url;
      return url ? { kind: 'image', url, ...base } : null;
    }
    return null;
  }

  const api = {
    core: {
      PRESETS, COLOR_KEYS, MAX_CUSTOM, CACHE_KEY, isHex, parseHex, toHex, mix, luminance, contrast, validColors, deriveVars, builtin,
      findPalette, defaultBg, normalizeBg, normalizeAppearance, safeBgUrl, safeFileId, driveUrl, bgSpec,
    },
  };

  /* =============================== interfaz (solo navegador) =============================== */

  if (typeof document === 'undefined') return api;

  let host = null;
  let applied = [];            // variables CSS que esta capa escribió en <body>
  let previewing = false;
  let installed = false;

  const T = (k, ...a) => (window.LPI18n ? window.LPI18n.t('shell.' + k, ...a) : k);
  function h(tag, props?, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // Misma identidad de objeto mientras no cambie la configuración (las referencias que se mutan siguen siendo las guardadas)
  const normalized = new WeakSet();
  function cfgState() {
    const c = host.state.config;
    if (!c.appearance || typeof c.appearance !== 'object' || !normalized.has(c.appearance)) {
      c.appearance = normalizeAppearance(c.appearance);
      normalized.add(c.appearance);
    }
    return c.appearance;
  }
  const save = () => host.saveConfig();
  const modeNow = () => (document.body.classList.contains('theme-light') ? 'light' : 'dark');

  /** Reduce la imagen (lado mayor 2200 px) y la recodifica; devuelve un Blob. */
  async function prepareImage(file) {
    if (!/^image\/(png|jpe?g|webp|gif|avif)$/i.test(file.type)) throw new Error('type');
    if (file.size > 25 * 1024 * 1024) throw new Error('size');
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k)), hgt = Math.max(1, Math.round(bmp.height * k));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = hgt;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, hgt);
    if (bmp.close) bmp.close();
    const blob = await new Promise((res) => cv.toBlob(res, 'image/webp', 0.86));
    const out = blob && (blob as any).type === 'image/webp' ? blob : await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.86));
    if (!out) throw new Error('encode');
    return out;
  }

  /** Sube la imagen a Drive («Launchpad/Backgrounds») y devuelve el id del archivo. */
  async function uploadBg(blob) {
    const fd = new FormData();
    fd.append('file', blob, 'fondo.' + (blob.type === 'image/webp' ? 'webp' : 'jpg'));
    const r = await fetch('api/index.php?path=' + encodeURIComponent('drive/background-upload'), { method: 'POST', credentials: 'include', body: fd });
    const j = await r.json().catch(() => ({}));
    const id = safeFileId(j && j.id);
    if (!r.ok || !id) throw new Error((j && j.error) || 'upload');
    return id;
  }

  /* ---------- aplicar paleta y fondo ---------- */

  function clearVars() {
    applied.forEach((k) => document.body.style.removeProperty(k));
    applied = [];
  }

  function setModeClasses(mode) {
    [document.documentElement, document.body].forEach((el) => { el.classList.remove('theme-dark', 'theme-light'); el.classList.add('theme-' + mode); });
    document.documentElement.dataset.theme = mode;
  }

  /** Aplica una apariencia (la guardada o una de vista previa). force = base forzada para una paleta en vista previa. */
  function apply(cfg?, force?) {
    if (!document.body) return;
    const a = normalizeAppearance(cfg || (host && host.state.config.appearance));
    clearVars();
    const pal = findPalette(a);
    const base = force || modeNow();
    if (force) setModeClasses(force);
    let vars = null;
    if (pal && pal.base === base) {
      vars = deriveVars(pal.colors, pal.base);
      Object.keys(vars).forEach((k) => { document.body.style.setProperty(k, vars[k]); applied.push(k); });
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', vars ? vars['--bg'] : (base === 'light' ? '#f3f4f8' : '#0f1117'));
    applyBg(a.bg);
    if (!force) writeCache(a, vars, base);
  }

  function applyBg(bg) {
    const spec = bgSpec(bg);
    let el = document.getElementById('lpBg');
    if (!spec) {
      if (el) el.remove();
      document.body.classList.remove('lp-has-bg');
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'lpBg'; el.className = 'lp-bg'; el.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(el, document.body.firstChild);
    }
    const st = el.style;
    st.backgroundColor = ''; st.backgroundImage = '';
    if (spec.kind === 'color') st.backgroundColor = (spec as any).color;
    else if (spec.kind === 'gradient') st.backgroundImage = 'linear-gradient(' + (spec as any).angle + 'deg,' + (spec as any).from + ',' + (spec as any).to + ')';
    else st.backgroundImage = 'url("' + (spec as any).url + '")';
    st.opacity = String(spec.opacity / 100);
    st.filter = spec.blur ? 'blur(' + spec.blur + 'px)' : '';
    el.classList.toggle('is-blurred', spec.blur > 0);
    document.body.classList.add('lp-has-bg');
  }

  /** Copia mínima para js/home/appearance-boot.js (también la imagen de Drive: es una URL del mismo origen). */
  function writeCache(a, vars, base) {
    try {
      const bgc = bgSpec(a.bg);
      window.localStorage.setItem(CACHE_KEY, JSON.stringify({
        mode: host.state.config.theme || 'dark', base, vars: vars || null, bg: bgc,
      }));
    } catch (_) { /* sin almacenamiento */ }
  }

  /* ---------- acciones ---------- */

  function setMode(mode) { host.applyTheme(mode, true); }

  function setPreset(id) {
    const a = cfgState();
    const pal = id ? findPalette({ ...a, preset: id }) : null;
    a.preset = pal ? pal.id : '';
    if (pal && pal.base !== modeNow()) host.applyTheme(pal.base, true); // dispara lp:theme → apply()
    apply(a);
    save();
  }

  function setBg(patch, persist?) {
    const a = cfgState();
    a.bg = normalizeBg({ ...a.bg, ...patch });
    apply(a);
    if (persist !== false) save();
  }

  function removeBg() {
    const old = cfgState().bg;
    setBg({ type: 'none', fileId: '' });
    if (old && old.src === 'drive' && old.fileId) trashFile(old.fileId);
  }
  /** La imagen sustituida o quitada va a la papelera de Drive (recuperable); si falla no pasa nada. */
  function trashFile(id) { host.api.post('drive/delete', { ids: [id] }).catch(() => {}); }

  function upsertCustom(theme) {
    const a = cfgState();
    const i = a.custom.findIndex((c) => c.id === theme.id);
    if (i >= 0) a.custom[i] = theme;
    else if (a.custom.length < MAX_CUSTOM) a.custom.push(theme);
    else return false;
    save();
    return true;
  }
  function deleteCustom(id) {
    const a = cfgState();
    a.custom = a.custom.filter((c) => c.id !== id);
    if (a.preset === id) a.preset = '';
    apply(a);
    save();
  }
  const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  /* ---------- pestaña «Apariencia» de Ajustes ---------- */

  function presetName(p) { return p.name || T('ap.p.' + p.id); }

  function swatch(colors) {
    const s = h('span', { class: 'ap-sw', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
    s.style.setProperty('--sw-bg', colors.bg);
    s.style.setProperty('--sw-card', colors.card);
    s.style.setProperty('--sw-accent', colors.accent);
    s.style.setProperty('--sw-text', colors.text);
    return s;
  }

  function mountSettings(rootEl) {
    if (!host) return;
    rootEl.replaceChildren();
    const wrap = h('div', { class: 'ap-set' });
    rootEl.append(wrap);
    let editor = null; // { id|null, name, base, colors }
    const paint = () => { wrap.replaceChildren(secMode(), secPalettes(), secBg(), secInstall()); };

    function secMode() {
      const cur = host.state.config.theme || 'dark';
      const seg = h('div', { class: 'ap-seg', role: 'group', 'aria-label': T('ap.mode') });
      [['light', 'light_mode'], ['dark', 'dark_mode'], ['system', 'contrast']].forEach(([m, ic]) => {
        seg.append(h('button', {
          type: 'button', class: 'ap-seg-btn' + (cur === m ? ' on' : ''), 'aria-pressed': cur === m ? 'true' : 'false',
          onclick: () => { setMode(m); paint(); },
        }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: ic }), h('span', { text: T('ap.' + m) })));
      });
      return h('section', { class: 'ap-sec' }, h('h3', { text: T('ap.mode') }), seg);
    }

    function palCard(p, custom) {
      const a = cfgState();
      const on = a.preset === p.id;
      const card = h('div', { class: 'ap-pal-wrap' });
      const btn = h('button', {
        type: 'button', class: 'ap-pal' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', title: presetName(p),
        onpointerenter: (e) => { if (e.pointerType === 'mouse') { previewing = true; apply({ ...cfgState(), preset: p.id }, p.base); } },
        onpointerleave: endPreview, onfocus: () => { previewing = true; apply({ ...cfgState(), preset: p.id }, p.base); }, onblur: endPreview,
        onclick: () => { previewing = false; setPreset(p.id); paint(); },
      }, swatch(p.colors), h('span', { class: 'ap-pal-name', text: presetName(p) }));
      card.append(btn);
      if (custom) {
        card.append(h('div', { class: 'ap-pal-act' },
          h('button', { type: 'button', class: 'icon-btn', title: T('ap.edit'), 'aria-label': T('ap.edit'), onclick: () => { editor = { id: p.id, name: p.name, base: p.base, colors: { ...p.colors } }; paint(); } },
            h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'edit' })),
          h('button', { type: 'button', class: 'icon-btn', title: T('ap.delete'), 'aria-label': T('ap.delete'), onclick: () => { deleteCustom(p.id); paint(); } },
            h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'delete' }))));
      }
      return card;
    }
    function endPreview() {
      if (!previewing) return;
      previewing = false;
      host.applyTheme(host.state.config.theme || 'dark', false); // restaura clases de modo y reaplica lo guardado
    }

    function secPalettes() {
      const a = cfgState();
      const sec = h('section', { class: 'ap-sec' }, h('h3', { text: T('ap.palettes') }));
      const none = h('button', {
        type: 'button', class: 'ap-pal' + (!a.preset ? ' on' : ''), 'aria-pressed': !a.preset ? 'true' : 'false',
        onclick: () => { setPreset(''); paint(); },
      }, swatch(modeNow() === 'light' ? { bg: '#f4f5f7', card: '#ffffff', text: '#1a1d23', accent: '#4f46e5' } : { bg: '#0f1117', card: '#1c1f26', text: '#e8eaed', accent: '#6366f1' }),
      h('span', { class: 'ap-pal-name', text: T('ap.default') }));
      sec.append(h('div', { class: 'ap-grid' }, h('div', { class: 'ap-pal-wrap' }, none)));
      [['dark', 'ap.group.dark'], ['light', 'ap.group.light']].forEach(([base, key]) => {
        sec.append(h('h4', { class: 'ap-sub', text: T(key) }),
          h('div', { class: 'ap-grid' }, PRESETS.filter((p) => p.base === base).map((p) => palCard(p, false))));
      });
      sec.append(h('h4', { class: 'ap-sub', text: T('ap.group.custom') }));
      const grid = h('div', { class: 'ap-grid' }, a.custom.map((c) => palCard(c, true)));
      sec.append(grid);
      if (editor) sec.append(editorBox());
      else {
        const full = a.custom.length >= MAX_CUSTOM;
        sec.append(h('button', {
          type: 'button', class: 'ghost-btn ap-new', disabled: full, title: full ? T('ap.maxThemes') : '',
          onclick: () => { const d = modeNow() === 'light' ? builtin('sky') : builtin('midnight'); editor = { id: null, name: '', base: d.base, colors: { ...d.colors } }; paint(); },
        }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'add' }), ' ', T('ap.newTheme')));
      }
      return sec;
    }

    function editorBox() {
      const e = editor;
      const box = h('div', { class: 'ap-editor' });
      const tmpApply = () => {
        const a = cfgState();
        const tmp = { id: '__edit', name: e.name, base: e.base, colors: e.colors };
        previewing = true;
        apply({ ...a, preset: '__edit', custom: [...a.custom.filter((c) => c.id !== e.id), tmp] }, e.base);
        ratio.textContent = contrast(e.colors.text, e.colors.bg) >= 4.5 ? T('ap.contrastOk') : T('ap.contrastLow');
        ratio.classList.toggle('bad', contrast(e.colors.text, e.colors.bg) < 4.5);
      };
      const ratio = h('p', { class: 'ap-contrast' });
      const name = h('input', { type: 'text', maxlength: '40', value: e.name || '', placeholder: T('ap.themeName'), 'aria-label': T('ap.themeName') });
      name.addEventListener('input', () => { e.name = name.value; });
      const base = h('select', { 'aria-label': T('ap.base') },
        h('option', { value: 'dark', text: T('ap.dark') }), h('option', { value: 'light', text: T('ap.light') }));
      base.value = e.base;
      base.addEventListener('change', () => { e.base = base.value; tmpApply(); });
      box.append(h('h4', { class: 'ap-sub', text: e.id ? T('ap.editTheme') : T('ap.newTheme') }),
        h('div', { class: 'ap-row' }, name, base));
      const cols = h('div', { class: 'ap-colors' });
      COLOR_KEYS.forEach((k) => {
        const inp = h('input', { type: 'color', value: e.colors[k], 'aria-label': T('ap.c.' + k) });
        inp.addEventListener('input', () => { e.colors[k] = inp.value.toLowerCase(); tmpApply(); });
        cols.append(h('label', { class: 'ap-color' }, inp, h('span', { text: T('ap.c.' + k) })));
      });
      box.append(cols, ratio,
        h('div', { class: 'ap-row' },
          h('button', {
            type: 'button', class: 'primary-btn', onclick: () => {
              const theme = { id: e.id || newId(), name: (e.name || '').trim() || T('ap.themeDefault'), base: e.base, colors: { ...e.colors } };
              previewing = false;
              if (!upsertCustom(theme)) { host.toast(T('ap.maxThemes'), 'error'); return; }
              editor = null;
              setPreset(theme.id);
              paint();
            },
          }, T('ap.save')),
          h('button', { type: 'button', class: 'ghost-btn', onclick: () => { editor = null; previewing = true; endPreview(); paint(); } }, T('ap.cancel'))));
      tmpApply();
      return box;
    }

    function secBg() {
      const a = cfgState();
      const b = a.bg;
      const sec = h('section', { class: 'ap-sec' }, h('h3', { text: T('ap.bg') }));
      const kind = h('select', { 'aria-label': T('ap.bg') },
        ['none', 'color', 'gradient', 'image'].map((k) => h('option', { value: k, text: T('ap.bg.' + k), selected: b.type === k })));
      kind.addEventListener('change', () => { setBg({ type: kind.value }); paint(); });
      sec.append(h('div', { class: 'ap-row' }, kind));

      const color = (key, label) => {
        const inp = h('input', { type: 'color', value: b[key], 'aria-label': label });
        inp.addEventListener('input', () => setBg({ [key]: inp.value }, false));
        inp.addEventListener('change', () => setBg({ [key]: inp.value }, true));
        return h('label', { class: 'ap-color' }, inp, h('span', { text: label }));
      };
      const range = (key, label, min, max, unit) => {
        const out = h('output', { text: b[key] + unit });
        const inp = h('input', { type: 'range', min: String(min), max: String(max), value: String(b[key]), 'aria-label': label });
        const fill = () => inp.style.setProperty('--pct', ((inp.value - min) / (max - min) * 100) + '%');
        fill();
        inp.addEventListener('input', () => { fill(); out.textContent = inp.value + unit; setBg({ [key]: Number(inp.value) }, false); });
        inp.addEventListener('change', () => setBg({ [key]: Number(inp.value) }, true));
        return h('label', { class: 'ap-range' }, h('span', { text: label }), inp, out);
      };

      if (b.type === 'color') sec.append(h('div', { class: 'ap-colors' }, color('color', T('ap.bg.color'))));
      if (b.type === 'gradient') {
        sec.append(h('div', { class: 'ap-colors' }, color('from', T('ap.bg.from')), color('to', T('ap.bg.to'))), range('angle', T('ap.bg.angle'), 0, 360, '°'));
      }
      if (b.type === 'image') {
        const src = h('div', { class: 'ap-seg', role: 'group', 'aria-label': T('ap.bg.image') });
        [['remote', 'ap.bg.src.url'], ['drive', 'ap.bg.src.file']].forEach(([s, key]) => src.append(h('button', {
          type: 'button', class: 'ap-seg-btn' + (b.src === s ? ' on' : ''), 'aria-pressed': b.src === s ? 'true' : 'false',
          onclick: () => { setBg({ src: s }); paint(); },
        }, T(key))));
        sec.append(src);
        if (b.src === 'remote') {
          const url = h('input', { type: 'url', value: b.url, placeholder: 'https://…', 'aria-label': T('ap.bg.url'), maxlength: '2000' });
          const go = () => {
            const u = safeBgUrl(url.value);
            if (!u) { host.toast(T('ap.bg.badUrl'), 'error'); return; }
            setBg({ url: u }); paint();
          };
          url.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
          sec.append(h('div', { class: 'ap-row' }, url, h('button', { type: 'button', class: 'secondary-btn', onclick: go }, T('ap.bg.apply'))));
        } else {
          const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', hidden: true });
          const pick = h('button', { type: 'button', class: 'secondary-btn', onclick: () => file.click() },
            h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'upload' }), ' ', T('ap.bg.file'));
          file.addEventListener('change', async () => {
            const f = file.files && file.files[0];
            file.value = '';
            if (!f) return;
            pick.disabled = true;
            host.toast(T('ap.bg.uploading'));
            try {
              const id = await uploadBg(await prepareImage(f));
              const old = cfgState().bg;
              setBg({ type: 'image', src: 'drive', fileId: id });
              if (old && old.src === 'drive' && old.fileId && old.fileId !== id) trashFile(old.fileId);
              host.toast(T('ap.saved'));
            } catch (err) { host.toast(err && err.message && err.message !== 'upload' && err.message !== 'type' && err.message !== 'size' && err.message !== 'encode' ? err.message : T('ap.bg.uploadFailed'), 'error'); }
            paint();
          });
          sec.append(h('div', { class: 'ap-row' }, pick, file));
        }
        sec.append(range('opacity', T('ap.bg.opacity'), 5, 100, '%'), range('blur', T('ap.bg.blur'), 0, 40, ' px'));
      }
      if (b.type !== 'none') sec.append(h('button', { type: 'button', class: 'ghost-btn danger', onclick: () => { removeBg(); paint(); } }, T('ap.bg.remove')));
      return sec;
    }

    function secInstall() {
      const P = window.LPPwa;
      const sec = h('section', { class: 'ap-sec' }, h('h3', { text: T('pwa.title') }));
      const row = h('div', { class: 'ap-row' });
      const st = P && P.status ? P.status() : { installed: false, canInstall: false };
      if (st.installed) row.append(h('p', { class: 'ap-hint', text: T('pwa.installed') }));
      else if (st.canInstall) row.append(h('button', { type: 'button', class: 'primary-btn', onclick: () => P.install().then(paint) }, T('pwa.install')));
      else row.append(h('p', { class: 'ap-hint', text: T('pwa.installHint') }));
      if (P && P.checkUpdate) row.append(h('button', { type: 'button', class: 'ghost-btn', onclick: () => P.checkUpdate(true) }, T('pwa.check')));
      sec.append(row);
      return sec;
    }

    paint();
    // Si el diálogo de Ajustes se cierra con una vista previa o el editor abiertos, se restaura lo guardado
    const watch = new MutationObserver(() => {
      if (rootEl.isConnected) return;
      watch.disconnect();
      if (previewing) endPreview();
    });
    watch.observe(document.body, { childList: true, subtree: true });
  }

  /* ---------- arranque ---------- */

  function init(h2) {
    if (installed) return;
    installed = true;
    host = h2;
    document.addEventListener('lp:theme', () => { if (!previewing) apply(); });
    apply();
  }

  Object.assign(api, { init, apply, mountSettings, setMode, setPreset, setBg, removeBg, current: () => (host ? cfgState() : null), allPalettes: () => PRESETS.concat(host ? cfgState().custom : []) });
  return api;
});
