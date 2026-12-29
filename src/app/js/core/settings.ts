/* Launchpad — Ajustes y tutorial de bienvenida. Se carga al abrirlos por primera vez. */
(function () {
  'use strict';

  window.LPSettingsFactory = function (ctx) {
    const { DEFAULT_SHORTCUTS, DEFAULT_TABS, api, applyDensity, applyLanguage, applyRecentVisibility, applySidebarSections, applySidebarTabs, applyTheme, escapeAttr, escapeHtml, getSections, getShortcuts, relaunchInLanguage, hideAiSuggestionsBanner, hideModal, normalizeLinkList, renderAll, scheduleSave, secName, showModal, state, t, tabEnabled, toast, newsPrefsChanged, panelCfg } = ctx;

    function openSettings(tab = 'cuenta') {
      const u = state.user || {};
      const secs = getSections();
      const secOpts = secs.map(s => `<option value="${escapeAttr(s.id)}" ${state.config.defaultSection === s.id ? 'selected' : ''}>${escapeHtml(secName(s))}</option>`).join('');
      showModal(t('settings.title'), `
        <div class="settings-tabs">
          <button type="button" class="settings-tab ${tab==='cuenta'?'active':''}" data-stab="cuenta">${t('settings.account')}</button>
          <button type="button" class="settings-tab ${tab==='panel'?'active':''}" data-stab="panel">${t('settings.panel')}</button>
          <button type="button" class="settings-tab ${tab==='atajos'?'active':''}" data-stab="atajos">${t('settings.keyboardShortcuts')}</button>
        </div>
        <div class="settings-panel" id="settingsBody"></div>
      `, `<button type="button" class="primary-btn" id="setSave">${t('common.save')}</button>`);

      const body = document.getElementById('settingsBody');
      const paint = (which) => {
        tab = which;
        document.querySelectorAll('.settings-tab').forEach(b => b.classList.toggle('active', b.dataset.stab === which));
        if (which === 'cuenta') {
          body.innerHTML = `
            <div class="settings-profile">
              ${u.picture ? `<img src="${escapeAttr(u.picture)}" alt="" width="56" height="56" class="settings-avatar" />` : '<span class="material-symbols-outlined u-fs-48">account_circle</span>'}
              <div>
                <strong>${escapeHtml(u.name || t('common.user'))}</strong>
                <div class="muted">${escapeHtml(u.email || '')}</div>
                <div class="muted u-mt-4">${t('settings.sessionActive')}</div>
              </div>
            </div>
            <button type="button" class="ghost-btn" id="setReconnect">${t('settings.reconnect')}</button>
            <button type="button" class="ghost-btn" id="setExport">${t('settings.exportPanel')}</button>
            <label class="ghost-btn file-pick-btn u-ta-center">${t('settings.importPanel')}
              <input type="file" id="setImport" accept="application/json,.json" hidden />
            </label>
            <button type="button" class="ghost-btn" id="setReplayTutorial">${t('settings.replayTutorial')}</button>
            <button type="button" class="ghost-btn danger" id="setWipe">${t('settings.wipe')}</button>
            <button type="button" class="ghost-btn danger" id="setLogout">${t('settings.logout')}</button>`;
          document.getElementById('setReconnect').onclick = () => { window.location.href = 'api/auth/login.php'; };
          document.getElementById('setWipe').onclick = async () => {
            if (!confirm(t('settings.wipeConfirm1'))) return;
            if (!confirm(t('settings.wipeConfirm2'))) return;
            try {
              await api.post('wipe', { confirm: 'DELETE' });
              hideModal();
              location.reload();
            } catch (err) {
              toast(err.message || t('settings.wipeFail'), 'error');
            }
          };
          document.getElementById('setExport').onclick = () => {
            const payload = {
              version: 2,
              app: 'Launchpad',
              exportedAt: new Date().toISOString(),
              sections: state.sections,
              links: state.links,
              groups: state.groups,
              pinned: state.pinned,
              usage: state.usage,
              history: state.history,
              notes: state.notes,
              tasks: state.tasks,
              countdowns: state.countdowns,
              config: state.config,
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'launchpad-export.json';
            a.click();
            URL.revokeObjectURL(a.href);
            toast(t('toast.exported'));
          };
          document.getElementById('setImport').onchange = async (e) => {
            const file = (e.target as HTMLInputElement).files && (e.target as HTMLInputElement).files[0];
            if (!file) return;
            try {
              if (file.size > 5 * 1024 * 1024) throw new Error(t('settings.importTooBig'));
              const text = await file.text();
              const data = JSON.parse(text);
              if (!data || typeof data !== 'object') throw new Error(t('settings.importInvalid'));
              if (!confirm(t('settings.importConfirm'))) return;

              // Accept both full payload and nested { data: {...} }
              const src = (data.links || data.sections || data.groups) ? data : (data.data || data.panel || data);
              if (Array.isArray(src.sections)) state.sections = src.sections;
              if (src.links && typeof src.links === 'object' && !Array.isArray(src.links)) {
                const clean = {};
                Object.keys(src.links).forEach((k) => { clean[k] = normalizeLinkList(src.links[k]); });
                state.links = clean;
              }
              if (Array.isArray(src.groups)) state.groups = src.groups.map((g) => ({ ...g, links: normalizeLinkList(g && g.links) }));
              if (Array.isArray(src.pinned)) state.pinned = normalizeLinkList(src.pinned);
              if (src.usage && typeof src.usage === 'object') state.usage = src.usage;
              if (Array.isArray(src.history)) state.history = normalizeLinkList(src.history);
              if (Array.isArray(src.notes)) state.notes = src.notes;
              if (Array.isArray(src.tasks)) state.tasks = src.tasks;
              if (Array.isArray(src.countdowns)) state.countdowns = src.countdowns;
              if (src.config && typeof src.config === 'object') {
                state.config = { ...state.config, ...src.config };
                // nested shortcuts / sidebarTabs merge
                if (src.config.shortcuts) state.config.shortcuts = { ...(state.config.shortcuts || {}), ...src.config.shortcuts };
                if (src.config.sidebarTabs) state.config.sidebarTabs = { ...(state.config.sidebarTabs || {}), ...src.config.sidebarTabs };
                if (src.config.newsPrefs && typeof src.config.newsPrefs === 'object') state.config.newsPrefs = { ...(state.config.newsPrefs && !Array.isArray(state.config.newsPrefs) ? state.config.newsPrefs : {}), ...src.config.newsPrefs };
                if (src.config.panel && typeof src.config.panel === 'object') state.config.panel = { ...(state.config.panel && !Array.isArray(state.config.panel) ? state.config.panel : {}), ...src.config.panel };
              if (src.config.modes && typeof src.config.modes === 'object') state.config.modes = src.config.modes;
                if (src.config.alarms && window.LPClock) {
                  state.config.alarms = window.LPClock.sanitizeAlarms(src.config.alarms);
                  if (window.LPTools) window.LPTools.setAlarms(state.config.alarms);
                }
              }

              // Persist everything the backend accepts in one request (reliable)
              const body = {
                sections: state.sections,
                links: state.links,
                groups: state.groups,
                pinned: state.pinned,
                usage: state.usage,
                history: state.history,
                notes: state.notes,
                tasks: state.tasks,
                countdowns: state.countdowns,
                config: state.config,
              };
              await api.post('data', body); // el servidor valida y sanea todo el contenido

              applyTheme(state.config.theme || 'dark', false);
              document.documentElement.classList.toggle('reduce-motion', !!state.config.reduceMotion);
              document.documentElement.classList.toggle('density-compact', state.config.density === 'compact');
              hideModal();
              renderAll();
              toast(t('settings.importDone'));
            } catch (err) {
              toast(err.message || t('settings.importFail'), 'error');
            } finally {
              (e.target as HTMLInputElement).value = '';
            }
          };
          document.getElementById('setReplayTutorial').onclick = () => { hideModal(); showTutorial(true); };
          document.getElementById('setLogout').onclick = async () => {
            try { await api.post('logout', {}); } catch (_) {}
            window.location.href = 'api/auth/login.php';
          };
        
  } else if (which === 'panel') {
          const tabs = state.config.sidebarTabs || {};
          const newsPrefs = (state.config.newsPrefs && !Array.isArray(state.config.newsPrefs)) ? state.config.newsPrefs : {};
          const pcfg = panelCfg();
          body.innerHTML = `
            <label class="settings-row">${t('settings.theme')}
              <select id="setTheme">
                <option value="dark" ${state.config.theme === 'dark' ? 'selected' : ''}>${t('settings.theme.dark')}</option>
                <option value="light" ${state.config.theme === 'light' ? 'selected' : ''}>${t('settings.theme.light')}</option>
                <option value="system" ${state.config.theme === 'system' ? 'selected' : ''}>${t('settings.theme.system')}</option>
              </select>
            </label>
            <label class="settings-row">${t('settings.language')}
              <select id="setLanguage">
                <option value="auto" ${(state.config.language || 'auto') === 'auto' ? 'selected' : ''}>${t('settings.lang.auto')}</option>
                ${Object.entries(window.LPI18n.LANGS).map(([c, n]) => `<option value="${c}" ${state.config.language === c ? 'selected' : ''}>${n}</option>`).join('')}
              </select>
            </label>
            <label class="settings-row">${t('settings.defaultSection')}
              <select id="setDefaultSection">
                <option value="">${t('settings.lastFirst')}</option>
                ${secOpts}
              </select>
            </label>
            <label class="settings-row">${t('settings.reduceMotion')}
              <input type="checkbox" id="setReduceMotion" ${state.config.reduceMotion ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('settings.hidePinned')}
              <input type="checkbox" id="setHidePinned" ${state.config.hidePinned ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('settings.hideMostUsed')}
              <input type="checkbox" id="setHideMostUsed" ${state.config.hideMostUsed ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('settings.showRecent')}
              <input type="checkbox" id="setShowRecent" ${state.config.showRecent !== false ? 'checked' : ''} />
            </label>
            <label class="settings-row"><span class="u-inline-center-6">${t('settings.aiRec')}<a href="../docs/help/settings.html" target="_blank" rel="noopener" class="icon-btn icon-btn-22 u-center" title="${t('common.help')}" aria-label="${t('common.help')}"><span class="material-symbols-outlined u-fs-16">help</span></a></span>
              <input type="checkbox" id="setAiRec" ${state.config.aiRecommendations ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('settings.openLinksIn')}
              <select id="setOpenLinksIn">
                <option value="new" ${state.config.openLinksIn !== 'same' ? 'selected' : ''}>${t('settings.newTab')}</option>
                <option value="same" ${state.config.openLinksIn === 'same' ? 'selected' : ''}>${t('settings.sameTab')}</option>
              </select>
            </label>
            <label class="settings-row">${t('settings.searchEngine')}
              <select id="setSearchEngine">${Object.entries(window.LPUtil.SEARCH_ENGINES).map(([id, e]) => `<option value="${id}" ${window.LPUtil.searchEngineId(state.config.searchEngine) === id ? 'selected' : ''}>${escapeHtml((e as any).name)}</option>`).join('')}</select>
            </label>
            <label class="settings-row">${t('settings.density')}
              <select id="setDensity">
                <option value="comfortable" ${state.config.density !== 'compact' ? 'selected' : ''}>${t('settings.comfortable')}</option>
                <option value="compact" ${state.config.density === 'compact' ? 'selected' : ''}>${t('settings.compact')}</option>
              </select>
            </label>
            <p class="muted u-m-8-0-4">${t('settings.panelSection')}</p>
            <label class="settings-row">${t('settings.panelOn')}
              <input type="checkbox" id="setPanelOn" ${pcfg.enabled ? 'checked' : ''} />
            </label>
            ${['modes', 'news', 'notes', 'events'].map((k) => `<label class="settings-row">${t('panel.w.' + k)}
              <input type="checkbox" id="setPW_${k}" ${pcfg.widgets[k] ? 'checked' : ''} />
            </label>`).join('')}
            <label class="settings-row">${t('settings.panelNews')}
              <select id="setPanelNews">${[3, 4, 5].map((n) => `<option value="${n}" ${pcfg.newsCount === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
            </label>
            <label class="settings-row">${t('settings.panelWidth')}
              <select id="setPanelWidth">
                <option value="normal" ${pcfg.width === 'normal' ? 'selected' : ''}>${t('settings.panelWidthNormal')}</option>
                <option value="narrow" ${pcfg.width === 'narrow' ? 'selected' : ''}>${t('settings.panelWidthNarrow')}</option>
              </select>
            </label>
            <button type="button" class="ghost-btn" id="setPanelReset">${t('settings.panelReset')}</button>
            <p class="muted u-m-8-0-4">${t('settings.newsSection')}</p>
            <label class="settings-row">${t('settings.newsPers')}
              <input type="checkbox" id="setNewsPers" ${newsPrefs.personalize !== false ? 'checked' : ''} />
            </label>
            <p class="muted u-m-8-0-4">${t('settings.sidebarTabs')}</p>
            <label class="settings-row">${t('nav.news')}
              <input type="checkbox" id="tabNews" ${tabEnabled(tabs, 'news') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.groups')}
              <input type="checkbox" id="tabGroups" ${tabEnabled(tabs, 'groups') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.files')}
              <input type="checkbox" id="tabFiles" ${tabEnabled(tabs, 'files') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.ai')}
              <input type="checkbox" id="tabAI" ${tabEnabled(tabs, 'ai') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.activity')}
              <input type="checkbox" id="tabStats" ${tabEnabled(tabs, 'stats') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.calculator')}
              <input type="checkbox" id="tabCalculator" ${tabEnabled(tabs, 'calculator') ? 'checked' : ''} />
            </label>
            <label class="settings-row">${t('nav.clock')}
              <input type="checkbox" id="tabClock" ${tabEnabled(tabs, 'clock') ? 'checked' : ''} />
            </label>
            <button type="button" class="ghost-btn" id="setResetSidebar">${t('settings.resetTabs')}</button>
            <button type="button" class="ghost-btn danger" id="setResetDefaults">${t('settings.resetSections')}</button>`;
          document.getElementById('setPanelReset').onclick = () => {
            state.config.panel = {};
            const d = panelCfg();
            (document.getElementById('setPanelOn') as HTMLInputElement).checked = d.enabled;
            ['modes', 'news', 'notes', 'events'].forEach((k) => { (document.getElementById('setPW_' + k) as HTMLInputElement).checked = d.widgets[k]; });
            (document.getElementById('setPanelNews') as HTMLInputElement).value = String(d.newsCount);
            (document.getElementById('setPanelWidth') as HTMLInputElement).value = d.width;
            scheduleSave({ key: 'config', data: state.config });
            newsPrefsChanged();
            toast(t('settings.panelResetDone'));
          };
          document.getElementById('setResetSidebar').onclick = () => {
            state.config.sidebarTabs = { ...DEFAULT_TABS };
            Object.entries({ tabNews: 'news', tabGroups: 'groups', tabFiles: 'files', tabAI: 'ai', tabStats: 'stats', tabCalculator: 'calculator', tabClock: 'clock' }).forEach(([id, key]) => {
              const el = document.getElementById(id);
              if (el) (el as HTMLInputElement).checked = DEFAULT_TABS[key];
            });
            applySidebarTabs();
            scheduleSave({ key: 'config', data: state.config });
            toast(t('settings.tabsRestored'));
          };
          document.getElementById('setResetDefaults').onclick = async () => {
            if (!confirm(t('settings.resetConfirm'))) return;
            try {
              await api.post('wipe', { confirm: 'DELETE' });
              hideModal();
              location.reload();
            } catch (err) {
              toast(err.message || t('common.error'), 'error');
            }
          };
        } else if (which === 'atajos') {
          body.innerHTML = `
            <p class="muted">${t('settings.keysViews')}</p>
            <div class="shortcut-edit-grid">
              <label>${t('nav.home')} <input type="text" maxlength="1" id="scHome" value="${escapeAttr(getShortcuts().home)}" class="sc-key" /></label>
              <label>${t('nav.groups')} <input type="text" maxlength="1" id="scGroups" value="${escapeAttr(getShortcuts().groups)}" class="sc-key" /></label>
              <label>${t('nav.files')} <input type="text" maxlength="1" id="scFiles" value="${escapeAttr(getShortcuts().files)}" class="sc-key" /></label>
              <label>${t('nav.activity')} <input type="text" maxlength="1" id="scStats" value="${escapeAttr(getShortcuts().stats)}" class="sc-key" /></label>
            </div>
            <p class="muted">${t('settings.keysActions')}</p>
            <div class="shortcut-edit-grid">
              <label>${t('common.search')} <input type="text" maxlength="1" id="scSearch" value="${escapeAttr(getShortcuts().search)}" class="sc-key" /></label>
              <label>${t('settings.title')} <input type="text" maxlength="1" id="scSettings" value="${escapeAttr(getShortcuts().settings)}" class="sc-key" /></label>
              <label>${t('settings.keyEdit')} <input type="text" maxlength="1" id="scEdit" value="${escapeAttr(getShortcuts().edit)}" class="sc-key" /></label>
              <label>${t('common.upload')} <input type="text" maxlength="1" id="scUpload" value="${escapeAttr(getShortcuts().upload)}" class="sc-key" /></label>
              <label>${t('common.download')} <input type="text" maxlength="1" id="scDownload" value="${escapeAttr(getShortcuts().download)}" class="sc-key" /></label>
              <label>${t('settings.keySelectAll')} <input type="text" maxlength="1" id="scSelectAll" value="${escapeAttr(getShortcuts().selectAll)}" class="sc-key" /></label>
              <label>${t('settings.keyUndo')} <input type="text" maxlength="1" id="scUndo" value="${escapeAttr(getShortcuts().undo)}" class="sc-key" /></label>
              <label>${t('settings.keyRefresh')} <input type="text" maxlength="1" id="scRefresh" value="${escapeAttr(getShortcuts().refresh)}" class="sc-key" /></label>
            </div>
            <button type="button" class="ghost-btn" id="scSaveKeys">${t('settings.saveKeys')}</button>
            <button type="button" class="ghost-btn" id="scResetKeys">${t('settings.resetKeys')}</button>
  `;
          document.getElementById('scSaveKeys').onclick = () => {
            const pick = (id, def) => {
              const v = ((document.getElementById(id) as HTMLInputElement)?.value || def).trim().toLowerCase().slice(0, 1);
              return /^[a-z]$/.test(v) ? v : def;
            };
            const sc = {
              home: pick('scHome', 'h'), groups: pick('scGroups', 'g'),
              files: pick('scFiles', 'f'), stats: pick('scStats', 'i'),
              search: pick('scSearch', 'k'), settings: pick('scSettings', 's'),
              edit: pick('scEdit', 'e'), upload: pick('scUpload', 'u'),
              download: pick('scDownload', 'd'), selectAll: pick('scSelectAll', 'a'),
              undo: pick('scUndo', 'z'), refresh: pick('scRefresh', 'r'),
            };
            const views = [sc.home, sc.groups, sc.files, sc.stats];
            const mods = [sc.search, sc.settings, sc.edit, sc.upload, sc.download, sc.selectAll, sc.undo, sc.refresh];
            if (new Set(views).size !== views.length) { toast(t('settings.dupViewKeys'), 'error'); return; }
            if (new Set(mods).size !== mods.length) { toast(t('settings.dupCtrlKeys'), 'error'); return; }
            state.config.shortcuts = sc;
            scheduleSave({ key: 'config', data: state.config });
            toast(t('settings.keysSaved'));
          };
          document.getElementById('scResetKeys').onclick = () => {
            state.config.shortcuts = { ...DEFAULT_SHORTCUTS };
            scheduleSave({ key: 'config', data: state.config });
            paint('atajos');
            toast(t('settings.keysRestored'));
          };
        }

      };
      document.querySelectorAll('.settings-tab').forEach(b => {
        b.onclick = () => paint(b.dataset.stab);
      });
      paint(tab);

      document.getElementById('setSave').onclick = () => {
        const themeEl = document.getElementById('setTheme');
        const defEl = document.getElementById('setDefaultSection');
        const motionEl = document.getElementById('setReduceMotion');
        if (themeEl) {
          state.config.theme = (themeEl as HTMLInputElement).value;
          applyTheme((themeEl as HTMLInputElement).value);
        }
        if (defEl) state.config.defaultSection = (defEl as HTMLInputElement).value || '';
        if (motionEl) {
          state.config.reduceMotion = !!(motionEl as HTMLInputElement).checked;
          document.documentElement.classList.toggle('reduce-motion', state.config.reduceMotion);
        }
        const newsSig = () => {
          const np = (state.config.newsPrefs && !Array.isArray(state.config.newsPrefs)) ? state.config.newsPrefs : {};
          const pc = panelCfg();
          return JSON.stringify([pc.enabled, pc.widgets, pc.newsCount, pc.width, np.personalize !== false, tabEnabled(state.config.sidebarTabs, 'news')]);
        };
        const newsBefore = newsSig();
        // Solo se modifican las pestañas cuyo control está en pantalla; el resto conserva su valor efectivo
        const nextTabs = { ...(state.config.sidebarTabs || {}), home: true };
        Object.entries({ news: 'tabNews', groups: 'tabGroups', files: 'tabFiles', ai: 'tabAI', stats: 'tabStats', calculator: 'tabCalculator', clock: 'tabClock' }).forEach(([key, id]) => {
          const el = document.getElementById(id);
          nextTabs[key] = el ? !!(el as HTMLInputElement).checked : tabEnabled(state.config.sidebarTabs, key);
        });
        state.config.sidebarTabs = nextTabs;
        const npEl = document.getElementById('setNewsPers');
        if (npEl) {
          const np = { ...((state.config.newsPrefs && !Array.isArray(state.config.newsPrefs)) ? state.config.newsPrefs : {}) };
          np.personalize = !!(npEl as HTMLInputElement).checked;
          state.config.newsPrefs = np;
        }
        const poEl = document.getElementById('setPanelOn');
        if (poEl) {
          const cur = panelCfg();
          const widgets = {};
          ['modes', 'news', 'notes', 'events'].forEach((k) => { const el = document.getElementById('setPW_' + k); widgets[k] = el ? !!(el as HTMLInputElement).checked : cur.widgets[k]; });
          const base = (state.config.panel && !Array.isArray(state.config.panel)) ? state.config.panel : {};
          state.config.panel = {
            ...base, enabled: !!(poEl as HTMLInputElement).checked, widgets,
            newsCount: Number(((document.getElementById('setPanelNews') || {}) as HTMLInputElement).value) || cur.newsCount,
            width: ((document.getElementById('setPanelWidth') || {}) as HTMLInputElement).value === 'narrow' ? 'narrow' : 'normal',
          };
        }
        state.config.showRecent = (document.getElementById('setShowRecent') as HTMLInputElement)?.checked !== false;
        if (document.getElementById('setHidePinned')) state.config.hidePinned = !!(document.getElementById('setHidePinned') as HTMLInputElement).checked;
        if (document.getElementById('setHideMostUsed')) state.config.hideMostUsed = !!(document.getElementById('setHideMostUsed') as HTMLInputElement).checked;
        if (document.getElementById('setAiRec')) {
          const wasOn = !!state.config.aiRecommendations;
          state.config.aiRecommendations = !!(document.getElementById('setAiRec') as HTMLInputElement).checked;
          if (wasOn && !state.config.aiRecommendations) {
            hideAiSuggestionsBanner();
            api.post('ai/suggestions', { clear: true }).catch(() => {});
          }
        }
        state.config.openLinksIn = (document.getElementById('setOpenLinksIn') as HTMLInputElement)?.value || 'new';
        const seEl = document.getElementById('setSearchEngine');
        if (seEl) state.config.searchEngine = window.LPUtil.searchEngineId((seEl as HTMLInputElement).value); // solo si la pestaña Panel estaba abierta
        state.config.density = (document.getElementById('setDensity') as HTMLInputElement)?.value || 'comfortable';
        const langEl = document.getElementById('setLanguage');
        const langBefore = document.documentElement.lang;
        if (langEl) state.config.language = ((langEl as HTMLInputElement).value === 'auto' || window.LPI18n.LANGS[(langEl as HTMLInputElement).value]) ? (langEl as HTMLInputElement).value : 'auto';
        applyLanguage(true);
        applySidebarTabs();
        if (newsSig() !== newsBefore) newsPrefsChanged(); // solo si cambió algo de Noticias (evita volver a pedir el feed en cada guardado)
        applyDensity();
        applyRecentVisibility();
        applySidebarSections();
        scheduleSave({ key: 'config', data: state.config });
        hideModal();
        toast(t('settings.saved'));
        if (document.documentElement.lang !== langBefore) relaunchInLanguage();
      };
    }


    function showTutorial(force = false) {
      if (!force && state.config.tutorialDone) return;
      const steps = [
        { t: t('tutorial.welcome.t'), d: t('tutorial.welcome.d') },
        { t: t('tutorial.shortcuts.t'), d: t('tutorial.shortcuts.d') },
        { t: t('nav.groups'), d: t('tutorial.groups.d') },
        { t: t('tutorial.files.t'), d: t('tutorial.files.d') },
        { t: t('tutorial.tools.t'), d: t('tutorial.tools.d') },
        { t: t('tutorial.profile.t'), d: t('tutorial.profile.d') },
      ];
      let i = 0;
      const paint = () => {
        const s = steps[i];
        showModal(s.t, `<p class="tutorial-text">${s.d}</p><p class="muted">${t('tutorial.step', i + 1, steps.length)}</p>`, `
          <button type="button" class="ghost-btn" id="tutSkip">${t('common.skip')}</button>
          ${i > 0 ? '<button type="button" class="ghost-btn" id="tutBack">' + t('common.back') + '</button>' : ''}
          <button type="button" class="primary-btn" id="tutNext">${i === steps.length - 1 ? t('common.done') : t('common.next')}</button>
        `);
        document.getElementById('tutSkip').onclick = finish;
        const back = document.getElementById('tutBack');
        if (back) back.onclick = () => { i--; paint(); };
        document.getElementById('tutNext').onclick = () => {
          if (i >= steps.length - 1) finish();
          else { i++; paint(); }
        };
      };
      const finish = () => {
        state.config.tutorialDone = true;
        scheduleSave({ key: 'config', data: state.config });
        hideModal();
      };
      paint();
    }

    return { openSettings, showTutorial };
  };
})();
