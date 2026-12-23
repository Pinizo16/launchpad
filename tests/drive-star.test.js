'use strict';
// Regresión de «Destacar» en Mis archivos: carga el drive.js real con un DOM mínimo simulado.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function setup(postImpl) {
  const els = {};
  const el = () => ({ hidden: false, textContent: '', innerHTML: '', value: '', style: {}, classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], appendChild() {}, addEventListener() {} });
  const document = { getElementById: (id) => els[id] || null, querySelector: () => null, querySelectorAll: () => [], createElement: el, addEventListener() {}, body: el() };
  const window = { document, LPBusy: { on() {}, filesTargets: () => [] }, addEventListener() {} };
  const sandbox = { window, document, console, setTimeout, clearTimeout, Date, Promise, Set, Map, Array, Object, JSON, Math, String, Number, RegExp, Error };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app/js/drive.js'), 'utf8'), sandbox, { filename: 'drive.js' });
  const toasts = [];
  const posts = [];
  const state = { driveFiles: [], selectedFiles: new Set(), driveCache: {}, config: {} };
  const ctx = {
    FOLDER_ICONS: [], L: {}, appLang: () => 'es', escapeAttr: String, escapeHtml: String, formatDate: String, formatSize: String,
    state, t: (k, ...a) => k + (a.length ? ':' + a.join('/') : ''), toast: (m, kind) => toasts.push([m, kind || 'ok']),
    api: { post: async (p, b) => { posts.push([p, b]); return postImpl(p, b); } },
  };
  const m = window.LPDriveFactory(ctx);
  return { m, state, toasts, posts };
}
const file = (id, starred) => ({ id, name: id, type: id.startsWith('d') ? 'folder' : 'file', mime: 'text/plain', starred: !!starred });
const okAll = async (p, b) => ({ results: b.ids.map((id) => ({ id, ok: true, code: 200 })) });

test('destaca carpetas y archivos y deja la estrella puesta si la API responde ok', async () => {
  const { m, state, toasts, posts } = setup(okAll);
  state.driveFiles = [file('dir1'), file('f1'), file('f2', true)];
  await m.setStarred(['dir1', 'f1'], true);
  assert.deepStrictEqual(state.driveFiles.map((f) => f.starred), [true, true, true]);
  assert.strictEqual(posts.length, 1);
  assert.strictEqual(JSON.stringify(posts[0]), JSON.stringify(['drive/star', { ids: ['dir1', 'f1'], starred: true }])); // JSON: los objetos del vm son de otro realm
  assert.match(toasts[0][0], /files\.starAddedN/);
});

test('es optimista: la estrella ya está puesta mientras la petición sigue en curso', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const { m, state } = setup(async (p, b) => { await gate; return okAll(p, b); });
  state.driveFiles = [file('f1')];
  const pending = m.setStarred(['f1'], true);
  assert.strictEqual(state.driveFiles[0].starred, true);
  release(); await pending;
  assert.strictEqual(state.driveFiles[0].starred, true);
});

test('si la API falla se revierte todo y se avisa', async () => {
  const { m, state, toasts } = setup(async () => { throw new Error('boom'); });
  state.driveFiles = [file('f1'), file('f2')];
  await m.setStarred(['f1', 'f2'], true);
  assert.deepStrictEqual(state.driveFiles.map((f) => f.starred), [false, false]);
  assert.deepStrictEqual(toasts[0], ['boom', 'error']);
});

test('fallo parcial: solo se revierten los elementos que fallaron', async () => {
  const { m, state, toasts } = setup(async (p, b) => ({ results: b.ids.map((id) => ({ id, ok: id !== 'f2', code: id === 'f2' ? 404 : 200 })) }));
  state.driveFiles = [file('f1'), file('f2'), file('f3')];
  await m.setStarred(['f1', 'f2', 'f3'], true);
  assert.deepStrictEqual(state.driveFiles.map((f) => f.starred), [true, false, true]);
  assert.strictEqual(toasts[0][1], 'error');
  assert.match(toasts[0][0], /files\.starPartial:1\/3/);
});

test('un id ausente de results cuenta como fallo y se revierte', async () => {
  const { m, state } = setup(async () => ({ results: [] }));
  state.driveFiles = [file('f1')];
  await m.setStarred(['f1'], true);
  assert.strictEqual(state.driveFiles[0].starred, false);
});

test('quitar de destacados funciona y no repite lo que ya está en ese estado', async () => {
  const { m, state, posts } = setup(okAll);
  state.driveFiles = [file('f1', true), file('f2')];
  await m.setStarred(['f1', 'f2'], false);
  assert.strictEqual(JSON.stringify(posts[0][1]), JSON.stringify({ ids: ['f1'], starred: false })); // f2 ya no estaba destacado
  assert.deepStrictEqual(state.driveFiles.map((f) => f.starred), [false, false]);
  await m.setStarred(['f1'], false); // sin cambios: ninguna petición más
  assert.strictEqual(posts.length, 1);
});

test('con más de 100 elementos envía lotes de 100', async () => {
  const { m, state, posts } = setup(okAll);
  state.driveFiles = Array.from({ length: 230 }, (_, i) => file('f' + i));
  await m.setStarred(state.driveFiles.map((f) => f.id), true);
  assert.deepStrictEqual(posts.map((p) => p[1].ids.length), [100, 100, 30]);
  assert.ok(state.driveFiles.every((f) => f.starred));
});

test('tras un error de red no se insiste con los lotes siguientes y todo se revierte', async () => {
  const { m, state, posts } = setup(async () => { throw new Error('429'); });
  state.driveFiles = Array.from({ length: 150 }, (_, i) => file('f' + i));
  await m.setStarred(state.driveFiles.map((f) => f.id), true);
  assert.strictEqual(posts.length, 1);
  assert.ok(state.driveFiles.every((f) => !f.starred));
});

test('dos clics rápidos sobre el mismo elemento no lanzan dos peticiones', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const { m, state, posts } = setup(async (p, b) => { await gate; return okAll(p, b); });
  state.driveFiles = [file('f1')];
  const a = m.setStarred(['f1'], true);
  const b = m.setStarred(['f1'], false); // llega mientras el primero sigue en vuelo
  release(); await Promise.all([a, b]);
  assert.strictEqual(posts.length, 1);
  assert.strictEqual(state.driveFiles[0].starred, true);
});
