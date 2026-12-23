'use strict';
// app/js/vw-parse-data.js: texto y datos. Fixtures reales en tests/fixtures/data (correo con la librería email de Python,
// subtítulos convertidos con ffmpeg, RTF con pandoc).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../app/js/vw-parse-data.js');

const FX = path.join(__dirname, 'fixtures', 'data');
const txt = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const J = (x) => JSON.parse(JSON.stringify(x)); // los objetos del módulo son del mismo realm, pero así se comparan sin prototipos

test('CSV: comillas, separadores dentro de comillas, saltos de línea en celdas y detección de delimitador', () => {
  const r = P.csv.parse(txt('sample.csv'));
  assert.deepStrictEqual(r.rows, [['nombre', 'edad', 'nota'], ['Pérez, Ana', '31', 'dijo "hola"\ny adiós'], ['Luis', '28', '']]);
  assert.strictEqual(r.truncated, false);
  assert.strictEqual(P.csv.detect('a;b;c\n1;2;3'), ';'); assert.strictEqual(P.csv.detect('a\tb\tc'), '\t'); assert.strictEqual(P.csv.detect('a|b|c'), '|');
  assert.strictEqual(P.csv.detect('"a,b";c;d'), ';', 'las comas entre comillas no cuentan');
  assert.deepStrictEqual(P.csv.parse('a,b\r\n1,2\r\n').rows, [['a', 'b'], ['1', '2']], 'CRLF');
  assert.deepStrictEqual(P.csv.parse('\uFEFFx,y\n').rows, [['x', 'y']], 'BOM');
  assert.deepStrictEqual(P.csv.parse('a,b\n1,2').rows, [['a', 'b'], ['1', '2']], 'sin salto final');
  const big = P.csv.parse('a,b\n' + '1,2\n'.repeat(10000), { maxRows: 100 });
  assert.strictEqual(big.rows.length, 100); assert.strictEqual(big.truncated, true);
});

test('INI, properties y env', () => {
  const ini = P.ini.parse(txt('sample.ini'));
  assert.deepStrictEqual(J(ini.sections.map((s) => s.name)), ['', 'server', 'empty']);
  assert.deepStrictEqual(J(ini.sections[0].entries), [{ key: 'root', value: '1' }]);
  assert.deepStrictEqual(J(ini.sections[1].entries), [{ key: 'host', value: 'example.com' }, { key: 'port', value: '8080' }, { key: 'name', value: 'Mi App' }]);
  const pr = P.ini.parse(txt('sample.properties')).sections[0].entries;
  assert.deepStrictEqual(J(pr), [{ key: 'clave.uno', value: 'valor uno' }, { key: 'clave.dos', value: 'valor dos' }, { key: 'larga', value: 'aaa bbb' }]);
  const env = P.ini.parse(txt('sample.env')).sections[0].entries;
  assert.deepStrictEqual(J(env), [{ key: 'A', value: '1' }, { key: 'B', value: 'dos palabras' }, { key: 'C', value: '' }]);
});

test('iCalendar: eventos (ordenados), todo-día, escapes, líneas plegadas y tareas', () => {
  const c = P.ics.parse(txt('cal.ics'));
  assert.strictEqual(c.name, 'Agenda, de prueba');
  assert.strictEqual(c.events.length, 2);
  assert.strictEqual(c.events[0].summary, 'Día entero'); assert.strictEqual(c.events[0].start.allDay, true); assert.strictEqual(c.events[0].start.text, '2026-12-01');
  const e = c.events[1];
  assert.strictEqual(e.summary, 'Cena de Nochebuena; familia'); assert.strictEqual(e.location, 'Casa de la abuela');
  assert.strictEqual(e.description, 'Llevar el turrón\nY el postre largo largo largo largo largo largo largo largo');
  assert.strictEqual(e.start.text, '2026-12-24 20:00 UTC'); assert.strictEqual(e.end.iso, '2026-12-24T22:00:00Z'); assert.strictEqual(e.rrule, 'FREQ=YEARLY');
  assert.strictEqual(c.todos.length, 1); assert.strictEqual(c.todos[0].summary, 'Comprar regalos'); assert.strictEqual(c.todos[0].end.text, '2026-12-23 10:00');
});

