'use strict';
/**
 * Integración Bloque F (apariencia, paleta, PWA) + Bloque 4 (visor, vendor) tras unificar los dos zips.
 * Son comprobaciones estáticas y de lógica pura (sin navegador): protegen que ninguna de las dos mitades
 * pisa a la otra (registro de módulos, service worker, sellado de assets, textos).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const ls = (d, ext) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(ext)).sort();

/* ---------------- módulos registrados en ext.js ---------------- */

// Visores del Bloque 4 documentados como «sin hacer» en docs/visor.md: ya están todos implementados.
const PENDIENTES_VISOR = new Set([]);

function modulosRegistrados() {
  const src = read('app/js/ext.js');
  const out = [];
  const re = /\{\s*id:\s*'([^']+)'([^}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const body = m[2];
    const files = [];
    const js = body.match(/js:\s*(\[[^\]]*\]|'[^']*')/);
    if (js) for (const x of js[1].matchAll(/'([^']+)'/g)) files.push('app/' + x[1]);
    const css = body.match(/css:\s*'([^']+)'/);
    if (css) files.push('app/' + css[1]);
    const st = body.match(/strings:\s*'([^']+)'/);
    if (st) for (const l of ['es', 'en']) files.push(`app/i18n/${st[1]}.${l}.json`);
    out.push({ id: m[1], files });
  }
  return out;
}

test('ext.js registra a la vez los módulos del visor (B) y los de apariencia/paleta/PWA (A)', () => {
  const ids = new Set(modulosRegistrados().map((x) => x.id));
  for (const id of ['viewer', 'vw-basic', 'filetypes', 'foldericons', 'filesx', 'appearance', 'palette', 'pwa']) {
    assert.ok(ids.has(id), `falta el módulo «${id}» en ext.js`);
  }
});

test('todo módulo registrado tiene sus ficheros js/css/textos (salvo los visores pendientes documentados)', () => {
  const faltan = [];
  for (const mod of modulosRegistrados()) {
    if (PENDIENTES_VISOR.has(mod.id)) continue;
    for (const f of mod.files) if (!exists(f)) faltan.push(`${mod.id}: ${f}`);
  }
  assert.deepEqual(faltan, []);
});

test('los visores pendientes siguen siendo exactamente los documentados (si se implementa uno, quitarlo de la lista)', () => {
  const sinFichero = modulosRegistrados().filter((m) => m.files.some((f) => !exists(f))).map((m) => m.id).sort();
  assert.deepEqual(sinFichero, [...PENDIENTES_VISOR].sort());
});

/* ---------------- index.html y sellado ---------------- */

test('index.html carga shell.css y appearance-boot.js (A) y conserva el arranque de la app', () => {
  const html = read('app/index.html');
  assert.match(html, /href="css\/shell\.css\?v=[0-9a-f]+"/);
  assert.match(html, /src="js\/appearance-boot\.js\?v=[0-9a-f]+"/);
  for (const f of ['util', 'i18n', 'loader', 'convert', 'app', 'ext']) {
    assert.match(html, new RegExp(`src="js/${f}\\.js\\?v=[0-9a-f]+"`), `falta js/${f}.js`);
  }
  assert.ok(!/<<<<<<<|>>>>>>>/.test(html), 'quedan marcas de conflicto');
});

test('todas las referencias ?v= de index.html comparten la misma versión que sw.js', () => {
  const html = read('app/index.html');
  const sw = read('app/sw.js');
  const vers = new Set([...html.matchAll(/(?:src|href)="(?:js|css)\/[\w.-]+\.(?:js|css)\?v=([0-9a-f]+)"/g)].map((m) => m[1]));
  assert.equal(vers.size, 1, 'index.html mezcla versiones: ' + [...vers]);
  assert.equal(sw.match(/const VERSION = '([0-9a-f]+)'/)[1], [...vers][0], 'sw.js y index.html desincronizados (ejecuta npm run stamp)');
});

