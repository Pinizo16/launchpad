/**
 * Launchpad — service worker (Bloque F3).
 *
 *  - Caché ESTÁTICA de la interfaz (HTML, JS, CSS, textos, iconos) para que la app abra sin conexión. Los datos del usuario
 *    (todo lo que va a api/) NUNCA se guardan en caché: sin conexión la interfaz carga, pero sin datos.
 *  - Navegación: red primero (siempre la versión más reciente) y, si no hay red, la copia de index.html; si tampoco la hay, una página de aviso.
 *  - Recursos con ?v=<hash>: caché primero (son inmutables). Fuentes de Google: «stale-while-revalidate».
 *  - Actualizaciones: una versión nueva se instala en segundo plano y queda en espera; js/pwa.js avisa y, al pulsar «Recargar»,
 *    envía SKIP_WAITING. Así nunca se cambia el código bajo los pies de una pestaña abierta.
 *
 * `scripts/stamp-assets.js` reescribe VERSION y PRECACHE (entre las marcas) con un hash del contenido: si algún fichero de la app cambia,
 * cambia este fichero byte a byte y el navegador detecta la actualización.
 */
'use strict';

/* stamp:begin */
const VERSION = '37077fddc9';
const PRECACHE = [
  "js/ai-context.js?v=37077fddc9",
  "js/ai-docs.js?v=37077fddc9",
  "js/ai-ext.js?v=37077fddc9",
  "js/ai-hub.js?v=37077fddc9",
  "js/ai-math.js?v=37077fddc9",
  "js/ai-md.js?v=37077fddc9",
  "js/ai-protocol.js?v=37077fddc9",
  "js/ai-quick.js?v=37077fddc9",
  "js/ai-settings.js?v=37077fddc9",
  "js/ai-tools.js?v=37077fddc9",
  "js/ai-voice-orb.js?v=37077fddc9",
  "js/ai-voice.js?v=37077fddc9",
  "js/ai-voicechat.js?v=37077fddc9",
  "js/ai.js?v=37077fddc9",
  "js/app.js?v=37077fddc9",
  "js/appearance-boot.js?v=37077fddc9",
  "js/appearance.js?v=37077fddc9",
  "js/calc-engine.js?v=37077fddc9",
  "js/clock-engine.js?v=37077fddc9",
  "js/convert.js?v=37077fddc9",
  "js/drive.js?v=37077fddc9",
  "js/ext.js?v=37077fddc9",
  "js/files-ext.js?v=37077fddc9",
  "js/filetypes.js?v=37077fddc9",
  "js/focus.js?v=37077fddc9",
  "js/folder-icons.js?v=37077fddc9",
  "js/gestion.js?v=37077fddc9",
  "js/home-hero.js?v=37077fddc9",
  "js/i18n.js?v=37077fddc9",
  "js/loader.js?v=37077fddc9",
  "js/motion.js?v=37077fddc9",
  "js/news.js?v=37077fddc9",
  "js/notes-tasks.js?v=37077fddc9",
  "js/palette.js?v=37077fddc9",
  "js/panel.js?v=37077fddc9",
  "js/planner-engine.js?v=37077fddc9",
  "js/planner-ui.js?v=37077fddc9",
  "js/pwa.js?v=37077fddc9",
  "js/settings.js?v=37077fddc9",
  "js/storage-card.js?v=37077fddc9",
  "js/tick-worker.js?v=37077fddc9",
  "js/tools.js?v=37077fddc9",
  "js/upload.js?v=37077fddc9",
  "js/util.js?v=37077fddc9",
  "js/viewer.js?v=37077fddc9",
  "js/vw-3d.js?v=37077fddc9",
  "js/vw-archive.js?v=37077fddc9",
  "js/vw-basic.js?v=37077fddc9",
  "js/vw-docs.js?v=37077fddc9",
  "js/vw-parse-bin.js?v=37077fddc9",
  "js/vw-parse-data.js?v=37077fddc9",
  "js/vw-parse.js?v=37077fddc9",
  "css/ai-ext.css?v=37077fddc9",
  "css/ai-voice-orb.css?v=37077fddc9",
  "css/ai.css?v=37077fddc9",
  "css/files-ext.css?v=37077fddc9",
  "css/focus.css?v=37077fddc9",
  "css/folder-icons.css?v=37077fddc9",
  "css/gestion.css?v=37077fddc9",
  "css/home-hero.css?v=37077fddc9",
  "css/motion.css?v=37077fddc9",
  "css/news.css?v=37077fddc9",
  "css/panel.css?v=37077fddc9",
  "css/shell.css?v=37077fddc9",
  "css/styles.css?v=37077fddc9",
  "css/viewer.css?v=37077fddc9",
  "i18n/aix.en.json?v=37077fddc9",
  "i18n/aix.es.json?v=37077fddc9",
  "i18n/en.json?v=37077fddc9",
  "i18n/es.json?v=37077fddc9",
  "i18n/filesx.en.json?v=37077fddc9",
  "i18n/filesx.es.json?v=37077fddc9",
  "i18n/focus.en.json?v=37077fddc9",
  "i18n/focus.es.json?v=37077fddc9",
  "i18n/foldericons.en.json?v=37077fddc9",
  "i18n/foldericons.es.json?v=37077fddc9",
  "i18n/shell.en.json?v=37077fddc9",
  "i18n/shell.es.json?v=37077fddc9",
  "i18n/viewer.en.json?v=37077fddc9",
  "i18n/viewer.es.json?v=37077fddc9"
];
/* stamp:end */

