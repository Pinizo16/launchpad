/**
 * Launchpad — utilidades puras (sin DOM), reutilizables y testeables con Node.
 * Se expone como window.LPUtil en el navegador y como módulo CommonJS en Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPUtil = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  // Mismo escapado sirve para nodos de texto y para valores de atributo entre comillas.
  const escapeAttr = escapeHtml;

  /**
   * Devuelve una URL http(s) normalizada o null.
   * Rechaza javascript:, data:, file:, vbscript:, etc. y esquemas desconocidos.
   */
  function safeHttpUrl(raw) {
    if (typeof raw !== 'string') return null;
    let s = raw.trim();
    if (!s || s.length > 2048) return null;
    if (!/^https?:\/\//i.test(s)) {
      // "host:puerto/ruta" es válido; "esquema:algo" no
      if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z0-9.-]+:\d+(\/|$)/i.test(s)) return null;
      s = 'https://' + s;
    }
    let u;
    try { u = new URL(s); } catch (_) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.href;
  }

  /** Origen de imagen permitido: http(s), data:image raster o nuestro proxy de Drive. */
  function safeImgSrc(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    if (/^data:image\/(png|jpe?g|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
    if (/^api\/index\.php\?path=drive%2Fcontent&id=[A-Za-z0-9_-]{10,128}$/.test(s)) return s;
    return safeHttpUrl(s);
  }

  /** Identificador de Drive válido o null. */
  function driveId(v) {
    if (typeof v !== 'string') return null;
    if (v === 'root') return 'root';
    return /^[A-Za-z0-9_-]{10,128}$/.test(v) ? v : null;
  }

  /** Normaliza una lista de enlaces: descarta los que no tengan URL http(s) segura. */
  function normalizeLinkList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const l of list) {
      if (!l || typeof l !== 'object') continue;
      const url = safeHttpUrl(l.url);
      if (!url) continue;
      const img = l.img ? (safeImgSrc(l.img) || '') : '';
      out.push({ ...l, url, img });
    }
    return out;
  }

  /** Devuelve las teclas repetidas dentro de un conjunto de atajos. */
  function findDuplicates(values) {
    const seen = new Set();
    const dup = new Set();
    for (const v of values) {
      if (seen.has(v)) dup.add(v);
      seen.add(v);
    }
    return [...dup];
  }

  // Pestañas de la barra lateral: lo guardado por el usuario manda; lo no guardado usa el valor por defecto
  const DEFAULT_TABS = { news: false, home: true, groups: true, files: true, ai: true, stats: false, calculator: false, clock: true };
  function tabEnabled(tabs, key) {
    if (key === 'home') return true;
    if (!(key in DEFAULT_TABS)) return true;
    const t = tabs && typeof tabs === 'object' ? tabs : {};
    return t[key] === undefined ? DEFAULT_TABS[key] : t[key] !== false;
  }

  return { escapeHtml, escapeAttr, safeHttpUrl, safeImgSrc, driveId, normalizeLinkList, findDuplicates, DEFAULT_TABS, tabEnabled };
});
