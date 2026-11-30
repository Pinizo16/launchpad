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
  // Hash scroll after load
  if (location.hash) {
    requestAnimationFrame(() => {
      const el = document.querySelector(location.hash);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
})();
