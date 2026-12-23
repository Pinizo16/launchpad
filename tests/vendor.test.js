'use strict';
// Las librerías de app/vendor (scripts/vendor.sh) funcionan de verdad, no solo existen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const V = path.join(__dirname, '..', 'app', 'vendor');
const read = (f) => fs.readFileSync(path.join(V, f), 'utf8');
function sandbox(extra) { const w = Object.assign({ atob: (x) => Buffer.from(x, 'base64').toString('binary'), btoa: (x) => Buffer.from(x, 'binary').toString('base64'), console, TextDecoder, TextEncoder, URL, Uint8Array, ArrayBuffer, Float32Array, DataView }, extra || {}); w.window = w; w.self = w; w.globalThis = w; vm.createContext(w); return w; }

test('MANIFEST: cada fichero existe, coincide con su hash y la licencia es permisiva', () => {
  const crypto = require('crypto');
  const m = JSON.parse(read('MANIFEST.json'));
  assert.ok(m.length >= 9);
  const ok = /^(MIT|BSD-[23]-Clause|Apache-2\.0|ISC)( \/ (MIT|BSD-[23]-Clause|Apache-2\.0|ISC))*$/;
  for (const lib of m) {
    assert.match(lib.license, ok, `${lib.npm}: licencia ${lib.license}`);
    for (const f of lib.files) {
      const p = path.join(V, f.file);
      assert.ok(fs.existsSync(p), f.file);
      assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16), f.sha256, 'hash de ' + f.file);
    }
  }
  for (const d of ['pdfjs', 'mammoth', 'xlsx', 'sqljs', 'lua', 'highlight']) assert.ok(fs.existsSync(path.join(V, d, 'LICENSE')), 'LICENSE de ' + d);
  assert.ok(fs.existsSync(path.join(V, 'bundles', 'LICENSES.txt')));
});

test('SheetJS: escribe y vuelve a leer un libro', () => {
  const X = require(path.join(V, 'xlsx/xlsx.full.min.js'));
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['a', 'b'], [1, 'dos']]), 'Hoja1');
  const buf = X.write(wb, { type: 'array', bookType: 'xlsx' });
  const back = X.read(new Uint8Array(buf), { type: 'array' });
  assert.deepStrictEqual(back.SheetNames, ['Hoja1']);
  assert.deepStrictEqual(X.utils.sheet_to_json(back.Sheets.Hoja1, { header: 1 }), [['a', 'b'], [1, 'dos']]);
});

test('paquete de datos: YAML y TOML', () => {
  const w = sandbox(); vm.runInContext(read('bundles/data-parsers.js'), w);
  const D = w.LPData;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(D.yaml.load('a: 1\nb: [x, y]\n'))), { a: 1, b: ['x', 'y'] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(D.parseToml('a = 1\n[t]\nb = "x"\n'))), { a: 1, t: { b: 'x' } });
  for (const k of ['parquetMetadata', 'parquetReadObjects', 'compressors']) assert.ok(D[k], k);
  assert.strictEqual(typeof D.UTIF.decode, 'function');
});

test('sucrase: transpila TypeScript y JSX', () => {
  const w = sandbox(); vm.runInContext(read('bundles/sucrase.js'), w);
  const ts = w.LPSucrase.transform('const a: number = 1; interface X { y: string } export {}', { transforms: ['typescript'] }).code;
  assert.match(ts, /const a = 1/); assert.doesNotMatch(ts, /interface/);
  const jsx = w.LPSucrase.transform('const e = <div id="a">hi</div>;', { transforms: ['jsx'] }).code;
  assert.match(jsx, /createElement/);
});

test('three.js: carga STL, OBJ y PLY reales', () => {
  const w = sandbox(); vm.runInContext(read('bundles/three-viewer.js'), w);
  const { THREE, STLLoader, OBJLoader, PLYLoader, GLTFLoader, ColladaLoader, OrbitControls } = w.LPThree;
  assert.ok(THREE.REVISION); for (const c of [GLTFLoader, ColladaLoader, OrbitControls]) assert.strictEqual(typeof c, 'function');
  const stl = new STLLoader().parse('solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n');
  assert.strictEqual(stl.getAttribute('position').count, 3);
  const obj = new OBJLoader().parse('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  assert.strictEqual(obj.children.length, 1);
  const ply = new PLYLoader().parse('ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n');
  assert.strictEqual(ply.getAttribute('position').count, 3);
});

test('highlight.js: núcleo y lenguaje extra cargado aparte', () => {
  const w = sandbox(); vm.runInContext(read('highlight/highlight.min.js'), w);
  const hl = w.hljs;
  assert.match(hl.highlight('const a = 1;', { language: 'javascript' }).value, /hljs-keyword/);
  assert.ok(!hl.getLanguage('dart'), 'dart no está en el núcleo');
  vm.runInContext(read('highlight/languages/dart.min.js'), w);
  assert.ok(hl.getLanguage('dart'));
  assert.match(hl.highlight("void main() { print('x'); }", { language: 'dart' }).value, /hljs-/);
  for (const l of ['haskell', 'dockerfile', 'powershell', 'verilog', 'vhdl', 'protobuf', 'nim']) assert.ok(fs.existsSync(path.join(V, 'highlight/languages', l + '.min.js')), l);
});

test('sql.js: abre SQLite con el .wasm incluido', async () => {
  const w = sandbox(); vm.runInContext(read('sqljs/sql-wasm.js'), w);
  const mod = typeof w.initSqlJs === 'function' ? w.initSqlJs : require(path.join(V, 'sqljs/sql-wasm.js'));
  const SQL = await mod({ wasmBinary: fs.readFileSync(path.join(V, 'sqljs/sql-wasm.wasm')) });
  const db = new SQL.Database();
  db.run('create table t(a int, b text); insert into t values (1, "x"), (2, "y");');
  const r = db.exec('select sum(a) as s, count(*) as n from t')[0];
  assert.strictEqual(JSON.stringify(r.values[0]), '[3,2]');
  const copy = new SQL.Database(db.export()); // lo que hace el visor con un .sqlite descargado
  assert.strictEqual(copy.exec('select b from t order by a')[0].values.map((v) => v[0]).join(), 'x,y');
});

test('pdf.js: extrae el texto de un PDF', async () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 50 Td (Hola mundo) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R/Size 6>>\n%%EOF\n');
  const lib = await import(path.join(V, 'pdfjs/pdf.min.mjs'));
  lib.GlobalWorkerOptions.workerSrc = path.join(V, 'pdfjs/pdf.worker.min.mjs');
  const task = lib.getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, isEvalSupported: false });
  const doc = await task.promise;
  assert.strictEqual(doc.numPages, 1);
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join('');
  assert.match(text, /Hola mundo/);
  await task.destroy(); // v6: se libera con la tarea de carga, no con el documento
});

test('mammoth y fengari están y exponen su API', () => {
  const w = sandbox({ document: { createElement() { return {}; }, addEventListener() {}, getElementsByTagName() { return []; } }, navigator: { userAgent: 'node' } });
  vm.runInContext(read('mammoth/mammoth.browser.min.js'), w);
  assert.strictEqual(typeof w.mammoth.convertToHtml, 'function');
  assert.ok(fs.statSync(path.join(V, 'lua/fengari-web.js')).size > 100000);
});