const CACHE = 'lp-static-' + VERSION;
const FONT_CACHE = 'lp-fonts-v1';
const SHELL = ['index.html', 'manifest.webmanifest', '../assets/logo.svg', '../assets/icons/icon-192.png', '../assets/icons/icon-512.png', '../assets/icons/apple-touch-icon.png'];

function offlinePage() {
  const es = !/^en/i.test((self.navigator && self.navigator.language) || 'es');
  const msg = es ? 'Sin conexión. Launchpad necesita internet para cargar tus datos.' : 'You are offline. Launchpad needs a connection to load your data.';
  const retry = es ? 'Reintentar' : 'Retry';
  return '<!doctype html><html lang="' + (es ? 'es' : 'en') + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Launchpad</title>' +
    '<style>body{font:16px system-ui,sans-serif;background:#0f1117;color:#e6e8ee;display:grid;place-items:center;height:100vh;margin:0;text-align:center}' +
    'a{display:inline-block;margin-top:16px;padding:8px 18px;border-radius:8px;background:#3b82f6;color:#fff;text-decoration:none}</style></head>' +
    '<body><div><h1>Launchpad</h1><p>' + msg + '</p><a href="">' + retry + '</a></div></body></html>';
}

/** Recursos locales (js/css) que referencia un HTML, tal cual (con su ?v=). */
function parseAssets(html) {
  const out = [];
  const re = /(?:src|href)="((?:js|css)\/[A-Za-z0-9._-]+\.(?:js|css)(?:\?[A-Za-z0-9._=&-]*)?)"/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

/** Cómo se atiende una petición: 'network' (no tocar), 'navigate', 'static' (caché primero) o 'font'. */
function route(req, scopeUrl) {
  if (req.method !== 'GET') return 'network';
  if (req.headers && req.headers.get && req.headers.get('range')) return 'network';
  const u = new URL(req.url);
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return 'font';
  if (u.origin !== new URL(scopeUrl).origin) return 'network';
  if (u.pathname.indexOf('/api/') !== -1 || /\/api$/.test(u.pathname)) return 'network';
  if (/\/assets\/media\//.test(u.pathname)) return 'network';
  if (req.mode === 'navigate') return 'navigate';
  if (/\.(?:js|css|json|svg|png|webp|ico|mp3|webmanifest)$/i.test(u.pathname)) return 'static';
  return 'network';
}

if (typeof self !== 'undefined' && self.addEventListener) {
  self.addEventListener('install', (e) => {
    e.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      // El HTML se pide sin usar la caché HTTP para que la lista de recursos sea la actual
      let assets = PRECACHE.slice();
      try {
        const res = await fetch('index.html', { cache: 'reload', credentials: 'same-origin' });
        if (res.ok) {
          assets = assets.concat(parseAssets(await res.clone().text()));
          await cache.put('index.html', res);
        }
      } catch (_) { /* sin red durante la instalación: se reintenta en la siguiente */ }
      const rest = SHELL.slice(1).concat(assets);
      // Un recurso que falla no debe impedir que se instale el resto
      await Promise.all([...new Set(rest)].map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
      // Sin skipWaiting(): la versión nueva espera a que el usuario pulse «Recargar» (mensaje SKIP_WAITING)
    })());
  });

  self.addEventListener('activate', (e) => {
    e.waitUntil((async () => {
      const keep = new Set([CACHE, FONT_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => /^lp-/.test(n) && !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })());
  });

  self.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
    else if (e.data && e.data.type === 'GET_VERSION' && e.source) e.source.postMessage({ type: 'VERSION', version: VERSION });
  });

  self.addEventListener('fetch', (e) => {
    const req = e.request;
    const kind = route(req, self.registration.scope);
    if (kind === 'network') return;
    if (kind === 'navigate') {
      e.respondWith((async () => {
        try {
          const res = await fetch(req);
          const u = new URL(req.url);
          // Se refresca la copia del HTML de la app (solo respuestas normales, nunca redirecciones al inicio de sesión)
          if (res.ok && !res.redirected && /\/app\/(?:index\.html)?$/.test(u.pathname)) { const c = await caches.open(CACHE); c.put('index.html', res.clone()); }
          return res;
        } catch (_) {
          const hit = await caches.match('index.html', { cacheName: CACHE });
          return hit || new Response(offlinePage(), { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
        }
      })());
      return;
    }
    if (kind === 'font') {
      e.respondWith((async () => {
        const cache = await caches.open(FONT_CACHE);
        const hit = await cache.match(req);
        const net = fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => null);
        return hit || (await net) || Response.error();
      })());
      return;
    }
    // static
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const versioned = /[?&]v=/.test(req.url);
      const hit = await cache.match(req);
      if (hit && versioned) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch (_) {
        return hit || Response.error();
      }
    })());
  });
}

if (typeof module === 'object' && module.exports) module.exports = { parseAssets, route, offlinePage };
