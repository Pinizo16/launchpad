'use strict';
// ai-protocol.js en modo conversación por voz: el prompt enseña a escribir como se dice y el <status> puede ser una frase hablada.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../app/js/ai-protocol.js'); // UMD: sin DOM

test('buildSystem con voz añade las reglas de habla (números en palabras, sin Markdown, estado hablado)', () => {
  const v = P.buildSystem('', { voice: true, now: new Date('2026-12-18T10:00:00Z') });
  assert.match(v, /VOICE CONVERSATION MODE/);
  assert.match(v, /doscientas cincuenta mil/, 'el ejemplo del enunciado');
  assert.match(v, /NO Markdown/);
  assert.match(v, /<status>/, 'y cómo usar el estado con herramientas');
  assert.match(v, /READ ALOUD/);
  const plain = P.buildSystem('', { voice: true, plain: true, now: new Date() });
  assert.match(plain, /VOICE CONVERSATION MODE/);
  assert.doesNotMatch(plain, /<status>/, 'sin herramientas no se habla de <status>');
});

test('sin voz el prompt no cambia', () => {
  const a = P.buildSystem('', { now: new Date('2026-12-18T10:00:00Z') });
  const b = P.buildSystem('', { voice: false, now: new Date('2026-12-18T10:00:00Z') });
  assert.strictEqual(a, b);
  assert.doesNotMatch(a, /VOICE CONVERSATION MODE/);
});

test('el <status> hablado cabe entero en voz (160) pero se recorta a 80 en el chat normal', () => {
  const raw = '<status>' + 'Ya tengo los datos, voy a comprobar una cosa con calma antes de contestarte '.repeat(2).trim() + '</status><tool name="web">{}</tool>';
  const long = P.parseRound(raw, { voice: true }).status, normal = P.parseRound(raw).status;
  assert.ok(long.length > 80 && long.length <= 160, String(long.length));
  assert.strictEqual(normal.length, 80);
  assert.match(P.parseRound('<status>Déjame comprobarlo un momento.</status><tool name="web">{}</tool>', { voice: true }).status, /^Déjame comprobarlo un momento\.$/);
});
