/**
 * Launchpad — cargador de módulos opcionales.
 * Carga bajo demanda (script + CSS + textos propios) los módulos que se enganchan a una vista cuando esta se muestra, sin
 * que app.js tenga que conocerlos. Cada módulo expone window.<global> con mount(rootDeLaVista) y, opcionalmente, boot().
 *   - strings: i18n/es/<nombre>.json y i18n/en/<nombre>.json, que se mezclan con LPI18n.add() (mismas claves en ambos).
 *   - boot: módulos que deben seguir vivos aunque su vista no esté abierta (p. ej. un Pomodoro en marcha).
 *   - sin «view»: módulo que solo se carga cuando otro lo pide con LPExt.load('id') (IAs: ajustes, dictado, chat rápido).
 * Además hace de puente (sin tocar app.js) para: drive.js (LPDriveBridge), la pestaña «IAs» de Ajustes y el botón «Chat rápido» de Inicio.
 */
(function () {
  'use strict';
  const me = document.querySelector('script[src*="js/core/ext.js"]');
  const v = me ? ((me as HTMLInputElement).src.split('?')[1] || '') : '';
  const suffix = v ? '?' + v : '';

  const MODULES = [
    { id: 'focus', view: 'clock', js: 'js/tools/focus.js', css: 'css/tools/focus.css', strings: 'focus', global: 'LPFocus', bootKey: 'launchpad_focus_run_v1' },
    { id: 'filesx', view: 'files', js: 'js/files/files-ext.js', css: 'css/files/files-ext.css', strings: 'filesx', global: 'LPFilesExt' },
    // IAs (bloque D): extras del chat (adjuntos de Drive, dictado, consumo, herramienta «news»)
    { id: 'aix', view: 'ai', js: 'js/ai/ai-ext.js', css: 'css/ai/ai-ext.css', strings: 'aix', global: 'LPAIExt' },
    // A demanda: ajustes de IA dentro de Ajustes generales, dictado por voz, chat rápido de Inicio y prompts del protocolo
    { id: 'aihub', js: 'js/ai/ai-hub.js', css: 'css/ai/ai-ext.css', strings: 'aix', global: 'LPAIHub' },
    { id: 'aivoice', js: 'js/ai/ai-voice.js', global: 'LPVoice' },
    { id: 'aivoicechat', js: 'js/ai/ai-voicechat.js', global: 'LPVoiceChat' },
    // Esfera de partículas del modo voz a pantalla completa (se carga al activar la conversación por voz)
    // Visor de archivos (Bloque 4): el armazón y los analizadores se cargan al abrir un archivo; cada familia de visores, al necesitarla
    { id: 'viewer', js: ['js/files/viewer/vw-parse.js', 'js/files/viewer/vw-parse-data.js', 'js/files/viewer/vw-parse-bin.js', 'js/files/viewer/viewer.js'], css: 'css/files/viewer.css', strings: 'viewer', global: 'LPViewer' },
    { id: 'vw-basic', js: 'js/files/viewer/vw-basic.js', global: 'LPVwBasic' },
    { id: 'vw-docs', js: 'js/files/viewer/vw-docs.js', global: 'LPVwDocs' },
    { id: 'vw-archive', js: 'js/files/viewer/vw-archive.js', global: 'LPVwArchive' },
    { id: 'vw-3d', js: 'js/files/viewer/vw-3d.js', global: 'LPVw3d' },
    // Tipos de archivo (iconos, categorías y capacidades): fuente de verdad única
    { id: 'filetypes', js: 'js/files/filetypes.js', global: 'LPFileTypes' },
    // Selector ampliado de iconos de carpeta (catálogo buscable): solo al abrir un selector
    { id: 'foldericons', js: 'js/files/folder-icons.js', css: 'css/files/folder-icons.css', strings: 'foldericons', global: 'LPFolderIcons' },
    { id: 'aivoiceorb', js: 'js/ai/ai-voice-orb.js', css: 'css/ai/ai-voice-orb.css', global: 'LPVoiceOrb' },
    { id: 'aiproto', js: 'js/ai/ai-protocol.js', global: 'LPProtocol' },
    { id: 'aiquick', js: 'js/ai/ai-quick.js', css: 'css/ai/ai-ext.css', strings: 'aix', global: 'LPAIQuick' },
    // Markdown y LaTeX del chat completo, reutilizados por el chat rápido
    { id: 'aimd', js: 'js/ai/ai-md.js', global: 'LPMarkdown' },
    { id: 'aimath', js: 'js/ai/ai-math.js', global: 'LPMath' },
    // Bloque F: apariencia, paleta de comandos (Ctrl+K) y PWA. Textos compartidos en i18n/{es,en}/shell.json; estilos en css/core/shell.css
    { id: 'appearance', js: 'js/home/appearance.js', strings: 'shell', global: 'LPAppearance' },
    { id: 'palette', js: 'js/home/palette.js', strings: 'shell', global: 'LPPalette' },
    { id: 'pwa', js: 'js/core/pwa.js', strings: 'shell', global: 'LPPwa' },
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
    return new Promise<void>((resolve) => {
      if (document.querySelector('link[data-ext="' + href + '"]')) { resolve(); return; }
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = href + suffix; l.setAttribute('data-ext', href);
      l.onload = () => resolve(); l.onerror = () => resolve(); // un CSS que falla no debe impedir que el módulo funcione
      document.head.append(l);
    });
  }
  const scriptsLoaded = {};
  /** Carga un script clásico una sola vez (los fallos no se cachean). */
  function loadJs(src) {
    if (scriptsLoaded[src]) return scriptsLoaded[src];
    scriptsLoaded[src] = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src + suffix; s.async = true;
      s.onload = () => resolve(); s.onerror = () => { scriptsLoaded[src] = null; reject(new Error('No se pudo cargar ' + src)); };
      document.head.append(s);
    });
    return scriptsLoaded[src];
  }
  /** `js` puede ser una lista: se cargan en orden (uno puede depender del anterior). */
  function loadJsList(js) { return Array.isArray(js) ? js.reduce((p, f) => p.then(() => loadJs(f)), Promise.resolve()) : loadJs(js); }
  /** Módulo ES (p. ej. pdf.js): import() dinámico con el mismo ?v= que el resto de ficheros. */
  const esmLoaded = {};
  function loadEsm(src) {
    if (!esmLoaded[src]) esmLoaded[src] = import(new URL(src + suffix, document.baseURI).href).catch((e) => { esmLoaded[src] = null; throw e; });
    return esmLoaded[src];
  }
  function loadStrings(name) {
    if (!name) return Promise.resolve();
    if (stringsLoaded[name]) return stringsLoaded[name];
    const I = window.LPI18n;
    if (!I) return Promise.resolve();
    stringsLoaded[name] = I.ready.then(() => Promise.all([...new Set(['es', 'en', I.getLang()])].map((l) => fetch('i18n/' + l + '/' + name + '.json' + suffix, { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((o) => I.add(l, o))
      .catch((e) => console.error('ext: textos de ' + name + ' (' + l + ')', e)))));
    return stringsLoaded[name];
  }
  function ensure(m) {
    if (!loading[m.id]) {
      if (m.global && window[m.global]) loading[m.id] = loadStrings(m.strings).then(() => window[m.global]); // ya cargado por otra vía
      else {
        loading[m.id] = Promise.all([loadStrings(m.strings), m.css ? loadCss(m.css) : null, loadJsList(m.js)]).then(() => window[m.global])
          .catch((e) => { loading[m.id] = null; throw e; });
      }
    }
    return loading[m.id];
  }
  window.LPExt = { load: (id) => (byId[id] ? ensure(byId[id]) : Promise.reject(new Error('módulo desconocido: ' + id))), script: loadJs, esm: loadEsm, url: (p) => new URL(p + suffix, document.baseURI).href };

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
  /* ---------- Ajustes generales: pestaña «Apariencia» (Bloque F1) ---------- */
  function decorateAppearance(open) {
    const bar = document.querySelector('.settings-tabs');
    if (!bar || bar.querySelector('[data-stab="apariencia"]')) return;
    const I = window.LPI18n;
    const strings = window.LPExt.load('appearance').then(() => window.LPExt.load('pwa')); // también carga los textos shell.*
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'settings-tab'; b.dataset.stab = 'apariencia';
    b.textContent = I ? I.t('settings.appearance') : 'Apariencia';
    const ia = bar.querySelector('[data-stab="ia"]');
    if (ia) bar.insertBefore(b, ia); else bar.appendChild(b);
    bar.querySelectorAll('.settings-tab').forEach((x) => { if (x !== b) x.addEventListener('click', () => { const s = document.getElementById('setSave'); if (s) s.hidden = false; }); });
    b.addEventListener('click', () => {
      bar.querySelectorAll('.settings-tab').forEach((x) => x.classList.toggle('active', x === b));
      const body = document.getElementById('settingsBody');
      if (!body) return;
      body.innerHTML = '';
      const s = document.getElementById('setSave'); if (s) s.hidden = true; // cada cambio de apariencia se guarda al momento
      const box = document.createElement('div');
      box.className = 'ap-host';
      body.appendChild(box);
      strings.then(() => window.LPAppearance.mountSettings(box)).catch((e) => { box.textContent = e.message; console.error(e); });
    });
    if (open) b.click();
  }
  window.LPExt.openAppearance = function () {
    const btn = document.getElementById('settingsBtn') || document.getElementById('profileBtn');
    if (!btn) return false;
    btn.click();
    let n = 0;
    const wait = setInterval(() => {
      const tab = document.querySelector('.settings-tab[data-stab="apariencia"]');
      if (tab) { clearInterval(wait); tab.click(); } else if (++n > 60) clearInterval(wait);
    }, 100);
    return true;
  };

  (function () {
    let real = typeof window.LPSettingsFactory === 'function' ? window.LPSettingsFactory : null;
    function wrapped(ctx) {
      const m = real(ctx);
      const orig = m.openSettings;
      m.openSettings = function (tab) {
        const ia = tab === 'ia';
        const ap = tab === 'apariencia';
        const r = orig.call(m, ia || ap ? 'cuenta' : tab);
        try { decorateSettings(ia); } catch (e) { console.error('ext: pestaña IAs de Ajustes', e); }
        try { decorateAppearance(ap); } catch (e) { console.error('ext: pestaña Apariencia de Ajustes', e); }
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

  /* ---------- Inicio: botón «Chat rápido» junto a «Ir» (el módulo pesado solo se carga si hay IA configurada) ---------- */
  function initQuick() {
    const q = document.getElementById('searchQuery');
    const go = document.getElementById('searchBtn');
    if (!q || !go) return;
    let mod = null, on = false, checkedAt = 0, checking = null;
    const modes = document.querySelector('.search-modes');
    if (!modes) return;
    // «Chat rápido» es un modo más de la barra de búsqueda (junto a Web, Imágenes y Vídeo); oculto hasta que haya IA configurada
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'mode-btn'; btn.dataset.mode = 'quick'; btn.id = 'quickChatBtn'; btn.hidden = true;
    btn.dataset.i18n = 'home.quickChat'; btn.textContent = window.LPI18n.t('home.quickChat');
    modes.append(btn);
    const get = () => window.LPExt.load('aiquick').then((m) => { mod = m; return m; });
    const T = (k) => { const I = window.LPI18n; return I ? I.t('aix.' + k) : k; };
    const leaveMode = () => { const w = document.querySelector('.mode-btn[data-mode="web"]'); if (w) w.click(); };
    // app.js avisa de cada cambio de modo; aquí solo se activa o desactiva el panel del chat rápido
    document.addEventListener('lp:search-mode', (e) => {
      const v = (e as CustomEvent).detail === 'quick';
      if (v === on) return;
      on = v;
      if (on) (q as HTMLInputElement).placeholder = T('quickPlaceholder');
      get().then((m) => m.toggle(q, on)).then((r) => { if (on && r === false) leaveMode(); }).catch((er) => console.error(er));
      if (on) q.focus();
    });
    function setOn(v) { if (!v && on) leaveMode(); }
    // ¿Hay IA configurada? Solo entonces se muestra el modo (al arrancar, al volver a la pestaña y al enfocar el buscador)
    function check(force) {
      if (checking) return checking;
      if (!force && Date.now() - checkedAt < 60000) return Promise.resolve();
      if (!aiTabOn()) { btn.hidden = true; setOn(false); return Promise.resolve(); }
      checkedAt = Date.now();
      checking = get().then((m) => m.refresh()).then((ok) => {
        btn.hidden = !ok; btn.textContent = T('quickTitle');
        if (!ok) setOn(false);
      }).catch(() => { btn.hidden = true; }).finally(() => { checking = null; });
      return checking;
    }
    q.addEventListener('focus', () => check(false));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(false); });
    document.addEventListener('lp:ai-config', () => check(true)); // ai-settings.js avisa al guardar proveedores
    setTimeout(() => check(true), 1200);
    // En fase de captura, antes que los manejadores de app.js: en modo chat rápido el buscador normal no ve ni la escritura ni Intro
    document.addEventListener('input', (e) => {
      if (e.target !== q || !on) return;
      e.stopImmediatePropagation();
      const box = document.getElementById('autocomplete');
      if (box) { box.classList.remove('show'); box.innerHTML = ''; }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.target !== q || !on) return;
      if (e.key === 'Escape') { e.stopImmediatePropagation(); setOn(false); return; }
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault(); e.stopImmediatePropagation();
        get().then((m) => m.submit(q)).catch((er) => console.error(er));
      }
    }, true);
    // «Ir» en modo chat rápido también envía la consulta a la IA
    go.addEventListener('click', (e) => {
      if (!on) return;
      e.preventDefault(); e.stopImmediatePropagation();
      get().then((m) => m.submit(q)).catch((er) => console.error(er));
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initQuick); else initQuick();

  /* ---------- Bloque F: apariencia, diseño, paleta de comandos y PWA ---------- */
  // El aviso de instalación puede dispararse antes de cargar pwa.js: se guarda aquí
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__lpInstallEvt = e; });

  const hostApp = () => (window.LPApp && window.LPApp.host) || null;

  function initShell() {
    const host = hostApp();
    if (!host) return;
    window.LPExt.load('appearance').then((m) => m.init(host)).catch((e) => console.error('ext: apariencia', e));
    window.LPExt.load('pwa').then((m) => m.init(host)).catch((e) => console.error('ext: PWA', e));
  }
  document.addEventListener('lp:config-ready', initShell, { once: true });

  // Ctrl/Cmd+K abre la paleta de comandos (en fase de captura: gana al enfoque del buscador superior y funciona también escribiendo)
  function openPalette(prefill?) {
    const host = hostApp();
    if (!host) return;
    Promise.all([window.LPExt.load('appearance'), window.LPExt.load('palette'), window.LPExt.load('pwa')]).then(([ap, pal]) => {
      ap.init(host); pal.init(host); pal.open(prefill);
    }).catch((e) => console.error('ext: paleta', e));
  }
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const host = hostApp();
    const sc = (host && host.state.config.shortcuts && host.state.config.shortcuts.search) || 'k';
    const k = (e.key || '').toLowerCase();
    if (k !== 'k' && k !== String(sc).toLowerCase()) return;
    if (!host || !host.state.loaded) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (window.LPPalette && window.LPPalette.isOpen()) window.LPPalette.close(true); else openPalette();
  }, true);
  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest && (e.target as HTMLElement).closest('.search-hint')) { e.preventDefault(); openPalette(); } });
  window.LPExt.openPalette = openPalette;
})();
