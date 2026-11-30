'use strict';
// El servidor (PHP) y el cliente (JS) deben coincidir en qué pestañas vienen activadas por defecto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const U = require('../app/js/util.js');

const lib = fs.readFileSync(path.join(__dirname, '../app/api/_lib.php'), 'utf8');
const ai = fs.readFileSync(path.join(__dirname, '../app/api/_ai.php'), 'utf8');

function phpDefaultTabs() {
  const m = lib.match(/function lp_default_tabs\(\): array\s*\{\s*return \[([\s\S]*?)\];/);
  assert.ok(m, 'no se encontró lp_default_tabs() en _lib.php');
  const out = {};
  for (const [, k, v] of m[1].matchAll(/'([a-z]+)'\s*=>\s*(true|false)/g)) out[k] = v === 'true';
  return out;
}

test('lp_default_tabs() (PHP) coincide con DEFAULT_TABS (util.js)', () => {
  assert.deepEqual(phpDefaultTabs(), U.DEFAULT_TABS);
});

test('el catálogo de IA toma los valores por defecto de lp_default_tabs()', () => {
  const keys = Object.keys(U.DEFAULT_TABS).filter((k) => k !== 'home');
  const used = [...ai.matchAll(/lp_default_tabs\(\)\['([a-z]+)'\]/g)].map((m) => m[1]).sort();
  assert.deepEqual(used, keys.slice().sort(), 'cada pestaña del catálogo debe usar lp_default_tabs()');
  assert.doesNotMatch(ai, /'default' => (true|false), 'es' => '(Reloj|Calculadora)'/);
});
