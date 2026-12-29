/**
 * Launchpad — Subidas a Drive con estado por archivo y carpetas completas.
 * Lo carga app.js bajo demanda (lazyScript('files/upload')) la primera vez que se sube algo. Expone window.LPUpload:
 *   collectFromDrop(dataTransfer)  → Promise<[{file, dir:[…]}]>  (lee carpetas arrastradas con webkitGetAsEntry)
 *   collectFromInput(fileList)     → [{file, dir:[…]}]            (usa webkitRelativePath de <input webkitdirectory>)
 *   start(entries, ctx)            → encola y sube; ctx = { t, toast, parentId(), refresh(parentId) }
 * Cada archivo es una petición propia a drive/upload (el servidor admite varios por petición, pero así se ve el estado de
 * cada uno y un fallo no tumba al resto). Las carpetas se crean con drive/mkdir conservando la estructura.
 */
(function () {
  'use strict';
  const CONCURRENCY = 3;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (p) => 'api/index.php?path=' + encodeURIComponent(p);

  let dock = null, listEl = null, titleEl = null, barEl = null;
  let queue = [];            // items pendientes
  let all = [];              // todos los items de la sesión actual de subida
  let active = 0;
  let ctx = null;
  let folderCache = new Map(); // «parentId/ruta» → Promise<id>
  const touched = new Set();   // carpetas de Drive que hay que refrescar al terminar

  /* ---------- lectura de lo arrastrado ---------- */
  function readEntries(reader) {
    return new Promise((resolve, reject) => {
      const out = [];
      (function next() {
        reader.readEntries((batch) => { if (!batch.length) resolve(out); else { out.push(...batch); next(); } }, reject);
      })();
    });
  }
  async function walk(entry, dir, out) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
      if (file) out.push({ file, dir });
    } else if (entry.isDirectory) {
      const kids = await readEntries(entry.createReader()).catch(() => []);
      const sub = dir.concat(entry.name);
      if (!(kids as any).length) out.push({ file: null, dir: sub }); // carpeta vacía: se crea igualmente
      for (const k of kids as any[]) await walk(k, sub, out);
    }
  }
  async function collectFromDrop(dt) {
    const out = [];
    const items = dt && dt.items ? Array.from(dt.items) : [];
    // webkitGetAsEntry debe llamarse de forma síncrona durante el evento drop
    const entries = items.filter((i) => (i as any).kind === 'file').map((i) => ((i as any).webkitGetAsEntry ? (i as any).webkitGetAsEntry() : null));
    if (entries.length && entries.every(Boolean)) {
      for (const e of entries) await walk(e, [], out);
      return out;
    }
    Array.from((dt && dt.files) || []).forEach((f) => out.push({ file: f, dir: [] }));
    return out;
  }
  function collectFromInput(fileList) {
    return Array.from(fileList || []).map((f) => {
      const rel = (f as any).webkitRelativePath || '';
      const parts = rel ? rel.split('/').slice(0, -1) : [];
      return { file: f, dir: parts };
    });
  }

  /* ---------- panel ---------- */
  function ensureDock() {
    if (dock && dock.isConnected) return;
    dock = document.createElement('section');
    dock.id = 'uploadDock'; dock.className = 'up-dock'; dock.setAttribute('aria-live', 'polite');
    dock.innerHTML = '<div class="up-head"><span class="up-title"></span>' +
      '<button type="button" class="icon-btn up-min" data-up="min" aria-label="—"><span class="material-symbols-outlined" aria-hidden="true">expand_more</span></button>' +
      '<button type="button" class="icon-btn up-x" data-up="close" aria-label="×"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>' +
      '<div class="up-bar"><i></i></div><ul class="up-list"></ul>';
    document.body.appendChild(dock);
    listEl = dock.querySelector('.up-list'); titleEl = dock.querySelector('.up-title'); barEl = dock.querySelector('.up-bar i');
    dock.addEventListener('click', (e) => {
      const b = e.target.closest('[data-up]'); if (!b) return;
      if (b.dataset.up === 'min') dock.classList.toggle('is-min');
      else if (b.dataset.up === 'close') { if (active || queue.length) return; dock.remove(); dock = null; all = []; }
      else if (b.dataset.up === 'retry') { const it = all[+b.dataset.i]; if (it && it.status === 'error') { it.status = 'pending'; it.err = ''; queue.push(it); paint(); pump(); } }
    });
  }
  const ICON = { pending: 'schedule', uploading: 'progress_activity', done: 'check_circle', error: 'error' };
  function paint() {
    if (!dock) return;
    const files = all.filter((i) => i.file);
    const done = files.filter((i) => i.status === 'done').length;
    const err = files.filter((i) => i.status === 'error').length;
    const t = ctx.t;
    const finished = !active && !queue.length;
    titleEl.textContent = finished ? (err ? t('files.upFinishedErr', done, files.length, err) : t('files.upFinished', done)) : t('files.upProgress', done, files.length);
    const pct = files.length ? Math.round(files.reduce((n, i) => n + (i.status === 'done' ? 1 : i.status === 'uploading' ? (i.pct || 0) / 100 : 0), 0) / files.length * 100) : 100;
    barEl.style.width = pct + '%';
    barEl.parentNode.style.setProperty('--p', pct); barEl.parentNode.dataset.p = pct;
    dock.classList.toggle('is-done', finished && !err);
    listEl.innerHTML = files.map((i) => {
      const idx = all.indexOf(i);
      const path = i.dir.length ? '<span class="up-dir">' + esc(i.dir.join(' / ')) + ' / </span>' : '';
      const st = i.status === 'uploading' ? (i.pct || 0) + '%' : i.status === 'pending' ? ctx.t('files.upPending') : i.status === 'done' ? ctx.t('files.upDone') : esc(i.err || ctx.t('files.upError'));
      return '<li class="up-row is-' + i.status + '"><span class="material-symbols-outlined up-ic" aria-hidden="true">' + ICON[i.status] + '</span>' +
        '<span class="up-name" title="' + esc(i.dir.concat(i.file.name).join('/')) + '">' + path + esc(i.file.name) + '</span>' +
        '<span class="up-st">' + st + '</span>' +
        (i.status === 'error' ? '<button type="button" class="icon-btn up-retry" data-up="retry" data-i="' + idx + '" aria-label="' + esc(ctx.t('files.upRetry')) + '" title="' + esc(ctx.t('files.upRetry')) + '"><span class="material-symbols-outlined" aria-hidden="true">refresh</span></button>' : '') + '</li>';
    }).join('');
  }

  /* ---------- red ---------- */
  async function post(path, body) {
    const r = await fetch(api(path), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const txt = await r.text(); let d; try { d = JSON.parse(txt); } catch (_) { throw new Error('HTTP ' + r.status); }
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    return d;
  }
  /** Id de la carpeta de destino para una ruta relativa (las crea una vez, aunque haya subidas en paralelo). */
  function folderFor(root, dir) {
    let parent = Promise.resolve(root);
    let key = root;
    dir.forEach((name) => {
      key += '/' + name;
      const k = key; const prev = parent;
      if (!folderCache.has(k)) {
        folderCache.set(k, prev.then(async (pid) => {
          const res = await post('drive/mkdir', { name, parentId: pid });
          const id = res && res.folder && res.folder.id;
          if (!id) throw new Error('mkdir');
          touched.add(pid);
          return id;
        }));
        folderCache.get(k).catch(() => folderCache.delete(k)); // si falla, el reintento la vuelve a crear
      }
      parent = folderCache.get(k);
    });
    return parent;
  }
  function sendFile(file, parentId, onPct) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', api('drive/upload')); x.withCredentials = true;
      x.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round(e.loaded / e.total * 100)); };
      x.onerror = () => reject(new Error(ctx.t('files.uploadError')));
      x.onload = () => {
        let d = null; try { d = JSON.parse(x.responseText); } catch (_) { /* noop */ }
        if (x.status >= 200 && x.status < 300 && d && !d.error) {
          if (d.tooLarge && d.tooLarge.length && !(d.count > 0)) reject(new Error(ctx.t('files.upTooLarge')));
          else resolve(d);
        } else reject(new Error((d && d.error) || ('HTTP ' + x.status)));
      };
      const fd = new FormData(); fd.append('files[]', file); fd.append('parentId', parentId);
      x.send(fd);
    });
  }
  async function run(it) {
    it.status = 'uploading'; it.pct = 0; paint();
    try {
      const parentId = await folderFor(it.root, it.dir);
      touched.add(parentId);
      await sendFile(it.file, parentId, (p) => { it.pct = p; paint(); });
      it.status = 'done'; it.pct = 100;
    } catch (e) { it.status = 'error'; it.err = e && e.message ? e.message : ''; }
  }
  function pump() {
    while (active < CONCURRENCY && queue.length) {
      const it = queue.shift(); active++;
      run(it).finally(() => { active--; paint(); if (!active && !queue.length) finish(); else pump(); });
    }
  }
  async function finish() {
    paint();
    const root = ctx.parentId();
    try { await ctx.refresh(root); } catch (_) { /* noop */ }
    const files = all.filter((i) => i.file);
    const ok = files.filter((i) => i.status === 'done').length;
    if (ok && files.every((i) => i.status === 'done')) setTimeout(() => { if (dock && !active && !queue.length && dock.classList.contains('is-done')) { dock.remove(); dock = null; all = []; } }, 6000);
    ctx.toast(ok ? ctx.t('files.uploadedN', ok) : ctx.t('files.uploadError'), ok ? undefined : 'error');
  }

  /** Encola entradas [{file|null, dir}] y empieza a subir. */
  async function start(entries, c) {
    ctx = c;
    entries = (entries || []).filter(Boolean);
    if (!entries.length) return;
    const root = ctx.parentId();
    if (!active && !queue.length) { all = []; folderCache = new Map(); touched.clear(); }
    ensureDock();
    entries.forEach((e) => {
      const it = { file: e.file, dir: e.dir || [], root, status: 'pending', pct: 0, err: '' };
      all.push(it);
      if (it.file) queue.push(it);
      else if (it.dir.length) folderFor(root, it.dir).catch(() => {}); // carpeta vacía
    });
    paint(); pump();
  }

  window.LPUpload = { collectFromDrop, collectFromInput, start };
})();
