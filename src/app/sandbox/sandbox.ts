/* Launchpad — ejecuta JavaScript de la IA dentro de un Worker aislado (sin red). Ver ../js/ai/ai-tools.js */
(function () {
  'use strict';
  var MAX_OUT = 4000;
  var WORKER = [
    // Red y almacenamiento desactivados antes de ejecutar el código de la IA (además de la CSP connect-src 'none')
    'var post = self.postMessage.bind(self);',
    '[\'fetch\', \'XMLHttpRequest\', \'WebSocket\', \'importScripts\', \'EventSource\', \'WebTransport\', \'indexedDB\', \'caches\', \'BroadcastChannel\', \'SharedWorker\', \'Worker\', \'postMessage\'].forEach(function (k) {',
    '  try { Object.defineProperty(self, k, { value: undefined, writable: false, configurable: false }); } catch (_) { try { self[k] = undefined; } catch (__) { /* noop */ } }',
    '});',
    'self.onmessage = async function (e) {',
    '  var logs = [];',
    '  function fmt(v) { if (typeof v === "string") return v; try { var s = JSON.stringify(v, function (k, x) { return typeof x === "bigint" ? x.toString() + "n" : x; }); return s === undefined ? String(v) : s; } catch (_) { return String(v); } }',
    '  var c = { log: 1, info: 1, warn: 1, error: 1, debug: 1 };',
    '  var console = {}; Object.keys(c).forEach(function (k) { console[k] = function () { logs.push(Array.prototype.map.call(arguments, fmt).join(" ")); }; });',
    '  try {',
    '    var AF = Object.getPrototypeOf(async function () {}).constructor;',
    '    var ret = await new AF("console", e.data.code)(console);',
    '    post({ ok: true, logs: logs, ret: ret === undefined ? null : fmt(ret) });',
    '  } catch (err) { post({ ok: false, logs: logs, error: String(err && err.message ? err.name + ": " + err.message : err) }); }',
    '};'
  ].join('\n');

  function cut(s) { s = String(s == null ? '' : s); return s.length > MAX_OUT ? s.slice(0, MAX_OUT) + '\n…[truncated]' : s; }

  function run(code, timeout) {
    return new Promise(function (resolve) {
      var url, w, done = false;
      function finish(r) {
        if (done) return; done = true;
        clearTimeout(timer); try { w && w.terminate(); } catch (_) { /* noop */ } try { url && URL.revokeObjectURL(url); } catch (_) { /* noop */ }
        resolve(r);
      }
      var timer = setTimeout(function () { finish({ ok: false, logs: [], error: 'Timeout: the code ran for more than ' + timeout + ' ms and was stopped.' }); }, timeout);
      try {
        url = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }));
        w = new Worker(url);
        w.onmessage = function (ev) { var d = ev.data || {}; d.logs = (d.logs || []).map(cut); finish(d); };
        w.onerror = function (ev) { finish({ ok: false, logs: [], error: String(ev && ev.message ? ev.message : 'Worker error') }); };
        w.postMessage({ code: String(code) });
      } catch (e) { finish({ ok: false, logs: [], error: 'Sandbox error: ' + (e && e.message ? e.message : e) }); }
    });
  }

  window.addEventListener('message', function (ev) {
    var d = ev.data || {};
    if (ev.source !== parent || typeof d.id !== 'number') return;
    run(d.code, Math.min(Math.max(+d.timeout || 5000, 500), 10000)).then(function (r) {
      (r as any).source = 'lp-ai-sandbox'; (r as any).id = d.id;
      if ((r as any).ret != null) (r as any).ret = cut((r as any).ret);
      if ((r as any).error) (r as any).error = cut((r as any).error);
      parent.postMessage(r, '*');
    });
  });
  parent.postMessage({ source: 'lp-ai-sandbox', ready: true }, '*');
})();
