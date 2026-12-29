/**
 * Launchpad — Motor del planificador (pestaña Reloj › Inicio). Lógica pura, sin DOM.
 *
 * Modelo (se guarda en data/users/<id>/planner.json):
 *  {
 *    v: 1,
 *    anchor: 'YYYY-MM-DD',                 // lunes que abre la «semana 1» del ciclo de quincena
 *    base: {
 *      mode: 'week' | 'fortnight',           // SOLO un patrón activo: se repite «para la eternidad»
 *      week:      { '1'..'7':  [bloque] },   // lunes=1 … domingo=7
 *      fortnight: { '0'..'13': [bloque] },   // día del ciclo de 14 días contado desde `anchor`
 *    },
 *    exceptions: [{ id, scope: 'day'|'week'|'fortnight',   // la interfaz solo crea 'day' (varias casillas a la vez)
 *                   key: 'YYYY-MM-DD' (día; lunes de la semana; primer lunes de la quincena),
 *                   label, off, weekdays: [1..7], blocks: [bloque] }],
 *    notify: { browser: true, email: false }   // email: reservado para una futura fase
 *  }
 *  bloque = { id, type: 'action'|'break', start: 'HH:MM', end: 'HH:MM' (acción), minutes (descanso),
 *             title, remind: [minutos antes] }
 * Prioridad de excepciones: día > semana > quincena > patrón base.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPPlannerEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const SCOPES = ['day', 'week', 'fortnight'];
  const MODES = ['week', 'fortnight'];
  const MAX_BLOCKS = 60;
  const MAX_EXCEPTIONS = 500;

  const pad = (n) => (n < 10 ? '0' : '') + n;
  const iso = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
  const isIso = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
  const isMonthKey = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
  const toDays = (s) => Math.floor(Date.parse(s + 'T00:00:00Z') / DAY);
  const fromDays = (n) => new Date(n * DAY).toISOString().slice(0, 10);
  const addDays = (s, n) => fromDays(toDays(s) + n);
  const parts = (s) => ({ y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) });
  const weekday = (s) => { const w = new Date(Date.parse(s + 'T00:00:00Z')).getUTCDay(); return w === 0 ? 7 : w; }; // lunes=1
  const mondayOf = (s) => addDays(s, 1 - weekday(s));
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthKey = (s) => s.slice(0, 7);
  const todayIso = (d?) => { d = d || new Date(); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const mod = (a, n) => ((a % n) + n) % n;
  const uid = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '')); return m ? Math.min(1439, +m[1] * 60 + +m[2]) : 0; };
  const fmtMin = (n) => { n = Math.max(0, Math.min(1439, Math.round(n))); return pad(Math.floor(n / 60)) + ':' + pad(n % 60); };
  const validTime = (s) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(s || ''));

  /* ---------- ciclo de 14 días ---------- */
  const anchorMonday = (p) => mondayOf(isIso(p && p.anchor) ? p.anchor : todayIso());
  const fortnightOffset = (p, s) => mod(toDays(s) - toDays(anchorMonday(p)), 14);
  const fortnightStart = (p, s) => addDays(s, -fortnightOffset(p, s));
  /** Clave del patrón base que corresponde a un día. */
  function patternKey(p, mode, s) {
    if (mode === 'week') return String(weekday(s));
    return String(fortnightOffset(p, s));
  }
  /** Clave de una excepción según su ámbito. */
  function exceptionKey(p, scope, s) {
    if (scope === 'day') return s;
    if (scope === 'week') return mondayOf(s);
    return fortnightStart(p, s);
  }
  /** Rango inclusivo [from,to] que cubre un ámbito alrededor de un día. */
  function rangeOf(p, scope, s) {
    if (scope === 'day') return { from: s, to: s };
    if (scope === 'week') { const f = mondayOf(s); return { from: f, to: addDays(f, 6) }; }
    const f = fortnightStart(p, s); return { from: f, to: addDays(f, 13) };
  }
  const inRange = (r, s) => s >= r.from && s <= r.to;

  /* ---------- bloques ---------- */
  const blockEndMin = (b) => (b.type === 'break' ? Math.min(1439, toMin(b.start) + (b.minutes || 0)) : toMin(b.end));
  function sortBlocks(list) { return list.slice().sort((a, b) => toMin(a.start) - toMin(b.start) || blockEndMin(a) - blockEndMin(b)); }

  function cleanBlock(b) {
    if (!b || typeof b !== 'object') return null;
    const type = b.type === 'break' ? 'break' : 'action';
    const start = validTime(b.start) ? fmtMin(toMin(b.start)) : '09:00';
    const out = ({ id: typeof b.id === 'string' && b.id ? b.id.slice(0, 40) : uid(), type, start, title: String(b.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120) } as Record<string, any>);
    if (type === 'break') out.minutes = Math.max(1, Math.min(600, Math.round(+b.minutes || 15)));
    else { let end = validTime(b.end) ? fmtMin(toMin(b.end)) : fmtMin(toMin(start) + 60); if (toMin(end) <= toMin(start)) end = fmtMin(Math.min(1439, toMin(start) + 30)); out.end = end; }
    const rem = Array.isArray(b.remind) ? b.remind : [];
    out.remind = [...new Set(rem.map((x) => Math.round(+x)).filter((x) => Number.isFinite(x) && x >= 0 && x <= 1440))].slice(0, 4).sort((a, c) => (a as any) - (c as any));
    return out;
  }
  const cleanBlocks = (arr) => (Array.isArray(arr) ? arr.map(cleanBlock).filter(Boolean).slice(0, MAX_BLOCKS) : []);

  function cleanDays(map, keys) {
    const out = {};
    keys.forEach((k) => { const v = map && map[k]; if (Array.isArray(v) && v.length) out[k] = cleanBlocks(v); });
    return out;
  }
  const seq = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));

  function cleanException(e) {
    if (!e || typeof e !== 'object' || !SCOPES.includes(e.scope)) return null;
    const key = e.key;
    if (!isIso(key)) return null;
    const wd = Array.isArray(e.weekdays) ? [...new Set(e.weekdays.map((x) => Math.round(+x)).filter((x) => x >= 1 && x <= 7))].sort() : [];
    return { id: typeof e.id === 'string' && e.id ? e.id.slice(0, 40) : uid(), scope: e.scope, key, label: String(e.label || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40), off: !!e.off, weekdays: e.scope === 'day' ? [] : wd, blocks: e.off ? [] : cleanBlocks(e.blocks) };
  }

  function defaultPlanner(today) {
    return { v: 1, anchor: mondayOf(today || todayIso()), base: { mode: 'week', week: {}, fortnight: {} }, exceptions: [], notify: { browser: true, email: false } };
  }
  function sanitize(p, today) {
    const d = defaultPlanner(today);
    if (!p || typeof p !== 'object') return d;
    const base = p.base && typeof p.base === 'object' ? p.base : {};
    const seen = new Set();
    const ex = (Array.isArray(p.exceptions) ? p.exceptions : []).map(cleanException).filter((e) => {
      if (!e) return false; const k = e.scope + '|' + e.key; if (seen.has(k)) return false; seen.add(k); return true;
    }).slice(0, MAX_EXCEPTIONS);
    return {
      v: 1,
      anchor: isIso(p.anchor) ? mondayOf(p.anchor) : d.anchor,
      base: { mode: MODES.includes(base.mode) ? base.mode : 'week', week: cleanDays(base.week, seq(1, 7)), fortnight: cleanDays(base.fortnight, seq(0, 13)) },
      exceptions: ex,
      notify: { browser: !(p.notify && p.notify.browser === false), email: !!(p.notify && p.notify.email) }
    };
  }

  /* ---------- resolución ---------- */
  function findException(p, scope, s) {
    const key = exceptionKey(p, scope, s);
    return (p.exceptions || []).find((e) => e.scope === scope && e.key === key) || null;
  }
  /**
   * Qué toca un día concreto.
   * @returns {{blocks:Array,label:string,off:boolean,source:string,exception:?object}}
   */
  function resolveDay(p, s) {
    for (const scope of SCOPES) {
      const e = findException(p, scope, s);
      if (!e) continue;
      if (scope !== 'day' && e.weekdays && e.weekdays.length && !e.weekdays.includes(weekday(s))) continue;
      return { blocks: e.off ? [] : sortBlocks(e.blocks || []), label: e.label || '', off: !!e.off, source: scope, exception: e };
    }
    const mode = p.base.mode;
    const list = (p.base[mode] || {})[patternKey(p, mode, s)] || [];
    return { blocks: sortBlocks(list), label: '', off: false, source: 'base', exception: null };
  }

  /** Recordatorios de un día: [{ at (minuto del día), offset, block }] ordenados. */
  function remindersForDay(p, s) {
    const r = resolveDay(p, s); const out = [];
    r.blocks.forEach((b) => (b.remind || []).forEach((off) => {
      const at = toMin(b.start) - off;
      if (at >= 0) out.push({ at, offset: off, block: b });
    }));
    return out.sort((a, b) => a.at - b.at);
  }
  function hasReminders(p) {
    if (!p || !p.base) return false;
    const any = (m) => Object.keys(m || {}).some((k) => m[k].some((b) => (b.remind || []).length));
    return any(p.base.week) || any(p.base.fortnight) || (p.exceptions || []).some((e) => (e.blocks || []).some((b) => (b.remind || []).length));
  }

  /** Cuadrícula del mes (semanas lunes→domingo, con días de relleno de los meses vecinos). */
  function monthGrid(y, m) {
    const first = iso(y, m, 1); const start = mondayOf(first); const last = iso(y, m, daysInMonth(y, m));
    const weeks = []; let cur = start;
    while (cur <= last || weeks.length < 4) { const w = []; for (let i = 0; i < 7; i++) { w.push(cur); cur = addDays(cur, 1); } weeks.push(w); if (cur > last) break; }
    return weeks;
  }

  return { SCOPES, MODES, iso, isIso, parts, toDays, fromDays, addDays, weekday, mondayOf, daysInMonth, monthKey, todayIso, toMin, fmtMin, validTime, anchorMonday, fortnightOffset, fortnightStart, patternKey, exceptionKey, rangeOf, inRange, blockEndMin, sortBlocks, cleanBlock, cleanBlocks, cleanException, defaultPlanner, sanitize, findException, resolveDay, remindersForDay, hasReminders, monthGrid, uid };
});
