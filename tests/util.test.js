'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../app/js/util.js');

test('escapeHtml escapa los caracteres peligrosos', () => {
  assert.equal(U.escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(U.escapeHtml(null), '');
});

test('safeHttpUrl solo admite http(s)', () => {
  assert.equal(U.safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(U.safeHttpUrl('data:text/html,<b>'), null);
  assert.equal(U.safeHttpUrl('https://a.com/x'), 'https://a.com/x');
});

test('tabEnabled: lo guardado manda y lo demás usa el valor por defecto', () => {
  assert.equal(U.tabEnabled({}, 'home'), true);
  assert.equal(U.tabEnabled({ home: false }, 'home'), true, 'Inicio no se puede desactivar');
  assert.equal(U.tabEnabled({}, 'clock'), true);
  assert.equal(U.tabEnabled({}, 'calculator'), false);
  assert.equal(U.tabEnabled({ calculator: true }, 'calculator'), true);
  assert.equal(U.tabEnabled({ clock: false }, 'clock'), false);
  assert.equal(U.tabEnabled(null, 'stats'), false);
});

test('findDuplicates devuelve cada repetido una vez', () => {
  assert.deepEqual(U.findDuplicates(['a', 'b', 'a', 'a', 'c', 'b']).sort(), ['a', 'b']);
});
