/**
 * Launchpad — Archivos (bloque C): Papelera, búsqueda con filtros y «Compartir enlace».
 * Módulo opcional cargado por ext.js al abrir la vista Archivos (js + css + i18n/{es,en}/filesx.json).
 * Servidor: api/_x_drive_views.php (drive/trash, restore, purge, empty-trash, search, share).
 *
 * Integración con drive.js sin tocar app.js ni drive.js: ext.js publica window.LPDriveBridge = { ctx, m }. Este módulo:
 *   - añade al campo de búsqueda y al orden que ya existían un botón «Filtros» (desplegable) y las pestañas Mis archivos / Papelera;
 *   - pinta Papelera y los resultados de búsqueda en la MISMA tabla (#filesBody);
 *   - añade «Compartir» y los tres puntos (⋮) a todas las filas, también en Mis archivos;
 *   - envuelve m.loadDriveFolder / renderFiles / renderFilesFromDrive / driveDeleteSelected para respetar la vista activa.
 * Todo texto externo se escapa; los enlaces solo se aceptan si son http(s).
 */
(function () {
  'use strict';

  const TYPES = ['folder', 'document', 'spreadsheet', 'presentation', 'pdf', 'image', 'video', 'audio', 'archive'];
  const LEVELS = ['restricted', 'view', 'comment', 'edit'];
  const T = (k, ...a) => window.LPI18n.t(k, ...a);

  const S = { view: 'mine', list: [], next: null, query: null, skipped: 0, sel: new Set(), seq: 0, ctxId: null };
  let root = null;
  let B = null;       // { ctx, m } de drive.js
  let built = false;
  const orig = ({} as Record<string, any>);
  const $ = (id) => document.getElementById(id);

  /* ---------- utilidades ---------- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function safeUrl(u) {
    try { const x = new URL(String(u), location.href); return (x.protocol === 'https:' || x.protocol === 'http:') ? x.href : ''; } catch (_) { return ''; }
  }
  function fmtBytes(n) {
    if (n == null || isNaN(n)) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  const fmtDate = (iso) => (iso && !isNaN(Date.parse(iso))) ? B.ctx.formatDate(Date.parse(iso)) : '—';
  const state = () => B.ctx.state;
  const toast = (m, kind?) => B.ctx.toast(m, kind);
  // Icono de la fila según el tipo (js/files/filetypes.js) o personalización de carpeta (folderIcons)
  function rowIcon(f, isFolder) {
    if (isFolder) {
      const custom = (state().config && state().config.folderIcons && state().config.folderIcons[f.id]) || '';
      if (typeof custom === 'string' && custom) {
        if (/[/:]/.test(custom)) return '<img class="folder-custom-icon" src="' + esc(custom) + '" alt="" width="20" height="20" />';
        const m = /^(.*)__([0-9a-f]{6})$/.exec(custom);
        const name = m ? (m[1] || 'folder') : custom;
        const col = m ? m[2] : '';
        return '<span class="material-symbols-outlined folder-glyph folder-icon" aria-hidden="true"' + (col ? ' style="color:#' + col + ';--fc:#' + col + '"' : '') + '>' + esc(name) + '</span>';
      }
      return '<span class="material-symbols-outlined folder-icon" aria-hidden="true">folder</span>';
    }
    const i = window.LPFileTypes ? window.LPFileTypes.info(f.name, f.mime) : null;
    return '<span class="material-symbols-outlined file-icon" aria-hidden="true"' + (i ? ' style="color:#' + i.color + '"' : '') + '>' + (i ? i.icon : 'draft') + '</span>';
  }
  if (window.LPExt) window.LPExt.load('filetypes').catch(() => {});



  async function getJson(action, params) {
    let u = 'api/index.php?path=' + encodeURIComponent('drive/' + action);
    Object.keys(params || {}).forEach((k) => {
      if (params[k] !== '' && params[k] != null) u += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
    });
    return B.ctx.parseJsonResponse(await fetch(u, { credentials: 'include' }));
  }
  const post = (action, body) => B.ctx.api.post('drive/' + action, body);

  /** Mensaje traducido para un error del servidor (código estable) o el texto que venga. */
  function errText(e) {
    const code = e && e.data && e.data.code;
    const scope = e && e.data && e.data.scope;
    let key = code ? 'fx.err.' + code : '';
    if (code === 'drive_permission' && scope === 'drive.file') key = 'fx.err.drive_permission_file';
    if (key && window.LPI18n.has(key)) return T(key);
    return (e && e.message) || T('fx.err.generic');
  }
  function resetDriveCache() { try { state().driveCache = {}; } catch (_) { /* sin caché */ } }

  function confirmModal(title, msg, okLabel, onOk) {
    B.ctx.showModal(title, '<p>' + esc(msg) + '</p>', '<button type="button" class="ghost-btn" id="fxCancel">' + esc(T('common.cancel')) + '</button>' +
      '<button type="button" class="ghost-btn danger" id="fxOk">' + esc(okLabel) + '</button>');
    $('fxCancel').onclick = B.ctx.hideModal;
    $('fxOk').onclick = () => { B.ctx.hideModal(); onOk(); };
  }

  const iconBtn = (cls, act, icon, label) => '<button type="button" class="icon-btn ' + cls + '" data-fx="' + act + '" title="' + esc(label) + '" aria-label="' + esc(label) + '"><span class="material-symbols-outlined" aria-hidden="true">' + icon + '</span></button>';

  /* ---------- construcción de la interfaz ---------- */
  function build() {
    built = true;
    const crumb = $('filesBreadcrumb');

    // Pestañas + acciones de la papelera (estas solo se ven en la pestaña Papelera)
    const bar = document.createElement('div');
    bar.className = 'fx-bar';
    bar.innerHTML =
      '<div class="fx-tabs" role="tablist" aria-label="' + esc(T('fx.tabs.label')) + '">' +
      ['mine', 'recent', 'starred', 'shared', 'trash'].map((v) => '<button type="button" role="tab" class="fx-tab" data-fxview="' + v + '" aria-selected="false">' + esc(T('fx.view.' + v)) + '</button>').join('') +
      '</div>' +
      '<div class="fx-trash-actions" id="fxTrashActions" hidden>' +
      '<button type="button" class="secondary-btn" id="fxRestoreBtn"><span class="material-symbols-outlined" aria-hidden="true">restore_from_trash</span><span>' + esc(T('fx.trash.restore')) + '</span></button>' +
      '<button type="button" class="danger-btn" id="fxPurgeBtn"><span class="material-symbols-outlined" aria-hidden="true">delete_forever</span><span>' + esc(T('fx.trash.purge')) + '</span></button>' +
      '<button type="button" class="danger-btn" id="fxEmptyBtn"><span class="material-symbols-outlined" aria-hidden="true">delete_sweep</span><span>' + esc(T('fx.trash.emptyAll')) + '</span></button>' +
      '</div>';
    crumb.parentNode.insertBefore(bar, crumb);

    // Botón Filtros en la barra de herramientas que ya existe (junto al orden)
    const sort = $('filesSort');
    const fbtn = document.createElement('button');
    fbtn.type = 'button'; fbtn.id = 'fxFilterBtn'; fbtn.className = 'secondary-btn';
    fbtn.setAttribute('aria-expanded', 'false'); fbtn.setAttribute('aria-controls', 'fxPop'); fbtn.setAttribute('aria-haspopup', 'dialog');
    fbtn.setAttribute('title', T('fx.filters')); fbtn.setAttribute('aria-label', T('fx.filters'));
    fbtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">tune</span><span class="fx-badge" id="fxBadge" hidden></span>';
    sort.parentNode.insertBefore(fbtn, sort.nextSibling);
    const search = $('filesSearch');
    if (search) (search as HTMLInputElement).placeholder = T('fx.searchPh');

    // Desplegable de filtros
    const pop = document.createElement('form');
    pop.id = 'fxPop'; pop.className = 'fx-pop'; pop.hidden = true; pop.noValidate = true;
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', T('fx.filters'));
    pop.innerHTML =
      '<div class="fx-row">' +
      field('fxScope', T('fx.f.scope'), '<select id="fxScope"><option value="all">' + esc(T('fx.scope.all')) + '</option><option value="folder">' + esc(T('fx.scope.folder')) + '</option></select>') +
      field('fxType', T('fx.f.type'), '<select id="fxType"><option value="">' + esc(T('fx.type.any')) + '</option>' + TYPES.map((k) => '<option value="' + k + '">' + esc(T('fx.type.' + k)) + '</option>').join('') + '</select>') +
      field('fxFrom', T('fx.f.from'), '<input type="date" id="fxFrom" class="fx-input">') +
      field('fxTo', T('fx.f.to'), '<input type="date" id="fxTo" class="fx-input">') +
      '</div>' +
      '<div class="fx-field"><span>' + esc(T('fx.f.size')) + '</span><div class="fx-size">' +
      '<input type="text" inputmode="decimal" id="fxMin" class="fx-input" placeholder="' + esc(T('fx.f.min')) + '" aria-label="' + esc(T('fx.f.min')) + '" autocomplete="off">' +
      '<input type="text" inputmode="decimal" id="fxMax" class="fx-input" placeholder="' + esc(T('fx.f.max')) + '" aria-label="' + esc(T('fx.f.max')) + '" autocomplete="off">' +
      '<select id="fxUnit" aria-label="' + esc(T('fx.f.size')) + '"><option value="1024">' + esc(T('fx.unit.kb')) + '</option><option value="1048576" selected>' + esc(T('fx.unit.mb')) + '</option><option value="1073741824">' + esc(T('fx.unit.gb')) + '</option></select>' +
      '</div></div>' +
      '<p class="fx-error" id="fxErr" role="alert" hidden></p>' +
      '<div class="fx-btns"><button type="button" class="secondary-btn" id="fxClear">' + esc(T('fx.clear')) + '</button><button type="submit" class="primary-btn">' + esc(T('fx.apply')) + '</button></div>';
    $('view-files').querySelector('.view-header').appendChild(pop);

    // Paginación de resultados
    const wrap = root.querySelector('.files-table-wrap');
    const more = document.createElement('div');
    more.className = 'fx-more'; more.hidden = true;
    more.innerHTML = '<button type="button" class="secondary-btn" id="fxMore">' + esc(T('fx.more')) + '</button><span class="fx-skipped" id="fxSkipped"></span>';
    wrap.parentNode.insertBefore(more, wrap.nextSibling);

    bindEvents(bar, pop);
    hookDrive();
    setView('mine', { noLoad: true });
    decorateRows();
  }
  const field = (id, label, control) => '<label class="fx-field" for="' + id + '"><span>' + esc(label) + '</span>' + control + '</label>';

  function bindEvents(bar, pop) {
    bar.querySelectorAll('.fx-tab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.fxview)));
    $('fxFilterBtn').addEventListener('click', (e) => { e.stopPropagation(); togglePop(); });
    pop.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
    pop.addEventListener('input', updateBadge);
    pop.addEventListener('change', updateBadge);
    $('fxClear').addEventListener('click', clearFilters);
    document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target as Node) && !$('fxFilterBtn').contains(e.target as Node)) togglePop(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { togglePop(false); $('fxFilterBtn').focus(); } });
    const search = $('filesSearch');
    if (search) search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitSearch(true); } });

    $('fxMore').addEventListener('click', () => loadView(true));
    $('fxRestoreBtn').addEventListener('click', () => restore([...S.sel]));
    $('fxPurgeBtn').addEventListener('click', () => purge([...S.sel]));
    $('fxEmptyBtn').addEventListener('click', emptyTrash);

    const body = $('filesBody');
    // Botones propios de las filas (Compartir y ⋮ en Mis archivos): en captura para no activar los manejadores de drive.js
    body.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('.fx-share-btn, .fx-dots');
      if (!b || S.view !== 'mine') return;
      e.stopPropagation(); e.preventDefault();
      const row = b.closest('tr[data-id]');
      if (!row) return;
      if (b.classList.contains('fx-share-btn')) {
        const f = (state().driveFiles || []).find((x) => x.id === row.dataset.id);
        if (f) openShare(f);
      } else {
        const f = (state().driveFiles || []).find((x) => x.id === row.dataset.id);
        if (f) folderMenu(b, f);
      }
    }, true);
    // Vistas propias (Papelera / Búsqueda)
    body.addEventListener('click', (e) => {
      if (S.view === 'mine') return;
      const btn = (e.target as HTMLElement).closest('[data-fx]');
      const row = (e.target as HTMLElement).closest('tr[data-id]');
      if (!row) return;
      if (btn) {
        e.stopPropagation();
        if (btn.dataset.fx === 'dots') { const r = btn.getBoundingClientRect(); ctxMenu(r.left, r.bottom, row.dataset.id); } else runAction(btn.dataset.fx, row.dataset.id);
        return;
      }
      selectRow(row, e.ctrlKey || e.metaKey);
    });
    body.addEventListener('dblclick', (e) => {
      if (!searchLike()) return;
      const row = (e.target as HTMLElement).closest('tr[data-id]');
      if (row) runAction('open', row.dataset.id);
    });
    body.addEventListener('keydown', (e) => {
      if (S.view === 'mine') return;
      const row = (e.target as HTMLElement).closest('tr[data-id]');
      if (!row || e.target !== row) return;
      if (e.key === 'Enter' && searchLike()) { e.preventDefault(); runAction('open', row.dataset.id); }
      if (e.key === ' ') { e.preventDefault(); selectRow(row, true); }
    });
    // Mantiene Compartir y ⋮ en las filas que drive.js vuelve a pintar
    new MutationObserver(decorateRows).observe(body, { childList: true });

    // Menú contextual: en las vistas propias se pinta uno nuevo; en Mis archivos se completa el de drive.js
    document.addEventListener('contextmenu', (e) => {
      const row = (e.target as HTMLElement).closest && (e.target as HTMLElement).closest('#filesBody tr[data-id]');
      if (!row || !root.contains(row)) return;
      if (S.view === 'mine') {
        S.ctxId = row.dataset.id;
        if (row.dataset.type === 'folder') {
          const f = (state().driveFiles || []).find((x) => x.id === row.dataset.id);
          if (f) { e.preventDefault(); e.stopImmediatePropagation(); folderMenu({ x: e.clientX, y: e.clientY }, f); }
        }
        return;
      }
      e.preventDefault();
      if (!S.sel.has(row.dataset.id)) selectRow(row, false);
      ctxMenu(e.clientX, e.clientY, row.dataset.id);
    }, true);
    new MutationObserver((muts) => {
      muts.forEach((mu) => mu.addedNodes.forEach((n) => { if ((n as HTMLElement).id === 'fileCtx' && S.view === 'mine' && S.ctxId) addShareToCtx(n); }));
    }).observe(document.body, { childList: true });
  }

  /** Mis archivos: añade «Compartir» a las acciones de cada fila y los tres puntos a las carpetas (los archivos ya los traen). */
  function decorateRows() {
    if (S.view !== 'mine' || !built) return;
    $('filesBody').querySelectorAll('tr[data-id]').forEach((tr) => {
      const box = tr.querySelector('.file-actions');
      if (!box || box.querySelector('.fx-share-btn')) return;
      let more = box.querySelector('[data-act="more"]');
      if (!more && tr.dataset.type === 'folder') {
        const d = document.createElement('button');
        d.type = 'button'; d.className = 'icon-btn fx-dots'; d.title = T('fx.act.more'); d.setAttribute('aria-label', T('fx.act.more')); d.setAttribute('aria-haspopup', 'menu');
        d.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">more_vert</span>';
        box.appendChild(d); more = d;
      }
    });
  }

  /** Envuelve las funciones de drive.js que app.js llama (callDrive) para respetar la vista activa. */
  function hookDrive() {
    const m = B.m;
    ['loadDriveFolder', 'renderFiles', 'renderFilesFromDrive', 'driveDeleteSelected'].forEach((k) => { orig[k] = m[k]; });
    m.loadDriveFolder = function (id, opts) {
      if (S.view !== 'mine') {
        if (opts && opts.force) return refresh();   // Ctrl+R, botón actualizar: recarga la vista actual
        setView('mine', { noLoad: true });          // navegación (Retroceso, migas…): vuelve a Mis archivos
      }
      return orig.loadDriveFolder.apply(m, arguments);
    };
    m.renderFiles = function () { return S.view !== 'mine' ? refresh() : orig.renderFiles.apply(m, arguments); };
    m.renderFilesFromDrive = function () { return S.view !== 'mine' ? undefined : orig.renderFilesFromDrive.apply(m, arguments); };
    m.driveDeleteSelected = function () {
      if (S.view === 'mine') return orig.driveDeleteSelected.apply(m, arguments);
      if (!S.sel.size) return undefined;
      return S.view === 'trash' ? purge([...S.sel]) : trashItems([...S.sel]);
    };
  }

  /* ---------- vistas ---------- */
  // Resultados de búsqueda, Recientes y Destacados se piden al mismo endpoint (drive/search) y se pintan igual
  const searchLike = () => S.view === 'search' || S.view === 'recent' || S.view === 'starred' || S.view === 'shared';
  function setView(v, opts?) {
    opts = opts || {};
    S.view = v; S.sel.clear(); S.seq++;
    root.classList.toggle('fx-alt', v !== 'mine');
    ['trash', 'search'].forEach((k) => root.classList.toggle('fx-v-' + k, v === k));
    root.querySelectorAll('.fx-tab').forEach((b) => {
      const on = b.dataset.fxview === v;
      b.setAttribute('aria-selected', on ? 'true' : 'false'); b.classList.toggle('active', on); b.tabIndex = on ? 0 : -1;
    });
    $('fxTrashActions').hidden = v !== 'trash';
    ($('fxMore').parentNode as HTMLElement).hidden = true;
    if (v !== 'search') togglePop(false);
    if (v === 'mine') {
      if (!opts.noLoad) orig.loadDriveFolder.call(B.m, state().driveFolderId || 'root');
      return;
    }
    state().selectedFiles.clear();
    updateActions();
    loadView(false);
  }

  function refresh() { return S.view === 'mine' ? orig.loadDriveFolder.call(B.m, state().driveFolderId || 'root', { force: true }) : loadView(false); }

  function crumb() {
    const el = $('filesBreadcrumb');
    const label = S.view === 'trash' ? T('fx.trash.crumb') : (S.view === 'recent' || S.view === 'starred' || S.view === 'shared') ? T('fx.view.' + S.view) : (S.query && S.query.q ? T('fx.search.results', S.query.q) : T('fx.search.resultsFilters'));
    el.innerHTML = '<button type="button" class="crumb link" id="fxHome">' + esc(T('fx.home')) + '</button><span class="crumb-sep">/</span><span class="crumb current">' + esc(label) + '</span>';
    $('fxHome').onclick = () => setView('mine');
  }

  // Drive puede devolver páginas de papelera vacías (o solo con hijos de carpetas, que el servidor filtra)
  // y aun así dar nextPageToken: se sigue pidiendo hasta tener algo que mostrar (máx. 10 páginas).
  async function getTrash(params, alive) {
    let data = await getJson('trash', params);
    for (let i = 1; i < 10 && alive() && !(data.files || []).length && data.nextPageToken; i++) {
      data = await getJson('trash', { pageToken: data.nextPageToken });
    }
    return data;
  }

  async function loadView(more) {
    const my = ++S.seq;
    const body = $('filesBody');
    if (!more) {
      S.list = []; S.next = null; S.skipped = 0;
      crumb();
      body.innerHTML = '<tr><td colspan="5" class="files-loading">' + esc(T('fx.loading')) + '</td></tr>';
      ($('fxMore').parentNode as HTMLElement).hidden = true;
    }
    try {
      const params = more ? { pageToken: S.next } : {};
      const data = S.view === 'trash' ? await getTrash(params, () => my === S.seq) : await getJson('search', Object.assign({}, (S.view === 'recent' || S.view === 'starred' || S.view === 'shared') ? { scope: S.view } : S.query, params));
      if (my !== S.seq) return;
      S.list = more ? S.list.concat(data.files || []) : (data.files || []);
      S.next = data.nextPageToken || null;
      S.skipped += data.noSizeSkipped || 0;
      render();
    } catch (e) {
      if (my !== S.seq) return;
      if (!more) body.innerHTML = '<tr><td colspan="5" class="fx-error-cell">' + esc(errText(e)) + '</td></tr>';
      else toast(errText(e), 'error');
    }
  }

  function actionsFor(f) {
    const dots = iconBtn('fx-act', 'dots', 'more_vert', T('fx.act.more'));
    if (S.view === 'trash' && f.hidden) return iconBtn('fx-act', 'restore', 'visibility', T('files.show'));
    if (S.view === 'trash') return iconBtn('fx-act', 'restore', 'restore_from_trash', T('fx.act.restore')) + iconBtn('fx-act danger', 'purge', 'delete_forever', T('fx.act.purge'));
    const star = iconBtn('fx-act' + (f.starred ? ' is-starred' : ''), 'star', 'star', T(f.starred ? 'fx.act.unstar' : 'fx.act.star'));
    return star + (f.type === 'folder' ? '' : iconBtn('fx-act', 'download', 'download', T('fx.act.download'))) +
      iconBtn('fx-act danger', 'trash', 'delete', T('fx.act.trash')) + dots;
  }

  function render() {
    const body = $('filesBody');
    if (!S.list.length) {
      body.innerHTML = '<tr><td colspan="5" class="u-dim">' + esc(T(S.view === 'trash' ? (S.next ? 'fx.trash.more' : 'fx.trash.empty') : S.view === 'recent' ? 'fx.recent.empty' : S.view === 'starred' ? 'fx.starred.empty' : 'fx.search.empty')) + '</td></tr>';
    } else {
      body.innerHTML = S.list.map((f) => {
        const isFolder = f.type === 'folder';
        let sizeTxt = '—'; let sizeTitle = '';
        if (!isFolder) { if (f.hasSize) sizeTxt = fmtBytes(f.size); else sizeTitle = T('fx.noSizeKnown'); }
        const dateIso = S.view === 'trash' ? (f.trashedTime || f.modified) : f.modified;
        return '<tr class="' + (isFolder ? 'folder-row' : 'file-row') + (S.sel.has(f.id) ? ' selected' : '') + '" data-id="' + esc(f.id) + '" tabindex="0">' +
          '<td class="file-name-cell"><span class="name-inner">' + rowIcon(f, isFolder) + '<span>' + esc(f.name) + '</span></span></td>' +
          '<td class="owner-cell"' + (f.foreign ? ' data-foreign="1"' : '') + (f.hidden ? ' data-hidden="1"' : '') + '>' + esc(f.owner || 'Launchpad') + '</td>' +
          '<td class="size-cell"' + (sizeTitle ? ' title="' + esc(sizeTitle) + '"' : '') + '>' + esc(sizeTxt) + '</td>' +
          '<td>' + esc(fmtDate(dateIso)) + '</td>' +
          '<td class="col-actions"><div class="file-actions">' + actionsFor(f) + '</div></td></tr>';
      }).join('');
    }
    ($('fxMore').parentNode as HTMLElement).hidden = !S.next && !S.skipped;
    $('fxMore').hidden = !S.next;
    $('fxSkipped').textContent = S.skipped ? T('fx.search.noSizeSkipped', S.skipped) : '';
    updateActions();
  }

  function selectRow(row, toggle) {
    const id = row.dataset.id;
    if (toggle) { S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); } else { S.sel.clear(); S.sel.add(id); }
    $('filesBody').querySelectorAll('tr[data-id]').forEach((r) => r.classList.toggle('selected', S.sel.has(r.dataset.id)));
    updateActions();
  }
  function updateActions() {
    const none = S.sel.size === 0;
    if ($('fxRestoreBtn')) { ($('fxRestoreBtn') as HTMLInputElement).disabled = none; ($('fxPurgeBtn') as HTMLInputElement).disabled = none;
      // Lo oculto es de otra persona: se puede volver a mostrar, pero no borrar.
      const rows = [...$('filesBody').querySelectorAll('tr.selected')];
      const hidden = rows.filter((r) => r.querySelector('.owner-cell[data-hidden]')).length;
      $('fxPurgeBtn').style.display = hidden ? 'none' : '';
      $('fxRestoreBtn').lastElementChild.textContent = rows.length && hidden === rows.length ? T('files.show') : T('fx.trash.restore'); }
  }

  /* ---------- acciones sobre elementos ---------- */
  const fileById = (id) => S.list.find((f) => f.id === id);
  const idsFor = (id) => (S.sel.has(id) && S.sel.size > 1 ? [...S.sel] : [id]);

  function runAction(act, id) {
    const f = fileById(id);
    if (!f) return;
    if (act === 'open') return openItem(f);
    if (act === 'download') return download(f);
    if (act === 'share') return openShare(f);
    if (act === 'star') return toggleStar(f);
    if (act === 'trash') return trashItems(idsFor(id));
    if (act === 'restore') return restore(idsFor(id));
    if (act === 'purge') return purge(idsFor(id));
  }
  async function toggleStar(f) {
    const want = !f.starred;
    try {
      const res = await post('star', { ids: [f.id], starred: want });
      const r = (res.results || [])[0];
      if (r && !r.ok) throw new Error(T('fx.err.generic'));
      f.starred = want;
      if (S.view === 'starred' && !want) S.list = S.list.filter((x) => x.id !== f.id);
      render();
      toast(T(want ? 'fx.starred.added' : 'fx.starred.removed'));
    } catch (e) { toast(errText(e), 'error'); }
  }
  function openItem(f) {
    if (f.type === 'folder') {
      // Se entra en la carpeta desde la raíz: Drive no devuelve la ruta completa en los resultados
      setView('mine', { noLoad: true });
      state().driveStack = [{ id: 'root', name: T('files.myDrive') }];
    }
    B.m.openDriveItem(f); // carpeta → navegar; archivo → vista previa de drive.js
  }
  function download(f) {
    const a = document.createElement('a');
    a.href = 'api/index.php?path=' + encodeURIComponent('drive/content') + '&id=' + encodeURIComponent(f.id) + '&download=1';
    a.download = f.name || '';
    document.body.appendChild(a); a.click(); a.remove();
    toast(T('app.download_started_2') + (f.name || ''));
  }

  function summarize(res, okKey) {
    const rs = (res && res.results) || [];
    const failed = rs.filter((r) => !r.ok).length;
    const okN = rs.length - failed;
    if (okN) toast(T(okKey, okN));
    if (failed) toast(T('fx.trash.someFailed', failed), 'error');
  }

  function trashItems(ids) {
    confirmModal(T('files.deleteFromDrive'), T('fx.trashConfirm', ids.length), T('fx.act.trash'), async () => {
      try {
        const res = await B.ctx.withLoader(T('app.deleting'), () => post('delete', { ids })); // drive/delete envía a la papelera
        const failed = ((res && res.results) || []).filter((r) => !r.ok).length;
        if (failed) toast(T('fx.trash.someFailed', failed), 'error'); else toast(T('fx.trashed'));
        resetDriveCache();
        loadView(false);
      } catch (e) { toast(errText(e), 'error'); }
    });
  }

  async function restore(ids) {
    if (!ids.length) return toast(T('fx.trash.selectFirst'), 'error');
    try {
      const res = await B.ctx.withLoader(T('fx.loading'), () => post('restore', { ids }));
      summarize(res, 'fx.trash.restored');
      resetDriveCache();
      loadView(false);
    } catch (e) { toast(errText(e), 'error'); }
  }

  function purge(ids) {
    if (!ids.length) return toast(T('fx.trash.selectFirst'), 'error');
    confirmModal(T('fx.trash.purgeTitle'), T('fx.trash.purgeConfirm', ids.length), T('fx.trash.purge'), async () => {
      try {
        const res = await B.ctx.withLoader(T('fx.loading'), () => post('purge', { ids }));
        summarize(res, 'fx.trash.purged');
        resetDriveCache();
        loadView(false);
      } catch (e) { toast(errText(e), 'error'); }
    });
  }

  function emptyTrash() {
    confirmModal(T('fx.trash.emptyTitle'), T('fx.trash.emptyConfirm'), T('fx.trash.emptyAll'), async () => {
      try {
        await B.ctx.withLoader(T('fx.loading'), () => post('empty-trash', { confirm: true }));
        toast(T('fx.trash.emptied'));
        resetDriveCache();
        loadView(false);
      } catch (e) { toast(errText(e), 'error'); }
    });
  }

  /* ---------- menú contextual / tres puntos ---------- */
  function ctxMenu(x, y, id) {
    document.getElementById('fxCtx') && document.getElementById('fxCtx').remove();
    const f = fileById(id);
    if (!f) return;
    let items;
    if (S.view === 'trash' && f.hidden) items = [['restore', T('files.show')]];
    else if (S.view === 'trash') items = [['restore', T('fx.act.restore')], ['purge', T('fx.act.purge'), true]];
    else {
      items = [];
      if (f.type === 'folder') items.push(['open', T('fx.act.open')]); else items.push(['download', T('fx.act.download')]);
      if (f.foreign) items.push(['lphide', T('files.hide')]); else items.push(['share', T('fx.act.share')], ['trash', T('fx.act.trash'), true]);
    }
    const menu = document.createElement('div');
    menu.id = 'fxCtx'; menu.className = 'context-menu'; menu.setAttribute('role', 'menu');
    menu.style.left = Math.max(8, Math.min(x, innerWidth - 220)) + 'px'; menu.style.top = Math.max(8, Math.min(y, innerHeight - 40 * items.length - 20)) + 'px';
    menu.innerHTML = items.map((it) => '<button type="button" role="menuitem" data-act="' + it[0] + '"' + (it[2] ? ' class="danger"' : '') + '>' + esc(it[1]) + '</button>').join('');
    document.body.appendChild(menu);
    const close = () => menu.remove();
    setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
    menu.querySelectorAll('button').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); close(); runAction(b.dataset.act, id); }; });
    const first = menu.querySelector('button'); if (first) first.focus();
  }

  /**
   * Menú ⋮ / clic derecho de una CARPETA en Mis archivos (los archivos ya tienen el suyo en drive.js / convert.js).
   * Las acciones reutilizan los botones de la barra de selección (que app.js ya enlaza con cada función), así no se duplica
   * ninguna lógica. Cambiar el icono de la carpeta vive en Renombrar.
   */
  function folderMenu(anchor, file) {
    ['fxFolderMenu', 'convMenu', 'fileCtx', 'fxCtx'].forEach((id) => { const el = document.getElementById(id); if (el) el.remove(); });
    const item = (icon, label, act, danger?) => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.act = act; b.setAttribute('role', 'menuitem');
      if (danger) b.className = 'danger';
      const ic = document.createElement('span'); ic.className = 'material-symbols-outlined'; ic.setAttribute('aria-hidden', 'true'); ic.textContent = icon;
      const tx = document.createElement('span'); tx.textContent = label;
      b.append(ic, tx);
      return b;
    };
    const menu = document.createElement('div');
    menu.id = 'fxFolderMenu'; menu.className = 'context-menu conv-menu'; menu.setAttribute('role', 'menu');
    menu.append(
      item('swap_horiz', T('conv.convert'), 'convert'), item('compress', T('conv.compress'), 'compress'),
      Object.assign(document.createElement('div'), { className: 'conv-menu-sep' }),
      item('star', T(file.starred ? 'fx.act.unstar' : 'fx.act.star'), 'star'),
      item('download', T('common.download'), 'download'), item('edit', T('common.rename'), 'rename'), ...(file.foreign ? [item('visibility_off', T('files.hide'), 'lphide')] : [item('link', T('files.share'), 'lpshare'), item('delete', T('common.delete'), 'delete', true)])
    );
    document.body.appendChild(menu);
    // Posición: bajo el botón ⋮ (alineado a su derecha) o en el puntero; si no cabe, se voltea
    const mw = menu.offsetWidth; const mh = menu.offsetHeight;
    let left; let top;
    if (anchor && anchor.getBoundingClientRect) {
      const r = anchor.getBoundingClientRect();
      left = r.right - mw; top = r.bottom + 4;
      if (top + mh > innerHeight - 8) top = r.top - mh - 4;
    } else { left = anchor.x; top = anchor.y; }
    menu.style.left = Math.max(8, Math.min(left, innerWidth - mw - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(top, innerHeight - mh - 8)) + 'px';
    const off = () => { menu.remove(); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', off); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); off(); } };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', off);
    setTimeout(() => document.addEventListener('click', off, { once: true }), 0);
    menu.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-act]');
      if (!b) return;
      e.stopPropagation(); off();
      if (b.dataset.act === 'star') { B.m.setStarred([file.id], !file.starred); return; }
      const st = state();
      st.selectedFiles.clear(); st.selectedFiles.add(file.id);
      if (B.m.updateSelectionBar) B.m.updateSelectionBar();
      const target = { convert: 'selConvertBtn', compress: 'selCompressBtn', download: 'selDownloadBtn', rename: 'selRenameBtn', delete: 'selDeleteBtn' }[b.dataset.act];
      if (target && $(target)) $(target).click();
    });
    const first = menu.querySelector('button'); if (first) first.focus();
  }

  window.lpShare = (id, name) => openShare((state().driveFiles || []).find((x) => x.id === id) || { id, name, type: 'file' });
  function addShareToCtx(menu) {
    return; // «Compartir» ya está en el menú de drive.js
    const f = (state().driveFiles || []).find((x) => x.id === S.ctxId);
    if (!f || menu.querySelector('[data-act="fxshare"]')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.act = 'fxshare'; b.textContent = T('fx.act.share');
    menu.insertBefore(b, menu.querySelector('button.danger') || null);
    b.onclick = (e) => { e.stopPropagation(); menu.remove(); openShare(f); };
  }

  /* ---------- filtros y búsqueda ---------- */
  function togglePop(force?) {
    const p = $('fxPop');
    if (!p) return;
    const open = typeof force === 'boolean' ? force : p.hidden;
    p.hidden = !open;
    $('fxFilterBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) $('fxType').focus();
  }
  const popErr = (key) => { const e = $('fxErr'); e.textContent = key ? T(key) : ''; e.hidden = !key; return !key; };

  function activeFilters() {
    let n = 0;
    if (($('fxType') as HTMLInputElement).value) n++;
    if (($('fxFrom') as HTMLInputElement).value) n++;
    if (($('fxTo') as HTMLInputElement).value) n++;
    if (($('fxMin') as HTMLInputElement).value.trim() || ($('fxMax') as HTMLInputElement).value.trim()) n++;
    return n;
  }
  function updateBadge() {
    const n = activeFilters();
    const b = $('fxBadge');
    b.hidden = n === 0; b.textContent = String(n);
  }
  function clearFilters() {
    ($('fxPop') as HTMLFormElement).reset(); popErr('');
    const s = $('filesSearch'); if (s) (s as HTMLInputElement).value = '';
    updateBadge();
    if (S.view === 'search') setView('mine');
    else togglePop(false);
  }

  function parseSize(id) {
    const raw = ($(id) as HTMLInputElement).value.trim().replace(',', '.');
    if (!raw) return { v: '' };
    if (!/^\d+(\.\d+)?$/.test(raw)) return { bad: true };
    const n = Math.round(parseFloat(raw) * parseInt(($('fxUnit') as HTMLInputElement).value, 10));
    return (n >= 0 && String(n).length <= 13) ? { v: String(n) } : { bad: true };
  }
  const validDate = (s) => {
    if (!s) return true;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 1990 && +m[1] <= 2100;
  };

  /** Texto = el campo de búsqueda de siempre. Mismas reglas que el servidor (que las vuelve a validar). */
  function submitSearch(fromEnter?) {
    const q = ((($('filesSearch') || {}) as HTMLInputElement).value || '').trim();
    const type = ($('fxType') as HTMLInputElement).value;
    const from = ($('fxFrom') as HTMLInputElement).value; const to = ($('fxTo') as HTMLInputElement).value;
    const min = parseSize('fxMin'); const max = parseSize('fxMax');
    const hasSize = min.v !== '' || max.v !== '';
    if (fromEnter && !q && !type && !from && !to && !hasSize) return; // Intro con todo vacío: no hace nada
    if (TYPES.indexOf(type) < 0 && type !== '') return popErr('fx.err.bad_filter');
    const fail = (key) => { if (fromEnter) togglePop(true); return popErr(key); };
    if (!validDate(from) || !validDate(to)) return fail('fx.err.date');
    if (from && to && from > to) return fail('fx.err.dateOrder');
    if (min.bad || max.bad) return fail('fx.err.size');
    if (min.v !== '' && max.v !== '' && Number(min.v) > Number(max.v)) return fail('fx.err.sizeOrder');
    if (hasSize && type === 'folder') return fail('fx.err.foldersSize');
    if (!q && !type && !from && !to && !hasSize) return fail('fx.err.criteria');
    popErr('');
    S.query = { q, in: 'both', types: type, from, to, minSize: min.v, maxSize: max.v, scope: ($('fxScope') as HTMLInputElement).value, folderId: state().driveFolderId || 'root' };
    togglePop(false);
    setView('search');
  }

  /* ---------- Compartir enlace ---------- */
  async function openShare(file) {
    B.ctx.showModal(T('fx.share.title'), '<p class="fx-share-file">' + esc(file.name) + '</p><p class="fx-muted">' + esc(T('fx.share.loading')) + '</p>',
      '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>');
    $('fxShClose').onclick = B.ctx.hideModal;
    try {
      const d = await getJson('share', { id: file.id });
      renderShare(file, d.share);
    } catch (e) {
      B.ctx.showModal(T('fx.share.title'), '<p class="fx-error">' + esc(errText(e)) + '</p>', '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>');
      $('fxShClose').onclick = B.ctx.hideModal;
    }
  }

  function renderShare(file, sh) {
    const known = sh.level !== 'unknown';
    const link = safeUrl(sh.webViewLink);
    const locked = !known || sh.canShare === false;
    const body =
      '<p class="fx-share-file" title="' + esc(file.name) + '">' + esc(file.name) + '</p>' +
      (!known ? '<p class="fx-error">' + esc(T('fx.err.share_unknown')) + '</p>' : (sh.canShare === false ? '<p class="fx-error">' + esc(T('fx.err.share_forbidden')) + '</p>' : '')) +
      '<div class="fx-levels" role="radiogroup" aria-label="' + esc(T('fx.share.title')) + '">' +
      LEVELS.map((l) => '<label class="fx-level' + (sh.level === l ? ' on' : '') + (locked ? ' disabled' : '') + '"><input type="radio" name="fxLevel" value="' + l + '"' + (sh.level === l ? ' checked' : '') + (locked ? ' disabled' : '') + '><span>' + esc(T('fx.share.lvl.' + l)) + '</span></label>').join('') +
      '</div>' +
      (link ? '<div class="fx-link"><input type="text" readonly id="fxLinkInput" value="' + esc(link) + '" aria-label="' + esc(T('fx.share.copy')) + '"><button type="button" class="secondary-btn" id="fxCopy">' + esc(T('fx.share.copy')) + '</button></div>' : '<p class="fx-muted">' + esc(T('fx.share.noLink')) + '</p>');
    const footer =
      '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>' +
      (sh.level !== 'restricted' && known ? '<button type="button" class="ghost-btn danger" id="fxShStop"' + (locked ? ' disabled' : '') + '>' + esc(T('fx.share.stop')) + '</button>' : '') +
      '<button type="button" class="primary-btn" id="fxShApply"' + (locked ? ' disabled' : '') + '>' + esc(T('fx.share.apply')) + '</button>';
    B.ctx.showModal(T('fx.share.title'), body, footer);
    document.querySelectorAll('input[name="fxLevel"]').forEach((r) => r.addEventListener('change', () => {
      document.querySelectorAll('.fx-level').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
    }));
    $('fxShClose').onclick = B.ctx.hideModal;
    if ($('fxCopy')) $('fxCopy').onclick = () => copyLink(link);
    if ($('fxShStop')) $('fxShStop').onclick = () => applyShare(file, sh, 'restricted', false);
    $('fxShApply').onclick = () => {
      const sel = document.querySelector('input[name="fxLevel"]:checked');
      const lvl = sel ? (sel as HTMLInputElement).value : sh.level;
      if (lvl === sh.level) { B.ctx.hideModal(); return; }
      if (lvl === 'edit') return renderEditWarning(file, sh);
      applyShare(file, sh, lvl, false);
    };
  }

  /** Aviso obligatorio antes de conceder edición a cualquiera con el enlace. */
  function renderEditWarning(file, sh) {
    B.ctx.showModal(T('fx.share.warnTitle'), '<p>' + esc(T('fx.share.warnBody', file.name)) + '</p>',
      '<button type="button" class="ghost-btn" id="fxWBack">' + esc(T('fx.share.back')) + '</button>' +
      '<button type="button" class="ghost-btn danger" id="fxWOk">' + esc(T('fx.share.warnConfirm')) + '</button>');
    $('fxWBack').onclick = () => renderShare(file, sh);
    $('fxWOk').onclick = () => applyShare(file, sh, 'edit', true);
  }

  async function applyShare(file, prev, level, confirmEdit) {
    try {
      const res = await B.ctx.withLoader(T('fx.loading'), () => post('share', { id: file.id, level, confirmEdit: confirmEdit === true }));
      toast(level === 'restricted' ? T('fx.share.stopped') : T('fx.share.updated'));
      renderShare(file, res.share);
    } catch (e) {
      toast(errText(e), 'error');
      // Si Google no aplicó el cambio, se muestra el estado REAL devuelto por el servidor, nunca el solicitado
      renderShare(file, (e && e.data && e.data.share) || prev);
    }
  }

  async function copyLink(link) {
    try {
      await navigator.clipboard.writeText(link);
      toast(T('fx.share.copied'));
    } catch (_) {
      const inp = $('fxLinkInput');
      if (inp) { inp.focus(); (inp as HTMLInputElement).select(); }
      toast(T('fx.share.copyFail'), 'error');
    }
  }

  /* ---------- punto de entrada (ext.js) ---------- */
  function whenBridge() {
    if (window.LPDriveBridge) return Promise.resolve(window.LPDriveBridge);
    return new Promise((resolve) => document.addEventListener('lp:drive-ready', () => resolve(window.LPDriveBridge), { once: true }));
  }
  function mount(rootEl) {
    root = rootEl;
    if (built) return;
    whenBridge().then((b) => { B = b; if (!built) build(); });
  }

  window.LPFilesExt = { mount };
})();
