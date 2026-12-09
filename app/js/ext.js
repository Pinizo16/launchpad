/**
 * Launchpad — cargador de módulos opcionales.
 * Carga bajo demanda (script + CSS + textos propios) los módulos que se enganchan a una vista cuando esta se muestra, sin
 * que app.js tenga que conocerlos. Cada módulo expone window.<global> con mount(rootDeLaVista) y, opcionalmente, boot().
 *   - strings: i18n/<nombre>.es.json y i18n/<nombre>.en.json, que se mezclan con LPI18n.add() (mismas claves en ambos).
 *   - boot: módulos que deben seguir vivos aunque su vista no esté abierta (p. ej. un Pomodoro en marcha).
 */
(function () {
  'use strict';
  const me = document.querySelector('script[src*="js/ext.js"]');
  const v = me ? (me.src.split('?')[1] || '') : '';
  const suffix = v ? '?' + v : '';

  const MODULES = [
    { id: 'focus', view: 'clock', js: 'js/focus.js', css: 'css/focus.css', strings: 'focus', global: 'LPFocus', bootKey: 'launchpad_focus_run_v1' },
    { id: 'filesx', view: 'files', js: 'js/files-ext.js', css: 'css/files-ext.css', strings: 'filesx', global: 'LPFilesExt' },
    { id: 'activityx', view: 'stats', js: 'js/activity-ext.js', css: 'css/activity-ext.css', strings: 'activityx', global: 'LPActivityExt' },
    { id: 'datax', view: 'stats', js: 'js/data-ext.js', css: 'css/data-ext.css', strings: 'datax', global: 'LPDataExt' },
  ];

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
    const I = window.LPI18n;
    if (!I) return Promise.resolve();
    return I.ready.then(() => Promise.all(['es', 'en'].map((l) => fetch('i18n/' + name + '.' + l + '.json' + suffix, { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((o) => I.add(l, o))
      .catch((e) => console.error('ext: textos de ' + name + ' (' + l + ')', e)))));
  }
  function ensure(m) {
    if (!loading[m.id]) {
      loading[m.id] = Promise.all([loadStrings(m.strings), loadCss(m.css), loadJs(m.js)]).then(() => window[m.global])
        .catch((e) => { loading[m.id] = null; throw e; });
    }
    return loading[m.id];
  }

  MODULES.forEach((m) => {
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
})();
