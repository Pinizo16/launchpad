/**
 * Launchpad — Datos (bloque E3): exportar, crear copias de seguridad en Drive y restaurarlas.
 * Módulo opcional cargado por ext.js al abrir la vista Actividad (js + css + i18n/datax.*.json).
 * Servidor: api/_x_backup.php (backup/export, create, list, preview, restore). Nada se simula: todo va al servidor.
 * Usa el diálogo y los avisos de la aplicación a través del mismo DOM (#modalOverlay, #toastContainer).
 * Todo texto externo (nombres de archivo de Drive, mensajes) se escapa antes de insertarse.
 */
(function () {
  'use strict';

  const T = (k, ...a) => window.LPI18n.t(k, ...a);
  const lang = () => ((window.LPI18n && window.LPI18n.getLang && window.LPI18n.getLang()) || document.documentElement.lang || 'es');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const RES = ['links', 'sections', 'pinned', 'usage', 'history', 'searches', 'groups', 'config', 'planner', 'notes', 'tasks', 'countdowns', 'focus', 'zones', 'news', 'chats'];

  let host = null; let built = false; let busy = false; let returnFocus = null;

  /* ---------- utilidades ---------- */
  function toast(msg, type) {
    const c = $('toastContainer');
    if (!c) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'success');
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }
  function fmtBytes(n) {
    if (!n) return '—';
    const u = ['B', 'KB', 'MB', 'GB']; let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtDate(iso) {
    const t = Date.parse(iso || '');
    return isNaN(t) ? '—' : new Intl.DateTimeFormat(lang(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t));
  }
  function errText(e) {
    const code = e && e.data && e.data.code;
    const key = code ? 'dx.err.' + code : '';
    if (key && window.LPI18n.has(key)) return T(key);
    return (e && e.message) || T('dx.err.generic');
  }
  async function getJson(path, params) {
    let u = 'api/index.php?path=' + encodeURIComponent(path);
    Object.keys(params || {}).forEach((k) => { u += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); });
    return parse(await fetch(u, { credentials: 'include' }));
  }
  async function postJson(path, body) {
    return parse(await fetch('api/index.php?path=' + encodeURIComponent(path), {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    }));
  }
  async function parse(r) {
    let d = null;
    try { d = await r.json(); } catch (_) { /* respuesta sin JSON */ }
    if (!r.ok) { const e = new Error((d && d.error) || ('HTTP ' + r.status)); e.data = d || {}; e.status = r.status; throw e; }
    return d || {};
  }

  /* ---------- diálogo de la aplicación ---------- */
  function openModal(title, bodyHtml, footerHtml) {
    const overlay = $('modalOverlay');
    if (!overlay) return;
    if (overlay.hidden) returnFocus = document.activeElement;
    const box = $('modal'); if (box) box.classList.remove('modal-xl');
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    $('modalFooter').innerHTML = footerHtml;
    overlay.hidden = false;
    const first = $('modalFooter').querySelector('button:not([disabled])') || $('modalBody').querySelector('button, input');
    if (first) first.focus();
  }
  function closeModal() {
    const c = $('modalClose');
    if (c) c.click(); else if ($('modalOverlay')) $('modalOverlay').hidden = true;
    if (returnFocus && returnFocus.focus) { try { returnFocus.focus(); } catch (_) { /* elemento ya no existe */ } }
  }

  /* ---------- interfaz ---------- */
  function build(root) {
    const before = root.querySelector('.section-title-recent');
    host = document.createElement('section');
    host.className = 'dx-sec'; host.id = 'dxHost';
    host.setAttribute('aria-labelledby', 'dxH');
    host.innerHTML =
      '<h2 class="section-title" id="dxH">' + esc(T('dx.title')) + '</h2>' +
      '<div class="dx-grid">' +
      '<div class="dx-card"><h3>' + esc(T('dx.export.title')) + '</h3>' +
      '<label class="dx-chk"><input type="checkbox" id="dxChatsExp"><span>' + esc(T('dx.chats')) + '</span></label>' +
      '<a class="secondary-btn dx-btn" id="dxExport" href="#" download><span class="material-symbols-outlined" aria-hidden="true">download</span><span>' + esc(T('dx.export.btn')) + '</span></a></div>' +
      '<div class="dx-card dx-wide"><div class="dx-head"><h3>' + esc(T('dx.bk.title')) + '</h3>' +
      '<label class="dx-chk"><input type="checkbox" id="dxChatsBk"><span>' + esc(T('dx.chats')) + '</span></label>' +
      '<button type="button" class="primary-btn dx-btn" id="dxCreate"><span class="material-symbols-outlined" aria-hidden="true">cloud_upload</span><span>' + esc(T('dx.bk.create')) + '</span></button></div>' +
      '<div id="dxList" aria-live="polite"></div></div></div>';
    if (before) before.parentNode.insertBefore(host, before); else root.appendChild(host);
    updateExportLink();
    $('dxChatsExp').addEventListener('change', updateExportLink);
    $('dxCreate').addEventListener('click', createBackup);
    $('dxList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-restore]');
      if (b) startRestore(b.getAttribute('data-restore'), b.getAttribute('data-name'));
    });
    built = true;
  }
  function updateExportLink() {
    $('dxExport').href = 'api/index.php?path=' + encodeURIComponent('backup/export') + ($('dxChatsExp').checked ? '&chats=1' : '');
  }

  async function loadList() {
    const box = $('dxList');
    box.innerHTML = '<p class="dx-muted">' + esc(T('dx.bk.loading')) + '</p>';
    try {
      const d = await getJson('backup/list');
      const files = d.files || [];
      if (!files.length) { box.innerHTML = '<p class="dx-muted">' + esc(T('dx.bk.empty')) + '</p>'; return; }
      box.innerHTML = '<div class="dx-scroll"><table class="dx-table"><thead><tr><th>' + esc(T('dx.col.name')) + '</th><th>' + esc(T('dx.col.date')) + '</th><th>' + esc(T('dx.col.size')) + '</th><th></th></tr></thead><tbody>' +
        files.map((f) => '<tr><td class="dx-name"><span class="dx-file">' + esc(f.name) + '</span>' + (f.kind !== 'manual' ? ' <span class="dx-chip">' + esc(T('dx.kind.' + f.kind)) + '</span>' : '') + '</td>' +
          '<td>' + esc(fmtDate(f.created || f.modified)) + '</td><td>' + esc(fmtBytes(f.size)) + '</td>' +
          '<td class="dx-act"><button type="button" class="secondary-btn" data-restore="' + esc(f.id) + '" data-name="' + esc(f.name) + '">' + esc(T('dx.restore')) + '</button></td></tr>').join('') +
        '</tbody></table></div>';
    } catch (e) {
      box.innerHTML = '<p class="dx-error">' + esc(errText(e)) + '</p>';
    }
  }

  async function createBackup() {
    if (busy) return;
    busy = true;
    const btn = $('dxCreate'); btn.disabled = true;
    try {
      const d = await postJson('backup/create', { chats: $('dxChatsBk').checked });
      toast(T('dx.bk.created', d.file && d.file.name ? d.file.name : ''));
      (d.notes || []).forEach((n) => { if (window.LPI18n.has('dx.notes.' + n)) toast(T('dx.notes.' + n), 'error'); });
      await loadList();
    } catch (e) { toast(errText(e), 'error'); } finally { busy = false; btn.disabled = false; }
  }

  async function startRestore(id, name) {
    openModal(T('dx.restore.title'), '<p class="dx-file">' + esc(name) + '</p><p class="dx-muted">' + esc(T('dx.bk.loading')) + '</p>',
      '<button type="button" class="ghost-btn" id="dxCancel">' + esc(T('common.cancel')) + '</button>');
    $('dxCancel').onclick = closeModal;
    try {
      const p = await postJson('backup/preview', { id });
      renderPreview(id, name, p);
    } catch (e) {
      openModal(T('dx.restore.title'), '<p class="dx-error">' + esc(errText(e)) + '</p>', '<button type="button" class="ghost-btn" id="dxCancel">' + esc(T('common.close')) + '</button>');
      $('dxCancel').onclick = closeModal;
    }
  }

  function renderPreview(id, name, p) {
    const rows = (p.rows || []).filter((r) => RES.indexOf(r.key) >= 0);
    const changed = rows.filter((r) => r.changed);
    const body =
      '<p class="dx-file">' + esc(name) + '</p><p class="dx-muted">' + esc(T('dx.restore.from', fmtDate(p.created || (p.file && p.file.created)))) + '</p>' +
      (changed.length
        ? '<table class="dx-table dx-prev"><thead><tr><th>' + esc(T('dx.col.data')) + '</th><th>' + esc(T('dx.col.now')) + '</th><th>' + esc(T('dx.col.copy')) + '</th><th></th></tr></thead><tbody>' +
          rows.map((r) => '<tr class="' + (r.changed ? 'dx-ch' : 'dx-same') + '"><td>' + esc(T('dx.res.' + r.key)) + '</td><td>' + esc(r.current) + '</td><td>' + esc(r.backup) + '</td><td>' +
            '<span class="dx-chip ' + (r.changed ? 'dx-chip-ch' : '') + '">' + esc(T(r.changed ? 'dx.restore.changes' : 'dx.restore.same')) + '</span></td></tr>').join('') + '</tbody></table>'
        : '<p class="dx-muted">' + esc(T('dx.restore.none')) + '</p>') +
      (p.hasChats ? '<label class="dx-chk"><input type="checkbox" id="dxChatsRes"><span>' + esc(T('dx.restore.chats')) + '</span></label>' : '') +
      '<p class="dx-muted">' + esc(T('dx.restore.note')) + '</p>';
    const canRestore = changed.length > 0 || p.hasChats;
    openModal(T('dx.restore.title'), body,
      '<button type="button" class="ghost-btn" id="dxCancel">' + esc(T('common.cancel')) + '</button>' +
      '<button type="button" class="ghost-btn danger" id="dxConfirm"' + (canRestore ? '' : ' disabled') + '>' + esc(T('dx.restore.btn')) + '</button>');
    $('dxCancel').onclick = closeModal;
    $('dxConfirm').onclick = () => confirmRestore(id);
  }

  async function confirmRestore(id) {
    const chats = !!($('dxChatsRes') && $('dxChatsRes').checked);
    const b = $('dxConfirm'); b.disabled = true; $('dxCancel').disabled = true;
    try {
      await postJson('backup/restore', { id, confirm: true, chats });
      closeModal();
      toast(T('dx.restore.done'));
      setTimeout(() => location.reload(), 1400); // los datos de la aplicación están en memoria: se recargan desde el servidor
    } catch (e) {
      openModal(T('dx.restore.title'), '<p class="dx-error">' + esc(errText(e)) + '</p>', '<button type="button" class="ghost-btn" id="dxCancel">' + esc(T('common.close')) + '</button>');
      $('dxCancel').onclick = closeModal;
    }
  }

  function mount(root) {
    if (!built) { if (!root.querySelector('#statsGrid')) return; build(root); }
    loadList();
  }

  window.LPDataExt = { mount };
})();
