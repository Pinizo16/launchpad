/**
 * Launchpad — Actividad (bloque E1): mapa de calor semanal (7 × 24), aperturas de los últimos 90 días y sección «Enfoque».
 * Módulo opcional cargado por ext.js al abrir la vista Actividad (js + css + i18n/activityx.*.json).
 * Servidor: api/_x_activity.php (GET heatmap) y, para «Enfoque», la ruta que ya existe del Pomodoro (GET focus).
 * Los datos reales son los únicos que se pintan: si no hay aperturas o sesiones, se dice y no se inventa nada.
 * Todo texto se escapa antes de insertarse en el DOM.
 */
(function () {
  'use strict';

  const T = (k, ...a) => window.LPI18n.t(k, ...a);
  const lang = () => ((window.LPI18n && window.LPI18n.getLang && window.LPI18n.getLang()) || document.documentElement.lang || 'es');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let host = null; let tip = null; let lastLoad = 0; let seq = 0; let built = false;

  /* ---------- formato ---------- */
  function weekdays(style) { // lunes primero (el 1 de enero de 2024 fue lunes)
    const f = new Intl.DateTimeFormat(lang(), { weekday: style, timeZone: 'UTC' });
    return [0, 1, 2, 3, 4, 5, 6].map((i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))));
  }
  const dateLabel = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat(lang(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
  };
  const opens = (n) => T(n === 1 ? 'ax.opens.one' : 'ax.opens.other', n.toLocaleString(lang()));
  const hh = (h) => String(h).padStart(2, '0') + ':00';
  const level = (v, max) => (v <= 0 || max <= 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((4 * v) / max))));
  const ymdAdd = (ymd, days) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + days));
    return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0');
  };
  const dowMon0 = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; };

  /* ---------- tooltip único ---------- */
  function showTip(cell) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'ax-tip'; tip.setAttribute('role', 'tooltip'); tip.id = 'axTip'; document.body.appendChild(tip); }
    tip.textContent = cell.getAttribute('data-tip') || '';
    tip.hidden = false;
    const r = cell.getBoundingClientRect();
    const w = tip.offsetWidth; const h = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
    tip.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + 'px';
    cell.setAttribute('aria-describedby', 'axTip');
  }
  function hideTip(cell) { if (tip) tip.hidden = true; if (cell) cell.removeAttribute('aria-describedby'); }

  /** Cuadrícula accesible: tabla con role=grid, navegación con flechas y tooltip al pasar el tazón o enfocar. */
  function heatTable(opts) {
    const rows = opts.rows; const cols = opts.cols;
    let html = '<table class="ax-heat ' + (opts.cls || '') + '" role="grid" aria-label="' + esc(opts.label) + '"><thead><tr><td class="ax-corner"></td>' +
      opts.colHeads.map((c) => '<th scope="col" class="ax-colh" aria-label="' + esc(c.aria || c.text) + '">' + esc(c.text) + '</th>').join('') + '</tr></thead><tbody>';
    for (let r = 0; r < rows; r++) {
      html += '<tr><th scope="row" class="ax-rowh">' + esc(opts.rowHeads[r]) + '</th>';
      for (let c = 0; c < cols; c++) {
        const cell = opts.cell(r, c);
        if (!cell) { html += '<td class="ax-c ax-blank" role="presentation"></td>'; continue; }
        html += '<td class="ax-c ax-l' + cell.lvl + '" role="gridcell" tabindex="-1" data-r="' + r + '" data-c="' + c + '" data-tip="' + esc(cell.tip) + '" aria-label="' + esc(cell.tip) + '"></td>';
      }
      html += '</tr>';
    }
    return html + '</tbody></table>';
  }
  function wireGrid(table) {
    const cells = [...table.querySelectorAll('td[role="gridcell"]')];
    if (!cells.length) return;
    cells[0].tabIndex = 0;
    const at = (r, c) => table.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
    table.addEventListener('mouseover', (e) => { const c = e.target.closest('td[role="gridcell"]'); if (c) showTip(c); });
    table.addEventListener('mouseout', (e) => { const c = e.target.closest('td[role="gridcell"]'); if (c) hideTip(c); });
    table.addEventListener('focusin', (e) => { const c = e.target.closest('td[role="gridcell"]'); if (c) { cells.forEach((x) => { x.tabIndex = -1; }); c.tabIndex = 0; showTip(c); } });
    table.addEventListener('focusout', (e) => { const c = e.target.closest('td[role="gridcell"]'); if (c) hideTip(c); });
    table.addEventListener('keydown', (e) => {
      const c = e.target.closest('td[role="gridcell"]');
      if (!c) return;
      let r = +c.dataset.r; let k = +c.dataset.c;
      const rows = table.tBodies[0].rows.length; const cols = cells.reduce((m, x) => Math.max(m, +x.dataset.c + 1), 0);
      if (e.key === 'ArrowRight') k++; else if (e.key === 'ArrowLeft') k--; else if (e.key === 'ArrowDown') r++; else if (e.key === 'ArrowUp') r--;
      else if (e.key === 'Home') k = 0; else if (e.key === 'End') k = cols - 1; else return;
      e.preventDefault();
      for (let guard = 0; guard < rows + cols; guard++) { // salta huecos vacíos
        const n = at(Math.max(0, Math.min(rows - 1, r)), Math.max(0, Math.min(cols - 1, k)));
        if (n) { n.focus(); return; }
        if (e.key === 'ArrowRight' || e.key === 'End') k--; else if (e.key === 'ArrowLeft' || e.key === 'Home') k++; else if (e.key === 'ArrowDown') r--; else r++;
      }
    });
  }
  const legend = () => '<div class="ax-legend" aria-hidden="true"><span>' + esc(T('ax.less')) + '</span>' + [0, 1, 2, 3, 4].map((l) => '<i class="ax-sw ax-l' + l + '"></i>').join('') + '<span>' + esc(T('ax.more')) + '</span></div>';

  /* ---------- secciones ---------- */
  function weeklyHtml(d) {
    const names = weekdays('long'); const short = weekdays('short');
    let max = 0; d.grid.forEach((row) => row.forEach((v) => { if (v > max) max = v; }));
    let best = null;
    d.grid.forEach((row, r) => row.forEach((v, h) => { if (v > 0 && (!best || v > best.v)) best = { r, h, v }; }));
    const summary = d.total === 0
      ? T('ax.empty')
      : T('ax.summary', opens(d.total), d.since ? dateLabel(new Date(d.since).toISOString().slice(0, 10)) : '—') + ' ' + (best ? T('ax.peak', names[best.r], hh(best.h), opens(best.v)) : '');
    const table = heatTable({
      rows: 7, cols: 24, label: T('ax.weekly.title'), cls: 'ax-weekly', rowHeads: short,
      colHeads: Array.from({ length: 24 }, (_, h) => ({ text: h % 3 === 0 ? String(h) : '', aria: hh(h) })),
      cell: (r, h) => ({ lvl: level(d.grid[r][h], max), tip: names[r] + ' · ' + hh(h) + ' · ' + opens(d.grid[r][h]) }),
    });
    return '<section class="ax-sec" aria-labelledby="axWeeklyH"><h2 class="section-title" id="axWeeklyH">' + esc(T('ax.weekly.title')) + '</h2>' +
      '<p class="ax-sum">' + esc(summary) + '</p><div class="ax-scroll">' + table + '</div>' + (d.total ? legend() : '') + '</section>';
  }

  function dailyHtml(d) {
    const keep = d.keepDays || 90;
    const start = ymdAdd(d.today, -(keep - 1));
    const offset = dowMon0(start); // huecos antes del primer día para alinear por semanas (lunes arriba)
    const weeks = Math.ceil((offset + keep) / 7);
    const map = d.days || {};
    let max = 0; Object.keys(map).forEach((k) => { if (map[k] > max) max = map[k]; });
    const dayOf = (r, w) => { const i = w * 7 + r - offset; return i >= 0 && i < keep ? ymdAdd(start, i) : null; };
    const short = weekdays('short');
    const mFmt = new Intl.DateTimeFormat(lang(), { month: 'short', timeZone: 'UTC' });
    const colHeads = Array.from({ length: weeks }, (_, w) => {
      const first = dayOf(0, w) || dayOf(6, w);
      const showM = first && (w === 0 || first.slice(8) <= '07');
      return { text: showM ? mFmt.format(new Date(first + 'T00:00:00Z')) : '', aria: first ? dateLabel(first) : '' };
    });
    const total90 = Object.keys(map).reduce((s, k) => s + map[k], 0);
    const table = heatTable({
      rows: 7, cols: weeks, label: T('ax.daily.title', keep), cls: 'ax-daily', rowHeads: short.map((s, i) => (i % 2 === 0 ? s : '')), colHeads,
      cell: (r, w) => { const day = dayOf(r, w); return day ? { lvl: level(map[day] || 0, max), tip: dateLabel(day) + ' · ' + opens(map[day] || 0) } : null; },
    });
    return '<section class="ax-sec" aria-labelledby="axDailyH"><h2 class="section-title" id="axDailyH">' + esc(T('ax.daily.title', keep)) + '</h2>' +
      '<p class="ax-sum">' + esc(total90 ? T('ax.daily.sum', opens(total90)) : T('ax.empty')) + '</p><div class="ax-scroll">' + table + '</div>' + (total90 ? legend() : '') + '</section>';
  }

  function focusHtml(f) {
    const week = Array.isArray(f.week) ? f.week : [];
    const mins = week.map((x) => Math.round((x.s || 0) / 60));
    const sessions = week.reduce((s, x) => s + (x.n || 0), 0);
    const totalMin = mins.reduce((s, x) => s + x, 0);
    const max = Math.max(1, ...mins);
    const body = sessions === 0 && totalMin === 0
      ? '<p class="ax-sum">' + esc(T('ax.focus.empty')) + '</p>'
      : '<p class="ax-sum">' + esc(T('ax.focus.week', totalMin.toLocaleString(lang()), sessions.toLocaleString(lang()))) + '</p>' +
        '<ul class="ax-bars" aria-label="' + esc(T('ax.focus.perDay')) + '">' + week.map((x, i) => {
          const lab = dateLabel(x.day) + ' · ' + T('ax.focus.min', mins[i]) + ' · ' + T(x.n === 1 ? 'ax.focus.sess.one' : 'ax.focus.sess.other', x.n || 0);
          const dn = new Intl.DateTimeFormat(lang(), { weekday: 'short', timeZone: 'UTC' }).format(new Date(x.day + 'T00:00:00Z'));
          return '<li class="ax-bar" tabindex="0" data-tip="' + esc(lab) + '" aria-label="' + esc(lab) + '"><span class="ax-bar-fill" style="height:' + Math.round((mins[i] / max) * 100) + '%"></span><span class="ax-bar-l">' + esc(dn) + '</span></li>';
        }).join('') + '</ul>';
    return '<section class="ax-sec" aria-labelledby="axFocusH"><h2 class="section-title" id="axFocusH">' + esc(T('ax.focus.title')) + '</h2>' + body + '</section>';
  }

  /* ---------- carga ---------- */
  async function fetchJson(path) {
    const r = await fetch('api/index.php?path=' + encodeURIComponent(path), { credentials: 'include' });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }

  async function load() {
    const my = ++seq;
    lastLoad = Date.now();
    let html = '';
    try {
      const d = await fetchJson('heatmap');
      if (my !== seq) return;
      html += weeklyHtml(d) + dailyHtml(d);
    } catch (e) {
      if (my !== seq) return;
      host.innerHTML = '<p class="ax-sum ax-err">' + esc(T('ax.error')) + '</p>';
      lastLoad = 0;
      return;
    }
    try {
      const f = await fetchJson('focus'); // registros reales del Pomodoro, si el módulo de Organización existe
      if (my !== seq) return;
      html += focusHtml(f);
    } catch (e) { /* sin módulo de enfoque: la sección no se muestra */ }
    if (my !== seq) return;
    host.innerHTML = html;
    host.querySelectorAll('table.ax-heat').forEach(wireGrid);
    host.querySelectorAll('.ax-bar').forEach((b) => {
      b.addEventListener('mouseenter', () => showTip(b)); b.addEventListener('mouseleave', () => hideTip(b));
      b.addEventListener('focus', () => showTip(b)); b.addEventListener('blur', () => hideTip(b));
    });
  }

  function mount(root) {
    if (!built) {
      const grid = root.querySelector('#statsGrid');
      if (!grid) return;
      host = document.createElement('div');
      host.id = 'axHost'; host.className = 'ax-host';
      host.setAttribute('aria-live', 'polite');
      grid.parentNode.insertBefore(host, grid.nextSibling);
      built = true;
    }
    if (Date.now() - lastLoad > 10000) load();
  }

  window.LPActivityExt = { mount };
})();
