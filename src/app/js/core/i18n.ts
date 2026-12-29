/**
 * Launchpad — i18n (español / inglés).
 * Los textos viven en app/i18n/es/general.json y app/i18n/en/general.json (claves planas con prefijos:
 * "nav.*", "settings.*", "ai.*" para el chat de IA, "tools.*" para calculadora/reloj, etc.).
 *
 *   LPI18n.t('clave', arg0, arg1…)   → texto con {0}, {1}… sustituidos
 *   LPI18n.setPref('auto'|'es'|'en') → 'auto' usa el idioma del navegador
 *   LPI18n.getLang()                 → 'es' | 'en' (idioma efectivo)
 *   LPI18n.apply(root)               → traduce data-i18n, data-i18n-placeholder, data-i18n-title, data-i18n-aria
 *   LPI18n.ready                     → Promise: diccionarios cargados
 */
(function () {
  'use strict';
  // Fijadas / Más usadas: se aplican antes de pintar para que no parpadeen (la CSP no permite scripts inline)
  try {
    if (localStorage.getItem('lp_hide_pinned') === '1') document.documentElement.classList.add('hide-pinned');
    if (localStorage.getItem('lp_hide_most_used') === '1') document.documentElement.classList.add('hide-most-used');
  } catch (_) { /* sin almacenamiento */ }
  const LS = 'lp_lang';
  const LANGS = {"en": "English", "zh-CN": "简体中文", "zh-TW": "繁體中文", "ko": "한국어", "de": "Deutsch", "es": "Español", "fr": "Français", "it": "Italiano", "da": "Dansk", "ja": "日本語", "pl": "Polski", "ru": "Русский", "bs": "Bosanski", "ar": "العربية", "no": "Norsk", "pt-BR": "Português (Brasil)", "th": "ไทย", "tr": "Türkçe", "uk": "Українська", "bn": "বাংলা", "el": "Ελληνικά", "vi": "Tiếng Việt"};
  const dict = ({} as Record<string, any>), pending = {}, loaded = {};
  let pref = 'auto';
  try { const v = localStorage.getItem(LS); if (v === 'auto' || LANGS[v]) pref = v; } catch (_) { /* noop */ }

  function detect() {
    try { const w = localStorage.getItem('lp_lang_web'); if (LANGS[w]) return w; } catch (_) { /* noop */ }
    const l = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
    if (/^zh/i.test(l)) return /hant|tw|hk|mo/i.test(l) ? 'zh-TW' : 'zh-CN';
    if (/^pt/i.test(l)) return 'pt-BR';
    if (/^(nb|nn)/i.test(l)) return 'no';
    const base = l.split('-')[0].toLowerCase();
    return LANGS[base] ? base : 'en';
  }
  function getLang() { return LANGS[pref] ? pref : detect(); }
  function mark() {
    document.documentElement.lang = getLang();
    document.documentElement.dir = getLang() === 'ar' ? 'rtl' : 'ltr';
  }
  // Devuelve una promesa solo si aún hay que descargar el diccionario del idioma elegido
  function setPref(p) {
    pref = LANGS[p] ? p : 'auto';
    try { localStorage.setItem(LS, pref); } catch (_) { /* noop */ }
    mark();
    const l = getLang();
    return loaded[l] ? null : load(l).then(() => apply(document));
  }
  function fmt(s, args) {
    for (let i = 0; i < args.length; i++) s = s.split('{' + i + '}').join(args[i]);
    return s;
  }
  function tIn(lang, key) {
    const d = dict[lang] || {};
    if (d[key] != null) return d[key];
    if (dict.en && dict.en[key] != null) return dict.en[key];
    return dict.es && dict.es[key] != null ? dict.es[key] : key;
  }
  function t(key) {
    const a = []; for (let i = 1; i < arguments.length; i++) a.push(arguments[i]);
    return fmt(tIn(getLang(), key), a);
  }
  function has(key) { return Object.values(dict).some((d) => d[key] != null); }
  function add(lang, obj) { dict[lang] = Object.assign(dict[lang] || {}, obj); }

  function setText(el, text) {
    if (!el.children.length) { el.textContent = text; return; }
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.nodeValue.trim()) { n.nodeValue = text + ' '; return; }
    }
  }
  function apply(root) {
    root = root || document;
    root.querySelectorAll('[data-i18n]').forEach((el) => setText(el, t(el.getAttribute('data-i18n'))));
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder'))));
    root.querySelectorAll('[data-i18n-title]').forEach((el) => el.setAttribute('title', t(el.getAttribute('data-i18n-title'))));
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))));
  }

  const appSrc = document.querySelector('script[src*="js/core/i18n.js"]');
  const v = appSrc ? ((appSrc as HTMLInputElement).src.split('?')[1] || '') : '';
  function load(lang) {
    if (!pending[lang]) pending[lang] = fetch('i18n/' + lang + '/general.json' + (v ? '?' + v : ''), { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((o) => add(lang, o))
      .catch((e) => console.error('i18n: no se pudo cargar ' + lang, e))
      .then(() => { loaded[lang] = true; });
    return pending[lang];
  }
  const ready = Promise.all([...new Set(['es', 'en', getLang()])].map(load)).then(() => { mark(); apply(document); });

  window.LPI18n = { t, tIn, has, add, apply, setPref, getLang, detect, ready, LANGS, pref: () => pref };
})();
