// Genera app/vendor a partir de node_modules (ver ../vendor.sh). Determinista: mismas versiones → mismos ficheros.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../app/vendor');
const nm = (p) => path.join(here, 'node_modules', p);
const pkg = (n) => JSON.parse(fs.readFileSync(nm(n + '/package.json'), 'utf8'));
fs.rmSync(out, { recursive: true, force: true });
const manifest = [];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16);
function put(lib, files, licenseFrom) {
  const dir = path.join(out, lib); fs.mkdirSync(dir, { recursive: true });
  const names = [];
  for (const [src, dest] of files) {
    const d = path.join(dir, dest); fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(src, d); names.push(path.join(lib, dest));
  }
  if (licenseFrom) {
    const cands = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'LICENSE-MIT'];
    const f = cands.map((c) => path.join(licenseFrom, c)).find((c) => fs.existsSync(c));
    if (f) { fs.copyFileSync(f, path.join(dir, 'LICENSE')); names.push(path.join(lib, 'LICENSE')); }
  }
  return names;
}
function record(lib, npmName, version, license, why, files) {
  manifest.push({ lib, npm: npmName, version, license, why, files: files.map((f) => ({ file: f, bytes: fs.statSync(path.join(out, f)).size, sha256: sha(path.join(out, f)) })) });
}

// 1) copias directas
let p = pkg('pdfjs-dist');
record('pdfjs', 'pdfjs-dist', p.version, p.license, 'Vista previa de PDF (build legacy: polyfills para navegadores algo antiguos)', put('pdfjs', [[nm('pdfjs-dist/legacy/build/pdf.min.mjs'), 'pdf.min.mjs'], [nm('pdfjs-dist/legacy/build/pdf.worker.min.mjs'), 'pdf.worker.min.mjs']], nm('pdfjs-dist')));
p = pkg('mammoth');
record('mammoth', 'mammoth', p.version, p.license, 'Vista previa de .docx', put('mammoth', [[nm('mammoth/mammoth.browser.min.js'), 'mammoth.browser.min.js']], nm('mammoth')));
p = pkg('xlsx');
record('xlsx', 'xlsx (SheetJS CE)', p.version, p.license, 'Hojas de cálculo: xlsx, xls, ods…', put('xlsx', [[nm('xlsx/dist/xlsx.full.min.js'), 'xlsx.full.min.js']], nm('xlsx')));
p = pkg('sql.js');
record('sqljs', 'sql.js', p.version, p.license, 'Bases SQLite en el navegador (visor y consola SQL)', put('sqljs', [[nm('sql.js/dist/sql-wasm.js'), 'sql-wasm.js'], [nm('sql.js/dist/sql-wasm.wasm'), 'sql-wasm.wasm']], nm('sql.js')));
p = pkg('fengari-web');
record('lua', 'fengari-web', p.version, p.license, 'Intérprete de Lua', put('lua', [[nm('fengari-web/dist/fengari-web.js'), 'fengari-web.js']], nm('fengari-web')));

// 2) highlight.js: núcleo «common» + lenguajes extra del corpus
const hl = nm('@highlightjs/cdn-assets');
const langs = 'dart dockerfile elixir erlang fortran gradle groovy haskell julia clojure coffeescript cmake nim ocaml powershell protobuf scala verilog vhdl vbscript nix asciidoc latex properties nginx x86asm'.split(' ');
p = pkg('@highlightjs/cdn-assets');
record('highlight', '@highlightjs/cdn-assets', p.version, p.license, 'Resaltado de sintaxis por lenguaje', put('highlight', [[path.join(hl, 'highlight.min.js'), 'highlight.min.js'], ...langs.map((l) => [path.join(hl, 'languages', l + '.min.js'), 'languages/' + l + '.min.js'])], hl));

// 3) paquetes propios con esbuild (IIFE)
async function bundle(entry, dest, lib, why, deps) {
  const d = path.join(out, 'bundles'); fs.mkdirSync(d, { recursive: true });
  await build({ entryPoints: [path.join(here, 'entries', entry)], bundle: true, minify: true, format: 'iife', target: 'es2020', platform: 'browser', outfile: path.join(d, dest), legalComments: 'none', logLevel: 'error' });
  const names = deps.map((n) => `${n}@${pkg(n).version} (${pkg(n).license})`).join(', ');
  record('bundles/' + lib, names, '—', deps.map((n) => pkg(n).license).filter((v, i, a) => a.indexOf(v) === i).join(' / '), why, ['bundles/' + dest]);
}
await bundle('three-viewer.js', 'three-viewer.js', 'three', 'Visor 3D (gltf, glb, obj, stl, ply, dae, x3d)', ['three']);
await bundle('data-parsers.js', 'data-parsers.js', 'data', 'YAML, TOML, Parquet y TIFF', ['js-yaml', 'smol-toml', 'hyparquet', 'hyparquet-compressors', 'utif']);
await bundle('sucrase.js', 'sucrase.js', 'sucrase', 'TypeScript/JSX en el intérprete', ['sucrase']);
// licencias de los paquetes empaquetados
const lic = path.join(out, 'bundles', 'LICENSES.txt');
fs.writeFileSync(lic, ['three', 'js-yaml', 'smol-toml', 'hyparquet', 'hyparquet-compressors', 'utif', 'sucrase'].map((n) => {
  const base = nm(n); const f = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].map((c) => path.join(base, c)).find((c) => fs.existsSync(c));
  return `===== ${n}@${pkg(n).version} (${pkg(n).license}) =====\n` + (f ? fs.readFileSync(f, 'utf8') : '(sin fichero de licencia en el paquete)') + '\n';
}).join('\n'));

fs.writeFileSync(path.join(out, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
let md = '# Librerías de terceros (app/vendor)\n\n> Generado por `scripts/vendor.sh` desde `scripts/vendor/package.json` (versiones exactas). No editar a mano.\n> Todo se carga **bajo demanda** al abrir un archivo que lo necesita y se sirve desde este mismo origen (el CSP no permite CDN).\n\n| Librería | Versión | Licencia | Para qué | Tamaño |\n|---|---|---|---|---|\n';
for (const m of manifest) md += `| ${m.npm} | ${m.version} | ${m.license} | ${m.why} | ${(m.files.reduce((a, f) => a + f.bytes, 0) / 1024).toFixed(0)} KB |\n`;
md += '\nCada carpeta lleva su `LICENSE` (los paquetes empaquetados, en `bundles/LICENSES.txt`). `MANIFEST.json` lista cada fichero con su SHA-256.\n';
fs.writeFileSync(path.join(out, 'THIRD_PARTY.md'), md);
console.log(md);
