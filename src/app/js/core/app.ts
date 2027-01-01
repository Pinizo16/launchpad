/**
 * Launchpad Dashboard - Frontend
 * Persistent JSON backend + modern UX
 */
(() => {
  'use strict';

  const { escapeHtml, escapeAttr, safeHttpUrl, safeImgSrc, normalizeLinkList, DEFAULT_TABS, tabEnabled } = window.LPUtil;

  // Fallback de iconos sin handlers inline (compatible con CSP script-src 'self')
  document.addEventListener('error', (ev) => {
    const el = ev.target;
    if (!el || (el as HTMLElement).tagName !== 'IMG' || !(el as HTMLElement).dataset || !(el as HTMLElement).dataset.fallback) return;
    const mode = (el as HTMLElement).dataset.fallback;
    delete (el as HTMLElement).dataset.fallback; // un solo intento
    if (mode === 'icon') (el as HTMLInputElement).src = ICONS.default + 'example.com';
    else if (mode === 'hide') (el as HTMLElement).style.display = 'none';
    else if (mode === 'invisible') (el as HTMLElement).style.visibility = 'hidden';
  }, true);


  const L = () => window.LaunchpadLoader;

  // Indicador de carga LOCAL: solo el elemento que se está cargando se atenúa y muestra el giro (clase .is-busy); ya no se
  // bloquea toda la pantalla. El loader a pantalla completa queda solo para operaciones con barra de progreso (opts.progress).
  const LPBusy = window.LPBusy = {
    on(els) { (els || []).forEach((e) => { if (e) { e._busy = (e._busy || 0) + 1; e.classList.add('is-busy'); e.setAttribute('aria-busy', 'true'); } }); },
    off(els) { (els || []).forEach((e) => { if (e && e._busy && --e._busy <= 0) { e._busy = 0; e.classList.remove('is-busy'); e.removeAttribute('aria-busy'); } }); },
    /** Filas de Drive afectadas (ids) o, si no hay, la tabla de archivos. */
    filesTargets(ids) {
      const rows = (ids || []).map((id) => document.querySelector('#filesBody tr[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]')).filter(Boolean);
      if (rows.length) return rows;
      const w = document.querySelector('#view-files .files-table-wrap');
      return w ? [w] : [];
    },
  };
  async function withLoader(message, fn, opts?) {
    opts = opts || {};
    if (opts.progress != null) { // con barra de progreso sí se usa el loader completo
      const loader = L();
      if (loader) loader.show(message, opts);
      try { return await fn(loader); } finally { if (loader) loader.hide(); }
    }
    const ids = opts.ids || (state.currentView === 'files' ? Array.from(state.selectedFiles || []) : []);
    const targets = state.currentView === 'files' ? LPBusy.filesTargets(ids) : [];
    LPBusy.on(targets);
    try {
      return await fn(null);
    } finally {
      LPBusy.off(targets);
    }
  }

  // ===== STATE =====
  const state = {
    links: ({} as Record<string, any>),
    sections: [], // [{id, name, order}] dynamic user sections
    pinned: [],
    usage: {},
    history: [],
    searches: [],
    groups: [],
    config: ({ theme: 'dark', language: 'auto', autoBackup: true, maxHistory: 100, folderIcons: {} } as Record<string, any>),
    notes: [],
    tasks: [],
    countdowns: [],
    currentCategory: 'inicio',
    currentView: 'home',
    searchMode: 'web',
    editMode: false,
    loaded: false,
    currentFolderId: null,
    selectedFiles: new Set(),
    lastSelectedId: null,
    user: null,
    driveFolderId: 'root',
    driveFiles: [],
    driveSource: null,
    driveStack: [{ id: 'root', get name() { return t('files.myDrive'); } }],
    driveNextPageToken: null,
    undoStack: [],
    driveCache: {},
    driveCacheTTL: 90000,
    folderSizeCache: {},
    newsTempOpen: false // «Ver todas» con la pestaña Noticias desactivada: el botón del menú existe solo mientras se está en ella (no se guarda)
  };
  let newsMod = null; // módulo de Noticias (js/home/news.js), se carga bajo demanda
  let newsPromise = null;
  let panelMod = null; // panel lateral de Inicio (js/home/panel.js), bajo demanda
  let panelPromise = null;


  // ===== i18n: los textos viven en i18n/es/general.json e i18n/en/general.json (runtime en js/core/i18n.js) =====
  const I18N = window.LPI18n;
  function appLang() { return I18N.getLang(); }
  function t(...args: any[]): any;
  function t(key?) { return I18N.t.apply(null, arguments); }
  const dateLocale = () => ({ es: 'es-ES', en: 'en-GB' }[appLang()] || appLang());
  function applyLanguage(rerender?) {
    const wait = I18N.setPref((state.config && state.config.language) || 'auto');
    if (wait) return void wait.then(() => applyLanguage(rerender));
    document.documentElement.lang = appLang();
    if (window.LPTools) window.LPTools.refreshLang();
    if (window.LPAI) window.LPAI.refreshLang();
    if (newsMod) newsMod.onLang();
    I18N.apply(document);
    if (rerender && state.loaded) { try { renderAll(); } catch (_) { /* aún sin datos */ } }
    try { updateEditUI(); } catch (_) { /* noop */ }
  }

  // Fallback labels only when sections array is empty (first load before API)
  // Secciones por defecto: si el usuario no las ha renombrado se muestran en el idioma activo
  const DEFAULT_SECTION_KEYS = ['nav.home', 'nav.pinned', 'nav.mostUsed', 'sections.default.busqueda', 'sections.default.comunicacion', 'sections.default.productividad', 'sections.default.entretenimiento'];
  const DEFAULT_SECTION_BY_ID = { inicio: 'nav.home', busqueda: 'sections.default.busqueda', comunicacion: 'sections.default.comunicacion', productividad: 'sections.default.productividad', entretenimiento: 'sections.default.entretenimiento' };
  function secName(sec) {
    if (!sec) return '';
    const name = String(sec.name || '');
    const byId = DEFAULT_SECTION_BY_ID[sec.id];
    const key = (byId && [I18N.tIn('es', byId), I18N.tIn('en', byId)].includes(name)) ? byId
      : DEFAULT_SECTION_KEYS.find((k) => name === I18N.tIn('es', k) || name === I18N.tIn('en', k));
    return key ? t(key) : name;
  }

  function getSections() {
    if (Array.isArray(state.sections) && state.sections.length) {
      return [...state.sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    // Derive from links keys if sections not yet migrated
    const keys = Object.keys(state.links || {});
    if (keys.length) {
      return keys.map((id, i) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1), order: i }));
    }
    return [{ id: 'inicio', name: t('nav.home'), order: 0 }];
  }

  // ===== Modos de trabajo (widget «Modos» del panel): filtran secciones de Inicio, grupos y fijadas =====
  function modesCfg() {
    const m = state.config && state.config.modes;
    return m && typeof m === 'object' && Array.isArray(m.list) ? m : { activeId: '', list: [] };
  }
  function activeMode() {
    if (!panelWidgetOn('modes')) return null; // sin el widget no hay forma de cambiar de modo: no se filtra nada
    const m = modesCfg();
    return m.list.find((x) => x.id === m.activeId) || null;
  }
  /** kind: 'sections' | 'groups' | 'pinned'. Lista ausente (null) = sin filtro. En modo edición nunca se filtra. */
  function modeAllows(kind, id) {
    if (state.editMode || id == null) return true;
    const m = activeMode();
    if (!m) return true;
    const l = m[kind];
    return !Array.isArray(l) || l.indexOf(id) !== -1;
  }
  function getVisibleSections() { return getSections().filter((s) => modeAllows('sections', s.id)); }
  // Si se borra una sección, un grupo o una fijada, se limpia de los modos
  function pruneModes() {
    const m = state.config && state.config.modes;
    if (!state.loaded || !m || !Array.isArray(m.list) || !m.list.length) return;
    const have = {
      sections: new Set(getSections().map((s) => s.id)),
      groups: new Set((state.groups || []).map((g) => g.id)),
      pinned: new Set((state.pinned || []).map((p) => p.id).filter(Boolean)),
    };
    let changed = false;
    m.list.forEach((x) => {
      Object.keys(have).forEach((k) => {
        if (!Array.isArray(x[k])) return;
        const n = x[k].filter((id) => have[k].has(id));
        if (n.length !== x[k].length) { x[k] = n; changed = true; }
      });
    });
    if (changed) scheduleSave({ key: 'config', data: state.config });
  }
  function applyModes() {
    renderCategoryTabs();
    renderCategories();
    renderSidebar();
    renderGroups();
    const m = activeMode();
    if (m && m.search) {
      const b = document.querySelector('.mode-btn[data-mode="' + m.search + '"]');
      if (b && !b.classList.contains('active')) b.click();
    }
  }
  function setActiveMode(id) {
    const m = modesCfg();
    state.config.modes = { ...m, activeId: id && m.list.some((x) => x.id === id) ? id : '' };
    scheduleSave({ key: 'config', data: state.config });
    applyModes();
  }

  const ICONS = {
    default: 'https://www.google.com/s2/favicons?sz=128&domain='
  };

  // Curated suggestions when adding a link (not live global stats)
  const SUGGESTED_LINKS = [
    { name: 'Google', url: 'https://www.google.com/' },
    { name: 'Gmail', url: 'https://mail.google.com/' },
    { name: 'Drive', url: 'https://drive.google.com/' },
    { name: 'Calendar', url: 'https://calendar.google.com/' },
    { name: 'Keep', url: 'https://keep.google.com/' },
    { name: 'Docs', url: 'https://docs.google.com/' },
    { name: 'Sheets', url: 'https://sheets.google.com/' },
    { name: 'Slides', url: 'https://slides.google.com/' },
    { name: 'Meet', url: 'https://meet.google.com/' },
    { name: 'YouTube', url: 'https://www.youtube.com/' },
    { name: 'Maps', url: 'https://maps.google.com/' },
    { name: 'Photos', url: 'https://photos.google.com/' },
    { name: 'Translate', url: 'https://translate.google.com/' },
    { name: 'GitHub', url: 'https://github.com/' },
    { name: 'GitLab', url: 'https://gitlab.com/' },
    { name: 'ChatGPT', url: 'https://chatgpt.com/' },
    { name: 'Grok', url: 'https://grok.com/' },
    { name: 'Claude', url: 'https://claude.ai/' },
    { name: 'X / Twitter', url: 'https://x.com/' },
    { name: 'WhatsApp Web', url: 'https://web.whatsapp.com/' },
    { name: 'Telegram', url: 'https://web.telegram.org/' },
    { name: 'Discord', url: 'https://discord.com/app' },
    { name: 'Spotify', url: 'https://open.spotify.com/' },
    { name: 'Netflix', url: 'https://www.netflix.com/' },
    { name: 'Twitch', url: 'https://www.twitch.tv/' },
    { name: 'Notion', url: 'https://www.notion.so/' },
    { name: 'Trello', url: 'https://trello.com/' },
    { name: 'Figma', url: 'https://www.figma.com/' },
    { name: 'Canva', url: 'https://www.canva.com/' },
    { name: 'Reddit', url: 'https://www.reddit.com/' },
    { name: 'Wikipedia', url: 'https://es.wikipedia.org/' },
    { name: 'LinkedIn', url: 'https://www.linkedin.com/' },
    { name: 'Outlook', url: 'https://outlook.live.com/' },
    { name: 'Amazon', url: 'https://www.amazon.es/' },
    { name: 'Stack Overflow', url: 'https://stackoverflow.com/' },
  ];

  // ===== API (compatible with Hostinger shared hosting) =====
  // Uses query string so it works even if mod_rewrite is limited
  function apiUrl(path) {
    return 'api/index.php?path=' + encodeURIComponent(path);
  }
  async function parseJsonResponse(r) {
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch (_) {
      throw new Error(text || (t('err.http') + r.status));
    }
    if (!r.ok) {
      const err = new Error(data.error || data.message || (t('err.http') + r.status));
      (err as any).code = data.code || r.status;
      (err as any).data = data;
      throw err;
    }
    return data;
  }
  const api = {
    async get(path) {
      const r = await fetch(apiUrl(path), { credentials: 'include' });
      return parseJsonResponse(r);
    },
    // opts.keepalive: la petición sobrevive a una navegación (límite del navegador: ~64 KB de cuerpo)
    async post(path, body, opts?) {
      const r = await fetch(apiUrl(path), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        ...(opts && opts.keepalive ? { keepalive: true } : {})
      });
      return parseJsonResponse(r);
    },
    async driveList(folderId = 'root', pageToken = '') {
      const url = 'api/index.php?path=' + encodeURIComponent('drive/list') +
        '&folderId=' + encodeURIComponent(folderId) +
        (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      const r = await fetch(url, { credentials: 'include' });
      return parseJsonResponse(r);
    },
    async uploadIcon(file) {
      const fd = new FormData();
      fd.append('icon', file);
      const r = await fetch('api/index.php?path=' + encodeURIComponent('drive/icon-upload'), {
        method: 'POST',
        credentials: 'include',
        body: fd
      });
      return parseJsonResponse(r);
    }
  };

  const FOLDER_ICONS = [
    'folder', 'folder_open', 'folder_special', 'folder_shared', 'topic',
    'work', 'school', 'home', 'cloud', 'inventory_2',
    'photo_library', 'music_note', 'movie', 'description', 'code',
    'science', 'sports_esports', 'favorite', 'star', 'bolt'
  ];
  /** Sustituye la rejilla corta de iconos de carpeta por el catálogo buscable (se carga solo ahora). Si falla, queda la rejilla corta. */
  function upgradeIconPicker(hostId, current, onPick) {
    if (!window.LPExt) return;
    window.LPExt.load('foldericons').then((M) => {
      const host = document.getElementById(hostId);
      if (host && host.isConnected) M.mount(host, { value: current, onSelect: onPick });
    }).catch((e) => console.error(e));
  }

  const GROUP_ICONS = [
    'tab_group', 'dashboard', 'apps', 'grid_view', 'view_module',
    'work', 'school', 'home', 'language', 'public',
    'chat', 'mail', 'videocam', 'music_note', 'sports_esports',
    'code', 'terminal', 'cloud', 'shopping_cart', 'favorite'
  ];

  // Debounced save
  let saveTimer = null;
  function setSaveStatus(text, ok?) {
    let el = document.getElementById('saveStatus');
    if (!el) {
      el = document.createElement('div');
      el.id = 'saveStatus';
      el.className = 'save-status';
      document.querySelector('.topbar-actions')?.prepend(el);
    }
    el.textContent = text;
    el.classList.toggle('ok', !!ok);
    el.classList.toggle('err', ok === false);
    el.hidden = !text;
  }

  const pendingSaves = new Map();
  let saveChain = Promise.resolve();

  function buildSaveBody(batch) {
    const body = {};
    batch.forEach((v, k) => { body[k] = v; });
    return body;
  }

  // Acumula TODAS las claves pendientes (antes solo sobrevivía la última llamada)
  function scheduleSave(partial = null) {
    if (partial && partial.key) {
      pendingSaves.set(partial.key, partial.data);
    } else {
      // Sin clave: se guarda todo el estado (claves explícitas, nunca un marcador)
      pendingSaves.set('links', state.links);
      pendingSaves.set('sections', state.sections);
      pendingSaves.set('pinned', state.pinned);
      pendingSaves.set('groups', state.groups);
      pendingSaves.set('config', state.config);
      pendingSaves.set('history', state.history);
      pendingSaves.set('usage', state.usage);
      pendingSaves.set('searches', state.searches || []);
    }
    clearTimeout(saveTimer);
    setSaveStatus(t('save.saving'));
    saveTimer = setTimeout(flushSaves, 400);
  }

  function flushSaves() {
    clearTimeout(saveTimer);
    saveChain = saveChain.then(doFlush, doFlush); // serializa: nunca dos POST a la vez
    return saveChain;
  }

  async function doFlush() {
    if (!pendingSaves.size) return;
    const batch = new Map(pendingSaves);
    pendingSaves.clear();
    let shown = false;
    const slow = setTimeout(() => { // guardado lento: solo el indicador de estado, sin bloquear la pantalla
      shown = true;
      setSaveStatus(t('common.save') === 'Save' ? 'Saving…' : t('save.savingChanges'), true);
    }, 450);
    try {
      await api.post('data', buildSaveBody(batch));
      setSaveStatus(t('toast.saved'), true);
      setTimeout(() => setSaveStatus(''), 1500);
    } catch (e) {
      console.error(e);
      // Reencolar para no perder cambios si el servidor falló
      batch.forEach((v, k) => { if (!pendingSaves.has(k)) pendingSaves.set(k, v); });
      setSaveStatus(t('save.error'), false);
      toast(t('save.errorPrefix') + (e.message || t('common.server')), 'error');
    } finally {
      clearTimeout(slow);
      if (shown) setSaveStatus('');
    }
  }

  // Último intento al cerrar/ocultar la pestaña.
  // - sendBeacon solo se da por bueno si devuelve true (false = cola del navegador llena).
  // - Cuerpos grandes (> ~60 KB) o beacon rechazado: fetch con keepalive (límite del navegador ~64 KB).
  // - Si nada de eso es posible, se conservan las claves pendientes (no se descartan en silencio).
  window.addEventListener('pagehide', () => {
    if (!pendingSaves.size || !state.loaded) return;
    try {
      const body = JSON.stringify(buildSaveBody(pendingSaves));
      let sent = false;
      if (navigator.sendBeacon && body.length < 60000) {
        sent = navigator.sendBeacon(apiUrl('data'), new Blob([body], { type: 'application/json' })) === true;
      }
      if (!sent && body.length < 63000 && typeof fetch === 'function') {
        fetch(apiUrl('data'), {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true
        }).catch(() => {});
        sent = true;
      }
      if (sent) pendingSaves.clear();
    } catch (_) {}
  });

  async function loadAll() {
    const _boot = L();
    if (_boot) _boot.show('Launchpad');
    try {
      // Auth gate
      const me = await api.get('me');
      if (!me.authenticated) {
        if (_boot) _boot.hide();
        window.location.href = 'api/auth/login.php';
        return;
      }
      state.user = me;
      updateProfileUI();

      const data = await api.get('data');
      state.links = (data.links && !Array.isArray(data.links)) ? data.links : {};
      Object.keys(state.links).forEach((k) => { state.links[k] = normalizeLinkList(state.links[k]); });
      state.sections = Array.isArray(data.sections) ? data.sections : [];
      if (!state.sections.length && Object.keys(state.links).length) {
        state.sections = Object.keys(state.links).map((id, i) => ({
          id,
          name: id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, ' '),
          order: i
        }));
        scheduleSave({ key: 'sections', data: state.sections });
      }
      if (!state.sections.length) {
        state.sections = [{ id: 'busqueda', name: t('search.label'), order: 0 }];
      }
      state.pinned = normalizeLinkList(data.pinned);
      state.usage = (data.usage && !Array.isArray(data.usage)) ? data.usage : {};
      state.history = normalizeLinkList(data.history);
      state.searches = Array.isArray(data.searches) ? data.searches : [];
      // Migrar búsquedas antiguas guardadas en config
      if (!state.searches.length && Array.isArray(state.config.searches) && state.config.searches.length) {
        state.searches = state.config.searches.slice();
        scheduleSave({ key: 'searches', data: state.searches });
        try { delete state.config.searches; scheduleSave({ key: 'config', data: state.config }); } catch (_) {}
      }
      state.groups = (Array.isArray(data.groups) ? data.groups : []).map((g) => ({ ...g, links: normalizeLinkList(g && g.links) }));
      state.notes = Array.isArray(data.notes) ? data.notes : [];
      state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
      state.countdowns = Array.isArray(data.countdowns) ? data.countdowns : [];
      state.config = { ...state.config, ...(data.config || {}) };
      if (!state.config.folderIcons || Array.isArray(state.config.folderIcons)) state.config.folderIcons = {};
      if (!state.config.shortcuts) {
        state.config.shortcuts = { home: 'h', groups: 'g', files: 'f', stats: 'i' };
      }
      if (state.config.showRecent === undefined) state.config.showRecent = true;
      if (state.config.openLinksIn === undefined) state.config.openLinksIn = 'new';
      if (state.config.density === undefined) state.config.density = 'comfortable';
      applyDensity();
      applyRecentVisibility();
      const secs = getSections();
      if (state.config.defaultSection && secs.find(s => s.id === state.config.defaultSection)) {
        state.currentCategory = state.config.defaultSection;
      } else if (!secs.find(s => s.id === state.currentCategory)) {
        state.currentCategory = secs[0]?.id || 'busqueda';
      }
      state.loaded = true;
      state.editMode = false;
      applyTheme(state.config.theme || 'dark', false);
      if (state.config.reduceMotion) document.documentElement.classList.add('reduce-motion');
      applyLanguage();
      renderAll();
      renderPanel();
      document.dispatchEvent(new CustomEvent('lp:config-ready')); // Bloque F: apariencia, diseño y paleta se enganchan aquí
      loadAiSuggestions();
      if (toolsNeededAtBoot()) {
        loadTools().then(initTools).catch((e) => console.error(e));
        plannerBootCheck();
      } else {
        plannerBootCheck().then((need) => { if (need) loadTools().then(initTools).catch((e) => console.error(e)); });
      }
      resumeZipJob();
      // Tras cambiar de idioma se vuelve a la vista en la que se estaba
      try {
        const back = sessionStorage.getItem('lp_view');
        sessionStorage.removeItem('lp_view');
        if (back && back !== 'home') switchView(back);
      } catch (_) { /* sin almacenamiento */ }
      if (_boot) _boot.hide();
      requestAnimationFrame(() => setTimeout(renderSidebar, 120));
      if (!state.config.tutorialDone) {
        setTimeout(showTutorial, 600);
      }
      // Background Drive metadata (does not block UI)
      setTimeout(() => {
        if (!tabEnabled(state.config.sidebarTabs, 'files')) return;
        api.driveList('root').then(data => {
          state.driveCache['root'] = {
            files: data.files || [],
            ts: Date.now(),
            source: data.source,
            nextPageToken: data.nextPageToken
          };
        }).catch(() => {});
      }, 1800);
    } catch (e) {
      console.error(e);
      if (_boot) _boot.hide();
      if (e.code === 'auth_required' || (e.message && /No autenticado|401/.test(e.message))) {
        window.location.href = 'api/auth/login.php';
        return;
      }
      toast(t('load.serverError') + (e.message || 'error'), 'error');
    }
  }

  function updateProfileUI() {
    const el = document.getElementById('userProfile');
    if (!el || !state.user) return;
    const name = state.user.name || state.user.email || t('common.user');
    const pic = state.user.picture || '';
    el.innerHTML = `
      <button type="button" class="profile-btn" id="profileBtn" title="${escapeAttr(name)}">
        ${pic ? `<img src="${escapeAttr(pic)}" alt="" class="profile-avatar" width="28" height="28" />` : `<span class="material-symbols-outlined">account_circle</span>`}
        <span class="profile-name">${escapeHtml(name.split(' ')[0])}</span>
      </button>`;
    document.getElementById('profileBtn')?.addEventListener('click', openSettings);
  }


  // ===== Recomendaciones de cambios por IA =====
  // El cron del servidor (cada 7 días) guarda los cambios sugeridos en el usuario; aquí se avisa y se aplican.
  function lt(es, en) { return appLang() === 'en' ? en : es; }

  /**
   * Muchas vistas ya pintadas guardan sus textos: al cambiar de idioma se guarda, se funde la pantalla y se
   * vuelve a abrir la misma vista ya traducida.
   */
  async function relaunchInLanguage() {
    await flushSaves();
    if (pendingSaves.size) return; // no se pudo guardar: ya se avisó, no se recarga
    try { sessionStorage.setItem('lp_view', state.currentView); } catch (_) { /* sin almacenamiento */ }
    document.documentElement.classList.add('lang-out');
    // Si la persona cancela el aviso de salida (hay algo en curso), la pantalla vuelve
    setTimeout(() => setTimeout(() => document.documentElement.classList.remove('lang-out'), 1500), 220);
    setTimeout(() => location.reload(), 220);
  }

  // Una herramienta de la IA cambió archivos: «Archivos» no puede seguir enseñando la lista guardada
  document.addEventListener('lp:drive-changed', () => {
    state.driveCache = {};
    state.folderSizeCache = {};
    if (state.currentView === 'files') loadDriveFolder(state.driveFolderId || 'root', { force: true, silent: true });
  });

  async function loadAiSuggestions() {
    if (!state.config.aiRecommendations) return;
    try {
      const r = await api.get('ai/suggestions');
      if (!r || !Array.isArray(r.items) || !r.items.length || r.seen) return;
      showAiSuggestionsBanner(r.items);
    } catch (_) { /* sin sugerencias */ }
  }

  function hideAiSuggestionsBanner() {
    const bar = document.getElementById('aiRecBanner');
    if (bar) bar.hidden = true;
  }

  function showAiSuggestionsBanner(items) {
    let bar = document.getElementById('aiRecBanner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'aiRecBanner';
      bar.className = 'ai-rec-banner';
      const host = document.querySelector('.topbar') || document.querySelector('main') || document.body;
      host.parentNode.insertBefore(bar, host.nextSibling);
    }
    const n = items.length;
    bar.innerHTML = '<div class="ai-rec-banner-inner"><span class="material-symbols-outlined">auto_awesome</span> '
      + '<span>' + (n === 1
        ? t('app.you_have_1_ai_suggested')
        : t('app.you_have_n_ai_suggested', n))
      + '</span> <button type="button" class="primary-btn" id="aiRecViewBtn">' + t('app.view_suggested_changes') + '</button>'
      + ' <button type="button" class="ghost-btn" id="aiRecDismiss" title="' + escapeAttr(t('app.dismiss')) + '" aria-label="' + escapeAttr(t('app.dismiss')) + '">×</button></div>';
    bar.hidden = false;
    document.getElementById('aiRecViewBtn').onclick = () => openAiSuggestionsModal(items);
    document.getElementById('aiRecDismiss').onclick = async () => {
      // Cerrar el aviso sin mirarlos equivale a rechazarlos
      bar.hidden = true;
      try { await api.post('ai/suggestions', { clear: true }); } catch (_) {}
    };
  }

  const AI_REC_TYPES = {
    add_link: ['add_link', 'rec.type.shortcut'],
    update_link: ['edit', 'rec.type.shortcut'],
    update_link_img: ['image', 'rec.type.icon'],
    remove_link: ['link_off', 'rec.type.shortcut'],
    add_group: ['create_new_folder', 'rec.type.group'],
    add_to_group: ['library_add', 'rec.type.group'],
    update_group: ['edit', 'rec.type.group'],
    remove_group: ['folder_delete', 'rec.type.group'],
    add_section: ['add_box', 'rec.type.section'],
    reorder_section_links: ['swap_vert', 'rec.type.order'],
    remove_section: ['delete_sweep', 'rec.type.section'],
    rename_chat: ['chat', 'rec.type.chat'],
    enable_tab: ['tune', 'rec.type.setting']
  };

  /** Línea extra bajo el detalle: dónde y cómo se aplicará exactamente el cambio. */
  function aiRecExtra(it) {
    const p = it.payload || {};
    switch (it.type) {
      case 'add_link': return p.sectionName ? t('rec.willAdd', p.sectionName) : '';
      case 'update_link': {
        const bits = [];
        if (p.name) bits.push(t('rec.name', p.name));
        if (p.url) bits.push('URL → ' + p.url);
        if (p.sectionName) bits.push(t('rec.section', p.sectionName));
        return bits.join(' · ');
      }
      case 'add_group': return (p.links || []).map((l) => l.name).join(', ');
      case 'add_section': return t('rec.moveCount', p.count || 0);
      case 'update_group': return p.newName ? t('rec.newName', p.newName) : '';
      case 'rename_chat': return p.oldTitle ? '«' + p.oldTitle + '» → «' + p.title + '»' : '';
      default: return '';
    }
  }

  /** Icono de apoyo para cada sugerencia (el del sitio o el del atajo afectado). */
  function aiRecIconSrc(it) {
    const p = it.payload || {};
    let src = '';
    if (it.type === 'update_link_img') {
      src = favicon(p.url || findLinkRef(p)?.link.url || '', '') || p.img || '';
    } else if (it.type === 'remove_link') {
      const ref = findLinkRef(p);
      src = ref ? favicon(ref.link.url, ref.link.img) : '';
    } else if (it.type === 'add_link' || it.type === 'add_to_group') {
      src = p.url ? favicon(p.url, '') : '';
    }
    return safeImgSrc(src) || '';
  }

  function findLinkRef(p) {
    const id = p && p.id;
    const name = String((p && p.name) || '').toLowerCase();
    for (const sid of Object.keys(state.links || {})) {
      const list = state.links[sid] || [];
      for (let i = 0; i < list.length; i++) {
        const l = list[i];
        if ((id && l.id === id) || (!id && name && String(l.name || '').toLowerCase() === name)) return { sid, idx: i, link: l };
      }
    }
    return null;
  }

  async function openAiSuggestions() {
    const r = await api.get('ai/suggestions');
    const items = (r && Array.isArray(r.items)) ? r.items : [];
    if (!items.length) { toast(t('app.no_pending_suggested_changes')); return; }
    openAiSuggestionsModal(items);
  }

  function openAiSuggestionsModal(items) {
    items = Array.isArray(items) ? items.slice() : [];
    const groups = { add: [], change: [], remove: [] };
    items.forEach((it) => {
      const k = String(it.kind || 'add').toLowerCase();
      (groups[k] || groups.add).push(it);
    });
    const row = (it) => {
      const ico = aiRecIconSrc(it);
      const meta = AI_REC_TYPES[it.type] || ['auto_awesome', ''];
      const extra = aiRecExtra(it);
      return '<div class="ai-rec-item" data-id="' + escapeAttr(it.id) + '">'
        + (ico ? '<img class="ai-rec-ico" src="' + escapeAttr(ico) + '" alt="" width="32" height="32" loading="lazy" />' : '<span class="material-symbols-outlined ai-rec-ico">' + meta[0] + '</span>')
        + '<div class="grow"><strong>' + escapeHtml(it.title || '') + '</strong>'
        + (meta[1] ? ' <span class="ai-rec-tag">' + escapeHtml(t(meta[1])) + '</span>' : '')
        + '<div class="muted">' + escapeHtml(it.detail || '') + '</div>'
        + (extra ? '<div class="muted ai-rec-extra">' + escapeHtml(extra) + '</div>' : '') + '</div>'
        + '<button type="button" class="primary-btn" data-accept="' + escapeAttr(it.id) + '">' + t('app.accept') + '</button></div>';
    };
    const section = (title, list) => list.length
      ? '<h3 class="ai-rec-h" data-sec>' + escapeHtml(title) + '</h3>' + list.map(row).join('')
      : '';
    const body = '<p class="muted u-mb-4">'
      + t('app.changes_you_don_t_accept') + '</p>'
      + section(t('app.add'), groups.add)
      + section(t('app.change'), groups.change)
      + section(t('app.remove'), groups.remove);
    showModal(
      t('app.suggested_changes'),
      body,
      '<button type="button" class="ghost-btn" id="mCancel">' + t('app.close') + '</button>'
    );
    let left = items.length;
    // Al cerrar de cualquier forma (botón, ×, clic fuera, Esc) lo no aceptado se rechaza
    modalCloseHook = () => {
      hideAiSuggestionsBanner();
      if (left > 0) api.post('ai/suggestions', { clear: true }).catch(() => {});
    };
    document.getElementById('mCancel').onclick = () => hideModal();
    const tidySections = () => {
      document.querySelectorAll('#modalBody [data-sec]').forEach((h) => {
        const next = h.nextElementSibling;
        if (!next || !next.classList.contains('ai-rec-item')) h.remove();
      });
    };
    document.querySelectorAll('#modalBody [data-accept]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-accept');
        const it = items.find((x) => x.id === id);
        if (!it) return;
        (btn as HTMLInputElement).disabled = true;
        let stale = false;
        try {
          await window.LPApp.applyInsight(it.type || 'add_link', it.payload || {});
        } catch (e) {
          if (e && e.stale) stale = true;
          else { (btn as HTMLInputElement).disabled = false; toast(e.message || t('common.error'), 'error'); return; }
        }
        try { await api.post('ai/suggestions', { acceptId: id }); } catch (_) {}
        left--;
        const r = btn.closest('.ai-rec-item');
        if (r) r.remove();
        tidySections();
        toast(stale ? t('app.this_change_is_no_longer') : t('app.applied'));
        if (left <= 0) hideModal();
      };
    });
  }


  let settingsMod = null;
  let settingsPromise = null;
  function ensureSettings() {
    if (settingsMod) return Promise.resolve(settingsMod);
    if (!settingsPromise) {
      settingsPromise = lazyScript('core/settings').then(() => {
        settingsMod = window.LPSettingsFactory({ DEFAULT_SHORTCUTS, DEFAULT_TABS, api, applyDensity, applyLanguage, applyRecentVisibility, applySidebarSections, applySidebarTabs, applyTheme, escapeAttr, escapeHtml, getSections, getShortcuts, relaunchInLanguage, hideAiSuggestionsBanner, hideModal, normalizeLinkList, renderAll, scheduleSave, secName, showModal, state, t, tabEnabled, toast, newsPrefsChanged, panelCfg });
        return settingsMod;
      }).catch((e) => { settingsPromise = null; toast(e.message, 'error'); throw e; });
    }
    return settingsPromise;
  }
  function callSettings(name, args) {
    return ensureSettings().then((m) => m[name](...args), () => undefined);
  }
  function openSettings(...a) { return callSettings('openSettings', a); }
  function showTutorial(...a) { return callSettings('showTutorial', a); }


  function slugifySection(name) {
    return String(name).toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('sec-' + Date.now());
  }

  function createSectionPrompt() {
    showModal(t('sections.new'), `
      <label>${t('common.name')}</label>
      <input type="text" id="secNameInput" placeholder="${t('sections.placeholder')}" autofocus />
    `, `
      <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
      <button type="button" class="primary-btn" id="mSave">${t('common.create')}</button>
    `);
    document.getElementById('mCancel').onclick = hideModal;
    const save = () => {
      const name = ((document.getElementById('secNameInput') as HTMLInputElement)?.value || '').trim();
      if (!name) return toast(t('common.enterName'), 'error');
      const id = slugifySection(name);
      if (state.sections.some(s => s.id === id) || state.links[id]) {
        toast(t('sections.exists'), 'error');
        return;
      }
      const order = state.sections.length ? Math.max(...state.sections.map(s => s.order ?? 0)) + 1 : 0;
      state.sections.push({ id, name, order });
      if (!state.links[id]) state.links[id] = [];
      scheduleSave({ key: 'sections', data: state.sections });
      scheduleSave({ key: 'links', data: state.links });
      state.currentCategory = id;
      hideModal();
      renderAll();
      toast(t('sections.created'));
    };
    document.getElementById('mSave').onclick = save;
    document.getElementById('secNameInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
  }

  function renameSectionPrompt(id) {
    const sec = state.sections.find(s => s.id === id);
    if (!sec) return;
    showModal(t('sections.rename'), `
      <label>${t('common.name')}</label>
      <input type="text" id="secNameInput" value="${escapeAttr(secName(sec))}" autofocus />
    `, `
      <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
      <button type="button" class="primary-btn" id="mSave">${t('common.save')}</button>
    `);
    document.getElementById('mCancel').onclick = hideModal;
    const save = () => {
      const name = ((document.getElementById('secNameInput') as HTMLInputElement)?.value || '').trim();
      if (!name || name === sec.name) { hideModal(); return; }
      sec.name = name;
      scheduleSave({ key: 'sections', data: state.sections });
      hideModal();
      renderAll();
      toast(t('sections.renamed'));
    };
    document.getElementById('mSave').onclick = save;
    document.getElementById('secNameInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
  }

  function deleteSectionConfirm(id) {
    const sec = state.sections.find(s => s.id === id);
    if (!sec) return;
    const count = (state.links[id] || []).length;
    const msg = count
      ? t('sections.deleteConfirmCount', escapeHtml(secName(sec)), count)
      : t('sections.deleteConfirm', escapeHtml(secName(sec)));
    showModal(t('sections.delete'), `<p>${msg}</p>`, `
      <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
      <button type="button" class="ghost-btn danger" id="mSave">${t('common.delete')}</button>
    `);
    document.getElementById('mCancel').onclick = hideModal;
    document.getElementById('mSave').onclick = () => {
      hideModal();
      doDeleteSection(id);
    };
  }

  function doDeleteSection(id) {
    const sec = state.sections.find(s => s.id === id);
    if (!sec) return;
    const count = (state.links[id] || []).length;
    if (count) {
      if (!state.links._orphan) state.links._orphan = [];
      state.links._orphan.push(...state.links[id]);
      delete state.links[id];
    } else {
      delete state.links[id];
    }
    state.sections = state.sections.filter(s => s.id !== id);
    if (state.currentCategory === id) {
      state.currentCategory = getSections()[0]?.id || 'inicio';
    }
    scheduleSave({ key: 'sections', data: state.sections });
    scheduleSave({ key: 'links', data: state.links });
    renderAll();
    toast(t('sections.deleted'));
  }


  function moveSection(id, dir) {
    const secs = getSections().slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const i = secs.findIndex(s => s.id === id);
    if (i < 0) return;
    const j = i + dir;
    if (j < 0 || j >= secs.length) return;
    const tmp = secs[i].order ?? i;
    secs[i].order = secs[j].order ?? j;
    secs[j].order = tmp;
    // Also swap positions if orders equal
    if (secs[i].order === secs[j].order) {
      secs[i].order = j;
      secs[j].order = i;
    }
    state.sections = secs.map((s, idx) => ({ ...s, order: idx }));
    scheduleSave({ key: 'sections', data: state.sections });
    renderAll();
  }

  // ===== UTILS =====
  function uid() {
    return crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + Math.random().toString(36).slice(2);
  }

  // Product-specific icons (prefer accurate product logos over generic company favicons)
  const PRODUCT_ICONS = {
    'keep.google.com': 'https://www.gstatic.com/images/branding/product/2x/keep_48dp.png',
    'mail.google.com': 'https://www.gstatic.com/images/branding/product/2x/gmail_2020q4_48dp.png',
    'drive.google.com': 'https://www.gstatic.com/images/branding/product/2x/drive_2020q4_48dp.png',
    'docs.google.com': 'https://www.gstatic.com/images/branding/product/2x/docs_2020q4_48dp.png',
    'sheets.google.com': 'https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_48dp.png',
    'slides.google.com': 'https://www.gstatic.com/images/branding/product/2x/slides_2020q4_48dp.png',
    'calendar.google.com': 'https://www.gstatic.com/images/branding/product/2x/calendar_2020q4_48dp.png',
    'meet.google.com': 'https://www.gstatic.com/images/branding/product/2x/meet_2020q4_48dp.png',
    'photos.google.com': 'https://www.gstatic.com/images/branding/product/2x/photos_48dp.png',
    'maps.google.com': 'https://www.gstatic.com/images/branding/product/2x/maps_48dp.png',
    'www.youtube.com': 'https://www.google.com/s2/favicons?domain=youtube.com&sz=128',
    'youtube.com': 'https://www.google.com/s2/favicons?domain=youtube.com&sz=128',
    'github.com': 'https://www.google.com/s2/favicons?domain=github.com&sz=128',
    'www.github.com': 'https://www.google.com/s2/favicons?domain=github.com&sz=128',
    'chatgpt.com': 'https://www.google.com/s2/favicons?domain=chatgpt.com&sz=128',
    'chat.openai.com': 'https://www.google.com/s2/favicons?domain=chatgpt.com&sz=128',
    'grok.com': 'https://www.google.com/s2/favicons?domain=grok.com&sz=128',
    'x.com': 'https://www.google.com/s2/favicons?domain=x.com&sz=128',
    'twitter.com': 'https://www.google.com/s2/favicons?domain=x.com&sz=128',
    'web.whatsapp.com': 'https://www.google.com/s2/favicons?domain=web.whatsapp.com&sz=128',
    'open.spotify.com': 'https://www.google.com/s2/favicons?domain=spotify.com&sz=128',
    'www.notion.so': 'https://www.google.com/s2/favicons?domain=notion.so&sz=128',
    'notion.so': 'https://www.google.com/s2/favicons?domain=notion.so&sz=128',
  };

  function favicon(url, img?) {
    const safeImg = img ? safeImgSrc(img) : null;
    if (safeImg && !/google\.com\/favicon|gstatic\.com\/favicon/i.test(safeImg)) return safeImg;
    const clean = safeHttpUrl(url);
    if (!clean) return ICONS.default + 'example.com';
    try {
      const u = new URL(clean);
      const host = u.hostname.replace(/^www\./, '');
      if (PRODUCT_ICONS[u.hostname]) return PRODUCT_ICONS[u.hostname];
      if (PRODUCT_ICONS[host]) return PRODUCT_ICONS[host];
      return ICONS.default + u.hostname;
    } catch {
      return ICONS.default + 'example.com';
    }
  }
  function faviconAttr(url, img?) { return escapeAttr(favicon(url, img)); }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function formatDate(ts) {
    return new Date(ts).toLocaleString(dateLocale(), {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  // Devuelve un manejador: update(msg, type) cambia el aviso (y lo retira a los 3,2 s) y dismiss() lo quita.
  // opts.sticky = true: el aviso no desaparece solo (p. ej. «Cargando…») hasta que se actualice o se descarte.
  function toast(msg, type = 'success', opts?) {
    const c = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    c.appendChild(el);
    let timer = null;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => el.remove(), 3200); };
    if (!(opts && opts.sticky)) arm();
    return {
      update(m, ty) { el.className = 'toast ' + (ty || 'success'); el.textContent = m; arm(); },
      dismiss() { clearTimeout(timer); el.remove(); },
    };
  }

  // ===== THEME =====
  function applyTheme(theme, persist = true) {
    let resolved = theme;
    if (theme === 'system') {
      resolved = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    if (resolved !== 'light' && resolved !== 'dark') resolved = 'dark';
    document.documentElement.classList.remove('theme-dark', 'theme-light');
    document.body.classList.remove('theme-dark', 'theme-light');
    document.documentElement.classList.add('theme-' + resolved);
    document.body.classList.add('theme-' + resolved);
    document.documentElement.dataset.theme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f3f4f8' : '#0f1117');
    const legacy = document.querySelector('#themeToggle .material-symbols-outlined');
    if (legacy) legacy.textContent = resolved === 'dark' ? 'light_mode' : 'dark_mode';
    const setIcon = document.querySelector('#settingsBtn .material-symbols-outlined');
    if (setIcon) setIcon.textContent = 'settings';
    state.config.theme = theme;
    if (persist) scheduleSave({ key: 'config', data: state.config });
    // Bloque F: la capa de apariencia (js/home/appearance.js) reaplica su paleta encima del modo
    document.dispatchEvent(new CustomEvent('lp:theme', { detail: { theme, resolved } }));
  }

  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (state.config.theme === 'system') applyTheme('system', false);
    });
  } catch (_) {}

  // ===== RENDER =====
  function renderRecentStrip() {
    if (state.config.showRecent === false) {
      const existing = document.getElementById('recentStrip');
      if (existing) existing.hidden = true;
      return;
    }
    let el = document.getElementById('recentStrip');
    if (!el) {
      const home = document.getElementById('view-home');
      if (!home) return;
      el = document.createElement('div');
      el.id = 'recentStrip';
      el.className = 'recent-strip';
      const cats = document.getElementById('categoriesContainer');
      if (cats) home.insertBefore(el, cats);
      else home.appendChild(el);
    }
    const items = (state.history || []).slice(0, 8);
    if (!items.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.innerHTML = '<div class="recent-label">' + t('home.recent') + '</div><div class="recent-items">' +
      items.map(h => `
        <button type="button" class="recent-chip" data-url="${escapeAttr(h.url)}" title="${escapeAttr(h.name)}">
          <img src="${faviconAttr(h.url, h.img)}" alt="" width="16" height="16" />
          <span>${escapeHtml(h.name)}</span>
        </button>`).join('') + '</div>';
    el.querySelectorAll('.recent-chip').forEach(btn => {
      btn.onclick = () => openLink({ url: btn.dataset.url, name: btn.textContent.trim() });
    });
  }

  // Calculadora y Reloj se cargan bajo demanda (no pesan en el arranque)
  let toolsPromise = null;
  function loadTools() {
    if (window.LPTools) return Promise.resolve();
    if (!toolsPromise) {
      const appSrc = document.querySelector('script[src*="js/core/app.js"]');
      const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
      const files = ['calc-engine', 'clock-engine', 'planner-engine', 'planner-ui', 'tools']; // todos en js/tools/
      toolsPromise = new Promise<void>((resolve, reject) => {
        let pending = files.length;
        files.forEach((f) => {
          const sc = document.createElement('script');
          sc.src = 'js/tools/' + f + '.js' + (v ? '?' + v : '');
          sc.async = false; // conserva el orden de ejecución
          sc.onload = () => { if (--pending === 0) resolve(); };
          sc.onerror = () => { toolsPromise = null; reject(new Error(t('load.failed') + f)); };
          document.head.append(sc);
        });
      });
    }
    return toolsPromise;
  }

  // Pestaña de IAs: CSS + Markdown + núcleo + ajustes, solo al abrirla por primera vez
  let aiPromise = null;
  function loadAI() {
    if (window.LPAI && window.LPAI._ext && window.LPAI._ext.openSettings) return Promise.resolve();
    if (!aiPromise) {
      const appSrc = document.querySelector('script[src*="js/core/app.js"]');
      const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
      if (!document.getElementById('aiCss')) {
        const l = document.createElement('link');
        l.id = 'aiCss'; l.rel = 'stylesheet'; l.href = 'css/ai/ai.css' + (v ? '?' + v : '');
        document.head.append(l);
      }
      const files = ['ai-md', 'ai-protocol', 'ai-docs', 'ai-math', 'ai-context', 'ai-tools', 'ai', 'ai-settings'];
      aiPromise = new Promise<void>((resolve, reject) => {
        let pending = files.length;
        files.forEach((f) => {
          const sc = document.createElement('script');
          sc.src = 'js/ai/' + f + '.js' + (v ? '?' + v : '');
          sc.async = false; // conserva el orden de ejecución
          sc.onload = () => { if (--pending === 0) resolve(); };
          sc.onerror = () => { aiPromise = null; reject(new Error(t('load.failed') + f)); };
          document.head.append(sc);
        });
      });
    }
    return aiPromise;
  }
  function initAI() {
    if (!window.LPAI) return;
    window.LPAI.init({ lang: appLang, toast, api, apiUrl, parse: parseJsonResponse, user: () => state.user, busy: (b) => { const n = document.querySelector('.nav-item[data-view="ai"]'); if (n) n.classList.toggle('has-live', !!b); } });
  }

  // ===== Avisos por correo del planificador: latido de actividad =====
  // Mientras Launchpad está abierto avisa al servidor (y de los avisos ya mostrados) para que el cron
  // no envíe un correo de algo que el usuario ya ha visto. Solo si tiene activado el aviso por correo.
  const presence = { want: false, acks: new Set(), timer: 0 };
  function sendPresence() {
    if (!presence.want || !state.loaded) return;
    const ack = Array.from(presence.acks).slice(0, 100);
    api.post('presence', { ack }).then(() => ack.forEach((k) => presence.acks.delete(k))).catch(() => { /* se reintenta en el siguiente latido */ });
  }
  function presenceSetWant(p) {
    presence.want = !!(p && p.notify && p.notify.email);
    if (presence.want && !presence.timer) { presence.timer = setInterval(sendPresence, 60000); sendPresence(); }
    if (!presence.want && presence.timer) { clearInterval(presence.timer); presence.timer = 0; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sendPresence(); });
  function plannerHasReminders(p) {
    const has = (blocks) => Array.isArray(blocks) && blocks.some((b) => b && Array.isArray(b.remind) && b.remind.length);
    if (!p || typeof p !== 'object') return false;
    const base = p.base || {};
    for (const mode of ['week', 'fortnight']) {
      const m = base[mode];
      if (m && typeof m === 'object' && Object.values(m).some(has)) return true;
    }
    return Array.isArray(p.exceptions) && p.exceptions.some((e) => e && has(e.blocks));
  }
  // Los avisos del planificador también deben sonar sin abrir Organización
  function plannerBootCheck() {
    return api.get('planner').then((p) => { presenceSetWant(p); return plannerHasReminders(p); }).catch(() => false);
  }

  // Al arrancar solo se cargan si hay algo que vigilar: alarmas activas, temporizador en marcha o posposiciones
  function toolsNeededAtBoot() {
    if ((state.config.alarms || []).some((x) => x && x.enabled !== false)) return true;
    try {
      const raw = JSON.parse(localStorage.getItem('launchpad_clock_v1') || 'null');
      return !!raw && ((raw.tm && raw.tm.status === 'running') || (Array.isArray(raw.snoozes) && raw.snoozes.length > 0));
    } catch (_) { return false; }
  }

  let toolsReady = false;
  function initTools() {
    if (!window.LPTools || !window.LPClock) return;
    if (!toolsReady) {
      toolsReady = true;
      window.LPTools.init({
        lang: appLang,
        toast,
        saveAlarms: (list) => {
          state.config.alarms = list;
          scheduleSave({ key: 'config', data: state.config });
        },
        getPrefs: () => state.config.clockPrefs || {},
        savePrefs: (p) => { state.config.clockPrefs = p; scheduleSave({ key: 'config', data: state.config }); },
        loadPlanner: () => api.get('planner'),
        savePlanner: (d) => api.post('planner', d),
        planAck: (key) => { if (presence.want) { presence.acks.add(key); sendPresence(); } },
        plannerChanged: (d) => presenceSetWant(d),
        getCalc: () => state.config.calc || {},
        saveCalc: (c) => { state.config.calc = c; scheduleSave({ key: 'config', data: state.config }); },
      });
    }
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz && typeof tz === 'string') {
        const prefs = state.config.clockPrefs || {};
        if (prefs.timezone !== tz) {
          state.config.clockPrefs = Object.assign({}, prefs, { timezone: tz });
          scheduleSave({ key: 'config', data: state.config });
        }
      }
    } catch (_) { /* sin Intl */ }
    window.LPTools.setAlarms(state.config.alarms || []);
  }

  function renderAll() {
    pruneModes();
    renderCategoryTabs();
    renderCategories();
    applySidebarSections();
    renderSidebar();
    renderRecentStrip();
    renderGroups();
    updateEditUI();
    applySidebarTabs();
  }

  function renderCategoryTabs() {
    const el = document.getElementById('categoryTabs');
    if (!el) return;
    const sections = getVisibleSections();
    // Ensure currentCategory is valid
    if (!sections.find(s => s.id === state.currentCategory) && sections[0]) {
      state.currentCategory = sections[0].id;
    }
    el.innerHTML = sections.map((c, i) => {
      const active = c.id === state.currentCategory ? 'active' : '';
      const num = i < 9 ? `<span class="tab-num">${i + 1}</span>` : '';
      if (state.editMode) {
        return `<div class="section-tab-wrap ${active}" data-cat="${escapeAttr(c.id)}">
          <button type="button" data-cat="${escapeAttr(c.id)}" class="section-tab ${active}">${num}${escapeHtml(secName(c))}</button>
          <button type="button" class="tab-action" data-action="rename" data-id="${escapeAttr(c.id)}" title="${t('common.rename')}"><span class="material-symbols-outlined">edit</span></button>
          <button type="button" class="tab-action danger" data-action="delete" data-id="${escapeAttr(c.id)}" title="${t('common.delete')}"><span class="material-symbols-outlined">close</span></button>
        </div>`;
      }
      return `<button type="button" data-cat="${escapeAttr(c.id)}" class="section-tab ${active}">${num}${escapeHtml(secName(c))}</button>`;
    }).join('') + (state.editMode
      ? `<button type="button" class="add-section-tab" id="addSectionBtn" title="${t('sections.new')}"><span class="material-symbols-outlined u-fs-18">add</span></button>`
      : '');
    el.querySelectorAll('button[data-cat], .section-tab[data-cat]').forEach(btn => {
      btn.onclick = () => {
        state.currentCategory = btn.dataset.cat;
        renderCategoryTabs();
        renderCategories();
      };
      btn.ondblclick = () => {
        if (state.editMode) renameSectionPrompt(btn.dataset.cat);
      };
    });
    el.querySelectorAll('.tab-action').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        if (btn.dataset.action === 'rename') renameSectionPrompt(btn.dataset.id);
        if (btn.dataset.action === 'delete') deleteSectionConfirm(btn.dataset.id);
      };
    });
    if (state.editMode) {
      el.querySelectorAll('.section-tab-wrap').forEach(wrap => {
        wrap.draggable = true;
        wrap.ondragstart = (e) => {
          e.dataTransfer.setData('text/section', wrap.dataset.cat);
          wrap.classList.add('dragging');
        };
        wrap.ondragend = () => wrap.classList.remove('dragging');
        wrap.ondragover = (e) => e.preventDefault();
        wrap.ondrop = (e) => {
          e.preventDefault();
          const fromId = e.dataTransfer.getData('text/section');
          const toId = wrap.dataset.cat;
          if (!fromId || fromId === toId) return;
          const secs = getSections().slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
          const from = secs.findIndex(s => s.id === fromId);
          const to = secs.findIndex(s => s.id === toId);
          if (from < 0 || to < 0) return;
          const [item] = secs.splice(from, 1);
          secs.splice(to, 0, item);
          state.sections = secs.map((s, i) => ({ ...s, order: i }));
          scheduleSave({ key: 'sections', data: state.sections });
          renderCategoryTabs();
          renderCategories();
        };
      });
    }
    const addBtn = document.getElementById('addSectionBtn');
    if (addBtn) addBtn.onclick = () => createSectionPrompt();
  }

  function renderCategories() {
    const container = document.getElementById('categoriesContainer');
    if (!container) return;
    const sections = getVisibleSections();
    container.innerHTML = sections.map(cat => {
      const links = state.links[cat.id] || [];
      return `
        <div class="category-block ${cat.id === state.currentCategory ? 'active' : ''}" data-cat="${escapeAttr(cat.id)}">
          <div class="category-header">
            <h2>${escapeHtml(secName(cat))}</h2>
            ${state.editMode ? `
              <div class="section-edit-actions">
                <button type="button" class="icon-btn" data-action="up-section" data-id="${escapeAttr(cat.id)}" title="${t('common.upload')}"><span class="material-symbols-outlined">arrow_upward</span></button>
                <button type="button" class="icon-btn" data-action="down-section" data-id="${escapeAttr(cat.id)}" title="${t('common.moveDown')}"><span class="material-symbols-outlined">arrow_downward</span></button>
                <button type="button" class="icon-btn" data-action="rename-section" data-id="${escapeAttr(cat.id)}" title="${t('common.rename')}"><span class="material-symbols-outlined">edit</span></button>
                <button type="button" class="icon-btn" data-action="delete-section" data-id="${escapeAttr(cat.id)}" title="${t('sections.delete')}"><span class="material-symbols-outlined">delete</span></button>
              </div>` : ''}
          </div>
          <div class="links-grid" data-cat="${escapeAttr(cat.id)}">
            ${links.length ? links.map((link, i) => cardHTML(link, cat.id, i)).join('') : '<p class="empty-section-hint">' + t('home.emptySection') + '</p>'}
            <div class="card add-card" data-cat="${escapeAttr(cat.id)}">
              <span class="material-symbols-outlined">add</span>
              <span>${t('common.add')}</span>
            </div>
          </div>
        </div>`;
    }).join('');

    // Section edit actions
    container.querySelectorAll('[data-action="rename-section"]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); renameSectionPrompt(btn.dataset.id); };
    });
    container.querySelectorAll('[data-action="delete-section"]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); deleteSectionConfirm(btn.dataset.id); };
    });
    container.querySelectorAll('[data-action="up-section"]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); moveSection(btn.dataset.id, -1); };
    });
    container.querySelectorAll('[data-action="down-section"]').forEach(btn => {
      btn.onclick = (e) => { e.stopPropagation(); moveSection(btn.dataset.id, 1); };
    });

    // Bind cards
    container.querySelectorAll('.card:not(.add-card)').forEach(card => {
      const cat = card.dataset.cat;
      const idx = +card.dataset.idx;
      const link = (state.links[cat] || [])[idx];
      if (!link) return;
      const nameLink = card.querySelector('.card-name');
      if (nameLink) nameLink.addEventListener('click', (ev) => ev.preventDefault());

      if (!state.editMode) {
        card.onclick = (e) => {
          if ((e.target as HTMLElement).closest('.actions')) return;
          openLink(link);
        };
      }

      // Drag
      if (state.editMode) {
        card.draggable = true;
        card.ondragstart = (e) => {
          e.dataTransfer.setData('text/plain', JSON.stringify({ cat, idx }));
          card.classList.add('dragging');
        };
        card.ondragend = () => card.classList.remove('dragging');
        card.ondragover = (e) => e.preventDefault();
        card.ondrop = (e) => {
          e.preventDefault();
          let src;
          try { src = JSON.parse(e.dataTransfer.getData('text/plain')); } catch (_) { return; }
          if (!src || src.cat == null || src.idx == null) return;
          const fromArr = state.links[src.cat];
          if (!fromArr || !fromArr[src.idx]) return;
          const [item] = fromArr.splice(src.idx, 1);
          if (!state.links[cat]) state.links[cat] = [];
          if (src.cat === cat) {
            state.links[cat].splice(idx, 0, item);
          } else {
            state.links[cat].splice(idx, 0, item);
          }
          scheduleSave({ key: 'links', data: state.links });
          renderCategories();
          renderSidebar();
        };
      }

      const pinBtn = card.querySelector('.pin');
      if (pinBtn) {
        pinBtn.onclick = (e) => {
          e.stopPropagation();
          togglePin(link);
        };
      }
      const editBtn = card.querySelector('.edit-link');
      if (editBtn) {
        editBtn.onclick = (e) => {
          e.stopPropagation();
          openEditLinkModal(cat, idx);
        };
      }
      const copyBtn = card.querySelector('.copy-link');
      if (copyBtn) {
        copyBtn.onclick = async (e) => {
          e.stopPropagation();
          try {
            await navigator.clipboard.writeText(link.url);
            toast(t('toast.urlCopied'));
          } catch (_) {
            toast(t('toast.copyFail'), 'error');
          }
        };
      }
      const delBtn = card.querySelector('.del');
      if (delBtn) {
        delBtn.onclick = (e) => {
          e.stopPropagation();
          showModal(t('links.delete'), `<p>${t('links.deleteConfirm', escapeHtml(link.name || ''))}</p>`, `
            <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
            <button type="button" class="ghost-btn danger" id="mSave">${t('common.delete')}</button>
          `);
          document.getElementById('mCancel').onclick = hideModal;
          document.getElementById('mSave').onclick = () => {
            const [removed] = state.links[cat].splice(idx, 1);
            state.undoStack.push({ type: 'link', cat, idx, item: removed });
            if (state.undoStack.length > 20) state.undoStack.shift();
            scheduleSave({ key: 'links', data: state.links });
            hideModal();
            renderCategories();
            renderSidebar();
            toast(t('links.deletedUndo'));
            maybeDeleteOrphanIcon(removed && removed.img);
          };
        };
      }
    });

    container.querySelectorAll('.add-card').forEach(btn => {
      btn.onclick = () => openAddLinkModal(btn.dataset.cat);
    });
    // Drop on grid = move to end of that section
    container.querySelectorAll('.links-grid').forEach(grid => {
      grid.ondragover = (e) => e.preventDefault();
      grid.ondrop = (e) => {
        if ((e.target as HTMLElement).closest('.card:not(.add-card)')) return; // card handles itself
        e.preventDefault();
        const cat = grid.dataset.cat;
        let src;
        try { src = JSON.parse(e.dataTransfer.getData('text/plain')); } catch (_) { return; }
        if (!src || !state.links[src.cat] || !state.links[src.cat][src.idx]) return;
        if (src.cat === cat) return;
        const [item] = state.links[src.cat].splice(src.idx, 1);
        if (!state.links[cat]) state.links[cat] = [];
        state.links[cat].push(item);
        scheduleSave({ key: 'links', data: state.links });
        renderCategories();
        renderSidebar();
        toast(t('links.moved'));
      };
    });
  }

  function cardHTML(link, cat, idx) {
    const isPinned = state.pinned.some(p => p.url === link.url);
    const nm = escapeAttr(link.name || '');
    const en = appLang() === 'en';
    return `
      <div class="card" data-cat="${escapeAttr(cat)}" data-idx="${idx}" role="group" aria-label="${nm}">
        <div class="actions">
          <button type="button" class="pin ${isPinned ? 'active' : ''}" aria-pressed="${isPinned ? 'true' : 'false'}" aria-label="${t('app.pin')}: ${nm}" title="${t('app.pin')}"><span class="material-symbols-outlined" aria-hidden="true">push_pin</span></button>
          <button type="button" class="edit-link" aria-label="${t('app.edit')}: ${nm}" title="${t('app.edit_icon_move')}"><span class="material-symbols-outlined" aria-hidden="true">edit</span></button>
          <button type="button" class="copy-link" aria-label="${t('app.copy_url')}: ${nm}" title="${t('app.copy_url')}"><span class="material-symbols-outlined" aria-hidden="true">content_copy</span></button>
          <button type="button" class="del" aria-label="${t('app.delete')}: ${nm}" title="${t('app.delete')}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
        </div>
        <img src="${faviconAttr(link.url, link.img)}" alt="" loading="lazy" data-fallback="icon">
        <a class="card-name" href="${escapeAttr(safeHttpUrl(link.url) || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.name)}</a>
      </div>`;
  }


  // Fijadas / Más usadas: si el usuario los oculta no se renderizan en absoluto
  function pinnedHidden() { return !!(state.config && state.config.hidePinned); }
  function mostUsedHidden() { return !!(state.config && state.config.hideMostUsed); }
  function applySidebarSections() {
    const hidePinned = pinnedHidden();
    const hideMost = mostUsedHidden();
    try {
      localStorage.setItem('lp_hide_pinned', hidePinned ? '1' : '0');
      localStorage.setItem('lp_hide_most_used', hideMost ? '1' : '0');
    } catch (_) { /* sin almacenamiento */ }
    document.querySelectorAll('.pinned-section').forEach((el) => { el.hidden = hidePinned; });
    document.querySelectorAll('.most-used-section').forEach((el) => { el.hidden = hideMost; });
    document.documentElement.classList.toggle('hide-pinned', hidePinned);
    document.documentElement.classList.toggle('hide-most-used', hideMost);
    if (hidePinned) { const a = document.getElementById('pinnedList'); if (a) a.innerHTML = ''; }
    if (hideMost) { const b = document.getElementById('mostUsedList'); if (b) b.innerHTML = ''; }
    if ((!hidePinned || !hideMost) && state.loaded) { requestAnimationFrame(() => { try { renderSidebar(); } catch (_) { /* noop */ } }); }
  }

  function renderSidebar() {
    const pinnedEl = document.getElementById('pinnedList');
    if (!pinnedEl || pinnedHidden()) return;
    pinnedEl.innerHTML = state.pinned.map((link, i) => ({ link, i })).filter((x) => modeAllows('pinned', x.link.id)).map(({ link, i }) => `
      <a href="${escapeAttr(safeHttpUrl(link.url) || '#')}" target="_blank" rel="noopener noreferrer" data-idx="${i}">
        <img src="${faviconAttr(link.url, link.img)}" alt="" data-fallback="icon">
        <span>${escapeHtml(link.name)}</span>
        <span class="material-symbols-outlined unpin" role="button" tabindex="0" aria-label="${t('app.unpin')}: ${escapeAttr(link.name || '')}" data-idx="${i}">close</span>
      </a>
    `).join('');
    pinnedEl.querySelectorAll('a').forEach(a => {
      a.addEventListener('keydown', (e) => {
        const un = (e.target as HTMLElement).closest && (e.target as HTMLElement).closest('.unpin');
        if (un && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); un.click(); }
      });
      a.onclick = (e) => {
        if ((e.target as HTMLElement).closest('.unpin')) {
          e.preventDefault();
          const idx = +(e.target as HTMLElement).closest('.unpin').dataset.idx;
          state.pinned.splice(idx, 1);
          scheduleSave({ key: 'pinned', data: state.pinned });
          renderSidebar();
          renderCategories();
          return;
        }
        const link = state.pinned[+a.dataset.idx];
        if (link) track(link);
      };
    });

    fillMostUsed();
  }

  function fillMostUsed() {
    if (mostUsedHidden()) return;
    const mostEl = document.getElementById('mostUsedList');
    if (!mostEl) return;
    const section = mostEl.closest('.sidebar-section');
    if (section?.classList.contains('collapsed')) return;

    const toggle = section?.querySelector('.section-toggle');
    const headerH = toggle ? toggle.offsetHeight + 8 : 40;
    // Prefer actual list container height after layout
    const wrap = mostEl.closest('.sidebar-list-wrap');
    let available = wrap?.clientHeight || (section.clientHeight - headerH);
    if (available < 40) available = Math.max(80, section.clientHeight - headerH);
    const itemH = 42;
    const maxItems = Math.max(1, Math.floor(available / itemH));

    const sorted = Object.values(state.usage)
      .sort((a, b) => ((b as any).count || 0) - ((a as any).count || 0))
      .slice(0, maxItems);

    mostEl.innerHTML = sorted.map(link => `
      <a href="${escapeAttr(safeHttpUrl((link as any).url) || '#')}" target="_blank" rel="noopener noreferrer">
        <img src="${faviconAttr((link as any).url, (link as any).img)}" alt="" data-fallback="icon">
        <span>${escapeHtml((link as any).name)}</span>
      </a>
    `).join('') || '<div class="u-dim-note u-p-8">' + t('sidebar.noData') + '</div>';

    mostEl.querySelectorAll('a').forEach((a, i) => {
      a.onclick = () => track(sorted[i]);
    });
  }

  // Recalculate most-used whenever the list area resizes
  let mostUsedRO = null;
  function setupMostUsedObserver() {
    const mostEl = document.getElementById('mostUsedList');
    const wrap = mostEl?.closest('.sidebar-list-wrap');
    if (!wrap || mostUsedRO) return;
    let t;
    mostUsedRO = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(fillMostUsed, 80);
    });
    mostUsedRO.observe(wrap);
  }
  window.addEventListener('resize', () => {
    clearTimeout(window.__muResizeT);
    window.__muResizeT = setTimeout(fillMostUsed, 120);
  });

  function openGroupLinks(g) {
    if (!g || !g.links || !g.links.length) {
      toast(t('app.this_group_has_no_links'), 'error');
      return;
    }
    const links = g.links.filter((l) => l && l.url);
    try {
      // Registro de uso del grupo (lo usa la IA para sugerir qué añadirle)
      const nowTs = Date.now();
      g.opens = (g.opens || 0) + 1;
      g.lastOpened = nowTs;
      g.openLog = [nowTs].concat(Array.isArray(g.openLog) ? g.openLog : []).slice(0, 40);
      scheduleSave({ key: 'groups', data: state.groups });
    } catch (_) { /* no bloquea la apertura */ }
    const _gl = L();
    const total = links.length;
    if (_gl) _gl.show(t('app.opening_tabs'), { progress: 0 });
    // Keep Launchpad focused while tabs open in background (browser may still steal focus)
    const opener = window;
    links.forEach((l, i) => {
      try {
        const safeU = safeHttpUrl(l.url);
        const w = safeU ? window.open(safeU, '_blank', 'noopener,noreferrer') : null;
        if (w) {
          try { w.blur(); } catch (_) {}
          track(l);
        }
      } catch (_) { /* ignore single link failures */ }
      if (_gl) _gl.setProgress(((i + 1) / total) * 100);
    });
    try { opener.focus(); } catch (_) {}
    if (_gl) setTimeout(() => _gl.hide(), 280);
  }

  function renderGroups() {
    const grid = document.getElementById('groupsGrid');
    if (!grid) return;
    if (!state.groups.length) {
      grid.innerHTML = `<p class="empty-state">${t('app.no_groups_yet_create_one')}</p>`;
      return;
    }
    const shownGroups = state.groups.filter((g) => modeAllows('groups', g.id));
    if (!shownGroups.length) {
      grid.innerHTML = `<p class="empty-state">${t('modes.noGroups')}</p>`;
      return;
    }
    grid.innerHTML = shownGroups.map(g => {
      const links = g.links || [];
      const maxIcons = 6;
      const shown = links.slice(0, maxIcons);
      const overflow = links.length - shown.length;
      const iconsHtml = shown.map(l => {
        const src = favicon(l.url, l.img);
        return `<img class="group-site-icon" src="${escapeAttr(src)}" alt="${escapeAttr(l.name || '')}" loading="lazy" width="28" height="28" data-fallback="hide" />`;
      }).join('') + (overflow > 0 ? `<span class="group-icon-overflow">+${overflow}</span>` : '');

      return `
      <div class="group-card" data-id="${escapeAttr(g.id)}">
        <div class="group-card-top">
          <h3 class="group-name">${escapeHtml(g.name)}</h3>
          <div class="group-site-icons" aria-label="${t('groups.sites')}">${iconsHtml || '<span class="group-empty-icons">' + t('groups.noIcons') + '</span>'}</div>
        </div>
        <div class="group-actions">
          <button type="button" class="open-all primary-btn" data-id="${escapeAttr(g.id)}" title="${t('app.open_all_tabs')}">${t('common.open')}</button>
          <button type="button" class="ghost-btn icon-only" data-action="edit" data-id="${escapeAttr(g.id)}" title="${t('app.edit')}" aria-label="${t('app.edit')}"><span class="material-symbols-outlined">edit</span></button>
          <button type="button" class="ghost-btn danger icon-only" data-action="del" data-id="${escapeAttr(g.id)}" title="${t('app.delete')}" aria-label="${t('app.delete')}"><span class="material-symbols-outlined">delete</span></button>
        </div>
      </div>`;
    }).join('');

    grid.querySelectorAll('.open-all').forEach(btn => {
      btn.onclick = () => {
        const g = state.groups.find(x => x.id === btn.dataset.id);
        openGroupLinks(g);
      };
    });
    grid.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.onclick = () => openGroupModal(state.groups.find(x => x.id === btn.dataset.id));
    });
    grid.querySelectorAll('[data-action="del"]').forEach(btn => {
      btn.onclick = () => {
        showModal(
          t('app.delete_group'),
          `<p>${t('app.delete_this_tab_group')}</p>`,
          `
          <button type="button" class="ghost-btn" id="mCancel">${t('app.cancel')}</button>
          <button type="button" class="ghost-btn danger" id="mSave">${t('app.delete')}</button>
        `);
        document.getElementById('mCancel').onclick = hideModal;
        document.getElementById('mSave').onclick = () => {
          state.groups = state.groups.filter(x => x.id !== btn.dataset.id);
          scheduleSave({ key: 'groups', data: state.groups });
          hideModal();
          renderGroups();
        };
      };
    });
  }

  // ===== Módulos bajo demanda: Archivos (js/files/drive.js) y Ajustes (js/core/settings.js) =====
  // Heredan el ?v= de app.js; cada uno es una fábrica que recibe lo que necesita de este ámbito.
  function lazyScript(file) {
    const appSrc = document.querySelector('script[src*="js/core/app.js"]');
    const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
    return new Promise<void>((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'js/' + file + '.js' + (v ? '?' + v : '');
      sc.onload = () => resolve();
      sc.onerror = () => reject(new Error(t('load.failed') + file));
      document.head.append(sc);
    });
  }

  // ===== Noticias (js/home/news.js + css/home/news.css): barra en Inicio y pestaña, bajo demanda =====
  function newsPrefsObj() {
    const p = state.config && state.config.newsPrefs;
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  }
  // El widget Noticias del panel de Inicio (config.panel.widgets.news): activo por defecto, siempre que el panel lo esté
  function panelCfg() {
    const p = state.config && state.config.panel;
    const o = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
    const w = o.widgets && typeof o.widgets === 'object' && !Array.isArray(o.widgets) ? o.widgets : {};
    return {
      enabled: o.enabled !== false,
      widgets: { modes: w.modes !== false, news: w.news !== false, notes: w.notes !== false, events: w.events !== false },
      order: Array.isArray(o.order) ? o.order : ['modes', 'news', 'notes', 'events'],
      newsCount: Math.max(3, Math.min(5, Number(o.newsCount) || 3)),
      width: o.width === 'narrow' ? 'narrow' : 'normal',
      collapsed: !!o.collapsed,
      folded: Array.isArray(o.folded) ? o.folded : [],
    };
  }
  function panelWidgetOn(id) { const c = panelCfg(); return c.enabled && !!c.widgets[id]; }
  function newsStripOn() { return panelWidgetOn('news'); }
  function newsNavVisible() { return tabEnabled(state.config && state.config.sidebarTabs, 'news') || !!state.newsTempOpen; }
  function viewAllowed(view) {
    return view === 'news' ? newsNavVisible() : tabEnabled(state.config && state.config.sidebarTabs, view);
  }
  function syncNewsNav() {
    const b = document.querySelector('.nav-item[data-view="news"]');
    if (b) b.hidden = !newsNavVisible();
  }
  function openNewsTab() { // «Ver todas»
    if (!tabEnabled(state.config && state.config.sidebarTabs, 'news')) state.newsTempOpen = true;
    switchView('news');
  }
  function ensureNews() {
    if (newsMod) return Promise.resolve(newsMod);
    if (!newsPromise) {
      const appSrc = document.querySelector('script[src*="js/core/app.js"]');
      const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
      if (!document.getElementById('newsCss')) {
        const l = document.createElement('link');
        l.id = 'newsCss'; l.rel = 'stylesheet'; l.href = 'css/home/news.css' + (v ? '?' + v : '');
        document.head.append(l);
      }
      newsPromise = lazyScript('home/news').then(() => {
        newsMod = window.LPNewsFactory({ api, appLang, dateLocale, escapeAttr, escapeHtml, favicon, hideModal, openNewsTab, safeHttpUrl, scheduleSave, showModal, state, t, toast });
        return newsMod;
      }).catch((e) => { newsPromise = null; throw e; });
    }
    return newsPromise;
  }
  // La barra de Inicio: solo se carga el módulo si está activada
  function renderNewsStrip() {
    const el = document.getElementById('newsStrip');
    if (!el) return;
    if (!newsStripOn()) {
      el.hidden = true;
      if (newsMod) newsMod.stripOff();
      return;
    }
    el.hidden = false;
    ensureNews().then((m) => m.initStrip()).catch((e) => { console.error(e); el.hidden = true; });
  }

  // ===== Panel lateral de Inicio (js/home/panel.js + css/home/panel.css): bajo demanda y solo si está activado =====
  function ensurePanel() {
    if (panelMod) return Promise.resolve(panelMod);
    if (!panelPromise) {
      const appSrc = document.querySelector('script[src*="js/core/app.js"]');
      const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
      if (!document.getElementById('panelCss')) {
        const l = document.createElement('link');
        l.id = 'panelCss'; l.rel = 'stylesheet'; l.href = 'css/home/panel.css' + (v ? '?' + v : '');
        document.head.append(l);
      }
      panelPromise = lazyScript('home/panel').then(() => {
        panelMod = window.LPPanelFactory({
          api, appLang, dateLocale, escapeAttr, escapeHtml, hideModal, lazyScript, openNewsTab, panelCfg, renderNewsStrip, safeHttpUrl, scheduleSave,
          showModal, state, t, toast, uid, switchView, getSections, activeMode, modesCfg, setActiveMode, applyModes, newsStop: () => { if (newsMod) newsMod.stripOff(); },
          onModalClose: (fn) => { modalCloseHook = fn; },
        });
        return panelMod;
      }).catch((e) => { panelPromise = null; throw e; });
    }
    return panelPromise;
  }
  function renderPanel() {
    const el = document.getElementById('homePanel');
    if (!el) return;
    if (!panelCfg().enabled) {
      if (panelMod) panelMod.destroy();
      el.hidden = true;
      document.documentElement.classList.remove('has-home-panel');
      if (newsMod) newsMod.stripOff();
      return;
    }
    ensurePanel().then((m) => m.render()).catch((e) => { console.error(e); el.hidden = true; });
  }
  // Cambió algún ajuste de Noticias (Ajustes generales o modal de Noticias)
  function newsPrefsChanged() {
    syncNewsNav();
    renderPanel();
    if (newsMod) newsMod.prefsChanged();
    applyModes();
  }

  let driveMod = null;
  let drivePromise = null;
  function ensureDrive() {
    if (driveMod) return Promise.resolve(driveMod);
    if (!drivePromise) {
      drivePromise = Promise.all([window.LPExt.load('filetypes'), lazyScript('files/drive')]).then(() => {
        driveMod = window.LPDriveFactory({ FOLDER_ICONS, upgradeIconPicker, L, api, appLang, driveDownloadSelected, ensureConvert, escapeAttr, escapeHtml, formatDate, formatSize, hideModal, parseJsonResponse, scheduleSave, showModal, state, t, toast, withLoader });
        return driveMod;
      }).catch((e) => { drivePromise = null; toast(e.message, 'error'); throw e; });
    }
    return drivePromise;
  }
  function callDrive(name, args) {
    return ensureDrive().then((m) => m[name](...args), () => undefined);
  }
  function driveDeleteSelected(...a) { return callDrive('driveDeleteSelected', a); }
  function driveRenameSelected(...a) { return callDrive('driveRenameSelected', a); }
  function invalidateDriveCache(...a) { if (driveMod) return driveMod.invalidateDriveCache(...a); } // sin módulo no hay nada que actualizar
  function loadDriveFolder(...a) { return callDrive('loadDriveFolder', a); }
  function openDriveItem(...a) { return callDrive('openDriveItem', a); }
  function renderFiles(...a) { return callDrive('renderFiles', a); }
  function renderFilesFromDrive(...a) { return callDrive('renderFilesFromDrive', a); }
  function setFolderIcon(...a) { return callDrive('setFolderIcon', a); }
  function updateSelectionBar(...a) { if (driveMod) return driveMod.updateSelectionBar(...a); } // sin módulo no hay nada que actualizar


  let convertReady = false;
  function ensureConvert() {
    if (convertReady || !window.LPConvert) return;
    convertReady = true;
    const pick = (file) => { state.selectedFiles.clear(); state.selectedFiles.add(file.id); state.lastSelectedId = file.id; };
    window.LPConvert.init({
      api, t, toast, showModal, hideModal, escapeHtml, escapeAttr,
      getJson: async (path, params) => {
        let u = apiUrl(path);
        Object.keys(params || {}).forEach((k) => { u += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); });
        return parseJsonResponse(await fetch(u, { credentials: 'include' }));
      },
      lang: appLang,
      folderId: () => state.driveFolderId || 'root',
      isFilesView: () => state.currentView === 'files',
      invalidate: (id) => { if (id) invalidateDriveCache(id); },
      reload: () => loadDriveFolder(state.driveFolderId || 'root', { force: true, silent: true }),
      actions: {
        open: (file) => openDriveItem(file),
        download: (file) => { pick(file); driveDownloadSelected(); },
        rename: (file) => { pick(file); driveRenameSelected(); },
        delete: (file) => { pick(file); driveDeleteSelected(); },
      },
    });
  }

  // Gráficos de Actividad: aperturas por día (últimos 14 días, a partir del historial) y enlaces más usados. Solo HTML/CSS.
  function renderStatsCharts(usage) {
    const box = document.getElementById('statsCharts');
    if (!box) return;
    const DAY = 86400000, N = 14;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const start = today.getTime() - (N - 1) * DAY;
    const days = new Array(N).fill(0);
    (state.history || []).forEach((h) => {
      const ts = Number(h.timestamp) || 0;
      if (ts >= start) days[Math.min(N - 1, Math.floor((ts - start) / DAY))]++;
    });
    const maxD = Math.max(1, ...days);
    const total = days.reduce((a, b) => a + b, 0);
    const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
    const bars = days.map((n, i) => {
      const d = new Date(start + i * DAY);
      return `<div class="sc-col" title="${escapeAttr(fmt.format(d) + ': ' + n)}"><span class="sc-val">${n || ''}</span><span class="sc-bar" style="height:${Math.round(n / maxD * 100)}%"></span><span class="sc-lbl">${d.getDate()}</span></div>`;
    }).join('');
    const top = Object.values(usage || {}).filter((u) => u && (u as any).count).sort((a, b) => ((b as any).count || 0) - ((a as any).count || 0)).slice(0, 6);
    const maxU = Math.max(1, ...top.map((u) => (u as any).count || 0));
    const rows = top.map((u) => `<div class="sc-row"><span class="sc-name" title="${escapeAttr((u as any).name || (u as any).url || '')}">${escapeHtml((u as any).name || (u as any).url || '')}</span><span class="sc-track"><span class="sc-fill" style="width:${Math.round(((u as any).count || 0) / maxU * 100)}%"></span></span><span class="sc-n">${(u as any).count}</span></div>`).join('');
    box.innerHTML = `
      <div class="stats-chart"><h3>${t('stats.chartDays')} <small>${total}</small></h3><div class="sc-cols" role="img" aria-label="${escapeAttr(t('stats.chartDays'))}">${bars}</div></div>
      <div class="stats-chart"><h3>${t('stats.chartTop')}</h3>${rows || '<p class="muted">' + t('stats.noHistory') + '</p>'}</div>`;
  }

  function renderStats() {
    const grid = document.getElementById('statsGrid');
    const hist = document.getElementById('historyList');
    if (!grid || !hist) return;
    const usage = state.usage && typeof state.usage === 'object' ? state.usage : {};
    const totalClicks = Object.values(usage).reduce((s, u) => s + (u.count || 0), 0);
    const unique = Object.keys(usage).length;
    grid.innerHTML = `
      <div class="stat-card"><div class="value">${totalClicks}</div><div class="label">${t('stats.clicks')}</div></div>
      <div class="stat-card"><div class="value">${unique}</div><div class="label">${t('stats.linksUsed')}</div></div>
      <div class="stat-card"><div class="value">${state.pinned.length}</div><div class="label">${t('stats.pinned')}</div></div>
      <div class="stat-card"><div class="value">${state.groups.length}</div><div class="label">${t('nav.groups')}</div></div>
      <div class="stat-card"><div class="value">${(state.driveFiles || []).length}</div><div class="label">${t('stats.inDrive')}</div></div>
      <div class="stat-card"><div class="value">${(state.history || []).length}</div><div class="label">${t('stats.history')}</div></div>
    `;
    renderStatsCharts(usage);
    hist.innerHTML = (state.history || []).slice(0, 15).map(h => `
      <a class="history-item" href="${escapeAttr(h.url)}" target="_blank" rel="noopener">
        <img src="${faviconAttr(h.url, h.img)}" alt="">
        <span>${escapeHtml(h.name)}</span>
        <span class="time">${formatDate(h.timestamp)}</span>
      </a>
    `).join('') || '<p class="muted">' + t('stats.noHistory') + '</p>';
  }

  // ===== ACTIONS =====
  function openLink(link) {
    const target = link && safeHttpUrl(link.url);
    if (!target) return;
    // Primero se lanza el registro (keepalive) y después se navega
    track(link);
    if (state.config.openLinksIn === 'same') {
      window.location.href = target;
    } else {
      window.open(target, '_blank', 'noopener,noreferrer');
    }
  }

  // Registra el uso. Se actualiza el estado local de forma síncrona y la petición va con
  // keepalive: así no se pierde cuando el clic navega a otra página (Abrir en la misma pestaña).
  function track(link) {
    if (!link || !link.url) return Promise.resolve();
    const req = api.post('track', { link }, { keepalive: true }).catch((e) => { console.error(e); });
    if (!state.usage[link.url]) {
      state.usage[link.url] = { ...link, count: 0 };
    }
    state.usage[link.url].count = (state.usage[link.url].count || 0) + 1;
    state.usage[link.url].lastUsed = Date.now();
    state.history.unshift({
      id: uid(),
      url: link.url,
      name: link.name,
      img: link.img || '',
      timestamp: Date.now()
    });
    // El historial interno ya no se recorta (antes maxHistory, 100 por defecto); la pestaña Actividad solo muestra los últimos
    try { renderSidebar(); } catch (e) { console.error(e); }
    return req;
  }

  function togglePin(link) {
    const idx = state.pinned.findIndex(p => p.url === link.url);
    if (idx === -1) {
      state.pinned.push({ ...link, id: link.id || uid() });
      toast(t('toast.pinned'));
    } else {
      state.pinned.splice(idx, 1);
      toast(t('toast.unpinned'));
    }
    scheduleSave({ key: 'pinned', data: state.pinned });
    renderSidebar();
    renderCategories();
  }

  // ===== MODALS =====
  let modalReturnFocus = null;
  let modalCloseHook = null;   // se ejecuta una vez al cerrar el modal actual
  let modalTrapBound = false;
  let modalFocusGuardBound = false;
  function modalFocusables() {
    const modal = document.getElementById('modal');
    if (!modal) return [];
    return Array.from(modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el.offsetParent !== null);
  }
  function showModal(title, bodyHtml, footerHtml) {
    const titleEl = document.getElementById('modalTitle');
    if (!titleEl) return;
    const overlay = document.getElementById('modalOverlay');
    if (overlay.hidden) modalReturnFocus = document.activeElement;
    modalCloseHook = null;   // un modal nuevo sustituye al anterior sin disparar su hook
    const modalBox = document.getElementById('modal');
    if (modalBox) modalBox.classList.remove('modal-xl'); // solo «Notas y tareas» usa el modal ancho
    titleEl.textContent = title;
    document.getElementById('modalBody').innerHTML = bodyHtml;
    document.getElementById('modalFooter').innerHTML = footerHtml;
    overlay.hidden = false;
    if (!modalTrapBound) {
      modalTrapBound = true;
      overlay.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        if ((e.target as HTMLElement).closest && (e.target as HTMLElement).closest('.ai-dlg-overlay')) return; // el diálogo anidado gestiona su Tab
        const f = modalFocusables();
        if (!f.length) { e.preventDefault(); return; }
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
    }
    // Enter on inputs triggers primary action (mSave)
    const body = document.getElementById('modalBody');
    body.querySelectorAll('input:not([type=checkbox]):not([type=file])').forEach(inp => {
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const save = document.getElementById('mSave');
        if (save) save.click();
      });
    });
    if (!modalFocusGuardBound) {
      modalFocusGuardBound = true;
      // Si el foco escapa a la página mientras hay un modal abierto, se devuelve al modal
      document.addEventListener('focusin', (e) => {
        const ov = document.getElementById('modalOverlay');
        const m = document.getElementById('modal');
        if (!ov || ov.hidden || !m || m.contains(e.target as Node)) return;
        // Diálogos anidados (p. ej. «Añadir proveedor» de IAs): tienen su propio overlay encima, no hay que quitarles el foco
        if ((e.target as HTMLElement).closest && (e.target as HTMLElement).closest('.ai-dlg-overlay, [aria-modal="true"]')) return;
        const f = modalFocusables();
        if (f.length) f[0].focus(); else { m.setAttribute('tabindex', '-1'); m.focus(); }
      });
    }
    setTimeout(() => {
      const m = document.getElementById('modal');
      if (!m) return;
      const input = modalFocusables().find((el) => el.matches('input:not([type=checkbox]):not([type=file]), textarea, select'));
      if (input) input.focus();
      if (!m.contains(document.activeElement)) { m.setAttribute('tabindex', '-1'); m.focus(); }
    }, 30);
  }
  function hideModal() {
    try {
      document.querySelectorAll('#modalBody video, #modalBody audio, #previewMedia').forEach((el) => {
        try {
          (el as HTMLVideoElement).pause();
          el.removeAttribute('src');
          if (typeof (el as HTMLVideoElement).load === 'function') (el as HTMLVideoElement).load();
        } catch (_) { /* ignore */ }
      });
    } catch (_) { /* ignore */ }
    const overlay = document.getElementById('modalOverlay');
    const wasOpen = overlay && !overlay.hidden;
    if (overlay) overlay.hidden = true;
    if (wasOpen && modalCloseHook) {
      const hook = modalCloseHook;
      modalCloseHook = null;
      try { hook(); } catch (_) { /* ignore */ }
    }
    if (wasOpen && modalReturnFocus && document.contains(modalReturnFocus) && typeof modalReturnFocus.focus === 'function') {
      try { modalReturnFocus.focus(); } catch (_) {}
    }
    modalReturnFocus = null;
  }



  function driveIdFromIconUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function countIconRefs(fileId) {
    if (!fileId) return 0;
    let n = 0;
    Object.keys(state.links || {}).forEach(cat => {
      (state.links[cat] || []).forEach(l => {
        if (driveIdFromIconUrl(l.img) === fileId) n++;
      });
    });
    return n;
  }

  async function maybeDeleteOrphanIcon(imgUrl) {
    const id = driveIdFromIconUrl(imgUrl);
    if (!id) return;
    if (countIconRefs(id) > 0) return;
    try {
      await api.post('drive/icon-delete', { id });
    } catch (e) {
      console.warn('icon cleanup failed', e);
    }
  }

  function openEditLinkModal(cat, idx) {
    const link = (state.links[cat] || [])[idx];
    if (!link) return;
    const secOpts = getSections().map(s =>
      `<option value="${escapeAttr(s.id)}" ${s.id === cat ? 'selected' : ''}>${escapeHtml(secName(s))}</option>`
    ).join('');
    showModal(t('links.edit'), `
      <label>${t('common.name')}</label>
      <input type="text" id="mName" value="${escapeAttr(link.name)}">
      <label>URL</label>
      <input type="text" id="mUrl" value="${escapeAttr(link.url)}">
      <label>${t('common.section')}</label>
      <select id="mSection">${secOpts}</select>
      <label>${t('links.iconUpload')}</label>
      <div class="icon-upload-row">
        <input type="text" id="mImg" value="${escapeAttr(link.img || '')}" placeholder="${t('links.imgPh2')}">
        <label class="ghost-btn file-pick-btn">${t('common.upload')}<input type="file" id="mImgFile" accept="image/*" hidden /></label>
      </div>
      <div id="mImgPreview" class="icon-preview" ${link.img ? '' : 'hidden'}>
        ${link.img ? `<img src="${escapeAttr(link.img)}" alt="" width="40" height="40" />` : ''}
      </div>
    `, `
      <button class="secondary-btn" id="mCancel">${t('common.cancel')}</button>
      <button class="primary-btn" id="mSave">${t('common.save')}</button>
    `);
    let customDataUrl = '';
    document.getElementById('mImgFile').onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files && (e.target as HTMLInputElement).files[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) return toast(t('links.max2mb'), 'error');
      const prev = document.getElementById('mImgPreview');
      prev.hidden = false;
      prev.innerHTML = t('links.uploadingIcon');
      try {
        const res = await api.uploadIcon(file);
        customDataUrl = res.iconUrl || '';
        (document.getElementById('mImg') as HTMLInputElement).value = customDataUrl;
        prev.innerHTML = `<img src="${escapeAttr(customDataUrl)}" alt="" width="40" height="40" /> ${t('links.savedIcon')}`;
        toast(t('links.iconUploaded'));
      } catch (err) {
        // Fallback local preview if Drive upload fails
        const reader = new FileReader();
        reader.onload = () => {
          customDataUrl = reader.result as string;
          (document.getElementById('mImg') as HTMLInputElement).value = '';
          prev.innerHTML = `<img src="${escapeAttr(customDataUrl)}" alt="" width="40" height="40" /> ${t('links.localDriveFailedMsg', escapeHtml(err.message || ''))}`;
        };
        reader.readAsDataURL(file);
        toast(err.message || t('links.uploadFailLocal'), 'error');
      }
    };
    document.getElementById('mCancel').onclick = hideModal;
    document.getElementById('mSave').onclick = () => {
      const name = (document.getElementById('mName') as HTMLInputElement).value.trim();
      let url = (document.getElementById('mUrl') as HTMLInputElement).value.trim();
      const newCat = (document.getElementById('mSection') as HTMLInputElement).value;
      let img = (document.getElementById('mImg') as HTMLInputElement).value.trim() || customDataUrl || link.img || '';
      if (!name || !url) return toast(t('links.nameUrlRequired'), 'error');
      { const cleanUrl = safeHttpUrl(url); if (!cleanUrl) return toast(t('links.invalidUrl'), 'error'); url = cleanUrl; }
      img = safeImgSrc(img) || '';
      if (!img) img = favicon(url);
      const oldImg = link.img;
      const updated = { ...link, name, url, img };
      state.links[cat].splice(idx, 1);
      if (!state.links[newCat]) state.links[newCat] = [];
      state.links[newCat].push(updated);
      scheduleSave({ key: 'links', data: state.links });
      hideModal();
      renderCategories();
      renderSidebar();
      toast(t('links.updated'));
      if (oldImg && oldImg !== img) maybeDeleteOrphanIcon(oldImg);
    };
  }

  function openAddLinkModal(cat) {
    const chips = SUGGESTED_LINKS.map((s, i) =>
      `<button type="button" class="suggest-chip" data-i="${i}" title="${escapeAttr(s.url)}">
        <img src="${faviconAttr(s.url)}" alt="" width="16" height="16" data-fallback="hide" />
        ${escapeHtml(secName(s))}
      </button>`
    ).join('');
    showModal(t('links.add'), `
      <label>${t('common.suggestions')}</label>
      <div class="suggest-chips" id="suggestChips">${chips}</div>
      <label>${t('common.name')}</label>
      <input type="text" id="mName" placeholder="${t('links.namePh')}" autofocus>
      <label>URL</label>
      <input type="text" id="mUrl" placeholder="${t('link.urlPlaceholder')}">
      <label>${t('links.iconDevice')}</label>
      <div class="icon-upload-row">
        <input type="text" id="mImg" placeholder="${t('links.imgPh')}">
        <label class="ghost-btn file-pick-btn">
          ${t('common.upload')}
          <input type="file" id="mImgFile" accept="image/*" hidden />
        </label>
      </div>
      <div id="mImgPreview" class="icon-preview" hidden></div>
    `, `
      <button class="secondary-btn" id="mCancel">${t('common.cancel')}</button>
      <button class="primary-btn" id="mSave">${t('common.save')}</button>
    `);
    let customDataUrl = '';
    document.querySelectorAll('#suggestChips .suggest-chip').forEach(btn => {
      btn.onclick = () => {
        const s = SUGGESTED_LINKS[+btn.dataset.i];
        if (!s) return;
        (document.getElementById('mName') as HTMLInputElement).value = s.name;
        (document.getElementById('mUrl') as HTMLInputElement).value = s.url;
        (document.getElementById('mImg') as HTMLInputElement).value = '';
        customDataUrl = '';
        document.getElementById('mImgPreview').hidden = true;
      };
    });
    document.getElementById('mImgFile').onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files && (e.target as HTMLInputElement).files[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) return toast(t('links.imgMax2mb'), 'error');
      const prev = document.getElementById('mImgPreview');
      prev.hidden = false;
      prev.innerHTML = t('links.uploadingIcon');
      try {
        const res = await api.uploadIcon(file);
        customDataUrl = res.iconUrl || '';
        (document.getElementById('mImg') as HTMLInputElement).value = customDataUrl;
        prev.innerHTML = `<img src="${escapeAttr(customDataUrl)}" alt="" width="40" height="40" /> ${t('links.savedIcon')}`;
        toast(t('links.iconUploaded'));
      } catch (err) {
        const reader = new FileReader();
        reader.onload = () => {
          customDataUrl = reader.result as string;
          (document.getElementById('mImg') as HTMLInputElement).value = '';
          prev.innerHTML = `<img src="${escapeAttr(customDataUrl)}" alt="" width="40" height="40" /> ${t('links.localDriveFailed')}`;
        };
        reader.readAsDataURL(file);
        toast(err.message || t('links.uploadFailLocal'), 'error');
      }
    };
    document.getElementById('mCancel').onclick = hideModal;
    document.getElementById('mSave').onclick = () => {
      const name = (document.getElementById('mName') as HTMLInputElement).value.trim();
      let url = (document.getElementById('mUrl') as HTMLInputElement).value.trim();
      let img = (document.getElementById('mImg') as HTMLInputElement).value.trim() || customDataUrl || '';
      if (!name || !url) return toast(t('links.nameUrlRequired'), 'error');
      { const cleanUrl = safeHttpUrl(url); if (!cleanUrl) return toast(t('links.invalidUrl'), 'error'); url = cleanUrl; }
      try { new URL(url); } catch (_) { return toast(t('links.invalidUrl'), 'error'); }
      img = safeImgSrc(img) || '';
      if (!img) img = favicon(url);
      if (!state.links[cat]) state.links[cat] = [];
      // Avoid exact duplicate URL in same section
      if ((state.links[cat] || []).some(l => l.url === url)) {
        return toast(t('links.duplicate'), 'error');
      }
      state.links[cat].push({ id: uid(), name, url, img, added: Date.now() });
      scheduleSave({ key: 'links', data: state.links });
      hideModal();
      renderCategories();
      toast(t('links.added'));
    };
  }

  function openGroupModal(existing = null) {
    const isEdit = !!existing;
    const selectedIcon = existing?.icon || 'tab_group';
    const selectedUrls = new Set((existing?.links || []).map(l => l.url));
    // Extra links not in dashboard (kept when editing)
    const extraLinks = (existing?.links || []).filter(l => {
      let found = false;
      getSections().forEach(cat => {
        (state.links[cat.id] || []).forEach(x => { if (x.url === l.url) found = true; });
      });
      return !found;
    });

    const allLinks = [];
    getSections().forEach(cat => {
      (state.links[cat.id] || []).forEach(l => allLinks.push({ ...l, cat: secName(cat) }));
    });

    const iconGrid = GROUP_ICONS.map(ic =>
      `<button type="button" class="icon-opt ${ic === selectedIcon ? 'selected' : ''}" data-icon="${escapeAttr(ic)}" title="${ic}">
        <span class="material-symbols-outlined">${ic}</span>
      </button>`
    ).join('');

    const linkList = allLinks.length
      ? allLinks.map(l => `
          <label class="link-opt">
            <input type="checkbox" value="${escapeHtml(l.url)}" data-name="${escapeHtml(l.name)}" data-img="${escapeHtml(l.img || '')}" ${selectedUrls.has(l.url) ? 'checked' : ''}>
            <img src="${faviconAttr(l.url, l.img)}" alt="" data-fallback="invisible">
            <span class="link-meta">
              <strong>${escapeHtml(l.name)}</strong>
              <small>${escapeHtml(l.cat)}</small>
            </span>
          </label>`).join('')
      : '<p class="u-dim-note u-p-12">' + t('groups.noLinks') + '</p>';

    const extraHtml = extraLinks.map((l, i) => `
      <div class="extra-link-row" data-i="${i}">
        <img src="${faviconAttr(l.url, l.img)}" alt="" width="18" height="18">
        <span>${escapeHtml(l.name)}</span>
        <button type="button" class="extra-remove" data-i="${i}" title="${t('common.remove')}">×</button>
      </div>`).join('');

    showModal(isEdit ? t('groups.edit') : t('groups.new'), `
      <label>${t('common.name')}</label>
      <input type="text" id="gName" value="${existing ? escapeHtml(existing.name) : ''}" placeholder="${t('groups.namePh')}">
      <label>${t('common.description')}</label>
      <input type="text" id="gDesc" value="${existing ? escapeHtml(existing.description || '') : ''}" placeholder="${t('common.optional')}">
      <label>${t('groups.style')}</label>
      <div class="icon-picker" id="gIconPicker">${iconGrid}</div>
      <input type="hidden" id="gIcon" value="${escapeHtml(selectedIcon)}">
      <label>${t('groups.pickLinks')}</label>
      <div class="link-picker" id="gLinkPicker">${linkList}</div>
      <label>${t('groups.addOther')}</label>
      <div class="add-link-row">
        <input type="text" id="gExtraName" placeholder="${t('common.name')}">
        <input type="text" id="gExtraUrl" placeholder="https://...">
        <button type="button" class="secondary-btn" id="gExtraAdd">${t('common.add')}</button>
      </div>
      <div id="gExtraList" class="extra-link-list">${extraHtml}</div>
    `, `
      <button class="secondary-btn" id="mCancel">${t('common.cancel')}</button>
      <button class="primary-btn" id="mSave">${isEdit ? t('common.save') : t('common.create')}</button>
    `);

    let extras = extraLinks.map(l => ({ ...l }));

    const renderExtras = () => {
      const box = document.getElementById('gExtraList');
      box.innerHTML = extras.map((l, i) => `
        <div class="extra-link-row">
          <img src="${faviconAttr(l.url, l.img)}" alt="" width="18" height="18">
          <span>${escapeHtml(l.name)}</span>
          <button type="button" class="extra-remove" data-i="${i}" title="${t('common.remove')}">×</button>
        </div>`).join('');
      box.querySelectorAll('.extra-remove').forEach(btn => {
        btn.onclick = () => {
          extras.splice(+btn.dataset.i, 1);
          renderExtras();
        };
      });
    };
    renderExtras();

    document.getElementById('gExtraAdd').onclick = () => {
      let name = (document.getElementById('gExtraName') as HTMLInputElement).value.trim();
      let url = (document.getElementById('gExtraUrl') as HTMLInputElement).value.trim();
      if (!url) return toast(t('links.enterUrl'), 'error');
      { const cleanUrl = safeHttpUrl(url); if (!cleanUrl) return toast(t('links.invalidUrl'), 'error'); url = cleanUrl; }
      if (!name) name = url.replace(/^https?:\/\//, '').split('/')[0];
      if (extras.some(x => x.url === url)) return toast(t('links.alreadyAdded'), 'error');
      extras.push({ id: uid(), name, url, img: '' });
      (document.getElementById('gExtraName') as HTMLInputElement).value = '';
      (document.getElementById('gExtraUrl') as HTMLInputElement).value = '';
      renderExtras();
    };

    document.querySelectorAll('#gIconPicker .icon-opt').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#gIconPicker .icon-opt').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        (document.getElementById('gIcon') as HTMLInputElement).value = btn.dataset.icon;
      };
    });

    const saveGroup = () => {
      const name = (document.getElementById('gName') as HTMLInputElement).value.trim();
      if (!name) return toast(t('common.nameRequired'), 'error');
      const description = (document.getElementById('gDesc') as HTMLInputElement).value.trim();
      const icon = (document.getElementById('gIcon') as HTMLInputElement).value.trim() || 'tab_group';

      const links = [];
      document.querySelectorAll('#gLinkPicker input[type=checkbox]:checked').forEach(cb => {
        links.push({
          id: uid(),
          name: cb.dataset.name || (cb as HTMLInputElement).value,
          url: (cb as HTMLInputElement).value,
          img: cb.dataset.img || ''
        });
      });
      extras.forEach(l => {
        if (!links.some(x => x.url === l.url)) links.push({ ...l, id: l.id || uid() });
      });

      if (!links.length) return toast(t('groups.needOne'), 'error');

      if (isEdit) {
        const g = state.groups.find(x => x.id === existing.id);
        Object.assign(g, { name, description, icon, links });
      } else {
        state.groups.push({ id: uid(), name, description, icon, links, created: Date.now() });
      }
      scheduleSave({ key: 'groups', data: state.groups });
      hideModal();
      renderGroups();
      toast(isEdit ? t('groups.updated') : t('groups.created'));
    };

    document.getElementById('mCancel').onclick = hideModal;
    document.getElementById('mSave').onclick = saveGroup;
    // Enter submits in this modal
    ['gName', 'gDesc', 'gExtraName', 'gExtraUrl'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (id === 'gExtraName' || id === 'gExtraUrl') document.getElementById('gExtraAdd').click();
        else saveGroup();
      };
    });
  }

  // ===== SEARCH =====
  function handleSearch(text) {
    text = text.trim();
    if (!text) return;
    try {
      if (!Array.isArray(state.searches)) state.searches = [];
      state.searches.unshift({ q: text, ts: Date.now() });
      const maxS = 2000;
      if (state.searches.length > maxS) state.searches.length = maxS;
      // Guardado inmediato (no solo debounce): si no, se pierde al cambiar de pestaña
      pendingSaves.set('searches', state.searches.slice());
      flushSaves();
    } catch (_) {}
    let engine = state.searchMode;
    let params = '';
    if (text.startsWith('¡i ')) { engine = 'imagenes'; text = text.slice(3); }
    else if (text.startsWith('¡yt ')) { engine = 'video'; text = text.slice(4); }
    else if (text.startsWith('¡gpt ')) { engine = 'gpt'; text = text.slice(5); }
    if (text.includes('¡png')) { params += '&tbs=ic:trans'; text = text.replace('¡png', ''); }
    if (text.includes('¡hd')) { params += '&tbs=isz:l'; text = text.replace('¡hd', ''); }
    text = text.trim();

    let target;
    if (engine === 'imagenes') target = window.LPUtil.buildSearchUrl(state.config.searchEngine, 'img', text, params);
    else if (engine === 'video') target = `https://www.youtube.com/results?search_query=${encodeURIComponent(text)}`;
    else if (engine === 'gpt') target = `https://chat.openai.com/?q=${encodeURIComponent(text)}`;
    else if (text.includes('.') && !text.includes(' ') && safeHttpUrl(text)) target = safeHttpUrl(text);
    else target = window.LPUtil.buildSearchUrl(state.config.searchEngine, 'web', text, params);

    window.open(target, '_blank', 'noopener,noreferrer');
    (document.getElementById('searchQuery') as HTMLInputElement).value = '';
    sugHide();
  }

  // ===== SUGGESTIONS (barra de búsqueda de Inicio) =====
  // El navegador ya no inyecta scripts de terceros (la CSP los bloquea): pide las sugerencias al
  // servidor (api: suggest) y completa con las búsquedas anteriores del usuario, que funcionan sin red.
  const sug = { items: [], active: -1, seq: 0, ctrl: null, timer: 0, prefix: '' };
  const SUG_PREFIX_RE = /^(¡i |¡yt |¡gpt )/;

  function sugSplit(raw) {
    const m = SUG_PREFIX_RE.exec(raw);
    const prefix = m ? m[1] : '';
    const text = raw.slice(prefix.length).replace(/¡png|¡hd/g, '').trim();
    return { prefix, text };
  }
  function sugLocal(text) {
    const ql = text.toLowerCase();
    const seen = new Set();
    const out = [];
    (state.searches || []).forEach((s) => {
      if (out.length >= 3) return;
      const q = s && s.q ? String(s.q) : '';
      const tl = q.toLowerCase();
      if (q && tl !== ql && tl.startsWith(ql) && !seen.has(tl)) { seen.add(tl); out.push({ text: q, local: true }); }
    });
    return out;
  }
  function sugBox() { return document.getElementById('autocomplete'); }
  function sugHide() {
    const box = sugBox();
    if (box) { box.classList.remove('show'); box.innerHTML = ''; }
    const input = document.getElementById('searchQuery');
    if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    sug.items = []; sug.active = -1;
  }
  function sugRender() {
    const box = sugBox();
    const input = document.getElementById('searchQuery');
    if (!box || !input) return;
    if (!sug.items.length) { sugHide(); return; }
    box.innerHTML = sug.items.map((it, i) =>
      `<div class="suggestion${i === sug.active ? ' active' : ''}" role="option" id="sug-${i}" aria-selected="${i === sug.active}" data-i="${i}">` +
      `<span class="material-symbols-outlined" aria-hidden="true">${it.local ? 'history' : 'search'}</span>${escapeHtml(it.text)}</div>`
    ).join('');
    box.classList.add('show');
    input.setAttribute('aria-expanded', 'true');
    if (sug.active >= 0) input.setAttribute('aria-activedescendant', 'sug-' + sug.active);
    else input.removeAttribute('aria-activedescendant');
  }
  function sugChoose(i) {
    const it = sug.items[i];
    if (!it) return;
    const value = sug.prefix + it.text;
    const input = document.getElementById('searchQuery');
    if (input) (input as HTMLInputElement).value = value;
    sugHide();
    handleSearch(value);
  }
  function sugMerge(local, remote) {
    const seen = new Set();
    const out = [];
    local.concat(remote).forEach((it) => {
      const k = it.text.toLowerCase();
      if (!seen.has(k) && out.length < 7) { seen.add(k); out.push(it); }
    });
    return out;
  }
  function sugUpdate(raw) {
    const { prefix, text } = sugSplit(raw);
    sug.prefix = prefix;
    clearTimeout(sug.timer);
    if (sug.ctrl) { try { sug.ctrl.abort(); } catch (_) { /* ya terminada */ } sug.ctrl = null; }
    const seq = ++sug.seq;
    if (!text) { sugHide(); return; }
    const local = sugLocal(text);
    sug.items = local; sug.active = -1;
    sugRender(); // lo local aparece al instante
    if (text.length < 2) return;
    sug.timer = setTimeout(async () => {
      const ctrl = new AbortController();
      sug.ctrl = ctrl;
      try {
        const lang = typeof appLang === 'function' && appLang() === 'es' ? 'es' : 'en';
        const r = await fetch(apiUrl('suggest') + '&q=' + encodeURIComponent(text) + '&lang=' + lang, { credentials: 'include', signal: ctrl.signal });
        if (!r.ok) throw new Error('suggest ' + r.status);
        const d = await r.json();
        const input = document.getElementById('searchQuery');
        // descarta respuestas de una escritura anterior
        if (seq !== sug.seq || !input || sugSplit((input as HTMLInputElement).value).text !== text) return;
        const remote = (Array.isArray(d.suggestions) ? d.suggestions : [])
          .filter((x) => typeof x === 'string' && x.trim() && x.toLowerCase() !== text.toLowerCase())
          .map((x) => ({ text: x, local: false }));
        sug.items = sugMerge(local, remote);
        sug.active = -1;
        sugRender();
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        console.warn('[launchpad] sugerencias remotas no disponibles:', e && e.message);
      }
    }, 180);
  }

  // ===== GLOBAL SEARCH =====
  function globalSearch(q) {
    q = (q || '').trim().toLowerCase();
    if (q.length < 1) return [];
    const results = [];
    getSections().forEach(cat => {
      (state.links[cat.id] || []).forEach(l => {
        if ((l.name || '').toLowerCase().includes(q) || (l.url || '').toLowerCase().includes(q)) {
          results.push({ type: 'enlace', name: l.name, id: l.id, url: l.url, img: l.img });
        }
      });
    });
    state.groups.forEach(g => {
      if ((g.name || '').toLowerCase().includes(q)) {
        results.push({ type: 'grupo', name: g.name, id: g.id, url: null });
      }
    });
    (state.driveFiles || []).forEach(f => {
      if ((f.name || '').toLowerCase().includes(q)) {
        results.push({ type: 'archivo', name: f.name, id: f.id, url: null });
      }
    });
    (state.history || []).forEach(h => {
      if ((h.name || '').toLowerCase().includes(q) || (h.url || '').toLowerCase().includes(q)) {
        if (!results.some(r => r.url === h.url)) {
          results.push({ type: 'enlace', name: h.name, id: h.id, url: h.url, img: h.img });
        }
      }
    });
    return results.slice(0, 14);
  }

  // ===== VIEWS =====
  function switchView(view) {
    if (!viewAllowed(view)) view = 'home';
    if (window.LPTools && (state.currentView === 'calculator' || state.currentView === 'clock')) window.LPTools.onHide();
    if (window.LPAI && state.currentView === 'ai' && view !== 'ai') window.LPAI.onHide();
    if (state.currentView === 'files' && view !== 'files' && window.LPConvert) window.LPConvert.clearFresh();
    if (state.currentView === 'news' && view !== 'news' && newsMod) newsMod.onHide();
    state.currentView = view;
    // La pestaña Noticias abierta con «Ver todas» (sin tenerla activada) desaparece del menú al ir a cualquier otra vista
    if (view !== 'news' && state.newsTempOpen) state.newsTempOpen = false;
    syncNewsNav();
    if (panelMod) panelMod.syncVisibility();
    if (view !== 'home' && state.editMode) { state.editMode = false; try { renderCategoryTabs(); renderCategories(); } catch (_) { /* noop */ } }
    updateEditUI();
    document.getElementById('content')?.classList.toggle('is-ai', view === 'ai');
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById('view-' + view)?.classList.add('active');
    document.querySelectorAll('.nav-item').forEach(n => {
      n.classList.toggle('active', n.dataset.view === view);
    });
    if (view === 'groups') renderGroups();
    if (view === 'files') {
      state.selectedFiles.clear();
      state.lastSelectedId = null;
      loadDriveFolder(state.driveFolderId || 'root', { force: false });
    }
    if (view === 'stats') renderStats();
    if (view === 'news') {
      ensureNews().then((m) => { if (state.currentView === 'news') m.onShow(); }).catch(() => toast(t('news.loadFailed'), 'error'));
    }
    if (view === 'ai') {
      loadAI().then(() => {
        initAI();
        if (state.currentView === 'ai') window.LPAI.onShow();
      }).catch(() => toast(t('err.loadAI'), 'error'));
    }
    if (view === 'calculator' || view === 'clock') {
      loadTools().then(() => {
        initTools();
        if (state.currentView === view) window.LPTools.onShow(view);
      }).catch(() => toast(t('err.loadTool'), 'error'));
    }
  }


  function applyDensity() {
    const d = (state.config && state.config.density) || 'comfortable';
    document.body.classList.toggle('density-compact', d === 'compact');
  }

  function applyRecentVisibility() {
    const el = document.getElementById('recentStrip');
    if (el) el.hidden = state.config.showRecent === false;
  }

  function applySidebarTabs() {
    const tabs = state.config && state.config.sidebarTabs;
    document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
      btn.hidden = btn.dataset.view === 'news' ? !newsNavVisible() : !tabEnabled(tabs, btn.dataset.view);
    });
    // Si la vista actual quedó oculta, volver a Inicio
    if (state.currentView !== 'home' && !viewAllowed(state.currentView)) {
      switchView('home');
    }
  }

  function updateEditUI() {
    document.body.classList.toggle('edit-mode', !!state.editMode);
    const btn = document.getElementById('editModeBtn');
    if (btn) {
      btn.classList.toggle('active', !!state.editMode);
      btn.setAttribute('aria-pressed', state.editMode ? 'true' : 'false');
      btn.title = state.editMode ? t('edit.exit') : t('edit.mode');
      // El lápiz de edición de enlaces solo existe en la pestaña Inicio
      btn.hidden = state.currentView !== 'home';
    }
    // Banner eliminado: el modo edición se ve en pestañas (✎/×/+) y en body.edit-mode
  }

  // ===== FILE UPLOAD =====
  // La cola, el estado por archivo y las carpetas completas viven en js/files/upload.js (se carga la primera vez que se sube algo)
  let uploadMod = null;
  async function ensureUpload() {
    if (!uploadMod) { if (!window.LPUpload) await lazyScript('files/upload'); uploadMod = window.LPUpload; }
    return uploadMod;
  }
  function uploadCtx() {
    return {
      t, toast,
      parentId: () => state.driveFolderId || 'root',
      refresh: async (id) => { invalidateDriveCache(id); if (state.currentView === 'files' && (state.driveFolderId || 'root') === id) await loadDriveFolder(id, { force: true }); },
    };
  }
  async function handleFiles(fileList, fromFolderInput?) {
    if (!fileList || !fileList.length) return;
    try {
      const U = await ensureUpload();
      const entries = fromFolderInput ? U.collectFromInput(fileList) : Array.from(fileList).map((f) => ({ file: f, dir: [] }));
      await U.start(entries, uploadCtx());
    } catch (e) { console.error(e); toast(e.message || t('files.uploadError'), 'error'); }
    finally { ['fileInput', 'folderInput'].forEach((id) => { const i = document.getElementById(id); if (i) (i as HTMLInputElement).value = ''; }); }
  }
  async function handleDrop(dt) {
    if (!dt) return;
    try {
      const U = await ensureUpload();
      const entries = await U.collectFromDrop(dt); // lee carpetas arrastradas (debe iniciarse dentro del evento drop)
      await U.start(entries, uploadCtx());
    } catch (e) { console.error(e); toast(e.message || t('files.uploadError'), 'error'); }
  }

  function openNewFolderModal() {
    const useStudio = driveMod && typeof driveMod.mountFolderStudio === 'function';
    const defaultIcon = 'folder';
    const iconGrid = useStudio ? '' : FOLDER_ICONS.map(ic =>
      `<button type="button" class="icon-opt ${ic === defaultIcon ? 'selected' : ''}" data-icon="${escapeAttr(ic)}" title="${ic}">
        <span class="material-symbols-outlined">${ic}</span>
      </button>`
    ).join('');

    showModal(t('files.newFolder'), `
      <label>${t('files.folderName')}</label>
      <input type="text" id="folderName" placeholder="${t('files.folderPh')}" autofocus>
      ${useStudio ? '<div id="newFolderStudio"></div>' : `<label>${t('groups.style')}</label>
      <div class="icon-picker" id="folderIconPicker">${iconGrid}</div>
      <input type="hidden" id="folderIcon" value="${defaultIcon}">`}
    `, `
      <button class="secondary-btn" id="mCancel">${t('common.cancel')}</button>
      <button class="primary-btn" id="mSave">${t('common.create')}</button>
    `);

    const nameInput = document.getElementById('folderName');
    const studio = useStudio ? driveMod.mountFolderStudio({
      host: document.getElementById('newFolderStudio'),
      nameInput,
      initialName: '',
      initialValue: '',
      allowImage: true
    }) : null;

    if (!useStudio) {
      document.querySelectorAll('#folderIconPicker .icon-opt').forEach(btn => {
        btn.onclick = () => {
          document.querySelectorAll('#folderIconPicker .icon-opt').forEach(b => b.classList.remove('selected'));
          btn.classList.add('selected');
          (document.getElementById('folderIcon') as HTMLInputElement).value = btn.dataset.icon;
        };
      });
      upgradeIconPicker('folderIconPicker', defaultIcon, (name) => { (document.getElementById('folderIcon') as HTMLInputElement).value = name; });
    }

    document.getElementById('mCancel').onclick = hideModal;
    let creating = false; // Intro llegaba dos veces (manejador del modal + el del input): una sola carpeta por envío
    const doCreate = async () => {
      if (creating) return;
      const name = (nameInput as HTMLInputElement).value.trim();
      if (!name) return toast(t('app.enter_a_name'), 'error');
      creating = true;
      const icon = studio ? studio.getValue() : (((document.getElementById('folderIcon') || {}) as HTMLInputElement).value || 'folder');
      try {
        const parentId = state.driveFolderId || 'root';
        const res = await withLoader(t('app.creating_folder'), async () => api.post('drive/mkdir', { name, parentId }));
        const fid = res && res.folder && res.folder.id;
        if (fid && icon && icon !== 'folder') setFolderIcon(fid, icon, { silent: true });
        hideModal();
        invalidateDriveCache(parentId);
        await loadDriveFolder(parentId, { force: true });
        toast(t('app.folder_created_in_drive'));
      } catch (e) {
        console.error(e);
        toast(e.message || (t('app.could_not_create_folder_in')), 'error');
        creating = false;
      }
    };
    // Intro ya lo gestiona showModal() pulsando #mSave
    document.getElementById('mSave').onclick = doCreate;
  }

  // ===== INIT =====

  // ===== Descargas: archivo suelto nativo y ZIP por tandas con aviso inferior =====
  const ZIP_LS = 'launchpad_zipjob_v1';
  let zipJob = null;
  let zipRunning = false;
  let zipDock = null;
  let zipNote = '';
  let zipLastAnnounce = '';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const zt = (es, en) => (appLang() === 'en' ? en : es);

  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const v = n / Math.pow(1024, i);
    const t = (v >= 100 || i === 0 ? String(Math.round(v)) : v.toFixed(1));
    return (appLang() === 'en' ? t : t.replace('.', ',')) + ' ' + u[i];
  }

  function zipEl(tag, cls, text?) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function zipUrl(path, job) {
    return 'api/index.php?path=' + encodeURIComponent(path) + '&job=' + encodeURIComponent(job);
  }

  function saveZipLS() {
    try {
      if (zipJob && zipJob.job) localStorage.setItem(ZIP_LS, zipJob.job);
      else localStorage.removeItem(ZIP_LS);
    } catch (_) { /* almacenamiento no disponible */ }
  }

  function ensureZipDock() {
    if (zipDock && zipDock.isConnected) return zipDock;
    ensureConvert();
    // Misma tarjeta y mismo sitio que las conversiones (#convDock)
    const root = zipEl('div', 'conv-card zip-card');
    root.id = 'zipDock';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', t('app.zip_preparation'));
    const head = zipEl('div', 'conv-card-head');
    const ico = zipEl('span', 'material-symbols-outlined', 'folder_zip');
    ico.setAttribute('aria-hidden', 'true');
    const title = zipEl('div', 'conv-card-title');
    head.append(ico, title);
    const bar = zipEl('div', 'conv-bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = zipEl('div', 'conv-bar-fill');
    bar.append(fill);
    const meta = zipEl('div', 'conv-meta');
    const cur = zipEl('div', 'conv-cur');
    const note = zipEl('div', 'conv-card-note');
    const actions = zipEl('div', 'conv-actions');
    const live = zipEl('span', 'visually-hidden');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    root.append(head, bar, meta, cur, note, actions, live);
    root.refs = { title, fill, meta, cur, note, actions, live };
    window.LPConvert.dockHost().append(root);
    zipDock = root;
    return root;
  }

  function removeZipDock() {
    if (zipDock) zipDock.remove();
    zipDock = null;
    if (window.LPConvert) window.LPConvert.dockTidy();
  }

  function zipBtn(label, cls, fn) {
    const b = zipEl('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function renderZipDock() {
    if (!zipJob) { removeZipDock(); return; }
    const j = zipJob;
    const r = ensureZipDock().refs;
    const active = j.phase === 'scan' || j.phase === 'download';
    let title;
    if (j.delivered) title = t('app.download_started');
    else if (j.phase === 'scan') title = t('app.reading_the_selection');
    else if (j.phase === 'download') title = t('app.preparing_zip');
    else if (j.phase === 'ready') title = t('app.zip_ready');
    else title = t('app.could_not_prepare_the_zip');
    r.title.textContent = title;

    let pct = 0;
    if (j.phase === 'ready' || j.delivered) pct = 100;
    else if (j.bytesTotal > 0) pct = Math.min(99, (j.bytesDone / j.bytesTotal) * 100);
    else if (j.filesTotal > 0) pct = Math.min(99, (j.filesDone / j.filesTotal) * 100);
    r.fill.style.width = pct + '%';
    r.fill.classList.toggle('is-error', j.phase === 'error');

    if (j.phase === 'scan') {
      r.meta.textContent = j.filesTotal + ' ' + t('app.files_found');
    } else if (j.phase === 'ready' || j.delivered) {
      const ok = Math.max(0, j.filesTotal - (j.skippedCount || 0));
      r.meta.textContent = j.filesTotal + ' ' + t('app.files') + ' · ' + fmtBytes(j.zipSize);
      void ok;
    } else if (j.phase === 'download') {
      r.meta.textContent = j.filesDone + '/' + j.filesTotal + ' ' + t('app.files') + ' · ' + fmtBytes(j.bytesDone) + (j.bytesTotal > 0 ? ' ' + t('app.of') + ' ' + fmtBytes(j.bytesTotal) : '');
    } else {
      r.meta.textContent = j.error || '';
    }
    r.cur.textContent = active && j.current ? j.current.name : '';
    let note = zipNote;
    if (!note && j.skippedCount && (j.phase === 'ready' || j.delivered)) {
      note = j.skippedCount + ' ' + t('app.file_s_could_not_be');
    } else if (!note && j.delivered) {
      note = t('app.if_it_is_interrupted_resume');
    }
    r.note.textContent = note;

    r.actions.replaceChildren();
    if (active) {
      r.actions.append(zipBtn(t('app.cancel'), 'ghost-btn', () => discardZip(true)));
    } else if (j.phase === 'ready' && !j.delivered) {
      r.actions.append(zipBtn(t('app.download'), 'primary-btn', triggerZipDownload), zipBtn(t('app.discard'), 'ghost-btn', () => discardZip(true)));
    } else if (j.phase === 'error') {
      r.actions.append(zipBtn(t('app.close'), 'ghost-btn', () => discardZip(true)));
    } else {
      r.actions.append(zipBtn(t('app.close'), 'ghost-btn', () => discardZip(false)));
    }

    // Anuncio para lectores de pantalla solo al cambiar de fase o cada 25 %
    const key = j.phase + (j.delivered ? 'd' : '') + Math.floor(pct / 25);
    if (key !== zipLastAnnounce) { zipLastAnnounce = key; r.live.textContent = title + ' ' + Math.round(pct) + '%'; }
  }

  async function discardZip(callServer) {
    const j = zipJob;
    zipJob = null;
    zipNote = '';
    zipLastAnnounce = '';
    try { localStorage.removeItem(ZIP_LS); } catch (_) { /* sin almacenamiento */ }
    removeZipDock();
    if (callServer && j && j.job) {
      try { await api.post('drive/zip-job/cancel', { job: j.job }); } catch (_) { /* ya no existe */ }
    }
  }

  function triggerZipDownload() {
    if (!zipJob || zipJob.phase !== 'ready') return;
    const id = zipJob.job;
    const a = document.createElement('a');
    a.href = zipUrl('drive/zip-job/download', id);
    a.download = zipJob.name || 'launchpad.zip';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    zipJob.delivered = true;
    try { localStorage.removeItem(ZIP_LS); } catch (_) { /* sin almacenamiento */ }
    renderZipDock();
    // Avisa al servidor para liberar disco (el ZIP se elimina tras la descarga)
    api.post('drive/zip-job/delivered', { job: id }).catch(() => {});
    setTimeout(() => { if (zipJob && zipJob.job === id && zipJob.delivered) discardZip(false); }, 15000);
  }

  // Tandas al servidor; respeta waitMs del backend y reintenta ante fallos de red
  async function runZipLoop() {
    if (zipRunning || !zipJob) return;
    zipRunning = true;
    let netFails = 0;
    try {
      while (zipJob && (zipJob.phase === 'scan' || zipJob.phase === 'download')) {
        let res;
        try {
          res = await api.post('drive/zip-job/tick', { job: zipJob.job });
          netFails = 0;
        } catch (e) {
          if (e && (e.code === 'zip_gone' || e.code === 'auth_required' || e.code === 'token_missing')) {
            zipJob = { ...zipJob, phase: 'error', error: e.message };
            break;
          }
          netFails++;
          if (netFails > 8) { zipJob = { ...zipJob, phase: 'error', error: t('app.no_connection_to_the_server') }; break; }
          const delay = Math.min(60000, 3000 * Math.pow(2, netFails - 1));
          zipNote = t('zip.retryIn', Math.round(delay / 1000));
          renderZipDock();
          await sleep(delay);
          continue;
        }
        zipJob = { ...zipJob, ...res };
        if (res.retry > 0 && res.phase === 'download') zipNote = t('app.retrying_download');
        else if (res.waitMs > 2000) zipNote = t('app.preparing_files');
        else zipNote = '';
        saveZipLS();
        renderZipDock();
        if (res.waitMs > 0) await sleep(res.waitMs);
      }
    } finally {
      zipRunning = false;
    }
    if (!zipJob) return;
    zipNote = '';
    renderZipDock();
    if (zipJob.phase === 'ready') {
      toast(t('app.zip_ready_to_download'));
      setTimeout(triggerZipDownload, 400);
    } else if (zipJob.phase === 'error') {
      const j = zipJob;
      const r = ensureZipDock().refs;
      r.actions.replaceChildren(
        zipBtn(t('app.retry'), 'primary-btn', () => { zipJob = { ...j, phase: 'download', error: null }; renderZipDock(); runZipLoop(); }),
        zipBtn(t('app.close'), 'ghost-btn', () => discardZip(true))
      );
      if (j.error && /no existe|caduc|cancel/i.test(j.error)) r.actions.firstChild.remove();
    }
  }

  async function startZip(payload) {
    // Archivos de cuentas conectadas o de Launchpad: el servidor entrega el ZIP de una vez.
    const own = (payload.ids || [payload.folderId || payload.id]).filter((i) => /^(gd_|[0-9a-f]{8}-[0-9a-f]{4}-)/.test(i || ''));
    if (own.length) {
      (startZip as any).queue = ((startZip as any).queue || []).concat(own);
      clearTimeout((startZip as any).timer);
      (startZip as any).timer = setTimeout(() => {
        toast('Preparando ZIP…');
        location.href = 'api/index.php?path=drive/zip&ids=' + encodeURIComponent([...new Set((startZip as any).queue)].join(','));
        (startZip as any).queue = [];
      }, 300);
      return;
    }
    if (zipJob && (zipJob.phase === 'scan' || zipJob.phase === 'download')) {
      toast(t('app.a_zip_is_already_being'), 'error');
      return;
    }
    if (zipJob) await discardZip(true);
    try {
      zipJob = await api.post('drive/zip-job/start', payload);
    } catch (e) {
      toast(t('app.could_not_start_the_zip') + e.message, 'error');
      return;
    }
    zipNote = '';
    saveZipLS();
    renderZipDock();
    runZipLoop();
  }

  // Si se recarga la página con un ZIP en marcha, se reanuda donde se quedó
  async function resumeZipJob() {
    let id = null;
    try { id = localStorage.getItem(ZIP_LS); } catch (_) { id = null; }
    if (!id || zipJob) return;
    try {
      const r = await fetch(zipUrl('drive/zip-job/status', id), { credentials: 'include' });
      const st = await parseJsonResponse(r);
      zipJob = st;
      renderZipDock();
      if (st.phase === 'scan' || st.phase === 'download') runZipLoop();
      else if (st.phase === 'error') runZipLoop();
    } catch (_) {
      try { localStorage.removeItem(ZIP_LS); } catch (__) { /* sin almacenamiento */ }
    }
  }

  // Un archivo suelto lo descarga el propio navegador a disco (sin cargarlo en memoria ni bloquear la pantalla)
  async function downloadSingle(file) {
    try {
      const m = await fetch('api/index.php?path=' + encodeURIComponent('drive/meta') + '&id=' + encodeURIComponent(file.id), { credentials: 'include' });
      await parseJsonResponse(m);
    } catch (e) {
      toast(t('app.could_not_download') + e.message, 'error');
      return;
    }
    const a = document.createElement('a');
    a.href = 'api/index.php?path=' + encodeURIComponent('drive/content') + '&id=' + encodeURIComponent(file.id) + '&download=1';
    a.download = file.name || 'file';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(t('app.download_started_2') + (file.name || ''));
  }

  async function driveDownloadSelected() {
    const ids = [...state.selectedFiles];
    if (!ids.length) return toast(t('files.selectOne'), 'error');
    const items = ids.map(id => state.driveFiles.find(f => f.id === id)).filter(Boolean);
    if (!items.length) return;
    const folders = items.filter(f => f.type === 'folder');
    const filesOnly = items.filter(f => f.type !== 'folder');
    if (folders.length === 0 && filesOnly.length === 1) { await downloadSingle(filesOnly[0]); return; }
    if (folders.length === 1 && filesOnly.length === 0) { await startZip({ folderId: folders[0].id }); return; }
    await startZip({ ids: items.map(f => f.id) });
  }

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
  }


  const DEFAULT_SHORTCUTS = {
    home: 'h', groups: 'g', files: 'f', stats: 'i',
    search: 'k', settings: 's', edit: 'e', upload: 'u', download: 'd',
    selectAll: 'a', undo: 'z', refresh: 'r'
  };

  function getShortcuts() {
    return { ...DEFAULT_SHORTCUTS, ...(state.config.shortcuts || {}) };
  }

  function shortcutLabel(mod, key) {
    return (mod ? 'Ctrl+' : '') + String(key || '').toUpperCase();
  }

  function bindKeyboardShortcuts() {
    if (window.__lpKeysBound) return;
    window.__lpKeysBound = true;
    document.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const sc = getShortcuts();
      const k = (e.key || '').toLowerCase();

      if (mod && k === (sc.search || 'k')) {
        e.preventDefault();
        const gs = document.getElementById('globalSearch');
        if (gs) { gs.focus(); (gs as HTMLInputElement).select(); }
        return;
      }
      if (mod && k === (sc.settings || 's')) {
        e.preventDefault();
        openSettings();
        return;
      }
      if (mod && k === (sc.edit || 'e')) {
        e.preventDefault();
        if (state.currentView !== 'home') return;
        state.editMode = !state.editMode;
        updateEditUI();
        renderCategoryTabs();
        renderCategories();
        return;
      }
      if (mod && k === 'n' && state.editMode) {
        e.preventDefault();
        createSectionPrompt();
        return;
      }
      if (mod && k === (sc.upload || 'u')) {
        e.preventDefault();
        switchView('files');
        document.getElementById('fileInput')?.click();
        return;
      }
      if (mod && k === (sc.download || 'd')) {
        e.preventDefault();
        if (state.selectedFiles.size) driveDownloadSelected();
        return;
      }
      if (mod && k === (sc.selectAll || 'a') && state.currentView === 'files') {
        e.preventDefault();
        (state.driveFiles || []).forEach(f => state.selectedFiles.add(f.id));
        document.querySelectorAll('#filesBody tr[data-id]').forEach(r => r.classList.add('selected'));
        updateSelectionBar();
        return;
      }
      if (mod && k === (sc.undo || 'z')) {
        e.preventDefault();
        const last = state.undoStack.pop();
        if (!last) { toast(t('toast.nothingUndo')); return; }
        if (last.type === 'link') {
          if (!state.links[last.cat]) state.links[last.cat] = [];
          state.links[last.cat].splice(last.idx, 0, last.item);
          scheduleSave({ key: 'links', data: state.links });
          renderCategories();
          renderSidebar();
          toast(t('links.restored'));
        }
        return;
      }
      if (mod && k === (sc.refresh || 'r') && state.currentView === 'files') {
        e.preventDefault();
        loadDriveFolder(state.driveFolderId || 'root', { force: true });
        toast(t('files.refreshing'));
        return;
      }
      if (e.key === '?' || (mod && e.key === '/')) {
        e.preventDefault();
        openSettings('atajos');
        return;
      }
      if (e.key === 'Delete' && state.currentView === 'files' && state.selectedFiles.size) {
        e.preventDefault();
        driveDeleteSelected();
        return;
      }
      if (e.key === 'Backspace' && state.currentView === 'files') {
        if (state.driveStack && state.driveStack.length > 1) {
          e.preventDefault();
          state.driveStack = state.driveStack.slice(0, -1);
          loadDriveFolder(state.driveStack[state.driveStack.length - 1].id);
        }
        return;
      }
      if (e.key === 'Enter' && state.currentView === 'files' && state.selectedFiles.size === 1) {
        const id = [...state.selectedFiles][0];
        const file = state.driveFiles.find(f => f.id === id);
        if (file) { e.preventDefault(); openDriveItem(file); }
        return;
      }
      if (!mod && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && state.currentView === 'home') {
        const cards = [...document.querySelectorAll('#categoriesContainer .category-block.active .card:not(.add-card)')];
        if (cards.length) {
          const i = cards.indexOf(document.activeElement as HTMLElement);
          let next = e.key === 'ArrowRight' ? (i < 0 ? 0 : i + 1) : (i < 0 ? cards.length - 1 : i - 1);
          if (next >= cards.length) next = 0;
          if (next < 0) next = cards.length - 1;
          cards[next].focus();
          e.preventDefault();
          return;
        }
      }
      if (!mod && e.key === 'Enter' && state.currentView === 'home') {
        const card = document.activeElement?.closest?.('.card:not(.add-card)');
        if (card && !state.editMode) {
          const link = (state.links[card.dataset.cat] || [])[+card.dataset.idx];
          if (link) { e.preventDefault(); openLink(link); return; }
        }
      }
      if (!mod && e.key >= '1' && e.key <= '9') {
        if (state.currentView === 'calculator' || state.currentView === 'clock' || state.currentView === 'ai') return;
        const sections = getVisibleSections();
        const idx = parseInt(e.key, 10) - 1;
        if (sections[idx]) {
          e.preventDefault();
          switchView('home');
          state.currentCategory = sections[idx].id;
          renderCategoryTabs();
          renderCategories();
        }
        return;
      }
      if (!mod && !e.repeat && e.key.length === 1) {
        if (k === (sc.home || 'h')) { switchView('home'); return; }
        if (k === (sc.groups || 'g')) { switchView('groups'); return; }
        if (k === (sc.files || 'f')) { switchView('files'); return; }
        if (k === (sc.stats || 'i')) { switchView('stats'); return; }
      }
    });
  }


  function bindEvents() {
    const on = (id, event, handler) => {
      const el = document.getElementById(id);
      if (el) el[event] = handler;
      return el;
    };

    // Nav
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.onclick = () => switchView(btn.dataset.view);
    });

    // Sidebar hide / reopen
    const sb = document.getElementById('sidebar');
    const reopenBtn = document.getElementById('sidebarReopen');
    const hideSidebar = () => {
      if (!sb) return;
      sb.classList.add('hidden-sidebar');
      sb.classList.remove('open', 'collapsed');
      document.body.classList.add('sidebar-is-hidden');
      if (reopenBtn) reopenBtn.hidden = false;
    };
    const showSidebar = () => {
      if (!sb) return;
      sb.classList.remove('hidden-sidebar');
      document.body.classList.remove('sidebar-is-hidden');
      if (reopenBtn) reopenBtn.hidden = true;
      if (window.innerWidth <= 900) sb.classList.add('open');
    };
    on('sidebarToggle', 'onclick', () => {
      if (window.innerWidth <= 900) return hideSidebar();
      const c = sb.classList.toggle('collapsed');
      try { localStorage.lpRail = c ? '1' : '0'; } catch (_) { /* sin almacenamiento */ }
    });
    if (reopenBtn) reopenBtn.onclick = () => showSidebar();

    document.querySelectorAll('.section-toggle').forEach(btn => {
      btn.onclick = () => {
        const sec = btn.closest('.sidebar-section');
        if (!sec) return;
        const wrap = sec.querySelector('.sidebar-list-wrap');
        const willCollapse = !sec.classList.contains('collapsed');
        if (willCollapse && wrap) {
          wrap.style.maxHeight = wrap.scrollHeight + 'px';
          wrap.offsetHeight;
          sec.classList.add('collapsed');
          btn.setAttribute('aria-expanded', 'false');
          requestAnimationFrame(() => {
            wrap.style.maxHeight = '0px';
            wrap.style.opacity = '0';
          });
        } else if (wrap) {
          sec.classList.remove('collapsed');
          btn.setAttribute('aria-expanded', 'true');
          wrap.style.opacity = '0';
          wrap.style.maxHeight = '0px';
          wrap.offsetHeight;
          const target = Math.max(wrap.scrollHeight, 120);
          wrap.style.maxHeight = target + 'px';
          wrap.style.opacity = '1';
          const onEnd = (e) => {
            if (e.propertyName !== 'max-height') return;
            wrap.removeEventListener('transitionend', onEnd);
            if (!sec.classList.contains('collapsed')) wrap.style.maxHeight = '2000px';
            fillMostUsed();
          };
          wrap.addEventListener('transitionend', onEnd);
        } else {
          sec.classList.toggle('collapsed');
        }
        setTimeout(fillMostUsed, 380);
      };
    });
    setupMostUsedObserver();

    on('settingsBtn', 'onclick', () => openSettings());
    const legacyTheme = document.getElementById('themeToggle');
    if (legacyTheme) {
      legacyTheme.onclick = () => {
        const next = document.body.classList.contains('theme-dark') ? 'light' : 'dark';
        applyTheme(next);
      };
    }

    on('editModeBtn', 'onclick', () => {
      if (state.currentView !== 'home') return;
      state.editMode = !state.editMode;
      updateEditUI();
      renderCategoryTabs();
      renderCategories();
      toast(state.editMode ? t('edit.on') : t('edit.off'));
    });

    // Delegado: los modos que se añaden después (p. ej. «Chat rápido», de ext.js) funcionan igual que Web, Imágenes y Vídeo
    const modesBar = document.querySelector('.search-modes');
    if (modesBar) modesBar.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.mode-btn');
      if (!btn) return;
      modesBar.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.searchMode = btn.dataset.mode;
      const sq = document.getElementById('searchQuery');
      if (sq) (sq as HTMLInputElement).placeholder = t('search.searchingIn', btn.textContent);
      document.dispatchEvent(new CustomEvent('lp:search-mode', { detail: btn.dataset.mode }));
    });
    on('searchBtn', 'onclick', () => {
      const sq = document.getElementById('searchQuery');
      if (sq) handleSearch((sq as HTMLInputElement).value);
    });
    const searchQuery = document.getElementById('searchQuery');
    if (searchQuery) {
      searchQuery.setAttribute('role', 'combobox');
      searchQuery.setAttribute('aria-autocomplete', 'list');
      searchQuery.setAttribute('aria-controls', 'autocomplete');
      searchQuery.setAttribute('aria-expanded', 'false');
      searchQuery.setAttribute('autocomplete', 'off');
      const box = sugBox();
      if (box) {
        box.setAttribute('role', 'listbox');
        box.addEventListener('mousedown', (e) => e.preventDefault()); // no pierde el foco del input
        box.addEventListener('click', (e) => {
          const row = (e.target as HTMLElement).closest('.suggestion');
          if (row) sugChoose(+row.dataset.i);
        });
      }
      searchQuery.onkeydown = e => {
        const open = sug.items.length > 0 && sugBox() && sugBox().classList.contains('show');
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!open) return;
          e.preventDefault();
          const n = sug.items.length;
          sug.active = e.key === 'ArrowDown' ? (sug.active + 1) % n : (sug.active <= 0 ? n - 1 : sug.active - 1);
          sugRender();
        } else if (e.key === 'Escape') {
          if (open) { e.preventDefault(); sugHide(); }
        } else if (e.key === 'Enter') {
          if (open && sug.active >= 0) { e.preventDefault(); sugChoose(sug.active); }
          else handleSearch((e.target as HTMLInputElement).value);
        }
      };
      searchQuery.oninput = e => sugUpdate((e.target as HTMLInputElement).value);
      searchQuery.onfocus = () => { if ((searchQuery as HTMLInputElement).value.trim() && !sug.items.length) sugUpdate((searchQuery as HTMLInputElement).value); };
    }
    document.addEventListener('click', e => {
      if (!(e.target as HTMLElement).closest('.search-box')) sugHide();
    });

    const gs = document.getElementById('globalSearch');
    if (gs && gs.parentElement) {
      const resultsBox = document.createElement('div');
      resultsBox.className = 'global-results';
      gs.parentElement.appendChild(resultsBox);
      gs.oninput = () => {
        const res = globalSearch((gs as HTMLInputElement).value);
        if (!res.length) { resultsBox.classList.remove('show'); return; }
        resultsBox.innerHTML = res.map(r => `
          <button class="result-item" data-type="${escapeAttr(r.type)}" data-id="${escapeAttr(r.id || '')}" data-url="${escapeAttr(r.url || '')}">
            ${r.url ? `<img src="${faviconAttr(r.url, r.img)}" alt="">` : '<span class="material-symbols-outlined">folder</span>'}
            <span>${escapeHtml(r.name)}</span>
            <span class="result-type">${t('search.type.' + r.type)}</span>
          </button>
        `).join('');
        resultsBox.classList.add('show');
        resultsBox.querySelectorAll('.result-item').forEach(btn => {
          btn.onclick = () => {
            const type = btn.dataset.type;
            if (type === 'enlace' && btn.dataset.url) {
              openLink({ url: btn.dataset.url, name: btn.querySelector('span').textContent });
            } else if (type === 'grupo') {
              switchView('groups');
              const g = state.groups.find(x => x.id === btn.dataset.id);
              if (g) setTimeout(() => openGroupModal(g), 200);
            } else if (type === 'archivo') {
              switchView('files');
              const file = (state.driveFiles || []).find(f => f.id === btn.dataset.id);
              if (file) setTimeout(() => openDriveItem(file), 300);
            }
            resultsBox.classList.remove('show');
            (gs as HTMLInputElement).value = '';
          };
        });
      };
      document.addEventListener('click', e => {
        if (!(e.target as HTMLElement).closest('.search-global')) resultsBox.classList.remove('show');
      });
      document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
          e.preventDefault();
          gs.focus();
        }
        if (e.key === 'Escape') {
          hideModal();
          resultsBox.classList.remove('show');
        }
      });
    } else {
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          hideModal();
          document.getElementById('groupOpenOnboard')?.remove();
        }
      });
    }

    on('createGroupBtn', 'onclick', () => openGroupModal());

    // «Subir» abre un menú propio (archivo / carpeta) en lugar del selector predeterminado
    let upMenu = null;
    const closeUpMenu = () => { if (upMenu) { upMenu.remove(); upMenu = null; const b = document.getElementById('uploadBtn'); if (b) b.setAttribute('aria-expanded', 'false'); } };
    function openUpMenu(anchor) {
      if (upMenu) { closeUpMenu(); return; }
      upMenu = document.createElement('div');
      upMenu.className = 'up-menu'; upMenu.setAttribute('role', 'menu');
      const item = (icon, label, fn) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'up-menu-item'; b.setAttribute('role', 'menuitem');
        b.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">' + icon + '</span><span></span>';
        b.lastChild.textContent = label;
        b.onclick = () => { closeUpMenu(); fn(); };
        return b;
      };
      upMenu.append(
        item('upload_file', t('files.uploadFile'), () => document.getElementById('fileInput')?.click()),
        item('drive_folder_upload', t('files.uploadFolder'), () => document.getElementById('folderInput')?.click()));
      document.body.append(upMenu);
      const r = anchor.getBoundingClientRect();
      const w = upMenu.offsetWidth;
      upMenu.style.top = Math.min(r.bottom + 6, window.innerHeight - upMenu.offsetHeight - 8) + 'px';
      upMenu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
      const ub = document.getElementById('uploadBtn'); if (ub) ub.setAttribute('aria-expanded', 'true');
      upMenu.querySelector('.up-menu-item').focus();
    }
    document.addEventListener('mousedown', (e) => { if (upMenu && !upMenu.contains(e.target) && !(e.target as HTMLElement).closest('#uploadBtn, #dropZone')) closeUpMenu(); });
    document.addEventListener('keydown', (e) => {
      if (!upMenu) return;
      if (e.key === 'Escape') { closeUpMenu(); document.getElementById('uploadBtn')?.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = Array.from(upMenu.querySelectorAll('.up-menu-item')); const i = items.indexOf(document.activeElement);
        (items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length] as any).focus();
      }
    });
    window.addEventListener('resize', closeUpMenu);
    on('uploadBtn', 'onclick', (e) => openUpMenu(e.currentTarget));
    on('fileInput', 'onchange', e => handleFiles(e.target.files));
    on('folderInput', 'onchange', e => handleFiles(e.target.files, true));
    on('filesSearch', 'oninput', () => renderFilesFromDrive());
    on('filesSort', 'onchange', () => renderFilesFromDrive());
    on('newFolderBtn', 'onclick', () => openNewFolderModal());

    // La zona «Arrastra archivos aquí» es solo un botón/indicación: el resaltado y el drop los gestiona #view-files (un único recuadro)
    const drop = document.getElementById('dropZone');
    if (drop) drop.onclick = (e) => openUpMenu(drop);

    const selClear = document.getElementById('selClearBtn');
    const selRename = document.getElementById('selRenameBtn');
    const selDelete = document.getElementById('selDeleteBtn');
    if (selClear) selClear.onclick = () => {
      state.selectedFiles.clear();
      state.lastSelectedId = null;
      renderFiles();
    };
    const selStar = document.getElementById('selStarBtn');
    if (selStar) selStar.onclick = () => { const ids = [...state.selectedFiles]; return callDrive('setStarred', [ids, !(ids.length && ids.every((id) => (state.driveFiles.find((x) => x.id === id) || {}).starred))]); };
    const selDownload = document.getElementById('selDownloadBtn');
    if (selDownload) selDownload.onclick = () => driveDownloadSelected();
    const selItems = () => Array.from(state.selectedFiles).map(id => state.driveFiles.find(x => x.id === id)).filter(Boolean);
    const selConvert = document.getElementById('selConvertBtn');
    const selCompress = document.getElementById('selCompressBtn');
    if (selConvert) selConvert.onclick = () => { ensureConvert(); window.LPConvert.openForSelection('convert', selItems()); };
    if (selCompress) selCompress.onclick = () => { ensureConvert(); window.LPConvert.openForSelection('compress', selItems()); };
    if (selRename) selRename.onclick = () => driveRenameSelected();
    if (selDelete) selDelete.onclick = () => driveDeleteSelected();
    const selOpen = document.getElementById('selOpenBtn');
    if (selOpen) selOpen.onclick = () => {
      if (state.selectedFiles.size !== 1) return toast(t('files.selectSingleOpen'), 'error');
      const id = [...state.selectedFiles][0];
      const file = state.driveFiles.find(f => f.id === id);
      if (file) openDriveItem(file);
    };
    const selAll = document.getElementById('selSelectAllBtn');
    if (selAll) selAll.onclick = () => {
      (state.driveFiles || []).forEach(f => state.selectedFiles.add(f.id));
      document.querySelectorAll('#filesBody tr[data-id]').forEach(r => r.classList.add('selected'));
      updateSelectionBar();
    };
    on('refreshDriveBtn', 'onclick', () => loadDriveFolder(state.driveFolderId || 'root', { force: true }));

    const filesView = document.getElementById('view-files');
    if (filesView) {
      const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0);
      filesView.addEventListener('dragover', (e) => {
        if (state.currentView !== 'files' || !hasFiles(e)) return;
        e.preventDefault();
        document.getElementById('dropZone')?.classList.add('dragover'); // se ilumina solo el recuadro de puntos
      });
      filesView.addEventListener('dragleave', (e) => { if (!filesView.contains(e.relatedTarget as Node)) document.getElementById('dropZone')?.classList.remove('dragover'); });
      filesView.addEventListener('drop', (e) => {
        document.getElementById('dropZone')?.classList.remove('dragover');
        if (state.currentView !== 'files' || !hasFiles(e)) return;
        e.preventDefault();
        handleDrop(e.dataTransfer); // una sola vez (antes el drop llegaba también desde #dropZone y subía los archivos dos veces)
      });
    }

    on('modalClose', 'onclick', hideModal);
    const overlay = document.getElementById('modalOverlay');
    if (overlay) {
      overlay.onclick = e => {
        if ((e.target as HTMLElement).id === 'modalOverlay') hideModal();
      };
    }

    setInterval(() => {
      const clock = document.getElementById('clock');
      if (clock) {
        clock.textContent = new Date().toLocaleTimeString(dateLocale(), {
          hour: '2-digit', minute: '2-digit'
        });
      }
    }, 1000);

    bindKeyboardShortcuts();

    const setNet = () => {
      let el = document.getElementById('netStatus');
      if (!el) {
        el = document.createElement('div');
        el.id = 'netStatus';
        el.className = 'net-status';
        document.querySelector('.topbar-actions')?.prepend(el);
      }
      if (navigator.onLine) {
        el.hidden = true;
        el.textContent = '';
      } else {
        el.hidden = false;
        el.textContent = t('net.offline');
      }
    };
    window.addEventListener('online', setNet);
    window.addEventListener('offline', setNet);
    setNet();

    setInterval(async () => {
      try {
        const me = await api.get('me');
        if (!me.authenticated) {
          toast(t('auth.expired'), 'error');
          setTimeout(() => { window.location.href = 'api/auth/login.php'; }, 1500);
        }
      } catch (_) {}
    }, 5 * 60 * 1000);
  }

  // Boot: primero se cargan los textos (i18n/*.json) y después se arranca la app
  I18N.ready.then(() => { bindEvents(); loadAll(); });

  // Puente para los módulos del Bloque F (appearance.js, palette.js, pwa.js): solo lo que necesitan, sin exponer el estado entero por accidente.
  let notesBridge = null;
  async function bridgeOpenNotes(opts) {
    opts = opts || {};
    if (!notesBridge) {
      if (!window.LPNotesFactory) await lazyScript('home/notes-tasks');
      notesBridge = window.LPNotesFactory({
        dateLocale, escapeAttr, escapeHtml, hideModal, onModalClose: (fn) => { modalCloseHook = fn; }, safeHttpUrl, scheduleSave, showModal, state, t, toast, uid,
        onChange: () => { if (panelMod) panelMod.render(); },
      });
    }
    notesBridge.openModal({ noteId: opts.noteId, taskId: opts.taskId });
    if (opts.create === 'note') setTimeout(() => { const b = document.querySelector('.nt-bar .primary-btn'); if (b) b.click(); }, 60);
    if (opts.create === 'task') setTimeout(() => { const i = document.getElementById('ntTaskTitle'); if (i) i.focus(); }, 60);
  }
  const lpHost = {
    state, api, t, toast, switchView, openSettings, openLink, showModal, hideModal, escapeAttr, viewAllowed, applyTheme,
    onModalClose: (fn) => { modalCloseHook = fn; },
    saveConfig: () => scheduleSave({ key: 'config', data: state.config }),
    renderHome: () => { renderCategoryTabs(); renderCategories(); updateEditUI(); },
    openGroup: (id) => { switchView('groups'); const g = state.groups.find((x) => x.id === id); if (g) setTimeout(() => openGroupModal(g), 200); },
    openFile: (f) => { switchView('files'); setTimeout(() => openDriveItem(f), 300); },
    openNotes: bridgeOpenNotes,
  };

  window.LPApp = {
    host: lpHost,
    /** Tarjeta de confirmación dentro del chat (encima del cuadro de escritura). */
    aiCard(text, yes, no, ms) {
      const host = document.querySelector('#view-ai.active .ai-composer-wrap');
      if (!host || document.querySelector('.voice-overlay')) return Promise.resolve(ms ? false : window.confirm(text));
      return new Promise((resolve) => {
        const card = document.createElement('div');
        card.className = 'ai-confirm';
        card.setAttribute('role', 'alertdialog');
        const p = document.createElement('p');
        p.textContent = text;
        card.appendChild(p);
        const stop = host.querySelector('.ai-send');
        const done = (v) => { if (stop) stop.removeEventListener('click', cancel); card.remove(); resolve(v); };
        const cancel = () => done(false);
        [[yes, true], [no, false]].forEach(([label, v]) => {
          if (!label) return;
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = label; b.className = v ? 'primary-btn' : 'secondary-btn';
          b.onclick = () => done(v);
          card.appendChild(b);
        });
        if (stop && !ms) stop.addEventListener('click', cancel);
        if (ms) setTimeout(cancel, ms);
        host.prepend(card);
      });
    },
    /** Tareas, grupos y planificador para la IA. Todo cambio se confirma en el chat. */
    async appTool(name, a) {
      const ok = (output) => ({ ok: true, output });
      const fail = (output) => ({ ok: false, output: 'Error: ' + output });
      const ask = (es, en) => this.aiCard(lt('La IA quiere ' + es, 'The AI wants to ' + en), lt('Aceptar', 'Accept'), lt('Cancelar', 'Cancel'));
      const id = 'a' + Date.now().toString(36);
      if (name === 'tasks') {
        const tasks = state.tasks || [];
        if (a.action === 'list') return ok(tasks.map((t) => t.id + ' | ' + (t.done ? 'hecha' : 'pendiente') + ' | ' + t.title + (t.due ? ' | ' + t.due : '')).join('\n') || 'No tasks.');
        const task = tasks.find((t) => t.id === a.id);
        if (a.action === 'add' && a.title) {
          if (!(await ask('crear la tarea «' + a.title + '»', 'create the task “' + a.title + '”'))) return ok('user declined');
          state.tasks = [...tasks, { id, title: String(a.title).slice(0, 200), done: false, due: /^\d{4}-\d\d-\d\d$/.test(a.due) ? a.due : '', priority: a.priority === 'high' ? 'high' : 'normal', order: Date.now(), doneAt: 0 }];
        } else if (a.action === 'done' && task) {
          if (!(await ask('marcar como hecha «' + task.title + '»', 'mark “' + task.title + '” as done'))) return ok('user declined');
          task.done = true; task.doneAt = Date.now();
        } else return fail('use list, add (title) or done (id).');
        scheduleSave({ key: 'tasks', data: state.tasks });
      } else if (name === 'groups') {
        const groups = state.groups || [];
        if (a.action === 'list') return ok(groups.map((g) => g.name + ': ' + (g.links || []).map((l) => l.url).join(', ')).join('\n').slice(0, 30000) || 'No groups.');
        const links = (a.links || []).filter((l) => l && /^https?:\/\//i.test(l.url)).map((l, i) => ({ id: id + i, name: String(l.name || l.url), url: l.url, img: '' }));
        if (a.action !== 'add' || !a.name || !links.length) return fail('use list, or add with name and links [{name,url}].');
        if (!(await ask('crear el grupo «' + a.name + '» con ' + links.map((l) => l.url).join(', '), 'create the group “' + a.name + '” with ' + links.map((l) => l.url).join(', ')))) return ok('user declined');
        (state.groups = groups).push({ id, name: String(a.name), description: '', icon: 'tab_group', links, created: Date.now() });
        scheduleSave({ key: 'groups', data: state.groups });
      } else {
        if (!window.LPPlannerEngine) await lazyScript('tools/planner-engine');
        const E = window.LPPlannerEngine;
        const plan = E.sanitize(await api.get('planner'));
        const date = E.isIso(a.date) ? a.date : E.todayIso();
        const day = E.resolveDay(plan, date);
        if (a.action === 'list') {
          const from = new Date(date + 'T12:00:00');
          return ok(Array.from({ length: 7 }, (_, i) => { const d = E.todayIso(new Date(+from + i * 864e5)); return d + ': ' + (E.resolveDay(plan, d).blocks.map((b) => b.start + ' ' + (b.title || b.type)).join(', ') || '—'); }).join('\n'));
        }
        if (a.action === 'day') return ok(date + '\n' + (day.blocks.map((b) => b.start + ' ' + (b.title || b.type)).join('\n') || 'Nothing planned.'));
        if (a.action !== 'add' || !a.title || !E.validTime(a.start)) return fail('use list, day, or add with title, start "HH:MM" and optional date, end, remind.');
        if (!(await ask('añadir «' + a.title + '» el ' + date + ' a las ' + a.start, 'add “' + a.title + '” on ' + date + ' at ' + a.start))) return ok('user declined');
        const block = { id, type: 'action', title: a.title, start: a.start, end: a.end, remind: Array.isArray(a.remind) ? a.remind : [0] };
        plan.exceptions = plan.exceptions.filter((e) => !(e.scope === 'day' && e.key === date));
        plan.exceptions.push({ id, scope: 'day', key: date, label: (day.exception && day.exception.label) || '', off: false, blocks: [...day.blocks, block] });
        await api.post('planner', E.sanitize(plan));
      }
      renderAll();
      if (notesBridge && notesBridge.refresh) notesBridge.refresh();
      return ok('Done.');
    },
    async linksTool(a) {
      const secs = state.sections || [];
      const all = secs.flatMap((s) => (state.links[s.id] || []).map((l) => ({ s, l })));
      if (a.action === 'list') return { ok: true, output: 'Sections: ' + secs.map((s) => s.name).join(', ') + '\n' + all.map((x) => x.l.id + ' | ' + x.s.name + ' | ' + x.l.name + ' | ' + x.l.url).join('\n').slice(0, 30000) };
      const found = all.find((x) => x.l.id === a.id);
      const sec = secs.find((s) => String(s.name).toLowerCase() === String(a.section || '').toLowerCase()) || secs[0];
      if (!['add', 'update', 'delete'].includes(a.action)) return { ok: false, output: 'Error: unknown action.' };
      if (a.action !== 'add' && !found) return { ok: false, output: 'Error: no shortcut with that id. Use list first.' };
      if (a.url && !/^https?:\/\//i.test(a.url)) return { ok: false, output: 'Error: url must start with http(s)://' };
      if (a.action === 'add' && (!sec || !a.name || !a.url)) return { ok: false, output: 'Error: a section, name and url are required.' };
      const name = a.action === 'add' ? a.name : found.l.name;
      const next = a.action === 'update' ? ' (' + (a.url || found.l.url) + ')' : '';
      // [verbo en la pregunta, verbo en el aviso posterior]
      const verb = { add: lt(['Añadir', 'Añadió'], ['Add', 'Added']), delete: lt(['Borrar', 'Borró'], ['Delete', 'Deleted']), update: lt(['Cambiar', 'Cambió'], ['Change', 'Changed']) }[a.action];
      const detail = ' «' + name + '»' + (a.action === 'add' ? ' (' + a.url + ') ' + lt('en ', 'to ') + sec.name : next);
      if (!(await this.aiCard(lt('La IA quiere modificar tus enlaces. ', 'The AI wants to edit your shortcuts. ') + verb[0] + detail, lt('Aceptar', 'Accept'), lt('Cancelar', 'Cancel')))) return { ok: false, output: 'user declined' };
      const before = JSON.stringify(state.links);
      if (a.action === 'add') (state.links[sec.id] = state.links[sec.id] || []).push({ id: 'l' + Date.now().toString(36), name: String(a.name), url: a.url, img: '' });
      else if (a.action === 'delete') state.links[found.s.id] = state.links[found.s.id].filter((l) => l !== found.l);
      else Object.assign(found.l, a.name ? { name: String(a.name) } : {}, a.url ? { url: a.url } : {});
      scheduleSave({ key: 'links', data: state.links });
      renderAll();
      const past = verb[1] + detail;
      this.aiCard(past, lt('Deshacer', 'Undo'), '', 10000).then((undo) => {
        if (!undo) return;
        state.links = JSON.parse(before);
        scheduleSave({ key: 'links', data: state.links });
        renderAll();
      });
      return { ok: true, output: 'Done: ' + past };
    },
    panelSnapshot() {
      try {
        const sections = (Array.isArray(state.sections) ? state.sections : []).map((s) => ({
          id: s.id,
          name: s.name,
          links: (state.links && state.links[s.id] ? state.links[s.id] : []).slice(0, 40).map((l) => ({
            id: l.id, name: l.name, url: l.url, img: l.img || ''
          }))
        }));
        const linkNames = [];
        const linkUrls = [];
        sections.forEach((s) => (s.links || []).forEach((l) => {
          if (l.name) linkNames.push(String(l.name).toLowerCase());
          if (l.url) linkUrls.push(String(l.url).toLowerCase());
        }));
        const groups = (Array.isArray(state.groups) ? state.groups : []).slice(0, 20).map((g) => ({
          id: g.id,
          name: g.name,
          urls: (g.links || g.urls || []).slice(0, 20).map((x) => (typeof x === 'string' ? x : (x && x.url) || '')).filter(Boolean)
        }));
        const usage = Object.entries(state.usage || {}).slice(0, 50).map(([k, v]) => ({
          url: k,
          name: (v && (v as any).name) || '',
          count: (v && (v as any).count) || 0
        })).sort((a, b) => b.count - a.count);
        const history = (state.history || []).slice(0, 40).map((h) => ({
          name: h && h.name || '',
          url: h && h.url || '',
          ts: h && h.timestamp || 0
        }));
        const searches = (Array.isArray(state.searches) ? state.searches : []).slice(0, 500).map((s) => ({
          q: typeof s === 'string' ? s : (s && s.q) || '',
          ts: typeof s === 'object' && s ? (s.ts || 0) : 0
        })).filter((s) => s.q);
        // Conteos de búsquedas por término normalizado
        const searchCounts = {};
        searches.forEach((s) => {
          const k = String(s.q).trim().toLowerCase();
          if (!k) return;
          searchCounts[k] = (searchCounts[k] || 0) + 1;
        });
        const topSearches = Object.entries(searchCounts).map(([q, count]) => ({ q, count })).sort((a, b) => (b.count as any) - (a.count as any)).slice(0, 20);
        const missingFromShortcuts = topSearches.filter((s) => {
          const q = s.q;
          if (linkNames.some((n) => n.includes(q) || q.includes(n))) return false;
          if (linkUrls.some((u) => u.includes(q.replace(/\s+/g, '')))) return false;
          return (s.count as any) >= 1;
        });
        return {
          sections: sections,
          groups: groups,
          usage: usage,
          history: history,
          searches: searches,
          topSearches: topSearches,
          missingFromShortcuts: missingFromShortcuts,
          language: appLang()
        };
      } catch (e) {
        return { sections: [], groups: [], usage: [], history: [], searches: [], topSearches: [], missingFromShortcuts: [], language: 'es', error: String(e && e.message || e) };
      }
    },
    openAiSuggestions: openAiSuggestions,
    async applyInsight(type, payload) {
      const p = payload || {};
      const t = String(type || '').toLowerCase();
      // "stale": el elemento ya no existe (p. ej. el usuario lo borró) → el cambio se da por resuelto
      const stale = (msg) => { const e = new Error(msg); (e as any).stale = true; return e; };
      const urlKey = (u) => String(u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
      let linksChanged = false;
      let groupsChanged = false;

      if (t === 'add_link') {
        const name = String(p.name || '').trim();
        const url = safeHttpUrl(String(p.url || '').trim());
        if (!name || !url) throw new Error('name/url required');
        const want = urlKey(url);
        const exists = Object.keys(state.links || {}).some((sid) => (state.links[sid] || []).some((l) => urlKey(l.url) === want));
        if (!exists) {
          const wantSec = String(p.section || '').toLowerCase();
          const hit = state.sections.find((s) => String(s.id).toLowerCase() === wantSec || String(s.name || '').toLowerCase() === wantSec);
          const secId = hit ? hit.id : ((state.sections[0] && state.sections[0].id) || 'busqueda');
          if (!state.links[secId]) state.links[secId] = [];
          state.links[secId].push({
            id: uid(),
            name: name,
            url: url,
            img: safeImgSrc(p.img || '') || favicon(url, ''),
            added: Date.now()
          });
          linksChanged = true;
        }
      } else if (t === 'update_link_img') {
        const ref = findLinkRef(p);
        if (!ref) throw stale('link not found');
        // Icono actual del producto/sitio; si coincide con el que ya tiene, se usa el propuesto por el servidor
        let img = favicon(ref.link.url, '');
        if (img === ref.link.img) img = safeImgSrc(p.img || '') || img;
        ref.link.img = img;
        (state.pinned || []).forEach((pn) => { if (pn.url === ref.link.url) pn.img = img; });
        scheduleSave({ key: 'pinned', data: state.pinned });
        linksChanged = true;
      } else if (t === 'remove_link') {
        const ref = findLinkRef(p);
        if (!ref) throw stale('link not found');
        state.links[ref.sid].splice(ref.idx, 1);
        linksChanged = true;
      } else if (t === 'add_to_group') {
        const gk = String(p.group || '');
        const g = state.groups.find((x) => x.id === gk)
          || state.groups.find((x) => String(x.name || '').toLowerCase() === String(p.groupName || p.group || '').toLowerCase());
        if (!g) throw stale('group not found');
        const name = String(p.name || '').trim();
        const url = safeHttpUrl(String(p.url || '').trim());
        if (!name || !url) throw new Error('name/url required');
        if (!Array.isArray(g.links)) g.links = [];
        if (!g.links.some((l) => urlKey(l.url) === urlKey(url))) {
          g.links.push({ id: uid(), name: name, url: url, img: favicon(url, ''), added: Date.now() });
        }
        groupsChanged = true;
      } else if (t === 'update_link') {
        const ref = findLinkRef(p);
        if (!ref) throw stale('link not found');
        if (p.name) ref.link.name = String(p.name).slice(0, 120);
        if (p.url) { const u = safeHttpUrl(String(p.url)); if (u) ref.link.url = u; }
        if (p.section && p.section !== ref.sid && state.sections.some((x) => x.id === p.section)) {
          const [mv] = state.links[ref.sid].splice(ref.idx, 1);
          if (!state.links[p.section]) state.links[p.section] = [];
          state.links[p.section].push(mv);
        }
        linksChanged = true;
      } else if (t === 'add_group') {
        const name = String(p.name || '').trim() || I18N.t('common.group');
        if (state.groups.some((g) => String(g.name || '').toLowerCase() === name.toLowerCase())) throw stale('group exists');
        const list = (Array.isArray(p.links) ? p.links : []).map((l) => {
          const u = safeHttpUrl(String((l && l.url) || ''));
          return u ? { id: uid(), name: String(l.name || u).slice(0, 120), url: u, img: safeImgSrc(l.img || '') || favicon(u, ''), added: Date.now() } : null;
        }).filter(Boolean).slice(0, 20);
        state.groups.push({ id: uid(), name: name, description: '', icon: 'tab_group', links: list, created: Date.now() });
        groupsChanged = true;
      } else if (t === 'update_group') {
        const g = state.groups.find((x) => x.id === p.group)
          || state.groups.find((x) => String(x.name || '').toLowerCase() === String(p.groupName || '').toLowerCase());
        if (!g) throw stale('group not found');
        if (p.newName) g.name = String(p.newName).slice(0, 80);
        const drop = new Set((Array.isArray(p.removeUrls) ? p.removeUrls : []).map((u) => urlKey(u)));
        if (drop.size && Array.isArray(g.links)) g.links = g.links.filter((l) => !drop.has(urlKey(l.url)));
        groupsChanged = true;
      } else if (t === 'remove_group') {
        const i = state.groups.findIndex((x) => x.id === p.group);
        if (i < 0) throw stale('group not found');
        state.groups.splice(i, 1);
        groupsChanged = true;
      } else if (t === 'add_section') {
        const name = String(p.name || '').trim();
        if (!name) throw new Error('name required');
        const id = slugifySection(name);
        if (state.sections.some((x) => x.id === id) || state.links[id]) throw stale('section exists');
        const order = state.sections.length ? Math.max(...state.sections.map((x) => x.order ?? 0)) + 1 : 0;
        state.sections.push({ id, name, order });
        state.links[id] = [];
        (Array.isArray(p.linkIds) ? p.linkIds : []).forEach((lid) => {
          const ref = findLinkRef({ id: lid });
          if (ref) { const [mv] = state.links[ref.sid].splice(ref.idx, 1); state.links[id].push(mv); }
        });
        scheduleSave({ key: 'sections', data: state.sections });
        linksChanged = true;
      } else if (t === 'reorder_section_links') {
        const list = state.links[p.section];
        if (!Array.isArray(list)) throw stale('section not found');
        const pos = new Map((Array.isArray(p.order) ? p.order : []).map((id, i) => [id, i]));
        state.links[p.section] = list.map((l, i) => [l, i]).sort((a, b) => {
          const pa = pos.has(a[0].id) ? pos.get(a[0].id) : 1e6 + a[1];
          const pb = pos.has(b[0].id) ? pos.get(b[0].id) : 1e6 + b[1];
          return pa - pb;
        }).map((x) => x[0]);
        linksChanged = true;
      } else if (t === 'remove_section') {
        const si = state.sections.findIndex((x) => x.id === p.section);
        if (si < 0) throw stale('section not found');
        const moving = state.links[p.section] || [];
        let dest = p.moveTo;
        if (moving.length) {
          if (!dest || dest === p.section || !state.sections.some((x) => x.id === dest)) throw new Error('destination section missing');
          if (!state.links[dest]) state.links[dest] = [];
          moving.forEach((l) => state.links[dest].push(l));
        }
        delete state.links[p.section];
        state.sections.splice(si, 1);
        if (state.config.defaultSection === p.section) { state.config.defaultSection = ''; scheduleSave({ key: 'config', data: state.config }); }
        if (state.currentCategory === p.section) state.currentCategory = dest || (state.sections[0] && state.sections[0].id) || state.currentCategory;
        scheduleSave({ key: 'sections', data: state.sections });
        linksChanged = true;
      } else if (t === 'enable_tab') {
        if (!p.tab || !(p.tab in DEFAULT_TABS)) throw new Error('unknown tab');
        state.config.sidebarTabs = Object.assign({}, state.config.sidebarTabs || {}, { [p.tab]: true });
        scheduleSave({ key: 'config', data: state.config });
        try { applySidebarTabs(); } catch (_) {}
      } else if (t === 'rename_chat') {
        try {
          await api.post('ai/chat-meta', { id: p.id, title: String(p.title || '').slice(0, 120) });
        } catch (e) {
          if (/no encontrada|not found|404/i.test((e && e.message) || '')) throw stale('chat not found');
          throw e;
        }
        try { if (window.LPAI && typeof window.LPAI.applyTitle === 'function') window.LPAI.applyTitle(p.id, String(p.title || '')); } catch (_) {}
      } else {
        throw new Error('unsupported: ' + t);
      }
      if (linksChanged) scheduleSave({ key: 'links', data: state.links });
      if (groupsChanged) scheduleSave({ key: 'groups', data: state.groups });
      try { renderAll(); } catch (_) {}
      await flushSaves();
    }
  };

  // PWA: service worker mínimo (solo instalación y aviso sin conexión; no cachea nada)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW no registrado', e));
    });
  }

})();
