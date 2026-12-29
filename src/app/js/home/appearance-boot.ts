/**
 * Launchpad — arranque de la apariencia (Bloque F1). Script síncrono y mínimo, justo después de <body>: aplica el modo, la paleta
 * y el fondo guardados en este navegador (localStorage «lp_appearance_v1», que escribe js/home/appearance.js) ANTES del primer pintado,
 * para que no haya un destello con los colores por defecto. Si no hay nada guardado o algo falla, no hace nada.
 * Solo escribe valores validados (colores #rrggbb y una URL https o la ruta de Drive del mismo origen, sin comillas) mediante CSSOM, que la CSP permite.
 */
(function () {
  'use strict';
  try {
    var raw = window.localStorage.getItem('lp_appearance_v1');
    var b = document.body;
    if (!raw || !b) return;
    var c = JSON.parse(raw);
    if (!c || typeof c !== 'object') return;
    var HEX = /^#[0-9a-f]{6}$/i;
    var mode = c.mode;
    if (mode === 'system') mode = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    if (mode !== 'light' && mode !== 'dark') mode = null;
    if (mode) {
      var de = document.documentElement;
      de.classList.remove('theme-dark', 'theme-light'); b.classList.remove('theme-dark', 'theme-light');
      de.classList.add('theme-' + mode); b.classList.add('theme-' + mode);
      de.dataset.theme = mode;
    }
    if (c.vars && c.base === mode) {
      Object.keys(c.vars).forEach(function (k) {
        if (/^--[a-z-]{2,24}$/.test(k) && HEX.test(c.vars[k])) b.style.setProperty(k, c.vars[k]);
      });
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta && HEX.test(c.vars['--bg'] || '')) meta.setAttribute('content', c.vars['--bg']);
    }
    var g = c.bg;
    if (g && (g.kind === 'color' || g.kind === 'gradient' || g.kind === 'image')) {
      var el = document.createElement('div');
      el.id = 'lpBg'; el.className = 'lp-bg'; el.setAttribute('aria-hidden', 'true');
      if (g.kind === 'color' && HEX.test(g.color)) el.style.backgroundColor = g.color;
      else if (g.kind === 'gradient' && HEX.test(g.from) && HEX.test(g.to)) el.style.backgroundImage = 'linear-gradient(' + (Number(g.angle) || 0) + 'deg,' + g.from + ',' + g.to + ')';
      else if (g.kind === 'image' && typeof g.url === 'string' && (/^https:\/\/[^\s"'\\<>]+$/i.test(g.url) || /^api\/index\.php\?path=drive%2Fcontent&id=[A-Za-z0-9_-]{10,128}$/.test(g.url))) el.style.backgroundImage = 'url("' + g.url + '")';
      else return;
      el.style.opacity = String(Math.max(0.05, Math.min(1, (Number(g.opacity) || 100) / 100)));
      var blur = Math.max(0, Math.min(40, Number(g.blur) || 0));
      if (blur) { el.style.filter = 'blur(' + blur + 'px)'; el.classList.add('is-blurred'); }
      b.insertBefore(el, b.firstChild);
      b.classList.add('lp-has-bg');
    }
  } catch (e) { /* sin almacenamiento o datos corruptos: se usa la apariencia por defecto */ }
})();