test('el precache del service worker cubre TODO js/css/i18n de la app (visor incluido)', () => {
  const sw = read('app/sw.js');
  const block = sw.match(/\/\* stamp:begin \*\/[\s\S]*?\/\* stamp:end \*\//)[0];
  const lista = JSON.parse(block.match(/const PRECACHE = (\[[\s\S]*?\]);/)[1]).map((u) => u.replace(/\?v=.*/, ''));
  const real = [
    ...ls('app/js', '.js').map((f) => 'js/' + f),
    ...ls('app/css', '.css').map((f) => 'css/' + f),
    ...ls('app/i18n', '.json').map((f) => 'i18n/' + f),
  ];
  assert.deepEqual(real.filter((f) => !lista.includes(f)), [], 'ficheros sin precachear');
  assert.deepEqual(lista.filter((f) => !real.includes(f)), [], 'el precache lista ficheros que no existen');
  for (const f of ['js/viewer.js', 'css/viewer.css', 'css/shell.css', 'js/appearance.js', 'js/palette.js', 'js/pwa.js']) {
    assert.ok(lista.includes(f), f + ' no está en el precache');
  }
});

/* ---------------- service worker ---------------- */

test('sw.js: enrutado compatible con el visor (Range y api/ van a red; estáticos a caché)', () => {
  const { route, parseAssets } = require(path.join(ROOT, 'app/sw.js'));
  const scope = 'https://ejemplo.test/app/';
  const req = (url, o = {}) => ({ url, method: o.method || 'GET', mode: o.mode || 'cors', headers: { get: (h) => (o.headers || {})[h.toLowerCase()] || null } });
  // lo que necesita el visor: ZIP con Range, vídeo, y contenido de Drive jamás desde caché
  assert.equal(route(req(scope + 'api/drive/content?id=1', { headers: { range: 'bytes=0-99' } }), scope), 'network');
  assert.equal(route(req(scope + 'api/drive/content?id=1'), scope), 'network');
  assert.equal(route(req(scope + 'api/drive/star', { method: 'POST' }), scope), 'network');
  assert.equal(route(req('https://ejemplo.test/assets/media/hero-es-720p-dark.mp4'), scope), 'network');
  // estáticos, incluidas las librerías vendorizadas
  assert.equal(route(req(scope + 'js/viewer.js?v=abc'), scope), 'static');
  assert.equal(route(req(scope + 'css/shell.css?v=abc'), scope), 'static');
  assert.equal(route(req(scope + 'vendor/xlsx/xlsx.full.min.js'), scope), 'static');
  assert.equal(route(req(scope + 'sounds/campana.mp3'), scope), 'static');
  assert.equal(route(req(scope + 'index.html', { mode: 'navigate' }), scope), 'navigate');
  assert.equal(route(req('https://fonts.gstatic.com/s/inter.woff2'), scope), 'font');
  assert.equal(route(req('https://otro.test/x.js'), scope), 'network');
  const html = '<link href="css/shell.css?v=1"><script src="js/appearance-boot.js?v=1"></script><script src="https://cdn/x.js"></script>';
  assert.deepEqual(parseAssets(html), ['css/shell.css?v=1', 'js/appearance-boot.js?v=1']);
});

test('manifest PWA: válido, con iconos que existen', () => {
  const m = JSON.parse(read('app/manifest.webmanifest'));
  assert.ok(m.name && m.start_url && m.display);
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 2);
  for (const i of m.icons) {
    const p = path.normalize(path.join('app', i.src));
    assert.ok(exists(p), 'icono inexistente: ' + i.src);
  }
});

/* ---------------- apariencia (lógica pura) ---------------- */

test('apariencia: colores, contraste y saneado de fondos', () => {
  const { core } = require(path.join(ROOT, 'app/js/appearance.js'));
  assert.ok(core.isHex('#1a2b3c'));
  assert.ok(!core.isHex('red') && !core.isHex('#12345') && !core.isHex('url(x)'));
  assert.ok(core.contrast('#000000', '#ffffff') > 20, 'negro/blanco ≈ 21:1');
  assert.ok(core.contrast('#777777', '#777777') < 1.01);
  assert.ok(core.PRESETS.length > 0 && core.MAX_CUSTOM === 8);
  // el fondo remoto solo admite https; nada de javascript:, data: ni comillas (CSP)
  assert.equal(core.safeBgUrl('javascript:alert(1)'), '');
  assert.equal(core.safeBgUrl('http://inseguro.test/a.png'), '');
  assert.equal(core.safeBgUrl('https://ok.test/a".png'), '');
  assert.match(core.safeBgUrl('https://ok.test/a.png'), /^https:\/\/ok\.test\/a\.png/);
});

