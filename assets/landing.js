(() => {
  const loginUrl = 'app/api/auth/login.php';
  const appUrl = 'app/';
  const MEDIA = new URL('assets/media/', window.location.href).href;

  function pickLang() {
    const nav = (navigator.language || navigator.userLanguage || 'es').toLowerCase();
    return nav.startsWith('en') ? 'en' : 'es';
  }
  const LANG = pickLang();
  document.documentElement.lang = LANG;

  const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => darkMq.matches;
  const applyTheme = () => { document.documentElement.dataset.theme = isDark() ? 'dark' : 'light'; };
  applyTheme();

  const I18N = {
    es: {
      skip: 'Saltar al contenido',
      'nav.features': 'Funciones', 'nav.login': 'Entrar', 'nav.start': 'Empezar', 'nav.open': 'Abrir panel',
      'hero.t1': 'Todo tu día en', 'hero.t2': 'un solo panel.',
      'hero.lede': 'Atajos, grupos, IA, archivos y agenda con tu cuenta de Google.',
      'hero.cta': 'Empezar con Google', 'hero.ctaOpen': 'Abrir Launchpad',
      'feat.title': 'Cinco pestañas. Cero vueltas.',
      'tab.home': 'Inicio', 'tab.groups': 'Grupos', 'tab.ai': 'IAs', 'tab.files': 'Archivos', 'tab.org': 'Organización',
      'cap.home': 'Tus sitios, a un clic.',
      'cap.groups': 'Abre un grupo entero de golpe.',
      'cap.ai': 'Una IA con memoria que busca y guarda por ti.',
      'cap.files': 'Tu Drive, junto a tus atajos.',
      'cap.org': 'Tu agenda y tus avisos, siempre a mano.',
      'chip.search': 'Búsqueda global · Ctrl K', 'chip.keys': 'Atajos de teclado', 'chip.theme': 'Oscuro y claro', 'chip.lang': 'Español e inglés',
      'cta.t': 'Empieza hoy.', 'cta.btn': 'Empezar con Google',
      'footer.privacy': 'Privacidad', 'footer.terms': 'Términos', 'footer.login': 'Entrar', 'footer.open': 'Abrir panel',
      'alt.home': 'Pestaña Inicio de Launchpad con atajos', 'alt.groups': 'Grupos de pestañas en Launchpad', 'alt.ai': 'Chat con IA en Launchpad',
      'alt.files': 'Archivos de Drive en Launchpad', 'alt.org': 'Organización: agenda y avisos en Launchpad',
      'pause': 'Pausar vídeo', 'play': 'Reproducir vídeo',
      'title': 'Launchpad — Todo tu día en un solo panel',
      'desc': 'Launchpad: atajos, grupos, IA, archivos y agenda en un solo panel.',
    },
    en: {
      skip: 'Skip to content',
      'nav.features': 'Features', 'nav.login': 'Sign in', 'nav.start': 'Get started', 'nav.open': 'Open app',
      'hero.t1': 'Your whole day in', 'hero.t2': 'one panel.',
      'hero.lede': 'Shortcuts, groups, AI, files and schedule with your Google account.',
      'hero.cta': 'Continue with Google', 'hero.ctaOpen': 'Open Launchpad',
      'feat.title': 'Five tabs. Zero detours.',
      'tab.home': 'Home', 'tab.groups': 'Groups', 'tab.ai': 'AI', 'tab.files': 'Files', 'tab.org': 'Organization',
      'cap.home': 'Your sites, one click away.',
      'cap.groups': 'Open a whole group at once.',
      'cap.ai': 'An AI with memory that searches and saves for you.',
      'cap.files': 'Your Drive, next to your shortcuts.',
      'cap.org': 'Your schedule and reminders, always at hand.',
      'chip.search': 'Global search · Ctrl K', 'chip.keys': 'Keyboard shortcuts', 'chip.theme': 'Dark and light', 'chip.lang': 'Spanish and English',
      'cta.t': 'Start today.', 'cta.btn': 'Continue with Google',
      'footer.privacy': 'Privacy', 'footer.terms': 'Terms', 'footer.login': 'Sign in', 'footer.open': 'Open app',
      'alt.home': 'Launchpad Home tab with shortcuts', 'alt.groups': 'Tab groups in Launchpad', 'alt.ai': 'AI chat in Launchpad',
      'alt.files': 'Drive files in Launchpad', 'alt.org': 'Organization: schedule and reminders in Launchpad',
      'pause': 'Pause video', 'play': 'Play video',
      'title': 'Launchpad — Your whole day in one panel',
      'desc': 'Launchpad: shortcuts, groups, AI, files and schedule in one panel.',
    },
  };
  const t = (k) => (I18N[LANG] && I18N[LANG][k]) || I18N.es[k] || k;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (k) el.textContent = t(k);
  });
  document.title = t('title');
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', t('desc'));

  /* ---------- Sesión: los botones pasan a «Abrir» si ya hay cuenta ---------- */
  const setAuthed = (on) => {
    document.querySelectorAll('#heroCta, #finalCta, #navCta').forEach((a) => {
      const label = a.querySelector('.cta-label');
      a.href = on ? appUrl : loginUrl;
      if (label) {
        label.textContent = on
          ? t('hero.ctaOpen')
          : (a.id === 'navCta' ? t('nav.start') : (a.id === 'finalCta' ? t('cta.btn') : t('hero.cta')));
      }
    });
    const sec = document.getElementById('navSecondary');
    const foot = document.getElementById('footerLogin');
    if (sec) { sec.href = on ? appUrl : loginUrl; sec.textContent = on ? t('nav.open') : t('nav.login'); }
    if (foot) { foot.href = on ? appUrl : loginUrl; foot.textContent = on ? t('footer.open') : t('footer.login'); }
  };
  fetch(new URL('app/api/index.php?path=me', location.href).href, { credentials: 'include' })
    .then((r) => r.json())
    .then((d) => setAuthed(!!(d && d.authenticated)))
    .catch(() => setAuthed(false));

  const navEl = document.getElementById('siteNav');
  window.addEventListener('scroll', () => {
    if (navEl) navEl.classList.toggle('scrolled', window.scrollY > 12);
  }, { passive: true });

  /* ---------- Utilidades de medios ---------- */
  function pickQuality() {
    try { if (navigator.connection && navigator.connection.saveData) return '720p'; } catch (_) {}
    const w = Math.max(window.innerWidth || 0, screen.width || 0);
    return ((w * (window.devicePixelRatio || 1)) >= 1400) ? '1080p' : '720p';
  }
  function probeSrc(candidates, onFound) {
    let i = 0;
    const next = () => {
      if (i >= candidates.length) return;
      const url = candidates[i++];
      const img = new Image();
      img.onload = () => onFound(url);
      img.onerror = next;
      img.src = url;
    };
    next();
  }
  const variants = (base, ext) => {
    const theme = isDark() ? 'dark' : 'light';
    const otherTheme = theme === 'dark' ? 'light' : 'dark';
    const otherL = LANG === 'es' ? 'en' : 'es';
    return [
      `${base}-${LANG}-${theme}.${ext}`, `${base}-${LANG}-${otherTheme}.${ext}`,
      `${base}-${otherL}-${theme}.${ext}`, `${base}-${otherL}-${otherTheme}.${ext}`,
    ].map((n) => MEDIA + n);
  };

  /* ---------- Vídeo del hero (idioma + tema del sistema) ---------- */
  function mountHeroVideo() {
    const video = document.getElementById('heroVideo');
    if (!video) return;
    const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const wrap = video.parentElement;
    let pauseBtn = wrap && wrap.querySelector('.vid-pause');
    if (wrap && !pauseBtn) {
      const tools = document.createElement('div');
      tools.className = 'hero-video-tools';
      pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'vid-lang vid-pause';
      tools.appendChild(pauseBtn);
      wrap.appendChild(tools);
      pauseBtn.addEventListener('click', () => {
        if (video.paused) video.play().catch(() => {}); else video.pause();
      });
    }
    const syncPause = () => {
      if (!pauseBtn) return;
      const playing = !video.paused;
      pauseBtn.setAttribute('aria-pressed', playing ? 'false' : 'true');
      pauseBtn.setAttribute('aria-label', t(playing ? 'pause' : 'play'));
      pauseBtn.textContent = playing ? '❚❚' : '▶';
    };
    video.addEventListener('play', syncPause);
    video.addEventListener('pause', syncPause);
    syncPause();

    probeSrc(variants('poster', 'webp'), (url) => { video.poster = url; });

    const theme = isDark() ? 'dark' : 'light';
    const otherTheme = theme === 'dark' ? 'light' : 'dark';
    const q = pickQuality();
    const otherQ = q === '1080p' ? '720p' : '1080p';
    const otherL = LANG === 'es' ? 'en' : 'es';
    const f = (l, qq, th) => `${MEDIA}hero-${l}-${qq}-${th}.mp4`;
    const videos = [
      f(LANG, q, theme), f(LANG, otherQ, theme), f(LANG, q, otherTheme), f(LANG, otherQ, otherTheme),
      f(otherL, q, theme), f(otherL, otherQ, theme),
    ];
    let vi = 0;
    const tryVideo = () => {
      if (vi >= videos.length) return;
      const url = videos[vi++];
      while (video.firstChild) video.removeChild(video.firstChild);
      const source = document.createElement('source');
      source.src = url;
      source.type = 'video/mp4';
      video.appendChild(source);
      const ok = () => {
        video.muted = true; video.loop = true; video.playsInline = true;
        if (!reduceMotion) video.play().catch(() => {});
      };
      const bad = () => { video.removeEventListener('loadeddata', ok); tryVideo(); };
      video.addEventListener('loadeddata', ok, { once: true });
      source.addEventListener('error', bad, { once: true });
      video.load();
    };
    tryVideo();
  }

  /* ---------- Imágenes de las pestañas ---------- */
  function mountShots() {
    document.querySelectorAll('img[data-shot]').forEach((img) => {
      const id = img.getAttribute('data-shot');
      img.alt = t('alt.' + id);
      probeSrc(variants('shot-' + id, 'webp'), (url) => { img.src = url; });
    });
  }

  /* ---------- Pestañas (teclado: flechas, Inicio, Fin) ---------- */
  function mountTabs() {
    const tabs = Array.from(document.querySelectorAll('.tabs [role="tab"]'));
    const select = (tab, focus) => {
      tabs.forEach((b) => {
        const on = b === tab;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(b.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => select(b, false));
      b.addEventListener('keydown', (e) => {
        let j = null;
        if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') j = (i + tabs.length - 1) % tabs.length;
        else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = tabs.length - 1;
        if (j !== null) { e.preventDefault(); select(tabs[j], true); }
      });
    });
  }

  mountHeroVideo();
  mountShots();
  mountTabs();
  darkMq.addEventListener && darkMq.addEventListener('change', () => { applyTheme(); mountHeroVideo(); mountShots(); });
})();