test('vCard 3.0 y 2.1', () => {
  const c = P.vcf.parse(txt('contacts.vcf'));
  assert.strictEqual(c.length, 2);
  assert.strictEqual(c[0].name, 'María García López'); assert.strictEqual(c[0].org, 'Acme, S.L. · Ventas'); assert.strictEqual(c[0].title, 'Directora');
  assert.deepStrictEqual(J(c[0].tel), [{ type: 'cell', value: '+34 600 111 222' }, { type: 'work,voice', value: '+34 910 000 000' }]);
  assert.strictEqual(c[0].email[0].value, 'maria@acme.test'); assert.strictEqual(c[0].adr[0].value, 'Calle Mayor 1, Madrid, 28001, España'); assert.strictEqual(c[0].note, 'Nota con\nsalto');
  assert.strictEqual(c[1].name, 'John Smith'.replace('John Smith', 'John Smith')); assert.strictEqual(c[1].tel[0].type, 'cell'); assert.strictEqual(c[1].email[0].value, 'john@x.test');
});

test('EML multipart: cabeceras codificadas, alternativa texto/HTML y adjuntos', () => {
  const m = P.eml.parse(txt('mail_multipart.eml'));
  assert.strictEqual(m.subject, 'Reunión de seguimiento — año 2026 ñandú');
  assert.strictEqual(m.from, 'Ana Pérez <ana@example.com>'); assert.match(m.to, /Luis <luis@example.com>, otro@example.com/); assert.strictEqual(m.cc, 'copia@example.com');
  assert.strictEqual(m.text.trim(), 'Hola Luis,\nNos vemos mañana a las 10:00. Café incluido ☕');
  assert.match(m.html, /<p>Hola <b>Luis<\/b>,<\/p>/);
  assert.strictEqual(m.attachments.length, 1); assert.strictEqual(m.attachments[0].name, 'informe final.pdf'); assert.strictEqual(m.attachments[0].type, 'application/octet-stream', 'el tipo que declara la cabecera');
  assert.strictEqual(m.attachments[0].size, Buffer.from('%PDF-1.4 fake pdf contenido'.repeat(20)).length, 'tamaño del adjunto (descontando la codificación base64)');
});

test('EML latin-1 con quoted-printable y asunto RFC 2047', () => {
  const m = P.eml.parse(txt('mail_latin1.eml'));
  assert.strictEqual(m.subject, 'Café con leche');
  assert.match(m.text, /Línea con acentos: canción, niño, ü\./);
  assert.strictEqual(P.eml.mimeWords('=?UTF-8?B?w7FhbmTDug==?= resto'), 'ñandú resto');
  assert.strictEqual(P.eml.mimeWords('=?utf-8?Q?a?= =?utf-8?Q?b?='), 'ab', 'palabras adyacentes se unen sin espacio');
});

test('mbox: separa mensajes y no confunde «From aquí» del cuerpo con un separador', () => {
  const ms = P.mbox.parse(txt('mails.mbox'));
  assert.strictEqual(ms.length, 3);
  assert.deepStrictEqual(ms.map((m) => m.subject), ['Mensaje 0 ñ', 'Mensaje 1 ñ', 'Mensaje 2 ñ']);
  assert.match(ms[1].text, /Cuerpo del mensaje 1[\s\S]*From aquí no es separador[\s\S]*Fin/);
  assert.strictEqual(P.mbox.parse(txt('mails.mbox'), 2).length, 2);
});

