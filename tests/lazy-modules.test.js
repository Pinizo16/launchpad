'use strict';
// Contrato entre app.js y los módulos bajo demanda (drive.js, settings.js):
// lo que la fábrica recibe debe existir en app.js y lo que devuelve debe tener su stub.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '../app/js');
const app = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');

for (const [file, factory] of [['drive.js', 'LPDriveFactory'], ['settings.js', 'LPSettingsFactory']]) {
  const src = fs.readFileSync(path.join(dir, file), 'utf8');

  test(`${file}: expone window.${factory} y es una función`, () => {
    const win = {};
    new Function('window', src)(win);
    assert.equal(typeof win[factory], 'function');
  });

  test(`${file}: todo lo que devuelve tiene un stub en app.js`, () => {
    const ret = src.match(/return \{ ([^}]+) \};\s*\};\s*\}\)\(\);\s*$/);
    assert.ok(ret, 'no se encontró el return de la fábrica');
    for (const name of ret[1].split(',').map((s) => s.trim())) {
      assert.match(app, new RegExp(`function ${name}\\(\\.\\.\\.a\\)`), `falta el stub de ${name} en app.js`);
    }
  });

  test(`${file}: lo que la fábrica recibe lo aporta app.js`, () => {
    const dest = src.match(/const \{ ([^}]+) \} = ctx;/);
    assert.ok(dest, 'no se encontró la desestructuración de ctx');
    const names = dest[1].split(',').map((s) => s.trim());
    const call = app.match(new RegExp(`window\\.${factory}\\(\\{ ([^}]+) \\}\\)`));
    assert.ok(call, `app.js no llama a ${factory}`);
    const given = call[1].split(',').map((s) => s.trim());
    assert.deepEqual(names.slice().sort(), given.slice().sort());
  });
}

test('app.js no debe volver a contener el código movido', () => {
  assert.doesNotMatch(app, /function openInAppPreview\(/);
  assert.doesNotMatch(app, /function loadDriveFolder\(folderId/);
  assert.doesNotMatch(app, /function openSettings\(tab/);
});
