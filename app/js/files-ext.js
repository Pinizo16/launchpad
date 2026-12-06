/**
 * Launchpad — Archivos (bloque C): vistas Papelera y Archivos grandes, búsqueda con filtros y «Compartir enlace».
 * Módulo opcional cargado por ext.js cuando se abre la vista Archivos (js + css + i18n/filesx.*.json).
 * Servidor: api/_x_drive_views.php (drive/trash, restore, purge, empty-trash, large, storage, search, share).
 *
 * Integración con drive.js sin tocar app.js ni drive.js: ext.js publica window.LPDriveBridge = { ctx, m } al crearse el
 * módulo de Drive (ctx = utilidades de app.js; m = sus funciones). Este módulo:
 *   - pinta sus vistas en la MISMA tabla (#filesBody) y reutiliza la vista previa/navegación de drive.js;
 *   - envuelve m.loadDriveFolder / m.renderFiles / m.driveDeleteSelected para que los atajos y recargas de app.js
 *     (Ctrl+R, Supr, Retroceso…) respeten la vista activa;
 *   - añade «Compartir enlace» al menú contextual (#fileCtx) de Mis archivos.
 * Todo texto externo se escapa; los enlaces solo se aceptan si son http(s).
 */
(function () {
  'use strict';

  const TYPES = ['folder', 'document', 'spreadsheet', 'presentation', 'pdf', 'image', 'video', 'audio', 'archive'];
  const LEVELS = ['restricted', 'view', 'comment', 'edit'];
  const T = (k, ...a) => window.LPI18n.t(k, ...a);

  const S = { view: 'mine', list: [], next: null, query: null, skipped: 0, scope: '', sel: new Set(), seq: 0, loading: false, ctxId: null, folderForSearch: 'root' };
  let root = null;
  let B = null;       // { ctx, m } de drive.js
  let built = false;
  const orig = {};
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
  const toast = (m, kind) => B.ctx.toast(m, kind);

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

  /* ---------- construcción de la interfaz ---------- */
  function build() {
    built = true;
    const crumb = $('filesBreadcrumb');
    const bar = document.createElement('div');
    bar.className = 'fx-bar';
    bar.innerHTML =
      '<div class="fx-tabs" role="tablist" aria-label="' + esc(T('fx.tabs.label')) + '">' +
      ['mine', 'trash', 'large'].map((v) => '<button type="button" role="tab" class="fx-tab" data-fxview="' + v + '" aria-selected="false">' + esc(T('fx.view.' + v)) + '</button>').join('') +
      '</div>' +
      '<button type="button" class="secondary-btn" id="fxSearchToggle" aria-expanded="false" aria-controls="fxSearchPanel"><span class="material-symbols-outlined" aria-hidden="true">manage_search</span> <span>' + esc(T('fx.search.open')) + '</span></button>';
    crumb.parentNode.insertBefore(bar, crumb);

    const panel = document.createElement('form');
    panel.id = 'fxSearchPanel'; panel.className = 'fx-search'; panel.hidden = true; panel.noValidate = true;
    panel.setAttribute('aria-label', T('fx.search.title'));
    panel.innerHTML =
      '<div class="fx-grid">' +
      '<label class="fx-f fx-wide"><span>' + esc(T('fx.search.text')) + '</span><input type="search" id="fxQ" maxlength="100" placeholder="' + esc(T('fx.search.textPh')) + '" autocomplete="off"></label>' +
      '<label class="fx-f"><span>' + esc(T('fx.search.in')) + '</span><select id="fxIn"><option value="both">' + esc(T('fx.in.both')) + '</option><option value="name">' + esc(T('fx.in.name')) + '</option><option value="content">' + esc(T('fx.in.content')) + '</option></select></label>' +
      '<label class="fx-f"><span>' + esc(T('fx.search.scope')) + '</span><select id="fxScope"><option value="all">' + esc(T('fx.scope.all')) + '</option><option value="folder">' + esc(T('fx.scope.folder')) + '</option></select></label>' +
      '<label class="fx-f"><span>' + esc(T('fx.search.from')) + '</span><input type="date" id="fxFrom"></label>' +
      '<label class="fx-f"><span>' + esc(T('fx.search.to')) + '</span><input type="date" id="fxTo"></label>' +
      '<div class="fx-f"><label for="fxMin">' + esc(T('fx.search.minSize')) + '</label><div class="fx-inline"><input type="text" inputmode="decimal" id="fxMin" size="6"><select id="fxMinU" aria-label="' + esc(T('fx.search.minSize')) + '">' + unitOpts() + '</select></div></div>' +
      '<div class="fx-f"><label for="fxMax">' + esc(T('fx.search.maxSize')) + '</label><div class="fx-inline"><input type="text" inputmode="decimal" id="fxMax" size="6"><select id="fxMaxU" aria-label="' + esc(T('fx.search.maxSize')) + '">' + unitOpts() + '</select></div></div>' +
      '</div>' +
      '<fieldset class="fx-types"><legend>' + esc(T('fx.search.types')) + '</legend>' +
      TYPES.map((k) => '<label class="fx-chk"><input type="checkbox" name="fxType" value="' + k + '"> <span>' + esc(T('fx.type.' + k)) + '</span></label>').join('') + '</fieldset>' +
      '<p class="fx-note" id="fxScopeNote" hidden>' + esc(T('fx.search.scopeNote')) + '</p>' +
      '<p class="fx-error" id="fxSearchErr" role="alert" hidden></p>' +
      '<div class="fx-btns"><button type="submit" class="primary-btn">' + esc(T('fx.search.submit')) + '</button><button type="button" class="secondary-btn" id="fxClear">' + esc(T('fx.search.clear')) + '</button></div>';
    crumb.parentNode.insertBefore(panel, crumb);

    const storage = document.createElement('div');
    storage.id = 'fxStorage'; storage.className = 'fx-storage'; storage.hidden = true;
    crumb.parentNode.insertBefore(storage, crumb);

    const acts = document.createElement('div');
    acts.id = 'fxActions'; acts.className = 'fx-actions'; acts.hidden = true;
    acts.innerHTML = '<button type="button" class="secondary-btn" id="fxRestoreBtn"><span class="material-symbols-outlined" aria-hidden="true">restore_from_trash</span> ' + esc(T('fx.trash.restore')) + '</button>' +
      '<button type="button" class="danger-btn" id="fxPurgeBtn"><span class="material-symbols-outlined" aria-hidden="true">delete_forever</span> ' + esc(T('fx.trash.purge')) + '</button>' +
      '<button type="button" class="danger-btn" id="fxEmptyBtn"><span class="material-symbols-outlined" aria-hidden="true">delete_sweep</span> ' + esc(T('fx.trash.emptyAll')) + '</button>' +
      '<span class="fx-hint">' + esc(T('fx.trash.hint')) + '</span>';
    crumb.parentNode.insertBefore(acts, crumb);

    const wrap = root.querySelector('.files-table-wrap');
    const more = document.createElement('div');
    more.className = 'fx-more'; more.hidden = true;
    more.innerHTML = '<button type="button" class="secondary-btn" id="fxMore">' + esc(T('fx.more')) + '</button><span class="fx-skipped" id="fxSkipped"></span>';
    wrap.parentNode.insertBefore(more, wrap.nextSibling);

    bindEvents(bar, panel);
    hookDrive();
    setView('mine', { noLoad: true });
  }
  const unitOpts = () => '<option value="1024">' + esc(T('fx.unit.kb')) + '</option><option value="1048576" selected>' + esc(T('fx.unit.mb')) + '</option><option value="1073741824">' + esc(T('fx.unit.gb')) + '</option>';

  function bindEvents(bar, panel) {
    bar.querySelectorAll('.fx-tab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.fxview)));
    $('fxSearchToggle').addEventListener('click', () => toggleSearch());
    panel.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
    $('fxClear').addEventListener('click', () => {
      panel.reset(); $('fxSearchErr').hidden = true;
      if (S.view === 'search') setView('mine');
    });
    $('fxScope').addEventListener('change', syncScopeNote);
    $('fxMore').addEventListener('click', () => loadView(true));
    $('fxRestoreBtn').addEventListener('click', () => restore([...S.sel]));
    $('fxPurgeBtn').addEventListener('click', () => purge([...S.sel]));
    $('fxEmptyBtn').addEventListener('click', emptyTrash);

    const body = $('filesBody');
    body.addEventListener('click', (e) => {
      if (S.view === 'mine') return;
      const btn = e.target.closest('.fx-act');
      const row = e.target.closest('tr[data-id]');
      if (!row) return;
      if (btn) { e.stopPropagation(); runAction(btn.dataset.fx, row.dataset.id); return; }
      selectRow(row, e.ctrlKey || e.metaKey);
    });
    body.addEventListener('dblclick', (e) => {
      if (S.view === 'mine' || S.view === 'trash') return;
      const row = e.target.closest('tr[data-id]');
      if (row) runAction('open', row.dataset.id);
    });
    body.addEventListener('keydown', (e) => {
      if (S.view === 'mine') return;
      const row = e.target.closest('tr[data-id]');
      if (!row || e.target !== row) return;
      if (e.key === 'Enter' && S.view !== 'trash') { e.preventDefault(); runAction('open', row.dataset.id); }
      if (e.key === ' ') { e.preventDefault(); selectRow(row, true); }
    });
    // Menú contextual: en las vistas propias se pinta uno nuevo; en Mis archivos se completa el de drive.js
    document.addEventListener('contextmenu', (e) => {
      const row = e.target.closest && e.target.closest('#filesBody tr[data-id]');
      if (!row || !root.contains(row)) return;
      if (S.view === 'mine') { S.ctxId = row.dataset.id; return; }
      e.preventDefault();
      if (!S.sel.has(row.dataset.id)) selectRow(row, false);
      ctxMenu(e.clientX, e.clientY, row.dataset.id);
    }, true);
    new MutationObserver((muts) => {
      muts.forEach((mu) => mu.addedNodes.forEach((n) => { if (n.id === 'fileCtx' && S.view === 'mine' && S.ctxId) addShareToCtx(n); }));
    }).observe(document.body, { childList: true });
  }

  /** Envuelve las funciones de drive.js que app.js llama (callDrive) para respetar la vista activa. */
  function hookDrive() {
    const m = B.m;
    ['loadDriveFolder', 'renderFiles', 'driveDeleteSelected'].forEach((k) => { orig[k] = m[k]; });
    m.loadDriveFolder = function (id, opts) {
      if (S.view !== 'mine') {
        if (opts && opts.force) return refresh();   // Ctrl+R, botón actualizar: recarga la vista actual
        setView('mine', { noLoad: true });          // navegación (Retroceso, migas…): vuelve a Mis archivos
      }
      return orig.loadDriveFolder.apply(m, arguments);
    };
    m.renderFiles = function () { return S.view !== 'mine' ? refresh() : orig.renderFiles.apply(m, arguments); };
    m.driveDeleteSelected = function () {
      if (S.view === 'mine') return orig.driveDeleteSelected.apply(m, arguments);
      if (!S.sel.size) return undefined;
      return S.view === 'trash' ? purge([...S.sel]) : trashItems([...S.sel]);
    };
  }

  /* ---------- vistas ---------- */
  function setView(v, opts) {
    opts = opts || {};
    S.view = v; S.sel.clear(); S.seq++;
    root.classList.toggle('fx-alt', v !== 'mine');
    ['trash', 'large', 'search'].forEach((k) => root.classList.toggle('fx-v-' + k, v === k));
    root.querySelectorAll('.fx-tab').forEach((b) => {
      const on = b.dataset.fxview === v;
      b.setAttribute('aria-selected', on ? 'true' : 'false'); b.classList.toggle('active', on); b.tabIndex = on ? 0 : -1;
    });
    $('fxActions').hidden = v !== 'trash';
    $('fxStorage').hidden = v !== 'trash' && v !== 'large';
    $('fxMore').parentNode.hidden = true;
    if (v === 'mine') {
      if (!opts.noLoad) orig.loadDriveFolder.call(B.m, state().driveFolderId || 'root');
      return;
    }
    if (v !== 'search') toggleSearch(false);
    state().selectedFiles.clear();
    loadView(false);
  }

  function refresh() { return S.view === 'mine' ? orig.loadDriveFolder.call(B.m, state().driveFolderId || 'root', { force: true }) : loadView(false); }

  function crumb() {
    const el = $('filesBreadcrumb');
    let label = '';
    if (S.view === 'trash') label = T('fx.trash.crumb');
    else if (S.view === 'large') label = T('fx.large.crumb');
    else label = S.query && S.query.q ? T('fx.search.results', S.query.q) : T('fx.search.resultsFilters');
    el.innerHTML = '<button type="button" class="crumb link" id="fxHome">' + esc(T('fx.home')) + '</button><span class="crumb-sep">/</span><span class="crumb current">' + esc(label) + '</span>';
    $('fxHome').onclick = () => setView('mine');
  }

  async function loadView(more) {
    const my = ++S.seq;
    const body = $('filesBody');
    if (!more) {
      S.list = []; S.next = null; S.skipped = 0;
      crumb();
      body.innerHTML = '<tr><td colspan="4" class="files-loading">' + esc(T('fx.loading')) + '</td></tr>';
      $('fxMore').parentNode.hidden = true;
    }
    S.loading = true;
    try {
      const params = more ? { pageToken: S.next } : {};
      let data;
      if (S.view === 'trash') data = await getJson('trash', params);
      else if (S.view === 'large') data = await getJson('large', params);
      else data = await getJson('search', Object.assign({}, S.query, params));
      if (my !== S.seq) return;
      S.list = more ? S.list.concat(data.files || []) : (data.files || []);
      S.next = data.nextPageToken || null;
      S.skipped += data.noSizeSkipped || 0;
      S.scope = data.scope || S.scope;
      render();
      if (S.view === 'trash' || S.view === 'large') loadStorage(my);
    } catch (e) {
      if (my !== S.seq) return;
      if (!more) body.innerHTML = '<tr><td colspan="4" class="fx-error">' + esc(errText(e)) + '</td></tr>';
      else toast(errText(e), 'error');
    } finally { if (my === S.seq) S.loading = false; }
  }

  async function loadStorage(my) {
    const el = $('fxStorage');
    try {
      const d = await getJson('storage');
      if (my !== S.seq) return;
      const parts = [];
      let pct = null;
      if (d.limit && d.usage != null) {
        pct = Math.min(100, Math.round((d.usage / d.limit) * 100));
        parts.push(T('fx.storage.used', fmtBytes(d.usage), fmtBytes(d.limit)));
      } else if (d.usage != null) parts.push(T('fx.storage.unlimited', fmtBytes(d.usage)));
      if (d.usageInTrash) parts.push(T('fx.storage.trash', fmtBytes(d.usageInTrash)));
      if (!parts.length) { el.hidden = true; return; }
      el.innerHTML = (pct != null
        ? '<div class="fx-meter" role="progressbar" aria-label="' + esc(T('fx.storage.aria')) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><div class="fx-meter-fill' + (pct >= 90 ? ' high' : '') + '" style="width:' + pct + '%"></div></div>'
        : '') + '<div class="fx-storage-text">' + esc(parts.join(' · ')) + '</div>';
      el.hidden = false;
    } catch (_) { el.hidden = true; } // la barra es informativa: si falla, la lista sigue siendo útil
  }

  function actionsFor(f) {
    const b = (act, icon, label, cls) => '<button type="button" class="icon-btn fx-act' + (cls ? ' ' + cls : '') + '" data-fx="' + act + '" title="' + esc(label) + '" aria-label="' + esc(label) + '"><span class="material-symbols-outlined" aria-hidden="true">' + icon + '</span></button>';
    if (S.view === 'trash') return b('restore', 'restore_from_trash', T('fx.act.restore')) + b('purge', 'delete_forever', T('fx.act.purge'), 'danger');
    const isFolder = f.type === 'folder';
    return b('open', isFolder ? 'folder_open' : 'visibility', T('fx.act.open')) + (isFolder ? '' : b('download', 'download', T('fx.act.download'))) +
      b('share', 'link', T('fx.act.share')) + b('trash', 'delete', T('fx.act.trash'));
  }

  function render() {
    const body = $('filesBody');
    if (!S.list.length) {
      const key = S.view === 'trash' ? 'fx.trash.empty' : (S.view === 'large' ? 'fx.large.empty' : 'fx.search.empty');
      body.innerHTML = '<tr><td colspan="4" class="u-dim">' + esc(T(key)) + '</td></tr>';
    } else {
      body.innerHTML = S.list.map((f) => {
        const isFolder = f.type === 'folder';
        let sizeTxt = '—'; let sizeTitle = '';
        if (S.view === 'large') {
          const q = f.quotaBytes != null ? f.quotaBytes : (f.hasSize ? f.size : null);
          sizeTxt = q != null ? fmtBytes(q) : '—';
          if (!f.hasSize && !q) sizeTitle = T('fx.noSizeKnown');
        } else if (!isFolder) {
          if (f.hasSize) sizeTxt = fmtBytes(f.size); else sizeTitle = T('fx.noSizeKnown');
        }
        const dateIso = S.view === 'trash' ? (f.trashedTime || f.modified) : f.modified;
        return '<tr class="' + (isFolder ? 'folder-row' : 'file-row') + (S.sel.has(f.id) ? ' selected' : '') + '" data-id="' + esc(f.id) + '" tabindex="0">' +
          '<td class="file-name-cell"><span class="name-inner"><span class="material-symbols-outlined ' + (isFolder ? 'folder-icon' : 'file-icon') + '" aria-hidden="true">' + (isFolder ? 'folder' : 'draft') + '</span><span>' + esc(f.name) + '</span></span></td>' +
          '<td class="size-cell"' + (sizeTitle ? ' title="' + esc(sizeTitle) + '"' : '') + '>' + esc(sizeTxt) + '</td>' +
          '<td>' + esc(fmtDate(dateIso)) + '</td>' +
          '<td class="col-actions"><div class="file-actions">' + actionsFor(f) + '</div></td></tr>';
      }).join('');
    }
    $('fxMore').parentNode.hidden = !S.next && !S.skipped;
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
    if ($('fxRestoreBtn')) { $('fxRestoreBtn').disabled = none; $('fxPurgeBtn').disabled = none; }
  }

  /* ---------- acciones sobre elementos ---------- */
  const fileById = (id) => S.list.find((f) => f.id === id);

  function runAction(act, id) {
    const f = fileById(id);
    if (!f) return;
    if (act === 'open') return openItem(f);
    if (act === 'download') return download(f);
    if (act === 'share') return openShare(f);
    if (act === 'trash') return trashItems(S.sel.has(id) && S.sel.size > 1 ? [...S.sel] : [id]);
    if (act === 'restore') return restore(S.sel.has(id) && S.sel.size > 1 ? [...S.sel] : [id]);
    if (act === 'purge') return purge(S.sel.has(id) && S.sel.size > 1 ? [...S.sel] : [id]);
  }
  function openItem(f) {
    if (f.type === 'folder') {
      // Se entra en la carpeta desde la raíz: Drive no devuelve la ruta completa en los resultados
      setView('mine', { noLoad: true });
      state().driveStack = [{ id: 'root', name: T('files.myDrive') }];
      B.m.openDriveItem(f);
      return;
    }
    B.m.openDriveItem(f); // vista previa de drive.js
  }
  function download(f) {
    const a = document.createElement('a');
    a.href = 'api/index.php?path=' + encodeURIComponent('drive/content') + '&id=' + encodeURIComponent(f.id) + '&download=1';
    a.download = f.name || '';
    document.body.appendChild(a); a.click(); a.remove();
    toast(T('app.download_started_2') + (f.name || ''));
  }

  function summarize(res, okKey, ids) {
    const rs = (res && res.results) || [];
    const failed = rs.filter((r) => !r.ok).length;
    const okN = rs.length - failed;
    if (okN) toast(T(okKey, okN));
    if (failed) toast(T('fx.trash.someFailed', failed), 'error');
    return ids;
  }

  function trashItems(ids) {
    confirmModal(T('files.deleteFromDrive'), T('fx.trashConfirm', ids.length), T('fx.act.trash'), async () => {
      try {
        const res = await B.ctx.withLoader(T('app.deleting'), () => post('delete', { ids })); // drive/delete envía a la papelera
        const rs = (res && res.results) || [];
        const failed = rs.filter((r) => !r.ok).length;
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
      summarize(res, 'fx.trash.restored', ids);
      resetDriveCache();
      loadView(false);
    } catch (e) { toast(errText(e), 'error'); }
  }

  function purge(ids) {
    if (!ids.length) return toast(T('fx.trash.selectFirst'), 'error');
    confirmModal(T('fx.trash.purgeTitle'), T('fx.trash.purgeConfirm', ids.length), T('fx.trash.purge'), async () => {
      try {
        const res = await B.ctx.withLoader(T('fx.loading'), () => post('purge', { ids }));
        summarize(res, 'fx.trash.purged', ids);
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

  /* ---------- menú contextual ---------- */
  function ctxMenu(x, y, id) {
    document.getElementById('fxCtx') && document.getElementById('fxCtx').remove();
    const f = fileById(id);
    if (!f) return;
    const items = S.view === 'trash'
      ? [['restore', T('fx.act.restore')], ['purge', T('fx.act.purge'), true]]
      : [['open', T('fx.act.open')]].concat(f.type === 'folder' ? [] : [['download', T('fx.act.download')]], [['share', T('fx.act.share')], ['trash', T('fx.act.trash'), true]]);
    const menu = document.createElement('div');
    menu.id = 'fxCtx'; menu.className = 'context-menu'; menu.setAttribute('role', 'menu');
    menu.style.left = Math.min(x, innerWidth - 220) + 'px'; menu.style.top = Math.min(y, innerHeight - 40 * items.length - 20) + 'px';
    menu.innerHTML = items.map((it) => '<button type="button" role="menuitem" data-act="' + it[0] + '"' + (it[2] ? ' class="danger"' : '') + '>' + esc(it[1]) + '</button>').join('');
    document.body.appendChild(menu);
    const close = () => menu.remove();
    setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
    menu.querySelectorAll('button').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); close(); runAction(b.dataset.act, id); }; });
    const first = menu.querySelector('button'); if (first) first.focus();
  }

  function addShareToCtx(menu) {
    const f = (state().driveFiles || []).find((x) => x.id === S.ctxId);
    if (!f || menu.querySelector('[data-act="fxshare"]')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.act = 'fxshare'; b.textContent = T('fx.act.share');
    const del = menu.querySelector('button.danger');
    menu.insertBefore(b, del || null);
    b.onclick = (e) => { e.stopPropagation(); menu.remove(); openShare(f); };
  }

  /* ---------- búsqueda con filtros ---------- */
  function toggleSearch(force) {
    const p = $('fxSearchPanel');
    const open = typeof force === 'boolean' ? force : p.hidden;
    p.hidden = !open;
    $('fxSearchToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { syncScopeNote(); $('fxQ').focus(); }
  }
  function syncScopeNote() {
    const limited = (S.scope || '') === 'drive.file';
    $('fxScopeNote').hidden = !limited;
  }
  const searchErr = (key) => { const e = $('fxSearchErr'); e.textContent = key ? T(key) : ''; e.hidden = !key; return !key; };

  function parseSize(id, unitId) {
    const raw = $(id).value.trim().replace(',', '.');
    if (!raw) return { v: '' };
    if (!/^\d+(\.\d+)?$/.test(raw)) return { bad: true };
    const n = Math.round(parseFloat(raw) * parseInt($(unitId).value, 10));
    return (n >= 0 && String(n).length <= 13) ? { v: String(n) } : { bad: true };
  }
  const validDate = (s) => {
    if (!s) return true;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 1990 && +m[1] <= 2100;
  };

  /** Mismas reglas que el servidor (que las vuelve a validar). */
  function submitSearch() {
    const q = $('fxQ').value.trim();
    const types = [...document.querySelectorAll('input[name="fxType"]:checked')].map((c) => c.value).filter((v) => TYPES.indexOf(v) >= 0);
    const from = $('fxFrom').value; const to = $('fxTo').value;
    const min = parseSize('fxMin', 'fxMinU'); const max = parseSize('fxMax', 'fxMaxU');
    if (!validDate(from) || !validDate(to)) return searchErr('fx.err.date');
    if (from && to && from > to) return searchErr('fx.err.dateOrder');
    if (min.bad || max.bad) return searchErr('fx.err.size');
    if (min.v !== '' && max.v !== '' && Number(min.v) > Number(max.v)) return searchErr('fx.err.sizeOrder');
    const hasSize = min.v !== '' || max.v !== '';
    if (hasSize && types.length === 1 && types[0] === 'folder') return searchErr('fx.err.foldersSize');
    if (!q && !types.length && !from && !to && !hasSize) return searchErr('fx.err.criteria');
    searchErr('');
    S.query = { q, in: $('fxIn').value, types: types.join(','), from, to, minSize: min.v, maxSize: max.v, scope: $('fxScope').value, folderId: state().driveFolderId || 'root' };
    setView('search');
  }

  /* ---------- Compartir enlace ---------- */
  function levelLabel(l) { return T('fx.share.lvl.' + l); }

  async function openShare(file) {
    const title = T('fx.share.title');
    B.ctx.showModal(title, '<p class="fx-share-file">' + esc(T('fx.share.file', file.name)) + '</p><p>' + esc(T('fx.share.loading')) + '</p>',
      '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>');
    $('fxShClose').onclick = B.ctx.hideModal;
    try {
      const d = await getJson('share', { id: file.id });
      renderShare(file, d.share);
    } catch (e) {
      B.ctx.showModal(title, '<p class="fx-error">' + esc(errText(e)) + '</p>', '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>');
      $('fxShClose').onclick = B.ctx.hideModal;
    }
  }

  function renderShare(file, sh) {
    const known = sh.level !== 'unknown';
    const link = safeUrl(sh.webViewLink);
    const notes = [];
    if (sh.sharedWithPeople) notes.push(T('fx.share.people', sh.sharedWithPeople));
    if (sh.domainAccess) notes.push(T('fx.share.domain'));
    if (!known) notes.push(T('fx.share.unknown'));
    const disabled = (!known || sh.canShare === false) ? ' disabled' : '';
    const body =
      '<p class="fx-share-file">' + esc(T('fx.share.file', file.name)) + '</p>' +
      (known ? '<p class="fx-share-state">' + esc(T('fx.share.current', levelLabel(sh.level))) + '</p>' : '') +
      (sh.canShare === false ? '<p class="fx-error">' + esc(T('fx.err.share_forbidden')) + '</p>' : '') +
      '<fieldset class="fx-levels"' + disabled + '><legend>' + esc(T('fx.share.level')) + '</legend>' +
      LEVELS.map((l) => '<label class="fx-level"><input type="radio" name="fxLevel" value="' + l + '"' + (sh.level === l ? ' checked' : '') + '><span><strong>' + esc(levelLabel(l)) + '</strong><small>' + esc(T('fx.share.lvl.' + l + '.d')) + '</small></span></label>').join('') + '</fieldset>' +
      notes.map((n) => '<p class="fx-note">' + esc(n) + '</p>').join('') +
      (link ? '<div class="fx-link"><input type="text" readonly id="fxLinkInput" value="' + esc(link) + '" aria-label="' + esc(T('fx.share.copy')) + '"><button type="button" class="secondary-btn" id="fxCopy">' + esc(T('fx.share.copy')) + '</button></div>' : '<p class="fx-note">' + esc(T('fx.share.noLink')) + '</p>');
    const footer =
      '<button type="button" class="ghost-btn" id="fxShClose">' + esc(T('common.close')) + '</button>' +
      (sh.level !== 'restricted' && known ? '<button type="button" class="ghost-btn danger" id="fxShStop"' + disabled + '>' + esc(T('fx.share.stop')) + '</button>' : '') +
      '<button type="button" class="primary-btn" id="fxShApply"' + disabled + '>' + esc(T('fx.share.apply')) + '</button>';
    B.ctx.showModal(T('fx.share.title'), body, footer);
    $('fxShClose').onclick = B.ctx.hideModal;
    if ($('fxCopy')) $('fxCopy').onclick = () => copyLink(link);
    if ($('fxShStop')) $('fxShStop').onclick = () => applyShare(file, sh, 'restricted', false);
    $('fxShApply').onclick = () => {
      const sel = document.querySelector('input[name="fxLevel"]:checked');
      const lvl = sel ? sel.value : sh.level;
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
      if (inp) { inp.focus(); inp.select(); }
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