test('subtítulos: SRT, WebVTT (marcas cortas de ffmpeg) y ASS dan las mismas pistas', () => {
  const want = [[1, 3.5, 'Hola mundo'], [4, 6, 'Segunda línea\ncon salto'], [3723.25, 3725, '¡Fin!']];
  for (const f of ['t.srt', 't.vtt', 't.ass']) {
    const c = P.subs.parse(f.split('.')[1], txt(f));
    assert.strictEqual(c.length, 3, f);
    c.forEach((x, i) => { assert.ok(Math.abs(x.start - want[i][0]) < 0.011 && Math.abs(x.end - want[i][1]) < 0.011, `${f} #${i}: ${x.start}-${x.end}`); assert.strictEqual(x.text, want[i][2], `${f} #${i}`); });
  }
  assert.strictEqual(P.subs.clock(3723.25), '01:02:03.250');
  assert.deepStrictEqual(P.subs.parse('vtt', 'WEBVTT\n\nNOTE comentario\n\n1\n00:00:01.000 --> 00:00:02.000 align:start\nHola\n'), [{ start: 1, end: 2, text: 'Hola' }]);
});

test('listas de reproducción: m3u (EXTINF), pls y cue', () => {
  const m = P.playlist.parse('m3u', txt('list.m3u'));
  assert.deepStrictEqual(J(m), [{ path: 'musica/a.mp3', title: 'Artista - Canción', duration: 123 }, { path: 'http://radio.test/stream', title: 'Radio', duration: -1 }, { path: 'sin_info.ogg', title: '', duration: null }]);
  assert.deepStrictEqual(J(P.playlist.parse('pls', txt('list.pls'))), [{ path: 'a.mp3', title: 'Uno', duration: 100 }, { path: 'b.mp3', title: 'Dos', duration: -1 }]);
  const c = P.playlist.parse('cue', txt('disc.cue'));
  assert.strictEqual(c.length, 2); assert.strictEqual(c[1].title, 'Segunda'); assert.strictEqual(c[1].performer, 'Invitado'); assert.strictEqual(c[1].start, '03:25:40'); assert.strictEqual(c[0].path, 'disc.wav');
});

test('RTF (generado por pandoc) → texto', () => {
  const t = P.rtf.toText(txt('doc.rtf'));
  for (const s of ['Título', 'Hola mundo con negrita y acentos: canción, ñ, €.', 'uno', 'dos', 'Segundo párrafo.']) assert.ok(t.includes(s), s + '\n--\n' + t);
  assert.doesNotMatch(t, /\\[a-z]+|\{|\}|Times New Roman|colortbl/i);
  assert.strictEqual(P.rtf.toText('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hola\\par Mundo \\u233?\\u8364?}'), 'Hola\n Mundo é€'.replace('\n ', '\n'));
  assert.strictEqual(P.rtf.toText('{\\rtf1 caf\\\'e9 \\{x\\}}'), 'café {x}');
});

test('Jupyter: celdas, salidas (texto, imagen, error) y lenguaje', () => {
  const n = P.ipynb.parse(txt('nb.ipynb'));
  assert.strictEqual(n.language, 'python'); assert.strictEqual(n.cells.length, 2);
  assert.strictEqual(n.cells[0].type, 'markdown'); assert.strictEqual(n.cells[0].source, '# Hola');
  assert.strictEqual(n.cells[1].source, 'print(1)\nx=2'); assert.strictEqual(n.cells[1].count, 1);
  assert.deepStrictEqual(J(n.cells[1].outputs.map((o) => o.kind)), ['text', 'image', 'error']);
  assert.strictEqual(n.cells[1].outputs[0].text, '1\n'); assert.strictEqual(n.cells[1].outputs[1].mime, 'image/png');
  assert.match(n.cells[1].outputs[2].text, /^ValueError: mal\nTraceback$/, 'sin códigos de color ANSI');
  assert.throws(() => P.ipynb.parse('no json'));
});

test('hexadecimal: filas, ASCII imprimible y relleno de la última fila', () => {
  const b = new Uint8Array([0x48, 0x69, 0x00, 0xff, 0x7f, 0x41]);
  const r = P.hex.rows(b, 0, 6, 4);
  assert.strictEqual(r.length, 2);
  assert.deepStrictEqual(J(r[0]), { offset: 0, hex: ['48', '69', '00', 'ff'], ascii: 'Hi..' });
  assert.deepStrictEqual(J(r[1]), { offset: 4, hex: ['7f', '41', '  ', '  '], ascii: '.A  ' });
  assert.strictEqual(P.hex.rows(b, 2, 2, 16).length, 1);
});
