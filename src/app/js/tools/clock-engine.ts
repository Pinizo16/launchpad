/* Launchpad — motor del reloj: cronómetro, temporizador y alarmas (sin DOM; testeable con Node) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPClock = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_TIMER_MS = (99 * 3600 + 59 * 60 + 59) * 1000;
  const MAX_LAPS = 200;
  const MAX_ALARMS = 50;
  const DAY_NAMES = {
    es: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
    en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  };

  const pad2 = (n) => String(n).padStart(2, '0');
  const num = (v, min, max, def) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };

  // ---- Formatos ----
  function formatStopwatch(ms) {
    const t = Math.max(0, Math.floor(ms));
    const cs = Math.floor((t % 1000) / 10);
    const s = Math.floor(t / 1000) % 60;
    const m = Math.floor(t / 60000) % 60;
    const h = Math.floor(t / 3600000);
    return (h > 0 ? h + ':' + pad2(m) : pad2(m)) + ':' + pad2(s) + '.' + pad2(cs);
  }

  // Cuenta atrás: se redondea hacia arriba para que 00:00 solo aparezca al terminar
  function formatCountdown(ms) {
    const total = Math.ceil(Math.max(0, ms) / 1000);
    const s = total % 60;
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    return (h > 0 ? pad2(h) + ':' : '') + pad2(m) + ':' + pad2(s);
  }

  function tzInfo(date) {
    const d = date || new Date();
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const a = Math.abs(off);
    let name = '';
    try { name = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { /* sin Intl */ }
    return { name, offset: 'UTC' + sign + pad2(Math.floor(a / 60)) + ':' + pad2(a % 60) };
  }

  // ---- Cronómetro ----
  function swInitial() { return { status: 'idle', acc: 0, startedAt: null, laps: [], lastLap: 0 }; }
  function swElapsed(s, now) {
    return s.status === 'running' ? s.acc + Math.max(0, now - s.startedAt) : s.acc;
  }
  function swStart(s, now) {
    return s.status === 'running' ? s : { ...s, status: 'running', startedAt: now };
  }
  function swPause(s, now) {
    if (s.status !== 'running') return s;
    return { ...s, status: 'paused', acc: swElapsed(s, now), startedAt: null };
  }
  function swReset() { return swInitial(); }
  function swLap(s, now) {
    if (s.status !== 'running') return s;
    const total = swElapsed(s, now);
    const lap = { n: s.laps.length + 1, split: Math.max(0, total - s.lastLap), total };
    return { ...s, laps: [lap, ...s.laps].slice(0, MAX_LAPS), lastLap: total };
  }
  function swSanitize(raw) {
    if (!raw || typeof raw !== 'object') return swInitial();
    const status = ['idle', 'running', 'paused'].includes(raw.status) ? raw.status : 'idle';
    const s = {
      status,
      acc: num(raw.acc, 0, 1e12, 0),
      startedAt: status === 'running' ? num(raw.startedAt, 0, 1e15, null) : null,
      laps: Array.isArray(raw.laps) ? raw.laps.slice(0, MAX_LAPS).map((l, i) => ({
        n: num(l && l.n, 1, 1e6, i + 1), split: num(l && l.split, 0, 1e12, 0), total: num(l && l.total, 0, 1e12, 0),
      })) : [],
      lastLap: num(raw.lastLap, 0, 1e12, 0),
    };
    if (s.status === 'running' && s.startedAt == null) return swInitial();
    return s;
  }

  // ---- Temporizador ----
  function tmInitial(duration) {
    const d = num(duration, 0, MAX_TIMER_MS, 0);
    return { status: 'idle', duration: d, remaining: d, endAt: null };
  }
  function tmSetDuration(s, duration) {
    if (s.status === 'running' || s.status === 'paused') return s;
    return tmInitial(duration);
  }
  function tmRemaining(s, now) {
    if (s.status === 'running') return Math.max(0, s.endAt - now);
    if (s.status === 'done') return 0;
    return s.remaining;
  }
  function tmStart(s, now) {
    if (s.status === 'running' || s.status === 'done' || s.duration <= 0) return s;
    const remaining = s.status === 'paused' ? s.remaining : s.duration;
    return { ...s, status: 'running', remaining, endAt: now + remaining };
  }
  function tmPause(s, now) {
    if (s.status !== 'running') return s;
    return { ...s, status: 'paused', remaining: Math.max(0, s.endAt - now), endAt: null };
  }
  function tmReset(s) { return tmInitial(s.duration); }
  // Marca como terminado si venció; "finished" solo es true en la transición
  function tmSettle(s, now) {
    if (s.status === 'running' && s.endAt <= now) {
      return { state: { ...s, status: 'done', remaining: 0 }, finished: true, at: s.endAt };
    }
    return { state: s, finished: false, at: null };
  }
  function tmSanitize(raw) {
    if (!raw || typeof raw !== 'object') return tmInitial(0);
    const duration = num(raw.duration, 0, MAX_TIMER_MS, 0);
    const status = ['idle', 'running', 'paused', 'done'].includes(raw.status) ? raw.status : 'idle';
    if (status === 'running') {
      const endAt = num(raw.endAt, 0, 1e15, null);
      return endAt == null ? tmInitial(duration) : { status, duration, remaining: duration, endAt };
    }
    if (status === 'paused') {
      return { status, duration, remaining: num(raw.remaining, 0, duration, duration), endAt: null };
    }
    if (status === 'done') return { status, duration, remaining: 0, endAt: num(raw.endAt, 0, 1e15, null) };
    return tmInitial(duration);
  }

  // ---- Alarmas ----
  function parseTime(str) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    const h = +m[1];
    const mi = +m[2];
    return h > 23 || mi > 59 ? null : { h, m: mi };
  }

  function sanitizeAlarm(a) {
    if (!a || typeof a !== 'object') return null;
    const t = parseTime(a.time);
    if (!t) return null;
    let date = '';
    if (typeof a.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.date)) {
      const p = a.date.split('-').map(Number);
      const dt = new Date(p[0], p[1] - 1, p[2]);
      if (dt.getFullYear() === p[0] && dt.getMonth() === p[1] - 1 && dt.getDate() === p[2]) date = a.date;
    }
    const days = date ? [] : (Array.isArray(a.days)
      ? [...new Set(a.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((x, y) => (x as any) - (y as any))
      : []);
    let emailHours = Number(a.emailHoursBefore);
    if (!Number.isFinite(emailHours)) emailHours = 0;
    emailHours = Math.max(0, Math.min(168, Math.round(emailHours)));
    const id = typeof a.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(a.id) ? a.id : null;
    return {
      id: id || 'a' + Math.random().toString(36).slice(2, 10),
      time: pad2(t.h) + ':' + pad2(t.m),
      label: String(a.label == null ? '' : a.label).replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 60),
      days,
      date,
      kind: a.kind === 'reminder' ? 'reminder' : 'alarm',
      enabled: a.enabled !== false,
      armedAt: num(a.armedAt, 0, 1e15, 0),
      sound: typeof a.sound === 'string' && /^[a-z0-9_-]{1,24}$/.test(a.sound) ? a.sound : '',
      emailRemind: !!(a.emailRemind && (date || days.length === 0)),
      emailHoursBefore: emailHours,
      emailSentAt: num(a.emailSentAt, 0, 1e15, 0),
      tz: typeof a.tz === 'string' && /^[A-Za-z0-9_\/+-]{1,64}$/.test(a.tz) ? a.tz : '',
    };
  }

  function sanitizeAlarms(list) {
    if (!Array.isArray(list)) return [];
    return list.map(sanitizeAlarm).filter(Boolean).slice(0, MAX_ALARMS);
  }

  function occurrenceOn(alarm, day) {
    const t = parseTime(alarm.time);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.h, t.m, 0, 0).getTime();
  }

  function occurrenceAtDate(alarm, dateStr) {
    const t = parseTime(alarm.time);
    if (!t || !dateStr) return null;
    const p = dateStr.split('-').map(Number);
    if (p.length !== 3) return null;
    return new Date(p[0], p[1] - 1, p[2], t.h, t.m, 0, 0).getTime();
  }

  // Alarmas cuyo disparo cae en (fromMs, toMs]; una vez por alarma única
  function dueAlarms(alarms, fromMs, toMs) {
    const out = [];
    if (!(toMs > fromMs)) return out;
    const start = new Date(fromMs);
    start.setHours(0, 0, 0, 0);
    for (const alarm of alarms) {
      if (!alarm || !alarm.enabled || !parseTime(alarm.time)) continue;
      if (alarm.date) {
        const at = occurrenceAtDate(alarm, alarm.date);
        if (at != null && at > fromMs && at <= toMs && at >= (alarm.armedAt || 0)) out.push({ alarm, at });
        continue;
      }
      const days = alarm.days || [];
      const d = new Date(start.getTime());
      for (let i = 0; i < 10 && d.getTime() <= toMs; i++, d.setDate(d.getDate() + 1)) {
        if (days.length && !days.includes(d.getDay())) continue;
        const at = occurrenceOn(alarm, d);
        if (at > fromMs && at <= toMs && at >= (alarm.armedAt || 0)) {
          out.push({ alarm, at });
          if (!days.length) break;
        }
      }
    }
    return out.sort((x, y) => x.at - y.at);
  }

  function nextOccurrence(alarm, nowMs) {
    if (!alarm || !parseTime(alarm.time)) return null;
    if (alarm.date) {
      const at = occurrenceAtDate(alarm, alarm.date);
      if (at != null && at > nowMs && at >= (alarm.armedAt || 0)) return at;
      return null;
    }
    const days = alarm.days || [];
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    for (let i = 0; i < 9; i++, d.setDate(d.getDate() + 1)) {
      if (days.length && !days.includes(d.getDay())) continue;
      const at = occurrenceOn(alarm, d);
      if (at > nowMs && at >= (alarm.armedAt || 0)) return at;
    }
    return null;
  }

  function describeDays(days, lang, date) {
    const L = lang === 'es' ? 'es' : 'en';
    if (date) {
      try {
        const p = String(date).split('-').map(Number);
        const dt = new Date(p[0], p[1] - 1, p[2]);
        return dt.toLocaleDateString(L === 'en' ? 'en-US' : 'es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
      } catch (_) { return String(date); }
    }
    const names = DAY_NAMES[L];
    const d = [...new Set(days || [])].sort((a, b) => (a as any) - (b as any));
    if (!d.length) return L === 'en' ? 'Once' : 'Una vez';
    if (d.length === 7) return L === 'en' ? 'Every day' : 'Todos los días';
    if (d.join() === '1,2,3,4,5') return L === 'en' ? 'Weekdays' : 'Lun–Vie';
    if (d.join() === '0,6') return L === 'en' ? 'Weekends' : 'Fines de semana';
    const order = [1, 2, 3, 4, 5, 6, 0].filter((x) => d.includes(x));
    return order.map((x) => names[x]).join(', ');
  }

  function formatRelative(ms, lang) {
    const en = lang === 'en';
    const mins = Math.max(0, Math.floor(ms / 60000));
    if (mins < 1) return en ? 'in less than 1 min' : 'en menos de 1 min';
    const dd = Math.floor(mins / 1440);
    const hh = Math.floor((mins % 1440) / 60);
    const mm = mins % 60;
    const parts = [];
    if (dd) parts.push(dd + ' d');
    if (hh) parts.push(hh + ' h');
    if (mm && !dd) parts.push(mm + ' min');
    return (en ? 'in ' : 'en ') + parts.join(' ');
  }

  // Tiempo restante legible: 6 h 52 min · 52 min 10 s · 45 s
  function formatRemaining(ms, lang) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const d = Math.floor(total / 86400);
    const hh = Math.floor((total % 86400) / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    if (d > 0) return d + ' d ' + hh + ' h ' + mm + ' min';
    if (hh > 0) return hh + ' h ' + mm + ' min';
    if (mm > 0) return mm + ' min ' + ss + ' s';
    return ss + ' s';
  }

  // ---- Controles: selector de hora y repeticiones ----
  const PRESET_DAYS = { once: [], daily: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] };

  function wrap(n, min, max) {
    const span = max - min + 1;
    return (((n - min) % span) + span) % span + min;
  }

  // "HH:MM" -> {h, m, pm}; en 12 h la hora va de 1 a 12
  function timeToParts(str, h12) {
    const t = parseTime(str);
    if (!t) return null;
    if (!h12) return { h: t.h, m: t.m, pm: t.h >= 12 };
    return { h: t.h % 12 === 0 ? 12 : t.h % 12, m: t.m, pm: t.h >= 12 };
  }

  function partsToTime(parts, h12) {
    let h = parts.h;
    if (h12) h = (h % 12) + (parts.pm ? 12 : 0);
    return pad2(h) + ':' + pad2(parts.m);
  }

  function presetOf(days, date) {
    if (date) return 'dated';
    const d = [...new Set(days || [])].sort((a, b) => (a as any) - (b as any)).join();
    if (d === '') return 'once';
    if (d === PRESET_DAYS.daily.join()) return 'daily';
    if (d === PRESET_DAYS.weekdays.join()) return 'weekdays';
    if (d === PRESET_DAYS.weekends.join()) return 'weekends';
    return 'custom';
  }

  return {
    MAX_TIMER_MS, MAX_ALARMS, pad2, formatStopwatch, formatCountdown, tzInfo,
    swInitial, swElapsed, swStart, swPause, swReset, swLap, swSanitize,
    tmInitial, tmSetDuration, tmRemaining, tmStart, tmPause, tmReset, tmSettle, tmSanitize,
    parseTime, sanitizeAlarm, sanitizeAlarms, dueAlarms, nextOccurrence, describeDays, formatRelative, occurrenceAtDate,
    formatRemaining, PRESET_DAYS, wrap, timeToParts, partsToTime, presetOf,
  };
});
