/**
 * Launchpad — cargador de módulos opcionales.
 * Carga bajo demanda (script + CSS + textos propios) los módulos que se enganchan a una vista cuando esta se muestra, sin
 * que app.js tenga que conocerlos. Cada módulo expone window.<global> con mount(rootDeLaVista) y, opcionalmente, boot().
 *   - strings: i18n/<nombre>.es.json y i18n/<nombre>.en.json, que se mezclan con LPI18n.add() (mismas claves en ambos).
 *   - boot: módulos que deben seguir vivos aunque su vista no esté abierta (p. ej. un Pomodoro en marcha).
 *   - sin «view»: módulo que solo se carga cuando otro lo pide con LPExt.load('id') (IAs: ajustes, dictado, chat rápido).
 * Además hace de puente (sin tocar app.js) para: drive.js (LPDriveBridge), la pestaña «IAs» de Ajustes y el prefijo «?» de Inicio.
 */
(function () {
  'use strict';
  const me = document.querySelector('script[src*="js/ext.js"]');
  const v = me ? (me.src.split('?')[1] || '') : '';
  const suffix = v ? '?' + v : '';

  const MODULES = [
    { id: 'focus', view: 'clock', js: 'js/focus.js', css: 'css/focus.css', strings: 'focus', global: 'LPFocus', bootKey: 'launchpad_focus_run_v1' },
    { id: 'filesx', view: 'files', js: 'js/files-ext.js', css: 'css/files-ext.css', strings: 'filesx', global: 'LPFilesExt' },
    // IAs (bloque D): extras del chat (adjuntos de Drive, dictado, consumo, herramienta «news»)
    { id: 'aix', view: 'ai', js: 'js/ai-ext.js', css: 'css/ai-ext.css', strings: 'aix', global: 'LPAIExt' },
    // A demanda: ajustes de IA dentro de Ajustes generales, dictado por voz, chat rápido de Inicio y prompts del protocolo
    { id: 'aihub', js: 'js/ai-hub.js', css: 'css/ai-ext.css', strings: 'aix', global: 'LPAIHub' },
    { id: 'aivoice', js: 'js/ai-voice.js', global: 'LPVoice' },
    { id: 'aiproto', js: 'js/ai-protocol.js', global: 'LPProtocol' },
    { id: 'aiquick', js: 'js/ai-quick.js', css: 'css/ai-ext.css', strings: 'aix', global: 'LPAIQuick' },
  ];
  const byId = {};
  MODULES.forEach((m) => { byId[m.id] = m; });

  // Puente con drive.js (lo carga app.js bajo demanda): se envuelve su fábrica para publicar window.LPDriveBridge = { ctx, m }
  // (utilidades de app.js y funciones del módulo) y avisar con el evento «lp:drive-ready». Así files-ext.js se integra sin
  // que app.js ni drive.js tengan que conocerlo. Si drive.js no llega a cargarse, no pasa nada.
  (function () {
    let real = typeof window.LPDriveFactory === 'function' ? window.LPDriveFactory : null;
    function wrapped(ctx) {
      const m = real(ctx);
      window.LPDriveBridge = { ctx, m };
      document.dispatchEvent(new CustomEvent('lp:drive-ready'));
      return m;
    }
    try {
      Object.defineProperty(window, 'LPDriveFactory', { configurable: true, get() { return real ? wrapped : undefined; }, set(f) { real = f; } });
    } catch (e) { console.error('ext: no se pudo enlazar con drive.js', e); }
  })();
  const loading = {};
  const stringsLoaded = {};

  function loadCss(href) {
    return new Promise((resolve) => {
      if (document.querySelector('link[data-ext="' + href + '"]')) { resolve(); return; }
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = href + suffix; l.setAttribute('data-ext', href);
      l.onload = () => resolve(); l.onerror = () => resolve(); // un CSS que falla no debe impedir que el módulo funcione
      document.head.append(l);
    });
  }
  function loadJs(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src + suffix; s.async = true;
      s.onload = () => resolve(); s.onerror = () => reject(new Error('No se pudo cargar ' + src));
      document.head.append(s);
    });
  }
  function loadStrings(name) {
    if (!name) return Promise.resolve();
    if (stringsLoaded[name]) return stringsLoaded[name];
    const I = window.LPI18n;
    if (!I) return Promise.resolve();
    stringsLoaded[name] = I.ready.then(() => Promise.all(['es', 'en'].map((l) => fetch('i18n/' + name + '.' + l + '.json' + suffix, { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((o) => I.add(l, o))
      .catch((e) => console.error('ext: textos de ' + name + ' (' + l + ')', e)))));
    return stringsLoaded[name];
  }
  function ensure(m) {
    if (!loading[m.id]) {
      if (m.global && window[m.global]) loading[m.id] = loadStrings(m.strings).then(() => window[m.global]); // ya cargado por otra vía
      else {
        loading[m.id] = Promise.all([loadStrings(m.strings), m.css ? loadCss(m.css) : null, loadJs(m.js)]).then(() => window[m.global])
          .catch((e) => { loading[m.id] = null; throw e; });
      }
    }
    return loading[m.id];
  }
  window.LPExt = { load: (id) => (byId[id] ? ensure(byId[id]) : Promise.reject(new Error('módulo desconocido: ' + id))) };

  MODULES.forEach((m) => {
    if (!m.view) return;
    const root = document.getElementById('view-' + m.view);
    if (!root) return;
    const check = () => { if (root.classList.contains('active')) ensure(m).then((g) => g && g.mount && g.mount(root)).catch((e) => console.error(e)); };
    new MutationObserver(check).observe(root, { attributes: true, attributeFilter: ['class'] });
    check();
    // Un Pomodoro en marcha debe avisar aunque no se abra la vista del reloj
    let running = false;
    try { const r = JSON.parse(localStorage.getItem(m.bootKey) || 'null'); running = !!(r && (r.status === 'running' || r.status === 'paused')); } catch (_) { /* sin almacenamiento */ }
    if (m.bootKey && running) ensure(m).then((g) => g && g.boot && g.boot()).catch((e) => console.error(e));
  });

  /* ---------- ¿está activa la pestaña IAs? (app.js oculta su botón de la barra lateral si no lo está) ---------- */
  function aiTabOn() { const n = document.querySelector('.nav-item[data-view="ai"]'); return !!n && !n.hidden; }

  /* ---------- Ajustes generales: pestaña «IAs» (se mueve aquí la configuración de ai-settings.js) ---------- */
  function decorateSettings(openIa) {
    const bar = document.querySelector('.settings-tabs');
    if (!bar || bar.querySelector('[data-stab="ia"]') || !aiTabOn()) return; // pestaña IAs desactivada → su ajuste desaparece
    const I = window.LPI18n;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'settings-tab'; b.dataset.stab = 'ia';
    b.textContent = I ? I.t('nav.ai') : 'IAs';
    bar.appendChild(b);
    const save = () => document.getElementById('setSave');
    // «Guardar» del diálogo solo afecta a los ajustes generales: en la pestaña IAs cada cambio se guarda al momento
    bar.querySelectorAll('.settings-tab').forEach((x) => { if (x !== b) x.addEventListener('click', () => { const s = save(); if (s) s.hidden = false; }); });
    b.addEventListener('click', () => {
      bar.querySelectorAll('.settings-tab').forEach((x) => x.classList.toggle('active', x === b));
      const body = document.getElementById('settingsBody');
      if (!body) return;
      body.innerHTML = '';
      const s = save(); if (s) s.hidden = true;
      const box = document.createElement('div');
      box.className = 'aix-set-host';
      body.appendChild(box);
      window.LPExt.load('aihub').then((h) => h.mount(box)).catch((e) => { box.textContent = e.message; console.error(e); });
    });
    if (openIa) b.click();
  }
  (function () {
    let real = typeof window.LPSettingsFactory === 'function' ? window.LPSettingsFactory : null;
    function wrapped(ctx) {
      const m = real(ctx);
      const orig = m.openSettings;
      m.openSettings = function (tab) {
        const ia = tab === 'ia';
        const r = orig.call(m, ia ? 'cuenta' : tab);
        try { decorateSettings(ia); } catch (e) { console.error('ext: pestaña IAs de Ajustes', e); }
        return r;
      };
      return m;
    }
    try {
      Object.defineProperty(window, 'LPSettingsFactory', { configurable: true, get() { return real ? wrapped : undefined; }, set(f) { real = f; } });
    } catch (e) { console.error('ext: no se pudo enlazar con settings.js', e); }
  })();
  /** Abre Ajustes generales en la pestaña IAs (lo usa el engranaje de la vista IAs). sub = subpestaña de ai-settings. */
  window.LPExt.openAiSettings = function (sub) {
    window.LPExt.aiSub = sub || '';
    const btn = document.getElementById('settingsBtn') || document.getElementById('profileBtn');
    if (!btn) return false;
    btn.click();
    let n = 0;
    const wait = setInterval(() => {
      const tab = document.querySelector('.settings-tab[data-stab="ia"]');
      if (tab) { clearInterval(wait); tab.click(); } else if (++n > 60) clearInterval(wait);
    }, 100);
    return true;
  };

  /* ---------- Inicio: prefijo «?» en el buscador = chat rápido (el módulo pesado solo se carga al usarlo) ---------- */
  function initQuick() {
    const q = document.getElementById('searchQuery');
    if (!q) return;
    let mod = null;
    const flag = () => { try { return localStorage.getItem('lp.aix.quick') !== '0'; } catch (_) { return true; } };
    const isQuick = () => q.value.charAt(0) === '?' && aiTabOn() && flag();
    const get = () => window.LPExt.load('aiquick').then((m) => { mod = m; return m; });
    // En fase de captura, antes que los manejadores de app.js: con «?» delante el buscador normal no ve ni la escritura ni Intro
    document.addEventListener('input', (e) => {
      if (e.target !== q) return;
      if (isQuick()) {
        e.stopImmediatePropagation();
        const box = document.getElementById('autocomplete');
        if (box) { box.classList.remove('show'); box.innerHTML = ''; }
        get().then((m) => m.update(q)).catch((er) => console.error(er));
      } else if (mod) mod.hide();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.target !== q) return;
      if (e.key === 'Escape' && mod && mod.visible()) { e.stopImmediatePropagation(); mod.hide(); return; }
      if (e.key === 'Enter' && isQuick() && !e.isComposing) {
        e.preventDefault(); e.stopImmediatePropagation();
        get().then((m) => m.submit(q)).catch((er) => console.error(er));
      }
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initQuick); else initQuick();
})();
