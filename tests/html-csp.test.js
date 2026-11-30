'use strict';
// Guardas de la CSP (sin 'unsafe-inline' en estilos ni scripts) y de HTML válido.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    if (f === 'node_modules' || f === 'tests' || f === 'email-templates' || f === 'private-example') continue;
    const p = path.join(dir, f);
    fs.statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const all = walk(root);
const rel = (p) => path.relative(root, p);
const pages = all.filter((p) => p.endsWith('.html'));
const scripts = all.filter((p) => p.endsWith('.js') && !p.includes('/scripts/') && !p.endsWith('sw.js'));

test('.htaccess: la CSP no usa unsafe-inline', () => {
  const csp = (fs.readFileSync(path.join(root, '.htaccess'), 'utf8').match(/Content-Security-Policy "([^"]+)"/) || [])[1];
  assert.ok(csp, 'no hay CSP');
  assert.doesNotMatch(csp, /unsafe-inline/);
});

test('las páginas no tienen style="", <style> ni scripts en línea', () => {
  const bad = [];
  for (const p of pages) {
    const s = fs.readFileSync(p, 'utf8');
    if (/\sstyle=/.test(s)) bad.push(rel(p) + ': style=');
    if (/<style[\s>]/.test(s)) bad.push(rel(p) + ': <style>');
    if (/<script(?![^>]*\ssrc=)[^>]*>/.test(s)) bad.push(rel(p) + ': <script> en línea');
    if (/\son[a-z]+=/.test(s.replace(/data-on[a-z-]*=/g, ''))) bad.push(rel(p) + ': manejador on*=');
  }
  assert.deepEqual(bad, []);
});

test('el JS no genera style="" en HTML', () => {
  const bad = scripts.filter((p) => /style=\\?["']/.test(fs.readFileSync(p, 'utf8'))).map(rel);
  assert.deepEqual(bad, []);
});

test('el JS no genera manejadores on*="" en HTML (la CSP los bloquea)', () => {
  const bad = scripts.filter((p) => /\son[a-z]+=\\?["']/.test(fs.readFileSync(p, 'utf8'))).map(rel);
  assert.deepEqual(bad, []);
});

test('app/index.html: sin atributos duplicados ni <option><span>', () => {
  const s = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8');
  const dups = [];
  for (const m of s.matchAll(/<[a-zA-Z][^<>]*>/g)) {
    const names = [...m[0].matchAll(/\s([a-zA-Z:-]+)=/g)].map((x) => x[1]);
    const d = names.filter((n, i) => names.indexOf(n) !== i);
    if (d.length) dups.push(d[0] + ' en ' + m[0].slice(0, 60));
  }
  assert.deepEqual(dups, []);
  assert.doesNotMatch(s, /<option[^>]*>\s*<span/);
});

test('los assets versionados están al día (node scripts/stamp-assets.js)', () => {
  const { status } = require('node:child_process').spawnSync(process.execPath, [path.join(root, 'scripts/stamp-assets.js'), '--check']);
  assert.equal(status, 0, 'ejecuta: node scripts/stamp-assets.js');
});
