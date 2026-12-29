/* Launchpad — Calculadora y Reloj (UI + planificador de alarmas/temporizador) */
(function () {
  'use strict';

  const Calc = window.LPCalc;
  const Clock = window.LPClock;
  if (!Calc || !Clock) return;

  const LS_KEY = 'launchpad_clock_v1';
  const MISSED_WINDOW_MS = 6 * 3600 * 1000;
  const SNOOZE_MS = 5 * 60 * 1000;
  const FIRED_TTL_MS = 3 * 86400000;
  const RING_MAX_MS = 60000;
  // Un aviso que llega con retraso (pestaña en segundo plano, equipo suspendido un rato) sigue sonando
  // si el retraso es menor que esto; antes se silenciaba a partir de 90 s.
  const LATE_RING_MS = 10 * 60 * 1000;

  // Textos
  // Textos en i18n/es/general.json y i18n/en/general.json (prefijo "tools.")

  // Estado
  let host = ({ lang: () => 'es', toast: () => {}, loadPlanner: null, savePlanner: () => Promise.resolve(), saveAlarms: () => {}, getPrefs: () => (({} as Record<string, any>)), savePrefs: () => {}, getCalc: () => (({} as Record<string, any>)), saveCalc: () => {} } as Record<string, any>);

  function browserTimeZone() {
    try {
      const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return typeof z === 'string' && z ? z : '';
    } catch (_) {
      return '';
    }
  }

  function ensurePrefsTimeZone() {
    const tz = browserTimeZone();
    if (!tz) return '';
    const p = host.getPrefs() || {};
    if (p.timezone !== tz) {
      host.savePrefs((Object.assign as any)({}, p, { timezone: tz }));
    }
    return tz;
  }

  let alarms = [];
  let local = loadLocal();
  let visibleView = null;
  let built = { calculator: false, clock: false };
  let loopTimer = 0;
  let tmWake = 0;
  let tmDisplayTimer = 0;
  let rafId = 0;
  let editing = null;
  let confirmDeleteId = null;
  let audioCtx = null;
  let soundTimer = 0;
  let soundStart = 0;
  let soundBlocked = false;
  let titleTimer = 0;
  let baseTitle = '';
  const ringing = [];
  const notes = new Map();
  const els = ({} as Record<string, any>);

  const lang = () => (host.lang() === 'es' ? 'es' : 'en');
  const tt = (k) => window.LPI18n.t('tools.' + k);
  const locale = () => (lang() === 'en' ? 'en-US' : 'es-ES');

  function h(tag, props?, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // ---- Persistencia local (por dispositivo) ----
  function loadLocal() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (_) { raw = null; }
    raw = raw && typeof raw === 'object' ? raw : {};
    const now = Date.now();
    const fired = {};
    if (raw.fired && typeof raw.fired === 'object') {
      Object.keys(raw.fired).forEach((k) => {
        const ts = Number(raw.fired[k]);
        if (Number.isFinite(ts) && now - ts < FIRED_TTL_MS) fired[k] = ts;
      });
    }
    const snoozes = Array.isArray(raw.snoozes) ? raw.snoozes.filter((s) => s && Number.isFinite(+s.at) && typeof s.id === 'string')
      .slice(0, 20).map((s) => ({ id: String(s.id).slice(0, 40), label: String(s.label || '').slice(0, 60), sound: typeof s.sound === 'string' ? s.sound.slice(0, 24) : '', at: +s.at })) : [];
    return {
      sw: Clock.swSanitize(raw.sw),
      tm: Clock.tmSanitize(raw.tm),
      lastCheck: Number.isFinite(+raw.lastCheck) ? +raw.lastCheck : 0,
      snoozes,
      fired,
      tab: ['clock', 'alarms', 'stopwatch', 'timer'].includes(raw.tab) ? raw.tab : 'clock',
    };
  }
  function persist() {
    try {
      // Fusiona los avisos ya disparados por otras pestañas: ninguna pisa el registro de las demás
      try {
        const cur = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
        if (cur && cur.fired && typeof cur.fired === 'object') {
          Object.keys(cur.fired).forEach((k) => { if (!local.fired[k]) local.fired[k] = cur.fired[k]; });
        }
      } catch (_) { /* registro ilegible: se sobrescribe */ }
      localStorage.setItem(LS_KEY, JSON.stringify(local));
    } catch (_) { /* almacenamiento no disponible */ }
  }
  function firedElsewhere(key) {
    try {
      const cur = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      return !!(cur && cur.fired && cur.fired[key]);
    } catch (_) { return false; }
  }

  // ---- Planificador del día (Reloj › Inicio) ----
  const PE = window.LPPlannerEngine;
  const planner = window.LPPlanner.create({
    t: (k, ...a) => window.LPI18n.t('tools.' + k, ...a),
    lang: () => lang(),
    toast: (m, ty) => host.toast(m, ty),
    save: (d) => (host.savePlanner as any)(d),
    onChange: () => { plLast = 0; schedule(); if (host.plannerChanged) { try { host.plannerChanged(planner.getData()); } catch (_) { /* aviso al host opcional */ } } },
  });
  let plLast = 0;
  function plannerReminders() { return !!(PE && planner && PE.hasReminders(planner.getData())); }
  function checkPlanner(now) {
    if (!plannerReminders() || now - plLast < 15000) return;
    plLast = now;
    const data = planner.getData(); const d = new Date(now);
    const day = PE.todayIso(d); const minute = d.getHours() * 60 + d.getMinutes();
    PE.remindersForDay(data, day).forEach((r) => {
      if (minute < r.at || minute >= r.at + 2) return;
      const key = 'pl:' + day + ':' + r.block.id + ':' + r.offset;
      if (local.fired[key]) return;
      local.fired[key] = now; persist();
      if (host.planAck) { try { host.planAck(key); } catch (_) { /* aviso al host opcional */ } } // el servidor no enviará correo de este aviso
      const title = r.block.title || tt(r.block.type === 'break' ? 'planner.break' : 'planner.untitled');
      const body = r.offset === 0 ? tt('planner.startsNow') + ' · ' + r.block.start : (tt as any)('planner.inMinutes', r.offset) + ' · ' + r.block.start;
      (host.toast as any)(title + ' — ' + body);
      if (data.notify && data.notify.browser === false) return;
      notify({ key: key, title: title, body: body });
    });
  }

  // ---- Planificador ----
  const needsScheduler = () => alarms.some((a) => a.enabled) || local.snoozes.length > 0 || plannerReminders();

  function schedule() {
    clearTimeout(loopTimer);
    clearTimeout(tmWake);
    loopTimer = 0;
    tmWake = 0;
    const now = Date.now();
    if (needsScheduler() || visibleView === 'clock') {
      loopTimer = setTimeout(tick, 1000 - (now % 1000) + 8);
    }
    if (local.tm.status === 'running') {
      tmWake = setTimeout(tick, Math.min(2147000000, Math.max(0, local.tm.endAt - now) + 5));
    }
    if (needsScheduler() || local.tm.status === 'running') { bindAudioUnlock(); ensureTickWorker(); } else stopTickWorker();
  }

  // Latido desde un Worker: mantiene las alarmas puntuales con la pestaña en segundo plano
  let tickWorker = null;
  function ensureTickWorker() {
    if (tickWorker || typeof Worker === 'undefined') return;
    try {
      tickWorker = new Worker('js/tools/tick-worker.js' + assetSuffix());
      tickWorker.onmessage = () => { if (document.hidden) tick(); };
      tickWorker.onerror = () => stopTickWorker(); // sin Worker se usan los temporizadores normales
    } catch (_) { tickWorker = null; }
  }
  function stopTickWorker() {
    if (!tickWorker) return;
    try { tickWorker.terminate(); } catch (_) { /* ya terminado */ }
    tickWorker = null;
  }

  // Cada paso va aislado: un error en uno (p. ej. al pintar) ya no detiene el bucle ni las alarmas
  function safely(label, fn) {
    try { fn(); } catch (e) { console.error('[launchpad] ' + label + ':', e); }
  }
  function tick() {
    const now = Date.now();
    safely('temporizador', () => checkTimer(now));
    safely('alarmas', () => checkAlarms(now));
    safely('planificador', () => checkPlanner(now));
    safely('pantalla', () => { if (visibleView === 'clock') renderLive(now); });
    safely('guardado', () => persistThrottled(now));
    safely('programador', schedule);
  }

  let lastPersist = 0;
  function persistThrottled(now) {
    if (now - lastPersist > 10000) { lastPersist = now; persist(); }
  }

  function checkAlarms(now) {
    let from = local.lastCheck || now;
    if (from > now) from = now;
    from = Math.max(from, now - MISSED_WINDOW_MS);
    let changed = false;
    for (const d of Clock.dueAlarms(alarms, from, now)) {
      const a = d.alarm;
      if (!a.days.length) { a.enabled = false; changed = true; } // una sola vez: se desarma aunque el aviso falle
      safely('aviso de alarma', () => fire({
        key: 'alarm:' + a.id + ':' + d.at, kind: 'alarm', alarmId: a.id, label: a.label,
        title: a.label || tt('alarm.default'), at: d.at, missed: now - d.at > LATE_RING_MS,
        sound: validSound(a.sound, DEFAULT_ALARM_SOUND),
      }));
    }
    const rest = [];
    for (const s of local.snoozes) {
      if (s.at <= now) {
        safely('pospuesta', () => fire({ key: 'snooze:' + s.id, kind: 'alarm', alarmId: null, label: s.label, title: s.label || tt('alarm.default'), at: s.at, missed: now - s.at > LATE_RING_MS, sound: validSound(s.sound, DEFAULT_ALARM_SOUND) }));
      } else rest.push(s);
    }
    local.snoozes = rest;
    local.lastCheck = now;
    if (changed) commitAlarms();
  }

  function checkTimer(now) {
    const r = Clock.tmSettle(local.tm, now);
    if (!r.finished) return;
    local.tm = r.state;
    const mins = Clock.formatCountdown(local.tm.duration);
    fire({
      key: 'timer:' + r.at, kind: 'timer', title: tt('tm.done'), body: tt('tm.doneBody') + ' ' + mins,
      at: r.at, missed: now - r.at > LATE_RING_MS, sound: prefs().timerSound,
    });
    persist();
    renderTimer();
  }

  // ---- Avisos ----
  function timeText(ms) {
    return new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  }

  function fire(ev) {
    if (local.fired[ev.key]) return;
    // Varias pestañas de Launchpad abiertas: solo avisa la primera (el registro se comparte por localStorage)
    if (firedElsewhere(ev.key)) { local.fired[ev.key] = Date.now(); return; }
    local.fired[ev.key] = Date.now();
    persist();
    ev.body = ev.body || (ev.kind === 'alarm' ? timeText(ev.at) : '');
    if (ev.missed) ev.body = (ev.kind === 'timer' ? tt('tm.finishedAway') : tt('alarm.missed')) + ' ' + timeText(ev.at);
    ringing.push(ev);
    // Cada efecto es independiente: que falle el sonido no impide mostrar la tarjeta ni la notificación
    safely('tarjeta', showRing);
    if (!ev.missed) {
      safely('sonido', () => startSound(ev.sound));
    }
    safely('notificación', () => notify(ev));
    safely('título', flashTitle);
  }

  function ringRoot() {
    if (els.ring) return els.ring;
    els.ring = h('div', { id: 'lpRing', class: 'lp-ring', role: 'region', 'aria-label': tt('ring.region') });
    document.body.append(els.ring);
    return els.ring;
  }

  function showRing() {
    const root = ringRoot();
    root.replaceChildren();
    ringing.forEach((ev) => {
      const card = h('div', { class: 'lp-ring-card', role: 'alert' },
        h('span', { class: 'material-symbols-outlined lp-ring-ico', 'aria-hidden': 'true', text: ev.kind === 'timer' ? 'timer' : 'alarm' }),
        h('div', { class: 'lp-ring-txt' },
          h('strong', { text: ev.title }),
          h('span', { text: ev.body })),
        h('div', { class: 'lp-ring-actions' },
          ev.kind === 'alarm' ? h('button', { type: 'button', class: 'ghost-btn', onclick: () => snooze(ev), text: tt('alarm.snooze') }) : null,
          h('button', { type: 'button', class: 'primary-btn', onclick: () => dismiss(ev), text: tt('alarm.stop') })));
      root.append(card);
    });
    if (soundBlocked && ringing.length) root.append(h('p', { class: 'lp-ring-note', text: tt('ring.silent') }));
  }

  function dismiss(ev) {
    const i = ringing.indexOf(ev);
    if (i >= 0) ringing.splice(i, 1);
    const n = notes.get(ev.key);
    if (n) { try { n.close(); } catch (_) { /* ya cerrada */ } notes.delete(ev.key); }
    if (!ringing.length) { stopSound(); restoreTitle(); }
    showRing();
  }

  function snooze(ev) {
    local.snoozes.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), label: ev.label || '', sound: ev.sound || '', at: Date.now() + SNOOZE_MS });
    persist();
    dismiss(ev);
    host.toast((tt as any)('alarm.snooze'));
    schedule();
  }

  function notify(ev) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(ev.title, { body: ev.body, tag: ev.key, requireInteraction: true });
      n.onclick = () => { window.focus(); n.close(); };
      notes.set(ev.key, n);
    } catch (_) { /* algunos navegadores móviles lo impiden */ }
  }

  function flashTitle() {
    if (titleTimer) return;
    baseTitle = document.title;
    let on = false;
    titleTimer = setInterval(() => {
      on = !on;
      document.title = on && ringing.length ? '⏰ ' + ringing[0].title : baseTitle;
    }, 1000);
  }
  function restoreTitle() {
    clearInterval(titleTimer);
    titleTimer = 0;
    if (baseTitle) document.title = baseTitle;
  }

  // ---- Controles reutilizables ----
  let ctlSeq = 0;

  // Repite una acción mientras se mantiene pulsado el botón (ratón/táctil); el teclado dispara un solo paso
  function holdRepeat(btn, fn) {
    let t1 = 0;
    let t2 = 0;
    const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = 0; t2 = 0; };
    btn.addEventListener('pointerdown', (e) => {
      if (btn.disabled || (e.button !== undefined && e.button > 0)) return;
      fn();
      t1 = setTimeout(() => { t2 = setInterval(fn, 80); }, 400);
    });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) => btn.addEventListener(ev, stop));
    btn.addEventListener('click', (e) => { if (e.detail === 0 && !btn.disabled) fn(); });
  }

  // Control segmentado accesible (radiogroup con tabulación itinerante)
  function makeSegmented(o) {
    const wrap = h('div', { class: 'seg' + (o.small ? ' seg-sm' : ''), role: 'radiogroup', 'aria-label': o.label });
    const btns = o.options.map((opt) => h('button', {
      type: 'button', class: 'seg-btn', role: 'radio', 'data-value': opt.value, text: opt.label, 'aria-label': opt.aria || null,
    }));
    let current = o.value;
    const paint = () => btns.forEach((b) => {
      const on = b.dataset.value === current;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle('is-on', on);
    });
    const set = (v, fire) => { current = v; paint(); if (fire && o.onchange) o.onchange(v); };
    btns.forEach((b, i) => {
      b.addEventListener('click', () => set(b.dataset.value, true));
      b.addEventListener('keydown', (e) => {
        let j = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % btns.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i + btns.length - 1) % btns.length;
        if (j !== null) { e.preventDefault(); btns[j].focus(); set(btns[j].dataset.value, true); }
      });
      wrap.append(b);
    });
    paint();
    return { el: wrap, set: (v) => set(v, false), get: () => current };
  }

  // Interruptor (checkbox con role=switch)
  function makeSwitch(o) {
    const input = h('input', { type: 'checkbox', role: 'switch', class: 'switch-input', id: o.id || null, 'data-id': o.dataId || null, 'aria-label': o.label });
    input.checked = !!o.checked;
    input.addEventListener('change', () => o.onchange(input.checked));
    const el = h('label', { class: 'switch' }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-thumb' })));
    return { el, input };
  }

  // Desplegable nativo con aspecto propio (mantiene el comportamiento y la accesibilidad del <select>)
  function makeSelect(o) {
    const select = h('select', { class: 'field select', id: o.id });
    o.options.forEach((opt) => select.append(h('option', { value: opt.value, text: opt.label })));
    select.value = o.value;
    select.addEventListener('change', () => o.onchange(select.value));
    return { el: h('div', { class: 'select-wrap' }, select), select };
  }

  // Campo numérico con botones − / + (spinbutton)
  function makeStepper(o) {
    let val = Math.min(o.max, Math.max(o.min, o.value));
    const input = h('input', {
      type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '2', class: 'stepper-input', id: o.id, role: 'spinbutton',
      'aria-label': o.label, 'aria-valuemin': String(o.min), 'aria-valuemax': String(o.max),
    });
    const dec = h('button', { type: 'button', class: 'stepper-btn', tabindex: '-1', 'aria-hidden': 'true', text: '−' });
    const inc = h('button', { type: 'button', class: 'stepper-btn', tabindex: '-1', 'aria-hidden': 'true', text: '+' });
    const clamp = (v) => Math.min(o.max, Math.max(o.min, v));
    const paint = () => { input.value = Clock.pad2(val); input.setAttribute('aria-valuenow', String(val)); };
    const set = (v, fire) => { val = clamp(v); paint(); if (fire && o.onchange) o.onchange(val); };
    const read = () => (input.value === '' ? val : clamp(parseInt(input.value, 10) || 0));
    const step = (d) => set(Clock.wrap(read() + d, o.min, o.max), true);
    holdRepeat(dec, () => step(-1));
    holdRepeat(inc, () => step(1));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); step(-1); }
      else if (e.key === 'PageUp') { e.preventDefault(); set(clamp(read() + 10), true); }
      else if (e.key === 'PageDown') { e.preventDefault(); set(clamp(read() - 10), true); }
    });
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 2);
      if (o.onchange) o.onchange(read());
    });
    input.addEventListener('blur', () => set(read(), true));
    input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
    input.addEventListener('wheel', (e) => { if (document.activeElement === input) { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
    const el = h('div', { class: 'stepper' + (o.disabled ? ' is-disabled' : '') }, dec, input, inc);
    const setDisabled = (d) => { input.disabled = d; dec.disabled = d; inc.disabled = d; el.classList.toggle('is-disabled', d); };
    paint();
    setDisabled(!!o.disabled);
    return {
      el: h('div', { class: 'stepper-field' }, h('label', { class: 'field-label', for: o.id, text: o.label }), el),
      input, get: read, set: (v) => set(v, false), setDisabled,
    };
  }

  // Selector de hora HH : MM (24 h, o 12 h con AM/PM en inglés); valor "HH:MM"
  function makeTimeField(o) {
    const h12 = !!o.h12;
    const init = Clock.timeToParts(o.value, h12) || { h: h12 ? 12 : 7, m: 0, pm: false };
    const st = { h: init.h, m: init.m, pm: init.pm };
    const range = { h: h12 ? [1, 12] : [0, 23], m: [0, 59] };
    const inputs = ({} as Record<string, any>);
    let ampm = null;
    const wrapEl = h('div', { class: 'time-field', role: 'group', 'aria-labelledby': o.labelledBy || null });

    const paint = () => {
      ['h', 'm'].forEach((k) => {
        inputs[k].value = Clock.pad2(st[k]);
        inputs[k].setAttribute('aria-valuenow', String(st[k]));
        inputs[k].classList.remove('is-invalid');
        inputs[k].removeAttribute('aria-invalid');
      });
      if (ampm) ampm.set(st.pm ? 'pm' : 'am');
    };
    const notify = () => { if (o.onchange) o.onchange(); };
    const commit = (k, n) => {
      st[k] = Math.min(range[k][1], Math.max(range[k][0], n));
      paint();
      notify();
    };
    const step = (k, d) => commit(k, Clock.wrap(st[k] + d, range[k][0], range[k][1]));

    const unit = (k, label, id) => {
      const input = h('input', {
        type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '2', class: 'time-seg', id, role: 'spinbutton',
        'aria-label': label, 'aria-valuemin': String(range[k][0]), 'aria-valuemax': String(range[k][1]),
        'aria-describedby': o.describedBy || null,
      });
      const up = h('button', { type: 'button', class: 'time-step', tabindex: '-1', 'aria-label': '+', text: '+' });
      const down = h('button', { type: 'button', class: 'time-step', tabindex: '-1', 'aria-label': '−', text: '−' });
      holdRepeat(up, () => step(k, 1));
      holdRepeat(down, () => step(k, -1));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp') { e.preventDefault(); step(k, 1); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); step(k, -1); }
        else if (e.key === 'PageUp') { e.preventDefault(); step(k, k === 'm' ? 10 : 3); }
        else if (e.key === 'PageDown') { e.preventDefault(); step(k, k === 'm' ? -10 : -3); }
        else if (e.key === 'Home') { e.preventDefault(); commit(k, range[k][0]); }
        else if (e.key === 'End') { e.preventDefault(); commit(k, range[k][1]); }
      });
      input.addEventListener('input', () => {
        const d = input.value.replace(/\D/g, '').slice(0, 2);
        input.value = d;
        input.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
        if (d === '') return;
        const firstMax = k === 'h' ? Math.floor(range.h[1] / 10) : 5;
        if (d.length === 2 || parseInt(d[0], 10) > firstMax) {
          commit(k, parseInt(d, 10));
          if (k === 'h') inputs.m.focus();
        }
      });
      input.addEventListener('blur', () => {
        if (input.value === '') { input.classList.add('is-invalid'); input.setAttribute('aria-invalid', 'true'); return; }
        commit(k, parseInt(input.value, 10));
      });
      input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
      input.addEventListener('wheel', (e) => { if (document.activeElement === input) { e.preventDefault(); step(k, e.deltaY < 0 ? 1 : -1); } }, { passive: false });
      inputs[k] = input;
      return h('div', { class: 'time-unit' }, down, input, up);
    };

    wrapEl.append(unit('h', tt('field.hours'), o.id), h('span', { class: 'time-colon', 'aria-hidden': 'true', text: ':' }), unit('m', tt('field.minutes'), o.id + 'M'));
    if (h12) {
      ampm = makeSegmented({
        label: tt('field.ampm'), small: true, value: st.pm ? 'pm' : 'am',
        options: [{ value: 'am', label: 'AM' }, { value: 'pm', label: 'PM' }],
        onchange: (v) => { st.pm = v === 'pm'; notify(); },
      });
      wrapEl.append(ampm.el);
    }
    paint();
    return {
      el: wrapEl,
      focus: () => inputs.h.focus(),
      get: () => (inputs.h.value === '' || inputs.m.value === '' ? null : Clock.partsToTime(st, h12)),
      setInvalid: () => ['h', 'm'].forEach((k) => { inputs[k].classList.add('is-invalid'); inputs[k].setAttribute('aria-invalid', 'true'); }),
    };
  }

  // Deslizador (volumen); --fill pinta la parte rellena de la pista
  function makeSlider(o) {
    const input = h('input', { type: 'range', class: 'slider', id: o.id, min: String(o.min), max: String(o.max), step: '1', 'aria-label': o.label });
    input.value = String(o.value);
    const out = h('output', { class: 'slider-value', for: o.id, text: o.value + '%' });
    const fill = () => input.style.setProperty('--fill', ((input.value - o.min) / (o.max - o.min)) * 100 + '%');
    input.addEventListener('input', () => { fill(); out.textContent = input.value + '%'; o.onchange(+input.value, false); });
    input.addEventListener('change', () => o.onchange(+input.value, true));
    fill();
    return { el: h('div', { class: 'slider-field' }, input, out), input };
  }

  // ---- Sonido: ficheros mp3 con respaldo sintetizado ----
  const DEFAULT_ALARM_SOUND = 'campana';
  const DEFAULT_TIMER_SOUND = 'digital';
  const SOUNDS = [
    { id: 'campana', es: 'Campana', en: 'Bell', file: 'sounds/campana.mp3' },
    { id: 'digital', es: 'Despertador digital', en: 'Digital alarm', file: 'sounds/digital.mp3' },
    { id: 'suave', es: 'Melodía suave', en: 'Gentle melody', file: 'sounds/suave.mp3' },
    { id: 'sirena', es: 'Sirena', en: 'Siren', file: 'sounds/sirena.mp3' },
    { id: 'carillon', es: 'Carillón', en: 'Chimes', file: 'sounds/carillon.mp3' },
    { id: 'retro', es: 'Timbre retro', en: 'Retro bell', file: 'sounds/retro.mp3' },
    { id: 'pitido', es: 'Pitido (sintetizado)', en: 'Beep (synthesized)', file: null },
  ];
  const validSound = (id, def) => (SOUNDS.some((s) => s.id === id) ? id : def);
  const soundName = (id) => SOUNDS.find((s) => s.id === id)[lang()] || id;
  const clampVol = (v) => Math.min(100, Math.max(0, Number.isFinite(+v) ? Math.round(+v) : 80));
  const prefs = () => {
    const p = host.getPrefs() || {};
    return { volume: clampVol(p.volume === undefined ? 80 : p.volume), timerSound: validSound(p.timerSound, DEFAULT_TIMER_SOUND) };
  };
  const volume01 = () => prefs().volume / 100;
  const assetSuffix = () => {
    const sc = document.querySelector('script[src*="js/tools/tools.js"]');
    const v = sc ? (sc as HTMLInputElement).src.split('?')[1] : '';
    return v ? '?' + v : '';
  };

  let ringAudio = null;
  let previewAudio = null;
  let previewBtn = null;
  let previewTimer = 0;

  // Elemento de audio compartido para alarmas/temporizador: un gesto previo del usuario lo «desbloquea»
  // (Safari/iOS y Chrome exigen interacción) y después puede sonar solo, aunque la pestaña esté oculta.
  let ringEl = null;
  let audioState = 'unknown'; // 'unknown' (sin gesto todavía) | 'ready' | 'blocked'
  function getRingEl() {
    if (!ringEl) { ringEl = new Audio(); ringEl.preload = 'auto'; }
    return ringEl;
  }
  function audioFor(id, loop) {
    const s = SOUNDS.find((x) => x.id === id);
    if (!s || !s.file) return null;
    if (loop) {
      const a = getRingEl();
      const src = s.file + assetSuffix();
      if (!a.src || !a.src.endsWith(src)) a.src = src;
      a.loop = true;
      a.muted = false;
      a.volume = volume01();
      try { a.currentTime = 0; } catch (_) { /* aún sin metadatos */ }
      return a;
    }
    const a = new Audio(s.file + assetSuffix());
    a.loop = false;
    a.volume = volume01();
    a.preload = 'auto';
    return a;
  }
  function setAudioState(st) {
    if (audioState === st) return;
    audioState = st;
    if (built.clock && els.alarmsPanel && !editing) { try { renderAlarms(); } catch (_) { /* pestaña no visible */ } }
  }
  // Se llama desde un gesto del usuario: reproduce en silencio el sonido por defecto para desbloquear el audio
  function primeAudio() {
    if (ringAudio) return;
    const s = SOUNDS.find((x) => x.id === DEFAULT_ALARM_SOUND && x.file) || SOUNDS.find((x) => x.file);
    if (!s) { setAudioState('ready'); return; }
    const a = getRingEl();
    a.src = s.file + assetSuffix();
    a.muted = true;
    a.loop = false;
    const done = (ok) => {
      if (!ringAudio) { try { a.pause(); a.currentTime = 0; } catch (_) { /* nada que parar */ } }
      a.muted = false;
      setAudioState(ok ? 'ready' : 'blocked');
    };
    let p;
    try { p = a.play(); } catch (_) { done(false); return; }
    if (p && p.then) p.then(() => done(true)).catch(() => done(false)); else done(true);
  }

  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { try { audioCtx = new AC(); } catch (_) { audioCtx = null; } }
    }
    return audioCtx;
  }
  let unlockBound = false;
  function unlockAudio() {
    const c = ensureAudio();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
    if (audioState !== 'ready') primeAudio();
    // Si el navegador bloqueó el sonido de un aviso en curso, se reintenta en cuanto el usuario interactúa
    if (soundBlocked && ringing.length) {
      soundBlocked = false;
      stopSound(true);
      startSound(ringing[0].sound);
      showRing();
    }
  }
  function bindAudioUnlock() {
    if (unlockBound) return;
    unlockBound = true;
    ['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, unlockAudio, { passive: true }));
  }

  // Pitido sintetizado (respaldo si no hay fichero o falla)
  function beepOnce() {
    const c = ensureAudio();
    if (!c || c.state !== 'running') return false;
    const peak = Math.max(0.05, 0.9 * volume01());
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'square';
    o.frequency.value = 1000;
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(peak, c.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.28);
    o.connect(g);
    g.connect(c.destination);
    o.start();
    o.stop(c.currentTime + 0.32);
    return true;
  }

  function startBeepLoop() {
    soundStart = soundStart || Date.now();
    const play = () => {
      if (!ringing.length || Date.now() - soundStart > RING_MAX_MS) { stopSound(); return; }
      const ok = beepOnce();
      if (!ok && !soundBlocked) { soundBlocked = true; showRing(); }
      if (ok && soundBlocked) { soundBlocked = false; showRing(); }
    };
    play();
    soundTimer = setInterval(play, 700);
  }

  function startSound(soundId) {
    if (soundTimer) return;
    ensureAudio();
    soundStart = Date.now();
    const a = audioFor(soundId, true);
    if (!a) { startBeepLoop(); return; }
    ringAudio = a;
    a.onerror = () => { if (ringAudio === a) { ringAudio = null; clearInterval(soundTimer); soundTimer = 0; startBeepLoop(); } };
    a.play().then(() => { setAudioState('ready'); if (soundBlocked) { soundBlocked = false; showRing(); } }).catch((err) => {
      if (err && err.name === 'AbortError') return;
      if (ringAudio === a) ringAudio = null;
      if (!soundBlocked) { soundBlocked = true; showRing(); }
      setAudioState('blocked');
    });
    soundTimer = setInterval(() => {
      if (!ringing.length || Date.now() - soundStart > RING_MAX_MS) stopSound();
    }, 1000);
  }

  function stopSound(keepBlocked?) {
    clearInterval(soundTimer);
    soundTimer = 0;
    soundStart = 0;
    if (ringAudio) { try { ringAudio.pause(); } catch (_) { /* ya detenido */ } ringAudio = null; }
    if (!keepBlocked) soundBlocked = false;
  }

  // Vista previa de un sonido con el volumen actual
  function setPreviewBtn(btn, playing) {
    btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    btn.textContent = playing ? tt('sound.stop') : tt('sound.test');
  }
  function stopPreview() {
    if (previewAudio) { try { previewAudio.pause(); } catch (_) { /* ya detenido */ } previewAudio = null; }
    clearInterval(previewTimer);
    previewTimer = 0;
    if (previewBtn) { setPreviewBtn(previewBtn, false); previewBtn = null; }
  }
  function startPreview(id, btn) {
    stopPreview();
    ensureAudio();
    unlockAudio();
    previewBtn = btn;
    setPreviewBtn(btn, true);
    const a = audioFor(id, false);
    if (a) {
      previewAudio = a;
      a.onended = stopPreview;
      a.onerror = () => { stopPreview(); host.toast(tt('sound.missing'), 'error'); };
      a.play().catch(() => { stopPreview(); host.toast(tt('sound.blocked'), 'error'); });
      return;
    }
    let n = 0;
    const go = () => { if (n++ >= 3) { stopPreview(); return; } beepOnce(); };
    go();
    previewTimer = setInterval(go, 500);
  }

  function makeSoundPicker(o) {
    const sel = makeSelect({
      id: o.id, value: validSound(o.value, DEFAULT_ALARM_SOUND),
      options: SOUNDS.map((s) => ({ value: s.id, label: s[lang()] })),
      onchange: (v) => { stopPreview(); if (o.onchange) o.onchange(v); },
    });
    const btn = h('button', {
      type: 'button', class: 'ghost-btn sound-test', 'aria-pressed': 'false', text: tt('sound.test'),
      onclick: () => { if (previewBtn === btn) stopPreview(); else startPreview(sel.select.value, btn); },
    });
    return { el: h('div', { class: 'sound-picker' }, sel.el, btn), get: () => sel.select.value };
  }

  function makeVolumeControl() {
    const id = 'vol-' + (++ctlSeq);
    const slider = makeSlider({
      id, label: tt('sound.volume'), min: 0, max: 100, value: prefs().volume,
      onchange: (v, final) => {
        const a = v / 100;
        if (ringAudio) ringAudio.volume = a;
        if (previewAudio) previewAudio.volume = a;
        if (final) (host.savePrefs as any)({ ...prefs(), volume: v });
      },
    });
    return h('div', { class: 'volume-control' }, h('label', { class: 'field-label', for: id, text: tt('sound.volume') }), slider.el);
  }

  // ---- Alarmas: edición ----
  function commitAlarms() {
    const tz = ensurePrefsTimeZone() || browserTimeZone();
    host.saveAlarms((alarms.map as any)((a) => ({
      ...a,
      days: Array.isArray(a.days) ? [...a.days] : [],
      tz: a.tz || tz,
    })));
    if (built.clock) renderAlarms();
  }

  function nextText(a) {
    const next = Clock.nextOccurrence(a, Date.now());
    if (!next) return '';
    const d = new Date(next);
    const day = d.toLocaleDateString(locale(), { weekday: 'short' });
    return tt('alarm.next') + ' ' + day + ' ' + timeText(next) + ' · ' + Clock.formatRelative(next - Date.now(), lang());
  }

  // Próxima alarma de todas las activas (incluye posposiciones)
  function nextAlarmInfo(now) {
    let best = null;
    alarms.forEach((a) => {
      if (!a.enabled) return;
      const at = Clock.nextOccurrence(a, now);
      if (at && (!best || at < best.at)) best = { at, label: a.label };
    });
    local.snoozes.forEach((s) => {
      if (s.at > now && (!best || s.at < best.at)) best = { at: s.at, label: s.label };
    });
    return best;
  }

  // Tarjeta con la cuenta atrás hasta la próxima alarma (se actualiza cada segundo)
  const nextCards = new Set();
  function makeNextAlarmCard() {
    const card = h('div', { class: 'next-alarm' },
      h('span', { class: 'material-symbols-outlined next-alarm-ico', 'aria-hidden': 'true', text: 'alarm' }),
      h('div', { class: 'next-alarm-txt' },
        h('span', { class: 'next-alarm-label', text: tt('next.title') }),
        h('strong', { class: 'next-alarm-count' }),
        h('span', { class: 'next-alarm-detail' })));
    nextCards.add(card);
    updateNextAlarm(Date.now());
    return card;
  }
  function updateNextAlarm(now) {
    if (!nextCards.size) return;
    const info = nextAlarmInfo(now);
    nextCards.forEach((card) => {
      if (!(card as any).isConnected) { nextCards.delete(card); return; }
      const count = (card as any).querySelector('.next-alarm-count');
      const detail = (card as any).querySelector('.next-alarm-detail');
      (card as any).classList.toggle('is-empty', !info);
      if (!info) {
        count.textContent = '—';
        detail.textContent = tt('next.none');
        return;
      }
      count.textContent = (lang() === 'en' ? 'in ' : 'en ') + Clock.formatRemaining(info.at - now, lang());
      const d = new Date(info.at);
      detail.textContent = (info.label ? info.label + ' · ' : '') + d.toLocaleDateString(locale(), { weekday: 'short' }) + ' ' + timeText(info.at);
    });
  }

  function saveEditing(values) {
    const now = Date.now();
    let saved;
    if (editing.id) {
      const i = alarms.findIndex((a) => a.id === editing.id);
      if (i < 0) { editing = null; renderAlarms(); return; }
      alarms[i] = Clock.sanitizeAlarm({ ...alarms[i], ...values, enabled: true, armedAt: now });
      saved = alarms[i];
    } else {
      if (alarms.length >= Clock.MAX_ALARMS) { host.toast(tt('alarm.max'), 'error'); return; }
      saved = Clock.sanitizeAlarm({ ...values, enabled: true, armedAt: now });
      alarms.push(saved);
    }
    editing = null;
    stopPreview();
    commitAlarms();
    schedule();
    (host.toast as any)(tt('alarm.scheduled') + ' · ' + nextText(saved).replace(tt('alarm.next') + ' ', ''));
  }

  function toggleAlarm(a, on) {
    a.enabled = on;
    if (on) a.armedAt = Date.now();
    commitAlarms();
    schedule();
    const sw = els.alarmsPanel && els.alarmsPanel.querySelector('input[data-id="' + a.id + '"]');
    if (sw) sw.focus();
    (host.toast as any)(on ? tt('alarm.enabled') + ' · ' + nextText(a).replace(tt('alarm.next') + ' ', '') : tt('alarm.disabled'));
  }

  function askDelete(id) {
    confirmDeleteId = id;
    renderAlarms();
    const b = els.alarmsPanel.querySelector('[data-confirm]');
    if (b) b.focus();
    setTimeout(() => { if (confirmDeleteId === id) { confirmDeleteId = null; renderAlarms(); } }, 4000);
  }

  function deleteAlarm(id) {
    alarms = alarms.filter((a) => a.id !== id);
    confirmDeleteId = null;
    commitAlarms();
    schedule();
    host.toast((tt as any)('alarm.deleted'));
  }

  function renderAlarmEditor() {
    const cur = editing.id ? alarms.find((a) => a.id === editing.id) : null;
    const dayOrder = [1, 2, 3, 4, 5, 6, 0];
    const en = lang() === 'en';
    const names = en ? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] : ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
    const full = en ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      : ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const days = new Set(cur && !cur.date ? cur.days : []);
    let dateVal = cur && cur.date ? cur.date : '';
    const kindVal = 'alarm';
    let emailOn = cur ? !!cur.emailRemind : true;
    let emailHours = cur && cur.emailHoursBefore ? cur.emailHoursBefore : 1;
    const timeErr = h('p', { class: 'field-error', id: 'alTimeErr', role: 'alert' });
    const daysErr = h('p', { class: 'field-error', id: 'alDaysErr', role: 'alert' });
    const dateErr = h('p', { class: 'field-error', id: 'alDateErr', role: 'alert' });
    const tf = makeTimeField({
      id: 'alTime', value: cur ? cur.time : '07:00', h12: en, labelledBy: 'alTimeLbl', describedBy: 'alTimeErr',
      onchange: () => { timeErr.textContent = ''; },
    });
    els.alTimeField = tf;
    const dateInput = h('input', {
      type: 'date', id: 'alDate', class: 'field', value: dateVal,
      min: new Date().toISOString().slice(0, 10),
    });
    const dateWrap = h('div', { class: 'span-2', hidden: !dateVal && Clock.presetOf([...(cur ? cur.days : [])], cur && cur.date) !== 'dated' },
      h('label', { class: 'field-label', for: 'alDate', text: tt('alarm.date') }), dateInput, dateErr);
    const daysWrap = h('div', { class: 'span-2' },
      h('span', { class: 'field-label', id: 'alDaysLbl', text: tt('alarm.days') }),
      h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'alDaysLbl' }), daysErr);
    const chipsBox = daysWrap.querySelector('.chips');
    const syncChips = () => chips.forEach((c) => c.setAttribute('aria-pressed', days.has(+c.dataset.day) ? 'true' : 'false'));
    const updateRepeatUI = (preset) => {
      const dated = preset === 'dated';
      const once = preset === 'once';
      dateWrap.hidden = !dated;
      daysWrap.hidden = dated || once;
      emailBox.hidden = !(dated || once);
      if (!dated) dateInput.value = '';
      if (dated || once) days.clear();
      syncChips();
    };
    const repeat = makeSelect({
      id: 'alRepeat', value: Clock.presetOf([...(cur && !cur.date ? cur.days : [])], cur && cur.date),
      options: ['once', 'dated', 'daily', 'weekdays', 'weekends', 'custom'].map((v) => ({ value: v, label: tt('alarm.repeat.' + v) })),
      onchange: (v) => {
        if (v === 'custom') { updateRepeatUI(v); return; }
        if (v === 'dated') {
          days.clear();
          if (!dateInput.value) dateInput.value = new Date().toISOString().slice(0, 10);
          updateRepeatUI(v);
          return;
        }
        if (v === 'once') {
          days.clear();
          dateInput.value = '';
          updateRepeatUI(v);
          if (!emailOn) { emailOn = true; emailSwitch.input.checked = true; }
          return;
        }
        dateInput.value = '';
        days.clear();
        Clock.PRESET_DAYS[v].forEach((d) => days.add(d));
        updateRepeatUI(v);
        daysErr.textContent = '';
      },
    });
    const chips = dayOrder.map((d) => h('button', {
      type: 'button', class: 'chip chip-day', 'data-day': String(d), 'aria-pressed': days.has(d) ? 'true' : 'false', 'aria-label': full[d], text: names[d],
      onclick: (e) => {
        if (days.has(d)) days.delete(d); else days.add(d);
        e.currentTarget.setAttribute('aria-pressed', days.has(d) ? 'true' : 'false');
        daysErr.textContent = '';
        dateInput.value = '';
        repeat.select.value = Clock.presetOf([...days], '');
        updateRepeatUI(repeat.select.value);
      },
    }));
    chips.forEach((c) => chipsBox.append(c));
    const titleEl = h('h3', { text: cur ? tt('alarm.edit') : tt('alarm.add') });
    const label = h('input', {
      type: 'text', id: 'alLabel', class: 'field', maxlength: '60', autocomplete: 'off',
      value: cur ? cur.label : '', placeholder: tt('alarm.label.ph'),
    });
    els.alLabel = label;
    const sound = makeSoundPicker({ id: 'alSound', value: cur && cur.sound ? cur.sound : DEFAULT_ALARM_SOUND });
    const emailHoursSel = makeSelect({
      id: 'alEmailHours', value: String(emailHours),
      options: [
        { value: '1', label: '1 h' }, { value: '2', label: '2 h' }, { value: '3', label: '3 h' },
        { value: '6', label: '6 h' }, { value: '12', label: '12 h' }, { value: '24', label: '24 h' },
        { value: '48', label: '48 h' },
      ],
      onchange: (v) => { emailHours = +v || 3; },
    });
    const emailSwitch = makeSwitch({
      checked: emailOn, label: tt('alarm.email'),
      onchange: (on) => { emailOn = on; },
    });
    const emailHelp = h('a', {
      href: '../docs/help/clock.html',
      target: '_blank',
      rel: 'noopener',
      class: 'icon-btn',
      title: tt('help'),
      'aria-label': tt('help'),
      style: 'width:22px;height:22px;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;margin-left:4px',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); window.open('../docs/help/clock.html', '_blank', 'noopener'); }
    }, h('span', { class: 'material-symbols-outlined', style: 'font-size:16px', text: 'help' }));
    const emailBox = h('div', { class: 'span-2 alarm-email-box' },
      h('div', { class: 'tools-row tools-row-between' },
        h('span', { class: 'field-label', style: 'display:inline-flex;align-items:center' }, tt('alarm.email'), emailHelp), emailSwitch.el),
      h('label', { class: 'field-label', for: 'alEmailHours', text: tt('alarm.email.hours') }), emailHoursSel.el);
    updateRepeatUI(repeat.select.value);
    const submit = () => {
      const time = tf.get();
      if (!time) {
        tf.setInvalid();
        timeErr.textContent = tt('alarm.invalidTime');
        tf.focus();
        return;
      }
      const preset = repeat.select.value;
      let outDate = '';
      let outDays = [];
      if (preset === 'dated') {
        outDate = dateInput.value || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(outDate)) {
          dateErr.textContent = tt('alarm.date.invalid');
          dateInput.focus();
          return;
        }
      } else if (preset === 'once') {
        outDays = [];
      } else if (preset === 'custom') {
        if (days.size === 0) {
          daysErr.textContent = tt('alarm.pickDays');
          chips[0].focus();
          return;
        }
        outDays = [...days];
      } else {
        outDays = [...(Clock.PRESET_DAYS[preset] || [])];
      }
      const oneShot = preset === 'once' || preset === 'dated';
      saveEditing({
        time,
        label: label.value,
        days: outDays,
        date: outDate,
        kind: 'alarm',
        sound: sound.get(),
        emailRemind: oneShot && emailOn,
        emailHoursBefore: oneShot && emailOn ? emailHours : 0,
        emailSentAt: 0,
      });
    };
    return h('form', { class: 'alarm-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
      titleEl,
      h('div', { class: 'form-grid' },
        h('div', { class: 'span-2' }, h('span', { class: 'field-label', id: 'alTimeLbl', text: tt('alarm.time') }), tf.el, timeErr),
        h('div', { class: 'span-2' }, h('label', { class: 'field-label', for: 'alRepeat', text: tt('alarm.repeat') }), repeat.el),
        dateWrap,
        daysWrap,
        h('div', { class: 'span-2' }, h('label', { class: 'field-label', for: 'alLabel', text: tt('alarm.label') }), label),
        h('div', { class: 'span-2' }, h('label', { class: 'field-label', for: 'alSound', text: tt('alarm.sound') }), sound.el),
        emailBox),
      h('div', { class: 'tools-row' },
        h('button', { type: 'submit', class: 'primary-btn', text: tt('alarm.save') }),
        h('button', { type: 'button', class: 'ghost-btn', text: tt('alarm.cancel'), onclick: () => { editing = null; stopPreview(); renderAlarms(); } })));
  }

  function notifStatus() {
    if (!('Notification' in window)) return h('p', { class: 'tools-note', text: tt('notif.unsupported') });
    const p = Notification.permission;
    if (p === 'granted') return h('p', { class: 'tools-note', text: '✓ ' + tt('notif.granted') });
    if (p === 'denied') return h('p', { class: 'tools-note', text: tt('notif.denied') });
    return h('div', { class: 'tools-row' },
      h('span', { class: 'tools-note', text: tt('notif.default') }),
      h('button', {
        type: 'button', class: 'ghost-btn', text: tt('notif.ask'),
        onclick: () => {
          Promise.resolve(Notification.requestPermission()).then(() => { unlockAudio(); renderAlarms(); }).catch(() => renderAlarms());
        },
      }));
  }

  // Estado del audio: el navegador solo permite sonar tras una interacción; se informa y se puede comprobar
  function audioStatus() {
    if (audioState === 'ready' && !soundBlocked) {
      return h('div', { class: 'tools-row' },
        h('span', { class: 'tools-note', text: '✓ ' + tt('sound.ready') }),
        h('button', { type: 'button', class: 'ghost-btn', text: tt('sound.check'), onclick: checkSoundNow }));
    }
    return h('div', { class: 'tools-row' },
      h('span', { class: 'tools-note', text: audioState === 'blocked' || soundBlocked ? tt('sound.blockedNote') : tt('sound.needsGesture') }),
      h('button', { type: 'button', class: 'primary-btn', text: tt('sound.enable'), onclick: checkSoundNow }));
  }
  // Pulsar (gesto del usuario) desbloquea el audio y reproduce un aviso corto para comprobarlo
  function checkSoundNow() {
    stopPreview();
    ensureAudio();
    const c = audioCtx;
    if (c && c.state === 'suspended') c.resume().catch(() => {});
    const a = audioFor(validSound(DEFAULT_ALARM_SOUND, DEFAULT_ALARM_SOUND), false);
    const fallback = () => { const ok = beepOnce(); if (ok) { setAudioState('ready'); host.toast((tt as any)('sound.worked')); } else { setAudioState('blocked'); host.toast(tt('sound.blocked'), 'error'); } };
    if (!a) { fallback(); return; }
    a.onerror = () => { host.toast(tt('sound.missing'), 'error'); fallback(); };
    a.play().then(() => {
      setAudioState('ready');
      host.toast((tt as any)('sound.worked'));
      setTimeout(() => { try { a.pause(); } catch (_) { /* detenido */ } }, 1800);
    }).catch(() => { setAudioState('blocked'); host.toast(tt('sound.blocked'), 'error'); });
    primeAudio();
  }

  function renderAlarms() {
    if (!els.alarmsPanel) return;
    try { ensurePrefsTimeZone(); } catch (_) {}
    const p = els.alarmsPanel;
    p.replaceChildren();
    if (editing) {
      p.append(renderAlarmEditor());
      return;
    }
    p.append(h('div', { class: 'tools-row tools-row-between' },
      h('h3', { text: tt('tab.alarms') }),
      h('button', { type: 'button', class: 'primary-btn', onclick: () => { editing = { id: null }; renderAlarms(); els.alTimeField && els.alTimeField.focus(); }, text: tt('alarm.add') })));
    if (!alarms.length) p.append(h('p', { class: 'tools-empty', text: tt('alarm.empty') }));
    const ul = h('ul', { class: 'alarm-list' });
    [...alarms].sort((a, b) => a.time.localeCompare(b.time)).forEach((a) => {
      const sw = makeSwitch({
        dataId: a.id, checked: a.enabled, label: tt('alarm.toggle') + ': ' + a.time + ' ' + (a.label || ''),
        onchange: (on) => toggleAlarm(a, on),
      });
      const confirming = confirmDeleteId === a.id;
      ul.append(h('li', { class: 'alarm-item' + (a.enabled ? '' : ' off'), 'data-id': a.id },
        h('div', { class: 'alarm-main' },
          h('span', { class: 'alarm-time', text: a.time }),
          h('span', { class: 'alarm-meta', text: (a.label ? a.label + ' · ' : '') + Clock.describeDays(a.days, lang(), a.date) + ' · ' + soundName(validSound(a.sound, DEFAULT_ALARM_SOUND)) + (a.emailRemind ? (lang() === 'en' ? ' · Email' : ' · Correo') : '') }),
          h('span', { class: 'alarm-next', text: a.enabled ? nextText(a) : tt('alarm.off') })),
        h('div', { class: 'alarm-actions' },
          sw.el,
          h('button', { type: 'button', class: 'ghost-btn', text: tt('alarm.edit.btn'), onclick: () => { editing = { id: a.id }; renderAlarms(); els.alTimeField.focus(); } }),
          confirming
            ? h('button', { type: 'button', class: 'ghost-btn danger', 'data-confirm': '1', text: tt('alarm.confirmDelete'), onclick: () => deleteAlarm(a.id) })
            : h('button', { type: 'button', class: 'ghost-btn danger', text: tt('alarm.delete'), onclick: () => askDelete(a.id) }))));
    });
    p.append(ul);
    p.append(makeVolumeControl());
    p.append(audioStatus());
    p.append(notifStatus());
  }

  function updateNextTexts() {
    els.alarmsPanel.querySelectorAll('.alarm-item').forEach((li) => {
      const a = alarms.find((x) => x.id === li.dataset.id);
      const span = li.querySelector('.alarm-next');
      if (!a || !span) return;
      const txt = a.enabled ? nextText(a) : tt('alarm.off');
      if (span.textContent !== txt) span.textContent = txt;
    });
  }

  // ---- Cronómetro ----
  function swSave(next) { local.sw = next; persist(); renderStopwatch(); startRaf(); }

  function renderStopwatch() {
    if (!els.swPanel) return;
    const s = local.sw;
    els.swPanel.replaceChildren();
    els.swDisplay = h('div', { class: 'big-time', role: 'timer', 'aria-live': 'off', text: Clock.formatStopwatch(Clock.swElapsed(s, Date.now())) });
    const startLabel = s.status === 'running' ? tt('sw.pause') : (s.status === 'paused' ? tt('sw.resume') : tt('sw.start'));
    const buttons = h('div', { class: 'tools-row tools-center' },
      h('button', {
        type: 'button', class: 'primary-btn', text: startLabel,
        onclick: () => swSave(s.status === 'running' ? Clock.swPause(s, Date.now()) : Clock.swStart(s, Date.now())),
      }),
      h('button', { type: 'button', class: 'ghost-btn', text: tt('sw.lap'), disabled: s.status !== 'running', onclick: () => swSave(Clock.swLap(s, Date.now())) }),
      h('button', { type: 'button', class: 'ghost-btn', text: tt('sw.reset'), disabled: s.status === 'idle', onclick: () => swSave(Clock.swReset()) }));
    els.swPanel.append(els.swDisplay, buttons);
    if (!s.laps.length) {
      els.swPanel.append(h('p', { class: 'tools-empty', text: tt('sw.noLaps') }));
    } else {
      const table = h('table', { class: 'lap-table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col', text: tt('sw.lapN') }), h('th', { scope: 'col', text: tt('sw.split') }), h('th', { scope: 'col', text: tt('sw.total') }))),
        h('tbody', null, s.laps.map((l) => h('tr', null, h('td', { text: '#' + l.n }), h('td', { text: Clock.formatStopwatch(l.split) }), h('td', { text: Clock.formatStopwatch(l.total) })))));
      els.swPanel.append(h('div', { class: 'lap-wrap' }, table));
    }
  }

  function swFrame() {
    rafId = 0;
    if (visibleView !== 'clock' || local.tab !== 'stopwatch' || document.hidden) return;
    if (els.swDisplay) els.swDisplay.textContent = Clock.formatStopwatch(Clock.swElapsed(local.sw, Date.now()));
    if (local.sw.status === 'running') rafId = requestAnimationFrame(swFrame);
  }
  function startRaf() {
    if (!rafId && visibleView === 'clock' && local.tab === 'stopwatch' && local.sw.status === 'running') rafId = requestAnimationFrame(swFrame);
  }

  // ---- Temporizador ----
  function tmSave(next) { local.tm = next; persist(); renderTimer(); schedule(); }

  function renderTimer() {
    if (!els.tmPanel) return;
    const s = local.tm;
    const idle = s.status === 'idle';
    const t = Math.round(s.duration / 1000);
    const err = h('p', { class: 'field-error tools-center', id: 'tmErr', role: 'alert' });
    const presetBtns = [];
    let steppers = null;
    const getMs = () => (steppers.h.get() * 3600 + steppers.m.get() * 60 + steppers.s.get()) * 1000;
    const paintPresets = () => {
      const ms = getMs();
      presetBtns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.ms === String(ms) ? 'true' : 'false'));
      err.textContent = '';
    };
    const mk = (id, label, max, v) => makeStepper({ id, label, min: 0, max, value: v, disabled: !idle, onchange: paintPresets });
    steppers = { h: mk('tmH', tt('tm.hours'), 99, Math.floor(t / 3600)), m: mk('tmM', tt('tm.minutes'), 59, Math.floor(t / 60) % 60), s: mk('tmS', tt('tm.seconds'), 59, t % 60) };
    const setAll = (ms) => {
      const x = Math.round(ms / 1000);
      steppers.h.set(Math.floor(x / 3600));
      steppers.m.set(Math.floor(x / 60) % 60);
      steppers.s.set(x % 60);
    };
    [1, 5, 10, 25].forEach((m) => presetBtns.push(h('button', {
      type: 'button', class: 'chip', disabled: !idle, 'data-ms': String(m * 60000), 'aria-pressed': 'false', text: m + ' ' + tt('min'),
      onclick: () => { setAll(m * 60000); paintPresets(); },
    })));
    paintPresets();

    els.tmDisplay = h('div', { class: 'big-time', role: 'timer', 'aria-live': 'off', text: Clock.formatCountdown(Clock.tmRemaining(s, Date.now())) });
    els.tmBar = h('div', { class: 'tm-bar-fill' });
    els.tmStatus = h('p', { class: 'tools-note tools-center', 'aria-live': 'polite', text: tt('tm.status.' + s.status) });
    const startLabel = s.status === 'running' ? tt('tm.pause') : (s.status === 'paused' ? tt('tm.resume') : tt('tm.start'));
    const buttons = h('div', { class: 'tools-row tools-center' },
      h('button', {
        type: 'button', class: 'primary-btn', text: startLabel, disabled: s.status === 'done',
        onclick: () => {
          if (s.status === 'running') { tmSave(Clock.tmPause(s, Date.now())); return; }
          if (s.status === 'idle') {
            const d = getMs();
            if (d <= 0) { err.textContent = tt('tm.zero'); steppers.s.input.focus(); return; }
            tmSave(Clock.tmStart(Clock.tmSetDuration(s, d), Date.now()));
            unlockAudio();
            return;
          }
          tmSave(Clock.tmStart(s, Date.now()));
        },
      }),
      h('button', { type: 'button', class: 'ghost-btn', text: tt('tm.reset'), disabled: s.status === 'idle', onclick: () => { tmSave(Clock.tmReset(s)); } }));
    const timerSound = makeSoundPicker({
      id: 'tmSound', value: prefs().timerSound,
      onchange: (v) => (host.savePrefs as any)({ ...prefs(), timerSound: v }),
    });
    els.tmPanel.replaceChildren(
      els.tmDisplay, h('div', { class: 'tm-bar', 'aria-hidden': 'true' }, els.tmBar), els.tmStatus,
      h('div', { class: 'tm-inputs' }, steppers.h.el, steppers.m.el, steppers.s.el),
      h('div', { class: 'chips tools-center', role: 'group', 'aria-label': tt('tm.presets') }, presetBtns),
      err, buttons,
      h('div', { class: 'tm-sound' },
        h('label', { class: 'field-label', for: 'tmSound', text: tt('tm.sound') }), timerSound.el, makeVolumeControl()));
    updateTmDisplay();
  }

  function updateTmDisplay() {
    clearTimeout(tmDisplayTimer);
    tmDisplayTimer = 0;
    if (!els.tmDisplay) return;
    const s = local.tm;
    const rem = Clock.tmRemaining(s, Date.now());
    els.tmDisplay.textContent = Clock.formatCountdown(rem);
    if (els.tmBar) els.tmBar.style.width = (s.duration > 0 ? Math.max(0, Math.min(100, (rem / s.duration) * 100)) : 0) + '%';
    if (s.status === 'running' && visibleView === 'clock' && local.tab === 'timer' && !document.hidden) {
      tmDisplayTimer = setTimeout(updateTmDisplay, (rem % 1000) + 10);
    }
  }

  // ---- Reloj ----
  function renderLive(now) {
    if (local.tab === 'clock' && els.clockTime) {
      const d = new Date(now);
      els.clockTime.textContent = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: lang() === 'en' });
      const rawDate = d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const dateTxt = rawDate.charAt(0).toUpperCase() + rawDate.slice(1);
      if (els.clockDate.textContent !== dateTxt) els.clockDate.textContent = dateTxt;
    }
    if (local.tab === 'alarms' && !editing && els.alarmsPanel) updateNextTexts();
    updateNextAlarm(now);
  }

  const groupOf = (tab) => (tab === 'stopwatch' || tab === 'timer' ? 'timer' : tab);
  const tabFor = (n) => (n === 'timer' ? (local.tab === 'stopwatch' ? 'stopwatch' : 'timer') : n);

  function setTab(tab, focus) {
    local.tab = tab;
    persist();
    const group = groupOf(tab);
    ['clock', 'alarms', 'timer'].forEach((n) => {
      const btn = els.tabs[n];
      const on = n === group;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      els.panels[n].hidden = !on;
    });
    els.swPanel.hidden = tab !== 'stopwatch';
    els.tmPanel.hidden = tab !== 'timer';
    Object.keys(els.sub).forEach((k) => els.sub[k].setAttribute('aria-pressed', k === tab ? 'true' : 'false'));
    els.pencil.hidden = group !== 'clock';
    if (group !== 'clock' && planner.isEditing()) { planner.setEdit(false); syncPencil(); }
    if (focus) els.tabs[group].focus();
    if (tab === 'alarms') renderAlarms();
    if (tab === 'stopwatch') { renderStopwatch(); startRaf(); }
    if (tab === 'timer') { renderTimer(); }
    if (group === 'clock') planner.render();
    renderLive(Date.now());
    schedule();
  }

  function syncPencil() {
    const on = planner.isEditing();
    els.pencil.classList.toggle('active', on);
    els.pencil.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.pencil.title = tt(on ? 'planner.done' : 'planner.edit');
    els.pencil.setAttribute('aria-label', els.pencil.title);
  }

  function tzText() {
    const z = Clock.tzInfo(new Date());
    return tt('clock.tz') + ': ' + (z.name ? z.name + ' (' + z.offset + ')' : z.offset);
  }

  function buildClock() {
    const root = document.getElementById('view-clock');
    if (!root || built.clock) return;
    built.clock = true;
    els.clockTime = h('span', { class: 'pl-live-time', text: '--:--:--' });
    els.clockDate = h('span', { class: 'pl-live-date' });
    els.clockTz = h('span', { class: 'tools-note', text: tzText() });
    els.alarmsPanel = h('div');
    els.swPanel = h('div');
    els.tmPanel = h('div');
    els.sub = {};
    const subBar = h('div', { class: 'pl-seg pl-sub', role: 'group', 'aria-label': tt('tab.timer') });
    ['stopwatch', 'timer'].forEach((k) => {
      els.sub[k] = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => setTab(k, false) });
      subBar.append(els.sub[k]);
    });
    els.panels = {
      clock: h('div', { role: 'tabpanel', id: 'panel-clock', 'aria-labelledby': 'tab-clock', class: 'tools-panel' },
        h('div', { class: 'pl-live' }, els.clockTime, els.clockDate, els.clockTz), planner.el),
      alarms: h('div', { role: 'tabpanel', id: 'panel-alarms', 'aria-labelledby': 'tab-alarms', class: 'tools-panel' }, els.alarmsPanel),
      timer: h('div', { role: 'tabpanel', id: 'panel-timer', 'aria-labelledby': 'tab-timer', class: 'tools-panel' }, subBar, els.swPanel, els.tmPanel),
    };
    const names = ['clock', 'alarms', 'timer'];
    els.tabs = {};
    els.pencil = h('button', { type: 'button', class: 'icon-btn pl-pencil', 'aria-pressed': 'false', onclick: () => { planner.toggleEdit(); syncPencil(); } }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'edit' }));
    const list = h('div', { class: 'tools-tabs', role: 'tablist', 'aria-label': tt('clock.title') });
    names.forEach((n, i) => {
      const b = h('button', {
        type: 'button', role: 'tab', id: 'tab-' + n, 'aria-controls': 'panel-' + n, class: 'tools-tab',
        onclick: () => setTab(tabFor(n), false),
        onkeydown: (e) => {
          let j = null;
          if (e.key === 'ArrowRight') j = (i + 1) % names.length;
          else if (e.key === 'ArrowLeft') j = (i + names.length - 1) % names.length;
          else if (e.key === 'Home') j = 0;
          else if (e.key === 'End') j = names.length - 1;
          if (j !== null) { e.preventDefault(); setTab(tabFor(names[j]), true); }
        },
      });
      els.tabs[n] = b;
      list.append(b);
    });
    list.append(h('span', { class: 'grow' }), els.pencil);
    root.replaceChildren(h('div', { class: 'tools-wrap pl-wrap' }, h('h1', { class: 'tools-title', id: 'clockTitle' }), list, ...names.map((n) => els.panels[n])));
    labelTabs();
    renderAlarms();
    renderStopwatch();
    renderTimer();
    setTab(local.tab, false);
  }

  function labelTabs() {
    if (!built.clock) return;
    ['clock', 'alarms', 'timer'].forEach((n) => { els.tabs[n].textContent = tt('tab.' + n); });
    els.sub.stopwatch.textContent = tt('tab.stopwatch');
    els.sub.timer.textContent = tt('tab.countdown');
    const title = document.getElementById('clockTitle');
    if (title) title.textContent = tt('clock.title');
    if (els.clockTz) els.clockTz.textContent = tzText();
    syncPencil();
    planner.render();
  }

  // ---- Calculadora ----
  let calc = { mode: 'basic', angle: 'deg', memory: 0, history: [] };
  let calcInv = false;
  let calcJust = false;
  let calcResult = null;
  let calcError = null;
  const keyDefs = new Map();

  const OPS_RE = /^[+\-−×÷^%!]/;
  const decChar = () => (lang() === 'en' ? '.' : ',');
  const fmt = (n) => Calc.formatNumber(n, decChar());
  const calcOpts = () => ({ angle: calc.angle, ans: calc.history.length ? calc.history[0].value : 0 });
  const plainNumber = (n) => (/e/i.test(String(n)) ? n.toFixed(12).replace(/\.?0+$/, '') : String(n));

  const BASIC_KEYS = [
    { id: 'clear', l: 'C', k: 'fn', a: ['Borrar todo', 'Clear all'] },
    { id: 'back', l: '⌫', k: 'fn', a: ['Borrar el último carácter', 'Delete last character'] },
    { ins: '%', l: '%', k: 'fn', a: ['Porcentaje', 'Percent'] },
    { ins: '÷', l: '÷', k: 'op', a: ['Dividir', 'Divide'] },
    { ins: '7', l: '7' }, { ins: '8', l: '8' }, { ins: '9', l: '9' },
    { ins: '×', l: '×', k: 'op', a: ['Multiplicar', 'Multiply'] },
    { ins: '4', l: '4' }, { ins: '5', l: '5' }, { ins: '6', l: '6' },
    { ins: '−', l: '−', k: 'op', a: ['Restar', 'Subtract'] },
    { ins: '1', l: '1' }, { ins: '2', l: '2' }, { ins: '3', l: '3' },
    { ins: '+', l: '+', k: 'op', a: ['Sumar', 'Add'] },
    { id: 'neg', l: '±', k: 'fn', a: ['Cambiar signo', 'Toggle sign'] },
    { ins: '0', l: '0' },
    { id: 'dot', l: '.', a: ['Punto decimal', 'Decimal point'] },
    { id: 'eval', l: '=', k: 'eq', a: ['Calcular', 'Calculate'] },
  ];
  const SCI_KEYS = [
    { id: 'inv', l: '2nd', k: 'fn', a: ['Segunda función', 'Second function'] },
    { ins: 'π', l: 'π', a: ['Pi', 'Pi'] },
    { ins: 'e', l: 'e', a: ['Número e', 'Euler number e'] },
    { ins: 'ans', l: 'ANS', a: ['Último resultado', 'Last result'] },
    { f: 'sin(', fi: 'asin(', l: 'sin', li: 'sin⁻¹', a: ['Seno', 'Sine'], ai: ['Arcoseno', 'Inverse sine'] },
    { f: 'cos(', fi: 'acos(', l: 'cos', li: 'cos⁻¹', a: ['Coseno', 'Cosine'], ai: ['Arcocoseno', 'Inverse cosine'] },
    { f: 'tan(', fi: 'atan(', l: 'tan', li: 'tan⁻¹', a: ['Tangente', 'Tangent'], ai: ['Arcotangente', 'Inverse tangent'] },
    { ins: '!', l: 'x!', a: ['Factorial', 'Factorial'] },
    { f: 'ln(', fi: 'exp(', l: 'ln', li: 'eˣ', a: ['Logaritmo natural', 'Natural logarithm'], ai: ['e elevado a x', 'e to the power x'] },
    { f: 'log(', fi: '10^', l: 'log', li: '10ˣ', a: ['Logaritmo decimal', 'Base-10 logarithm'], ai: ['10 elevado a x', '10 to the power x'] },
    { ins: '^', l: 'xʸ', a: ['Potencia', 'Power'] },
    { ins: 'abs(', l: '|x|', a: ['Valor absoluto', 'Absolute value'] },
    { f: 'sqrt(', fi: '^2', l: '√', li: 'x²', a: ['Raíz cuadrada', 'Square root'], ai: ['Al cuadrado', 'Squared'] },
    { f: 'cbrt(', fi: '^3', l: '∛', li: 'x³', a: ['Raíz cúbica', 'Cube root'], ai: ['Al cubo', 'Cubed'] },
    { ins: 'nroot(', l: 'ʸ√x', a: ['Raíz n-ésima: nroot(x, n)', 'Nth root: nroot(x, n)'] },
    { ins: '^(−1)', l: '1/x', a: ['Inverso', 'Reciprocal'] },
  ];
  const MEM_KEYS = [
    { id: 'mc', l: 'MC', a: ['Borrar memoria', 'Clear memory'] },
    { id: 'mr', l: 'MR', a: ['Recuperar memoria', 'Recall memory'] },
    { id: 'mplus', l: 'M+', a: ['Sumar a la memoria', 'Add to memory'] },
    { id: 'mminus', l: 'M−', a: ['Restar de la memoria', 'Subtract from memory'] },
    { ins: '(', l: '(', a: ['Abrir paréntesis', 'Open parenthesis'] },
    { ins: ')', l: ')', a: ['Cerrar paréntesis', 'Close parenthesis'] },
  ];

  // Estado guardado en la cuenta: modo, unidad angular, memoria e historial
  function loadCalc() {
    const raw = host.getCalc() || {};
    const history = Array.isArray(raw.history)
      ? raw.history.filter((e) => e && typeof e.expr === 'string' && Number.isFinite(+e.value)).slice(0, 30)
        .map((e) => ({ expr: Calc.normalizeInput(e.expr), value: +e.value, angle: e.angle === 'rad' ? 'rad' : 'deg' }))
      : [];
    calc = {
      mode: raw.mode === 'sci' ? 'sci' : 'basic',
      angle: raw.angle === 'rad' ? 'rad' : 'deg',
      memory: Number.isFinite(+raw.memory) ? +raw.memory : 0,
      history,
    };
  }
  function saveCalc() {
    (host.saveCalc as any)({ mode: calc.mode, angle: calc.angle, memory: calc.memory, history: calc.history });
  }

  // Texto con el que continúa una operación tras pulsar =
  function continuation() {
    const v = calcResult;
    const s = String(v);
    return /e/i.test(s) || Math.abs(v) >= 1e15 || (v !== 0 && Math.abs(v) < 1e-9) ? 'ans' : s;
  }

  function prepareInsert(text) {
    const inp = els.calcInput;
    if (calcJust) {
      inp.value = OPS_RE.test(text) ? continuation() : '';
      inp.setSelectionRange(inp.value.length, inp.value.length);
      calcJust = false;
    }
    calcError = null;
  }

  function afterEdit() {
    calcJust = false;
    calcError = null;
    renderCalc();
  }

  // Inserta en la posición del cursor; con selección, las funciones la envuelven: sin(selección)
  function insertText(raw, wrapSel?) {
    const inp = els.calcInput;
    const text = Calc.normalizeInput(raw);
    if (!text) return;
    prepareInsert(text);
    let s = inp.selectionStart;
    const e = inp.selectionEnd;
    let rep = text;
    if (wrapSel && s !== e && text.endsWith('(')) {
      rep = text + inp.value.slice(s, e) + ')';
    } else if (s === e && text.length === 1 && '+−×÷^'.includes(text)) {
      const prev = inp.value[s - 1];
      // Un operador nuevo sustituye al anterior (salvo el signo menos tras × ÷ ^)
      if (prev && '+−-×÷^'.includes(prev) && !(text === '−' && '×÷^'.includes(prev))) s -= 1;
    }
    inp.setRangeText(rep, s, e, 'end');
    afterEdit();
  }

  function clearAll() {
    els.calcInput.value = '';
    calcJust = false;
    calcResult = null;
    calcError = null;
    renderCalc();
  }

  function doBack() {
    const inp = els.calcInput;
    let s = inp.selectionStart;
    const e = inp.selectionEnd;
    if (s === e) {
      if (s === 0) return;
      s -= 1;
    }
    inp.setRangeText('', s, e, 'end');
    afterEdit();
  }

  function doDot() {
    const inp = els.calcInput;
    if (calcJust) { inp.value = ''; calcJust = false; }
    const before = inp.value.slice(0, inp.selectionStart);
    const m = /[0-9.]*$/.exec(before)[0];
    if (m.includes('.')) return;
    insertText(m === '' ? '0.' : '.');
  }

  function doNeg() {
    const inp = els.calcInput;
    if (calcJust) { inp.value = continuation(); calcJust = false; }
    inp.value = Calc.toggleSign(inp.value);
    inp.setSelectionRange(inp.value.length, inp.value.length);
    afterEdit();
  }

  function pushHistory(expr, value) {
    const last = calc.history[0];
    if (!last || last.expr !== expr || last.value !== value) calc.history.unshift({ expr, value, angle: calc.angle });
    calc.history = calc.history.slice(0, 30);
    saveCalc();
  }

  function evaluateNow() {
    const inp = els.calcInput;
    const expr = Calc.completeExpr(inp.value);
    if (!expr) return;
    const r = Calc.evaluate(expr, calcOpts());
    if (!r.ok) { calcError = r.code; calcJust = false; renderCalc(); return; }
    inp.value = expr;
    calcResult = r.value;
    calcJust = true;
    calcError = null;
    pushHistory(expr, r.value);
    renderCalc();
  }

  // Valor actual: resultado mostrado, o el de la expresión en curso
  function currentValue() {
    if (calcJust && calcResult != null) return calcResult;
    const r = Calc.evaluate(Calc.completeExpr(els.calcInput.value), calcOpts());
    return r.ok ? r.value : null;
  }

  function memOp(kind) {
    if (kind === 'mc') {
      calc.memory = 0;
    } else if (kind === 'mr') {
      insertText(calc.memory < 0 ? '(' + plainNumber(calc.memory) + ')' : plainNumber(calc.memory));
      return;
    } else {
      const v = currentValue();
      if (v === null) { host.toast(tt('calc.mem.none'), 'error'); return; }
      calc.memory = Calc.roundResult(calc.memory + (kind === 'mplus' ? v : -v));
      (host.toast as any)(tt('calc.mem.badge') + ': ' + fmt(calc.memory));
    }
    saveCalc();
    renderCalc();
  }

  function onKey(def) {
    switch (def.id) {
      case 'clear': clearAll(); return;
      case 'back': doBack(); return;
      case 'neg': doNeg(); return;
      case 'dot': doDot(); return;
      case 'eval': evaluateNow(); return;
      case 'inv': calcInv = !calcInv; paintKeys(); return;
      case 'mc': case 'mr': case 'mplus': case 'mminus': memOp(def.id); return;
      default: break;
    }
    if (def.f) insertText(calcInv && def.fi ? def.fi : def.f, true);
    else if (def.ins) insertText(def.ins, def.ins.endsWith('('));
  }

  const keyLabel = (def) => (calcInv && def.li ? def.li : def.l);
  const keyAria = (def) => {
    const pair = calcInv && def.ai ? def.ai : def.a;
    return pair ? pair[lang() === 'en' ? 1 : 0] : null;
  };

  function makeKey(def) {
    const b = h('button', { type: 'button', class: 'calc-key' + (def.k ? ' ' + def.k : '') });
    keyDefs.set(b, def);
    b.addEventListener('click', (e) => {
      onKey(def);
      if (e.detail > 0 && els.calcInput) els.calcInput.focus({ preventScroll: true });
    });
    return b;
  }

  // Etiquetas y estados de las teclas (2nd, memoria)
  function paintKeys() {
    if (!els.calcCard) return;
    els.calcCard.querySelectorAll('.calc-key').forEach((b) => {
      const def = keyDefs.get(b);
      if (!def) return;
      b.textContent = keyLabel(def);
      const a = keyAria(def);
      if (a) b.setAttribute('aria-label', a);
      if (def.id === 'inv') b.setAttribute('aria-pressed', calcInv ? 'true' : 'false');
      if (def.id === 'mc' || def.id === 'mr') b.disabled = calc.memory === 0;
    });
  }

  function renderCalc() {
    if (!els.calcInput) return;
    const expr = els.calcInput.value;
    let text = '';
    let kind = 'idle';
    let value = null;
    if (calcError) {
      text = tt('calc.err.' + calcError);
      kind = 'error';
    } else if (calcJust && calcResult != null) {
      text = fmt(calcResult);
      kind = 'final';
      value = calcResult;
    } else {
      const pv = Calc.previewOf(expr, calcOpts());
      if (pv !== null) { text = fmt(pv); kind = 'preview'; value = pv; }
      else if (expr === '') text = '0';
      else {
        const plain = Calc.evaluate(Calc.completeExpr(expr), calcOpts());
        if (plain.ok) { text = fmt(plain.value); kind = 'preview'; value = plain.value; }
      }
    }
    const out = els.calcResult;
    out.textContent = text;
    out.className = 'calc-result is-' + kind + (text.length > 22 ? ' is-xlong' : text.length > 13 ? ' is-long' : '');
    els.calcCopy.disabled = value === null;
    els.calcMem.hidden = calc.memory === 0;
    els.calcMem.textContent = 'M';
    els.calcMem.setAttribute('aria-label', tt('calc.mem.badge') + ': ' + fmt(calc.memory));
    els.calcMem.title = tt('calc.mem.badge') + ': ' + fmt(calc.memory);
    paintKeys();
    renderHistory();
  }

  function renderHistory() {
    const list = els.calcHist;
    list.replaceChildren();
    els.calcHistClear.hidden = calc.history.length === 0;
    if (!calc.history.length) {
      list.append(h('li', { class: 'tools-empty', text: tt('calc.noHistory') }));
      return;
    }
    calc.history.forEach((e) => {
      const hasTrig = /(sin|cos|tan|sen)/i.test(e.expr);
      list.append(h('li', { class: 'calc-hist-row' },
        h('button', {
          type: 'button', class: 'calc-hist-item', 'aria-label': tt('calc.hist.reuse') + ': ' + e.expr,
          onclick: () => {
            els.calcInput.value = e.expr;
            if (hasTrig && e.angle !== calc.angle) { calc.angle = e.angle; els.angleSeg.set(e.angle); saveCalc(); }
            calcJust = false;
            calcError = null;
            renderCalc();
            els.calcInput.focus({ preventScroll: true });
          },
        }, h('span', { class: 'calc-hist-expr', text: e.expr }), hasTrig ? h('span', { class: 'calc-hist-tag', text: e.angle.toUpperCase() }) : null),
        h('button', {
          type: 'button', class: 'calc-hist-val', 'aria-label': tt('calc.hist.insert') + ': ' + fmt(e.value), text: fmt(e.value),
          onclick: () => { insertText(e.value < 0 ? '(' + plainNumber(e.value) + ')' : plainNumber(e.value)); els.calcInput.focus({ preventScroll: true }); },
        })));
    });
  }

  function copyResult() {
    const v = currentValue();
    if (v === null) return;
    Promise.resolve(navigator.clipboard && navigator.clipboard.writeText(Calc.formatNumber(v, '.')))
      .then(() => host.toast((tt as any)('calc.copied'))).catch(() => host.toast(tt('calc.copyFail'), 'error'));
  }

  function pasteClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) { host.toast(tt('calc.pasteFail'), 'error'); return; }
    navigator.clipboard.readText().then((t) => {
      const clean = Calc.normalizeInput(t).trim();
      if (!clean) { host.toast(tt('calc.pasteBad'), 'error'); return; }
      insertText(clean);
      els.calcInput.focus({ preventScroll: true });
    }).catch(() => host.toast(tt('calc.pasteFail'), 'error'));
  }

  function buildCalc() {
    const root = document.getElementById('view-calculator');
    if (!root || built.calculator) return;
    built.calculator = true;
    loadCalc();
    keyDefs.clear();
    const en = lang() === 'en';

    const input = h('input', {
      type: 'text', class: 'calc-input', id: 'calcExpr', inputmode: 'none', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      dir: 'ltr', 'aria-label': tt('calc.expr'), 'aria-describedby': 'calcResult', placeholder: tt('calc.placeholder'),
    });
    els.calcInput = input;
    els.calcResult = h('output', { class: 'calc-result', id: 'calcResult', 'aria-live': 'polite', 'aria-atomic': 'true', for: 'calcExpr' });

    input.addEventListener('beforeinput', (e) => {
      if (!calcJust || !e.inputType || !e.inputType.startsWith('insert')) return;
      const data = e.data || '';
      input.value = data && OPS_RE.test(data) ? continuation() : '';
      input.setSelectionRange(input.value.length, input.value.length);
      calcJust = false;
    });
    input.addEventListener('input', () => {
      const pos = input.selectionStart;
      const before = Calc.normalizeInput(input.value.slice(0, pos));
      const full = Calc.normalizeInput(input.value);
      if (full !== input.value) { input.value = full; input.setSelectionRange(before.length, before.length); }
      afterEdit();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); evaluateNow(); }
      else if (e.key === 'Escape') { e.preventDefault(); clearAll(); }
    });

    const modeSeg = makeSegmented({
      label: tt('calc.mode'), value: calc.mode,
      options: [{ value: 'basic', label: tt('calc.mode.basic') }, { value: 'sci', label: tt('calc.mode.sci') }],
      onchange: (v) => { calc.mode = v; els.calcCard.dataset.mode = v; els.calcLayout.dataset.mode = v; saveCalc(); },
    });
    els.angleSeg = makeSegmented({
      label: tt('calc.angle'), value: calc.angle, small: true,
      options: [{ value: 'deg', label: 'DEG', aria: en ? 'Degrees' : 'Grados' }, { value: 'rad', label: 'RAD', aria: en ? 'Radians' : 'Radianes' }],
      onchange: (v) => { calc.angle = v; calcJust = false; saveCalc(); renderCalc(); },
    });
    els.calcMem = h('span', { class: 'calc-mem-badge', hidden: true });

    const sci = h('div', { class: 'calc-sci', role: 'group', 'aria-label': tt('calc.sci') }, SCI_KEYS.map(makeKey));
    const basic = h('div', { class: 'calc-keys', role: 'group', 'aria-label': tt('calc.keys') }, BASIC_KEYS.map(makeKey));
    const memRow = h('div', { class: 'calc-mem', role: 'group', 'aria-label': tt('calc.mem') }, MEM_KEYS.map(makeKey));

    els.calcCopy = h('button', { type: 'button', class: 'ghost-btn', text: tt('calc.copy'), disabled: true, onclick: copyResult });
    const pasteBtn = h('button', { type: 'button', class: 'ghost-btn', text: tt('calc.paste'), onclick: pasteClipboard });
    els.calcHist = h('ul', { class: 'calc-hist' });
    els.calcHistClear = h('button', { type: 'button', class: 'ghost-btn', text: tt('calc.clearHistory'), onclick: () => { calc.history = []; saveCalc(); renderCalc(); } });

    els.calcCard = h('div', { class: 'calc-card', 'data-mode': calc.mode },
      h('div', { class: 'calc-head' }, modeSeg.el, els.angleSeg.el, els.calcMem),
      h('div', { class: 'calc-display' }, input, els.calcResult),
      memRow,
      h('div', { class: 'calc-body' }, sci, basic),
      h('div', { class: 'calc-actions' }, els.calcCopy, pasteBtn),
      );
    els.calcLayout = h('div', { class: 'calc-layout', 'data-mode': calc.mode },
      els.calcCard,
      h('aside', { class: 'calc-side', 'aria-label': tt('calc.history') },
        h('h2', { class: 'calc-hist-title', text: tt('calc.history') }), els.calcHist, els.calcHistClear));
    root.replaceChildren(h('div', { class: 'tools-wrap tools-wrap-wide' }, h('h1', { class: 'tools-title', text: tt('calc.title') }), els.calcLayout));
    renderCalc();
  }

  // Teclado: si el foco no está en el campo, las teclas de cálculo se enrutan a él
  function onToolsKeydown(e) {
    if (visibleView !== 'calculator' || !els.calcInput) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const overlay = document.getElementById('modalOverlay');
    if (overlay && !overlay.hidden) return;
    const tgt = e.target;
    if (tgt === els.calcInput) return;
    if (tgt && tgt.closest && tgt.closest('input, textarea, select, [contenteditable="true"]')) return;
    const k = e.key;
    if ((k === 'Enter' || k === ' ') && tgt && tgt.tagName === 'BUTTON') return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'Enter') { stop(); evaluateNow(); return; }
    if (k === 'Escape') { stop(); clearAll(); return; }
    if (k === 'Backspace') { stop(); doBack(); return; }
    if (k === '.') { stop(); doDot(); return; }
    if (k.length === 1 && /[0-9+\-*/^()%!,;=]/.test(k)) {
      stop();
      if (k === '=') evaluateNow(); else insertText(k, false);
    }
  }

  // Reconstruye la vista al cambiar de idioma conservando lo escrito
  function rebuildCalc() {
    if (!built.calculator) return;
    const keep = els.calcInput.value;
    const just = calcJust;
    built.calculator = false;
    buildCalc();
    els.calcInput.value = keep;
    calcJust = just;
    renderCalc();
  }

  // ---- API pública ----
  let inited = false;
  function init(h2) {
    host = Object.assign(host, h2);
    try { ensurePrefsTimeZone(); } catch (_) {}
    if (inited) return;
    inited = true;
    document.addEventListener('keydown', onToolsKeydown, true);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        try { ensurePrefsTimeZone(); } catch (_) {}
        tick();
        startRaf();
        updateTmDisplay();
      } else persist();
    });
    window.addEventListener('pagehide', persist);
    // Al volver a la pestaña, recuperar de la caché de páginas o recuperar la red: comprobar alarmas ya
    ['pageshow', 'focus', 'online'].forEach((ev) => window.addEventListener(ev, () => safely(ev, tick)));
    window.addEventListener('storage', (e) => {
      if (e.key !== LS_KEY) return;
      local = loadLocal();
      if (built.clock) { renderStopwatch(); renderTimer(); }
      schedule();
    });
    // Planificador: se cargan los datos del usuario (carpeta users) para poder avisar aunque no se abra la pestaña
    if (host.loadPlanner) host.loadPlanner().then((d) => { planner.setData(d); schedule(); }).catch(() => {});
    // Un temporizador que venció con la página cerrada se notifica al abrir
    checkTimer(Date.now());
    schedule();
  }

  function setAlarms(list) {
    alarms = Clock.sanitizeAlarms(list);
    if (built.clock) renderAlarms();
    schedule();
    setTimeout(tick, 0);
  }

  function onShow(view) {
    visibleView = view;
    if (view === 'calculator') buildCalc();
    if (view === 'clock') {
      try { ensurePrefsTimeZone(); } catch (_) {}
      buildClock();
      renderLive(Date.now());
      startRaf();
      updateTmDisplay();
    }
    schedule();
  }
  function onHide() {
    visibleView = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    clearTimeout(tmDisplayTimer);
    schedule();
  }
  function refreshLang() {
    labelTabs();
    rebuildCalc();
    if (built.clock) { renderAlarms(); renderStopwatch(); renderTimer(); }
    if (ringing.length) showRing();
  }

  window.LPTools = { init, setAlarms, onShow, onHide, refreshLang };
})();
