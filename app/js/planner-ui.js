/**
 * Launchpad — Interfaz del planificador (Organización › Inicio).
 * Izquierda (1/3): detalle del día. Derecha (2/3): calendario del mes.
 * Lápiz = modo configuración. Se eligen las casillas que se quieran (clic, Ctrl+clic, Mayús+clic o «selección múltiple»),
 * se edita UNA vez el horario y se aplica a todas:
 *   · Patrón: se repite para siempre (cada semana o cada quincena de 2 semanas).
 *   · Excepción: solo esos días concretos (vacaciones, boda, día libre…).
 * Depende de LPPlannerEngine. host = { t(clave,...args), lang(), toast(msg,tipo), save(data) → Promise, onChange(data) }
 */
(function () {
  'use strict';
  const E = window.LPPlannerEngine;
  if (!E) return;

  const REMIND_OPTS = [-1, 0, 5, 10, 15, 30, 60];

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'value') el.value = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) { if (kid == null || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const icon = (name) => h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: name });
  const clone = (blocks) => (blocks || []).map((b) => Object.assign({}, b, { id: E.uid(), remind: (b.remind || []).slice() }));

  function create(host) {
    const t = (k, ...a) => host.t('planner.' + k, ...a);
    const loc = () => (host.lang() === 'en' ? 'en-GB' : 'es-ES');
    let data = E.defaultPlanner();
    const today = E.todayIso();
    const tp = E.parts(today);
    // sel: casillas elegidas (Set de fechas ISO); last: última pulsada (referencia para rangos y vista del día)
    const ui = { y: tp.y, m: tp.m, last: today, sel: new Set([today]), edit: false, target: 'pattern', multi: false, form: null, draft: null, ready: false };
    const root = h('div', { class: 'pl' });
    let saveTimer = 0;

    const fmtDate = (s, o) => new Date(Date.parse(s + 'T00:00:00Z')).toLocaleDateString(loc(), Object.assign({ timeZone: 'UTC' }, o));
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const wdShort = (i) => (host.lang() === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['L', 'M', 'X', 'J', 'V', 'S', 'D'])[i];
    const wdLong = (i) => fmtDate(E.addDays('2024-01-01', i), { weekday: 'long' });
    const wdMid = (i) => cap(fmtDate(E.addDays('2024-01-01', i), { weekday: 'short' }).replace('.', ''));
    const sortedSel = () => [...ui.sel].sort();

    /* ---------- datos ---------- */
    function commit() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        host.save(data).catch((e) => host.toast(t('saveError') + ' ' + ((e && e.message) || ''), 'error'));
      }, 400);
      if (host.onChange) host.onChange(data);
      render();
    }
    function setData(d) { data = E.sanitize(d); ui.ready = true; loadDraft(); render(); if (host.onChange) host.onChange(data); }

    /* ---------- borrador del horario de la selección ---------- */
    function loadDraft() {
      const first = sortedSel()[0] || ui.last;
      if (ui.target === 'pattern') {
        const m = data.base.mode; const list = (data.base[m] || {})[E.patternKey(data, m, first)] || [];
        ui.draft = { blocks: clone(list), label: '', off: false };
      } else {
        const r = E.resolveDay(data, first);
        const ex = r.exception && r.source === 'day' ? r.exception : null;
        ui.draft = ex ? { blocks: clone(ex.blocks), label: ex.label || '', off: !!ex.off } : { blocks: clone(r.blocks), label: '', off: false };
      }
      ui.form = null;
    }
    // claves del patrón que tocan las casillas elegidas
    const patternKeys = () => [...new Set(sortedSel().map((s) => E.patternKey(data, data.base.mode, s)))];

    function selectOnly(s) { ui.sel = new Set([s]); ui.last = s; }
    function onCellClick(s, ev) {
      if (!ui.edit) { selectOnly(s); ui.form = null; render(); return; }
      if (ev.shiftKey && ui.last) {
        const a = E.toDays(ui.last); const b = E.toDays(s);
        const set = (ev.ctrlKey || ev.metaKey) ? new Set(ui.sel) : new Set();
        for (let d = Math.min(a, b); d <= Math.max(a, b); d++) set.add(E.fromDays(d));
        ui.sel = set;
      } else if (ev.ctrlKey || ev.metaKey || ui.multi) {
        if (ui.sel.has(s) && ui.sel.size > 1) ui.sel.delete(s); else ui.sel.add(s);
        ui.last = s;
      } else selectOnly(s);
      loadDraft(); render();
    }

    /* ---------- calendario ---------- */
    function renderCalendar() {
      const grid = E.monthGrid(ui.y, ui.m);
      const first = E.iso(ui.y, ui.m, 1); const last = E.iso(ui.y, ui.m, E.daysInMonth(ui.y, ui.m));
      const keys = ui.edit && ui.target === 'pattern' ? new Set(patternKeys()) : null;
      const title = ui.edit ? (ui.target === 'pattern' ? cap(t('scope.' + data.base.mode)) : t('exceptions')) : cap(fmtDate(first, { month: 'long', year: 'numeric' }));
      const move = (n) => { let m = ui.m + n; let y = ui.y; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } ui.m = m; ui.y = y; render(); };
      const head = h('div', { class: 'pl-cal-head' },
        h('button', { type: 'button', class: 'pl-nav', 'aria-label': t('prevMonth'), onclick: () => move(-1) }, icon('chevron_left')),
        h('div', { class: 'pl-cal-title', 'aria-live': 'polite' }, title, ui.edit ? h('small', { text: cap(fmtDate(first, { month: 'long', year: 'numeric' })) }) : null),
        h('button', { type: 'button', class: 'pl-nav', 'aria-label': t('nextMonth'), onclick: () => move(1) }, icon('chevron_right')));
      const dow = h('div', { class: 'pl-dow', role: 'row' }, [0, 1, 2, 3, 4, 5, 6].map((i) => h('div', { role: 'columnheader', 'aria-label': wdLong(i), text: wdShort(i) })));
      const cells = [];
      grid.forEach((week) => week.forEach((s) => {
        const inMonth = s >= first && s <= last;
        const r = E.resolveDay(data, s);
        const label = r.exception ? (r.label || (r.off ? t('free') : '')) : '';
        const cls = ['pl-day'];
        if (!inMonth) cls.push('out');
        if (s === today) cls.push('today');
        const picked = ui.sel.has(s);
        if (picked) cls.push('sel');
        if (keys && !picked && keys.has(E.patternKey(data, data.base.mode, s))) cls.push('hl');
        if (r.exception) cls.push('ex');
        if (r.off) cls.push('off');
        cells.push(h('button', { type: 'button', class: cls.join(' '), 'aria-pressed': picked ? 'true' : 'false', 'aria-label': fmtDate(s, { weekday: 'long', day: 'numeric', month: 'long' }) + (label ? ', ' + label : ''),
          onclick: (ev) => onCellClick(s, ev) },
        h('span', { class: 'pl-num', text: String(E.parts(s).d) }),
        label ? h('span', { class: 'pl-tag', text: label }) : (!ui.edit && r.blocks.length ? h('span', { class: 'pl-dot', 'aria-hidden': 'true' }) : null)));
      }));
      return h('section', { class: 'pl-cal', 'aria-label': t('calendar') }, head, dow, h('div', { class: 'pl-grid', role: 'grid' }, cells));
    }

    /* ---------- bloques ---------- */
    function blockRow(b, editable) {
      const isBreak = b.type === 'break';
      const rem = (b.remind || []).length ? h('span', { class: 'pl-bell', title: t('remindAt', (b.remind || []).map((m) => (m === 0 ? t('atStart') : m + "'")).join(', ')) }, icon('notifications')) : null;
      const row = isBreak
        ? h('div', { class: 'pl-row pl-break' }, h('b', { text: (b.minutes || 0) + "'" }), h('span', { text: b.title || t('break') }), rem)
        : h('div', { class: 'pl-row pl-action' }, h('div', { class: 'pl-time' }, h('span', { text: b.start }), h('span', { text: b.end })), h('div', { class: 'pl-what', text: b.title || t('untitled') }), rem);
      if (!editable) return row;
      row.classList.add('editable');
      row.tabIndex = 0; row.setAttribute('role', 'button'); row.setAttribute('aria-label', t('editBlock'));
      const open = () => { ui.form = { id: b.id, draft: Object.assign({}, b, { remind: (b.remind || []).slice() }) }; render(); };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      return row;
    }

    function blockForm() {
      const f = ui.form; const d = f.draft;
      const isBreak = d.type === 'break';
      const timeIn = (val, on) => h('input', { type: 'time', class: 'pl-input', value: val, onchange: (e) => on(e.target.value) });
      const typeSeg = h('div', { class: 'pl-seg', role: 'group', 'aria-label': t('blockType') },
        ['action', 'break'].map((ty) => h('button', { type: 'button', 'aria-pressed': d.type === ty ? 'true' : 'false', onclick: () => { d.type = ty; if (ty === 'break') d.minutes = d.minutes || 15; render(); }, text: t(ty === 'action' ? 'action' : 'break') })));
      const remSel = h('select', { class: 'pl-input', 'aria-label': t('remind'), onchange: (e) => { const v = +e.target.value; d.remind = v < 0 ? [] : [v]; } },
        REMIND_OPTS.map((m) => h('option', { value: String(m), selected: (m < 0 ? !(d.remind || []).length : (d.remind || [])[0] === m) }, m < 0 ? t('noRemind') : m === 0 ? t('atStart') : t('minBefore', m))));
      const title = h('input', { type: 'text', class: 'pl-input', maxlength: '120', value: d.title || '', placeholder: isBreak ? t('break') : t('actionPh'), 'aria-label': t('what'), oninput: (e) => { d.title = e.target.value; } });
      const save = () => {
        if (!isBreak && E.toMin(d.end || '') <= E.toMin(d.start)) { host.toast(t('endAfterStart'), 'error'); return; }
        if (!isBreak && !(d.title || '').trim()) { host.toast(t('titleRequired'), 'error'); return; }
        const nb = E.cleanBlock(Object.assign({}, d, { id: f.id || E.uid() }));
        const list = ui.draft.blocks; const i = list.findIndex((x) => x.id === nb.id);
        if (i >= 0) list[i] = nb; else list.push(nb);
        ui.form = null; render();
      };
      const del = f.id ? h('button', { type: 'button', class: 'pl-btn danger', onclick: () => { ui.draft.blocks = ui.draft.blocks.filter((x) => x.id !== f.id); ui.form = null; render(); }, text: t('delete') }) : null;
      return h('form', { class: 'pl-form', onsubmit: (e) => { e.preventDefault(); save(); } },
        typeSeg,
        h('label', {}, h('span', { text: t('from') }), timeIn(d.start || '09:00', (v) => { d.start = v; })),
        isBreak
          ? h('label', {}, h('span', { text: t('minutes') }), h('input', { type: 'number', class: 'pl-input', min: '1', max: '600', value: String(d.minutes || 15), oninput: (e) => { d.minutes = +e.target.value; } }))
          : h('label', {}, h('span', { text: t('to') }), timeIn(d.end || '10:00', (v) => { d.end = v; })),
        h('label', {}, h('span', { text: t('what') }), title),
        h('label', {}, h('span', { text: t('remind') }), remSel),
        h('div', { class: 'pl-form-actions' }, del, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'pl-btn', onclick: () => { ui.form = null; render(); }, text: t('cancel') }), h('button', { type: 'submit', class: 'pl-btn primary', text: t('save') })));
    }

    function addButton() {
      return h('button', { type: 'button', class: 'pl-add', 'aria-label': t('addBlock'), title: t('addBlock'), onclick: () => {
        const list = ui.draft.blocks; const lastEnd = list.length ? Math.max(...list.map(E.blockEndMin)) : 9 * 60;
        const s = Math.min(1380, lastEnd);
        ui.form = { id: null, draft: { type: 'action', start: E.fmtMin(s), end: E.fmtMin(Math.min(1439, s + 60)), title: '', remind: [] } };
        render();
      } }, icon('add'));
    }

    /* ---------- aplicar el borrador a todas las casillas elegidas ---------- */
    function applyDraft() {
      const dates = sortedSel(); const d = ui.draft;
      if (ui.target === 'pattern') {
        const m = data.base.mode; data.base[m] = data.base[m] || {};
        patternKeys().forEach((k) => { if (d.blocks.length) data.base[m][k] = clone(d.blocks); else delete data.base[m][k]; });
      } else {
        dates.forEach((s) => {
          data.exceptions = data.exceptions.filter((x) => !(x.scope === 'day' && x.key === s));
          data.exceptions.push({ id: E.uid(), scope: 'day', key: s, label: d.label.trim(), off: !!d.off, weekdays: [], blocks: d.off ? [] : clone(d.blocks) });
        });
      }
      data = E.sanitize(data);
      ui.form = null;
      host.toast(t('applied', dates.length));
      loadDraft(); commit();
    }
    function removeExceptions() {
      const dates = new Set(sortedSel());
      data.exceptions = data.exceptions.filter((x) => !(x.scope === 'day' && dates.has(x.key)));
      host.toast(t('exceptionsRemoved'));
      loadDraft(); commit();
    }

    /* ---------- panel izquierdo ---------- */
    const dayHeader = (s) => { const p = E.parts(s); return String(p.d).padStart(2, '0') + ' / ' + String(p.m).padStart(2, '0'); };

    function renderDayPanel() {
      const panel = h('aside', { class: 'pl-day-panel', 'aria-label': t('dayDetail') });
      const cols = h('div', { class: 'pl-cols' }, h('span', { text: t('hour') }), h('span', { text: t('action') }));
      if (!ui.edit) {
        const r = E.resolveDay(data, ui.last);
        panel.append(h('div', { class: 'pl-day-title' }, h('b', { text: dayHeader(ui.last) }), h('small', { text: cap(fmtDate(ui.last, { weekday: 'long' })) + (r.label ? ' · ' + r.label : '') })), cols);
        const body = h('div', { class: 'pl-rows' });
        if (r.off && !r.blocks.length) body.append(h('p', { class: 'pl-empty', text: r.label || t('free') }));
        else if (!r.blocks.length) body.append(h('p', { class: 'pl-empty', text: t('nothing') }));
        r.blocks.forEach((b) => body.append(blockRow(b, false)));
        panel.append(body);
        return panel;
      }
      const n = ui.sel.size; const dates = sortedSel();
      let who;
      if (ui.target === 'pattern') {
        const m = data.base.mode;
        if (m === 'week') who = t('repeatsWeek', patternKeys().map((k) => wdMid(+k - 1)).join(', '));
        else who = t('repeatsFortnight', patternKeys().map((k) => t('fortnightKey', Math.floor(+k / 7) + 1, wdMid(+k % 7))).join(', '));
      } else who = t('onlyThese');
      panel.append(h('div', { class: 'pl-day-title' }, h('b', { text: n === 1 ? dayHeader(dates[0]) : t('nSelected', n) }), h('small', { text: who })));
      if (ui.target === 'exception') {
        const label = h('input', { type: 'text', class: 'pl-input', maxlength: '40', value: ui.draft.label, placeholder: t('labelPh'), 'aria-label': t('label'), oninput: (e) => { ui.draft.label = e.target.value; } });
        const offBox = h('label', { class: 'pl-check' }, h('input', { type: 'checkbox', checked: !!ui.draft.off, onchange: (e) => { ui.draft.off = e.target.checked; render(); } }), h('span', { text: t('freeDay') }));
        panel.append(h('div', { class: 'pl-ex-meta' }, label, offBox));
      }
      const body = h('div', { class: 'pl-rows' });
      if (!(ui.target === 'exception' && ui.draft.off)) {
        panel.append(cols);
        E.sortBlocks(ui.draft.blocks).forEach((b) => body.append(blockRow(b, true)));
        if (ui.form) body.append(blockForm()); else body.append(addButton());
        panel.append(body);
      }
      const acts = h('div', { class: 'pl-apply' },
        h('button', { type: 'button', class: 'pl-btn primary', onclick: applyDraft }, icon('check'), n > 1 ? t('applyN', n) : t('apply')));
      if (ui.target === 'exception' && dates.some((s) => data.exceptions.some((x) => x.scope === 'day' && x.key === s))) {
        acts.append(h('button', { type: 'button', class: 'pl-btn danger', onclick: removeExceptions, text: t('removeExceptions') }));
      }
      panel.append(acts);
      return panel;
    }

    /* ---------- barra de configuración ---------- */
    function renderToolbar() {
      const seg = (opts, cur, on, aria) => h('div', { class: 'pl-seg', role: 'group', 'aria-label': aria }, opts.map(([v, label]) => h('button', { type: 'button', 'aria-pressed': v === cur ? 'true' : 'false', onclick: () => on(v), text: label })));
      const bar = h('div', { class: 'pl-toolbar' });
      bar.append(seg([['pattern', t('pattern')], ['exception', t('exception')]], ui.target, (v) => { ui.target = v; loadDraft(); render(); }, t('editWhat')));
      if (ui.target === 'pattern') {
        bar.append(seg(E.MODES.map((m) => [m, cap(t('scope.' + m))]), data.base.mode, (v) => { data.base.mode = v; loadDraft(); commit(); }, t('repeatEvery')));
        if (data.base.mode === 'fortnight') {
          bar.append(h('button', { type: 'button', class: 'pl-btn', title: t('anchorHint'), onclick: () => { data.anchor = E.mondayOf(ui.last); loadDraft(); commit(); host.toast(t('anchorSet', fmtDate(data.anchor, { day: 'numeric', month: 'long' }))); }, text: t('anchorBtn') }));
        }
      }
      bar.append(h('button', { type: 'button', class: 'pl-btn' + (ui.multi ? ' on' : ''), 'aria-pressed': ui.multi ? 'true' : 'false', onclick: () => { ui.multi = !ui.multi; render(); }, text: t('multi') }));
      bar.append(h('button', { type: 'button', class: 'pl-btn', onclick: () => { const r = E.rangeOf(data, 'week', ui.last); const set = new Set(ui.sel); for (let d = E.toDays(r.from); d <= E.toDays(r.to); d++) set.add(E.fromDays(d)); ui.sel = set; loadDraft(); render(); }, text: t('selectWeek') }));
      bar.append(h('button', { type: 'button', class: 'pl-btn', onclick: () => { selectOnly(ui.last); loadDraft(); render(); }, text: t('clearSel') }));
      bar.append(h('p', { class: 'pl-hint', text: t(ui.target === 'pattern' ? (data.base.mode === 'week' ? 'hint.week' : 'hint.fortnight') : 'hint.exception') }));
      return bar;
    }

    function renderNotify() {
      if (!('Notification' in window)) return null;
      if (Notification.permission === 'granted') return h('span', { class: 'pl-note ok' }, icon('notifications_active'), h('span', { text: t('notifOn') }));
      if (Notification.permission === 'denied') return h('span', { class: 'pl-note' }, icon('notifications_off'), h('span', { text: t('notifDenied') }));
      return h('button', { type: 'button', class: 'pl-btn', onclick: () => { Notification.requestPermission().then(() => render()).catch(() => {}); } }, icon('notifications'), t('notifAsk'));
    }

    // Aviso por correo cuando Launchpad no está abierto (lo envía el servidor; ver api/_notify.php)
    function renderEmailToggle() {
      const on = !!(data.notify && data.notify.email);
      return h('button', {
        type: 'button', class: 'pl-btn' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', title: t('emailHint'),
        onclick: () => { data.notify = Object.assign({}, data.notify, { email: !on }); host.toast(t(on ? 'emailOff' : 'emailOn')); commit(); },
      }, icon('mail'), t('emailToggle'));
    }

    function render() {
      root.replaceChildren();
      if (!ui.ready) { root.append(h('p', { class: 'pl-empty', text: t('loading') })); return; }
      if (!ui.draft) loadDraft();
      root.append(h('div', { class: 'pl-top' }, renderNotify(), renderEmailToggle(), ui.edit ? h('span', { class: 'pl-badge', text: t('editing') }) : null));
      if (ui.edit) root.append(renderToolbar());
      root.append(h('div', { class: 'pl-layout' + (ui.edit ? ' editing' : '') }, renderDayPanel(), renderCalendar()));
      if (ui.form) { const f = root.querySelector('.pl-form input[type="text"]'); if (f && !ui.form.focused) { ui.form.focused = true; f.focus(); } }
    }

    function setEdit(on) { ui.edit = !!on; ui.form = null; if (!on) { selectOnly(ui.last); } loadDraft(); render(); }

    return { el: root, setData, getData: () => data, render, setEdit, isEditing: () => ui.edit, toggleEdit: () => setEdit(!ui.edit) };
  }

  window.LPPlanner = { create };
})();
