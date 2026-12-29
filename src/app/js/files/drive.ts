/* Launchpad — Archivos (Google Drive): listado, vista previa, iconos de carpeta y menú contextual. Se carga al abrir la vista Archivos. */
(function () {
  'use strict';

  window.LPDriveFactory = function (ctx) {
    const { FOLDER_ICONS, upgradeIconPicker, L, api, appLang, driveDownloadSelected, ensureConvert, escapeAttr, escapeHtml, formatDate, formatSize, hideModal, parseJsonResponse, scheduleSave, showModal, state, t, toast, withLoader } = ctx;

    function renderFilesBreadcrumb() {
      const el = document.getElementById('filesBreadcrumb');
      if (!el) return;
      const stack = state.driveStack && state.driveStack.length
        ? state.driveStack
        : [{ id: 'root', name: t('files.myDrive') }];
      el.innerHTML = stack.map((item, i) => {
        const isLast = i === stack.length - 1;
        if (isLast) {
          return `<span class="crumb current">${escapeHtml(item.name)}</span>`;
        }
        return `<button type="button" class="crumb link" data-idx="${i}">${escapeHtml(item.name)}</button><span class="crumb-sep">/</span>`;
      }).join('');
      el.querySelectorAll('button.crumb').forEach(btn => {
        btn.onclick = () => {
          const idx = parseInt(btn.dataset.idx, 10);
          const target = state.driveStack[idx];
          state.driveStack = state.driveStack.slice(0, idx + 1);
          loadDriveFolder(target.id);
        };
      });
    }


    function invalidateDriveCache(folderId) {
      if (folderId) delete state.driveCache[folderId];
      else state.driveCache = {};
      state.folderSizeCache = {};
    }



    /**
     * Botón «Cargar más» de «Mis archivos». Un único sitio: se quita el anterior (puede ser de otra carpeta o de
     * un token ya gastado) y se crea solo si hay token. El pageToken de Drive solo vale con la misma consulta, así
     * que la petición se ata a la carpeta con la que se creó el botón y, si el usuario cambió de carpeta mientras
     * tanto, la respuesta se descarta en vez de mezclarla.
     */
    function syncLoadMore(folderId) {
      const old = document.getElementById('driveLoadMore');
      if (old) old.remove();
      const token = state.driveNextPageToken;
      if (!token) return;
      const wrap = document.querySelector('.files-table-wrap');
      if (!wrap) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'driveLoadMore';
      btn.className = 'secondary-btn';
      btn.style.margin = '12px auto';
      btn.style.display = 'block';
      btn.textContent = t('files.loadMore');
      btn.onclick = async () => {
        const sent = state.driveNextPageToken;
        if (!sent || state.driveFolderId !== folderId) { btn.remove(); return; }
        btn.disabled = true;
        btn.textContent = t('files.loading');
        try {
          const moreData = await api.driveList(folderId, sent);
          if (state.driveFolderId !== folderId || state.driveNextPageToken !== sent) return; // cambió de carpeta o se recargó
          state.driveFiles = [...(state.driveFiles || []), ...(moreData.files || [])];
          state.driveNextPageToken = moreData.nextPageToken || null;
          renderFilesFromDrive();
          syncLoadMore(folderId);
        } catch (e) {
          btn.disabled = false;
          btn.textContent = t('files.loadMore');
          toast(e.message || t('common.error'), 'error');
        }
      };
      wrap.appendChild(btn);
    }

    async function loadDriveFolder(folderId = 'root', opts = ({} as Record<string, any>)) {
      const force = !!opts.force;
      const silent = !!opts.silent;
      const busyEls = silent ? [] : window.LPBusy.filesTargets([]);
      window.LPBusy.on(busyEls); // solo la tabla de archivos muestra la carga
      const body = document.getElementById('filesBody');
      try {
        state.selectedFiles.clear();
        state.lastSelectedId = null;
        updateSelectionBar();

        const cached = state.driveCache[folderId];
        const fresh = cached && (Date.now() - cached.ts) < state.driveCacheTTL;
        if (!force && fresh && cached.files) {
          state.driveFolderId = folderId;
          state.driveFiles = cached.files;
          state.driveSource = cached.source || 'google_drive';
          state.driveNextPageToken = cached.nextPageToken || null;
          if (folderId === 'root') state.driveStack = [{ id: 'root', name: t('files.myDrive') }];
          renderFilesFromDrive();
          syncLoadMore(folderId);
          // Soft refresh in background
          api.driveList(folderId).then((data) => {
            state.driveCache[folderId] = {
              files: data.files || [],
              ts: Date.now(),
              source: data.source,
              nextPageToken: data.nextPageToken,
            };
            if (state.driveFolderId === folderId) {
              state.driveFiles = data.files || [];
              state.driveNextPageToken = data.nextPageToken || null;
              renderFilesFromDrive();
              syncLoadMore(folderId);
            }
          }).catch(() => {});
          return;
        }

        if (body) body.innerHTML = '<tr><td colspan="5" class="files-loading">' + t('files.loadingDrive') + '</td></tr>';
        const data = await api.driveList(folderId);
        state.driveFolderId = data.folderId || folderId;
        state.driveFiles = data.files || [];
        state.driveSource = data.source || 'google_drive';
        state.driveNextPageToken = data.nextPageToken || null;
        state.driveCache[folderId] = {
          files: state.driveFiles,
          ts: Date.now(),
          source: state.driveSource,
          nextPageToken: state.driveNextPageToken,
        };
        if (!state.driveStack || !state.driveStack.length) {
          state.driveStack = [{ id: 'root', name: t('files.myDrive') }];
        }
        if (folderId === 'root') {
          state.driveStack = [{ id: 'root', name: t('files.myDrive') }];
        }
        renderFilesFromDrive();
        syncLoadMore(state.driveFolderId || folderId);
      } catch (e) {
        console.error(e);
        if (body) {
          body.innerHTML = `<tr><td colspan="5">
            <div class="drive-error">
              <p>${escapeHtml(e.message || t('files.driveError'))}</p>
              <div class="drive-error-actions">
                <button type="button" class="primary-btn" id="retryDrive">${t('common.retry')}</button>
                <button type="button" class="ghost-btn" id="reauthDrive">${t('files.reconnect')}</button>
              </div>
            </div>
          </td></tr>`;
          document.getElementById('retryDrive')?.addEventListener('click', () => loadDriveFolder(folderId, { force: true }));
          document.getElementById('reauthDrive')?.addEventListener('click', () => { window.location.href = 'api/auth/login.php'; });
        }
        renderFilesBreadcrumb();
      } finally {
        window.LPBusy.off(busyEls);
      }
    }


    // ---- Destacados (estrella de Drive) ----
    const starBusy = new Set(); // ids con una petición en curso: evita que dos clics rápidos se pisen
    const allStarred = (ids) => ids.length > 0 && ids.every((id) => { const f = (state.driveFiles || []).find((x) => x.id === id); return !!(f && f.starred); });
    /**
     * Destaca (want=true) o quita de destacados (want=false) carpetas y archivos de «Mis archivos».
     * Optimista: la estrella cambia al instante y se revierte, elemento a elemento, si la API falla.
     * El servidor admite 100 ids por petición, así que se envía por lotes y se mira el resultado de cada id.
     */
    async function setStarred(ids, want) {
      const items = [...new Set(ids)].map((id) => (state.driveFiles || []).find((x) => x.id === id))
        .filter((f) => f && !starBusy.has(f.id) && !!f.starred !== want);
      if (!items.length) return;
      const sent = items.map((f) => f.id);
      sent.forEach((id) => starBusy.add(id));
      items.forEach((f) => { f.starred = want; });
      renderFilesFromDrive();
      const failed = new Set();
      let errMsg = '';
      for (let i = 0; i < sent.length; i += 100) {
        const chunk = sent.slice(i, i + 100);
        if (errMsg) { chunk.forEach((id) => failed.add(id)); continue; } // tras un error de red/límite no se insiste
        try {
          const res = await api.post('drive/star', { ids: chunk, starred: want });
          const byId = new Map(((res && res.results) || []).map((r) => [r.id, r]));
          chunk.forEach((id) => { const r = byId.get(id); if (!r || !(r as any).ok) failed.add(id); });
        } catch (e) {
          errMsg = (e && e.message) || t('common.error');
          chunk.forEach((id) => failed.add(id));
        }
      }
      items.forEach((f) => { if (failed.has(f.id)) f.starred = !want; });
      sent.forEach((id) => starBusy.delete(id));
      renderFilesFromDrive();
      updateSelectionBar();
      const okN = sent.length - failed.size;
      if (failed.size) toast(errMsg || t('files.starPartial', failed.size, sent.length), 'error');
      else toast(okN === 1 ? t(want ? 'files.starAdded' : 'files.starRemoved') : t(want ? 'files.starAddedN' : 'files.starRemovedN', okN));
    }

    function updateSelectionBar() {
      // folder icon button injected below
      const bar = document.getElementById('filesSelectionBar');
      const countEl = document.getElementById('filesSelectionCount');
      const n = state.selectedFiles.size;
      if (bar) bar.hidden = n === 0;
      if (countEl) countEl.textContent = n ? t('files.selectedN', n) : '';
      const starBtn = document.getElementById('selStarBtn');
      if (starBtn && n) {
        const un = allStarred([...state.selectedFiles]);
        const lbl = starBtn.querySelector('span');
        if (lbl) lbl.textContent = t(un ? 'files.unstar' : 'files.star');
        starBtn.setAttribute('aria-pressed', un ? 'true' : 'false');
      }
    }


    function getFolderIcon(folderId) {
      const map = (state.config && state.config.folderIcons) || {};
      const v = map[folderId];
      return (typeof v === 'string' && v) ? v : null;
    }


    function isFolderIconUrl(v) {
      return typeof v === 'string' && /[/:]/.test(v);
    }


    // Color de carpeta: se guarda dentro del mismo valor, «<icono>__<rrggbb>» (los saneadores solo admiten [a-z0-9_], así no
    // hace falta tocar el esquema): p. ej. «folder_special__e5484d». Sin color = el de acento.
    const FOLDER_COLORS = [
      'e5484d', 'f76b15', 'f59e0b', 'eab308',
      '65a30d', '2e9d5b', '12a594', '06b6d4',
      '0284c7', '3e63dd', '6366f1', '8e4ec6',
      'd6409f', 'f43f5e', '7b8794', '475569'
    ];
    function splitIconColor(v) {
      if (typeof v !== 'string' || isFolderIconUrl(v)) return { name: v || 'folder', color: '' };
      const m = /^(.*)__([0-9a-f]{6})$/.exec(v);
      return m ? { name: m[1] || 'folder', color: m[2] } : { name: v, color: '' };
    }
    const joinIconColor = (name, color) => (color ? (name || 'folder') + '__' + color : (name || 'folder'));

    /**
     * Estudio unificado de personalización de carpeta (vista previa en vivo, paleta + color libre, iconos buscables e imagen/URL).
     * Devuelve { getValue() } para leer el valor final (<icono>__<rrggbb>, URL o null si es el predeterminado).
     */
    function mountFolderStudio(opts) {
      const host = opts && opts.host;
      if (!host) return { getValue: () => null };
      const uid = 'fe' + Math.random().toString(36).slice(2, 7);
      const allowImage = opts.allowImage !== false;
      const initVal = opts.initialValue || '';
      const initIsUrl = allowImage && isFolderIconUrl(initVal);
      const initSplit = !initIsUrl ? splitIconColor(initVal || 'folder') : { name: 'folder', color: '' };

      const st = {
        mode: initIsUrl ? 'image' : 'icon',
        icon: initSplit.name || 'folder',
        color: initSplit.color || '',
        url: initIsUrl ? initVal : '',
        name: opts.initialName || ''
      };

      const isCustomColor = () => !!st.color && !FOLDER_COLORS.includes(st.color);
      const isCustomized = () => (st.mode === 'image' && !!st.url) || st.icon !== 'folder' || !!st.color;
      const fallbackGrid = FOLDER_ICONS.map(ic =>
        `<button type="button" class="icon-opt ${ic === st.icon ? 'selected' : ''}" data-icon="${escapeAttr(ic)}" title="${ic}">
          <span class="material-symbols-outlined">${ic}</span>
        </button>`
      ).join('');

      host.className = 'fe-studio';
      host.innerHTML = `
        <div class="fe-hero" id="${uid}-hero">
          <div class="fe-badge" id="${uid}-badge"></div>
          <div class="fe-hero-meta">
            <span class="fe-hero-kicker">${escapeHtml(t('files.previewLabel'))}</span>
            <div class="fe-hero-name" id="${uid}-name"></div>
            <div class="fe-hero-pill" id="${uid}-pill"></div>
          </div>
          <button type="button" class="fe-reset-btn" id="${uid}-reset" title="${escapeAttr(t('files.resetStyle'))}" hidden>
            <span class="material-symbols-outlined" aria-hidden="true">restart_alt</span>
            <span>${escapeHtml(t('files.resetStyle'))}</span>
          </button>
        </div>
        <div class="fe-section">
          <div class="fe-section-head">
            <label>${escapeHtml(t('files.folderColor'))}</label>
            <span class="color-hex-badge" id="${uid}-hex" hidden></span>
          </div>
          <div class="color-picker" id="${uid}-colors" role="radiogroup" aria-label="${escapeAttr(t('files.folderColor'))}">
            <button type="button" class="color-opt none ${st.color ? '' : 'selected'}" data-color="" title="${escapeAttr(t('files.colorDefault'))}" aria-label="${escapeAttr(t('files.colorDefault'))}" role="radio" aria-checked="${st.color ? 'false' : 'true'}">
              <span class="material-symbols-outlined">block</span>
            </button>
            ${FOLDER_COLORS.map(c => `<button type="button" class="color-opt ${c === st.color ? 'selected' : ''}" data-color="${c}" style="--c:#${c}" title="#${c}" aria-label="#${c}" role="radio" aria-checked="${c === st.color ? 'true' : 'false'}"></button>`).join('')}
            <label class="color-custom-wrap ${isCustomColor() ? 'selected' : ''}" id="${uid}-cwrap" title="${escapeAttr(t('files.colorCustom'))}">
              <input type="color" id="${uid}-cpick" value="#${st.color || '3e63dd'}" aria-label="${escapeAttr(t('files.colorCustom'))}">
              <span class="color-custom-dot"><span class="material-symbols-outlined" aria-hidden="true">colorize</span></span>
            </label>
          </div>
        </div>
        <div class="fe-section">
          <div class="fe-section-head">
            <label>${escapeHtml(t('files.folderIcon'))}</label>
            ${allowImage ? `<div class="fe-tabs" role="tablist">
              <button type="button" class="fe-tab" role="tab" data-fetab="icon" aria-selected="${st.mode === 'icon' ? 'true' : 'false'}">${escapeHtml(t('files.tabIcons'))}</button>
              <button type="button" class="fe-tab" role="tab" data-fetab="image" aria-selected="${st.mode === 'image' ? 'true' : 'false'}">${escapeHtml(t('files.tabImage'))}</button>
            </div>` : ''}
          </div>
          <div id="${uid}-iconPane" ${st.mode === 'icon' ? '' : 'hidden'}>
            <div class="icon-picker" id="${uid}-picker">${fallbackGrid}</div>
          </div>
          ${allowImage ? `<div class="fe-image-panel" id="${uid}-imgPane" ${st.mode === 'image' ? '' : 'hidden'}>
            <div class="fe-image-row">
              <input type="url" class="fe-url" id="${uid}-url" placeholder="https://example.com/icon.png" value="${escapeAttr(st.url)}">
              <label class="ghost-btn file-pick-btn">
                <span class="material-symbols-outlined" aria-hidden="true">upload</span>
                <span>${escapeHtml(t('common.upload'))}</span>
                <input type="file" id="${uid}-file" accept="image/*" hidden>
              </label>
            </div>
          </div>` : ''}
        </div>`;

      const hero = document.getElementById(uid + '-hero');
      const badge = document.getElementById(uid + '-badge');
      const nameEl = document.getElementById(uid + '-name');
      const pill = document.getElementById(uid + '-pill');
      const resetBtn = document.getElementById(uid + '-reset');
      const hexBadge = document.getElementById(uid + '-hex');
      const cwrap = document.getElementById(uid + '-cwrap');
      const cpick = document.getElementById(uid + '-cpick');
      const pickerEl = document.getElementById(uid + '-picker');
      const iconPane = document.getElementById(uid + '-iconPane');
      const imgPane = document.getElementById(uid + '-imgPane');
      const urlInput = document.getElementById(uid + '-url');
      const fileInput = document.getElementById(uid + '-file');

      let popTimer = null;
      function pulseBadge() {
        badge.classList.remove('is-pop');
        void badge.offsetWidth;
        badge.classList.add('is-pop');
        clearTimeout(popTimer);
        popTimer = setTimeout(() => badge.classList.remove('is-pop'), 220);
      }

      function renderPreview(animate) {
        const displayName = (opts.nameInput ? opts.nameInput.value.trim() : st.name) || t('files.untitledFolder');
        if (st.color) hero.style.setProperty('--fe-color', '#' + st.color);
        else hero.style.removeProperty('--fe-color');

        nameEl.textContent = displayName;
        if (st.mode === 'image' && st.url) {
          badge.innerHTML = `<img src="${escapeAttr(st.url)}" alt="">`;
          pill.innerHTML = `<img src="${escapeAttr(st.url)}" alt=""><span>${escapeHtml(displayName)}</span>`;
        } else {
          const icName = escapeHtml(st.icon || 'folder');
          badge.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${icName}</span>`;
          pill.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${icName}</span><span>${escapeHtml(displayName)}</span>`;
        }
        resetBtn.hidden = !isCustomized();
        if (st.color) {
          hexBadge.textContent = '#' + st.color;
          hexBadge.hidden = false;
        } else {
          hexBadge.hidden = true;
        }
        if (animate) pulseBadge();
      }

      function syncColorSelection() {
        host.querySelectorAll('#' + uid + '-colors .color-opt').forEach(b => {
          const on = (b.dataset.color || '') === st.color;
          b.classList.toggle('selected', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        cwrap.classList.toggle('selected', isCustomColor());
        if (st.color) (cpick as HTMLInputElement).value = '#' + st.color;
      }

      // Evitar que pulsar Intro en el buscador de iconos o en la URL envíe el modal entero
      host.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target && e.target.matches('.fi-search, .fe-url')) {
          e.stopPropagation();
        }
      }, true);

      if (opts.nameInput) {
        opts.nameInput.addEventListener('input', () => renderPreview(false));
      }

      host.querySelectorAll('#' + uid + '-colors .color-opt').forEach(b => {
        b.onclick = () => {
          st.color = b.dataset.color || '';
          if (st.mode === 'image' && !st.url) st.mode = 'icon';
          syncColorSelection();
          renderPreview(true);
        };
      });

      cpick.addEventListener('input', () => {
        st.color = (cpick as HTMLInputElement).value.replace('#', '').toLowerCase();
        syncColorSelection();
        renderPreview(false);
      });
      cpick.addEventListener('change', () => pulseBadge());

      resetBtn.onclick = () => {
        st.mode = 'icon';
        st.icon = 'folder';
        st.color = '';
        st.url = '';
        if (urlInput) (urlInput as HTMLInputElement).value = '';
        if (iconPane) iconPane.hidden = false;
        if (imgPane) imgPane.hidden = true;
        host.querySelectorAll('.fe-tab').forEach(tb => tb.setAttribute('aria-selected', tb.dataset.fetab === 'icon' ? 'true' : 'false'));
        syncColorSelection();
        pickerEl.querySelectorAll('.icon-opt').forEach(b => {
          const on = b.dataset.icon === 'folder';
          b.classList.toggle('selected', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        renderPreview(true);
      };

      if (allowImage) {
        host.querySelectorAll('.fe-tab').forEach(tb => {
          tb.onclick = () => {
            st.mode = tb.dataset.fetab;
            host.querySelectorAll('.fe-tab').forEach(x => x.setAttribute('aria-selected', x === tb ? 'true' : 'false'));
            iconPane.hidden = st.mode !== 'icon';
            imgPane.hidden = st.mode !== 'image';
            renderPreview(true);
          };
        });
        urlInput.oninput = () => {
          st.url = (urlInput as HTMLInputElement).value.trim();
          renderPreview(false);
        };
        fileInput.onchange = async (e) => {
          const f = (e.target as HTMLInputElement).files && (e.target as HTMLInputElement).files[0];
          if (!f) return;
          try {
            const fd = new FormData();
            fd.append('file', f);
            const r = await fetch('api/index.php?path=drive/icon-upload', { method: 'POST', body: fd, credentials: 'include' });
            const data = await r.json();
            const u = (data && (data.iconUrl || data.url)) || '';
            if (u) {
              st.url = u;
              st.mode = 'image';
              (urlInput as HTMLInputElement).value = u;
              renderPreview(true);
            } else toast((data && data.error) || t('common.error'), 'error');
          } catch (err) {
            toast(err.message || t('common.error'), 'error');
          }
        };
      }

      pickerEl.querySelectorAll('.icon-opt').forEach(btn => {
        btn.onclick = () => {
          pickerEl.querySelectorAll('.icon-opt').forEach(b => b.classList.remove('selected'));
          btn.classList.add('selected');
          st.icon = btn.dataset.icon;
          st.mode = 'icon';
          renderPreview(true);
        };
      });
      upgradeIconPicker(uid + '-picker', st.icon, (name) => {
        st.icon = name;
        st.mode = 'icon';
        renderPreview(true);
      });

      renderPreview(false);

      return {
        getValue() {
          if (st.mode === 'image' && st.url) return st.url;
          const v = joinIconColor(st.icon || 'folder', st.color);
          return v === 'folder' ? null : v;
        }
      };
    }

    // Iconos de archivo: fuente de verdad en js/files/filetypes.js (LPFileTypes). Nunca cae en el genérico global si conoce la categoría.
    function fileKind(f) {
      const FT = window.LPFileTypes;
      if (!FT) return { icon: 'draft', color: '' };
      const i = FT.info(f.name, f.mime);
      return { icon: i.icon, color: i.color, label: i.label, cat: i.cat };
    }

    function setFolderIcon(folderId, value, opts?) {
      if (!state.config.folderIcons) state.config.folderIcons = {};
      const silent = opts && opts.silent;
      if (value && value !== 'folder') state.config.folderIcons[folderId] = value;
      else delete state.config.folderIcons[folderId];
      scheduleSave({ key: 'config', data: state.config });
      if (!silent) renderFilesFromDrive();
    }


    async function changeFolderIcon(folder) {
      if (!folder || folder.type !== 'folder') return;
      const cur = getFolderIcon(folder.id);
      showModal(t('files.changeFolderIcon'), `<div id="changeFolderStudio"></div>`, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
        <button type="button" class="ghost-btn" id="mClearIcon">${t('common.delete')}</button>
        <button type="button" class="primary-btn" id="mSaveIcon">${t('common.save')}</button>
      `);
      const studio = mountFolderStudio({
        host: document.getElementById('changeFolderStudio'),
        initialName: folder.name || '',
        initialValue: cur,
        allowImage: true
      });
      document.getElementById('mCancel').onclick = hideModal;
      document.getElementById('mClearIcon').onclick = () => { setFolderIcon(folder.id, null); hideModal(); };
      document.getElementById('mSaveIcon').onclick = () => {
        setFolderIcon(folder.id, studio.getValue());
        hideModal();
      };
    }


    function openDriveItem(file) {
      if (!file) return;
      if (file.type === 'folder') {
        const stack = state.driveStack || [{ id: 'root', name: t('files.myDrive') }];
        if (stack[stack.length - 1]?.id !== file.id) {
          state.driveStack = [...stack, { id: file.id, name: file.name }];
        }
        loadDriveFolder(file.id);
        return;
      }
      openInAppPreview(file);
    }



    function detectLangFromName(name) {
      const n = (name || '').toLowerCase();
      const map = {
        js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
        py: 'python', rb: 'ruby', php: 'php', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust',
        c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp',
        css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html', xml: 'xml', svg: 'xml',
        json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', sh: 'bash', bash: 'bash', zsh: 'bash',
        sql: 'sql', md: 'markdown', markdown: 'markdown', vue: 'javascript', svelte: 'javascript',
      };
      const m = n.match(/\.([a-z0-9]+)$/);
      return m ? (map[m[1]] || m[1]) : 'text';
    }


    function highlightCode(code, lang) {
      const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      // Tokenize with placeholders to avoid double-escaping
      let src = String(code || '');
      const parts = [];
      const push = (type, text) => { parts.push({ type, text }); };

      // Very lightweight highlighter by language families
      const kw = {
        javascript: 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|import|export|from|async|await|try|catch|finally|throw|typeof|instanceof|of|in|default|null|undefined|true|false',
        typescript: 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|import|export|from|async|await|try|catch|finally|throw|typeof|instanceof|of|in|default|null|undefined|true|false|type|interface|enum|public|private|protected|readonly|implements',
        python: 'def|class|return|if|elif|else|for|while|import|from|as|try|except|finally|with|lambda|yield|async|await|True|False|None|and|or|not|in|is|pass|break|continue|raise|global|nonlocal',
        c: 'int|char|void|float|double|long|short|unsigned|signed|const|return|if|else|for|while|do|switch|case|break|continue|struct|typedef|enum|sizeof|static|extern|include|define',
        cpp: 'int|char|void|float|double|long|short|unsigned|signed|const|return|if|else|for|while|do|switch|case|break|continue|struct|typedef|enum|sizeof|static|extern|class|public|private|protected|namespace|template|typename|new|delete|using|bool|true|false|nullptr|include|define',
        java: 'int|char|void|float|double|long|short|boolean|byte|return|if|else|for|while|do|switch|case|break|continue|class|public|private|protected|static|final|new|this|extends|implements|import|package|try|catch|finally|throw|throws|null|true|false',
        csharp: 'int|char|void|float|double|long|short|bool|string|return|if|else|for|while|do|switch|case|break|continue|class|public|private|protected|static|new|this|using|namespace|var|async|await|true|false|null',
        go: 'func|return|if|else|for|range|switch|case|break|continue|package|import|var|const|type|struct|interface|map|chan|go|defer|nil|true|false',
        rust: 'fn|let|mut|return|if|else|for|while|loop|match|struct|enum|impl|trait|pub|use|mod|const|static|true|false|Self|self',
        php: 'function|return|if|else|elseif|for|foreach|while|do|switch|case|break|continue|class|public|private|protected|static|new|echo|print|require|include|namespace|use|true|false|null',
        ruby: 'def|end|class|module|return|if|elsif|else|for|while|do|unless|case|when|break|continue|require|include|true|false|nil|attr_reader|attr_writer|attr_accessor',
        kotlin: 'fun|val|var|return|if|else|for|while|when|class|object|interface|public|private|protected|override|null|true|false',
        css: 'important|from|to',
        sql: 'SELECT|FROM|WHERE|AND|OR|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|ORDER|BY|GROUP|LIMIT|OFFSET|NULL|TRUE|FALSE',
        bash: 'if|then|else|elif|fi|for|while|do|done|case|esac|function|return|in|export|local|readonly|true|false',
        json: 'true|false|null',
        yaml: 'true|false|null|yes|no',
        markdown: '',
        html: '',
        xml: '',
        text: '',
      };
      const keywords = kw[lang] || kw.javascript || '';

      // Line by line processing for comments
      const lines = src.split('\n');
      const out = lines.map((line) => {
        // comments
        if (lang === 'python' || lang === 'ruby' || lang === 'bash' || lang === 'yaml') {
          const ci = line.indexOf('#');
          if (ci >= 0 && !line.slice(0, ci).includes("'") && !line.slice(0, ci).includes('"')) {
            return esc(line.slice(0, ci)) + '<span class="tok-comment">' + esc(line.slice(ci)) + '</span>';
          }
        }
        if (['javascript','typescript','c','cpp','java','csharp','go','rust','php','css','kotlin'].includes(lang)) {
          const ci = line.indexOf('//');
          if (ci >= 0) {
            let colored = colorLine(line.slice(0, ci), keywords, lang);
            return colored + '<span class="tok-comment">' + esc(line.slice(ci)) + '</span>';
          }
        }
        return colorLine(line, keywords, lang);
      });
      return out.join('\n');
    }


    function colorLine(line, keywords, lang) {
      const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      // strings
      let html = '';
      let i = 0;
      const s = line;
      while (i < s.length) {
        // string "
        if (s[i] === '"' || s[i] === "'" || s[i] === '`') {
          const q = s[i];
          let j = i + 1;
          while (j < s.length) {
            if (s[j] === '\\') { j += 2; continue; }
            if (s[j] === q) { j++; break; }
            j++;
          }
          html += '<span class="tok-string">' + esc(s.slice(i, j)) + '</span>';
          i = j;
          continue;
        }
        // number
        if (/[0-9]/.test(s[i]) && (i === 0 || !/\w/.test(s[i-1]))) {
          let j = i;
          if (s.slice(i, i+2) === '0x') j += 2;
          while (j < s.length && /[0-9a-fA-F.]/.test(s[j])) j++;
          html += '<span class="tok-number">' + esc(s.slice(i, j)) + '</span>';
          i = j;
          continue;
        }
        // word
        if (/[A-Za-z_]/.test(s[i])) {
          let j = i;
          while (j < s.length && /\w/.test(s[j])) j++;
          const w = s.slice(i, j);
          if (keywords && new RegExp('^(?:' + keywords + ')$').test(w)) {
            html += '<span class="tok-kw">' + esc(w) + '</span>';
          } else if (j < s.length && s[j] === '(') {
            html += '<span class="tok-fn">' + esc(w) + '</span>';
          } else {
            html += '<span class="tok-ident">' + esc(w) + '</span>';
          }
          i = j;
          continue;
        }
        // punct
        html += '<span class="tok-punct">' + esc(s[i]) + '</span>';
        i++;
      }
      return html;
    }






    function isRunnableCode(name, mime) {
      const n = String(name || '').toLowerCase();
      const m = String(mime || '').toLowerCase();
      if (/\.(js|mjs|cjs|jsx|tsx|html|htm|svg|css|json)$/i.test(n)) return true;
      if (m.includes('javascript') || m.includes('ecmascript') || m.includes('json')) return true;
      if (m.includes('html') || m.includes('svg') || m.includes('css')) return true;
      return false;
    }


    function runCodePreviewSafe(fileName, mime) {
      const pre = document.getElementById('previewText');
      if (!pre) return;
      const source = pre.textContent || '';
      if (!source.trim()) {
        toast(t('app.nothing_to_run'), 'error');
        return;
      }
      const n = String(fileName || '').toLowerCase();
      const m = String(mime || '').toLowerCase();
      const isHtml = /\.(html?|htm)$/i.test(n) || m.includes('text/html');
      const isSvg = /\.svg$/i.test(n) || m.includes('svg');
      const isCss = /\.css$/i.test(n) || m.includes('text/css');
      const isJson = /\.json$/i.test(n) || m.includes('json');
      const isVisual = isHtml || isSvg || isCss;

      let panel = document.getElementById('codeRunPanel');
      if (!panel) {
        panel = document.createElement('div');
        panel.id = 'codeRunPanel';
        panel.className = 'code-run-panel';
        panel.innerHTML = '<div class="code-run-bar"><span id="codeRunLabel"></span><button type="button" class="ghost-btn u-btn-xs" id="codeRunClear">' + (t('app.clear')) + '</button></div><pre class="code-run-out" id="codeRunOut"></pre>';
        const body = document.getElementById('modalBody');
        if (body) body.appendChild(panel);
        panel.querySelector('#codeRunClear')?.addEventListener('click', () => {
          const o = document.getElementById('codeRunOut');
          if (o) o.textContent = '';
          document.getElementById('codeRunFrame')?.remove();
          panel.classList.remove('is-visual');
        });
      }
      const label = panel.querySelector('#codeRunLabel');
      if (label) {
        label.textContent = isVisual
          ? (t('app.visual_sandbox_isolated'))
          : (t('app.sandbox_output_isolated'));
      }
      panel.classList.toggle('is-visual', isVisual);
      const out = document.getElementById('codeRunOut');
      if (!out) return;
      out.textContent = '';
      const write = (line, isErr) => {
        const span = document.createElement('span');
        if (isErr) span.className = 'err';
        span.textContent = String(line) + '\n';
        out.appendChild(span);
        out.scrollTop = out.scrollHeight;
      };

      if (source.length > 400000) {
        write(t('app.file_too_large_to_run'), true);
        return;
      }

      document.getElementById('codeRunFrame')?.remove();

      const onMsg = (ev) => {
        if (!ev || !ev.data || ev.data.source !== 'lp-code-sandbox') return;
        if (ev.data.type === 'log') write(ev.data.line, false);
        if (ev.data.type === 'err') write(ev.data.line, true);
        // no quitar el listener en 'done': setInterval/setTimeout siguen enviando logs
      };
      window.addEventListener('message', onMsg);

      let payload = '';
      if (isJson) {
        try {
          const obj = JSON.parse(source);
          write(JSON.stringify(obj, null, 2), false);
          write(t('app.json_parsed_ok'), false);
        } catch (e) {
          write(String(e && e.message || e), true);
        }
        window.removeEventListener('message', onMsg);
        return;
      } else if (isSvg) {
        const svg = source.trim().startsWith('<') ? source : ('<svg xmlns="http://www.w3.org/2000/svg">' + source + '</svg>');
        payload = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; script-src \'none\'; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\';"><style>html,body{margin:0;padding:16px;background:#fff;}</style></head><body>' + svg + '</body></html>';
        write(t('app.svg_rendered_in_isolated_frame'), false);
      } else if (isCss) {
        payload = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'none\'; connect-src \'none\'; img-src data:; object-src \'none\'; base-uri \'none\'; form-action \'none\';"><style>' + source.replace(/<\/style/gi, '<\\/style') + '</style></head><body><div class="demo"><h1>Preview</h1><p>CSS sandbox</p><button type="button">Button</button><ul><li>Item</li><li>Item</li></ul></div></body></html>';
        write(t('app.css_applied_to_sample_markup'), false);
      } else if (isHtml) {
        // CSP restrictiva: sin red; scripts solo inline (para demos simples)
        const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\';">';
        if (/<html[\s>]/i.test(source)) {
          payload = source.replace(/<head(\s[^>]*)?>/i, (m) => m + csp);
          if (!/<head[\s>]/i.test(payload)) payload = csp + payload;
        } else {
          payload = '<!DOCTYPE html><html><head><meta charset="utf-8">' + csp + '</head><body>' + source + '</body></html>';
        }
        write(t('app.html_rendered_in_isolated_frame'), false);
      } else {
        const wrapped = '(function(){\n'
          + 'function send(t,l){try{parent.postMessage({source:"lp-code-sandbox",type:t,line:String(l)},"*");}catch(e){}}\n'
          + 'console.log=function(){send("log",[].map.call(arguments,function(x){try{return typeof x==="string"?x:JSON.stringify(x)}catch(e){return String(x)}}).join(" "));};\n'
          + 'console.error=function(){send("err",[].map.call(arguments,String).join(" "));};\n'
          + 'console.warn=function(){send("log","[warn] "+[].map.call(arguments,String).join(" "));};\n'
          + 'window.onerror=function(m,s,line){send("err",String(m)+" (@"+line+")");};\n'
          + 'try {\n'
          + source.replace(/<\/script/gi, '<\\/script')
          + '\n'
          + '} catch (e) { send("err", e && e.stack ? e.stack : e); }\n'
          + '})();';
        payload = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; connect-src \'none\'; font-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\';"></head><body><script>' + wrapped + '<\/script></body></html>';
      }

      const frame = document.createElement('iframe');
      frame.id = 'codeRunFrame';
      frame.className = isVisual ? 'code-run-visual' : 'code-run-frame';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.title = 'sandbox';
      frame.srcdoc = payload;
      if (isVisual) {
        panel.appendChild(frame);
      } else {
        document.body.appendChild(frame);
      }

      const ttl = isVisual ? 180000 : 65000;
      const stopAt = setTimeout(() => {
        const f = document.getElementById('codeRunFrame');
        if (f) {
          f.remove();
          write(t('code.sandboxStopped', Math.round(ttl / 1000)), false);
        }
        window.removeEventListener('message', onMsg);
      }, ttl);
      // Si el script avisa done y no hay timers largos, no cortamos al instante (los logs de setInterval siguen)
    }


    function fmtMediaTime(sec) {
      if (!isFinite(sec) || sec < 0) return '0:00';
      sec = Math.floor(sec);
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return m + ':' + String(s).padStart(2, '0');
    }


    function bindLaunchpadPlayer(root) {
      if (!root) return;
      const media = root.querySelector('#previewMedia, video, audio');
      if (!media) return;
      const markPortrait = () => {
        if (media.tagName !== 'VIDEO') return;
        const w = media.videoWidth || 0;
        const h = media.videoHeight || 0;
        if (w > 0 && h > w) root.classList.add('portrait-video');
        else root.classList.remove('portrait-video');
      };
      media.addEventListener('loadedmetadata', markPortrait);
      if (media.readyState >= 1) markPortrait();
      const playBtn = root.querySelector('.lp-play');
      const muteBtn = root.querySelector('.lp-mute');
      const fsBtn = root.querySelector('.lp-fs');
      const seek = root.querySelector('.lp-seek');
      const seekFill = root.querySelector('.lp-seek-fill');
      const seekBuf = root.querySelector('.lp-seek-buf');
      const vol = root.querySelector('.lp-vol');
      const volFill = root.querySelector('.lp-vol-fill');
      const curEl = root.querySelector('.lp-current');
      const durEl = root.querySelector('.lp-duration');
      const playIcon = playBtn && playBtn.querySelector('.material-symbols-outlined');
      const muteIcon = muteBtn && muteBtn.querySelector('.material-symbols-outlined');

      media.controls = false;
      media.removeAttribute('controls');

      const syncPlay = () => {
        if (playIcon) playIcon.textContent = media.paused ? 'play_arrow' : 'pause';
      };
      const syncMute = () => {
        if (!muteIcon) return;
        if (media.muted || media.volume === 0) muteIcon.textContent = 'volume_off';
        else if (media.volume < 0.4) muteIcon.textContent = 'volume_down';
        else muteIcon.textContent = 'volume_up';
        if (volFill) volFill.style.width = ((media.muted ? 0 : media.volume) * 100) + '%';
      };
      const syncTime = () => {
        if (curEl) curEl.textContent = fmtMediaTime(media.currentTime);
        if (durEl) durEl.textContent = fmtMediaTime(media.duration);
        if (seekFill && isFinite(media.duration) && media.duration > 0) {
          seekFill.style.width = ((media.currentTime / media.duration) * 100) + '%';
        }
        if (seekBuf && media.buffered && media.buffered.length) {
          try {
            const end = media.buffered.end(media.buffered.length - 1);
            seekBuf.style.width = ((end / media.duration) * 100) + '%';
          } catch (_) {}
        }
      };

      playBtn && playBtn.addEventListener('click', () => {
        if (media.paused) media.play().catch(() => {});
        else media.pause();
      });
      root.querySelector('.video-stage')?.addEventListener('click', (e) => {
        if (e.target.closest('.lp-controls')) return;
        if (media.tagName === 'VIDEO') {
          if (media.paused) media.play().catch(() => {});
          else media.pause();
        }
      });
      muteBtn && muteBtn.addEventListener('click', () => {
        media.muted = !media.muted;
        syncMute();
      });
      fsBtn && fsBtn.addEventListener('click', () => {
        const stage = root.querySelector('.video-stage') || root;
        if (!document.fullscreenElement) stage.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.();
      });

      const seekFromEvent = (e, el) => {
        const rect = el.getBoundingClientRect();
        const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
        const ratio = Math.min(1, Math.max(0, x / rect.width));
        if (isFinite(media.duration)) media.currentTime = ratio * media.duration;
      };
      const volFromEvent = (e, el) => {
        const rect = el.getBoundingClientRect();
        const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
        const ratio = Math.min(1, Math.max(0, x / rect.width));
        media.muted = false;
        media.volume = ratio;
        syncMute();
      };

      let seeking = false;
      if (seek) {
        seek.addEventListener('pointerdown', (e) => {
          seeking = true;
          seek.setPointerCapture?.(e.pointerId);
          seekFromEvent(e, seek);
        });
        seek.addEventListener('pointermove', (e) => { if (seeking) seekFromEvent(e, seek); });
        seek.addEventListener('pointerup', () => { seeking = false; });
        seek.addEventListener('pointercancel', () => { seeking = false; });
      }
      let voling = false;
      if (vol) {
        vol.addEventListener('pointerdown', (e) => {
          voling = true;
          vol.setPointerCapture?.(e.pointerId);
          volFromEvent(e, vol);
        });
        vol.addEventListener('pointermove', (e) => { if (voling) volFromEvent(e, vol); });
        vol.addEventListener('pointerup', () => { voling = false; });
        vol.addEventListener('pointercancel', () => { voling = false; });
      }

      media.addEventListener('play', syncPlay);
      media.addEventListener('pause', syncPlay);
      media.addEventListener('timeupdate', syncTime);
      media.addEventListener('loadedmetadata', syncTime);
      media.addEventListener('progress', syncTime);
      media.addEventListener('volumechange', syncMute);
      media.addEventListener('ended', syncPlay);

      syncPlay();
      syncMute();
      syncTime();
    }


    /**
     * Visor nuevo a pantalla completa (viewer.js) para todos los tipos compatibles.
     */
    async function tryNewViewer(file) {
      const FT = window.LPFileTypes;
      if (!window.LPExt || !FT || file.type === 'folder') return false;
      const info = FT.info(file.name, file.mime);
      const V = await window.LPExt.load('viewer');
      const route = V._t.pick(info, file);
      if (!V.supports(route.viewer)) return false;
      const list = (state.driveFiles || []).filter((f) => f.type !== 'folder');
      const idx = list.findIndex((f) => f.id === file.id);
      const files = idx >= 0 ? list : [file];
      V.open({ files, index: idx >= 0 ? idx : 0, helpers: {} });
      return true;
    }
    function openInAppPreview(file) {
      tryNewViewer(file).then((ok) => { if (!ok) openInAppPreviewLegacy(file); }).catch((e) => { console.error(e); openInAppPreviewLegacy(file); });
    }
    function openInAppPreviewLegacy(file) {
      const mime = (file.mime || '').toLowerCase();
      const name = file.name || '';
      const ext = ((name.match(/\.([^.]+)$/) || [])[1] || '').toLowerCase();
      const CODE_EXT = new Set(['txt','md','markdown','csv','json','log','css','scss','less','js','mjs','cjs','ts','tsx','jsx','py','rb','php','java','c','cc','cpp','cxx','h','hpp','hxx','go','rs','sh','bash','zsh','yml','yaml','toml','ini','sql','vue','svelte','kt','kts','cs','swift','m','mm','r','lua','pl','pm','dart','scala','xml','svg','env','gitignore','dockerfile','makefile']);
      const isImg = mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','svg','bmp','ico'].includes(ext);
      const isPdf = mime === 'application/pdf'; // solo por MIME real: el servidor únicamente sirve PDF en línea con ese tipo
      const isHtml = mime === 'text/html' || ext === 'html' || ext === 'htm';
      // Code/text by extension first (Drive often sends application/octet-stream)
      const isCode = CODE_EXT.has(ext) || isHtml; // el HTML de Drive se muestra como código, nunca se ejecuta
      const isText = isCode || mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime.includes('javascript') || mime.includes('typescript');
      const isAudio = mime.startsWith('audio/') || ['mp3','wav','ogg','oga','m4a','aac','flac','opus'].includes(ext);
      const isVideo = mime.startsWith('video/') || ['mp4','webm','ogv','mov','mkv','m4v'].includes(ext);
      const isGDoc = mime === 'application/vnd.google-apps.document';
      const isGSheet = mime === 'application/vnd.google-apps.spreadsheet';
      const isGSlide = mime === 'application/vnd.google-apps.presentation';
      const isGWorkspace = isGDoc || isGSheet || isGSlide || mime.includes('google-apps');
      const proxyUrl = 'api/index.php?path=' + encodeURIComponent('drive/content') + '&id=' + encodeURIComponent(file.id);
      const exportUrl = (fmt) => proxyUrl + '&format=' + encodeURIComponent(fmt);

      let body = '';
      if (isImg) {
        body = `<div class="media-viewer media-viewer-image"><img src="${proxyUrl}" alt="${escapeAttr(name)}" /></div>`;
      } else if (isPdf) {
        body = `<div class="media-viewer media-viewer-pdf">
          <div class="media-toolbar"><span class="material-symbols-outlined">picture_as_pdf</span><span>${escapeHtml(name)}</span></div>
          <iframe src="${proxyUrl}" title="${escapeAttr(name)}"></iframe>
        </div>`;
      } else if (isGDoc) {
        body = `<div class="media-viewer media-viewer-gdoc">
          <div class="media-toolbar"><span>${t('files.gdocPreview')}</span>
            ${file.webViewLink ? `<a class="ghost-btn" href="${escapeAttr(file.webViewLink)}" target="_blank" rel="noopener">${t('files.openDrive')}</a>` : ''}
          </div>
          <iframe class="gdoc-frame" src="${exportUrl('html')}" title="${escapeAttr(name)}" sandbox="" referrerpolicy="no-referrer"></iframe>
        </div>`;
      } else if (isGSheet) {
        body = `<div class="media-viewer media-viewer-gsheet">
          <div class="media-toolbar"><span>${t('files.gsheetPreview')}</span>
            ${file.webViewLink ? `<a class="ghost-btn" href="${escapeAttr(file.webViewLink)}" target="_blank" rel="noopener">${t('files.openDrive')}</a>` : ''}
          </div>
          <iframe class="gdoc-frame" src="${exportUrl('html')}" title="${escapeAttr(name)}" sandbox="" referrerpolicy="no-referrer"></iframe>
        </div>`;
      } else if (isGSlide) {
        body = `<div class="media-viewer media-viewer-pdf">
          <div class="media-toolbar"><span>${t('files.gslidesPreview')}</span>
            ${file.webViewLink ? `<a class="ghost-btn" href="${escapeAttr(file.webViewLink)}" target="_blank" rel="noopener">${t('files.openDrive')}</a>` : ''}
          </div>
          <iframe src="${exportUrl('pdf')}" title="${escapeAttr(name)}"></iframe>
        </div>`;
      } else if (isVideo) {
        body = `<div class="media-viewer media-viewer-video" data-player="video">
          <div class="video-stage">
            <video id="previewMedia" playsinline preload="metadata" src="${proxyUrl}"></video>
            <div class="lp-controls">
              <button type="button" class="lp-btn lp-play" aria-label="${t('player.playPause')}"><span class="material-symbols-outlined">play_arrow</span></button>
              <span class="lp-time lp-current">0:00</span>
              <div class="lp-seek" role="slider" tabindex="0" aria-label="${t('player.seek')}">
                <div class="lp-seek-track"><div class="lp-seek-buf"></div><div class="lp-seek-fill"></div></div>
              </div>
              <span class="lp-time lp-duration">0:00</span>
              <button type="button" class="lp-btn lp-mute" aria-label="${t('player.mute')}"><span class="material-symbols-outlined">volume_up</span></button>
              <div class="lp-vol" role="slider" tabindex="0" aria-label="${t('player.volume')}">
                <div class="lp-vol-track"><div class="lp-vol-fill"></div></div>
              </div>
              <button type="button" class="lp-btn lp-fs" aria-label="${t('player.fullscreen')}"><span class="material-symbols-outlined">fullscreen</span></button>
            </div>
          </div>
        </div>`;
      } else if (isAudio) {
        body = `<div class="media-viewer media-viewer-audio" data-player="audio">
          <div class="audio-stage">
            <div class="audio-art"><span class="material-symbols-outlined">music_note</span></div>
            <div class="audio-meta">${escapeHtml(name)}</div>
            <audio id="previewMedia" preload="metadata" src="${proxyUrl}"></audio>
            <div class="lp-controls lp-controls-audio">
              <button type="button" class="lp-btn lp-play" aria-label="${t('player.playPause')}"><span class="material-symbols-outlined">play_arrow</span></button>
              <span class="lp-time lp-current">0:00</span>
              <div class="lp-seek" role="slider" tabindex="0" aria-label="${t('player.seek')}">
                <div class="lp-seek-track"><div class="lp-seek-buf"></div><div class="lp-seek-fill"></div></div>
              </div>
              <span class="lp-time lp-duration">0:00</span>
              <button type="button" class="lp-btn lp-mute" aria-label="${t('player.mute')}"><span class="material-symbols-outlined">volume_up</span></button>
              <div class="lp-vol" role="slider" tabindex="0" aria-label="${t('player.volume')}">
                <div class="lp-vol-track"><div class="lp-vol-fill"></div></div>
              </div>
            </div>
          </div>
        </div>`;
      } else if (isText) {
        const lang = detectLangFromName(name);
        body = `<div class="media-viewer media-viewer-code">
          <div class="code-toolbar"><span class="code-lang">${escapeHtml(lang)}</span><span class="code-name">${escapeHtml(name)}</span></div>
          <pre class="code-view" id="previewText" data-lang="${escapeAttr(lang)}"><code>${t('files.loading')}</code></pre>
        </div>`;
      } else if (isGWorkspace) {
        body = `<p class="muted">${t('files.preview')}</p>
          <div class="drive-error-actions">
            ${file.webViewLink ? `<a class="primary-btn" href="${escapeAttr(file.webViewLink)}" target="_blank" rel="noopener">${t('files.openDrive')}</a>` : ''}
            <a class="ghost-btn" href="${proxyUrl}&download=1">${t('common.download')}</a>
          </div>`;
      } else {
        body = `<p class="muted">${t('files.preview')} (${escapeHtml(mime || '—')})</p>
          <div class="drive-error-actions">
            <a class="primary-btn" href="${proxyUrl}&download=1">${t('common.download')}</a>
            ${file.webViewLink ? `<a class="ghost-btn" href="${escapeAttr(file.webViewLink)}" target="_blank" rel="noopener">${t('files.openDrive')}</a>` : ''}
          </div>`;
      }

      const canRunCode = isText && isRunnableCode(name, mime);
      showModal(name || t('files.preview'), body, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.close')}</button>
        ${canRunCode ? `<button type="button" class="ghost-btn" id="mRunCode"><span class="material-symbols-outlined u-fs-18 u-va-middle">play_arrow</span> ${t('app.run')}</button>` : ''}
        <a class="primary-btn" href="${proxyUrl}&download=1" id="mDownload">${t('common.download')}</a>
      `);
      document.getElementById('mCancel').onclick = hideModal;
      if (isVideo || isAudio) bindLaunchpadPlayer(document.querySelector('.media-viewer[data-player]'));
      if (canRunCode) {
        const runBtn = document.getElementById('mRunCode');
        if (runBtn) runBtn.onclick = () => runCodePreviewSafe(name, mime);
      }

      if (isText) {
        const lang = detectLangFromName(name);
        const _pl = L();
        if (_pl) _pl.show(t('app.loading_preview'));
        fetch(proxyUrl, { credentials: 'include' })
          .then(async (r) => {
            const pre = document.getElementById('previewText');
            if (!pre) return;
            if (!r.ok) {
              let msg = t('files.loadError') + ' (' + r.status + ')';
              try {
                const j = await r.json();
                if (j && j.error) msg += ': ' + j.error;
              } catch (_) {}
              pre.textContent = msg;
              return;
            }
            const txt = await r.text();
            // If server returned JSON error as 200
            if (txt.trimStart().startsWith('{') && txt.includes('"error"') && txt.length < 500) {
              try {
                const j = JSON.parse(txt);
                if (j.error) { pre.textContent = t('files.loadError') + ': ' + j.error; return; }
              } catch (_) {}
            }
            const limited = txt.slice(0, 250000);
            pre.innerHTML = '<code>' + highlightCode(limited, lang) + '</code>';
          })
          .catch(() => {
            const pre = document.getElementById('previewText');
            if (pre) pre.textContent = t('files.loadError');
          })
          .finally(() => { if (_pl) _pl.hide(); });
      }
    }


    function renderFilesFromDrive() {
      renderFilesBreadcrumb();
      const q = ((document.getElementById('filesSearch') as HTMLInputElement)?.value || '').toLowerCase();
      let list = [...(state.driveFiles || [])];
      const sortMode = (document.getElementById('filesSort') as HTMLInputElement)?.value || 'name';
      list.sort((a, b) => {
        const aF = a.type === 'folder' ? 0 : 1;
        const bF = b.type === 'folder' ? 0 : 1;
        if (aF !== bF) return aF - bF;
        if (sortMode === 'size') return (b.size || 0) - (a.size || 0);
        if (sortMode === 'modified') return (Date.parse(b.modified || 0) || 0) - (Date.parse(a.modified || 0) || 0);
        return (a.name || '').localeCompare(b.name || '', appLang());
      });
      if (q) list = list.filter(f => (f.name || '').toLowerCase().includes(q));
      const body = document.getElementById('filesBody');
      if (!body) return;
      if (!list.length) {
        body.innerHTML = '<tr><td colspan="5" class="u-dim">' + t('files.emptyFolder') + '</td></tr>';
        updateSelectionBar();
        return;
      }
      ensureConvert();
      body.innerHTML = list.map(f => {
        const isFolder = f.type === 'folder';
        const isNew = !!(window.LPConvert && window.LPConvert.isFresh(f.id)); // archivo o carpeta recién creados por una conversión
        const sel = state.selectedFiles.has(f.id) ? ' selected' : '';
        const customFolderIcon = isFolder ? getFolderIcon(f.id) : null;
        const kind = isFolder ? null : fileKind(f);
        const icon = isFolder ? 'folder' : kind.icon;
        const fic = customFolderIcon ? splitIconColor(customFolderIcon) : null;
        const fid = escapeAttr(f.id);
        const moreBtn = isFolder ? '' : `<button type="button" class="icon-btn file-act" data-act="more" data-id="${fid}" title="${escapeAttr(t('conv.more'))}" aria-label="${escapeAttr(t('conv.more'))}" aria-haspopup="menu"><span class="material-symbols-outlined">more_vert</span></button>`;
        const starLbl = escapeAttr(t(f.starred ? 'files.unstar' : 'files.star'));
        const starBtn = `<button type="button" class="icon-btn file-act file-star-btn${f.starred ? ' is-starred' : ''}" data-act="star" data-id="${fid}" title="${starLbl}" aria-label="${starLbl}" aria-pressed="${f.starred ? 'true' : 'false'}"><span class="material-symbols-outlined">star</span></button>`;
        const actionsHtml = isNew
          ? `<button type="button" class="fresh-btn file-act" data-act="download" data-id="${fid}"><span class="material-symbols-outlined">download</span>${escapeHtml(t('common.download'))}</button>
              <button type="button" class="fresh-btn danger file-act" data-act="delete" data-id="${fid}"><span class="material-symbols-outlined">delete</span>${escapeHtml(t('common.delete'))}</button>`
          : `${starBtn}<button type="button" class="icon-btn file-act" data-act="download" data-id="${fid}" title="${escapeAttr(t('app.download'))}" aria-label="download"><span class="material-symbols-outlined">download</span></button>
              <button type="button" class="icon-btn file-act" data-act="rename" data-id="${fid}" title="${escapeAttr(t('app.rename'))}" aria-label="rename"><span class="material-symbols-outlined">edit</span></button>
              <button type="button" class="icon-btn file-act" data-act="delete" data-id="${fid}" title="${escapeAttr(t('app.delete'))}" aria-label="delete"><span class="material-symbols-outlined">delete</span></button>
              ${moreBtn}`;
        return `<tr class="${isFolder ? 'folder-row' : 'file-row'}${sel}${isNew ? ' fresh-row' : ''}" data-id="${escapeAttr(f.id)}" data-type="${escapeAttr(isFolder ? 'folder' : 'file')}" data-name="${escapeAttr(f.name)}" tabindex="0">
          <td class="file-name-cell">
            <span class="name-inner">
              ${customFolderIcon
              ? (isFolderIconUrl(customFolderIcon)
                ? `<img class="folder-custom-icon" src="${escapeAttr(customFolderIcon)}" alt="" width="20" height="20" />`
                : `<span class="material-symbols-outlined folder-glyph folder-icon"${fic.color ? ` style="color:#${fic.color};--fc:#${fic.color}"` : ''}>${escapeHtml(fic.name)}</span>`)
              : `<span class="material-symbols-outlined ${isFolder ? 'folder-icon' : 'file-icon'}"${!isFolder && kind.color ? ` style="color:#${kind.color}"` : ''}>${icon}</span>`}
              <span>${escapeHtml(f.name)}</span>
              ${f.starred ? `<span class="material-symbols-outlined file-star" role="img" aria-label="${escapeAttr(t('files.starredBadge'))}" title="${escapeAttr(t('files.starredBadge'))}">star</span>` : ''}
              ${isNew ? `<span class="fresh-badge">${escapeHtml(t('conv.new'))}</span>` : ''}
            </span>
          </td>
          <td class="owner-cell"${f.foreign ? ' data-foreign="1"' : ''}${f.canEdit === false ? ' data-ro="1"' : ''}>${escapeAttr(f.owner || 'Launchpad')}</td>
          <td class="size-cell" data-folder-size="${isFolder ? escapeAttr(f.id) : ''}">${isFolder ? '…' : (f.size ? formatSize(f.size) : '—')}</td>
          <td>${f.modified ? formatDate(Date.parse(f.modified)) : '—'}</td>
          <td class="col-actions">
            <div class="file-actions${isNew ? ' fresh-actions' : ''}">
              ${actionsHtml}
            </div>
          </td>
        </tr>`;
      }).join('');

      body.querySelectorAll('tr[data-id]').forEach(row => {
        const rowType = row.dataset.type;
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
          const id = row.dataset.id;
          if (!state.selectedFiles.has(id)) {
            state.selectedFiles.clear();
            state.selectedFiles.add(id);
            body.querySelectorAll('tr[data-id]').forEach(r => {
              r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
            });
            updateSelectionBar();
          }
          const ids = [...state.selectedFiles];
          e.dataTransfer.setData('application/x-launchpad-ids', JSON.stringify(ids));
          e.dataTransfer.setData('text/plain', ids.join(','));
          e.dataTransfer.effectAllowed = 'move';
          row.classList.add('is-dragging');
        });
        row.addEventListener('dragend', () => {
          row.classList.remove('is-dragging');
          body.querySelectorAll('tr.drop-folder').forEach(r => r.classList.remove('drop-folder'));
        });
        if (rowType === 'folder') {
          row.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            row.classList.add('drop-folder');
          });
          row.addEventListener('dragleave', () => row.classList.remove('drop-folder'));
          row.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            row.classList.remove('drop-folder');
            let ids = [];
            try {
              ids = JSON.parse(e.dataTransfer.getData('application/x-launchpad-ids') || '[]');
            } catch (_) {
              ids = (e.dataTransfer.getData('text/plain') || '').split(',').filter(Boolean);
            }
            const target = row.dataset.id;
            ids = ids.filter(id => id && id !== target);
            if (!ids.length) return;
            try {
              await withLoader(t('app.moving'), async () => {
                await api.post('drive/move', { ids, folderId: target });
              });
              toast(t('app.moved'));
              state.selectedFiles.clear();
              state.folderSizeCache = {};
              invalidateDriveCache(state.driveFolderId);
              invalidateDriveCache(target);
              await loadDriveFolder(state.driveFolderId || 'root', { force: true });
            } catch (err) {
              toast(err.message || (t('app.could_not_move')), 'error');
            }
          });
        }
        let clickTimer = null;
        row.addEventListener('click', (e) => {
          // Defer selection so a double-click does not reflow the list under the cursor
          e.preventDefault();
          const id = row.dataset.id;
          const mods = e.ctrlKey || e.metaKey || e.shiftKey;
          if (clickTimer) clearTimeout(clickTimer);
          if (mods) {
            // multi-select immediately
            if (e.ctrlKey || e.metaKey) {
              if (state.selectedFiles.has(id)) state.selectedFiles.delete(id);
              else state.selectedFiles.add(id);
            } else if (e.shiftKey && state.lastSelectedId) {
              const ids = [...body.querySelectorAll('tr[data-id]')].map(r => r.dataset.id);
              const a = ids.indexOf(state.lastSelectedId);
              const b = ids.indexOf(id);
              if (a >= 0 && b >= 0) {
                const [lo, hi] = a < b ? [a, b] : [b, a];
                for (let i = lo; i <= hi; i++) state.selectedFiles.add(ids[i]);
              }
            }
            state.lastSelectedId = id;
            body.querySelectorAll('tr[data-id]').forEach(r => {
              r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
            });
            updateSelectionBar();
            return;
          }
          clickTimer = setTimeout(() => {
            clickTimer = null;
            state.selectedFiles.clear();
            state.selectedFiles.add(id);
            state.lastSelectedId = id;
            body.querySelectorAll('tr[data-id]').forEach(r => {
              r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
            });
            updateSelectionBar();
          }, 280);
        });
        row.addEventListener('dblclick', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
          const id = row.dataset.id;
          // Select without waiting — but selection bar is overlay (no layout shift)
          state.selectedFiles.clear();
          state.selectedFiles.add(id);
          state.lastSelectedId = id;
          body.querySelectorAll('tr[data-id]').forEach(r => {
            r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
          });
          updateSelectionBar();
          const file = state.driveFiles.find(f => f.id === id);
          openDriveItem(file);
        });
        row.addEventListener('contextmenu', (e) => {
          if (row.dataset.type !== 'folder') return;
          e.preventDefault();
          const file = state.driveFiles.find(f => f.id === row.dataset.id);
          if (file) changeFolderIcon(file);
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            const file = state.driveFiles.find(f => f.id === row.dataset.id);
            openDriveItem(file);
          }
        });
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const id = row.dataset.id;
          state.selectedFiles.clear();
          state.selectedFiles.add(id);
          document.querySelectorAll('#filesBody tr[data-id]').forEach(r => {
            r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
          });
          updateSelectionBar();
          showFileContextMenu(e.clientX, e.clientY, id);
        });
      });
      updateSelectionBar();
      // Folder sizes async (after rows exist)
      body.querySelectorAll('.file-act').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const id = btn.dataset.id;
          const act = btn.dataset.act;
          if (!id) return;
          if (act === 'star') { // solo cambia la estrella: no toca la selección
            const f = state.driveFiles.find((x) => x.id === id);
            if (f) setStarred([id], !f.starred);
            return;
          }
          state.selectedFiles.clear();
          state.selectedFiles.add(id);
          state.lastSelectedId = id;
          body.querySelectorAll('tr[data-id]').forEach((r) => {
            r.classList.toggle('selected', state.selectedFiles.has(r.dataset.id));
          });
          updateSelectionBar();
          if (act === 'download') driveDownloadSelected();
          else if (act === 'rename') driveRenameSelected();
          else if (act === 'delete') driveDeleteSelected();
          else if (act === 'more' && window.LPConvert) window.LPConvert.openMenu(btn, state.driveFiles.find(x => x.id === id));
        });
      });

      const sizeCells = body.querySelectorAll('td.size-cell[data-folder-size]');
      let si = 0;
      const nextSize = () => {
        if (si >= sizeCells.length) return;
        const cell = sizeCells[si++];
        if (!cell.isConnected) return; // la lista se volvió a pintar: no seguir pidiendo (cada petición recorre Drive)
        const fid = cell.getAttribute('data-folder-size');
        if (!fid) { nextSize(); return; }
        if (state.folderSizeCache[fid] != null) {
          cell.textContent = formatSize(state.folderSizeCache[fid]);
          nextSize();
          return;
        }
        fetch('api/index.php?path=' + encodeURIComponent('drive/folder-size') + '&id=' + encodeURIComponent(fid), { credentials: 'include' })
          .then(r => parseJsonResponse(r))
          .then(data => {
            if (!data.partial) state.folderSizeCache[fid] = data.size || 0;
            if (cell.isConnected) {
              cell.textContent = (data.partial ? '≥ ' : '') + formatSize(data.size || 0);
              if (data.unknownSizeCount) cell.title = t('files.unknownSize');
            }
          })
          .catch(() => { if (cell.isConnected) cell.textContent = '—'; })
          .finally(() => setTimeout(nextSize, 60));
      };
      nextSize();

    }


    function showFileContextMenu(x, y, id) {
      document.getElementById('fileCtx')?.remove();
      const file = state.driveFiles.find(f => f.id === id);
      if (!file) return;
      const menu = document.createElement('div');
      menu.id = 'fileCtx';
      menu.className = 'context-menu';
      menu.style.left = x + 'px';
      menu.style.top = y + 'px';
      menu.innerHTML = `
        <button type="button" data-act="open">${t('files.openPreview')}</button>
        <button type="button" data-act="download">${t('common.download')}</button>
        <button type="button" data-act="rename">${t('common.rename')}</button>
        <button type="button" data-act="star">${t(file.starred ? 'files.unstar' : 'files.star')}</button>
        ${file.type !== 'folder' ? `<button type="button" data-act="convert">${t('conv.convert')}</button>
        <button type="button" data-act="compress">${t('conv.compress')}</button>
        ${/^(image|video)\//.test(file.mime || '') ? `<button type="button" data-act="resize">${t('conv.resize')}</button>` : (/^audio\//.test(file.mime || '') ? `<button type="button" data-act="resize">${t('conv.resizeAudio')}</button>` : '')}` : ''}
        ${file.foreign ? `<button type="button" data-act="lphide">${t('files.hide')}</button>` : `<button type="button" data-act="lpshare">${t('files.share')}</button><button type="button" data-act="delete" class="danger">${t('common.delete')}</button>`}`;
      document.body.appendChild(menu);
      const close = () => menu.remove();
      setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
      menu.querySelectorAll('button').forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          close();
          if (btn.dataset.act === 'open') openDriveItem(file);
          if (btn.dataset.act === 'download') {
            state.selectedFiles.clear();
            state.selectedFiles.add(id);
            driveDownloadSelected();
          }
          if (btn.dataset.act === 'rename') driveRenameSelected();
          if (btn.dataset.act === 'star') { // con varios seleccionados (incluido este) actúa sobre todos
            const ids = state.selectedFiles.has(id) && state.selectedFiles.size > 1 ? [...state.selectedFiles] : [id];
            setStarred(ids, !allStarred(ids));
          }
          if (btn.dataset.act === 'delete') driveDeleteSelected();
          if (window.LPConvert) {
            if (btn.dataset.act === 'convert') window.LPConvert.openConvert(file);
            if (btn.dataset.act === 'compress') window.LPConvert.openCompress(file);
            if (btn.dataset.act === 'resize') window.LPConvert.openResize(file);
          }
        };
      });
    }


    function renderFiles() {
      loadDriveFolder(state.driveFolderId || 'root');
    }


    async function driveRenameSelected() {
      if (state.selectedFiles.size !== 1) {
        toast(t('app.select_a_single_item_to'), 'error');
        return;
      }
      const id = [...state.selectedFiles][0];
      const item = state.driveFiles.find(f => f.id === id);
      const typ = item && (item.type === 'folder' || item.mimeType === 'application/vnd.google-apps.folder') ? 'folder' : 'file';
      openRenameModal(id, item?.name || '', typ);
    }


    async function driveDeleteSelected() {
      const ids = [...state.selectedFiles];
      if (!ids.length) return;
      const msg = ids.length === 1
        ? t('files.deleteConfirmOne')
        : t('files.deleteConfirmMany', ids.length);
      showModal(t('files.deleteFromDrive'), `<p>${msg}</p><p class="muted">${t('files.deleteHint')}</p>`, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
        <button type="button" class="ghost-btn danger" id="mSave">${t('common.delete')}</button>
      `);
      document.getElementById('mCancel').onclick = hideModal;
      document.getElementById('mSave').onclick = async () => {
        hideModal();
        try {
          const res = await withLoader(t('app.deleting'), async () => api.post('drive/delete', { ids }));
          const failed = ((res && res.results) || []).filter(r => !r.ok);
          if (window.LPConvert) window.LPConvert.forget(ids.filter(id => !failed.some(r => r.id === id)));
          if (failed.length) toast(t('files.someNotDeleted', failed.length), 'error');
          else toast(t('files.deleted'));
          state.selectedFiles.clear();
          invalidateDriveCache(state.driveFolderId);
          await loadDriveFolder(state.driveFolderId || 'root', { force: true });
        } catch (err) {
          toast(err.message || t('files.deleteFail'), 'error');
        }
      };
    }


    function openRenameModal(id, currentName, itemType) {
      const isFolder = itemType === 'folder';
      const curIcon = isFolder ? (getFolderIcon(id) || '') : null;
      showModal(t('common.rename'), `
        <label>${t('app.new_name')}</label>
        <input type="text" id="renameInput" value="${escapeAttr(currentName)}" autofocus>
        ${isFolder ? '<div id="renameFolderStudio"></div>' : ''}
      `, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
        <button type="button" class="primary-btn" id="mSave">${t('common.save')}</button>
      `);
      document.getElementById('mCancel').onclick = hideModal;
      const nameInput = document.getElementById('renameInput');
      const studio = isFolder ? mountFolderStudio({
        host: document.getElementById('renameFolderStudio'),
        nameInput,
        initialName: currentName,
        initialValue: curIcon,
        allowImage: true
      }) : null;
      const save = async () => {
        const name = ((nameInput as HTMLInputElement)?.value || '').trim();
        if (!name) return toast(t('app.empty_name'), 'error');
        try {
          await withLoader(t('app.renaming'), async () => api.post('drive/rename', { id, name }));
          if (isFolder && studio) {
            setFolderIcon(id, studio.getValue(), { silent: true });
          }
          invalidateDriveCache(state.driveFolderId);
          hideModal();
          toast(t('app.renamed'));
          await loadDriveFolder(state.driveFolderId || 'root', { force: true });
        } catch (err) {
          toast(err.message || (t('app.could_not_rename_reconnect_google')), 'error');
        }
      };
      document.getElementById('mSave').onclick = save;
      nameInput.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    }

    return { driveDeleteSelected, driveRenameSelected, invalidateDriveCache, loadDriveFolder, mountFolderStudio, openDriveItem, renderFiles, renderFilesFromDrive, setFolderIcon, setStarred, updateSelectionBar };
  };
})();
