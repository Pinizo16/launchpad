'use strict';
// Catálogo de iconos de carpeta (app/js/folder-icons.js + app/i18n/foldericons.*.json).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', 'app');
const win = {};
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/folder-icons.js'), 'utf8'), vm.createContext({ window: win }));
const M = win.LPFolderIcons;
const es = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/foldericons.es.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/foldericons.en.json'), 'utf8'));

test('el catálogo es amplio, con categorías y nombres válidos para el saneador del backend', () => {
  const cats = Object.keys(M.CATS);
  assert.ok(cats.length >= 15, `categorías: ${cats.length}`);
  const all = new Set();
  for (const c of cats) {
    assert.ok(M.CATS[c].length >= 10, `${c} es muy corta`);
    assert.strictEqual(new Set(M.CATS[c]).size, M.CATS[c].length, `repetidos en ${c}`);
    for (const n of M.CATS[c]) {
      // clean.rs admite [a-z0-9_] ≤ 40; con «__rrggbb» (8) quedan 32 para el nombre
      assert.match(n, /^[a-z0-9_]{1,32}$/, n);
      all.add(n);
    }
  }
  assert.ok(all.size >= 300, `iconos distintos: ${all.size}`);
  // los temas pedidos en el enunciado
  const need = ['work', 'study', 'projects', 'music', 'photos', 'video', 'finance', 'travel', 'code', 'games', 'health'];
  for (const k of need) assert.ok(cats.includes(k), 'falta la categoría ' + k);
});

test('textos es/en completos y con las mismas claves', () => {
  assert.deepStrictEqual(Object.keys(es).sort(), Object.keys(en).sort());
  for (const c of Object.keys(M.CATS)) {
    for (const k of ['fi.cat.' + c, 'fi.catkw.' + c]) assert.ok(es[k] && en[k], 'falta ' + k);
    for (const n of M.CATS[c]) assert.ok(es['fi.i.' + n] && en['fi.i.' + n], 'falta etiqueta de ' + n);
  }
  for (const k of ['fi.search', 'fi.categories', 'fi.all', 'fi.count', 'fi.none']) assert.ok(es[k] && en[k], k);
});

test('búsqueda: ignora mayúsculas y acentos y exige todas las palabras', () => {
  const { norm, matches } = M._t;
  assert.strictEqual(norm('Música'), 'musica');
  const hay = norm('music note Música canciones');
  assert.ok(matches('MUSICA', hay)); assert.ok(matches('musica canciones', hay)); assert.ok(matches('', hay));
  assert.ok(!matches('musica fotos', hay)); assert.ok(!matches('zzz', hay));
});
