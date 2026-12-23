'use strict';
// Esfera del modo voz (app/js/ai-voice-orb.js): funciones puras y ciclo de vida con un canvas 2D simulado.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'app/js/ai-voice-orb.js'), 'utf8');

function load({ reduced = false, memory = 8 } = {}) {
  let now = 0, cbs = [], hidden = false;
  const calls = { arc: 0, clear: 0 };
  const listeners = {};
  const ctx = {
    setTransform() {}, clearRect() { calls.clear++; }, fillRect() {}, beginPath() {}, moveTo() {}, arc() { calls.arc++; }, fill() {},
    createRadialGradient() { return { addColorStop() {} }; }, set fillStyle(v) { this._f = v; },
  };
  let removed = false;
  const canvas = { style: {}, setAttribute() {}, getContext: () => ctx, remove() { removed = true; } };
  const container = { clientWidth: 900, clientHeight: 700, appendChild() {} };
  const mq = { matches: reduced, addEventListener(_, f) { mq.f = f; }, removeEventListener() {} };
  const win = { matchMedia: () => mq, devicePixelRatio: 3, addEventListener() {}, removeEventListener() {} }; // dpr 3 → se limita a 2
  const doc = {
    createElement: () => canvas,
    get hidden() { return hidden; },
    addEventListener(n, f) { listeners[n] = f; }, removeEventListener(n) { delete listeners[n]; },
  };
  const sb = {
    window: win, document: doc, navigator: { deviceMemory: memory }, performance: { now: () => now },
    getComputedStyle: () => ({ getPropertyValue: () => '#3d8bff' }),
    requestAnimationFrame: (f) => { cbs.push(f); return cbs.length; }, cancelAnimationFrame() { cbs = []; },
    setTimeout: (f) => setTimeout(f, 0), clearTimeout, console, Math, Float32Array, Uint8Array, Promise, Object, Number, String, Date,
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb);
  const step = (ms, frame = 16.667) => { const end = now + ms; while (now < end) { now += frame; const f = cbs; cbs = []; f.forEach((fn) => fn(now)); } };
  return {
    Orb: win.LPVoiceOrb, container, canvas, calls, step, mq,
    pending: () => cbs.length, setHidden(v) { hidden = v; if (listeners.visibilitychange) listeners.visibilitychange(); },
    removed: () => removed, listeners,
  };
}

test('ruido Perlin: determinista, acotado y continuo', () => {
  const { Orb } = load(); const n = Orb._t.noise3;
  assert.strictEqual(n(1.3, 2.7, 0.4), n(1.3, 2.7, 0.4));
  let min = 9, max = -9, maxStep = 0, prev = n(0, 0, 0);
  for (let i = 1; i <= 4000; i++) { const v = n(i * 0.013, i * 0.007, i * 0.011); min = Math.min(min, v); max = Math.max(max, v); maxStep = Math.max(maxStep, Math.abs(v - prev)); prev = v; }
  assert.ok(min >= -1.2 && max <= 1.2, `rango ${min}..${max}`);
  assert.ok(max - min > 0.8, 'debe variar de verdad');
  assert.ok(maxStep < 0.25, `salto brusco ${maxStep}`);
});

test('retícula de Fibonacci: vectores unitarios, repartidos y en espiral', () => {
  const { Orb } = load(); const a = Orb._t.fibSphere(1000);
  let sx = 0, sy = 0, sz = 0, north = 0;
  for (let i = 0; i < 1000; i++) {
    const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-5);
    sx += x; sy += y; sz += z; if (y > 0) north++;
    if (i) assert.ok(y < a[(i - 1) * 3 + 1], 'y decrece de polo a polo');
  }
  assert.ok(Math.hypot(sx, sy, sz) / 1000 < 0.01, 'sin sesgo hacia ningún lado');
  assert.strictEqual(north, 500);
});

test('parseColor entiende #rgb, #rrggbb y rgb(); cae al azul por defecto', () => {
  const { parseColor } = load().Orb._t;
  assert.strictEqual(parseColor('#3d8bff').join(), '61,139,255');
  assert.strictEqual(parseColor('#fff').join(), '255,255,255');
  assert.strictEqual(parseColor('rgb(10, 20, 300)').join(), '10,20,255');
  assert.strictEqual(parseColor('').join(), '61,139,255');
  assert.strictEqual(parseColor('azul').join(), '61,139,255');
});

test('estados: hablar es azul y más sólido que escuchar; pensar es blanco y más deformado', () => {
  const S = load().Orb._t.STATES;
  assert.strictEqual(S.speaking.blue, 1); assert.strictEqual(S.listening.blue, 1); assert.strictEqual(S.thinking.blue, 0);
  assert.ok(S.speaking.alpha > S.listening.alpha);
  assert.ok(S.listening.radius < S.thinking.radius, 'escuchando, esfera más pequeña y tranquila');
  assert.ok(S.thinking.amp > S.listening.amp && S.thinking.spin > S.listening.spin);
  assert.ok(S.speaking.lvlAmp > 0 && S.speaking.lvlRad > 0, 'al hablar reacciona al nivel');
  assert.deepStrictEqual(Object.keys(S).sort(), ['idle', 'listening', 'speaking', 'thinking']);
});

test('puntos: 2000–4000 de inicio y la degradación nunca baja de 900', () => {
  const { nextCount, initialCount, MIN_POINTS } = load().Orb._t;
  assert.ok(initialCount(1920, 1080, 8) >= 2000 && initialCount(1920, 1080, 8) <= 4000);
  assert.ok(initialCount(390, 800, 8) < initialCount(1920, 1080, 8), 'móvil: menos puntos');
  assert.strictEqual(nextCount(4000, 0.5), 4000);
  assert.strictEqual(nextCount(4000, 2), 3000);
  assert.strictEqual(nextCount(1000, 2), MIN_POINTS);
  assert.strictEqual(nextCount(MIN_POINTS, 5), MIN_POINTS);
});

