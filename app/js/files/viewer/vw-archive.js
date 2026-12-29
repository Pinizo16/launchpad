/**
 * Launchpad — visores de archivos comprimidos (Bloque 4).
 *   LPVwArchive.render(viewerId, ctx) → Promise<{ destroy }|void>
 * Maneja: archive (ZIP/JAR/APK/TAR/TAR.GZ/etc.), comic (CBZ), gz (txt.gz y descompresión servidor).
 */
(function () {
  'use strict';

  const H = () => window.LPVwBasic._h;
  const h = (...a) => H().h(...a);
  const pill = (...a) => H().pill(...a);
  const tool = (...a) => H().tool(...a);

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = name.split('/').pop() || 'archivo';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function viewArchive(ctx) {
    const ext = ctx.info.ext;
    const isZipLike = ['zip', 'jar', 'war', 'ear', 'apk', 'whl', 'nupkg', 'crx', 'xpi'].includes(ext);
    const isTarLike = ['tar', 'tar.gz', 'tgz'].includes(ext);
    let entries = [], getRange = null;

    const toEntries = (r) => (Array.isArray(r) ? r : (r && Array.isArray(r.entries) ? r.entries : []));
    if (isZipLike) {
      const size = +ctx.file.size || 0;
      if (size > 0) {
        try { getRange = (a, b) => ctx.range(a, b); entries = toEntries(await ctx.parse.zip.list(getRange, size)); }
        catch (_) { const bytes = await ctx.bytes(); getRange = ctx.parse.zip.fromBytes(bytes); entries = toEntries(await ctx.parse.zip.list(getRange, bytes.length)); }
      } else {
        const bytes = await ctx.bytes(); getRange = ctx.parse.zip.fromBytes(bytes); entries = toEntries(await ctx.parse.zip.list(getRange, bytes.length));
      }
    } else if (isTarLike) {
      let bytes = await ctx.bytes();
      if (ext === 'tar.gz' || ext === 'tgz') bytes = await ctx.parse.gunzip(bytes);
      entries = toEntries(ctx.parse.tar.list(bytes));
    } else {
      ctx.setBody(h('div', { class: 'vw-secret' },
        h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'folder_zip' }),
        h('h3', { text: ctx.file.name }),
        h('p', { text: 'El listado interno de .' + ext + ' no está disponible en el navegador. Puedes descargarlo para abrirlo localmente.' }),
        pill(ctx.T('vw.download'), () => ctx.body.closest('.vw').querySelector('.vw-dl').click(), true, 'download')));
      return;
    }

    const search = h('input', { type: 'search', class: 'vw-search', placeholder: ctx.T('vw.text.search') });
    const count = h('span', { class: 'vw-hits' });
    const tb = h('tbody');
    const paint = (filter) => {
      tb.textContent = '';
      const q = (filter || '').toLowerCase();
      const shown = q ? entries.filter((e) => (e.name || '').toLowerCase().includes(q)) : entries;
      count.textContent = shown.length + ' / ' + entries.length;
      const frag = document.createDocumentFragment();
      shown.slice(0, 3000).forEach((e) => {
        const isDir = /\/$/.test(e.name || '') || e.dir;
        const tr = h('tr', {},
          h('td', { class: 'vw-mono' }, (isDir ? '📁 ' : '') + (e.name || '')),
          h('td', { text: isDir ? '' : ctx.fmtSize(e.size || 0) }),
          h('td', { text: isDir || e.compressed == null ? '' : ctx.fmtSize(e.compressed) }),
          h('td', {}, !isDir && isZipLike && getRange && !e.encrypted ? h('button', { type: 'button', class: 'vw-pill', text: 'Extraer', onclick: async (ev) => {
            const btn = ev.currentTarget; btn.disabled = true;
            try { const data = await ctx.parse.zip.extract(getRange, e); saveBlob(new Blob([data]), e.name); ctx.status('Extraído: ' + e.name); }
            catch (err) { ctx.status(err.message); }
            finally { btn.disabled = false; }
          } }) : (e.encrypted ? '🔒' : '')));
        frag.append(tr);
      });
      tb.append(frag);
    };
    search.addEventListener('input', () => paint(search.value));
    paint('');
    ctx.setBody(h('div', { class: 'vw-tablewrap' },
      h('div', { class: 'vw-toolbar' }, search, count),
      h('div', { class: 'vw-tablescroll' }, h('table', { class: 'vw-table' },
        h('thead', {}, h('tr', {}, h('th', { text: 'Archivo' }), h('th', { text: 'Tamaño' }), h('th', { text: 'Comprimido' }), h('th', { text: '' }))),
        tb))));
    ctx.status(entries.length + ' elementos');
  }

  async function viewComic(ctx) {
    const bytes = await ctx.bytes();
    const getRange = ctx.parse.zip.fromBytes(bytes);
    const rawList = await ctx.parse.zip.list(getRange, bytes.length);
    const listArr = Array.isArray(rawList) ? rawList : (rawList && Array.isArray(rawList.entries) ? rawList.entries : []);
    const entries = listArr
      .filter((e) => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!entries.length) throw Object.assign(new Error('El archivo CBZ no contiene imágenes.'), { code: 'bad_format' });
    let idx = 0, url = null;
    const img = h('img', { class: 'vw-img', alt: '' });
    const stage = h('div', { class: 'vw-imgwrap', 'data-vw-keys': '' }, img);
    const lbl = h('span', { class: 'vw-hits' });
    const paint = async () => {
      if (url) { URL.revokeObjectURL(url); url = null; }
      const data = await ctx.parse.zip.extract(getRange, entries[idx]);
      url = URL.createObjectURL(new Blob([data]));
      img.src = url; img.alt = entries[idx].name;
      lbl.textContent = (idx + 1) + ' / ' + entries.length;
      prev.disabled = idx <= 0; next.disabled = idx >= entries.length - 1;
      ctx.status(entries[idx].name);
    };
    const prev = tool('chevron_left', 'Anterior', () => { if (idx > 0) { idx--; paint(); } });
    const next = tool('chevron_right', 'Siguiente', () => { if (idx < entries.length - 1) { idx++; paint(); } });
    ctx.actions('').append(prev, lbl, next);
    ctx.setBody(stage);
    await paint();
    return { destroy() { if (url) URL.revokeObjectURL(url); } };
  }

  async function viewGz(ctx) {
    const ext = ctx.info.ext;
    let out = null;
    if (ext === 'txt.gz' || ext === 'gz') {
      const bytes = await ctx.bytes();
      out = await ctx.parse.gunzip(bytes);
    } else {
      ctx.setBody(h('div', { class: 'vw-secret' },
        h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'folder_zip' }),
        h('h3', { text: ctx.file.name }),
        h('p', { text: 'La descompresión de .' + ext + ' no está disponible en el navegador. Puedes descargarlo para abrirlo localmente.' }),
        pill(ctx.T('vw.download'), () => ctx.body.closest('.vw').querySelector('.vw-dl').click(), true, 'download')));
      return;
    }
    const text = new TextDecoder('utf-8').decode(out);
    ctx.setBody(h('pre', { class: 'vw-code-plain', tabindex: '0', 'data-vw-keys': '', text }));
    ctx.status(ctx.fmtSize(out.length) + ' descomprimidos');
  }

  const VIEWERS = { archive: viewArchive, comic: viewComic, gz: viewGz };
  window.LPVwArchive = {
    async render(id, ctx) {
      if (!window.LPVwBasic) await ctx.ext.load('vw-basic');
      const f = VIEWERS[id];
      if (!f) throw Object.assign(new Error('Visor de comprimidos desconocido: ' + id), { code: 'unsupported' });
      return f(ctx);
    },
  };
})();
