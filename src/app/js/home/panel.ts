/**
 * Launchpad — Panel lateral de Inicio. Se carga bajo demanda desde app.js (junto con css/home/panel.css) solo si el panel está activado.
 *   window.LPPanelFactory(ctx) → { render, destroy, syncVisibility }
 *
 * Es una columna a la derecha de Inicio (≥ 1 280 px) o un bloque debajo del contenido de Inicio (pantallas estrechas).
 * Cada widget se registra en REG, se monta de forma independiente (si uno falla, los demás siguen) y se puede activar o
 * desactivar por separado en Ajustes › Panel (config.panel.widgets.*).
 *   modes  → chips que filtran secciones de Inicio, grupos y fijadas (+ horario automático)
 *   news   → widget de Noticias (js/home/news.js): 3 a 5 tarjetas apiladas y «Ver todas»
 *   notes  → nota destacada + tareas (js/home/notes-tasks.js) y modal «Notas y tareas»
 *   events → próximos 5 eventos de 14 días: alarmas, recordatorios, tareas con fecha, planificador y cuentas atrás
 *
 * Seguridad: lo escrito por el usuario (nombres de modos, notas, tareas) se escribe con textContent o escapado; nunca innerHTML crudo.
 */
(function () {
  'use strict';

  window.LPPanelFactory = function (ctx) {
    const {
      api, dateLocale, escapeAttr, escapeHtml, hideModal, lazyScript, panelCfg, renderNewsStrip, safeHttpUrl, scheduleSave, showModal, state, t, toast, uid,
      switchView, getSections, modesCfg, setActiveMode, applyModes, newsStop, onModalClose,
    } = ctx;

    const IDS = ['modes', 'news', 'notes', 'events'];
    const REG = {};
    const register = (id, def) => { REG[id] = def; };
    const WIDE = '(min-width: 1280px)';
    const HORIZON_DAYS = 14;
    const MAX_MODES = 6;

    let mq = null;
    let timer = 0;
    let lastSched; // modo programado en el último minuto (undefined = aún no evaluado)
    let notesMod = null;
    let notesPromise = null;
    let eventsToken = 0;

    /* ------------------------------ utilidades ------------------------------ */

    const $ = (sel, root) => (root || document).querySelector(sel);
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
    const icon = (name) => h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: name });
    const aside = () => document.getElementById('homePanel');
    const isWide = () => !!(mq && mq.matches);

    function errorBox(retry) {
      return h('div', { class: 'pw-state' }, h('p', { text: t('panel.loadFailed') }), h('button', { type: 'button', class: 'ghost-btn', onclick: retry, text: t('common.retry') }));
    }
    function orderedIds(cfg) {
      const o = (cfg.order || []).filter((id, i, a) => IDS.includes(id) && a.indexOf(id) === i);
      IDS.forEach((id) => { if (!o.includes(id)) o.push(id); });
      return o;
    }
    function saveConfig() { scheduleSave({ key: 'config', data: state.config }); }
    function setPanelPatch(patch) {
      const p = state.config.panel && !Array.isArray(state.config.panel) ? state.config.panel : {};
      state.config.panel = { ...p, ...patch };
      saveConfig();
    }

    /* ------------------------------ estructura ------------------------------ */

    function bindMq() {
      if (mq) return;
      mq = window.matchMedia(WIDE);
      const on = () => { if (aside() && panelCfg().enabled) render(); };
      if (mq.addEventListener) mq.addEventListener('change', on); else if (mq.addListener) mq.addListener(on);
    }

    // En pantallas anchas el panel es una columna del contenedor principal; en estrechas se coloca debajo del contenido de Inicio
    function place() {
      const a = aside();
      const target = isWide() ? document.getElementById('app') : document.getElementById('view-home');
      if (a && target && a.parentElement !== target) target.append(a);
    }

    function render() {
      const a = aside();
      if (!a) return;
      const cfg = panelCfg();
      if (!cfg.enabled) { destroy(); return; }
      bindMq();
      place();
      const wide = isWide();
      a.className = 'home-panel' + (wide ? '' : ' is-stacked') + (cfg.width === 'narrow' ? ' is-narrow' : '') + (wide && cfg.collapsed ? ' is-collapsed' : '');
      const head = wide ? h('div', { class: 'hp-head' }, h('button', {
        type: 'button', class: 'hp-toggle', 'aria-expanded': cfg.collapsed ? 'false' : 'true',
        'aria-label': cfg.collapsed ? t('panel.expand') : t('panel.collapse'), title: cfg.collapsed ? t('panel.expand') : t('panel.collapse'),
        onclick: () => { setPanelPatch({ collapsed: !cfg.collapsed }); render(); },
      }, icon(cfg.collapsed ? 'left_panel_open' : 'right_panel_close'))) : null;
      const list = h('div', { class: 'hp-list' });
      orderedIds(cfg).filter((id) => cfg.widgets[id] && REG[id]).forEach((id) => list.append(buildWidget(id, cfg)));
      a.replaceChildren(...[head, list].filter(Boolean));
      syncVisibility();
      startTimer();
    }

    function buildWidget(id, cfg) {
      const folded = (cfg.folded || []).includes(id);
      const sec = h('section', { class: 'pw pw-' + id + (folded ? ' is-folded' : ''), 'data-w': id });
      const body = h('div', { class: 'pw-body' });
      const fold = h('button', {
        type: 'button', class: 'pw-fold', 'aria-expanded': folded ? 'false' : 'true', 'aria-label': t('panel.fold'), title: t('panel.fold'),
        onclick: () => {
          const now = !sec.classList.contains('is-folded');
          sec.classList.toggle('is-folded', now);
          fold.setAttribute('aria-expanded', now ? 'false' : 'true');
          const cur = (panelCfg().folded || []).filter((x) => x !== id);
          if (now) cur.push(id);
          setPanelPatch({ folded: cur });
        },
      }, icon('expand_more'));
      sec.append(fold, body);
      mountWidget(id, body);
      return sec;
    }

    function mountWidget(id, body) {
      try {
        const r = REG[id].mount(body);
        if (r && typeof r.catch === 'function') r.catch((e) => { console.error(e); body.replaceChildren(errorBox(() => mountWidget(id, body))); });
      } catch (e) {
        console.error(e);
        body.replaceChildren(errorBox(() => mountWidget(id, body)));
      }
    }

    function refreshWidget(id) {
      const body = document.querySelector('#homePanel .pw-' + id + ' .pw-body');
      if (body && REG[id]) mountWidget(id, body);
    }

    function syncVisibility() {
      const a = aside();
      if (!a) return;
      const show = panelCfg().enabled && (!isWide() || state.currentView === 'home');
      a.hidden = !show;
      document.documentElement.classList.toggle('has-home-panel', !!(show && isWide()));
    }

    function destroy() {
      const a = aside();
      clearInterval(timer);
      timer = 0;
      lastSched = undefined;
      if (a) { a.replaceChildren(); a.hidden = true; }
      document.documentElement.classList.remove('has-home-panel');
      newsStop();
    }

    /* ------------------------------ módulo de notas y tareas ------------------------------ */

    function ensureNotes() {
      if (notesMod) return Promise.resolve(notesMod);
      if (!notesPromise) {
        notesPromise = lazyScript('home/notes-tasks').then(() => {
          notesMod = window.LPNotesFactory({
            dateLocale, escapeAttr, escapeHtml, hideModal, onModalClose, safeHttpUrl, scheduleSave, showModal, state, t, toast, uid,
            onChange: () => refreshWidget('events'),
          });
          return notesMod;
        }).catch((e) => { notesPromise = null; throw e; });
      }
      return notesPromise;
    }

    /* ------------------------------ widget: Modos ------------------------------ */

    register('modes', {
      mount(body) {
        const m = modesCfg();
        const chips = h('div', { class: 'pm-chips', role: 'group', 'aria-label': t('modes.title') });
        const mk = (id, label) => {
          const on = (m.activeId || '') === id;
          return h('button', {
            type: 'button', class: 'pm-chip' + (on ? ' is-on' : ''), 'aria-pressed': on ? 'true' : 'false', text: label,
            onclick: () => { setActiveMode(id); mountWidget('modes', body); },
          });
        };
        chips.append(mk('', t('modes.all')));
        m.list.slice(0, MAX_MODES).forEach((x) => chips.append(mk(x.id, x.name)));
        body.replaceChildren(
          h('div', { class: 'pw-head' },
            h('h2', { class: 'pw-title', text: t('modes.title') }),
            h('button', { type: 'button', class: 'pw-icon', 'aria-label': t('modes.edit'), title: t('modes.edit'), onclick: openModesManager }, icon('edit'))),
          chips,
        );
      },
    });

    // Horario automático: solo cambia al ENTRAR en una franja (o al terminarla), así el usuario puede forzar otro modo sin que se lo pisen
    const toMin = (s) => { const p = String(s || '').split(':'); return (+p[0] || 0) * 60 + (+p[1] || 0); };
    function scheduledNow() {
      const now = new Date();
      const dow = now.getDay();
      const min = now.getHours() * 60 + now.getMinutes();
      for (const x of modesCfg().list) {
        const s = x.schedule;
        if (!s || !Array.isArray(s.days)) continue;
        const f = toMin(s.from);
        const to = toMin(s.to);
        const inSlot = f < to
          ? s.days.includes(dow) && min >= f && min < to
          : (s.days.includes(dow) && min >= f) || (s.days.includes((dow + 6) % 7) && min < to); // franja que cruza la medianoche
        if (inSlot) return x.id;
      }
      return null;
    }
    function tickSchedule() {
      if (!panelCfg().widgets.modes) return;
      const id = scheduledNow();
      if (id === lastSched) return;
      const prev = lastSched;
      lastSched = id;
      const cur = modesCfg().activeId || '';
      if (id && cur !== id) { setActiveMode(id); refreshWidget('modes'); }
      else if (!id && prev && cur === prev) { setActiveMode(''); refreshWidget('modes'); }
    }
    function startTimer() {
      if (timer) return;
      timer = setInterval(() => { tickSchedule(); if (!document.hidden) refreshWidget('events'); }, 60000);
      tickSchedule();
    }

    function openModesManager() {
      const m = modesCfg();
      const draft = m.list.map((x) => ({ ...x, sections: Array.isArray(x.sections) ? [...x.sections] : null, groups: Array.isArray(x.groups) ? [...x.groups] : null, pinned: Array.isArray(x.pinned) ? [...x.pinned] : null, schedule: x.schedule ? { ...x.schedule, days: [...x.schedule.days] } : null }));
      let sel = draft.length ? 0 : -1;
      const sections = getSections();
      const groups = state.groups || [];
      const pins = (state.pinned || []).filter((p) => p.id);
      const dayNames = [0, 1, 2, 3, 4, 5, 6].map((i) => new Date(2023, 0, 1 + i).toLocaleDateString(dateLocale(), { weekday: 'short' }));

      showModal(t('modes.edit'), '<div id="mmRoot" class="mm-root"></div>',
        `<button type="button" class="ghost-btn" id="mmCancel">${escapeHtml(t('common.cancel'))}</button><button type="button" class="primary-btn" id="mmSave">${escapeHtml(t('common.save'))}</button>`);
      const root = document.getElementById('mmRoot');

      // Lista de elementos con casillas; «null» = todos (sin filtro)
      function checkList(label, items, mode, key, nameOf, idOf) {
        const all = !Array.isArray(mode[key]);
        const wrap = h('fieldset', { class: 'mm-fieldset' }, h('legend', { text: label }));
        const allCb = h('input', { type: 'checkbox', id: 'mm_' + key + '_all' });
        allCb.checked = all;
        allCb.addEventListener('change', () => { mode[key] = allCb.checked ? null : items.map(idOf); paint(); });
        wrap.append(h('label', { class: 'mm-check' }, allCb, h('span', { text: t('modes.allOf') })));
        if (!all) {
          items.forEach((it) => {
            const id = idOf(it);
            const cb = h('input', { type: 'checkbox' });
            cb.checked = mode[key].includes(id);
            cb.addEventListener('change', () => {
              const set = new Set(mode[key]);
              if (cb.checked) set.add(id); else set.delete(id);
              mode[key] = [...set];
            });
            wrap.append(h('label', { class: 'mm-check' }, cb, h('span', { text: nameOf(it) })));
          });
          if (!items.length) wrap.append(h('p', { class: 'muted', text: t('modes.nothing') }));
        }
        return wrap;
      }

      function paint() {
        const list = h('div', { class: 'mm-list', role: 'list' });
        draft.forEach((x, i) => {
          const row = h('div', { class: 'mm-row' + (i === sel ? ' is-sel' : ''), role: 'listitem' },
            h('button', { type: 'button', class: 'mm-pick', text: x.name || t('modes.newName', i + 1), 'aria-current': i === sel ? 'true' : null, onclick: () => { sel = i; paint(); } }),
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': t('modes.moveUp'), title: t('modes.moveUp'), disabled: i === 0 ? 'disabled' : null, onclick: () => { [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]]; if (sel === i) sel = i - 1; paint(); } }, icon('arrow_upward')),
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': t('modes.moveDown'), title: t('modes.moveDown'), disabled: i === draft.length - 1 ? 'disabled' : null, onclick: () => { [draft[i + 1], draft[i]] = [draft[i], draft[i + 1]]; if (sel === i) sel = i + 1; paint(); } }, icon('arrow_downward')),
            h('button', {
              type: 'button', class: 'mm-ic danger', 'aria-label': t('modes.delete'), title: t('modes.delete'),
              onclick: () => { if (!confirm(t('modes.deleteConfirm', x.name))) return; draft.splice(i, 1); sel = Math.min(sel, draft.length - 1); paint(); },
            }, icon('delete')));
          list.append(row);
        });
        const add = h('button', {
          type: 'button', class: 'ghost-btn', text: t('modes.new'), disabled: draft.length >= MAX_MODES ? 'disabled' : null, title: draft.length >= MAX_MODES ? t('modes.max') : null,
          onclick: () => { draft.push({ id: 'm' + uid(), name: t('modes.newName', draft.length + 1), sections: null, groups: null, pinned: null, search: '', schedule: null }); sel = draft.length - 1; paint(); },
        });
        const editor = h('div', { class: 'mm-editor' });
        const mode = draft[sel];
        if (!mode) editor.append(h('p', { class: 'muted', text: t('modes.empty') }));
        else {
          const name = h('input', { type: 'text', maxlength: '24', id: 'mmName', value: mode.name });
          name.addEventListener('input', () => { mode.name = name.value; const b = list.querySelectorAll('.mm-pick')[sel]; if (b) b.textContent = name.value || t('modes.newName', sel + 1); });
          const search = h('select', { id: 'mmSearch' },
            h('option', { value: '', text: t('modes.searchNone') }), h('option', { value: 'web', text: 'Web' }),
            h('option', { value: 'imagenes', text: t('search.images') }), h('option', { value: 'video', text: t('search.video') }));
          search.value = mode.search || '';
          search.addEventListener('change', () => { mode.search = search.value; });
          const schedOn = h('input', { type: 'checkbox', id: 'mmSchedOn' });
          schedOn.checked = !!mode.schedule;
          schedOn.addEventListener('change', () => { mode.schedule = schedOn.checked ? { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' } : null; paint(); });
          editor.append(
            h('label', { class: 'mm-field' }, h('span', { text: t('modes.name') }), name),
            checkList(t('modes.sections'), sections, mode, 'sections', (s) => s.name || s.id, (s) => s.id),
            checkList(t('modes.groups'), groups, mode, 'groups', (g) => g.name || g.id, (g) => g.id),
            checkList(t('modes.pinned'), pins, mode, 'pinned', (p) => p.name || p.url, (p) => p.id),
            h('label', { class: 'mm-field' }, h('span', { text: t('modes.search') }), search),
            h('label', { class: 'mm-check' }, schedOn, h('span', { text: t('modes.schedule') })),
          );
          if (mode.schedule) {
            const s = mode.schedule;
            const days = h('div', { class: 'mm-days', role: 'group', 'aria-label': t('modes.days') });
            dayNames.forEach((nm, d) => {
              const on = s.days.includes(d);
              days.append(h('button', {
                type: 'button', class: 'mm-day' + (on ? ' is-on' : ''), 'aria-pressed': on ? 'true' : 'false', text: nm,
                onclick: () => { s.days = on ? s.days.filter((x) => x !== d) : [...s.days, d].sort(); paint(); },
              }));
            });
            const from = h('input', { type: 'time', value: s.from });
            const to = h('input', { type: 'time', value: s.to });
            from.addEventListener('change', () => { s.from = from.value || s.from; });
            to.addEventListener('change', () => { s.to = to.value || s.to; });
            editor.append(days, h('div', { class: 'mm-times' }, h('label', { class: 'mm-field' }, h('span', { text: t('modes.from') }), from), h('label', { class: 'mm-field' }, h('span', { text: t('modes.to') }), to)));
          }
        }
        root.replaceChildren(h('div', { class: 'mm-side' }, list, add), editor);
      }
      paint();

      document.getElementById('mmCancel').onclick = () => hideModal();
      document.getElementById('mmSave').onclick = () => {
        const clean = draft.map((x) => ({ ...x, name: (x.name || '').trim().slice(0, 24) || t('modes.newName', 1) }));
        const prev = modesCfg();
        const activeId = clean.some((x) => x.id === prev.activeId) ? prev.activeId : '';
        state.config.modes = { activeId, list: clean };
        saveConfig();
        lastSched = undefined;
        hideModal();
        toast(t('modes.saved'));
        applyModes();
        refreshWidget('modes');
        tickSchedule();
      };
    }

    /* ------------------------------ widget: Noticias ------------------------------ */

    register('news', {
      mount(body) {
        body.replaceChildren(h('section', { id: 'newsStrip', class: 'news-strip is-panel', 'aria-label': t('nav.news') }));
        // buildWidget() monta el widget con el panel todavía fuera del documento y news.js busca #newsStrip con
        // getElementById: sin esperar a que esté conectado no lo encontraba y las noticias nunca se cargaban.
        let tries = 0;
        const go = () => {
          const el = document.getElementById('newsStrip');
          if (el && body.contains(el)) renderNewsStrip();
          else if (tries++ < 40) requestAnimationFrame(go);
        };
        go();
      },
    });

    /* ------------------------------ widget: Notas y tareas ------------------------------ */

    register('notes', {
      mount(body) {
        body.replaceChildren(h('div', { class: 'pw-state' }, h('p', { text: t('news.loading') })));
        return ensureNotes().then((m) => m.mountWidget(body));
      },
    });

    /* ------------------------------ widget: Eventos y recordatorios ------------------------------ */

    const dayDiff = (ts) => { const a = new Date(); a.setHours(0, 0, 0, 0); const b = new Date(ts); b.setHours(0, 0, 0, 0); return Math.round(((b as any) - (a as any)) / 864e5); };
    const hhmm = (ts) => new Date(ts).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
    function chipLabel(ts, withTime) {
      const d = dayDiff(ts);
      if (d < 0) return t('events.overdue');
      if (d === 0) return t('events.today') + (withTime ? ' ' + hhmm(ts) : '');
      if (d === 1) return t('events.tomorrow') + (withTime ? ' ' + hhmm(ts) : '');
      return new Date(ts).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
    }
    function remainingText(at) {
      const diff = at - Date.now();
      if (diff <= 0) return t('cd.expired');
      if (diff >= 864e5) { const d = Math.floor(diff / 864e5); return t('events.remaining', d === 1 ? t('events.oneDay') : t('events.nDays', d)); }
      return t('events.remaining', t('events.nHours', Math.max(1, Math.ceil(diff / 36e5))));
    }
    const dateAt = (iso, hh, mm) => { const p = iso.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], hh || 0, mm || 0, 0, 0).getTime(); };

    function ensureEngines() {
      const jobs = [];
      if (!window.LPClock) jobs.push(lazyScript('tools/clock-engine').catch(() => {}));
      if (!window.LPPlannerEngine) jobs.push(lazyScript('tools/planner-engine').catch(() => {}));
      return Promise.all(jobs);
    }

    // Reúne alarmas, recordatorios, tareas con fecha, planificador y cuentas atrás de los próximos 14 días (reutiliza los motores existentes)
    async function collectEvents() {
      await ensureEngines();
      const now = Date.now();
      const end = now + HORIZON_DAYS * 864e5;
      const out = [];
      const Clock = window.LPClock;
      if (Clock && Array.isArray(state.config.alarms)) {
        state.config.alarms.forEach((a) => {
          if (!a || a.enabled === false) return;
          // Una entrada por alarma (su próxima ocurrencia): una alarma diaria no debe ocupar todos los huecos
          const n = Clock.nextOccurrence(a, now);
          if (n == null || n > end) return;
          out.push({ kind: a.kind === 'reminder' ? 'reminder' : 'alarm', at: n, withTime: true, title: a.label || t(a.kind === 'reminder' ? 'events.reminder' : 'events.alarm'), go: () => switchView('clock') });
        });
      }
      (state.tasks || []).forEach((x) => {
        if (x.done || !x.due) return;
        const at = dateAt(x.due, 23, 59);
        if (at > end) return;
        out.push({ kind: 'task', at: Math.max(at, now - 1), overdue: at < now, withTime: false, title: x.title, go: () => ensureNotes().then((m) => m.openModal({ tab: 'tasks', taskId: x.id })) });
      });
      (state.countdowns || []).forEach((c) => {
        if (c.archived || c.at > end || c.at < now - 864e5) return;
        out.push({ kind: 'countdown', at: c.at, withTime: true, title: (c.emoji ? c.emoji + ' ' : '') + c.title, sub: remainingText(c.at), go: openCountdowns });
      });
      const E = window.LPPlannerEngine;
      if (E) {
        try {
          const p = E.sanitize(await api.get('planner'));
          const pad = (n) => String(n).padStart(2, '0');
          const seenBlocks = new Set();
          for (let i = 0; i < HORIZON_DAYS; i++) {
            const d = new Date(); d.setDate(d.getDate() + i);
            const day = E.resolveDay(p, d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()));
            (day.blocks || []).forEach((b) => {
              if (b.type === 'break' || !(b.remind && b.remind.length)) return; // del planificador solo lo que tiene recordatorio
              const key = (b.title || '') + '|' + b.start;
              if (seenBlocks.has(key)) return; // una entrada por bloque repetido (su próxima ocurrencia)
              const [hh, mm] = String(b.start).split(':').map(Number);
              const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0).getTime();
              if (at <= now || at > end) return;
              seenBlocks.add(key);
              out.push({ kind: 'planner', at, withTime: true, title: b.title || t('events.reminder'), go: () => switchView('clock') });
            });
          }
        } catch (_) { /* el planificador es opcional */ }
      }
      return out.sort((x, y) => x.at - y.at).slice(0, 5);
    }

    register('events', {
      async mount(body) {
        const token = ++eventsToken;
        const head = h('div', { class: 'pw-head' },
          h('h2', { class: 'pw-title', text: t('events.title') }),
          h('button', { type: 'button', class: 'pw-icon', 'aria-label': t('events.add'), title: t('events.add'), 'aria-haspopup': 'menu', onclick: (e) => openAddMenu(e.currentTarget) }, icon('add')));
        if (!body.querySelector('.ev-list')) body.replaceChildren(head, h('p', { class: 'pw-sub', text: t('events.sub') }), h('div', { class: 'pw-state' }, h('p', { text: t('news.loading') })));
        let rows;
        try { rows = await collectEvents(); } catch (e) { console.error(e); if (token === eventsToken) body.replaceChildren(head, errorBox(() => mountWidget('events', body))); return; }
        if (token !== eventsToken) return; // llegó una carga más reciente
        const list = h('ul', { class: 'ev-list' });
        const cols = h('div', { class: 'ev-cols', 'aria-hidden': 'true' }, h('span', { text: t('events.date') }), h('span', { text: t('events.name') }));
        rows.forEach((r) => {
          const chip = h('span', { class: 'ev-chip' + (r.overdue ? ' is-late' : ''), text: chipLabel(r.at, r.withTime) });
          const name = h('span', { class: 'ev-name' }, h('span', { class: 'ev-t', text: r.title }), r.sub ? h('span', { class: 'ev-sub', text: r.sub }) : null);
          list.append(h('li', null, h('button', { type: 'button', class: 'ev-row ev-' + r.kind, onclick: () => r.go && r.go() }, chip, name)));
        });
        // replaceChildren() convierte null en el texto «null»: solo se pasan nodos reales
        body.replaceChildren(...[head, h('p', { class: 'pw-sub', text: t('events.sub') }), rows.length ? cols : null, rows.length ? list : h('p', { class: 'pw-empty', text: t('events.empty') }),
          h('button', { type: 'button', class: 'pw-link', onclick: openCountdowns, text: t('cd.title') })].filter(Boolean));
      },
    });

    function openAddMenu(btn) {
      const old = document.getElementById('evMenu');
      if (old) { old.remove(); return; }
      const menu = h('div', { class: 'pm-menu', id: 'evMenu', role: 'menu' });
      const close = () => { menu.remove(); document.removeEventListener('mousedown', outside, true); };
      const outside = (e) => { if (!menu.contains(e.target) && e.target !== btn) close(); };
      [['event_note', t('events.addEvent'), () => openEventForm()], ['check_circle', t('events.addTask'), () => openTaskForm()], ['hourglass_top', t('events.addCountdown'), () => openCountdownForm()]].forEach(([ic, label, fn]) => {
        menu.append(h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); fn(); } }, icon(ic), h('span', { text: label })));
      });
      menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); btn.focus(); } });
      btn.parentElement.append(menu);
      document.addEventListener('mousedown', outside, true);
      const first = menu.querySelector('button');
      if (first) first.focus();
    }

    const field = (label, control) => h('label', { class: 'mm-field' }, h('span', { text: label }), control);
    const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    function formModal(title, bodyEls, onSave) {
      showModal(title, '<div id="evForm" class="ev-form"></div>',
        `<button type="button" class="ghost-btn" id="evCancel">${escapeHtml(t('common.cancel'))}</button><button type="button" class="primary-btn" id="mSave">${escapeHtml(t('common.save'))}</button>`);
      document.getElementById('evForm').append(...bodyEls);
      document.getElementById('evCancel').onclick = () => hideModal();
      document.getElementById('mSave').onclick = () => { if (onSave() !== false) hideModal(); };
      const first = document.querySelector('#evForm input');
      if (first) first.focus();
    }

    // «Evento» = recordatorio con fecha en el reloj (config.alarms), que el reloj ya sabe avisar
    function openEventForm() {
      const title = h('input', { type: 'text', maxlength: '60' });
      const date = h('input', { type: 'date', value: today() });
      const time = h('input', { type: 'time', value: '09:00' });
      formModal(t('events.addEvent'), [field(t('events.f.title'), title), field(t('events.f.date'), date), field(t('events.f.time'), time)], () => {
        if (!title.value.trim() || !date.value || !time.value) { toast(t('events.f.required'), 'error'); return false; }
        const list = Array.isArray(state.config.alarms) ? state.config.alarms.slice() : [];
        if (list.length >= 50) { toast(t('events.f.maxAlarms'), 'error'); return false; }
        const raw = { id: 'a' + uid(), time: time.value, label: title.value.trim(), date: date.value, days: [], kind: 'reminder', enabled: true, armedAt: Date.now() };
        const al = window.LPClock ? window.LPClock.sanitizeAlarm(raw) : raw;
        list.push(al);
        state.config.alarms = list;
        saveConfig();
        if (window.LPTools) window.LPTools.setAlarms(list);
        toast(t('events.created'));
        refreshWidget('events');
      });
    }

    function openTaskForm() {
      const title = h('input', { type: 'text', maxlength: '200' });
      const due = h('input', { type: 'date' });
      const prio = h('select', null, h('option', { value: 'normal', text: t('events.f.priorityNormal') }), h('option', { value: 'high', text: t('events.f.priorityHigh') }));
      formModal(t('events.addTask'), [field(t('events.f.title'), title), field(t('events.f.due'), due), field(t('events.f.priority'), prio)], () => {
        if (!title.value.trim()) { toast(t('events.f.required'), 'error'); return false; }
        if ((state.tasks || []).length >= 500) { toast(t('tasks.max'), 'error'); return false; }
        const order = (state.tasks || []).reduce((m, x) => Math.max(m, x.order || 0), 0) + 1;
        state.tasks = [...(state.tasks || []), { id: 't' + uid(), title: title.value.trim(), done: false, due: due.value || '', priority: prio.value, order, doneAt: 0 }];
        scheduleSave({ key: 'tasks', data: state.tasks });
        toast(t('events.created'));
        refreshWidget('events');
        if (notesMod) notesMod.refresh();
      });
    }

    function openCountdownForm(existing?) {
      const title = h('input', { type: 'text', maxlength: '80', value: existing ? existing.title : '' });
      const emoji = h('input', { type: 'text', maxlength: '4', value: existing ? existing.emoji : '', placeholder: '🎉' });
      const d = new Date(Date.now() + 7 * 864e5);
      const pad = (n) => String(n).padStart(2, '0');
      const local = (ts) => { const x = new Date(ts); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) + 'T' + pad(x.getHours()) + ':' + pad(x.getMinutes()); };
      const at = h('input', { type: 'datetime-local', value: local(existing ? existing.at : d.setHours(9, 0, 0, 0)) });
      formModal(t('events.addCountdown'), [field(t('events.f.title'), title), field(t('events.f.emoji'), emoji), field(t('events.f.at'), at)], () => {
        const ms = new Date(at.value).getTime();
        if (!title.value.trim() || !Number.isFinite(ms)) { toast(t('events.f.required'), 'error'); return false; }
        const list = (state.countdowns || []).slice();
        if (!existing && list.length >= 30) { toast(t('cd.max'), 'error'); return false; }
        if (existing) { const i = list.findIndex((c) => c.id === existing.id); if (i >= 0) list[i] = { ...list[i], title: title.value.trim(), emoji: emoji.value.trim(), at: ms }; }
        else list.push({ id: 'c' + uid(), title: title.value.trim(), at: ms, emoji: emoji.value.trim(), archived: false });
        state.countdowns = list;
        scheduleSave({ key: 'countdowns', data: state.countdowns });
        toast(t('events.created'));
        refreshWidget('events');
        if (document.getElementById('cdRoot')) openCountdowns();
      });
    }

    // Gestión de cuentas atrás: lista, crear, editar, archivar y borrar (las caducadas se marcan y se pueden archivar)
    function openCountdowns() {
      showModal(t('cd.title'), '<div id="cdRoot" class="cd-root"></div>',
        `<button type="button" class="ghost-btn" id="cdClose">${escapeHtml(t('common.close'))}</button>`);
      const root = document.getElementById('cdRoot');
      let showArchived = false;
      const save = () => { scheduleSave({ key: 'countdowns', data: state.countdowns }); refreshWidget('events'); };
      function paint() {
        const all = (state.countdowns || []).slice().sort((a, b) => a.at - b.at);
        const items = all.filter((c) => showArchived || !c.archived);
        const list = h('ul', { class: 'cd-list' });
        items.forEach((c) => {
          const expired = c.at <= Date.now();
          list.append(h('li', { class: 'cd-item' + (c.archived ? ' is-archived' : '') },
            h('span', { class: 'cd-emoji', 'aria-hidden': 'true', text: c.emoji || '⏳' }),
            h('span', { class: 'cd-main' }, h('span', { class: 'cd-t', text: c.title }),
              h('span', { class: 'cd-s' + (expired ? ' is-late' : ''), text: new Date(c.at).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) + ' · ' + remainingText(c.at) })),
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': t('common.edit'), title: t('common.edit'), onclick: () => openCountdownForm(c) }, icon('edit')),
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': c.archived ? t('cd.unarchive') : t('cd.archive'), title: c.archived ? t('cd.unarchive') : t('cd.archive'), onclick: () => { c.archived = !c.archived; save(); paint(); } }, icon(c.archived ? 'unarchive' : 'archive')),
            h('button', {
              type: 'button', class: 'mm-ic danger', 'aria-label': t('common.delete'), title: t('common.delete'),
              onclick: () => { const i = state.countdowns.indexOf(c); state.countdowns.splice(i, 1); save(); paint(); },
            }, icon('delete'))));
        });
        const arch = h('input', { type: 'checkbox' });
        arch.checked = showArchived;
        arch.addEventListener('change', () => { showArchived = arch.checked; paint(); });
        root.replaceChildren(
          h('div', { class: 'cd-bar' },
            h('button', { type: 'button', class: 'primary-btn', onclick: () => openCountdownForm(), text: t('cd.new') }),
            h('label', { class: 'mm-check' }, arch, h('span', { text: t('cd.showArchived') }))),
          items.length ? list : h('p', { class: 'muted', text: t('cd.empty') }));
      }
      paint();
      document.getElementById('cdClose').onclick = () => hideModal();
    }

    return { render, destroy, syncVisibility, refreshWidget, register };
  };
})();
