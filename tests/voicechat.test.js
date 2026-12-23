'use strict';
// ai-voicechat.js: envolvente de voz, texto legible y diagnóstico (sin DOM real).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(win = {}) {
  const window = Object.assign({}, win);
  const sb = { window, document: { querySelector: () => null, addEventListener() {} }, localStorage: undefined, performance: { now: () => 0 }, console, Math, Date, Promise, Object, String, Number, RegExp, Array, Set, Map, JSON, Error };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app/js/ai-voicechat.js'), 'utf8'), sb);
  return window.LPVoiceChat;
}

test('speechEnvelope: siempre en 0..1 y un impulso (palabra/frase) sube el nivel', () => {
  const { speechEnvelope } = load()._t;
  for (let now = 0; now < 20000; now += 37) {
    for (const lastB of [now - 100, now - 5000]) for (const imp of [0, 0.5, 1]) {
      const v = speechEnvelope(now, lastB, imp);
      assert.ok(v >= 0 && v <= 1, `fuera de rango: ${v}`);
    }
  }
  assert.ok(speechEnvelope(1000, 950, 1) > speechEnvelope(1000, 950, 0));
});

test('speechEnvelope: sin eventos boundary recientes usa la envolvente simulada, que se mueve', () => {
  const { speechEnvelope } = load()._t;
  const vals = new Set();
  for (let now = 10000; now < 12000; now += 50) vals.add(speechEnvelope(now, 0, 0).toFixed(2));
  assert.ok(vals.size > 8, 'la simulada debe variar para que la esfera lata');
});

