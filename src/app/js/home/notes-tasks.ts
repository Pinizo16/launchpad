/**
 * Launchpad — Notas y tareas (widget del panel de Inicio + modal grande). Se carga bajo demanda desde panel.js.
 *   window.LPNotesFactory(ctx) → { mountWidget(body), openModal(opts), refresh() }
 *
 * Datos (state.notes / state.tasks, guardados con scheduleSave y saneados en el servidor):
 *   notes: { id, title, body, pinned, updatedAt }   máx. 200 notas, 20 000 caracteres; solo una destacada
 *   tasks: { id, title, done, due, priority, order, doneAt }   máx. 500
 * Seguridad: el texto del usuario se escribe siempre con textContent; los enlaces se detectan y pasan por safeHttpUrl.
 */
(function () {
  'use strict';

  window.LPNotesFactory = function (ctx) {
    const { dateLocale, escapeHtml, hideModal, onModalClose, safeHttpUrl, scheduleSave, showModal, state, t, toast, uid, onChange } = ctx;

    const MAX_NOTES = 200;
    const MAX_TASKS = 500;
    const NOTE_CHARS = 20000;
    const WIDGET_TASKS = 4;
    const SAVE_MS = 600;

    const ui = { widget: null, modalOpen: false, view: 'list', noteId: null, filter: 'pending', q: '', focusTask: null };
    const timers = { notes: 0, tasks: 0 };

    /* ------------------------------ utilidades ------------------------------ */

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
    const notes = () => (Array.isArray(state.notes) ? state.notes : (state.notes = []));
    const tasks = () => (Array.isArray(state.tasks) ? state.tasks : (state.tasks = []));

    // Guardado con debounce; se vacía al cerrar el modal y al salir de la página para no perder cambios
    function queueSave(key) {
      clearTimeout(timers[key]);
      timers[key] = setTimeout(() => flush(key), SAVE_MS);
    }
    function flush(key) {
      if (!timers[key]) return;
      clearTimeout(timers[key]);
      timers[key] = 0;
      scheduleSave({ key, data: key === 'notes' ? notes() : tasks() });
    }
    function flushAll() { flush('notes'); flush('tasks'); }
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });

    // Texto plano con enlaces detectados: nunca HTML
    function linkify(text) {
      const frag = document.createDocumentFragment();
      const re = /https?:\/\/[^\s<>"']+/g;
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        let url = m[0];
        const trail = (url.match(/[.,;:!?)\]]+$/) || [''])[0];
        if (trail) url = url.slice(0, -trail.length);
        frag.append(document.createTextNode(text.slice(last, m.index)));
        const safe = safeHttpUrl(url);
        if (safe) frag.append(h('a', { href: safe, target: '_blank', rel: 'noopener noreferrer', text: url }));
        else frag.append(document.createTextNode(url));
        last = m.index + url.length;
        re.lastIndex = last;
      }
      frag.append(document.createTextNode(text.slice(last)));
      return frag;
    }

    function undoToast(msg, onUndo) {
      const c = document.getElementById('toastContainer');
      if (!c) return;
      const el = h('div', { class: 'toast success nt-undo', role: 'status' }, h('span', { text: msg }));
      let timer = 0;
      const done = () => { clearTimeout(timer); el.remove(); };
      el.append(h('button', { type: 'button', class: 'nt-undo-btn', text: t('common.undo'), onclick: () => { done(); onUndo(); } }));
      c.append(el);
      timer = setTimeout(done, 7000);
    }

    const noteTitle = (n) => (n.title && n.title.trim()) || (n.body || '').split('\n').find((l) => l.trim()) || t('notes.untitled');
    const pinnedNote = () => notes().find((n) => n.pinned) || null;
    const pending = () => tasks().filter((x) => !x.done);
    function nextOrder() { return tasks().reduce((m, x) => Math.max(m, x.order || 0), 0) + 1; }
    function dueChip(x) {
      if (!x.due) return null;
      const p = x.due.split('-').map(Number);
      const d = new Date(p[0], p[1] - 1, p[2]);
      const now = new Date(); now.setHours(0, 0, 0, 0);
      const diff = Math.round(((d as any) - (now as any)) / 864e5);
      const label = diff === 0 ? t('events.today') : diff === 1 ? t('events.tomorrow') : d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
      return h('span', { class: 'nt-due' + (diff < 0 ? ' is-late' : ''), text: diff < 0 ? t('events.overdue') : label });
    }

    /* ------------------------------ operaciones ------------------------------ */

    function addTask(title, extra?) {
      const text = String(title || '').trim();
      if (!text) return null;
      if (tasks().length >= MAX_TASKS) { toast(t('tasks.max'), 'error'); return null; }
      const task = { id: 't' + uid(), title: text.slice(0, 200), done: false, due: '', priority: 'normal', order: nextOrder(), doneAt: 0, ...(extra || {}) };
      state.tasks = [...tasks(), task];
      queueSave('tasks');
      changed();
      return task;
    }
    function setDone(task, done, withUndo) {
      task.done = done;
      task.doneAt = done ? Date.now() : 0;
      queueSave('tasks');
      changed();
      if (done && withUndo) undoToast(t('tasks.completed'), () => { task.done = false; task.doneAt = 0; queueSave('tasks'); changed(); });
    }
    function removeTask(task) {
      const i = tasks().indexOf(task);
      if (i < 0) return;
      tasks().splice(i, 1);
      queueSave('tasks');
      changed();
      undoToast(t('tasks.deleted'), () => { tasks().splice(Math.min(i, tasks().length), 0, task); queueSave('tasks'); changed(); });
    }
    function moveTask(task, dir) {
      const list = pending().sort((a, b) => (a.order || 0) - (b.order || 0));
      const i = list.indexOf(task);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      list.forEach((x, k) => { x.order = k + 1; }); // orden compacto y estable antes de intercambiar
      const a = list[i].order;
      list[i].order = list[j].order;
      list[j].order = a;
      queueSave('tasks');
      changed();
    }
    function createNote(pin) {
      if (notes().length >= MAX_NOTES) { toast(t('notes.max'), 'error'); return null; }
      const n = { id: 'n' + uid(), title: '', body: '', pinned: false, updatedAt: Date.now() };
      state.notes = [n, ...notes()];
      if (pin) setPinned(n, true);
      queueSave('notes');
      return n;
    }
    function setPinned(note, on) {
      notes().forEach((x) => { x.pinned = false; });
      note.pinned = !!on;
      note.updatedAt = Date.now();
      queueSave('notes');
    }
    function removeNote(note) {
      const i = notes().indexOf(note);
      if (i < 0) return;
      notes().splice(i, 1);
      queueSave('notes');
      changed();
      undoToast(t('notes.deleted'), () => { notes().splice(Math.min(i, notes().length), 0, note); queueSave('notes'); changed(); });
    }

    // Tras cualquier cambio: se repinta el widget y, si está abierto, el modal; y se avisa al widget de Eventos
    function changed() {
      paintWidget();
      if (ui.modalOpen) paintModal();
      if (onChange) onChange();
    }
    function refresh() { paintWidget(); if (ui.modalOpen) paintModal(); }

    /* ------------------------------ widget del panel ------------------------------ */

    function mountWidget(body) {
      ui.widget = body;
      paintWidget();
    }

    function paintWidget() {
      const body = ui.widget;
      if (!body || !document.contains(body)) return;
      const keepInput = body.querySelector('.nt-quick input');
      const draft = keepInput ? keepInput.value : '';
      const hadFocus = keepInput && document.activeElement === keepInput;
      const pin = pinnedNote();

      const noteBox = pin
        ? h('button', { type: 'button', class: 'nt-note', 'aria-label': t('notes.open'), onclick: () => openModal({ tab: 'notes', noteId: pin.id }) },
          h('span', { class: 'nt-note-t', text: noteTitle(pin) }),
          h('span', { class: 'nt-note-b' }, linkify(pin.body || '')))
        : h('button', { type: 'button', class: 'nt-note is-empty', onclick: () => { const n = createNote(true); if (n) { changed(); openModal({ tab: 'notes', noteId: n.id }); } } }, icon('add'), h('span', { text: t('notes.create') }));
      // Los enlaces dentro del botón no deben abrir el editor
      noteBox.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));

      const list = pending().sort((a, b) => (a.due ? 0 : 1) - (b.due ? 0 : 1) || (a.due || '').localeCompare(b.due || '') || (a.order || 0) - (b.order || 0)).slice(0, WIDGET_TASKS);
      const ul = h('ul', { class: 'nt-tasks' });
      list.forEach((x) => {
        ul.append(h('li', { class: 'nt-task' + (x.priority === 'high' ? ' is-high' : '') },
          h('span', { class: 'nt-task-t' }, h('span', { class: 'nt-task-n', text: x.title }), dueChip(x)),
          h('button', { type: 'button', class: 'nt-check', 'aria-label': t('tasks.complete', x.title), title: t('tasks.complete', x.title), onclick: () => setDone(x, true, true) }, icon('check'))));
      });
      const input = h('input', { type: 'text', maxlength: '200', placeholder: t('tasks.addPh'), 'aria-label': t('tasks.add'), value: draft });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (addTask(input.value)) { const again = ui.widget && ui.widget.querySelector('.nt-quick input'); if (again) again.focus(); }
      });

      body.replaceChildren(h('div', { class: 'nt-grid' },
        h('div', { class: 'nt-col' },
          h('h2', { class: 'pw-title', text: t('notes.featured') }),
          noteBox,
          h('button', { type: 'button', class: 'pw-pill', onclick: () => openModal(), text: t('notes.seeAll') })),
        h('div', { class: 'nt-col' },
          h('h2', { class: 'pw-title', text: t('tasks.title') }),
          list.length ? ul : h('p', { class: 'pw-empty', text: t('tasks.empty') }),
          h('div', { class: 'nt-quick' }, input))));
      if (hadFocus) { const again = body.querySelector('.nt-quick input'); if (again) { again.focus(); again.setSelectionRange(draft.length, draft.length); } }
    }

    /* ------------------------------ modal «Notas y tareas» ------------------------------ */

    function openModal(opts?) {
      opts = opts || {};
      ui.view = opts.noteId ? 'editor' : 'list';
      ui.noteId = opts.noteId || null;
      ui.filter = 'pending';
      ui.q = '';
      ui.focusTask = opts.taskId || null;
      showModal(t('notes.modalTitle'), '<div id="ntRoot" class="nt-root"></div>',
        `<button type="button" class="ghost-btn" id="ntClose">${escapeHtml(t('common.close'))}</button>`);
      const modal = document.getElementById('modal');
      if (modal) modal.classList.add('modal-xl');
      ui.modalOpen = true;
      onModalClose(() => { ui.modalOpen = false; flushAll(); paintWidget(); if (onChange) onChange(); });
      document.getElementById('ntClose').onclick = () => hideModal();
      paintModal();
    }

    function paintModal() {
      const root = document.getElementById('ntRoot');
      if (!root) { ui.modalOpen = false; return; }
      const active = document.activeElement;
      const keepFocus = active && root.contains(active) && active.id ? active.id : '';
      root.replaceChildren(paintNotesPane(), paintTasksPane());
      if (keepFocus) { const el = document.getElementById(keepFocus); if (el) el.focus(); }
      if (ui.focusTask) {
        const row = root.querySelector('[data-task="' + ui.focusTask + '"]');
        if (row) { row.scrollIntoView({ block: 'nearest' }); row.classList.add('is-flash'); }
        ui.focusTask = null;
      }
    }

    function paintNotesPane() {
      const pane = h('section', { class: 'nt-pane', 'aria-label': t('notes.title') });
      const note = ui.view === 'editor' ? notes().find((n) => n.id === ui.noteId) : null;
      if (ui.view === 'editor' && !note) ui.view = 'list';

      if (ui.view === 'editor' && note) {
        const title = h('input', { type: 'text', id: 'ntTitle', maxlength: '120', placeholder: t('notes.titlePh'), value: note.title || '' });
        const bodyEl = h('textarea', { id: 'ntBody', maxlength: String(NOTE_CHARS), placeholder: t('notes.bodyPh'), rows: '12' });
        bodyEl.value = note.body || '';
        const count = h('span', { class: 'nt-count', text: t('notes.chars', (note.body || '').length, NOTE_CHARS) });
        const touch = () => { note.title = title.value; note.body = bodyEl.value; note.updatedAt = Date.now(); count.textContent = t('notes.chars', bodyEl.value.length, NOTE_CHARS); queueSave('notes'); paintWidget(); };
        title.addEventListener('input', touch);
        bodyEl.addEventListener('input', touch);
        pane.append(
          h('div', { class: 'nt-bar' },
            h('button', { type: 'button', class: 'ghost-btn', onclick: () => { ui.view = 'list'; paintModal(); } }, icon('arrow_back'), h('span', { text: t('notes.back') })),
            h('span', { class: 'nt-sp' }),
            h('button', { type: 'button', class: 'ghost-btn' + (note.pinned ? ' is-on' : ''), 'aria-pressed': note.pinned ? 'true' : 'false', onclick: () => { setPinned(note, !note.pinned); changed(); } }, icon('push_pin'), h('span', { text: note.pinned ? t('notes.unpin') : t('notes.pin') })),
            h('button', { type: 'button', class: 'ghost-btn danger', onclick: () => { ui.view = 'list'; removeNote(note); } }, icon('delete'), h('span', { text: t('notes.delete') }))),
          title, bodyEl, count);
        return pane;
      }

      const q = h('input', { type: 'search', id: 'ntSearch', placeholder: t('notes.search'), 'aria-label': t('notes.search'), value: ui.q });
      q.addEventListener('input', () => { ui.q = q.value; paintModal(); });
      pane.append(h('div', { class: 'nt-bar' }, q, h('button', {
        type: 'button', class: 'primary-btn', onclick: () => { const n = createNote(!pinnedNote()); if (n) { ui.view = 'editor'; ui.noteId = n.id; changed(); const ti = document.getElementById('ntTitle'); if (ti) ti.focus(); } }, text: t('notes.new'),
      })));
      const needle = ui.q.trim().toLowerCase();
      const list = notes().filter((n) => !needle || (n.title + '\n' + n.body).toLowerCase().includes(needle)).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
      const ul = h('ul', { class: 'nt-notes' });
      list.forEach((n) => {
        ul.append(h('li', null, h('button', { type: 'button', class: 'nt-item', onclick: () => { ui.view = 'editor'; ui.noteId = n.id; paintModal(); } },
          n.pinned ? h('span', { class: 'material-symbols-outlined nt-pin', role: 'img', 'aria-label': t('notes.featured'), text: 'push_pin' }) : null,
          h('span', { class: 'nt-item-t', text: noteTitle(n) }),
          h('span', { class: 'nt-item-s', text: (n.updatedAt ? new Date(n.updatedAt).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' }) + ' · ' : '') + (n.body || '').replace(/\s+/g, ' ').slice(0, 80) }))));
      });
      pane.append(list.length ? ul : h('p', { class: 'muted', text: t('notes.empty') }));
      return pane;
    }

    function paintTasksPane() {
      const pane = h('section', { class: 'nt-pane', 'aria-label': t('tasks.title') });
      const title = h('input', { type: 'text', id: 'ntTaskTitle', maxlength: '200', placeholder: t('tasks.addPh'), 'aria-label': t('tasks.add') });
      const due = h('input', { type: 'date', id: 'ntTaskDue', 'aria-label': t('tasks.due') });
      const hi = h('input', { type: 'checkbox', id: 'ntTaskHigh' });
      const add = () => { if (addTask(title.value, { due: due.value || '', priority: hi.checked ? 'high' : 'normal' })) { const ti = document.getElementById('ntTaskTitle'); if (ti) ti.focus(); } };
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      pane.append(
        h('div', { class: 'nt-add' }, title, due,
          h('label', { class: 'nt-hi' }, hi, h('span', { text: t('tasks.priorityHigh') })),
          h('button', { type: 'button', class: 'primary-btn', onclick: add, text: t('tasks.add') })),
        h('div', { class: 'nt-seg', role: 'group', 'aria-label': t('tasks.title') },
          ...['pending', 'done'].map((f) => h('button', {
            type: 'button', class: ui.filter === f ? 'is-on' : '', 'aria-pressed': ui.filter === f ? 'true' : 'false',
            text: t(f === 'pending' ? 'tasks.pending' : 'tasks.done') + ' (' + tasks().filter((x) => (f === 'done') === !!x.done).length + ')',
            onclick: () => { ui.filter = f; paintModal(); },
          }))));
      const done = ui.filter === 'done';
      const list = tasks().filter((x) => !!x.done === done).sort(done ? (a, b) => (b.doneAt || 0) - (a.doneAt || 0) : (a, b) => (a.order || 0) - (b.order || 0));
      const ul = h('ul', { class: 'nt-tlist' });
      list.forEach((x, i) => {
        const cb = h('input', { type: 'checkbox', 'aria-label': done ? t('tasks.reopen', x.title) : t('tasks.complete', x.title) });
        cb.checked = !!x.done;
        cb.addEventListener('change', () => setDone(x, cb.checked, cb.checked));
        const edit = h('input', { type: 'text', class: 'nt-edit', maxlength: '200', value: x.title, 'aria-label': t('tasks.title') });
        edit.addEventListener('change', () => { const v = edit.value.trim(); if (v) { x.title = v.slice(0, 200); queueSave('tasks'); if (onChange) onChange(); paintWidget(); } else edit.value = x.title; });
        const date = h('input', { type: 'date', class: 'nt-edit-d', value: x.due || '', 'aria-label': t('tasks.due') });
        date.addEventListener('change', () => { x.due = date.value || ''; queueSave('tasks'); changed(); });
        const prio = h('button', { type: 'button', class: 'mm-ic' + (x.priority === 'high' ? ' is-on' : ''), 'aria-pressed': x.priority === 'high' ? 'true' : 'false', 'aria-label': t('tasks.priorityHigh'), title: t('tasks.priorityHigh'), onclick: () => { x.priority = x.priority === 'high' ? 'normal' : 'high'; queueSave('tasks'); changed(); } }, icon('priority_high'));
        const row = h('li', { class: 'nt-trow' + (x.priority === 'high' ? ' is-high' : '') + (x.done ? ' is-done' : ''), 'data-task': x.id }, cb, edit, date, prio);
        if (!done) {
          row.append(
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': t('modes.moveUp'), title: t('modes.moveUp'), disabled: i === 0 ? 'disabled' : null, onclick: () => moveTask(x, -1) }, icon('arrow_upward')),
            h('button', { type: 'button', class: 'mm-ic', 'aria-label': t('modes.moveDown'), title: t('modes.moveDown'), disabled: i === list.length - 1 ? 'disabled' : null, onclick: () => moveTask(x, 1) }, icon('arrow_downward')));
        }
        row.append(h('button', { type: 'button', class: 'mm-ic danger', 'aria-label': t('common.delete'), title: t('common.delete'), onclick: () => removeTask(x) }, icon('delete')));
        ul.append(row);
      });
      pane.append(list.length ? ul : h('p', { class: 'muted', text: t(done ? 'tasks.emptyDone' : 'tasks.empty') }));
      return pane;
    }

    return { mountWidget, openModal, refresh };
  };
})();