test('mount pinta un punto por partícula y fotograma, con dpr limitado a 2', () => {
  const t = load(); const orb = t.Orb.mount(t.container);
  assert.strictEqual(t.canvas.width, 1800); // 900 × min(3, 2)
  t.calls.arc = 0; t.step(1); // un único fotograma
  assert.strictEqual(t.calls.arc, orb.points);
  assert.ok(orb.points >= 2000 && orb.points <= 4000);
  orb.destroy();
});

test('setState ignora estados desconocidos y refleja el nuevo', () => {
  const t = load(); const orb = t.Orb.mount(t.container);
  assert.strictEqual(orb.state, 'listening');
  orb.setState('thinking'); assert.strictEqual(orb.state, 'thinking');
  orb.setState('inventado'); assert.strictEqual(orb.state, 'thinking');
  orb.setState('speaking'); orb.setLevel(5); orb.setLevel(-3); orb.setLevel('x'); // no revienta
  t.step(200);
  orb.destroy();
});

test('pestaña oculta: se detiene por completo y al volver se reanuda', () => {
  const t = load(); const orb = t.Orb.mount(t.container);
  t.step(100); assert.ok(t.pending() > 0);
  t.setHidden(true);
  assert.strictEqual(t.pending(), 0, 'sin requestAnimationFrame pendiente');
  const arcs = t.calls.arc; t.step(500);
  assert.strictEqual(t.calls.arc, arcs, 'no pinta mientras está oculta');
  t.setHidden(false); t.step(50);
  assert.ok(t.calls.arc > arcs);
  orb.destroy();
});

test('destroy: quita el canvas, suelta los listeners y deja de animar', () => {
  const t = load(); const orb = t.Orb.mount(t.container);
  t.step(100);
  orb.destroy();
  assert.ok(t.removed());
  assert.strictEqual(Object.keys(t.listeners).length, 0);
  const arcs = t.calls.arc; t.step(300);
  assert.strictEqual(t.calls.arc, arcs);
  orb.destroy(); // idempotente
});

test('prefers-reduced-motion: casi estática (se duerme) pero el cambio de estado sigue notándose', () => {
  const t = load({ reduced: true }); const orb = t.Orb.mount(t.container);
  t.step(3000);
  assert.strictEqual(t.pending(), 0, 'sin animación continua: el bucle se duerme al asentarse');
  const before = t.calls.clear;
  orb.setState('speaking'); orb.setLevel(0.8);
  assert.ok(t.pending() > 0, 'cambiar de estado la despierta');
  t.step(3000);
  assert.ok(t.calls.clear > before, 'el cambio de color/escala se pinta');
  assert.strictEqual(t.pending(), 0, 'y vuelve a dormirse');
  orb.destroy();
});

test('degradación: con FPS bajos sostenidos reduce puntos; con FPS buenos no', () => {
  const good = load(); const og = good.Orb.mount(good.container); const n0 = og.points;
  good.step(3000, 16.667); assert.strictEqual(og.points, n0);
  const bad = load(); const ob = bad.Orb.mount(bad.container); const b0 = ob.points;
  bad.step(2500, 50); // 20 FPS
  assert.ok(ob.points < b0, `${ob.points} < ${b0}`);
  assert.ok(ob.points >= bad.Orb._t.MIN_POINTS);
  og.destroy(); ob.destroy();
});

test('dissolve resuelve (las partículas se deshacen) y es idempotente', async () => {
  const t = load(); const orb = t.Orb.mount(t.container);
  t.step(2000);
  const p = orb.dissolve(); assert.strictEqual(orb.dissolve(), p);
  let done = false; p.then(() => { done = true; });
  for (let i = 0; i < 200 && !done; i++) { t.step(100); await new Promise((r) => setImmediate(r)); }
  assert.ok(done);
  orb.destroy();
});

// Velocidad real de los puntos (px/s) en un estado, con el reloj simulado y la esfera ya asentada.
function speedOf(state, level) {
  const t = load(); t.container.clientWidth = 600; t.container.clientHeight = 500;
  const orb = t.Orb.mount(t.container);
  t.step(2500); orb.setState(state); t.step(3000);
  let sum = 0, cnt = 0;
  for (let k = 0; k < 20; k++) {
    if (level) orb.setLevel(level(k)); t.step(1);
    const a = orb._positions, ax = Float32Array.from(a.x), ay = Float32Array.from(a.y);
    t.step(33); if (level) orb.setLevel(level(k)); t.step(1); // 3 fotogramas = 50 ms
    const b = orb._positions;
    for (let i = 0; i < a.n; i += 11) { sum += Math.hypot(b.x[i] - ax[i], b.y[i] - ay[i]) / 0.05; cnt++; }
  }
  orb.destroy();
  return sum / cnt;
}

test('al hablar la esfera se mueve despacio (ondas lentas), más que al escuchar y mucho menos que al pensar', () => {
  const talk = speedOf('speaking', (k) => 0.55 + 0.35 * Math.sin(k * 0.9)); // pulsos de voz típicos
  const think = speedOf('thinking');
  const listen = speedOf('listening', () => 0.3);
  assert.ok(talk < 15, `hablando ${talk.toFixed(1)} px/s: demasiado rápido para verse bien (antes ≈ 70)`);
  assert.ok(talk < think, `hablando ${talk.toFixed(1)} < pensando ${think.toFixed(1)}`);
  assert.ok(talk >= listen * 0.8, 'debe seguir viéndose viva');
});
