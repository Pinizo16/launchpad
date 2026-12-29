/* Launchpad — convertir / comprimir / reducir resolución (cliente).
 * Habla con api/index.php?path=drive/convert-caps y drive/convert/{start,tick,status,cancel}.
 * El servidor trabaja por tandas (descarga → proceso → subida a Drive); aquí solo se encadenan
 * las tandas y se pinta el progreso. CSP: sin estilos ni manejadores inline (todo con DOM/clases).
 *
 * Varios archivos o carpetas (barra de selección): drive/convert/plan expande las carpetas, drive/convert/dest crea la
 * carpeta de destino («comprimidos», «comprimidos (2)»…) y se lanza un trabajo por archivo (2 a la vez).
 * El archivo resultante es una COPIA en la misma carpeta de Drive. Mientras sigas en la pestaña
 * «Archivos» se muestra resaltado en azul con botones grandes (Descargar / Eliminar); al salir de
 * la pestaña y volver, se ve como cualquier otro (clearFresh()).
 */
(function () {
  'use strict';

  let D = null;            // dependencias inyectadas por app.js
  let caps = null;         // respuesta de drive/convert-caps
  let capsPromise = null;
  const fresh = new Set(); // ids de copias recién creadas (solo en memoria)
  const jobs = new Map();  // jobId → estado del trabajo en el dock
  const batches = new Map(); // lotes en curso

  const TARGET_KIND = {
    png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', bmp: 'image', gif: 'image', ico: 'image',
    mp4: 'video', mov: 'video', avi: 'video', webm: 'video', mkv: 'video',
    mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio',
    pdf: 'doc', docx: 'doc', odt: 'doc', txt: 'doc', html: 'doc', xlsx: 'doc', csv: 'doc', pptx: 'doc',
  };
  const GROUP_ORDER = ['image', 'video', 'audio', 'doc'];
  const NATIVE_MIME = {
    'application/vnd.google-apps.document': 'gdoc',
    'application/vnd.google-apps.spreadsheet': 'gsheet',
    'application/vnd.google-apps.presentation': 'gslides',
  };

  const t = (k, ...a) => (D ? D.t(k, ...a) : k);
  const esc = (s) => D.escapeHtml(String(s == null ? '' : s));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function init(deps) {
    D = deps;
    window.addEventListener('beforeunload', (e) => {
      if (runningCount() > 0) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  /* ---------------- Capacidades del servidor ---------------- */

  function loadCaps() {
    if (caps) return Promise.resolve(caps);
    if (!capsPromise) {
      capsPromise = D.api.get('drive/convert-caps')
        .then((c) => { caps = c; return c; })
        .catch((err) => { capsPromise = null; throw err; });
    }
    return capsPromise;
  }

  function extOf(file) {
    if (!file || file.type === 'folder') return '';
    if (NATIVE_MIME[file.mime]) return NATIVE_MIME[file.mime];
    const m = /\.([A-Za-z0-9]{1,8})$/.exec(file.name || '');
    let e = m ? m[1].toLowerCase() : '';
    if (e === 'htm') e = 'html';
    if (e === 'jpe') e = 'jpg';
    return e;
  }

  function infoFor(file) {
    const ext = extOf(file);
    const f = caps && caps.formats && caps.formats[ext];
    if (f) return { ext, ...f };
    return { ext, kind: 'other', convert: [], compress: caps && caps.caps && caps.caps.zip ? 'zip' : null, resize: null };
  }

  /** Por qué no hay conversiones para este tipo (texto para el tooltip). */
  function whyNoConvert(info) {
    if (info.kind === 'video' || info.kind === 'audio') return t('conv.why.ffmpeg');
    if (info.kind === 'pdf') return t('conv.why.pdf');
    if (info.kind === 'image') return t('conv.why.gd');
    return t('conv.why.none');
  }

  /* ---------------- Menú ⋮ ---------------- */

  function closeMenu() {
    const m = document.getElementById('convMenu');
    if (m) m.remove();
  }

  function menuItem(icon, label, act, opts = ({} as Record<string, any>)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.act = act;
    if (opts.danger) b.className = 'danger';
    if (opts.disabled) { b.disabled = true; b.title = opts.title || ''; }
    const ic = document.createElement('span');
    ic.className = 'material-symbols-outlined';
    ic.textContent = icon;
    const tx = document.createElement('span');
    tx.textContent = label;
    b.append(ic, tx);
    return b;
  }

  async function openMenu(anchor, file) {
    closeMenu();
    if (!file) return;
    try { await loadCaps(); } catch (_) { D.toast(t('conv.capsFail'), 'error'); return; }
    const info = infoFor(file);
    const menu = document.createElement('div');
    menu.id = 'convMenu';
    menu.className = 'context-menu conv-menu';
    menu.setAttribute('role', 'menu');

    const noConv = !info.convert.length;
    menu.appendChild(menuItem('swap_horiz', t('conv.convert'), 'convert', { disabled: noConv, title: noConv ? whyNoConvert(info) : '' }));
    menu.appendChild(menuItem('compress', t('conv.compress'), 'compress', { disabled: !info.compress, title: info.compress ? '' : t('conv.why.none') }));
    if (info.kind === 'image' || info.kind === 'video') {
      menu.appendChild(menuItem('photo_size_select_small', t('conv.resize'), 'resize', { disabled: !info.resize, title: info.resize ? '' : whyNoConvert(info) }));
    } else if (info.kind === 'audio') {
      menu.appendChild(menuItem('graphic_eq', t('conv.resizeAudio'), 'resize', { disabled: !info.resize, title: info.resize ? '' : t('conv.why.audioLossless') }));
    }
    const sep = document.createElement('div');
    sep.className = 'conv-menu-sep';
    menu.appendChild(sep);
    menu.appendChild(menuItem('visibility', t('files.openPreview'), 'open'));
    menu.appendChild(menuItem('download', t('common.download'), 'download'));
    menu.appendChild(menuItem('edit', t('common.rename'), 'rename'));
    menu.appendChild(menuItem('delete', t('common.delete'), 'delete', { danger: true }));
    document.body.appendChild(menu);

    // Posición: bajo el botón, alineado a su derecha; si no cabe, se voltea
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = Math.min(Math.max(8, r.right - mw), window.innerWidth - mw - 8);
    let top = r.bottom + 4;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';

    const off = () => {
      closeMenu();
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', off);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); off(); } };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', off);
    setTimeout(() => document.addEventListener('click', off, { once: true }), 0);

    menu.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-act]');
      if (!b || (b as HTMLInputElement).disabled) return;
      e.stopPropagation();
      off();
      runAction(b.dataset.act, file);
    });
    const first = menu.querySelector('button:not([disabled])');
    if (first) first.focus();
  }

  function runAction(act, file) {
    if (act === 'convert') return openConvert(file);
    if (act === 'compress') return openCompress(file);
    if (act === 'resize') return openResize(file);
    const fn = D.actions && D.actions[act];
    if (fn) fn(file);
  }

  /* ---------------- Modales ---------------- */

  function chipButtons(items, attr, selectedVal) {
    return items.map((it) => `<button type="button" class="conv-chip-btn" ${attr}="${esc(it.val)}" aria-pressed="${String(it.val) === String(selectedVal)}">${esc(it.label)}</button>`).join('');
  }

  function bindSingleChoice(container, onChange) {
    container.addEventListener('click', (e) => {
      const b = e.target.closest('.conv-chip-btn');
      if (!b) return;
      container.querySelectorAll('.conv-chip-btn').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      onChange(b);
    });
  }

  function srcLine(file, ext) {
    return `<p class="conv-src"><span class="material-symbols-outlined">draft</span><span class="conv-src-name">${esc(file.name)}</span>${ext ? `<span class="conv-tag">${esc(ext.toUpperCase())}</span>` : ''}</p>`;
  }

  function footer(goLabel) {
    return `<button type="button" class="ghost-btn" id="cvCancel">${esc(t('common.cancel'))}</button>
      <button type="button" class="primary-btn" id="mSave" disabled>${esc(goLabel)}</button>`;
  }

  function hintKey(srcExt, target) {
    const doc = ['txt', 'html', 'docx', 'odt'];
    if (target === 'ico') return 'conv.hint.ico';
    if (doc.includes(srcExt) && (target === 'png' || target === 'jpg')) return 'conv.hint.docImage';
    if (target === 'gif' && TARGET_KIND[srcExt] === 'video') return 'conv.hint.gif';
    if (srcExt === 'pdf' && (target === 'png' || target === 'jpg')) return 'conv.hint.pdfFirstPage';
    if (srcExt === 'pdf') return 'conv.hint.pdfText';
    if (doc.includes(srcExt) && target === 'pdf') return caps && caps.caps && caps.caps.soffice ? '' : 'conv.hint.pdfBasic';
    if ((target === 'jpg' || target === 'bmp' || target === 'pdf') && ['png', 'webp', 'gif', 'ico'].includes(srcExt)) return 'conv.hint.flatten';
    if (srcExt === 'gif' && TARGET_KIND[target] === 'image') return 'conv.hint.gifFrame';
    return '';
  }

  async function openConvert(file) {
    try { await loadCaps(); } catch (_) { D.toast(t('conv.capsFail'), 'error'); return; }
    const info = infoFor(file);
    if (!info.convert.length) { D.toast(whyNoConvert(info), 'error'); return; }
    const groups = {};
    info.convert.forEach((tg) => { (groups[TARGET_KIND[tg] || 'doc'] = groups[TARGET_KIND[tg] || 'doc'] || []).push(tg); });
    const body = srcLine(file, info.ext)
      + `<p class="conv-sub">${esc(t('conv.chooseFormat'))}</p>`
      + GROUP_ORDER.filter((g) => groups[g]).map((g) => `<div class="conv-group"><div class="conv-group-title">${esc(t('conv.group.' + g))}</div>`
        + `<div class="conv-chips" data-group="${g}">${chipButtons(groups[g].map((x) => ({ val: x, label: x.toUpperCase() })), 'data-fmt', '')}</div></div>`).join('')
      + '<p class="conv-hint" id="cvHint" aria-live="polite"></p>'
      + `<p class="conv-note"><span class="material-symbols-outlined">info</span>${esc(t('conv.copyNote'))}</p>`;
    D.showModal(t('conv.convertTitle'), body, footer(t('conv.start')));
    const go = document.getElementById('mSave');
    let target = '';
    document.querySelectorAll('#modalBody .conv-chips').forEach((c) => {
      bindSingleChoice(c, (b) => {
        target = b.dataset.fmt;
        document.querySelectorAll('#modalBody .conv-chips .conv-chip-btn').forEach((x) => {
          if (x !== b) x.setAttribute('aria-pressed', 'false');
        });
        const hk = hintKey(info.ext, target);
        document.getElementById('cvHint').textContent = hk ? t(hk) : '';
        (go as HTMLInputElement).disabled = false;
      });
    });
    document.getElementById('cvCancel').onclick = D.hideModal;
    go.onclick = () => { if (!target) return; D.hideModal(); startJob(file, { op: 'convert', target }); };
  }

  async function openCompress(file) {
    try { await loadCaps(); } catch (_) { D.toast(t('conv.capsFail'), 'error'); return; }
    const info = infoFor(file);
    if (!info.compress) { D.toast(t('conv.why.none'), 'error'); return; }
    let body = srcLine(file, info.ext);
    if (info.compress === 'zip') {
      body += `<p class="conv-sub">${esc(t('conv.zipNote'))}</p>`;
    } else {
      const lv = ['low', 'balanced', 'high'].map((k) => ({ val: k, label: t('conv.level.' + k) }));
      body += `<p class="conv-sub">${esc(t('conv.chooseLevel'))}</p>`
        + `<div class="conv-chips" id="cvLevels">${chipButtons(lv, 'data-level', 'balanced')}</div>`
        + '<p class="conv-hint" id="cvHint" aria-live="polite"></p>'
        + (info.compress === 'image' || info.compress === 'video'
          ? `<p class="conv-note ok"><span class="material-symbols-outlined">check_circle</span>${esc(t('conv.keepRes'))}</p>` : '');
    }
    body += `<p class="conv-note"><span class="material-symbols-outlined">info</span>${esc(t('conv.copyNote'))}</p>`;
    D.showModal(t('conv.compressTitle'), body, footer(t('conv.startCompress')));
    const go = document.getElementById('mSave');
    (go as HTMLInputElement).disabled = false;
    let level = 'balanced';
    const box = document.getElementById('cvLevels');
    const hint = document.getElementById('cvHint');
    const setHint = () => {
      if (!hint) return;
      const key = 'conv.levelHint.' + info.compress + '.' + level;
      const txt = t(key);
      hint.textContent = txt === key ? t('conv.levelHint.' + level) : txt;
    };
    if (box) { bindSingleChoice(box, (b) => { level = b.dataset.level; setHint(); }); setHint(); }
    document.getElementById('cvCancel').onclick = D.hideModal;
    go.onclick = () => { D.hideModal(); startJob(file, { op: 'compress', level }); };
  }

  // ---- Reducir resolución: vista previa con la relación de aspecto y los píxeles ----

  function gcd(a, b) { return b ? gcd(b, a % b) : Math.abs(a); }
  function aspectLabel(w, h) {
    const g = gcd(w, h) || 1;
    const a = w / g;
    const b = h / g;
    if (a <= 32 && b <= 32) return a + ':' + b;
    return (w / h).toFixed(2) + ':1';
  }
  const fmtPx = (w, h) => w + ' × ' + h + ' px';

  function previewHtml(w, h) {
    return `<div class="conv-preview" id="cvPrev">
        <div class="conv-prev-stage" id="cvStage" aria-hidden="true">
          <div class="conv-prev-orig" id="cvPrevO"><div class="conv-prev-new" id="cvPrevN"></div></div>
        </div>
        <div class="conv-prev-info">
          <div class="conv-prev-row"><span class="conv-key">${esc(t('conv.dims.original'))}</span><b>${esc(fmtPx(w, h))}</b><span class="conv-tag">${esc(aspectLabel(w, h))}</span></div>
          <div class="conv-prev-row new"><span class="conv-key">${esc(t('conv.dims.new'))}</span><b id="cvNewTxt"></b><span class="conv-pct" id="cvNewPct"></span></div>
        </div>
      </div>
      <div class="conv-dims">
        <label><span>${esc(t('conv.dims.width'))}</span><input type="number" id="cvW" min="16" max="${w}" inputmode="numeric"><em>px</em></label>
        <span class="material-symbols-outlined conv-link" title="${esc(t('conv.dims.locked'))}" aria-label="${esc(t('conv.dims.locked'))}">link</span>
        <label><span>${esc(t('conv.dims.height'))}</span><input type="number" id="cvH" min="16" max="${h}" inputmode="numeric"><em>px</em></label>
      </div>`;
  }

  async function openResize(file) {
    try { await loadCaps(); } catch (_) { D.toast(t('conv.capsFail'), 'error'); return; }
    const info = infoFor(file);
    if (!info.resize) { D.toast(whyNoConvert(info), 'error'); return; }
    if (info.resize === 'audio') return openAudioReduce(file, info);
    const isImg = info.resize === 'image';
    D.showModal(t('conv.resizeTitle'), srcLine(file, info.ext) + `<div id="cvResizeBody"><p class="conv-sub conv-loading">${esc(t('conv.dims.reading'))}</p></div>`, footer(t('conv.startResize')));
    document.getElementById('cvCancel').onclick = D.hideModal;
    const go = document.getElementById('mSave');
    let dims = null;
    try {
      const p = await D.getJson('drive/convert/probe', { id: file.id });
      if (p && p.width > 0 && p.height > 0) dims = { w: p.width, h: p.height };
    } catch (_) { /* sin dimensiones: se usan los valores predefinidos */ }
    // Las imágenes guardadas en Launchpad se miden en el navegador.
    if (!dims) {
      dims = await new Promise((done) => {
        const img = new Image();
        img.onload = () => done({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => done(null);
        img.src = 'api/index.php?path=drive/content&id=' + encodeURIComponent(file.id);
      });
    }
    const box = document.getElementById('cvResizeBody');
    if (!box) return; // se cerró el modal mientras se leía

    // -- Sin dimensiones: valores predefinidos (porcentaje / lado mayor / altura) --
    if (!dims) {
      let html = `<p class="conv-note"><span class="material-symbols-outlined">info</span>${esc(t('conv.dims.unknown'))}</p>`;
      if (isImg) {
        html += `<p class="conv-sub">${esc(t('conv.scaleTitle'))}</p><div class="conv-chips" id="cvScale">${chipButtons([75, 50, 25].map((v) => ({ val: 's' + v, label: v + '%' })), 'data-pick', '')}</div>`
          + `<p class="conv-sub">${esc(t('conv.maxSideTitle'))}</p><div class="conv-chips" id="cvSide">${chipButtons([3840, 1920, 1280, 800].map((v) => ({ val: 'p' + v, label: v + ' px' })), 'data-pick', '')}</div>`;
      } else {
        html += `<p class="conv-sub">${esc(t('conv.heightTitle'))}</p><div class="conv-chips" id="cvHeight">${chipButtons([1080, 720, 480, 360, 240].map((v) => ({ val: 'h' + v, label: v + 'p' })), 'data-pick', '')}</div>`;
      }
      box.innerHTML = html + ``;
      let pick = '';
      box.querySelectorAll('.conv-chips').forEach((c) => bindSingleChoice(c, (b) => {
        pick = b.dataset.pick;
        box.querySelectorAll('.conv-chip-btn').forEach((x) => { if (x !== b) x.setAttribute('aria-pressed', 'false'); });
        (go as HTMLInputElement).disabled = false;
      }));
      go.onclick = () => {
        const payload = ({ op: 'resize' } as Record<string, any>);
        if (pick[0] === 's') payload.scale = parseInt(pick.slice(1), 10);
        else if (pick[0] === 'p') payload.maxSide = parseInt(pick.slice(1), 10);
        else if (pick[0] === 'h') payload.height = parseInt(pick.slice(1), 10);
        else return;
        D.hideModal();
        startJob(file, payload);
      };
      return;
    }

    // -- Con dimensiones: previsualización + ancho/alto enlazados --
    const W = dims.w;
    const H = dims.h;
    const presets = isImg
      ? [75, 50, 25].map((p) => ({ val: 'p' + p, label: p + '%', nw: Math.max(16, Math.round(W * p / 100)) }))
      : [1080, 720, 480, 360, 240].filter((v) => v < H).map((v) => ({ val: 'h' + v, label: v + 'p', nh: v }));
    box.innerHTML = previewHtml(W, H)
      + (presets.length ? `<div class="conv-chips" id="cvPresets">${chipButtons(presets, 'data-pick', '')}</div>` : '')
      + ``;

    const inW = document.getElementById('cvW');
    const inH = document.getElementById('cvH');
    const stage = document.getElementById('cvStage');
    const rectO = document.getElementById('cvPrevO');
    const rectN = document.getElementById('cvPrevN');
    const txt = document.getElementById('cvNewTxt');
    const pctEl = document.getElementById('cvNewPct');
    // Rectángulo del original ajustado al recuadro (la relación de aspecto se ve tal cual)
    const maxBoxW = Math.min(300, (stage.clientWidth || 300) - 16);
    const maxBoxH = 150;
    const k = Math.min(maxBoxW / W, maxBoxH / H);
    rectO.style.width = Math.max(24, Math.round(W * k)) + 'px';
    rectO.style.height = Math.max(24, Math.round(H * k)) + 'px';

    let nw = W;
    let nh = H;
    const even = (v) => Math.max(2, Math.round(v / 2) * 2);
    // Imagen: manda el ancho (el alto sale de la proporción). Vídeo: manda el alto (H.264 necesita pares)
    const fromW = (v) => {
      nw = Math.max(16, Math.min(W, Math.round(v)));
      nh = isImg ? Math.max(1, Math.round(H * nw / W)) : even(H * nw / W);
    };
    const fromH = (v) => {
      if (isImg) { nw = Math.max(16, Math.min(W, Math.round(W * v / H))); nh = Math.max(1, Math.round(H * nw / W)); }
      else { nh = Math.max(64, Math.min(H - (H % 2), even(v))); nw = even(W * nh / H); }
    };
    const refresh = (skip?) => {
      if (skip !== 'w') (inW as HTMLInputElement).value = nw;
      if (skip !== 'h') (inH as HTMLInputElement).value = nh;
      rectN.style.width = (nw / W * 100) + '%';
      rectN.style.height = (nh / H * 100) + '%';
      txt.textContent = fmtPx(nw, nh);
      const saved = Math.round((1 - (nw * nh) / (W * H)) * 100);
      pctEl.textContent = saved > 0 ? '−' + saved + '% ' + t('conv.dims.pixels') : '';
      const smaller = isImg ? nw < W : nh < H;
      (go as HTMLInputElement).disabled = !smaller;
      box.querySelectorAll('#cvPresets .conv-chip-btn').forEach((b) => {
        const pr = presets.find((x) => x.val === b.dataset.pick);
        b.setAttribute('aria-pressed', pr && (((pr as any).nw && (pr as any).nw === nw) || ((pr as any).nh && (pr as any).nh === nh)) ? 'true' : 'false');
      });
    };
    inW.addEventListener('input', () => {
      const v = parseFloat((inW as HTMLInputElement).value);
      if (!(v >= 1)) { (go as HTMLInputElement).disabled = true; return; }
      fromW(v); refresh('w');
    });
    inH.addEventListener('input', () => {
      const v = parseFloat((inH as HTMLInputElement).value);
      if (!(v >= 1)) { (go as HTMLInputElement).disabled = true; return; }
      fromH(v); refresh('h');
    });
    inW.addEventListener('change', () => refresh());
    inH.addEventListener('change', () => refresh());
    const pr = document.getElementById('cvPresets');
    if (pr) bindSingleChoice(pr, (b) => {
      const p = presets.find((x) => x.val === b.dataset.pick);
      if (!p) return;
      if ((p as any).nw) fromW((p as any).nw); else fromH((p as any).nh);
      refresh();
    });
    refresh();
    go.onclick = () => {
      if ((go as HTMLInputElement).disabled) return;
      D.hideModal();
      startJob(file, isImg ? { op: 'resize', width: nw } : { op: 'resize', height: nh });
    };
  }

  // ---- Audio: sin vista previa, solo kbps ----
  function openAudioReduce(file, info) {
    const body = srcLine(file, info.ext)
      + `<p class="conv-sub">${esc(t('conv.kbpsTitle'))}</p>`
      + `<div class="conv-chips" id="cvKbps">${chipButtons([320, 256, 192, 160, 128, 96, 64].map((v) => ({ val: v, label: v + ' kbps' })), 'data-kbps', '')}</div>`
      + `<label class="conv-custom"><span>${esc(t('conv.customKbps'))}</span><input type="number" id="cvCustom" min="32" max="320" inputmode="numeric" placeholder="112"></label>`
      + `<p class="conv-note"><span class="material-symbols-outlined">info</span>${esc(t('conv.audioNote'))}</p>`
      + `<p class="conv-note"><span class="material-symbols-outlined">info</span>${esc(t('conv.copyNote'))}</p>`;
    D.showModal(t('conv.resizeAudioTitle'), body, footer(t('conv.startResize')));
    const go = document.getElementById('mSave');
    const custom = document.getElementById('cvCustom');
    let kbps = 0;
    bindSingleChoice(document.getElementById('cvKbps'), (b) => { kbps = parseInt(b.dataset.kbps, 10); (custom as HTMLInputElement).value = ''; (go as HTMLInputElement).disabled = false; });
    custom.addEventListener('input', () => {
      const v = parseInt((custom as HTMLInputElement).value, 10);
      if ((custom as HTMLInputElement).value !== '') document.querySelectorAll('#cvKbps .conv-chip-btn').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      kbps = v >= 32 && v <= 320 ? v : 0;
      (go as HTMLInputElement).disabled = !kbps;
    });
    document.getElementById('cvCancel').onclick = D.hideModal;
    go.onclick = () => { if (!kbps) return; D.hideModal(); startJob(file, { op: 'resize', kbps }); };
  }

  /* ---------------- Lotes: varios archivos y carpetas ---------------- */

  const BATCH_MAX = 300;

  function classify(f, op, target) {
    const ext = extOf({ name: f.name, mime: f.mime, type: 'file' });
    const fm = caps.formats && caps.formats[ext];
    const info = fm || { kind: 'other', convert: [], compress: caps.caps && caps.caps.zip ? 'zip' : null };
    if (info.kind !== 'gdoc') {
      if (!(f.size > 0)) return { ok: false, reason: 'empty', ext, info };
      const lim = caps.limitsMb && caps.limitsMb[info.kind];
      if (lim && f.size > lim * 1048576) return { ok: false, reason: 'tooLarge', ext, info };
    }
    if (op === 'convert') return target && info.convert.includes(target) ? { ok: true, ext, info } : { ok: false, reason: 'unsupported', ext, info };
    return info.compress ? { ok: true, ext, info } : { ok: false, reason: 'unsupported', ext, info };
  }

  async function openForSelection(op, items) {
    items = (items || []).filter(Boolean);
    if (!items.length) return;
    if (items.length === 1 && items[0].type !== 'folder') {
      return op === 'convert' ? openConvert(items[0]) : openCompress(items[0]);
    }
    try { await loadCaps(); } catch (_) { D.toast(t('conv.capsFail'), 'error'); return; }
    const note = D.toast(t('conv.batch.reading'), 'loading', { sticky: true });
    let plan;
    try {
      plan = await D.api.post('drive/convert/plan', {
        items: items.map((x) => ({ id: x.id, name: x.name, mime: x.mime || '', size: x.size || 0, folder: x.type === 'folder' })),
      });
    } catch (err) {
      note.update(err.message || t('conv.failed'), 'error');
      return;
    }
    note.dismiss();
    if (!plan.files.length) { D.toast(t('conv.batch.empty'), 'error'); return; }
    const folders = items.filter((x) => x.type === 'folder').length;
    const head = `<p class="conv-src"><span class="material-symbols-outlined">${folders ? 'folder_copy' : 'files'}</span><span class="conv-src-name">${esc(folders ? t('conv.batch.countF', plan.files.length, folders) : t('conv.batch.count', plan.files.length))}</span></p>`
      + (plan.truncated ? `<p class="conv-note"><span class="material-symbols-outlined">warning</span>${esc(t('conv.batch.truncated', plan.max))}</p>` : '');
    if (op === 'convert') openBatchConvert(plan, head);
    else openBatchCompress(plan, head);
  }

  function destNote(op) {
    const base = t(op === 'convert' ? 'conv.batch.destConvert' : 'conv.batch.destCompress');
    return `<p class="conv-note"><span class="material-symbols-outlined">folder</span>${esc(t('conv.batch.destNote', base))}</p>`;
  }

  function reasonSummary(skipped) {
    const by = {};
    skipped.forEach((x) => { by[x.reason] = (by[x.reason] || 0) + 1; });
    return Object.keys(by).map((r) => t('conv.batch.reason.' + r, by[r])).join(' · ');
  }

  function openBatchConvert(plan, head) {
    const files = plan.files;
    // Formatos de destino: los que admite al menos un archivo (con cuántos)
    const counts = {};
    files.forEach((f) => {
      const c = classify(f, 'convert', null);
      c.info.convert.forEach((tg) => { counts[tg] = (counts[tg] || 0) + 1; });
    });
    const targets = Object.keys(counts);
    if (!targets.length) { D.toast(t('conv.batch.nothing'), 'error'); return; }
    const groups = {};
    targets.forEach((tg) => { (groups[TARGET_KIND[tg] || 'doc'] = groups[TARGET_KIND[tg] || 'doc'] || []).push(tg); });
    const body = head + `<p class="conv-sub">${esc(t('conv.batch.chooseTarget'))}</p>`
      + GROUP_ORDER.filter((g) => groups[g]).map((g) => `<div class="conv-group"><div class="conv-group-title">${esc(t('conv.group.' + g))}</div><div class="conv-chips">`
        + groups[g].map((tg) => `<button type="button" class="conv-chip-btn" data-fmt="${esc(tg)}" aria-pressed="false">${esc(tg.toUpperCase())} <small>${counts[tg]}/${files.length}</small></button>`).join('')
        + '</div></div>').join('')
      + '<p class="conv-hint" id="cvHint" aria-live="polite"></p>' + destNote('convert');
    D.showModal(t('conv.batch.convertTitle'), body, footer(t('conv.start')));
    const go = document.getElementById('mSave');
    let target = '';
    document.querySelectorAll('#modalBody .conv-chips').forEach((c) => bindSingleChoice(c, (b) => {
      target = b.dataset.fmt;
      document.querySelectorAll('#modalBody .conv-chip-btn').forEach((x) => { if (x !== b) x.setAttribute('aria-pressed', 'false'); });
      const ok = files.filter((f) => classify(f, 'convert', target).ok);
      const skipped = files.filter((f) => !classify(f, 'convert', target).ok).map((f) => ({ f, reason: classify(f, 'convert', target).reason }));
      let h = t('conv.batch.willConvert', ok.length, files.length);
      if (skipped.length) h += ' · ' + t('conv.batch.willSkip', skipped.length) + ' (' + reasonSummary(skipped) + ')';
      document.getElementById('cvHint').textContent = h;
      go.textContent = t('conv.batch.runConvert', ok.length);
      (go as HTMLInputElement).disabled = ok.length === 0;
    }));
    document.getElementById('cvCancel').onclick = D.hideModal;
    go.onclick = () => {
      if (!target) return;
      const ok = files.filter((f) => classify(f, 'convert', target).ok);
      const skipped = files.filter((f) => !classify(f, 'convert', target).ok).map((f) => ({ name: f.name, reason: t('conv.batch.reason.' + classify(f, 'convert', target).reason, 1) }));
      D.hideModal();
      runBatch('convert', ok, skipped, { target });
    };
  }

  function openBatchCompress(plan, head) {
    const files = plan.files;
    const cls = files.map((f) => ({ f, c: classify(f, 'compress', null) }));
    const ok = cls.filter((x) => x.c.ok);
    if (!ok.length) { D.toast(t('conv.batch.nothing'), 'error'); return; }
    const zipN = ok.filter((x) => x.c.info.compress === 'zip').length;
    const skipped = cls.filter((x) => !x.c.ok);
    const lv = ['low', 'balanced', 'high'].map((k) => ({ val: k, label: t('conv.level.' + k) }));
    const body = head + `<p class="conv-sub">${esc(t('conv.chooseLevel'))}</p>`
      + `<div class="conv-chips" id="cvLevels">${chipButtons(lv, 'data-level', 'balanced')}</div>`
      + '<p class="conv-hint" id="cvHint" aria-live="polite"></p>'
      + `<p class="conv-note ok"><span class="material-symbols-outlined">check_circle</span>${esc(t('conv.keepRes'))}</p>`
      + `<p class="conv-note"><span class="material-symbols-outlined">compress</span>${esc(t('conv.batch.willCompress', ok.length, files.length))}${zipN ? ' ' + esc(t('conv.batch.zipSome', zipN)) : ''}${skipped.length ? ' ' + esc(t('conv.batch.willSkip', skipped.length)) + ' (' + esc(reasonSummary(skipped.map((x) => ({ reason: x.c.reason })))) + ')' : ''}</p>`
      + destNote('compress');
    D.showModal(t('conv.batch.compressTitle'), body, footer(t('conv.batch.runCompress', ok.length)));
    const go = document.getElementById('mSave');
    (go as HTMLInputElement).disabled = false;
    let level = 'balanced';
    const hint = document.getElementById('cvHint');
    const setHint = () => { hint.textContent = t('conv.levelHint.' + level); };
    bindSingleChoice(document.getElementById('cvLevels'), (b) => { level = b.dataset.level; setHint(); });
    setHint();
    document.getElementById('cvCancel').onclick = D.hideModal;
    go.onclick = () => {
      D.hideModal();
      runBatch('compress', ok.map((x) => x.f), skipped.map((x) => ({ name: x.f.name, reason: t('conv.batch.reason.' + x.c.reason, 1) })), { level });
    };
  }

  async function runBatch(op, files, skipped, opts) {
    if (!files.length) return;
    const paths = files.map((f) => f.path).filter((p) => p && p.length);
    let dest;
    try {
      dest = await D.api.post('drive/convert/dest', { parent: D.folderId(), op, lang: D.lang(), paths });
    } catch (err) {
      D.toast(err.message || t('conv.failed'), 'error');
      return;
    }
    const b = ({
      id: 'b' + Math.random().toString(36).slice(2), op, total: files.length, queue: files.slice(), skipped: skipped.slice(),
      failed: [], ok: 0, finished: false, cancelled: false, active: new Map(), jobIds: new Set(), dest, opts,
    } as Record<string, any>);
    batches.set(b.id, b);
    b.ui = makeCard(t(op === 'convert' ? 'conv.batch.titleConvert' : 'conv.batch.titleCompress', files.length, dest.rootName), 'sync', () => cancelBatch(b));
    dockHost().appendChild(b.ui.card);
    updateBatch(b);
    const workers = [];
    for (let i = 0; i < 2; i++) workers.push(batchWorker(b, dest));
    await Promise.all(workers);
    finishBatch(b);
  }

  function updateBatch(b) {
    if (!b.ui || b.finished) return;
    const done = b.ok + b.failed.length + b.skipped.filter((x) => x.ran).length;
    let part = 0;
    b.active.forEach((p) => { part += (p || 0) / 100; });
    const pct = Math.min(99, Math.round(((done + part) / b.total) * 100));
    b.ui.fill.style.width = Math.max(2, pct) + '%';
    b.ui.meta.textContent = t('conv.batch.progress', Math.min(done + 1, b.total), b.total) + ' · ' + pct + '%';
    const names = [];
    b.active.forEach((_, k) => { if (b.names && b.names.get(k)) names.push(b.names.get(k)); });
    b.ui.cur.textContent = names.join(', ');
  }

  async function batchWorker(b, dest) {
    b.names = b.names || new Map();
    while (!b.cancelled && b.queue.length) {
      const f = b.queue.shift();
      const key = f.id;
      b.active.set(key, 0);
      b.names.set(key, f.name);
      updateBatch(b);
      try { await batchOne(b, f, dest, key); } catch (err) { b.failed.push({ name: f.name, reason: (err && err.message) || t('conv.failed') }); }
      b.active.delete(key);
      b.names.delete(key);
      updateBatch(b);
    }
  }

  async function batchOne(b, f, dest, key) {
    const payload = ({ id: f.id, lang: D.lang(), op: b.op, dest: dest.map[(f.path || []).join('/')] || dest.rootId, keepName: true } as Record<string, any>);
    if (b.op === 'convert') payload.target = b.opts.target; else payload.level = b.opts.level;
    let st = null;
    for (let tries = 0; tries < 40 && !b.cancelled; tries++) { // si el servidor tiene los cupos ocupados, se espera
      try { st = await D.api.post('drive/convert/start', payload); break; } catch (err) {
        if (err.code === 'conv_busy') { await sleep(2500); continue; }
        b.failed.push({ name: f.name, reason: err.message || t('conv.failed') });
        if (err.code === 'rate_limited') b.queue.length = 0; // se agotó el cupo: no se siguen lanzando archivos
        return;
      }
    }
    if (!st) { if (!b.cancelled) b.failed.push({ name: f.name, reason: t('conv.batch.busy') }); return; }
    b.jobIds.add(st.job);
    let netFails = 0;
    while (!b.cancelled) {
      let r;
      try { r = await D.api.post('drive/convert/tick', { job: st.job }); netFails = 0; } catch (err) {
        if (err.code === 'conv_gone') { b.failed.push({ name: f.name, reason: t('conv.gone') }); break; }
        if (++netFails > 6) { b.failed.push({ name: f.name, reason: err.message || t('conv.failed') }); break; }
        await sleep(1500 * netFails);
        continue;
      }
      if (b.cancelled) break;
      b.active.set(key, r.pct || 0);
      updateBatch(b);
      if (r.phase === 'done') { b.ok++; break; }
      if (r.phase === 'error') {
        if (r.code === 'no_gain') b.skipped.push({ name: f.name, reason: r.error, ran: true });
        else b.failed.push({ name: f.name, reason: r.error || t('conv.failed') });
        break;
      }
      await sleep(Math.max(0, r.waitMs || 250));
    }
    discard(st.job);
    b.jobIds.delete(st.job);
  }

  function finishBatch(b) {
    b.finished = true;
    if (b.cancelled) return;
    const u = b.ui;
    const bad = b.failed.length;
    const skipped = b.skipped.length;
    u.ic.classList.remove('conv-spin');
    u.ic.textContent = bad ? 'warning' : 'check_circle';
    u.card.classList.toggle('is-ok', !bad);
    u.card.classList.toggle('is-error', !!bad && !b.ok);
    u.fill.style.width = '100%';
    const parts = [t('conv.batch.nOk', b.ok)];
    if (skipped) parts.push(t('conv.batch.nSkipped', skipped));
    if (bad) parts.push(t('conv.batch.nFailed', bad));
    u.meta.textContent = parts.join(' · ');
    u.cur.textContent = '';
    const lines = b.failed.concat(b.skipped).slice(0, 4).map((x) => x.name + ': ' + x.reason);
    const more = b.failed.length + b.skipped.length - lines.length;
    u.note.textContent = lines.join('\n') + (more > 0 ? '\n' + t('conv.batch.more', more) : '');
    u.x.setAttribute('aria-label', t('conv.dock.dismiss'));
    u.x.title = t('conv.dock.dismiss');
    u.x.onclick = () => removeBatch(b);
    if (!bad && !skipped) setTimeout(() => removeBatch(b), 9000);
    if (b.ok === 0) { // nada que guardar: se retira la carpeta vacía (a la papelera de Drive, recuperable)
      D.api.post('drive/delete', { ids: [b.dest.rootId] }).catch(() => {});
    } else {
      if (D.isFilesView()) fresh.add(b.dest.rootId);
      D.toast(t('conv.batch.doneToast', b.dest.rootName));
    }
    Promise.resolve().then(async () => {
      try {
        D.invalidate(D.folderId());
        if (D.isFilesView()) await D.reload();
      } catch (_) { /* se actualizará al volver */ }
    });
  }

  function removeBatch(b) {
    if (b.ui && b.ui.card.parentNode) b.ui.card.remove();
    batches.delete(b.id);
    dockTidy();
  }

  function cancelBatch(b) {
    b.cancelled = true;
    b.jobIds.forEach((j) => discard(j));
    removeBatch(b);
    D.toast(t('conv.batch.cancelled'));
    Promise.resolve().then(async () => {
      try { D.invalidate(D.folderId()); if (D.isFilesView()) await D.reload(); } catch (_) { /* noop */ }
    });
  }

  /* ---------------- Dock de progreso ---------------- */

  function el(tag, cls, text?) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Contenedor único de avisos de progreso: conversiones, lotes y preparación de ZIP
  function dockHost() {
    let d = document.getElementById('convDock');
    if (!d) {
      d = el('div', 'conv-dock');
      d.id = 'convDock';
      d.setAttribute('role', 'region');
      d.setAttribute('aria-label', D ? t('conv.dock.title') : 'Progress');
      document.body.appendChild(d);
    }
    document.body.classList.add('has-conv-dock');
    return d;
  }

  function dockTidy() {
    const d = document.getElementById('convDock');
    if (d && !d.children.length) { d.remove(); document.body.classList.remove('has-conv-dock'); }
  }

  function runningCount() {
    let n = 0;
    jobs.forEach((j) => { if (!j.finished) n++; });
    batches.forEach((b) => { if (!b.finished) n++; });
    return n;
  }

  function makeCard(titleText, icon, onClose) {
    const card = el('div', 'conv-card');
    const head = el('div', 'conv-card-head');
    const ic = el('span', 'material-symbols-outlined', icon);
    ic.classList.add('conv-spin');
    const title = el('div', 'conv-card-title', titleText);
    title.title = titleText;
    const x = el('button', 'icon-btn conv-x');
    x.type = 'button';
    x.setAttribute('aria-label', t('conv.dock.cancel'));
    x.title = t('conv.dock.cancel');
    x.appendChild(el('span', 'material-symbols-outlined', 'close'));
    x.onclick = onClose;
    head.append(ic, title, x);
    const bar = el('div', 'conv-bar');
    const fill = el('div', 'conv-bar-fill');
    bar.appendChild(fill);
    const meta = el('div', 'conv-meta');
    const cur = el('div', 'conv-cur');
    const note = el('div', 'conv-card-note');
    card.append(head, bar, meta, cur, note);
    return { card, ic, title, fill, meta, cur, note, x };
  }

  function buildCard(j) {
    j.ui = makeCard(j.outName, 'sync', () => cancelJob(j));
    return j.ui.card;
  }

  function setStatus(j, st) {
    const u = j.ui;
    if (!u) return;
    let label;
    if (st.phase === 'download') label = t('conv.dock.download');
    else if (st.phase === 'upload') label = t('conv.dock.upload');
    else label = st.queued ? t('conv.dock.queued') : t('conv.dock.process');
    u.meta.textContent = label + ' · ' + (st.pct || 0) + '%';
    u.fill.style.width = Math.max(2, Math.min(100, st.pct || 0)) + '%';
  }

  function finishCard(j, ok, message) {
    j.finished = true;
    const u = j.ui;
    if (!u) return;
    u.ic.classList.remove('conv-spin');
    u.ic.textContent = ok ? 'check_circle' : 'error';
    u.card.classList.toggle('is-ok', ok);
    u.card.classList.toggle('is-error', !ok);
    u.fill.style.width = ok ? '100%' : u.fill.style.width;
    u.meta.textContent = message;
    u.x.setAttribute('aria-label', t('conv.dock.dismiss'));
    u.x.title = t('conv.dock.dismiss');
    u.x.onclick = () => removeCard(j);
    if (ok) setTimeout(() => removeCard(j), 9000);
  }

  function removeCard(j) {
    if (j.ui && j.ui.card.parentNode) j.ui.card.remove();
    jobs.delete(j.id);
    dockTidy();
  }

  /* ---------------- Trabajos ---------------- */

  async function startJob(file, payload) {
    let st;
    try {
      st = await D.api.post('drive/convert/start', { id: file.id, lang: D.lang(), ...payload });
    } catch (err) {
      D.toast(err.message || t('conv.failed'), 'error');
      return;
    }
    const j = { id: st.job, name: st.name, outName: st.outName, cancelled: false, finished: false, folderId: D.folderId() };
    jobs.set(j.id, j);
    dockHost().appendChild(buildCard(j));
    setStatus(j, st);
    pump(j);
  }

  async function pump(j) {
    let netFails = 0;
    while (!j.cancelled) {
      let st;
      try {
        st = await D.api.post('drive/convert/tick', { job: j.id });
        netFails = 0;
      } catch (err) {
        if (err.code === 'conv_gone') { finishCard(j, false, t('conv.gone')); return; }
        netFails++;
        if (netFails > 6) { finishCard(j, false, err.message || t('conv.failed')); return; }
        await sleep(1500 * netFails);
        continue;
      }
      if (j.cancelled) return;
      if (st.phase === 'done') { await onDone(j, st); return; }
      if (st.phase === 'error') { onError(j, st); return; }
      setStatus(j, st);
      await sleep(Math.max(0, st.waitMs || 300));
    }
  }

  function discard(jobId) {
    D.api.post('drive/convert/cancel', { job: jobId }).catch(() => {});
  }

  async function onDone(j, st) {
    const r = st.result || {};
    discard(j.id); // libera el job en el servidor (el resultado ya está en Drive)
    finishCard(j, true, t('conv.dock.done'));
    if (st.note && j.ui) j.ui.note.textContent = noteText(st.note);
    if (D.isFilesView() && r.id) fresh.add(r.id);
    try {
      D.invalidate(r.parentId);
      D.invalidate(D.folderId());
      if (D.isFilesView()) await D.reload();
    } catch (_) { /* la lista se actualizará al volver */ }
    D.toast(t('conv.doneToast', r.name || j.outName));
    if (r.parentId && D.folderId() !== r.parentId && D.isFilesView()) D.toast(t('conv.savedElsewhere'));
    if (r.id) {
      const row = document.querySelector('#filesBody tr.fresh-row');
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function noteText(code) {
    const k = 'conv.note.' + code;
    const s = t(k);
    return s === k ? '' : s;
  }

  function onError(j, st) {
    discard(j.id);
    finishCard(j, false, st.error || t('conv.failed'));
    if (j.ui && st.code === 'no_gain') j.ui.ic.textContent = 'info';
  }

  function cancelJob(j) {
    j.cancelled = true;
    discard(j.id);
    removeCard(j);
    D.toast(t('conv.cancelled'));
  }

  /* ---------------- Resaltado de copias nuevas ---------------- */

  const api = {
    init,
    openMenu,
    openConvert,
    openCompress,
    openResize,
    openForSelection,
    dockHost,
    dockTidy,
    isFresh: (id) => fresh.has(id),
    hasFresh: () => fresh.size > 0,
    forget: (ids) => { (ids || []).forEach((i) => fresh.delete(i)); },
    clearFresh: () => { fresh.clear(); },
    running: runningCount,
  };
  window.LPConvert = api;
})();
