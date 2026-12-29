/**
 * Launchpad — PWA (Bloque F3): registro del service worker, aviso discreto de actualización, instalación y estado sin conexión.
 *   window.LPPwa = { init, status, install, checkUpdate }
 * El service worker (sw.js) guarda solo la interfaz estática; los datos nunca se cachean. Una versión nueva queda «en espera» hasta
 * que el usuario pulsa «Recargar», para no cambiar el código de una pestaña abierta.
 */
(function () {
  'use strict';

  const T = (k, ...a) => (window.LPI18n ? window.LPI18n.t('shell.' + k, ...a) : k);
  const supported = 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost');
  const VIEWS = ['home', 'groups', 'files', 'ai', 'stats', 'calculator', 'clock', 'news'];
  let reg = null;
  let host = null;
  let started = false;
  let reloading = false;
  let lastCheck = 0;
  let bar = null;
  let pill = null;

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) for (const k of Object.keys(props)) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : String(v));
    }
    kids.flat().forEach((c) => { if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return el;
  }

  /* ---------- actualizaciones ---------- */

  function hideBar() { if (bar) { bar.remove(); bar = null; } }

  function showUpdate(worker) {
    if (bar || !worker) return;
    bar = h('div', { class: 'pwa-update', role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'system_update' }),
      h('span', { class: 'pwa-msg', text: T('pwa.updateReady') }),
      h('button', { type: 'button', class: 'primary-btn', onclick: () => { worker.postMessage({ type: 'SKIP_WAITING' }); bar.querySelector('.primary-btn').disabled = true; } }, T('pwa.reload')),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': T('pwa.later'), title: T('pwa.later'), onclick: hideBar }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'close' })));
    document.body.append(bar);
  }

  function watch(r) {
    if (r.waiting && navigator.serviceWorker.controller) showUpdate(r.waiting);
    r.addEventListener('updatefound', () => {
      const w = r.installing;
      if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w); });
    });
  }

  function checkUpdate(manual) {
    if (!reg) { if (manual && host) host.toast(T('pwa.unsupported'), 'error'); return Promise.resolve(false); }
    lastCheck = Date.now();
    return reg.update().then(() => new Promise((resolve) => {
      setTimeout(() => {
        const pending = reg.waiting || null;
        if (pending && navigator.serviceWorker.controller) { showUpdate(pending); resolve(true); }
        else { if (manual && host) host.toast(T('pwa.upToDate')); resolve(false); }
      }, 1500);
    })).catch(() => { if (manual && host) host.toast(T('pwa.checkFailed'), 'error'); return false; });
  }

  /* ---------- instalación ---------- */

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || (window.navigator as any).standalone === true;
  }
  const status = () => ({ installed: isStandalone(), canInstall: !!window.__lpInstallEvt, supported, offline: !navigator.onLine });
  function install() {
    const evt = window.__lpInstallEvt;
    if (!evt) return Promise.resolve(false);
    window.__lpInstallEvt = null;
    evt.prompt();
    return evt.userChoice.then((c) => c && c.outcome === 'accepted').catch(() => false);
  }

  /* ---------- sin conexión ---------- */

  function syncOffline() {
    if (!navigator.onLine) {
      if (!pill) { pill = h('div', { class: 'pwa-offline', role: 'status' }, h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: 'cloud_off' }), T('pwa.offline')); document.body.append(pill); }
    } else if (pill) { pill.remove(); pill = null; if (host) host.toast(T('pwa.online')); }
  }

  /* ---------- enlaces profundos (?view=files desde los accesos directos del manifiesto) ---------- */

  function deepLink() {
    if (!host) return;
    try {
      const v = new URLSearchParams(location.search).get('view');
      if (v && VIEWS.includes(v) && host.viewAllowed(v)) host.switchView(v);
    } catch (_) { /* URL no válida */ }
  }

  /* ---------- arranque ---------- */

  function init(h2) {
    if (h2 && !host) { host = h2; deepLink(); syncOffline(); }
    if (started) return;
    started = true;
    window.addEventListener('online', syncOffline);
    window.addEventListener('offline', syncOffline);
    window.addEventListener('appinstalled', () => { window.__lpInstallEvt = null; });
    syncOffline();
    if (!supported) return;
    // Solo se recarga si ya había un service worker (no en la primera instalación, cuando el nuevo toma el control por primera vez)
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading || !hadController) return; reloading = true; location.reload(); });
    navigator.serviceWorker.register('sw.js').then((r) => {
      reg = r;
      watch(r);
      setInterval(() => checkUpdate(false), 30 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastCheck > 5 * 60 * 1000) checkUpdate(false); });
    }).catch((e) => console.warn('SW no registrado', e));
  }

  window.LPPwa = { init, status, install, checkUpdate };
})();
