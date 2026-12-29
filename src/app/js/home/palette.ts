/**
 * Launchpad — Paleta de comandos (Bloque F4, Ctrl+K).
 *   window.LPPalette = { init, open, close, core }   (en Node: module.exports con el mismo contenido)
 *
 * Búsqueda unificada de atajos, grupos, archivos de la nube (carpetas ya cargadas), chats de IA, notas, tareas, eventos y acciones.
 * Prefijos:  «>» solo acciones   ·   «?» chat rápido con la IA (Intro envía la pregunta).
 * Las acciones que dependen de un módulo (notas, IAs, reloj…) solo aparecen si ese módulo está disponible (`when`).
 * El texto del usuario se escribe siempre con textContent; nada se inserta como HTML.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LPPalette = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* =============================== núcleo puro =============================== */

  const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  /** { mode: 'all' | 'actions' | 'chat', q } a partir de lo escrito. */
  function parseQuery(raw) {
    const s = String(raw == null ? '' : raw).replace(/^\s+/, '');
    if (s.startsWith('>')) return { mode: 'actions', q: s.slice(1).trim() };
    if (s.startsWith('?')) return { mode: 'chat', q: s.slice(1).trim() };
    return { mode: 'all', q: s.trim() };
  }

  /** Puntuación de un texto frente a UN término ya normalizado (0 = no coincide). */
  function scoreTerm(text, term) {
    if (!term) return 1;
    if (text === term) return 100;
    if (text.startsWith(term)) return 80;
    if (text.includes(' ' + term) || text.includes('-' + term) || text.includes('/' + term)) return 60;
    if (text.includes(term)) return 40;
    // subsecuencia (p. ej. «cfg» → «configuración»): solo si el término es corto y las letras están razonablemente juntas
    if (term.length >= 2 && term.length <= 12) {
      let i = 0, first = -1, last = -1;
      for (let j = 0; j < text.length && i < term.length; j++) {
        if (text[j] === term[i]) { if (first < 0) first = j; last = j; i++; }
      }
      if (i === term.length && last - first + 1 <= term.length * 3) return 15;
    }
    return 0;
  }

  /** Puntuación de un elemento frente a la consulta (todos los términos deben coincidir en título, subtítulo o palabras clave). */
  function scoreItem(item, q) {
    const terms = norm(q).split(/\s+/).filter(Boolean);
    if (!terms.length) return 1;
    const title = norm(item.title), sub = norm(item.sub), kw = norm(item.keywords);
    let total = 0;
    for (const t of terms) {
      const a = scoreTerm(title, t);
      const b = scoreTerm(sub, t) * 0.5;
      const c = scoreTerm(kw, t) * 0.7;
      const best = Math.max(a, b, c);
      if (!best) return 0;
      total += best;
    }
    return total / terms.length + (item.boost || 0);
  }

  /** Filtra y ordena; empate → orden original (estable). limit por tipo (perKind) y total. */
  function rank(items, q, opts) {
    const o = opts || {};
    const scored = [];
    items.forEach((it, i) => { const s = scoreItem(it, q); if (s > 0) scored.push({ it, s, i }); });
    scored.sort((a, b) => b.s - a.s || a.i - b.i);
    const per = {};
    const out = [];
    for (const x of scored) {
      const k = x.it.kind;
      per[k] = (per[k] || 0) + 1;
      if (o.perKind && per[k] > o.perKind) continue;
      out.push(x.it);
      if (o.limit && out.length >= o.limit) break;
    }
    return out;
  }

  /** Trozos [{ text, hit }] para resaltar la consulta sin usar HTML. */
  function highlight(text, q) {
    const str = String(text == null ? '' : text);
    const terms = norm(q).split(/\s+/).filter(Boolean);
    if (!terms.length) return [{ text: str, hit: false }];
    // norm() puede cambiar la longitud (diacríticos combinados); se mapea carácter a carácter
    let plain = '';
    const map = [];
    for (let i = 0; i < str.length; i++) {
      const n = norm(str[i]);
      for (let k = 0; k < n.length; k++) { plain += n[k]; map.push(i); }
    }
    const mark = new Array(str.length).fill(false);
    for (const t of terms) {
      let at = plain.indexOf(t);
      while (at >= 0) {
        for (let k = at; k < at + t.length; k++) mark[map[k]] = true;
        at = plain.indexOf(t, at + t.length);
      }
    }
    const parts = [];
    for (let i = 0; i < str.length; i++) {
      const last = parts[parts.length - 1];
      if (last && last.hit === mark[i]) last.text += str[i];
      else parts.push({ text: str[i], hit: mark[i] });
    }
    return parts;
  }

  const api = { core: { norm, parseQuery, scoreTerm, scoreItem, rank, highlight } };

  /* =============================== interfaz (solo navegador) =============================== */

  if (typeof document === 'undefined') return api;

  const T = (k, ...a) => (window.LPI18n ? window.LPI18n.t('shell.' + k, ...a) : k);
  function h(tag, props, ...kids) {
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

  let host = null;
  let overlay = null, input = null, list = null;
  let flat = [];            // elementos visibles en orden (para teclado)
  let active = 0;
  let installed = false;
  let chatCache = { at: 0, list: [] };
  let chatSearch = { q: '', res: [] };
  let chatTimer = 0;
  let lastFocus = null;
  const uid = (p) => p + Math.random().toString(36).slice(2, 8);

  const VIEW_ICONS = { home: 'home', groups: 'tab_group', files: 'folder', ai: 'smart_toy', stats: 'insights', calculator: 'calculate', clock: 'schedule', news: 'newspaper' };

  function viewOk(v) { try { return host.viewAllowed(v); } catch (_) { return true; } }
  const navItem = (v) => document.querySelector('.nav-item[data-view="' + v + '"]');
  const viewVisible = (v) => { const n = navItem(v); return !!n && !n.hidden && viewOk(v); };
  const modMissing = (name) => !(window[name]);

  /* ---------- acciones ---------- */

  function goView(v, then) { host.switchView(v); if (then) setTimeout(then, 250); }
  function clickSoon(sel, tries?) {
    let n = tries || 20;
    const t = setInterval(() => { const el = document.querySelector(sel); if (el) { clearInterval(t); el.click(); } else if (--n <= 0) clearInterval(t); }, 100);
  }

  function exportBackup() {
    const s = host.state;
    const payload = {
      version: 2, app: 'Launchpad', exportedAt: new Date().toISOString(), sections: s.sections, links: s.links, groups: s.groups, pinned: s.pinned,
      usage: s.usage, history: s.history, notes: s.notes, tasks: s.tasks, countdowns: s.countdowns, config: s.config,
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    a.download = 'launchpad-export.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    host.toast(T('cmd.backupDone'));
  }

  function whenAI(fn) {
    // espera a que la pestaña IAs esté montada (se carga bajo demanda)
    let n = 40;
    const t = setInterval(() => { if (window.LPAI && window.LPAI._ && window.LPAI._.st) { clearInterval(t); fn(window.LPAI); } else if (--n <= 0) clearInterval(t); }, 100);
  }

  function askAI(q) {
    if (!q) return;
    const btn = document.getElementById('quickChatBtn');
    if (!btn || btn.hidden) { host.toast(T('cmd.noAI'), 'error'); host.openSettings('ia'); return; }
    host.switchView('home');
    const box = document.getElementById('searchQuery');
    if (box) (box as HTMLInputElement).value = q;
    btn.click();
    let n = 40;
    const t = setInterval(() => {
      if (window.LPAIQuick && window.LPAIQuick.visible()) { clearInterval(t); if (box) window.LPAIQuick.submit(box); } else if (--n <= 0) clearInterval(t);
    }, 100);
  }

  function buildActions() {
    const A = [];
    const add = (id, title, icon, run, extra) => A.push({ kind: 'cmd', id, title, icon, run, ...(extra || {}) });

    // Navegación
    ['home', 'groups', 'files', 'ai', 'news', 'stats', 'calculator', 'clock'].forEach((v) => {
      if (!viewVisible(v)) return;
      add('go-' + v, T('cmd.go', host.t('nav.' + (v === 'stats' ? 'activity' : v))), VIEW_ICONS[v], () => host.switchView(v), { keywords: 'abrir ir pestana tab open go ' + v });
    });
    if (viewVisible('clock')) {
      add('open-pomodoro', T('cmd.pomodoro'), 'timer', () => goView('clock', () => clickSoon('#tab-timer')), { keywords: 'pomodoro foco focus temporizador timer' });
      add('open-planner', T('cmd.planner'), 'calendar_month', () => goView('clock', () => clickSoon('#tab-clock')), { keywords: 'planificador calendario planner calendar horario' });
      add('open-alarms', T('cmd.alarms'), 'alarm', () => goView('clock', () => clickSoon('#tab-alarms')), { keywords: 'alarmas alarms' });
    }
    // Ajustes
    add('settings', T('cmd.settings'), 'settings', () => host.openSettings(), { keywords: 'ajustes configuracion settings preferences' });
    add('settings-panel', T('cmd.settingsPanel'), 'view_sidebar', () => host.openSettings('panel'), { keywords: 'panel lateral widgets' });
    add('shortcuts', T('cmd.shortcuts'), 'keyboard', () => host.openSettings('atajos'), { keywords: 'atajos teclado keyboard shortcuts ayuda help' });
    if (viewVisible('ai')) add('settings-ai', T('cmd.settingsAI'), 'smart_toy', () => host.openSettings('ia'), { keywords: 'ia ai proveedores providers claves keys' });
    // Tema y modo
    add('mode-light', T('cmd.modeLight'), 'light_mode', () => host.applyTheme('light', true), { keywords: 'tema claro light theme modo mode' });
    add('mode-dark', T('cmd.modeDark'), 'dark_mode', () => host.applyTheme('dark', true), { keywords: 'tema oscuro dark theme modo mode' });
    add('mode-system', T('cmd.modeSystem'), 'contrast', () => host.applyTheme('system', true), { keywords: 'tema sistema system theme modo mode automatico' });
    add('mode-toggle', T('cmd.modeToggle'), 'brightness_6', () => host.applyTheme(document.body.classList.contains('theme-light') ? 'dark' : 'light', true), { keywords: 'alternar cambiar toggle switch tema theme modo mode', boost: 6 });
    add('appearance', T('cmd.appearance'), 'palette', () => window.LPExt.openAppearance(), { keywords: 'apariencia temas fondo background paleta palette appearance themes wallpaper' });
    const AP = window.LPAppearance;
    if (AP && AP.allPalettes) {
      AP.allPalettes().forEach((p) => add('pal-' + p.id, T('cmd.palette', p.name || T('ap.p.' + p.id)), 'palette', () => AP.setPreset(p.id), { keywords: 'tema paleta theme palette ' + p.base }));
      add('bg-remove', T('cmd.bgRemove'), 'hide_image', () => AP.removeBg(), { keywords: 'quitar fondo remove background wallpaper' });
    } else add('pal-more', T('cmd.palettes'), 'palette', () => window.LPExt.openAppearance(), { keywords: 'paletas temas palettes themes' });
    // Crear (solo si el módulo existe)
    if (viewVisible('home')) {
      add('new-link', T('cmd.newLink'), 'add_link', () => goView('home', () => { const c = document.querySelector('.add-card'); if (c) c.click(); else { host.state.editMode = true; host.renderHome(); setTimeout(() => { const c2 = document.querySelector('.add-card'); if (c2) c2.click(); }, 120); } }), { keywords: 'nuevo crear atajo enlace add link shortcut create' });
      add('edit-home', T('cmd.editHome'), 'edit', () => { host.switchView('home'); const b = document.getElementById('editModeBtn'); if (b) b.click(); }, { keywords: 'editar inicio modo edicion edit home' });
    }
    if (viewVisible('groups')) add('new-group', T('cmd.newGroup'), 'tab_group', () => goView('groups', () => clickSoon('#createGroupBtn')), { keywords: 'nuevo crear grupo pestanas new group tabs' });
    if (viewVisible('files')) {
      add('new-folder', T('cmd.newFolder'), 'create_new_folder', () => goView('files', () => clickSoon('#newFolderBtn')), { keywords: 'nueva carpeta drive nube new folder cloud' });
      add('upload', T('cmd.upload'), 'upload', () => goView('files', () => clickSoon('#uploadBtn')), { keywords: 'subir archivo upload file nube cloud' });
    }
    add('new-note', T('cmd.newNote'), 'sticky_note_2', () => host.openNotes({ create: 'note' }), { keywords: 'nueva crear nota note create' });
    add('new-task', T('cmd.newTask'), 'task_alt', () => host.openNotes({ create: 'task' }), { keywords: 'nueva crear tarea task todo create' });
    add('open-notes', T('cmd.openNotes'), 'notes', () => host.openNotes({}), { keywords: 'notas tareas notes tasks' });
    if (viewVisible('ai')) add('new-chat', T('cmd.newChat'), 'chat_add_on', () => { host.switchView('ai'); whenAI((ai) => ai._.newChat()); }, { keywords: 'nuevo crear chat conversacion ia ai new' });
    // Copia de seguridad
    add('backup', T('cmd.backup'), 'download', exportBackup, { keywords: 'copia seguridad backup exportar export descargar' });
    add('restore', T('cmd.restore'), 'upload_file', () => host.openSettings('cuenta'), { keywords: 'importar restaurar copia seguridad import restore backup' });
    // PWA
    const P = window.LPPwa;
    if (P) {
      const st = P.status();
      if (st.canInstall) add('pwa-install', T('cmd.install'), 'install_desktop', () => P.install(), { keywords: 'instalar aplicacion app pwa install', boost: 4 });
      add('pwa-update', T('cmd.checkUpdate'), 'system_update', () => P.checkUpdate(true), { keywords: 'actualizar actualizacion version update reload recargar' });
    }
    return A;
  }

  /* ---------- fuentes de datos ---------- */

  function sources() {
    const s = host.state;
    const items = [];
    const seen = new Set();
    Object.keys(s.links || {}).forEach((cat) => {
      const sec = (s.sections || []).find((x) => x.id === cat);
      (s.links[cat] || []).forEach((l) => {
        if (!l || !l.url) return;
        seen.add(l.url);
        items.push({ kind: 'link', id: 'l' + l.id, title: l.name || l.url, sub: l.url, icon: 'link', keywords: sec ? sec.name : '', run: () => host.openLink(l) });
      });
    });
    (s.history || []).forEach((l) => {
      if (!l || !l.url || seen.has(l.url)) return;
      seen.add(l.url);
      items.push({ kind: 'link', id: 'h' + l.url, title: l.name || l.url, sub: l.url, icon: 'history', run: () => host.openLink(l) });
    });
    (s.groups || []).forEach((g) => items.push({ kind: 'group', id: 'g' + g.id, title: g.name, sub: T('kind.groupSub', (g.links || []).length), icon: 'tab_group', run: () => host.openGroup(g.id) }));
    const files = new Map();
    (s.driveFiles || []).forEach((f) => files.set(f.id, f));
    Object.keys(s.driveCache || {}).forEach((k) => ((s.driveCache[k] || {}).files || []).forEach((f) => files.set(f.id, f)));
    files.forEach((f) => items.push({ kind: 'file', id: 'f' + f.id, title: f.name, sub: f.type === 'folder' ? T('kind.folder') : T('kind.file'), icon: f.type === 'folder' ? 'folder' : 'description', run: () => host.openFile(f) }));
    (chatCache.list || []).forEach((c) => items.push({ kind: 'chat', id: 'c' + c.id, title: c.title || T('kind.chatUntitled'), sub: T('kind.chat'), icon: 'forum', run: () => openChat(c.id) }));
    (chatSearch.res || []).forEach((c) => { if (!items.some((x) => x.id === 'c' + c.id)) items.push({ kind: 'chat', id: 'c' + c.id, title: c.title || T('kind.chatUntitled'), sub: T('kind.chat'), icon: 'forum', boost: 30, run: () => openChat(c.id) }); });
    (s.notes || []).forEach((n) => items.push({ kind: 'note', id: 'n' + n.id, title: n.title || String(n.body || '').slice(0, 60) || T('kind.noteUntitled'), sub: String(n.body || '').replace(/\s+/g, ' ').slice(0, 80), icon: 'sticky_note_2', keywords: n.body ? String(n.body).slice(0, 400) : '', run: () => host.openNotes({ noteId: n.id }) }));
    (s.tasks || []).forEach((t) => { if (!t.done) items.push({ kind: 'task', id: 't' + t.id, title: t.title, sub: t.due ? T('kind.due', t.due) : T('kind.task'), icon: 'task_alt', run: () => host.openNotes({ taskId: t.id }) }); });
    (s.countdowns || []).forEach((c) => items.push({ kind: 'event', id: 'e' + c.id, title: c.title || c.name || T('kind.event'), sub: T('kind.countdown'), icon: 'hourglass_top', run: () => host.switchView('home') }));
    ((s.config && s.config.alarms) || []).forEach((a) => items.push({ kind: 'event', id: 'a' + a.id, title: a.label || a.time, sub: T('kind.alarm', a.time), icon: 'alarm', run: () => goView('clock', () => clickSoon('#tab-alarms')) }));
    return items;
  }

  function openChat(id) {
    host.switchView('ai');
    whenAI((ai) => { if (ai.openChat) ai.openChat(id); });
  }

  function loadChats(force) {
    if (!viewVisible('ai')) return;
    if (!force && Date.now() - chatCache.at < 60000) return;
    chatCache.at = Date.now();
    host.api.get('ai/chats').then((r) => { chatCache.list = (r && r.chats) || []; if (overlay && !overlay.hidden) paint(); }).catch(() => {});
  }
  function searchChats(q) {
    clearTimeout(chatTimer);
    if (q.length < 2 || !viewVisible('ai')) { chatSearch = { q: '', res: [] }; return; }
    chatTimer = setTimeout(() => {
      host.api.get('ai/search?q=' + encodeURIComponent(q)).then((r) => { if (input && input.value && parseQuery(input.value).q === q) { chatSearch = { q, res: (r && r.results) || [] }; paint(); } }).catch(() => {});
    }, 300);
  }

  /* ---------- pintado ---------- */

  const KIND_ORDER = ['cmd', 'link', 'group', 'file', 'chat', 'note', 'task', 'event'];
  const KIND_LABEL = { cmd: 'sec.cmd', link: 'sec.link', group: 'sec.group', file: 'sec.file', chat: 'sec.chat', note: 'sec.note', task: 'sec.task', event: 'sec.event' };

  function compute() {
    const pq = parseQuery(input.value);
    if (pq.mode === 'chat') {
      return { pq, groups: [{ kind: 'ask', items: [{ kind: 'ask', id: 'ask', title: pq.q ? T('cmd.ask', pq.q) : T('cmd.askEmpty'), icon: 'bolt', run: () => askAI(pq.q), disabled: !pq.q }] }] };
    }
    const acts = buildActions();
    if (pq.mode === 'actions') return { pq, groups: [{ kind: 'cmd', items: rank(acts, pq.q, { limit: 30 }) }] };
    if (!pq.q) {
      const recent = (host.state.history || []).slice(0, 5).map((l) => ({ kind: 'link', id: 'r' + l.url, title: l.name || l.url, sub: l.url, icon: 'history', run: () => host.openLink(l) }));
      const sugg = ['settings', 'appearance', 'mode-toggle', 'new-note', 'new-task', 'backup'].map((id) => acts.find((a) => a.id === id)).filter(Boolean);
      return { pq, groups: [{ kind: 'cmd', items: sugg, label: T('sec.suggested') }, { kind: 'link', items: recent, label: T('sec.recent') }] };
    }
    const all = acts.concat(sources());
    const ranked = rank(all, pq.q, { perKind: 6, limit: 40 });
    const groups = KIND_ORDER.map((k) => ({ kind: k, items: ranked.filter((x) => x.kind === k) })).filter((g) => g.items.length);
    return { pq, groups };
  }

  function paint() {
    if (!overlay || overlay.hidden) return;
    const { pq, groups } = compute();
    list.replaceChildren();
    flat = [];
    groups.forEach((g) => {
      if (!g.items.length) return;
      list.append(h('div', { class: 'cp-sec', role: 'presentation', text: g.label || T(KIND_LABEL[g.kind] || 'sec.cmd') }));
      g.items.forEach((it) => {
        const idx = flat.length;
        flat.push(it);
        const title = h('span', { class: 'cp-title' }, highlight(it.title, pq.q).map((p) => (p.hit ? h('mark', { text: p.text }) : p.text)));
        list.append(h('div', {
          class: 'cp-item' + (it.disabled ? ' is-disabled' : ''), role: 'option', id: 'cp-opt-' + idx, 'aria-selected': 'false', 'data-i': idx,
          onclick: () => choose(idx), onpointermove: () => { if (active !== idx) setActive(idx, false); },
        }, h('span', { class: 'material-symbols-outlined cp-ic', 'aria-hidden': 'true', text: it.icon || 'bolt' }), title,
        it.sub ? h('span', { class: 'cp-sub', text: it.sub }) : null));
      });
    });
    if (!flat.length) list.append(h('div', { class: 'cp-empty', text: T('cmd.none') }));
    active = Math.min(active, Math.max(0, flat.length - 1));
    setActive(active, false);
  }

  function setActive(i, scroll) {
    active = i;
    list.querySelectorAll('.cp-item').forEach((n) => { const on = Number(n.dataset.i) === i; n.classList.toggle('on', on); n.setAttribute('aria-selected', on ? 'true' : 'false'); if (on && scroll) n.scrollIntoView({ block: 'nearest' }); });
    if (input) { if (flat.length) input.setAttribute('aria-activedescendant', 'cp-opt-' + i); else input.removeAttribute('aria-activedescendant'); }
  }

  function choose(i) {
    const it = flat[i];
    if (!it || it.disabled) return;
    close(true);
    try { it.run(); } catch (e) { console.error('palette:', e); host.toast(String(e.message || e), 'error'); }
  }

  function build() {
    input = h('input', {
      type: 'text', class: 'cp-input', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'cpList', 'aria-autocomplete': 'list',
      placeholder: T('cmd.placeholder'), autocomplete: 'off', spellcheck: 'false', 'aria-label': T('cmd.label'),
    });
    list = h('div', { class: 'cp-list', id: 'cpList', role: 'listbox', 'aria-label': T('cmd.results') });
    const foot = h('div', { class: 'cp-foot', 'aria-hidden': 'true' },
      h('span', {}, h('kbd', { text: '↑↓' }), ' ', T('cmd.hNav')), h('span', {}, h('kbd', { text: '↵' }), ' ', T('cmd.hOpen')),
      h('span', {}, h('kbd', { text: '>' }), ' ', T('cmd.hActions')), h('span', {}, h('kbd', { text: '?' }), ' ', T('cmd.hChat')), h('span', {}, h('kbd', { text: 'Esc' }), ' ', T('cmd.hClose')));
    const box = h('div', { class: 'cp-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': T('cmd.label') }, h('div', { class: 'cp-head' }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'search' }), input), list, foot);
    overlay = h('div', { class: 'cp-overlay', hidden: true }, box);
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(true); });
    input.addEventListener('input', () => { active = 0; const pq = parseQuery(input.value); if (pq.mode === 'all') searchChats(pq.q); paint(); });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); if (flat.length) setActive((active + 1) % flat.length, true); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (flat.length) setActive((active + flat.length - 1) % flat.length, true); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Tab') { e.preventDefault(); }
    });
    document.body.append(overlay);
  }

  function open(prefill) {
    if (!host) return;
    if (!overlay) build();
    if (!overlay.hidden) { input.focus(); return; }
    lastFocus = document.activeElement;
    overlay.hidden = false;
    document.documentElement.classList.add('cp-open');
    input.value = prefill || '';
    active = 0;
    chatSearch = { q: '', res: [] };
    loadChats(false);
    paint();
    input.focus();
    input.select();
  }
  function close(restore) {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    document.documentElement.classList.remove('cp-open');
    clearTimeout(chatTimer);
    if (restore && lastFocus && lastFocus.focus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch (_) { /* noop */ } }
  }

  function init(h2) {
    if (installed) return;
    installed = true;
    host = h2;
  }

  Object.assign(api, { init, open, close, isOpen: () => !!overlay && !overlay.hidden });
  return api;
});
