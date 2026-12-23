#!/usr/bin/env node
/**
 * Versionado automático de assets: sustituye el ?v=… manual de las páginas HTML por un hash
 * del contenido real de los ficheros. Ejecútalo antes de desplegar:
 *
 *   node scripts/stamp-assets.js          # actualiza app/index.html e index.html
 *   node scripts/stamp-assets.js --check  # no escribe; sale con código 1 si algo está desactualizado
 *
 * - App: un único hash para app/js/*.js, app/css/*.css y app/i18n/*.json (los módulos que se cargan
 *   bajo demanda —tools, IA— heredan el ?v= de app.js, así que todos deben compartir versión).
 * - Service worker (app/sw.js): reescribe VERSION y PRECACHE (entre las marcas stamp:begin/end) con el mismo hash y la lista de
 *   todos los js/css/i18n con su ?v=. Así sw.js cambia byte a byte con cada versión y el navegador detecta la actualización.
 * - Landing: hash de assets/landing.css y assets/landing.js.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CHECK = process.argv.includes('--check');

function listFiles(dir, exts) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => exts.includes(path.extname(f))).sort().map((f) => path.join(dir, f));
}

function hashOf(files) {
  const h = crypto.createHash('sha1');
  for (const f of files) {
    h.update(f.replace(/\\/g, '/') + '\0');
    h.update(fs.readFileSync(path.join(ROOT, f)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 10);
}

const targets = [
  {
    html: 'app/index.html',
    files: [...listFiles('app/js', ['.js']), ...listFiles('app/css', ['.css']), ...listFiles('app/i18n', ['.json'])],
    // solo las referencias locales a js/ y css/ de la app
    re: /((?:src|href)="(?:js|css)\/[A-Za-z0-9._-]+\.(?:js|css))(?:\?v=[A-Za-z0-9._-]+)?(")/g,
  },
  {
    html: 'index.html',
    files: ['assets/landing.css', 'assets/landing.js'],
    re: /((?:src|href)="assets\/landing\.(?:js|css))(?:\?v=[A-Za-z0-9._-]+)?(")/g,
  },
];

let stale = 0;
for (const t of targets) {
  const v = hashOf(t.files);
  const file = path.join(ROOT, t.html);
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(t.re, `$1?v=${v}$2`);
  if (after !== before) {
    stale++;
    if (!CHECK) fs.writeFileSync(file, after);
    console.log((CHECK ? 'DESACTUALIZADO ' : 'actualizado ') + t.html + ' → v=' + v);
  } else {
    console.log('al día ' + t.html + ' (v=' + v + ')');
  }
}
// Service worker: versión y lista de recursos a precachear
{
  const app = targets[0];
  const v = hashOf(app.files);
  const list = app.files.map((f) => f.replace(/\\/g, '/').replace(/^app\//, '') + '?v=' + v);
  const file = path.join(ROOT, 'app/sw.js');
  const before = fs.readFileSync(file, 'utf8');
  const block = `/* stamp:begin */\nconst VERSION = '${v}';\nconst PRECACHE = ${JSON.stringify(list, null, 2)};\n/* stamp:end */`;
  const after = before.replace(/\/\* stamp:begin \*\/[\s\S]*?\/\* stamp:end \*\//, () => block);
  if (after !== before) {
    stale++;
    if (!CHECK) fs.writeFileSync(file, after);
    console.log((CHECK ? 'DESACTUALIZADO ' : 'actualizado ') + 'app/sw.js → v=' + v);
  } else console.log('al día app/sw.js (v=' + v + ')');
}
if (CHECK && stale) process.exit(1);
