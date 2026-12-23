'use strict';
// viewer.js: el enrutado de cada tipo a su visor (función pura) y la coherencia de los textos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const load = (f, w) => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app/js', f), 'utf8'), vm.createContext(w));
const win = {}; win.window = win; load('filetypes.js', win);
const w2 = { LPFileTypes: win.LPFileTypes }; w2.window = w2; w2.localStorage = undefined;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app/js/viewer.js'), 'utf8'), vm.createContext(w2));
const V = w2.LPViewer, FT = win.LPFileTypes;
const route = (name, mime) => V._t.pick(FT.info(name, mime), { mime });

test('todos los tipos conocidos se enrutan a un visor que existe, sin excepciones', () => {
  for (const t of FT.all()) {
    const r = V._t.pick(t, {});
    assert.ok(r && typeof r.viewer === 'string', t.key);
    assert.ok(V._t.GROUP[r.viewer], `${t.key}: visor «${r.viewer}» sin módulo asignado`);
  }
});

test('enrutado de los casos del enunciado', () => {
  const v = (n, m) => route(n, m).viewer;
  const cases = {
    'a.png': 'image', 'a.jpg': 'image', 'a.svg': 'image', 'a.psd': 'imgdecode', 'a.tga': 'imgdecode', 'a.dds': 'imgdecode', 'a.tiff': 'imgdecode', 'a.jp2': 'imgdecode', 'a.eps': 'imgdecode', 'a.fits': 'imgdecode',
    'a.mp4': 'media', 'a.mkv': 'media', 'a.avi': 'media', 'a.flac': 'media', 'a.wma': 'media', 'a.mid': 'midi',
    'a.pdf': 'pdf', 'a.docx': 'docx', 'a.doc': 'office', 'a.odt': 'office', 'a.rtf': 'rtf', 'a.xlsx': 'sheet', 'a.ods': 'sheet', 'a.csv': 'table', 'a.tsv': 'table', 'a.pptx': 'pptx', 'a.odp': 'office', 'a.epub': 'epub', 'a.md': 'md', 'a.html': 'html', 'a.ipynb': 'ipynb', 'a.tex': 'srvhtml', 'a.txt': 'text', 'a.log': 'text',
    'a.js': 'text', 'a.py': 'text', 'Dockerfile': 'text', '.gitignore': 'text', 'Makefile': 'text', 'a.lock': 'text',
    'a.json': 'tree', 'a.yaml': 'tree', 'a.toml': 'tree', 'a.ini': 'tree', 'a.xml': 'tree', '.env': 'tree', 'a.parquet': 'parquet', 'a.sqlite': 'sqlite', 'a.db': 'sqlite', 'a.npy': 'npy', 'a.geojson': 'geo', 'a.gpx': 'geo', 'a.kml': 'geo',
    'a.ics': 'cards', 'a.vcf': 'cards', 'a.eml': 'cards', 'a.mbox': 'cards', 'a.srt': 'subs', 'a.vtt': 'subs', 'a.ass': 'subs', 'a.m3u': 'playlist', 'a.cue': 'playlist',
    'a.zip': 'archive', 'a.jar': 'archive', 'a.tar.gz': 'archive', 'a.7z': 'archive', 'a.cbz': 'comic', 'a.txt.gz': 'gz', 'a.txt.zst': 'gz',
    'a.ttf': 'font', 'a.woff2': 'font', 'a.glb': 'three', 'a.stl': 'three', 'a.obj': 'three', 'a.gcode': 'gcode', 'a.mtl': 'text',
    'a.bin': 'hex', 'a.so': 'hex', 'a.pcap': 'hex', 'a.crt': 'cert', 'a.pem': 'cert', 'a.key': 'secret',
  };
  for (const [n, want] of Object.entries(cases)) assert.strictEqual(v(n), want, n);
  assert.strictEqual(v('Informe', 'application/vnd.google-apps.document'), 'embed');
  assert.strictEqual(v('Hoja', 'application/vnd.google-apps.spreadsheet'), 'embed');
  assert.strictEqual(v('x.qqq'), 'none', 'desconocido: sin vista previa');
});

test('los tipos con alternativa en servidor la declaran', () => {
  assert.strictEqual(route('a.psd').kind, 'image'); assert.strictEqual(route('a.mkv').kind, 'video'); assert.strictEqual(route('a.flac').kind, 'audio');
  assert.strictEqual(route('a.pptx').kind, 'pdf'); assert.strictEqual(route('a.tex').kind, 'html'); assert.strictEqual(route('a.doc').kind, 'pdf');
});

test('cada visor implementado tiene módulo y el resto cae al visor antiguo', () => {
  for (const id of V._t.IMPLEMENTED) assert.ok(V._t.GROUP[id], id);
  assert.strictEqual(V.supports('font'), true);
  assert.strictEqual(V.supports('pdf'), true);
  assert.strictEqual(V.supports('archive'), true);
  assert.strictEqual(V.supports('three'), true);
});

test('el límite de tamaño es una de las opciones y los textos del visor existen en es y en', () => {
  assert.deepStrictEqual(Array.from(V._t.LIMITS_MB), [5, 25, 100, 250]);
  const keys = new Set();
  for (const f of ['viewer.js', 'vw-basic.js']) for (const m of fs.readFileSync(path.join(__dirname, '..', 'app/js', f), 'utf8').matchAll(/T\('(vw\.[A-Za-z0-9.]+)'/g)) keys.add(m[1]);
  const es = require('../app/i18n/viewer.es.json'), en = require('../app/i18n/viewer.en.json');
  assert.deepStrictEqual(Object.keys(es).sort(), Object.keys(en).sort());
  assert.deepStrictEqual([...keys].filter((k) => !(k in es)), []);
});