test('apariencia: normalizeAppearance descarta basura y limita temas propios', () => {
  const { core } = require(path.join(ROOT, 'app/js/appearance.js'));
  const basura = core.normalizeAppearance({ preset: 'x'.repeat(500), custom: Array.from({ length: 30 }, (_, i) => ({ id: 'c' + i, name: 'T' + i, base: 'dark', colors: { bg: '#000000', card: '#111111', text: '#ffffff', accent: '#ff0000' } })), bg: { type: 'image', src: 'remote', url: 'javascript:alert(1)' } });
  assert.ok(basura.custom.length <= core.MAX_CUSTOM);
  assert.ok(!JSON.stringify(basura).includes('javascript:'));
  const vacio = core.normalizeAppearance(null);
  assert.equal(typeof vacio, 'object');
});

/* ---------------- paleta de comandos (lógica pura) ---------------- */

test('paleta: normaliza, puntúa y ordena sin distinguir acentos ni mayúsculas', () => {
  const { core } = require(path.join(ROOT, 'app/js/palette.js'));
  assert.equal(core.norm('ÁRCHIVOS'), 'archivos');
  assert.deepEqual(core.parseQuery('  >tema'), { mode: 'actions', q: 'tema' });
  assert.deepEqual(core.parseQuery('? hola '), { mode: 'chat', q: 'hola' });
  assert.deepEqual(core.parseQuery('  archivos '), { mode: 'all', q: 'archivos' });
  const items = [
    { id: 'a', title: 'Mis archivos', keywords: '' },
    { id: 'b', title: 'Apariencia', keywords: 'tema oscuro' },
    { id: 'c', title: 'Calculadora', keywords: '' },
  ];
  const r = core.rank(items, 'archi');
  assert.ok(r.length >= 1);
  assert.equal((r[0].item || r[0]).id, 'a');
  assert.ok(core.rank(items, 'zzzzzz').length === 0);
});

/* ---------------- textos ---------------- */

test('textos: es y en tienen exactamente las mismas claves en todos los paquetes (incluidos shell y viewer)', () => {
  const claves = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? claves(v, p + k + '.') : [p + k]));
  const paquetes = new Map();
  for (const f of ls('app/i18n', '.json')) {
    const m = f.match(/^(.*?)\.(es|en)\.json$/) || f.match(/^(es|en)\.json$/);
    const nombre = m.length === 3 ? m[1] : 'core';
    const lang = m[m.length - 1];
    if (!paquetes.has(nombre)) paquetes.set(nombre, {});
    paquetes.get(nombre)[lang] = new Set(claves(JSON.parse(read('app/i18n/' + f))));
  }
  for (const [nombre, p] of paquetes) {
    assert.ok(p.es && p.en, `paquete «${nombre}» sin pareja es/en`);
    assert.deepEqual([...p.es].filter((k) => !p.en.has(k)), [], `${nombre}: claves solo en es`);
    assert.deepEqual([...p.en].filter((k) => !p.es.has(k)), [], `${nombre}: claves solo en en`);
  }
  assert.ok(paquetes.has('shell') && paquetes.has('viewer'));
});

test('migraciones: sin números duplicados y con las de apariencia (A) presentes', () => {
  const ms = fs.readdirSync(path.join(ROOT, 'backend/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(new Set(ms.map((f) => f.split('_')[0])).size, ms.length, 'versiones de migración duplicadas');
  assert.ok(ms.some((f) => f.includes('appearance_workspaces')) && ms.some((f) => f.includes('drop_workspaces')));
});

test('backend/.env del repositorio no lleva credenciales reales', () => {
  if (!exists('backend/.env')) return;
  const env = read('backend/.env');
  assert.ok(!/GOCSPX-(?!censurado)/.test(env), 'GOOGLE_CLIENT_SECRET real');
  assert.ok(!/sk-or-v1-[0-9a-f]{20,}/.test(env), 'clave de OpenRouter real');
});
