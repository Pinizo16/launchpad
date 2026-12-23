(function () {
  function detectLang() {
    try {
      const stored = localStorage.getItem('launchpad_lang');
      if (stored === 'en' || stored === 'es') return stored;
    } catch (_) {}
    const nav = (navigator.language || 'es').toLowerCase();
    return nav.startsWith('en') ? 'en' : 'es';
  }
  function detectTheme() {
    try {
      const stored = localStorage.getItem('launchpad_theme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch (_) {}
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  function apply() {
    const lang = detectLang();
    const theme = detectTheme();
    document.documentElement.setAttribute('data-lang', lang);
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.lang = lang;
    const titleEl = document.querySelector('title');
    if (titleEl) {
      const es = titleEl.getAttribute('data-title-es');
      const en = titleEl.getAttribute('data-title-en');
      if (es && en) titleEl.textContent = lang === 'en' ? en : es;
    }
  }
  window.LPHelp = {
    setLang(lang) {
      try { localStorage.setItem('launchpad_lang', lang); } catch (_) {}
      apply();
    },
    setTheme(theme) {
      try { localStorage.setItem('launchpad_theme', theme); } catch (_) {}
      apply();
    },
    toggleLang() {
      const cur = document.documentElement.getAttribute('data-lang') || 'es';
      this.setLang(cur === 'es' ? 'en' : 'es');
    },
    toggleTheme() {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      this.setTheme(cur === 'dark' ? 'light' : 'dark');
    }
  };
  apply();
  // Botones de idioma y tema (la CSP no admite manejadores de eventos en línea)
  document.querySelectorAll('[data-help-action]').forEach((el) => {
    el.addEventListener('click', () => {
      const fn = window.LPHelp[el.getAttribute('data-help-action')];
      if (typeof fn === 'function') fn.call(window.LPHelp);
    });
  });
  // Los ids se repiten en es/en: se desplaza al que está visible en el idioma actual
  function visibleTarget(id) {
    const all = document.querySelectorAll('[id="' + id.replace(/"/g, '') + '"]');
    for (const el of all) if (el.getClientRects().length) return el;
    return null;
  }
  function goTo(hash, smooth) {
    if (!hash || hash.length < 2) return false;
    const el = visibleTarget(decodeURIComponent(hash.slice(1)));
    if (!el) return false;
    el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    return true;
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a) return;
    if (goTo(a.getAttribute('href'), true)) {
      e.preventDefault();
      try { history.replaceState(null, '', a.getAttribute('href')); } catch (_) {}
    }
  });
  if (location.hash) requestAnimationFrame(() => goTo(location.hash, true));
})();
