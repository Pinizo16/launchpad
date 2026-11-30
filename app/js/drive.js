/* Launchpad — Archivos (Google Drive): listado, vista previa, iconos de carpeta y menú contextual. Se carga al abrir la vista Archivos. */
(function () {
  'use strict';

  window.LPDriveFactory = function (ctx) {
    const { FOLDER_ICONS, L, api, appLang, driveDownloadSelected, ensureConvert, escapeAttr, escapeHtml, formatDate, formatSize, hideModal, parseJsonResponse, scheduleSave, showModal, state, t, toast, withLoader } = ctx;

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



    async function loadDriveFolder(folderId = 'root', opts = {}) {
      const force = !!opts.force;
      const silent = !!opts.silent;
      const loader = L();
      if (loader && !silent) loader.show(t('app.loading_files'));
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
            }
          }).catch(() => {});
          return;
        }

        if (body) body.innerHTML = '<tr><td colspan="4" class="files-loading">' + t('files.loadingDrive') + '</td></tr>';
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
        const more = document.getElementById('driveLoadMore');
        if (more) more.remove();
        if (state.driveNextPageToken) {
          const wrap = document.querySelector('.files-table-wrap');
          if (wrap) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'driveLoadMore';
            btn.className = 'secondary-btn';
            btn.style.margin = '12px auto';
            btn.style.display = 'block';
            btn.textContent = t('files.loadMore');
            btn.onclick = async () => {
              btn.disabled = true;
              btn.textContent = t('files.loading');
              try {
                const moreData = await api.driveList(state.driveFolderId || 'root', state.driveNextPageToken);
                state.driveFiles = [...(state.driveFiles || []), ...(moreData.files || [])];
                state.driveNextPageToken = moreData.nextPageToken || null;
                renderFilesFromDrive();
                if (!state.driveNextPageToken) btn.remove();
                else { btn.disabled = false; btn.textContent = t('files.loadMore'); }
              } catch (e) {
                btn.disabled = false;
                btn.textContent = t('files.loadMore');
                toast(e.message || t('common.error'), 'error');
              }
            };
            wrap.appendChild(btn);
          }
        }
      } catch (e) {
        console.error(e);
        if (body) {
          body.innerHTML = `<tr><td colspan="4">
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
        if (loader && !silent) loader.hide();
      }
    }


    function updateSelectionBar() {
      // folder icon button injected below
      const bar = document.getElementById('filesSelectionBar');
      const countEl = document.getElementById('filesSelectionCount');
      const n = state.selectedFiles.size;
      if (bar) bar.hidden = n === 0;
      if (countEl) countEl.textContent = n ? t('files.selectedN', n) : '';
    }


    function getFolderIcon(folderId) {
      const map = (state.config && state.config.folderIcons) || {};
      const v = map[folderId];
      return (typeof v === 'string' && v) ? v : null;
    }


    function isFolderIconUrl(v) {
      return typeof v === 'string' && /[/:]/.test(v);
    }


    function setFolderIcon(folderId, value, opts) {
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
      const curName = cur && !isFolderIconUrl(cur) ? cur : 'folder';
      const curUrl = cur && isFolderIconUrl(cur) ? cur : '';
      const iconGrid = FOLDER_ICONS.map(ic =>
        `<button type="button" class="icon-opt ${ic === curName ? 'selected' : ''}" data-icon="${escapeAttr(ic)}" title="${ic}">
          <span class="material-symbols-outlined">${ic}</span>
        </button>`
      ).join('');
      showModal(t('files.changeFolderIcon'), `
        <p class="muted">${escapeHtml(folder.name || '')}</p>
        <label>${t('files.folderIcon')}</label>
        <div class="icon-picker" id="changeIconPicker">${iconGrid}</div>
        <input type="hidden" id="mFolderIconName" value="${escapeAttr(curName)}">
        <label class="settings-row u-mt-12">${t('app.or_image_url')}
          <input type="url" id="mFolderIconUrl" placeholder="https://example.com/icon.png" value="${escapeAttr(curUrl)}" />
        </label>
        <label class="ghost-btn file-pick-btn">${t('common.upload')}
          <input type="file" id="mFolderIconFile" accept="image/*" hidden />
        </label>
        <div id="mFolderIconPrev" class="icon-preview" ${curUrl ? '' : 'hidden'}>
          <img src="${escapeAttr(curUrl)}" alt="" width="48" height="48" />
        </div>
      `, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
        <button type="button" class="ghost-btn" id="mClearIcon">${t('common.delete')}</button>
        <button type="button" class="primary-btn" id="mSaveIcon">${t('common.save')}</button>
      `);
      document.getElementById('mCancel').onclick = hideModal;
      document.getElementById('mClearIcon').onclick = () => { setFolderIcon(folder.id, null); hideModal(); };
      const prev = document.getElementById('mFolderIconPrev');
      const urlInput = document.getElementById('mFolderIconUrl');
      const nameInput = document.getElementById('mFolderIconName');
      document.querySelectorAll('#changeIconPicker .icon-opt').forEach(btn => {
        btn.onclick = () => {
          document.querySelectorAll('#changeIconPicker .icon-opt').forEach(b => b.classList.remove('selected'));
          btn.classList.add('selected');
          nameInput.value = btn.dataset.icon;
          urlInput.value = '';
          prev.hidden = true;
        };
      });
      urlInput.oninput = () => {
        const u = urlInput.value.trim();
        if (u) { prev.hidden = false; prev.querySelector('img').src = u; }
        else prev.hidden = true;
      };
      document.getElementById('mFolderIconFile').onchange = async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        try {
          const fd = new FormData();
          fd.append('file', f);
          const r = await fetch('api/index.php?path=drive/icon-upload', { method: 'POST', body: fd, credentials: 'include' });
          const data = await r.json();
          const u = (data && (data.iconUrl || data.url)) || '';
          if (u) {
            urlInput.value = u;
            prev.hidden = false;
            prev.querySelector('img').src = u;
            nameInput.value = 'folder';
            document.querySelectorAll('#changeIconPicker .icon-opt').forEach(b => b.classList.toggle('selected', b.dataset.icon === 'folder'));
          } else toast((data && data.error) || t('common.error'), 'error');
        } catch (err) {
          toast(err.message || t('common.error'), 'error');
        }
      };
      document.getElementById('mSaveIcon').onclick = () => {
        const u = urlInput.value.trim();
        if (u) setFolderIcon(folder.id, u);
        else {
          const name = nameInput.value || 'folder';
          setFolderIcon(folder.id, name === 'folder' ? null : name);
        }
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


    function openInAppPreview(file) {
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
      const q = (document.getElementById('filesSearch')?.value || '').toLowerCase();
      let list = [...(state.driveFiles || [])];
      const sortMode = document.getElementById('filesSort')?.value || 'name';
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
        body.innerHTML = '<tr><td colspan="4" class="u-dim">' + t('files.emptyFolder') + '</td></tr>';
        updateSelectionBar();
        return;
      }
      ensureConvert();
      body.innerHTML = list.map(f => {
        const isFolder = f.type === 'folder';
        const isNew = !!(window.LPConvert && window.LPConvert.isFresh(f.id)); // archivo o carpeta recién creados por una conversión
        const sel = state.selectedFiles.has(f.id) ? ' selected' : '';
        const customFolderIcon = isFolder ? getFolderIcon(f.id) : null;
        const icon = isFolder ? 'folder' : 'draft';
        const fid = escapeAttr(f.id);
        const moreBtn = isFolder ? '' : `<button type="button" class="icon-btn file-act" data-act="more" data-id="${fid}" title="${escapeAttr(t('conv.more'))}" aria-label="${escapeAttr(t('conv.more'))}" aria-haspopup="menu"><span class="material-symbols-outlined">more_vert</span></button>`;
        const actionsHtml = isNew
          ? `<button type="button" class="fresh-btn file-act" data-act="download" data-id="${fid}"><span class="material-symbols-outlined">download</span>${escapeHtml(t('common.download'))}</button>
              <button type="button" class="fresh-btn danger file-act" data-act="delete" data-id="${fid}"><span class="material-symbols-outlined">delete</span>${escapeHtml(t('common.delete'))}</button>`
          : `<button type="button" class="icon-btn file-act" data-act="download" data-id="${fid}" title="${escapeAttr(t('app.download'))}" aria-label="download"><span class="material-symbols-outlined">download</span></button>
              <button type="button" class="icon-btn file-act" data-act="rename" data-id="${fid}" title="${escapeAttr(t('app.rename'))}" aria-label="rename"><span class="material-symbols-outlined">edit</span></button>
              <button type="button" class="icon-btn file-act" data-act="delete" data-id="${fid}" title="${escapeAttr(t('app.delete'))}" aria-label="delete"><span class="material-symbols-outlined">delete</span></button>
              ${moreBtn}`;
        return `<tr class="${isFolder ? 'folder-row' : 'file-row'}${sel}${isNew ? ' fresh-row' : ''}" data-id="${escapeAttr(f.id)}" data-type="${escapeAttr(isFolder ? 'folder' : 'file')}" data-name="${escapeAttr(f.name)}" tabindex="0">
          <td class="file-name-cell">
            <span class="name-inner">
              ${customFolderIcon
              ? (isFolderIconUrl(customFolderIcon)
                ? `<img class="folder-custom-icon" src="${escapeAttr(customFolderIcon)}" alt="" width="20" height="20" />`
                : `<span class="material-symbols-outlined folder-glyph folder-icon">${escapeHtml(customFolderIcon)}</span>`)
              : `<span class="material-symbols-outlined ${isFolder ? 'folder-icon' : 'file-icon'}">${icon}</span>`}
              <span>${escapeHtml(f.name)}</span>
              ${isNew ? `<span class="fresh-badge">${escapeHtml(t('conv.new'))}</span>` : ''}
            </span>
          </td>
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
        ${file.type !== 'folder' ? `<button type="button" data-act="convert">${t('conv.convert')}</button>
        <button type="button" data-act="compress">${t('conv.compress')}</button>
        ${/^(image|video)\//.test(file.mime || '') ? `<button type="button" data-act="resize">${t('conv.resize')}</button>` : (/^audio\//.test(file.mime || '') ? `<button type="button" data-act="resize">${t('conv.resizeAudio')}</button>` : '')}` : ''}
        <button type="button" data-act="delete" class="danger">${t('common.delete')}</button>`;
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
      const curIcon = isFolder ? (getFolderIcon(id) || 'folder') : null;
      const iconVal = isFolder ? (isFolderIconUrl(curIcon) ? 'folder' : curIcon) : null;
      const iconGrid = isFolder ? FOLDER_ICONS.map(ic =>
        `<button type="button" class="icon-opt ${ic === iconVal ? 'selected' : ''}" data-icon="${escapeAttr(ic)}" title="${ic}">
          <span class="material-symbols-outlined">${ic}</span>
        </button>`
      ).join('') : '';
      showModal(t('common.rename'), `
        <label>${t('app.new_name')}</label>
        <input type="text" id="renameInput" value="${escapeAttr(currentName)}" autofocus>
        ${isFolder ? `<label>${t('files.folderIcon')}</label>
        <div class="icon-picker" id="renameIconPicker">${iconGrid}</div>
        <input type="hidden" id="renameIcon" value="${escapeAttr(iconVal || 'folder')}">
        <p class="muted u-fs-08">${t('app.pick_folder_to_clear_a')}</p>` : ''}
      `, `
        <button type="button" class="ghost-btn" id="mCancel">${t('common.cancel')}</button>
        <button type="button" class="primary-btn" id="mSave">${t('common.save')}</button>
      `);
      document.getElementById('mCancel').onclick = hideModal;
      if (isFolder) {
        document.querySelectorAll('#renameIconPicker .icon-opt').forEach(btn => {
          btn.onclick = () => {
            document.querySelectorAll('#renameIconPicker .icon-opt').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            document.getElementById('renameIcon').value = btn.dataset.icon;
          };
        });
      }
      const save = async () => {
        const name = (document.getElementById('renameInput')?.value || '').trim();
        if (!name) return toast(t('app.empty_name'), 'error');
        try {
          await withLoader(t('app.renaming'), async () => api.post('drive/rename', { id, name }));
          if (isFolder) {
            const icon = (document.getElementById('renameIcon') || {}).value || 'folder';
            setFolderIcon(id, icon === 'folder' ? null : icon, { silent: true });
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
      document.getElementById('renameInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    }

    return { driveDeleteSelected, driveRenameSelected, invalidateDriveCache, loadDriveFolder, openDriveItem, renderFiles, renderFilesFromDrive, setFolderIcon, updateSelectionBar };
  };
})();
