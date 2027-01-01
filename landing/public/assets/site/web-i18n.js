// Sustituye los textos de la web por los del idioma elegido en el menú de ajustes.
(() => {
  let lang;
  try { lang = localStorage.getItem('lp_lang_web'); } catch (_) { /* noop */ }
  if (!lang || lang === 'es') return;
  const url = new URL('i18n/' + lang + '.json', document.currentScript.src);
  const key = (s) => s.replace(/\s+/g, ' ').trim();
  fetch(url, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!d) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      if (n.parentElement.closest('[translate="no"]')) continue;
      const t = d[key(n.nodeValue)];
      if (t) n.nodeValue = n.nodeValue.match(/^\s*/)[0] + t + n.nodeValue.match(/\s*$/)[0];
    }
    for (const a of ['title', 'aria-label', 'placeholder', 'alt']) {
      for (const el of document.querySelectorAll('[' + a + ']')) {
        const t = d[key(el.getAttribute(a))];
        if (t) el.setAttribute(a, t);
      }
    }
    if (lang === 'ar') document.documentElement.dir = 'rtl';
  }).catch(() => {});
})();
