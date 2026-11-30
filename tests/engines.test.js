'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../app/js/calc-engine.js');
const K = require('../app/js/clock-engine.js');
const P = require('../app/js/planner-engine.js');

test('calculadora: precedencia, potencias y división por cero', () => {
  assert.deepEqual(C.evaluate('2+3*4'), { ok: true, value: 14 });
  assert.deepEqual(C.evaluate('2^10'), { ok: true, value: 1024 });
  assert.equal(C.evaluate('1/0').ok, false);
});

test('calculadora: no ejecuta código', () => {
  assert.equal(C.evaluate('process.exit()').ok, false);
  assert.equal(C.evaluate('alert(1)').ok, false);
});

test('reloj: parseTime', () => {
  assert.deepEqual(K.parseTime('7:05'), { h: 7, m: 5 });
  assert.equal(K.parseTime('25:00'), null);
});

test('planificador: fechas', () => {
  assert.equal(P.addDays('2026-11-29', 2), '2026-12-01');
  assert.equal(P.mondayOf('2026-11-29'), '2026-11-23');
});
