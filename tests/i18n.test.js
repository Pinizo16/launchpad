'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const es = JSON.parse(fs.readFileSync(path.join(root, 'app/i18n/es.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(root, 'app/i18n/en.json'), 'utf8'));

test('es.json y en.json tienen las mismas claves', () => {
  const a = new Set(Object.keys(es)), b = new Set(Object.keys(en));
  assert.deepEqual([...a].filter((k) => !b.has(k)), [], 'faltan en en.json');
  assert.deepEqual([...b].filter((k) => !a.has(k)), [], 'faltan en es.json');
});

test('todas las claves data-i18n* de app/index.html existen', () => {
  const html = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8');
  const missing = new Set();
  for (const [, k] of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) if (!(k in es)) missing.add(k);
  assert.deepEqual([...missing], []);
});