test('speakable: quita código, tablas, enlaces, LaTeX y marcas de Markdown', () => {
  const { speakable } = load()._t;
  const out = speakable('# Título\nTexto **negrita** y [un enlace](https://x.com) más https://y.com.\n```js\nconsole.log(1)\n```\n| a | b |\n- item\n$$x^2$$ fin');
  assert.ok(!/console|https|\*\*|\||\$|#/.test(out), out);
  assert.match(out, /Título/); assert.match(out, /negrita/); assert.match(out, /un enlace/); assert.match(out, /item/); assert.match(out, /fin/);
});

test('diagnose: explica cada causa por la que no aparece el botón', () => {
  const d1 = load({ isSecureContext: false }).diagnose();
  assert.ok(d1.motivos.some((m) => /contexto seguro/.test(m)));
  assert.ok(d1.motivos.some((m) => /SpeechRecognition/.test(m)));
  assert.ok(d1.motivos.some((m) => /speechSynthesis/.test(m)));
  const ok = load({ isSecureContext: true, SpeechRecognition: function () {}, speechSynthesis: {} }).diagnose();
  assert.strictEqual(ok.contextoSeguro, true); assert.strictEqual(ok.speechRecognition, true); assert.strictEqual(ok.speechSynthesis, true);
  assert.ok(!ok.motivos.some((m) => /contexto seguro|SpeechRecognition|speechSynthesis/.test(m)));
  const off = load({ isSecureContext: true, SpeechRecognition: function () {}, speechSynthesis: {}, LPAIExt: { prefs: () => ({ voice: false }) } }).diagnose();
  assert.ok(off.motivos.some((m) => /Extras/.test(m)));
});

test('supported(): exige SpeechRecognition y speechSynthesis', () => {
  assert.strictEqual(load({}).supported(), false);
  assert.strictEqual(load({ SpeechRecognition: function () {} }).supported(), false);
  assert.strictEqual(load({ SpeechRecognition: function () {}, speechSynthesis: {} }).supported(), true);
});

test('spokenNumbers (es): enteros con miles y enteros largos pasan a palabras; lo demás no se toca', () => {
  const { spokenNumbers } = load()._t;
  const es = (t) => spokenNumbers(t, 'es');
  assert.strictEqual(es('Hay 250.000 especies'), 'Hay doscientos cincuenta mil especies');
  assert.strictEqual(es('1.000'), 'mil'); assert.strictEqual(es('21.000'), 'veintiún mil'); assert.strictEqual(es('101.000'), 'ciento un mil');
  assert.strictEqual(es('100.000'), 'cien mil'); assert.strictEqual(es('16.000'), 'dieciséis mil');
  assert.strictEqual(es('1.000.000'), 'un millón'); assert.strictEqual(es('2.500.000'), 'dos millones quinientos mil');
  assert.strictEqual(es('31.000.000'), 'treinta y un millones'); assert.strictEqual(es('1.200.300'), 'un millón doscientos mil trescientos');
  assert.strictEqual(es('1.000.000.000'), 'mil millones');
  assert.strictEqual(es('250000 especies'), 'doscientos cincuenta mil especies');
  for (const keep of ['3,5 %', '19/11', 'v1.2.3', 'en 2024', '1.5', '12.345,67 euros', '3,14', '1234', 'a las 14:30', 'ID-250000X']) assert.strictEqual(es(keep), keep, keep);
});

test('spokenNumbers (en)', () => {
  const { spokenNumbers } = load()._t;
  assert.strictEqual(spokenNumbers('250,000 species', 'en'), 'two hundred and fifty thousand species');
  assert.strictEqual(spokenNumbers('1,234', 'en'), 'one thousand two hundred and thirty-four');
  assert.strictEqual(spokenNumbers('1,000,000', 'en'), 'one million');
  for (const keep of ['3.5', '12,345.67', 'in 2024', 'v1.2.3']) assert.strictEqual(spokenNumbers(keep, 'en'), keep, keep);
});

test('isEcho: la propia voz de la IA no cuenta como interrupción', () => {
  const { isEcho } = load()._t;
  const spoken = 'Hay doscientos cincuenta mil especies en el mar';
  assert.strictEqual(isEcho('doscientos cincuenta mil especies', spoken), true);
  assert.strictEqual(isEcho('Hay doscientas cincuenta mil', spoken), true, 'tolera fallos de reconocimiento');
  assert.strictEqual(isEcho('espera otra pregunta', spoken), false);
  assert.strictEqual(isEcho('para, cuéntame del sol', spoken), false);
  assert.strictEqual(isEcho('', spoken), true);
  assert.strictEqual(isEcho('hola', ''), false);
});

test('harvest: dice el estado al pedir la herramienta y la respuesta frase a frase, sin repetir', () => {
  const { harvest } = load()._t;
  const hv = { said: {}, cLen: 0 };
  let am = { steps: [{ status: 'Déjame comprobarlo un momento.', pendingTool: true, tools: [] }], content: '' };
  assert.deepStrictEqual(Array.from(harvest(am, hv, false)), ['Déjame comprobarlo un momento.']);
  assert.deepStrictEqual(Array.from(harvest(am, hv, false)), [], 'el estado se dice una sola vez');
  am = { steps: [{ status: 'Déjame comprobarlo un momento.', tools: [{}] }, { tools: [] }], content: 'El vuelo será el sábado. Aún falta la aprob' };
  assert.deepStrictEqual(Array.from(harvest(am, hv, false)), ['El vuelo será el sábado.'], 'la frase incompleta espera');
  am.content += 'ación de la FAA, y que el día sea bueno. ¿Quieres saber';
  assert.deepStrictEqual(Array.from(harvest(am, hv, false)), ['Aún falta la aprobación de la FAA, y que el día sea bueno.']);
  am.content += ' algo más?';
  assert.deepStrictEqual(Array.from(harvest(am, hv, true)), ['¿Quieres saber algo más?'], 'final: vuelca lo que quede');
  assert.deepStrictEqual(Array.from(harvest(am, hv, true)), []);
});

test('harvest: no dice el estado de la ronda de respuesta, ni decimales cortados, ni código abierto', () => {
  const { harvest } = load()._t;
  let hv = { said: {}, cLen: 0 };
  assert.deepStrictEqual(Array.from(harvest({ steps: [{ status: 'Redactando…', tools: [], answerAt: 1 }], content: '' }, hv, false)), []);
  hv = { said: {}, cLen: 0 };
  assert.deepStrictEqual(Array.from(harvest({ steps: [], content: 'Mide 3.5 metros de largo. Y pesa' }, hv, false)), ['Mide 3.5 metros de largo.']);
  hv = { said: {}, cLen: 0 };
  assert.deepStrictEqual(Array.from(harvest({ steps: [], content: 'Mira este código. ```js\nconsole.log(1);\nfoo();' }, hv, false)), ['Mira este código.'], 'no habla el bloque sin cerrar');
  hv = { said: {}, cLen: 0 };
  const long = 'palabra '.repeat(60);
  const out = Array.from(harvest({ steps: [], content: long }, hv, false));
  assert.ok(out.length === 1 && out[0].length <= 210, 'una frase larguísima sin punto se corta en un espacio');
  // el contenido se reinicia entre solicitudes
  hv = { said: {}, cLen: 0 };
  harvest({ steps: [], content: 'Primera frase. Segunda frase. ' }, hv, false);
  assert.deepStrictEqual(Array.from(harvest({ steps: [], content: 'Nueva ronda. ' }, hv, false)), ['Nueva ronda.']);
});
