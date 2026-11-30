/**
 * Launchpad — service worker mínimo.
 * No cachea nada (la app depende de la sesión y de la API; una caché obsoleta daría más problemas
 * que ventajas). Solo permite instalar la PWA y, si no hay red al navegar, muestra un aviso en
 * lugar de la página de error del navegador. La página no usa scripts (sin conexión no podría
 * cargar ficheros externos): el idioma se elige aquí y "Reintentar" es un enlace a la misma URL.
 */
'use strict';

function offlinePage() {
  const es = !/^en/i.test((self.navigator && self.navigator.language) || 'es');
  const msg = es ? 'Sin conexión. Launchpad necesita internet para cargar tus datos.'
                 : 'You are offline. Launchpad needs a connection to load your data.';
  const retry = es ? 'Reintentar' : 'Retry';
  return '<!doctype html><html lang="' + (es ? 'es' : 'en') + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Launchpad</title>' +
    '<style>body{font:16px system-ui,sans-serif;background:#0f1117;color:#e6e8ee;display:grid;place-items:center;height:100vh;margin:0;text-align:center}' +
    'a{display:inline-block;margin-top:16px;padding:8px 18px;border-radius:8px;background:#3b82f6;color:#fff;text-decoration:none}</style></head>' +
    '<body><div><h1>Launchpad</h1><p>' + msg + '</p><a href="">' + retry + '</a></div></body></html>';
}

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.mode !== 'navigate') return; // el resto va directo a la red
  e.respondWith(fetch(req).catch(() => new Response(offlinePage(), {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  })));
});
