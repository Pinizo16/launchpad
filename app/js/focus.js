/**
 * Launchpad — Organización: Pomodoro con registro de sesiones y varias zonas horarias.
 * Lo carga js/ext.js al mostrarse la vista del Reloj (o al arrancar si hay un Pomodoro en marcha). No toca tools.js:
 * se inyecta en su interfaz (una pestaña «Pomodoro» y una tarjeta de zonas horarias bajo el reloj).
 *   window.LPFocus = { mount(rootDeLaVista), boot() }
 *
 * Datos: el servidor (api focus/*, zones) guarda preferencias, sesiones y zonas; el estado de la sesión en curso vive en
 * localStorage con la hora de fin, así que sobrevive a recargas y a cerrar la pestaña. Textos: i18n/focus.<lang>.json.
 * Seguridad: lo escrito por el usuario (etiqueta, zonas) se escribe con textContent; nada de innerHTML con datos.
 */
(function () {
  'use strict';

  const t = (k, ...a) => window.LPI18n.t(k, ...a);
  const lang = () => window.LPI18n.getLang();
  const LS_RUN = 'launchpad_focus_run_v1';
  const LS_PREFS = 'launchpad_focus_prefs_v1';
  const DEF = { focus: 25, short: 5, long: 15, cycles: 4, auto: false, sound: true };
  const PHASES = ['focus', 'short', 'long'];
  const MAX_ZONES = 8;
  const FALLBACK_ZONES = ['UTC', 'Europe/Madrid', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Rome', 'Europe/Lisbon', 'Europe/Moscow', 'Europe/Istanbul',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Mexico_City', 'America/Bogota', 'America/Lima', 'America/Santiago', 'America/Argentina/Buenos_Aires',
    'America/Sao_Paulo', 'America/Caracas', 'America/Toronto', 'America/Vancouver', 'Atlantic/Canary', 'Africa/Cairo', 'Africa/Lagos', 'Africa/Johannesburg', 'Africa/Nairobi',
    'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Seoul', 'Asia/Tokyo', 'Asia/Manila',
    'Australia/Perth', 'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Honolulu'];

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
  const pad = (n) => String(n).padStart(2, '0');

  async function call(path, body) {
    const url = 'api/index.php?path=' + encodeURIComponent(path);
    const r = await fetch(url, body === undefined
      ? { credentials: 'include' }
      : { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let d = {};
    try { d = await r.json(); } catch (_) { /* respuesta vacía */ }
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    return d;
  }

  function toast(msg, type) {
    const c = document.getElementById('toastContainer');
    if (!c) return;
    const el = h('div', { class: 'toast ' + (type || 'success'), role: 'status', text: msg });
    c.append(el);
    setTimeout(() => el.remove(), 5000);
  }

  /* ------------------------------ estado del Pomodoro ------------------------------ */

  let prefs = { ...DEF };
  try { const c = JSON.parse(localStorage.getItem(LS_PREFS) || 'null'); if (c && typeof c === 'object') prefs = { ...DEF, ...c }; } catch (_) { /* sin almacenamiento */ }
  const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  function cleanPrefs(p) {
    return { focus: clampInt(p.focus, 1, 180, DEF.focus), short: clampInt(p.short, 1, 60, DEF.short), long: clampInt(p.long, 1, 90, DEF.long), cycles: clampInt(p.cycles, 2, 8, DEF.cycles), auto: !!p.auto, sound: p.sound !== false };
  }
  prefs = cleanPrefs(prefs);
  const durMs = (phase) => prefs[phase] * 60000;

  // run: { status: idle|running|paused|waiting, phase, cycle, startedAt, endsAt, plannedMs, leftMs, label, segAt }
  function freshRun() { return { status: 'idle', phase: 'focus', cycle: 1, startedAt: 0, endsAt: 0, plannedMs: 0, leftMs: 0, label: '', segAt: 0 }; }
  function loadRun() {
    try {
      const r = JSON.parse(localStorage.getItem(LS_RUN) || 'null');
      if (r && typeof r === 'object' && PHASES.includes(r.phase) && ['idle', 'running', 'paused', 'waiting'].includes(r.status)) return { ...freshRun(), ...r };
    } catch (_) { /* sin almacenamiento */ }
    return freshRun();
  }
  let run = loadRun();
  const saveRun = () => { try { localStorage.setItem(LS_RUN, JSON.stringify(run)); } catch (_) { /* noop */ } };
  const phaseName = (p) => t('fz.phase.' + p);
  const remainingMs = () => (run.status === 'running' ? Math.max(0, run.endsAt - Date.now()) : run.status === 'paused' ? run.leftMs : durMs(run.phase));

  let summary = null;        // respuesta de GET focus
  let worker = null;
  let audio = null;
  let baseTitle = null;
  let mountedRoot = null;
  let selected = false;
  let els = {};
  let lastLang = '';

  function nextPhase() {
    if (run.phase === 'focus') return { phase: run.cycle >= prefs.cycles ? 'long' : 'short', cycle: run.cycle };
    return { phase: 'focus', cycle: run.phase === 'long' ? 1 : run.cycle + 1 };
  }

  /* ------------------------------ sonido, título y aviso ------------------------------ */

  function unlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audio) audio = new AC();
      if (audio.state === 'suspended') audio.resume();
    } catch (_) { /* sin audio */ }
  }
  function beep(notes) {
    if (!prefs.sound || !audio) return;
    try {
      let at = audio.currentTime + 0.02;
      notes.forEach((f) => {
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.18, at + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
        o.connect(g); g.connect(audio.destination);
        o.start(at); o.stop(at + 0.34);
        at += 0.36;
      });
    } catch (_) { /* sin audio */ }
  }
  function setTitle() {
    if (run.status === 'running') {
      if (baseTitle === null) baseTitle = document.title;
      const s = Math.ceil(remainingMs() / 1000);
      document.title = pad(Math.floor(s / 60)) + ':' + pad(s % 60) + ' · ' + phaseName(run.phase);
    } else if (baseTitle !== null) {
      document.title = baseTitle;
      baseTitle = null;
    }
  }

  /* ------------------------------ reloj de apoyo (Worker) ------------------------------ */

  // Un Worker no se ralentiza con la pestaña en segundo plano; solo corre mientras hay una sesión en marcha
  function startTicker() {
    if (worker) return;
    const me = document.querySelector('script[src*="js/focus.js"]');
    const v = me ? (me.src.split('?')[1] || '') : '';
    try {
      worker = new Worker('js/tick-worker.js' + (v ? '?' + v : ''));
      worker.onmessage = tick;
    } catch (_) {
      worker = { terminate: () => clearInterval(worker.id), id: setInterval(tick, 1000) };
    }
  }
  function stopTicker() {
    if (worker) { worker.terminate(); worker = null; }
  }

  function tick() {
    if (run.status === 'running' && Date.now() >= run.endsAt) finishPhase(false);
    setTitle();
    if (selected) paintTime();
  }

  /* ------------------------------ transiciones ------------------------------ */

  function elapsedSec() {
    const planned = run.plannedMs || durMs(run.phase);
    return Math.max(0, Math.round((planned - remainingMs()) / 1000));
  }

  // Registra una sesión de ENFOQUE (completada o interrumpida); los descansos no se registran
  function logFocus(completed) {
    if (run.phase !== 'focus' || !run.segAt) return Promise.resolve();
    const body = { at: run.segAt, plannedMin: Math.max(1, Math.round((run.plannedMs || durMs('focus')) / 60000)), actualSec: completed ? Math.round((run.plannedMs || durMs('focus')) / 1000) : elapsedSec(), completed, label: run.label || '' };
    return call('focus/log', body).then((d) => {
      if (summary && d) { summary.today = d.today || summary.today; summary.week = d.week || summary.week; summary.recent = d.recent || summary.recent; }
      if (selected) paintStats();
    }).catch((e) => console.error('focus/log', e));
  }

  function begin(phase, cycle) {
    unlockAudio();
    run = { ...run, status: 'running', phase, cycle, startedAt: Date.now(), plannedMs: durMs(phase), endsAt: Date.now() + durMs(phase), leftMs: 0, segAt: phase === 'focus' ? Date.now() : 0 };
    if (phase !== 'focus') run.label = '';
    saveRun();
    startTicker();
    setTitle();
    paintAll();
  }

  function finishPhase(skipped) {
    const wasFocus = run.phase === 'focus';
    if (wasFocus) logFocus(!skipped);
    const nxt = nextPhase();
    const missed = !skipped && run.status === 'running' && Date.now() - run.endsAt > 5000;
    run = { ...freshRun(), status: 'waiting', phase: nxt.phase, cycle: nxt.cycle, label: nxt.phase === 'focus' ? run.label : '' };
    saveRun();
    stopTicker();
    setTitle();
    if (!skipped) {
      beep(wasFocus ? [660, 880, 1100] : [880, 660]);
      toast(missed ? t('fz.missed') : t(wasFocus ? 'fz.done.focus' : 'fz.done.break'));
    }
    if (prefs.auto && !skipped && !missed) begin(nxt.phase, nxt.cycle);
    else paintAll();
  }

  function actStart() {
    if (run.status === 'idle' || run.status === 'waiting') {
      if (run.phase === 'focus') run.label = (els.label && els.label.value.trim().slice(0, 40)) || run.label || '';
      begin(run.phase, run.cycle);
    } else if (run.status === 'paused') {
      unlockAudio();
      run.endsAt = Date.now() + run.leftMs;
      run.status = 'running';
      saveRun();
      startTicker();
      setTitle();
      paintAll();
    }
  }
  function actPause() {
    if (run.status !== 'running') return;
    run.leftMs = Math.max(0, run.endsAt - Date.now());
    run.status = 'paused';
    saveRun();
    stopTicker();
    setTitle();
    paintAll();
  }
  function actSkip() {
    if (run.status === 'idle' || run.status === 'waiting') {
      const nxt = nextPhase();
      run = { ...freshRun(), status: 'waiting', phase: nxt.phase, cycle: nxt.cycle };
      saveRun();
      paintAll();
      return;
    }
    finishPhase(true);
  }
  function actStop() {
    if (run.status === 'running' || run.status === 'paused') logFocus(false);
    run = freshRun();
    saveRun();
    stopTicker();
    setTitle();
    paintAll();
  }

  // Al cargar: si la sesión terminó mientras no había nadie, se cierra ahora
  function resume() {
    if (run.status === 'running') {
      if (Date.now() >= run.endsAt) finishPhase(false);
      else startTicker();
    }
    setTitle();
  }

  /* ------------------------------ servidor ------------------------------ */

  async function loadSummary() {
    try {
      summary = await call('focus');
      if (summary.prefs) {
        prefs = cleanPrefs(summary.prefs);
        try { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); } catch (_) { /* noop */ }
      }
    } catch (e) { console.error('focus', e); }
    if (selected) paintAll();
  }
  let prefsTimer = 0;
  function savePrefsSoon() {
    clearTimeout(prefsTimer);
    try { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); } catch (_) { /* noop */ }
    prefsTimer = setTimeout(() => { call('focus/prefs', prefs).catch((e) => toast(e.message || t('fz.saveErr'), 'error')); }, 600);
  }

  /* ------------------------------ interfaz del Pomodoro ------------------------------ */

  function fmtMin(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return t('fz.minutes', m);
    return t('fz.hm', Math.floor(m / 60), m % 60);
  }
  const sessionsText = (n) => (n === 1 ? t('fz.session1') : t('fz.sessions', n));

  function paintTime() {
    if (!els.time) return;
    const ms = remainingMs();
    const s = Math.ceil(ms / 1000);
    els.time.textContent = pad(Math.floor(s / 60)) + ':' + pad(s % 60);
    const total = run.status === 'running' || run.status === 'paused' ? (run.plannedMs || durMs(run.phase)) : durMs(run.phase);
    const pct = total > 0 && (run.status === 'running' || run.status === 'paused') ? Math.min(100, Math.max(0, 100 - (ms / total) * 100)) : 0;
    els.fill.style.width = pct.toFixed(1) + '%';
  }

  function paintTimer() {
    const st = run.status;
    els.phase.textContent = phaseName(run.phase) + (run.phase === 'focus' ? ' · ' + t('fz.cycle', run.cycle, prefs.cycles) : '');
    els.panel.setAttribute('data-phase', run.phase);
    els.panel.setAttribute('data-status', st);
    const doneDots = run.phase === 'focus' ? run.cycle - 1 : run.cycle; // sesiones de enfoque ya completadas en este ciclo
    els.dots.replaceChildren(...Array.from({ length: prefs.cycles }, (_, i) => h('span', { class: 'fz-dot' + (i < doneDots ? ' is-done' : '') + (run.phase === 'focus' && i === run.cycle - 1 ? ' is-now' : '') })));
    const nxt = nextPhase();
    els.hint.textContent = st === 'waiting' ? t('fz.startNext', phaseName(run.phase)) : st === 'idle' ? '' : t('fz.next', phaseName(nxt.phase));
    els.label.hidden = run.phase !== 'focus' || st === 'running' || st === 'paused';
    const startLabel = st === 'paused' ? t('fz.resume') : st === 'waiting' ? t('fz.startNext', phaseName(run.phase)) : t('fz.start');
    els.actions.replaceChildren(
      st === 'running'
        ? h('button', { type: 'button', class: 'primary-btn', onclick: actPause }, icon('pause'), h('span', { text: t('fz.pause') }))
        : h('button', { type: 'button', class: 'primary-btn', onclick: actStart }, icon('play_arrow'), h('span', { text: startLabel })),
      h('button', { type: 'button', class: 'ghost-btn', onclick: actSkip }, icon('skip_next'), h('span', { text: t('fz.skip') })),
      ...(st === 'running' || st === 'paused' ? [h('button', { type: 'button', class: 'ghost-btn', onclick: actStop }, icon('stop'), h('span', { text: t('fz.stop') }))] : []));
    paintTime();
  }

  function paintStats() {
    if (!els.stats) return;
    const s = summary;
    if (!s) { els.stats.replaceChildren(h('p', { class: 'muted', text: t('news.loading') })); return; }
    const max = Math.max(60, ...s.week.map((d) => d.s));
    const bars = h('div', { class: 'fz-week', role: 'img', 'aria-label': t('fz.week') + ': ' + s.week.map((d) => fmtMin(d.s)).join(', ') });
    s.week.forEach((d) => {
      const bar = h('span', { class: 'fz-bar-col', title: d.day + ' · ' + fmtMin(d.s) });
      const fill = h('span', { class: 'fz-bar-fill2' });
      fill.style.height = Math.max(d.s ? 8 : 2, Math.round((d.s / max) * 100)) + '%';
      bar.append(fill);
      const [yy, mm, dd] = d.day.split('-').map(Number);
      bars.append(h('span', { class: 'fz-day' }, bar, h('span', { class: 'fz-day-l', text: new Date(yy, mm - 1, dd).toLocaleDateString(lang(), { weekday: 'narrow' }) })));
    });
    const list = h('ul', { class: 'fz-recent' });
    (s.recent || []).slice(0, 8).forEach((e) => {
      list.append(h('li', { class: e.ok ? 'is-ok' : 'is-cut' },
        icon(e.ok ? 'check_circle' : 'do_not_disturb_on'),
        h('span', { class: 'fz-r-t', text: e.l || t('fz.phase.focus') }),
        h('span', { class: 'fz-r-m', text: fmtMin(e.s) + ' · ' + new Date(e.at).toLocaleString(lang(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })));
    });
    els.stats.replaceChildren(
      h('h2', { class: 'fz-h', text: t('fz.stats') }),
      h('p', { class: 'fz-today' }, h('strong', { text: t('fz.today') + ': ' }), h('span', { text: fmtMin(s.today.s) + ' · ' + sessionsText(s.today.n) })),
      bars,
      (s.recent || []).length ? h('div', null, h('h3', { class: 'fz-h3', text: t('fz.recent') }), list,
        h('button', { type: 'button', class: 'pw-link', onclick: clearHistory, text: t('fz.clear') })) : h('p', { class: 'muted', text: t('fz.noSessions') }));
  }

  function clearHistory() {
    if (!confirm(t('fz.clearConfirm'))) return;
    call('focus/clear', {}).then(() => { toast(t('fz.cleared')); return loadSummary(); }).catch((e) => toast(e.message || t('fz.saveErr'), 'error'));
  }

  function paintSettings() {
    const num = (key, lo, hi, label) => {
      const inp = h('input', { type: 'number', min: lo, max: hi, value: prefs[key], inputmode: 'numeric' });
      inp.addEventListener('change', () => { prefs[key] = clampInt(inp.value, lo, hi, DEF[key]); inp.value = prefs[key]; savePrefsSoon(); if (run.status === 'idle' || run.status === 'waiting') paintTimer(); });
      return h('label', { class: 'fz-field' }, h('span', { text: label }), inp);
    };
    const chk = (key, label) => {
      const c = h('input', { type: 'checkbox' });
      c.checked = !!prefs[key];
      c.addEventListener('change', () => { prefs[key] = c.checked; savePrefsSoon(); });
      return h('label', { class: 'fz-check' }, c, h('span', { text: label }));
    };
    els.settings.replaceChildren(
      h('summary', { text: t('fz.settings') }),
      h('div', { class: 'fz-grid' }, num('focus', 1, 180, t('fz.focusMin')), num('short', 1, 60, t('fz.shortMin')), num('long', 1, 90, t('fz.longMin')), num('cycles', 2, 8, t('fz.cycles'))),
      chk('auto', t('fz.auto')), chk('sound', t('fz.sound')));
  }

  function paintAll() {
    if (!els.panel) return;
    paintTimer();
    paintSettings();
    paintStats();
    paintTimerRow();
  }

  function buildPanel() {
    els.phase = h('div', { class: 'fz-phase', 'aria-live': 'polite' });
    els.time = h('div', { class: 'fz-time', role: 'timer', 'aria-label': t('fz.timeLeft') });
    els.fill = h('span', { class: 'fz-fill' });
    els.dots = h('div', { class: 'fz-dots', 'aria-hidden': 'true' });
    els.hint = h('div', { class: 'fz-hint' });
    els.label = h('input', { type: 'text', class: 'fz-label', maxlength: '40', placeholder: t('fz.labelPh'), 'aria-label': t('fz.labelPh') });
    els.label.value = run.label || '';
    els.label.addEventListener('input', () => { run.label = els.label.value.slice(0, 40); saveRun(); });
    els.label.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); actStart(); } });
    els.actions = h('div', { class: 'fz-actions' });
    els.settings = h('details', { class: 'fz-settings' });
    els.stats = h('section', { class: 'fz-stats' });
    els.panel = h('div', { role: 'region', id: 'panel-focus', 'aria-labelledby': 'sub-focus', class: 'fz-panel', hidden: 'hidden' },
      h('div', { class: 'fz-card' }, els.phase, els.time, h('div', { class: 'fz-bar', 'aria-hidden': 'true' }, els.fill), els.dots, els.hint, els.label, els.actions),
      els.settings, els.stats);
    return els.panel;
  }

  /* ------------------------------ sub-pestaña dentro de Temporizador ------------------------------ */

  const OTHER_TABS = ['clock', 'alarms'];
  function timerSiblings() {
    const panel = document.getElementById('panel-timer');
    if (!panel) return [];
    const sub = panel.querySelector('.pl-sub');
    return Array.from(panel.children).filter((c) => c !== sub && c !== els.panel && c !== trow);
  }
  function selectFocus() {
    if (!mountedRoot) return;
    const timerTab = document.getElementById('tab-timer');
    const timerPanel = document.getElementById('panel-timer');
    if (timerTab && timerTab.getAttribute('aria-selected') !== 'true') {
      OTHER_TABS.forEach((n) => {
        const b = document.getElementById('tab-' + n);
        const p = document.getElementById('panel-' + n);
        if (b) { b.setAttribute('aria-selected', 'false'); b.tabIndex = -1; }
        if (p) p.hidden = true;
      });
      timerTab.setAttribute('aria-selected', 'true');
      timerTab.tabIndex = 0;
    }
    if (timerPanel) timerPanel.hidden = false;
    const pencil = mountedRoot.querySelector('.pl-pencil');
    if (pencil) pencil.hidden = true;
    // Ocultar Cronómetro y Cuenta atrás y desmarcar sus sub-pestañas
    timerSiblings().forEach((c) => { c.hidden = true; });
    if (trow) trow.hidden = true;
    if (timerPanel) {
      timerPanel.querySelectorAll('.pl-sub button').forEach((b) => {
        b.setAttribute('aria-pressed', b.id === 'sub-focus' ? 'true' : 'false');
      });
    }
    if (els.panel) els.panel.hidden = false;
    selected = true;
    if (!summary) loadSummary();
    lastLang = lang();
    paintAll();
    const mine = document.getElementById('sub-focus');
    if (mine) mine.focus();
  }
  function deselectFocus() {
    if (!selected && (!els.panel || els.panel.hidden)) return;
    selected = false;
    const mine = document.getElementById('sub-focus');
    if (mine) mine.setAttribute('aria-pressed', 'false');
    if (els.panel) els.panel.hidden = true;
  }

  /* ------------------------------ fila del Pomodoro en Temporizadores ------------------------------ */
  // El Pomodoro también aparece como resumen al pie de Cuenta atrás: estado, tiempo restante,
  // iniciar/pausar y acceso a su sub-pestaña completa. tools.js no se toca.
  let trow = null;
  function injectTimerRow() {
    const panel = document.getElementById('panel-timer');
    if (!panel) return false;
    if (trow && trow.isConnected) return true;
    const phase = h('span', { class: 'fz-tr-phase' });
    const time = h('span', { class: 'fz-tr-time', role: 'timer', 'aria-live': 'off' });
    const act = h('button', { type: 'button', class: 'ghost-btn fz-tr-act' });
    const open = h('button', { type: 'button', class: 'ghost-btn fz-tr-open', title: t('fz.tab'), 'aria-label': t('fz.tab') }, icon('open_in_new'));
    act.addEventListener('click', () => { if (run.status === 'running') actPause(); else actStart(); paintTimerRow(); });
    open.addEventListener('click', () => { selectFocus(); });
    trow = h('div', { class: 'fz-trow' }, icon('timer'), h('div', { class: 'fz-tr-txt' }, h('strong', { text: t('fz.tab') }), phase), time, act, open);
    trow._els = { phase, time, act };
    panel.append(trow);
    paintTimerRow();
    return true;
  }
  function paintTimerRow() {
    if (!trow || !trow.isConnected) return;
    const tm = document.getElementById('panel-timer');
    const e = trow._els;
    const ms = remainingMs();
    const sec = Math.ceil(ms / 1000);
    e.time.textContent = pad(Math.floor(sec / 60)) + ':' + pad(sec % 60);
    e.phase.textContent = ' · ' + phaseName(run.phase) + (run.phase === 'focus' ? ' (' + t('fz.cycle', run.cycle, prefs.cycles) + ')' : '');
    e.act.textContent = run.status === 'running' ? t('fz.pause') : (run.status === 'paused' ? t('fz.resume') : t('fz.start'));
    trow.classList.toggle('is-running', run.status === 'running');
    // Solo se ve junto a Cuenta atrás (ni en Cronómetro ni dentro del propio Pomodoro)
    const tmPanel = tm && Array.from(tm.children).find((c) => c !== trow && c !== els.panel && c.querySelector && c.querySelector('.tm-inputs'));
    trow.hidden = selected || !!(tm && tmPanel && tmPanel.hidden);
  }

  function injectTab() {
    const timerPanel = document.getElementById('panel-timer');
    const subBar = timerPanel && timerPanel.querySelector('.pl-sub');
    if (!timerPanel || !subBar) return false;
    if (document.getElementById('sub-focus')) return true;
    // Eliminar la pestaña superior antigua si existiera en caché/DOM
    const oldTop = document.getElementById('tab-focus');
    if (oldTop) oldTop.remove();
    const btn = h('button', {
      type: 'button', id: 'sub-focus', 'aria-pressed': 'false', 'aria-controls': 'panel-focus', text: t('fz.tab'),
      onclick: selectFocus,
    });
    subBar.append(btn);
    timerPanel.append(buildPanel());
    // Al elegir Cronómetro o Cuenta atrás, se oculta Pomodoro antes de que tools.js muestre el suyo
    subBar.querySelectorAll('button').forEach((b) => {
      if (b.id === 'sub-focus') return;
      b.addEventListener('click', () => { deselectFocus(); setTimeout(paintTimerRow, 0); }, true);
    });
    // Al cambiar de pestaña principal, también se oculta Pomodoro
    ['clock', 'alarms', 'timer'].forEach((n) => {
      const b = document.getElementById('tab-' + n);
      if (!b) return;
      b.addEventListener('click', deselectFocus, true);
      b.addEventListener('keydown', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) deselectFocus(); }, true);
    });
    return true;
  }

  /* ------------------------------ zonas horarias ------------------------------ */

  let zones = [];
  let zonesLoaded = false;
  const dtf = new Map();
  function fmtFor(tz, opts) {
    const key = tz + JSON.stringify(opts);
    if (!dtf.has(key)) dtf.set(key, new Intl.DateTimeFormat(lang(), { timeZone: tz, ...opts }));
    return dtf.get(key);
  }
  function parts(tz, d) {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(d).forEach((x) => { if (x.type !== 'literal') p[x.type] = +x.value; });
    return p;
  }
  const offsetMin = (tz, d) => { const p = parts(tz, d); return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - (d.getTime() - d.getMilliseconds())) / 60000); };
  const zoneName = (tz) => tz.split('/').pop().replace(/_/g, ' ');
  function allZones() {
    try { if (typeof Intl.supportedValuesOf === 'function') return Intl.supportedValuesOf('timeZone'); } catch (_) { /* navegador antiguo */ }
    return FALLBACK_ZONES;
  }

  function zoneInfo(tz, now) {
    let off;
    try { off = offsetMin(tz, now); } catch (_) { return null; }
    const local = -now.getTimezoneOffset();
    const diff = off - local;
    const zp = parts(tz, now);
    const dayDiff = Math.round((Date.UTC(zp.year, zp.month - 1, zp.day) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    const a = Math.abs(diff);
    const diffText = diff === 0 ? t('fz.zones.same') : (diff > 0 ? '+' : '−') + Math.floor(a / 60) + ' h' + (a % 60 ? ' ' + (a % 60) + ' min' : '');
    return { time: fmtFor(tz, { hour: '2-digit', minute: '2-digit' }).format(now), dayDiff, diffText, day: zp.hour >= 7 && zp.hour < 20 };
  }

  function paintZoneTimes() {
    if (!els.zlist) return;
    const now = new Date();
    els.zlist.querySelectorAll('[data-tz]').forEach((row) => {
      const info = zoneInfo(row.getAttribute('data-tz'), now);
      if (!info) return;
      row.querySelector('.fz-z-time').textContent = info.time;
      row.querySelector('.fz-z-day').textContent = t(info.dayDiff < 0 ? 'fz.zones.yesterday' : info.dayDiff > 0 ? 'fz.zones.tomorrow' : 'fz.zones.today');
      row.querySelector('.fz-z-diff').textContent = info.diffText;
      const sun = row.querySelector('.fz-z-sun');
      sun.textContent = info.day ? 'light_mode' : 'dark_mode';
      sun.setAttribute('aria-label', t(info.day ? 'fz.zones.day' : 'fz.zones.night'));
    });
  }

  function saveZones() {
    return call('zones', { list: zones }).then((d) => { zones = d.list || zones; paintZones(); }).catch((e) => toast(e.message || t('fz.saveErr'), 'error'));
  }

  function resolveZone(input) {
    const q = input.trim().toLowerCase().replace(/\s+/g, '_');
    if (!q) return '';
    const list = allZones();
    const exact = list.find((z) => z.toLowerCase() === q);
    if (exact) return exact;
    const cands = list.filter((z) => z.toLowerCase().split('/').pop() === q);
    if (cands.length === 1) return cands[0];
    const part = list.filter((z) => z.toLowerCase().includes(q));
    return part.length === 1 ? part[0] : '';
  }

  function paintZones() {
    if (!els.zbox) return;
    const input = h('input', { type: 'search', class: 'fz-z-input', list: 'fzZoneList', placeholder: t('fz.zones.ph'), 'aria-label': t('fz.zones.ph'), autocomplete: 'off' });
    const dl = h('datalist', { id: 'fzZoneList' });
    allZones().forEach((z) => dl.append(h('option', { value: z })));
    const add = () => {
      if (zones.length >= MAX_ZONES) { toast(t('fz.zones.max'), 'error'); return; }
      const tz = resolveZone(input.value);
      if (!tz) { toast(t('fz.zones.notFound'), 'error'); return; }
      if (zones.some((z) => z.tz === tz)) { input.value = ''; return; }
      zones = [...zones, { tz, label: '' }];
      input.value = '';
      saveZones();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    els.zlist = h('ul', { class: 'fz-zlist' });
    zones.forEach((z) => {
      els.zlist.append(h('li', { class: 'fz-zrow', 'data-tz': z.tz },
        h('span', { class: 'fz-z-name', text: z.label || zoneName(z.tz), title: z.tz }),
        h('span', { class: 'fz-z-time' }), h('span', { class: 'fz-z-day' }), h('span', { class: 'fz-z-diff' }),
        h('span', { class: 'material-symbols-outlined fz-z-sun', role: 'img' }),
        h('button', { type: 'button', class: 'mm-ic danger', 'aria-label': t('fz.zones.remove', z.label || zoneName(z.tz)), title: t('fz.zones.remove', z.label || zoneName(z.tz)), onclick: () => { zones = zones.filter((x) => x.tz !== z.tz); saveZones(); } }, icon('close'))));
    });
    els.zbox.replaceChildren(
      h('h2', { class: 'fz-h', text: t('fz.zones.title') }),
      zones.length ? els.zlist : h('p', { class: 'muted', text: t('fz.zones.empty') }),
      h('div', { class: 'fz-zadd' }, input, dl, h('button', { type: 'button', class: 'ghost-btn', disabled: zones.length >= MAX_ZONES ? 'disabled' : null, onclick: add, text: t('fz.zones.add') })));
    paintZoneTimes();
  }

  function injectZones() {
    const clockPanel = document.getElementById('panel-clock');
    if (!clockPanel) return false;
    if (document.getElementById('fzZones')) return true;
    els.zbox = h('section', { class: 'fz-zones', id: 'fzZones', 'aria-label': t('fz.zones.title') });
    const live = clockPanel.querySelector('.pl-live');
    if (live && live.parentNode === clockPanel) live.after(els.zbox); else clockPanel.prepend(els.zbox);
    paintZones();
    if (!zonesLoaded) {
      zonesLoaded = true;
      call('zones').then((d) => { zones = Array.isArray(d.list) ? d.list : []; paintZones(); }).catch((e) => { zonesLoaded = false; console.error('zones', e); });
    }
    return true;
  }

  /* ------------------------------ arranque ------------------------------ */

  let zoneTimer = 0;
  function everySecond() {
    if (!mountedRoot) return;
    const visible = mountedRoot.classList.contains('active') && !document.hidden;
    if (!visible) return;
    if (lang() !== lastLang && els.panel) { lastLang = lang(); dtf.clear(); const tab = document.getElementById('sub-focus'); if (tab) tab.textContent = t('fz.tab'); paintAll(); paintZones(); return; }
    paintZoneTimes();
    injectTimerRow();
    paintTimerRow();
  }

  function mount(root) {
    if (mountedRoot === root && document.getElementById('sub-focus')) return;
    mountedRoot = root;
    lastLang = lang();
    const tryInject = () => {
      const a = injectTab();
      const b = injectZones();
      injectTimerRow();
      if (a && b) resume();
      return a && b;
    };
    if (!tryInject()) {
      // tools.js construye el Reloj la primera vez que se muestra: esperamos a que aparezca
      const mo = new MutationObserver(() => { if (tryInject()) mo.disconnect(); });
      mo.observe(root, { childList: true, subtree: true });
    }
    if (!zoneTimer) zoneTimer = setInterval(everySecond, 1000);
    // Al salir de la vista, mi pestaña se des-selecciona para que tools.js recupere la suya al volver
    new MutationObserver(() => { if (!root.classList.contains('active')) deselectFocus(); }).observe(root, { attributes: true, attributeFilter: ['class'] });
  }

  // Un Pomodoro en marcha sigue funcionando (y avisa) aunque no se abra la vista del reloj
  function boot() {
    resume();
  }

  window.addEventListener('storage', (e) => {
    if (e.key !== LS_RUN) return;
    run = loadRun();
    if (run.status === 'running') startTicker(); else stopTicker();
    setTitle();
    paintAll();
  });

  window.LPFocus = { mount, boot };
})();
