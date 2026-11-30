'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../app/js/ai-md.js');

test('el HTML del modelo se escapa', () => {
  const html = M.render('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
});

test('los enlaces javascript: no se convierten en enlaces', () => {
  assert.doesNotMatch(M.render('[x](javascript:alert(1))'), /<a /);
  assert.match(M.render('[ok](https://x.com)'), /<a href="https:\/\/x\.com\/"/);
});

test('las tablas usan clases de alineación y nunca style="" (la CSP no lo admite)', () => {
  const html = M.render('| a | b | c |\n|:---|:---:|---:|\n| 1 | 2 | 3 |\n');
  assert.match(html, /class="ai-ta-left"/);
  assert.match(html, /class="ai-ta-center"/);
  assert.match(html, /class="ai-ta-right"/);
  assert.doesNotMatch(html, /style=/);
});
