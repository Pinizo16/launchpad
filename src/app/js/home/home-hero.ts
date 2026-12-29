/* Portada de Inicio: la esfera del modo voz preside la pantalla y reacciona a lo que haces. */
(() => {
  'use strict';
  const home = document.getElementById('view-home');
  if (!home) return;
  const en = () => !(document.documentElement.lang || 'es').startsWith('es');
  const hero = document.createElement('div');
  hero.className = 'hero';
  hero.innerHTML = '<button type="button" class="hero-orb"></button><div class="hero-time"></div><p class="hero-sub"></p>';
  home.prepend(hero);
  const [btn, time, sub] = hero.children;
  let orb = null, loading = false, calm = 0;

  function tick() {
    const d = new Date(), h = d.getHours(), loc = en() ? 'en-GB' : 'es-ES';
    const hi = h >= 6 && h < 13 ? ['Buenos días', 'Good morning'] : h >= 13 && h < 21 ? ['Buenas tardes', 'Good afternoon'] : ['Buenas noches', 'Good evening'];
    time.textContent = d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
    sub.textContent = hi[en() ? 1 : 0] + '. ' + d.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' });
    (btn as HTMLElement).title = en() ? 'Open AI chat' : 'Abrir el chat de IA';
    btn.setAttribute('aria-label', (btn as HTMLElement).title);
  }

  // La esfera solo existe mientras Inicio está a la vista, para no gastar batería.
  function sync() {
    const on = home.classList.contains('active') && !document.hidden;
    if (!on) { if (orb) { orb.destroy(); orb = null; btn.textContent = ''; } return; }
    if (orb || loading || !window.LPExt) return;
    loading = true;
    window.LPExt.load('aivoiceorb').then(() => {
      loading = false;
      if (!home.classList.contains('active')) return;
      orb = window.LPVoiceOrb.mount(btn);
      orb.setState('listening');
    }).catch(() => { loading = false; });
  }

  function pulse(level, state?) {
    if (!orb) return;
    orb.setState(state || 'speaking');
    orb.setLevel(level);
    clearTimeout(calm);
    calm = setTimeout(() => { if (orb) { orb.setLevel(0); orb.setState('listening'); } }, state ? 1400 : 450);
  }

  const q = document.getElementById('searchQuery');
  if (q) {
    q.addEventListener('input', () => pulse(0.5 + Math.random() * 0.5));
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (q as HTMLInputElement).value.trim()) pulse(1, 'thinking'); }, true);
  }
  const go = document.getElementById('searchBtn');
  if (go) go.addEventListener('click', () => pulse(1, 'thinking'), true);
  btn.addEventListener('click', () => { const ai = document.querySelector('[data-view="ai"]'); if (ai) ai.click(); });
  home.addEventListener('pointermove', (e) => {
    const r = home.getBoundingClientRect();
    home.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    home.style.setProperty('--my', (e.clientY - r.top) + 'px');
  });
  new MutationObserver(sync).observe(home, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('load', sync);
  setInterval(tick, 1000);
  tick();
  sync();
})();
