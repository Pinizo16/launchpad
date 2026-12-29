/**
 * Launchpad — Herramientas que la IA puede pedir (ver ai-protocol.js).
 *   js        → sandbox/sandbox.html (iframe sin allow-same-origin, Worker, sin red, 5 s). Confirmación opcional.
 *   wikidata  → servidor (ai/wikidata): host fijo, caché 1 h, límite por usuario.
 *   files     → servidor (ai/files): proxy a Google Drive, solo la carpeta del chat actual.
 *   web       → servidor (ai/web): búsqueda actual (noticias/web) y lectura de páginas; solo https público.
 *   memory    → servidor (ai/memory): proxy a Launchpad/AI/memory.json en Drive (memoria global).
 *   documentation → local (js/ai/ai-docs.js): manual de las herramientas para la IA; solo lectura, sin red.
 * LPAITools.run({name, body}, ctx) → { ok, output, ms }
 *   ctx = { post, lang, chatId, confirmJs(code)→Promise<bool>, confirmClear()→Promise<bool>, recall?:bool }
 * Los argumentos del modelo se validan y se filtran por lista blanca: el modelo nunca fija chatId, IDs de Drive,
 * rutas absolutas ni la confirmación de «clear».
 */
(function () {
  'use strict';
  var MAX_OUT = 30000;
  var MAX_OUT_FILES_READ = Infinity;
  var MAX_OUT_WEB = 30000;
  var MAX_OUT_DOCS = 24000;
  var frame = null, ready = null, seq = 0;
  var pending = ({} as Record<string, any>);

  function cut(s, n) { s = String(s == null ? '' : s); n = n || MAX_OUT; return s.length > n ? s.slice(0, n) + '\n…[truncated]' : s; }

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || d.source !== 'lp-ai-sandbox' || !frame || ev.source !== frame.contentWindow) return;
    if (d.ready && pending.__ready) { pending.__ready(); return; }
    var cb = pending[d.id];
    if (cb) { delete pending[d.id]; cb(d); }
  });

  function ensureFrame() {
    if (ready) return ready;
    ready = new Promise(function (resolve, reject) {
      var f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts');
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      f.className = 'ai-sandbox-frame';
      var t = setTimeout(function () { ready = null; try { f.remove(); } catch (_) { /* noop */ } frame = null; reject(new Error('The JavaScript sandbox could not start (blocked or unavailable).')); }, 6000);
      pending.__ready = function () { clearTimeout(t); delete pending.__ready; resolve(f); };
      f.src = 'sandbox/sandbox.html';
      frame = f;
      document.body.appendChild(f);
    });
    return ready;
  }

  async function runJs(code, ctx) {
    code = String(code == null ? '' : code);
    if (!code.trim()) return { ok: false, output: 'Error: empty code.' };
    if (ctx.confirmJs) {
      var okRun = false;
      try { okRun = await ctx.confirmJs(code); } catch (_) { okRun = false; }
      if (!okRun) return { ok: false, output: 'user declined', declined: true };
    }
    var f;
    try { f = await ensureFrame(); } catch (e) { return { ok: false, output: 'Error: ' + e.message }; }
    var id = ++seq;
    var d = await new Promise(function (resolve) {
      var t = setTimeout(function () { delete pending[id]; resolve({ ok: false, error: 'The sandbox did not answer.' }); }, 12000);
      pending[id] = function (r) { clearTimeout(t); resolve(r); };
      f.contentWindow.postMessage({ id: id, code: code, timeout: 5000 }, '*');
    });
    var out = ((d as any).logs || []).join('\n');
    if ((d as any).ok && (d as any).ret != null) out += (out ? '\n' : '') + '=> ' + (d as any).ret;
    if (!(d as any).ok) out += (out ? '\n' : '') + 'Error: ' + ((d as any).error || 'unknown error');
    return { ok: !!(d as any).ok, output: cut(out || '(no output)', MAX_OUT) };
  }

  /** JSON de argumentos del modelo → objeto (o mensaje de error). */
  function parseArgs(body) {
    var t = String(body == null ? '' : body).trim();
    var o;
    try { o = JSON.parse(t); } catch (e) { return { err: 'Error: invalid JSON arguments (' + (e && e.message ? e.message : 'parse error') + '). Send one JSON object; escape quotes and newlines inside strings.' }; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { err: 'Error: the arguments must be a JSON object.' };
    return { args: o };
  }
  function pick(o, keys) { var r = ({} as Record<string, any>); keys.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k]; }); return r; }

  async function server(ctx, route, payload, maxOut) {
    try {
      var r = await ctx.post(route, payload);
      if (r && typeof r.text === 'string') return { ok: r.ok !== false, output: cut(r.text, maxOut || MAX_OUT) };
      return { ok: false, output: 'Error: empty answer from the server.' };
    } catch (e) {
      return { ok: false, output: 'Error: ' + (e && e.message ? e.message : 'the request failed') + (route === 'ai/files' || route === 'ai/memory' ? '. If this was a write, its result is unknown: check the state before repeating it.' : '') };
    }
  }

  async function runWikidata(body, ctx) {
    var p = parseArgs(body);
    if (p.err) {
      // tolerancia: texto plano = consulta
      var plain = String(body || '').trim();
      if (!plain || plain[0] === '{') return { ok: false, output: p.err };
      p = { args: { query: plain } };
    }
    var a = p.args;
    var q = String(a.query != null ? a.query : (a.entity != null ? a.entity : '')).trim();
    if (!q) return { ok: false, output: 'Error: "query" is required.' };
    if (a.properties != null && !Array.isArray(a.properties)) return { ok: false, output: 'Error: "properties" must be an array of strings.' };
    var lang = a.language === 'es' ? 'es' : (a.language === 'en' ? 'en' : ctx.lang());
    return server(ctx, 'ai/wikidata', { query: q, language: lang, properties: (a.properties || []).map(String).slice(0, 8) }, 2000);
  }

  var FILE_ACTIONS = ['list', 'read', 'write', 'append', 'mkdir', 'delete', 'rename', 'exists', 'to_drive'];
  async function runFiles(body, ctx) {
    if (ctx.private) return { ok: false, output: 'Error: the files tool is disabled in a private chat (nothing is saved).' };
    if (!ctx.chatId) return { ok: false, output: 'Error: no active chat.' };
    var p = parseArgs(body);
    if (p.err) return { ok: false, output: p.err };
    var a = pick(p.args, ['action', 'path', 'content', 'to', 'zip']);
    if (FILE_ACTIONS.indexOf(a.action) < 0) return { ok: false, output: 'Error: "action" must be one of ' + FILE_ACTIONS.join(', ') + '.' };
    if (a.path != null && typeof a.path !== 'string') return { ok: false, output: 'Error: "path" must be a string.' };
    if ((a.action === 'write' || a.action === 'append') && typeof a.content !== 'string') return { ok: false, output: 'Error: "content" (string) is required for ' + a.action + '.' };
    if (a.action === 'rename' && typeof a.to !== 'string') return { ok: false, output: 'Error: "to" (string) is required for rename.' };
    if (!/^(list|exists|to_drive)$/.test(a.action) && !String(a.path || '').trim()) return { ok: false, output: 'Error: "path" is required for ' + a.action + '.' };
    var r = await server(ctx, 'ai/files', { chatId: ctx.chatId, args: a }, a.action === 'read' ? MAX_OUT_FILES_READ : MAX_OUT);
    // Aunque falle, una escritura puede haber llegado a Drive: la vista de Archivos deja de fiarse de su caché
    if (!/^(list|read|exists)$/.test(a.action)) document.dispatchEvent(new CustomEvent('lp:drive-changed'));
    return r;
  }

  async function runWeb(body, ctx) {
    var p = parseArgs(body);
    if (p.err) {
      // tolerancia: texto plano = búsqueda; URL suelta = lectura
      var plain = String(body || '').trim();
      if (!plain || plain[0] === '{') return { ok: false, output: p.err };
      p = { args: /^https:\/\//i.test(plain) ? { action: 'fetch', url: plain } : { action: 'search', query: plain } };
    }
    var a = pick(p.args, ['action', 'query', 'type', 'language', 'limit', 'url', 'offset']);
    if (!a.action) a.action = a.url ? 'fetch' : 'search';
    if (a.action !== 'search' && a.action !== 'fetch') return { ok: false, output: 'Error: "action" must be "search" or "fetch".' };
    if (a.action === 'search') {
      if (typeof a.query !== 'string' || !a.query.trim()) return { ok: false, output: 'Error: "query" (string) is required for search.' };
      if (a.type != null && a.type !== 'web' && a.type !== 'news') return { ok: false, output: 'Error: "type" must be "web" or "news".' };
      a.language = a.language === 'en' ? 'en' : (a.language === 'es' ? 'es' : ctx.lang());
    } else {
      if (typeof a.url !== 'string' || !/^https?:\/\//i.test(a.url.trim())) return { ok: false, output: 'Error: "url" must be a full https:// address.' };
      a.url = a.url.trim();
    }
    if (a.limit != null) a.limit = Math.max(1, Math.min(8, parseInt(a.limit, 10) || 6));
    if (a.offset != null) a.offset = Math.max(0, parseInt(a.offset, 10) || 0);
    return server(ctx, 'ai/web', { args: a }, MAX_OUT_WEB);
  }

  var MEM_ACTIONS = ['list', 'search', 'add', 'update', 'delete', 'clear'];
  async function runMemory(body, ctx, opts) {
    var p = parseArgs(body);
    if (p.err) {
      var plain = String(body || '').trim();
      if (!plain || plain[0] === '{') return { ok: false, output: p.err };
      p = { args: { action: 'search', query: plain } };
    }
    var a = pick(p.args, ['action', 'id', 'query', 'category', 'title', 'content', 'tags']);
    if (!a.action) a.action = a.query ? 'search' : (a.title && a.content ? 'add' : 'list');
    a.action = { get: 'list', read: 'list', find: 'search', save: 'add', create: 'add', remember: 'add', edit: 'update', remove: 'delete', forget: 'delete' }[a.action] || a.action;
    if (MEM_ACTIONS.indexOf(a.action) < 0) return { ok: false, output: 'Error: "action" must be one of ' + MEM_ACTIONS.join(', ') + '.' };
    if (a.tags != null && !Array.isArray(a.tags)) return { ok: false, output: 'Error: "tags" must be an array of strings.' };
    if (ctx.private && a.action !== 'list' && a.action !== 'search') return { ok: false, output: 'Error: memory changes are disabled in a private chat (nothing is saved).' };
    var confirmed = false;
    if (a.action === 'clear') {
      // «clear» solo se ejecuta si la persona lo confirma en un diálogo: el modelo no puede saltarse este paso
      try { confirmed = ctx.confirmClear ? await ctx.confirmClear() : false; } catch (_) { confirmed = false; }
      if (!confirmed) return { ok: false, output: 'user declined' };
    }
    return server(ctx, 'ai/memory', { args: a, confirmed: confirmed, recall: !!(opts && opts.recall) }, MAX_OUT);
  }

  /** documentation: {"topic":"files.write"} → texto del manual (local, sin red). */
  async function runDocumentation(body) {
    if (!window.LPAIDocs) return { ok: false, output: 'Error: the documentation is not available.' };
    var p = parseArgs(body);
    var topic;
    if (p.err) {
      // tolerancia: texto plano = tema
      var plain = String(body || '').trim();
      if (!plain || plain[0] === '{') return { ok: false, output: p.err };
      topic = plain;
    } else {
      topic = p.args.topic != null ? p.args.topic : (p.args.name != null ? p.args.name : p.args.tool);
    }
    var r = window.LPAIDocs.lookup(topic);
    return { ok: r.ok, output: cut(r.text, MAX_OUT_DOCS) };
  }

  /* Catálogo: la IA busca aquí en vez de tener que conocer todas las herramientas. */
  var CATALOG = [
    ['js', 'run code calculate ejecutar codigo', '<tool name="js">console.log(1+1)</tool>'],
    ['web', 'search internet buscar web', '<tool name="web">search("…") | fetch("https://…")</tool>'],
    ['files', 'create read files archivos', '<tool name="files">write("a.html") then the content below</tool>'],
    ['memory', 'remember memoria', '<tool name="memory">search("…") | add("title", "content")</tool>'],
    ['wikidata', 'facts datos', '<tool name="wikidata">Name | property, property</tool>'],
    ['tasks', 'to-do tareas pendientes', '<tool name="tasks">list() | add("title", due="YYYY-MM-DD") | done("id")</tool>'],
    ['groups', 'tab groups grupos', '<tool name="groups">list() | add("name", "https://…", "https://…")</tool>'],
    ['planner', 'schedule reminder alarm horario recordatorio alarma', '<tool name="planner">list() | day("YYYY-MM-DD") | add("title", "HH:MM", date="YYYY-MM-DD")</tool>'],
    ['news', 'news noticias titulares', '<tool name="news">words to filter, or all</tool>'],
    ['links', 'shortcuts enlaces atajos', '<tool name="links">list() | add("name", "https://…") | delete("id")</tool>']
  ];
  function runCatalog(body) {
    var p = parseArgs(body), q = String(p.err ? body || '' : p.args.query || '').toLowerCase();
    var words = q.split(/\s+/).filter(function (w) { return w.length > 2; });
    var hit = CATALOG.filter(function (t) { return words.some(function (w) { return (t[0] + ' ' + t[1]).toLowerCase().indexOf(w) >= 0; }); });
    return { ok: true, output: (hit.length ? hit : CATALOG).map(function (t) { return t[0] + ': ' + t[1] + '\n  ' + t[2]; }).join('\n') };
  }
  /* Titulares: el servidor ya prepara el texto para la IA (incluido el aviso de que las noticias están desactivadas). */
  async function runNews(body, ctx) {
    var p = parseArgs(body), q = String(p.err ? body || '' : p.args.query || '').trim().toLowerCase();
    if (/^(all|todo|todas|list|latest|today|hoy|news|noticias)?(\(\))?$/.test(q)) q = '';
    var r = await server(ctx, 'ai/news', {}, MAX_OUT);
    if (!q || !r.ok) return r;
    var hit = r.output.split(/\n(?=\d+\.|- )/).filter(function (l) { return l.toLowerCase().indexOf(q) >= 0; });
    return { ok: true, output: hit.length ? hit.join('\n') : 'No headline mentions "' + q + '". All headlines:\n' + r.output };
  }
  function runLinks(body, ctx) {
    var p = parseArgs(body);
    if (p.err) return { ok: false, output: p.err };
    if (!window.LPApp || !window.LPApp.linksTool) return { ok: false, output: 'Error: shortcuts are not available.' };
    if (ctx.private && p.args.action !== 'list') return { ok: false, output: 'Error: changes are disabled in a private chat.' };
    return window.LPApp.linksTool(p.args);
  }

  /* Sintaxis simple: verbo("a", clave="b") y, debajo, el contenido tal cual. El JSON antiguo sigue valiendo. */
  var POS = { 'web.fetch': ['url'], 'web.search': ['query'], 'memory.search': ['query'], 'memory.add': ['title', 'content'], 'memory.update': ['id'], 'memory.delete': ['id'], 'links.add': ['name', 'url'], 'links.update': ['id'], 'links.delete': ['id'], 'tasks.add': ['title'], 'tasks.done': ['id'], 'planner.day': ['date'], 'planner.add': ['title', 'start'], 'groups.add': ['name'] };
  /* Dónde acaba la llamada: la primera línea o, si abre un paréntesis, hasta que se cierra (puede ocupar varias líneas). */
  function callEnd(s) {
    var nl = s.indexOf('\n'), first = nl < 0 ? s.length : nl;
    var open = s.indexOf('(');
    if (open < 0 || open > first) return first;
    var depth = 0, q = '';
    for (var i = open; i < s.length; i++) {
      var c = s[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '(') depth++;
      else if (c === ')' && !--depth) { var e = s.indexOf('\n', i); return e < 0 ? s.length : e; }
    }
    return first;
  }
  function args(name, body) {
    var s = String(body == null ? '' : body).replace(/^\s+/, '');
    if (name === 'js' || s.charAt(0) === '{') return body;
    if (!/^(files|web|memory|links|tasks|planner|groups)$/.test(name)) {
      var q = s.trim(), parts = q.split('|');
      if (name === 'documentation') return JSON.stringify({ topic: q });
      if (name === 'wikidata' && parts[1]) return JSON.stringify({ query: parts[0].trim(), properties: parts[1].split(',').map(function (x) { return x.trim(); }) });
      return JSON.stringify({ query: name === 'news' && q === 'all' ? '' : q });
    }
    var cutAt = callEnd(s);
    var head = s.slice(0, cutAt).trim().replace(/;+$/, ''), rest = s.slice(cutAt).replace(/^;?[ \t]*\r?\n?/, '');
    var m = /^([a-z]+)(?:\s*\(([\s\S]*)\)|[ \t]+(.+))?$/.exec(head);
    if (!m) return body;
    var a = ({ action: m[1] } as Record<string, any>), pos = [];
    (m[2] || m[3] || '').replace(/\s*(?:([a-z]+)\s*=\s*)?(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+))\s*(?:,|$)/g, function (_, k, d, e, bare) {
      var v = d !== undefined ? d : e !== undefined ? e : bare.trim();
      v = v.replace(/\\([nt"'\\])/g, function (_, c) { return c === 'n' ? '\n' : c === 't' ? '\t' : c; });
      if (k) a[k] = v; else pos.push(v);
      return '';
    });
    var names = name === 'files' ? (/^(write|append)$/.test(a.action) ? ['path', 'content'] : ['path', 'to']) : POS[name + '.' + a.action] || [];
    names.forEach(function (n, i) { if (pos[i] !== undefined) a[n] = pos[i]; });
    if (name === 'groups' && pos.length > 1) a.links = pos.slice(1).map(function (u) { return { url: u }; });
    if (a.remind !== undefined) a.remind = [Number(a.remind)];
    if (rest && /^(write|append|add|update)$/.test(a.action)) a.content = rest;
    return JSON.stringify(a);
  }
  window.LPToolArgs = args;

  async function run(call, ctx) {
    var t0 = Date.now(); var r;
    try {
      if (call.name === 'js') r = await runJs(call.body, ctx);
      else if (call.name === 'wikidata') r = await runWikidata(call.body, ctx);
      else if (call.name === 'files') r = await runFiles(call.body, ctx);
      else if (call.name === 'memory') r = await runMemory(call.body, ctx, { recall: call.recall });
      else if (call.name === 'web') r = await runWeb(call.body, ctx);
      else if (call.name === 'tools') r = runCatalog(call.body);
      else if (call.name === 'news') r = await runNews(call.body, ctx);
      else if (call.name === 'tasks' || call.name === 'groups' || call.name === 'planner') {
        var pa = parseArgs(String(call.body || '').trim() || '{"action":"list"}');
        if (pa.err) r = { ok: false, output: pa.err };
        else if (ctx.private && !/^(list|day)$/.test(pa.args.action)) r = { ok: false, output: 'Error: changes are disabled in a private chat.' };
        else r = await window.LPApp.appTool(call.name, pa.args);
      }
      else if (call.name === 'links') r = await runLinks(call.body, ctx);
      else if (call.name === 'documentation') r = await runDocumentation(call.body);
      else r = { ok: false, output: 'Error: unknown tool "' + call.name + '". Search the catalogue with the "tools" tool.' };
    } catch (e) { r = { ok: false, output: 'Error: ' + (e && e.message ? e.message : 'tool failure') }; }
    r.ms = Date.now() - t0;
    return r;
  }

  /** Memoria global compacta que se incluye en cada prompt. → { text, shown, total } | null */
  async function memorySnapshot(ctx) {
    try {
      var r = await ctx.post('ai/memory', { args: { action: 'snapshot' }, recall: true });
      if (!r || r.ok === false) return null;
      return { text: String(r.text || ''), shown: r.shown | 0, total: r.total | 0 };
    } catch (_) { return null; }
  }

  window.LPAITools = { memorySnapshot: memorySnapshot, run: run, NAMES: ['js', 'wikidata', 'files', 'memory', 'web', 'documentation'] };
})();
