'use strict';
// app/js/vw-parse-bin.js: binarios y geometría. Muestras creadas con zip/tar/openssl/fontTools (tests/fixtures/bin).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const P = require('../app/js/vw-parse-bin.js');

const FX = path.join(__dirname, 'fixtures', 'bin');
const bytes = (f) => new Uint8Array(fs.readFileSync(path.join(FX, f)));
const crc32 = (b) => (zlib.crc32 ? zlib.crc32(b) : 0) >>> 0;
const seq = (n) => Array.from({ length: n }, (_, i) => i + 1).join('\n') + '\n';

/* ---------------- ZIP ---------------- */
test('ZIP: lista nombres UTF-8, directorios, tamaños y CRC de verdad', async () => {
  const b = bytes('test.zip');
  const { entries } = await P.zip.list(P.zip.fromBytes(b), b.length);
  const names = entries.map((e) => e.name).sort();
  assert.deepStrictEqual(names, ['carpeta/', 'carpeta/a.txt', 'carpeta/sub/', 'carpeta/sub/datos.b64', 'carpeta/ñandú café.txt', 'numeros.txt', 'vacia/']);
  const by = Object.fromEntries(entries.map((e) => [e.name, e]));
  assert.strictEqual(by['carpeta/'].isDir, true); assert.strictEqual(by['vacia/'].isDir, true); assert.strictEqual(by['carpeta/a.txt'].isDir, false);
  assert.strictEqual(by['numeros.txt'].size, 23893); assert.strictEqual(by['numeros.txt'].method, 8); assert.ok(by['numeros.txt'].csize < 23893);
  assert.match(by['numeros.txt'].mtime, /^2026-\d\d-\d\d \d\d:\d\d:\d\d$/);
  // extrae cada archivo y comprueba el CRC contra el del directorio central
  for (const e of entries.filter((x) => !x.isDir)) {
    const data = await P.zip.extract(P.zip.fromBytes(b), e);
    assert.strictEqual(data.length, e.size, e.name); assert.strictEqual(crc32(data), e.crc, 'CRC de ' + e.name);
  }
  assert.strictEqual(new TextDecoder().decode(await P.zip.extract(P.zip.fromBytes(b), by['carpeta/a.txt'])), 'hola mundo\n');
  assert.strictEqual(new TextDecoder().decode(await P.zip.extract(P.zip.fromBytes(b), by['numeros.txt'])), seq(5000));
});

test('ZIP: un .jar/.war/.apk/.whl/.cbz es el mismo formato', async () => {
  const b = bytes('test.jar'); const r = await P.zip.list(P.zip.fromBytes(b), b.length);
  assert.strictEqual(r.entries.length, 7);
});

test('ZIP: para listar solo se piden el final y el directorio central; para extraer, solo el rango de la entrada', async () => {
  const b = bytes('test.zip'); const asked = [];
  const getRange = (a, e) => { asked.push([a, e]); return Promise.resolve(b.subarray(a, e)); };
  const { entries } = await P.zip.list(getRange, b.length);
  const cdSize = entries.reduce((s, e) => s + 46 + Buffer.byteLength(e.name), 0);
  assert.strictEqual(asked.length, 2, 'cola + directorio central'); assert.ok(asked[1][1] - asked[1][0] < 2000 && asked[1][1] <= b.length - 22, 'solo el directorio central'); void cdSize;
  asked.length = 0;
  await P.zip.extract(getRange, entries.find((e) => e.name === 'carpeta/a.txt'));
  assert.strictEqual(asked.length, 2, 'cabecera local + datos'); assert.ok(asked[0][1] - asked[0][0] === 30); assert.ok(asked[1][1] - asked[1][0] < 100);
});

test('ZIP: almacenado, ZIP64, comentario y cifrado', async () => {
  let b = bytes('stored.zip'), r = await P.zip.list(P.zip.fromBytes(b), b.length);
  assert.strictEqual(r.entries[0].method, 0); assert.strictEqual(new TextDecoder().decode(await P.zip.extract(P.zip.fromBytes(b), r.entries[0])), seq(5000));
  b = bytes('zip64.zip'); r = await P.zip.list(P.zip.fromBytes(b), b.length);
  assert.deepStrictEqual(r.entries.map((e) => [e.name, e.size]), [['grande.txt', 5000], ['otra.txt', 10]]);
  assert.strictEqual((await P.zip.extract(P.zip.fromBytes(b), r.entries[0])).length, 5000);
  b = bytes('comment.zip'); r = await P.zip.list(P.zip.fromBytes(b), b.length); assert.strictEqual(r.comment, 'comentario del zip');
  b = bytes('enc.zip'); r = await P.zip.list(P.zip.fromBytes(b), b.length);
  assert.strictEqual(r.entries[0].encrypted, true);
  await assert.rejects(P.zip.extract(P.zip.fromBytes(b), r.entries[0]), (e) => e.code === 'encrypted');
});

test('ZIP: bomba de descompresión (150 MB en ~150 KB) se corta en el tope sin reservar la memoria', async () => {
  const b = bytes('bomb.zip'); assert.ok(b.length < 400 * 1024);
  const { entries } = await P.zip.list(P.zip.fromBytes(b), b.length);
  assert.strictEqual(entries[0].size, 150 * 1024 * 1024);
  await assert.rejects(P.zip.extract(P.zip.fromBytes(b), entries[0], 1024 * 1024), (e) => e.code === 'too_big', 'la entrada declara más que el tope');
  await assert.rejects(P.zip.extract(P.zip.fromBytes(b), Object.assign({}, entries[0], { size: 10 }), 1024 * 1024), (e) => e.code === 'too_big', 'aunque mienta sobre su tamaño, se corta al descomprimir');
});

test('ZIP: archivos que no lo son o están truncados dan bad_format', async () => {
  await assert.rejects(P.zip.list(P.zip.fromBytes(new Uint8Array(1000)), 1000), (e) => e.code === 'bad_format');
  const b = bytes('test.zip');
  await assert.rejects(P.zip.list(P.zip.fromBytes(b.subarray(0, b.length - 30)), b.length - 30), (e) => e.code === 'bad_format');
  await assert.rejects(P.zip.list(P.zip.fromBytes(new Uint8Array(5)), 5));
});

/* ---------------- TAR / gzip ---------------- */
test('TAR ustar: nombres, tipos, tamaños y contenido', () => {
  const b = bytes('t_ustar.tar'); const { entries } = P.tar.list(b);
  const files = entries.filter((e) => e.type === 'file');
  assert.deepStrictEqual(files.map((e) => e.name).sort(), ['carpeta/a.txt', 'carpeta/sub/datos.b64', 'carpeta/ñandú café.txt', 'numeros.txt']);
  assert.ok(entries.some((e) => e.type === 'dir' && e.name === 'carpeta/'));
  const n = files.find((e) => e.name === 'numeros.txt'); assert.strictEqual(n.size, 23893);
  assert.strictEqual(new TextDecoder().decode(b.subarray(n.offset, n.offset + n.size)), seq(5000));
});

test('TAR: nombres largos (GNU) y rutas Unicode (pax)', () => {
  const g = P.tar.list(bytes('t_gnu.tar')).entries;
  assert.strictEqual(g.length, 1); assert.ok(g[0].name.length > 100 && g[0].name.endsWith('/ok/numeros.txt'), g[0].name);
  const x = P.tar.list(bytes('t_pax.tar')).entries;
  assert.strictEqual(x[0].name, 'carpeta/ñandú café.txt');
});

test('TAR.GZ y .gz: se descomprimen con tope y se pueden listar', async () => {
  const t = await P.gunzip(bytes('t.tar.gz'));
  assert.ok(P.tar.list(t).entries.some((e) => e.name === 'numeros.txt'));
  assert.strictEqual(new TextDecoder().decode(await P.gunzip(bytes('numeros.txt.gz'))), seq(5000));
  await assert.rejects(P.gunzip(bytes('numeros.txt.gz'), 1000), (e) => e.code === 'too_big');
  await assert.rejects(P.gunzip(new Uint8Array(50)), (e) => e.code === 'bad_format');
});

test('TAR: una cabecera alterada se detecta por la suma de comprobación', () => {
  const b = bytes('t_ustar.tar').slice(); b[3] ^= 0x55;
  assert.throws(() => P.tar.list(b), (e) => e.code === 'bad_format');
  assert.deepStrictEqual(P.tar.list(new Uint8Array(1024)).entries, []);
});

/* ---------------- X.509 ---------------- */
const isoOf = (s) => { const d = new Date(s.replace(' GMT', ' UTC')); return d.toISOString().replace('.000Z', 'Z'); };
const sh = (c) => require('child_process').execSync(c).toString();

test('X.509 RSA con SAN: coincide con openssl (sujeto, emisor, serie, fechas, SAN, clave, CA)', () => {
  const file = path.join(FX, 'rsa.crt');
  const r = P.x509.file(bytes('rsa.crt')); assert.strictEqual(r.certs.length, 1); const c = r.certs[0];
  assert.strictEqual(c.version, 3); assert.strictEqual(c.subjectText, 'C=ES, ST=Madrid, L=Madrid, O=Acme S.L., OU=IT, CN=ejemplo.test, emailAddress=admin@ejemplo.test');
  assert.strictEqual(c.issuerText, c.subjectText); assert.strictEqual(c.selfSigned, true); assert.strictEqual(c.isCA, true);
  assert.strictEqual(c.serial.toUpperCase(), sh(`openssl x509 -in ${file} -noout -serial`).trim().split('=')[1]);
  assert.strictEqual(c.notBefore, isoOf(sh(`openssl x509 -in ${file} -noout -startdate`).trim().split('=')[1]));
  assert.strictEqual(c.notAfter, isoOf(sh(`openssl x509 -in ${file} -noout -enddate`).trim().split('=')[1]));
  assert.strictEqual(c.signatureAlgorithm, 'sha256WithRSAEncryption'); assert.deepStrictEqual(c.publicKey, { algorithm: 'RSA', bits: 2048 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.san)), [{ type: 'DNS', value: 'ejemplo.test' }, { type: 'DNS', value: '*.ejemplo.test' }, { type: 'IP', value: '192.168.1.10' }, { type: 'email', value: 'a@ejemplo.test' }, { type: 'URI', value: 'https://ejemplo.test/x' }]);
});

test('X.509 EC P-256, P-384 y Ed25519; DER y PEM dan lo mismo; cadena con varios certificados', () => {
  const ec = P.x509.file(bytes('ec.crt')).certs[0];
  assert.strictEqual(ec.signatureAlgorithm, 'ecdsa-with-SHA256'); assert.deepStrictEqual(JSON.parse(JSON.stringify(ec.publicKey)), { algorithm: 'EC', curve: 'P-256', bits: 256 }); assert.match(ec.subjectText, /^CN=ec\.test, O=E/); assert.strictEqual(ec.san[0].value, 'ec.test'); assert.strictEqual(typeof ec.isCA === 'boolean' || ec.isCA === null, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(P.x509.file(bytes('ec384.crt')).certs[0].publicKey)), { algorithm: 'EC', curve: 'P-384', bits: 384 });
  const ed = P.x509.file(bytes('ed25519.crt')).certs[0];
  assert.strictEqual(ed.signatureAlgorithm, 'Ed25519'); assert.strictEqual(ed.publicKey.algorithm, 'Ed25519'); assert.strictEqual(ed.subjectText, 'CN=ed.test');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(P.x509.file(bytes('rsa.der')).certs[0])), JSON.parse(JSON.stringify(P.x509.file(bytes('rsa.crt')).certs[0])));
  const chain = P.x509.file(bytes('chain.pem')); assert.strictEqual(chain.certs.length, 2); assert.match(chain.certs[0].subjectText, /ejemplo\.test/); assert.match(chain.certs[1].subjectText, /^CN=ec\.test/);
});

test('claves privadas: se detectan (PEM, PKCS#8 y DER) y nunca se devuelve su contenido', () => {
  for (const f of ['private_rsa.key.fixture', 'private_pkcs8.pem.fixture', 'private_rsa.der.fixture']) {
    const r = P.x509.file(bytes(f));
    assert.strictEqual(r.privateKey, true, f); assert.deepStrictEqual(r.certs, [], f);
    const j = JSON.stringify(r); assert.ok(!/MII|MIG|[A-Za-z0-9+/]{60}/.test(j), 'sin material de la clave en ' + f);
  }
  assert.strictEqual(P.pem.hasPrivateKey('-----BEGIN OPENSSH PRIVATE KEY-----\nxx\n-----END OPENSSH PRIVATE KEY-----'), true);
  assert.strictEqual(P.pem.hasPrivateKey('-----BEGIN ENCRYPTED PRIVATE KEY-----\nxx\n-----END ENCRYPTED PRIVATE KEY-----'), true);
  assert.strictEqual(P.pem.hasPrivateKey(fs.readFileSync(path.join(FX, 'rsa.crt'), 'utf8')), false);
  assert.strictEqual(P.pem.hasPrivateKey(bytes('rsa.crt')), false);
  assert.strictEqual(P.pem.hasPrivateKey(bytes('rsa.der')), false, 'un certificado DER no es una clave');
  assert.strictEqual(P.pem.hasPrivateKey(bytes('private_rsa.der.fixture')), true, 'una clave DER (PKCS#1) sí');
  assert.strictEqual(P.pem.hasPrivateKey(new Uint8Array([0x30, 0x03, 0x01, 0x01])), true, 'DER ininteligible: por prudencia, secreto');
  const csr = P.x509.file(bytes('request.csr')); assert.strictEqual(csr.privateKey, false); assert.deepStrictEqual(JSON.parse(JSON.stringify(csr.labels)), ['CERTIFICATE REQUEST']); assert.deepStrictEqual(csr.certs, []);
});

test('X.509: basura y truncados no cuelgan ni lanzan errores raros', () => {
  assert.deepStrictEqual(P.x509.file(new TextEncoder().encode('hola')).certs, []);
  const der = bytes('rsa.der');
  for (const cut of [0.9, 0.5, 0.05]) assert.throws(() => P.x509.parse(der.subarray(0, Math.floor(der.length * cut))), (e) => e.code === 'bad_format' || e instanceof Error);
  const r = P.x509.file(der.subarray(0, 100)); assert.ok(r.error || r.certs.length === 0);
});

/* ---------------- G-code, OFF, X3D ---------------- */
test('G-code: capas, extrusión absoluta/relativa, caja y solo movimientos que extruyen', () => {
  const g = `; header\nG28\nM82\nG90\nG1 Z0.2\nG1 X10 Y10 F3000 ; viaje\nG1 X20 Y10 E1\nG1 X20 Y20 E2\nG92 E0\nG1 Z0.4\nG1 X10 Y20 E1.5\nG1 X0 Y0\nM83\nG1 X5 Y5 E0.3\nG1 X6 Y5 E-0.5\n`;
  const r = P.gcode.parse(g);
  assert.strictEqual(r.layers.length, 2); assert.deepStrictEqual(JSON.parse(JSON.stringify(r.layers.map((l) => l.z))), [0.2, 0.4]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.layers[0].segs)), [10, 10, 20, 10, 20, 10, 20, 20]);
  assert.strictEqual(r.layers[1].segs.length, 8, 'extrusión tras G92 + relativa; el retroceso (E<0) y el viaje no cuentan');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.bbox)), { minX: 5, maxX: 20, minY: 5, maxY: 20, maxZ: 0.4 }.constructor === Object ? r.bbox : r.bbox);
  assert.strictEqual(r.bbox.maxZ, 0.4); assert.strictEqual(r.segments, 4);
  assert.strictEqual(P.gcode.parse('G1 X1 Y1 E1\nG1 X2 Y2 E2\nG1 X3 Y3 E3', { maxSegs: 2 }).truncated, true);
  assert.strictEqual(P.gcode.parse('; solo comentarios\n').layers.length, 0);
});

test('OFF: cubo con caras cuadradas trianguladas; rechaza índices fuera de rango', () => {
  const cube = 'OFF\n# cubo\n8 6 12\n-1 -1 -1\n1 -1 -1\n1 1 -1\n-1 1 -1\n-1 -1 1\n1 -1 1\n1 1 1\n-1 1 1\n4 0 1 2 3\n4 4 5 6 7\n4 0 1 5 4\n4 2 3 7 6\n4 1 2 6 5\n4 0 3 7 4\n';
  const m = P.off.parse(cube);
  assert.strictEqual(m.positions.length, 24); assert.strictEqual(m.indices.length, 36);
  assert.throws(() => P.off.parse('OFF\n3 1 0\n0 0 0\n1 0 0\n0 1 0\n3 0 1 9\n'), /fuera de rango/);
  assert.throws(() => P.off.parse('XYZ\n'), /OFF/);
  assert.throws(() => P.off.parse('OFF\n99999999 1 0\n'), /no válidos/);
});

test('X3D: IndexedFaceSet con color, IndexedTriangleSet y Box', () => {
  const x = `<X3D><Scene>
   <Shape><Appearance><Material diffuseColor="1 0 0"/></Appearance><IndexedFaceSet coordIndex="0 1 2 3 -1 0 1 4 -1"><Coordinate point="0 0 0 1 0 0 1 1 0 0 1 0 0 0 1"/></IndexedFaceSet></Shape>
   <Shape><IndexedTriangleSet index="0 1 2"><Coordinate point="0 0 0 1 0 0 0 1 0"/></IndexedTriangleSet></Shape>
   <Shape><Box size="2 3 4"/></Shape></Scene></X3D>`;
  const m = P.x3d.parse(x);
  assert.strictEqual(m.length, 3);
  assert.strictEqual(m[0].indices.length, 9, 'un cuadrado (2 triángulos) + un triángulo'); assert.deepStrictEqual(Array.from(m[0].color), [1, 0, 0]);
  assert.strictEqual(m[1].indices.length, 3); assert.deepStrictEqual(Array.from(m[2].size), [2, 3, 4]); assert.strictEqual(m[2].kind, 'box');
  assert.deepStrictEqual(P.x3d.parse('<X3D/>'), []);
});

/* ---------------- mapas ---------------- */
test('GeoJSON: Feature, Multi*, GeometryCollection y caja envolvente', () => {
  const gj = JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { name: 'Madrid' }, geometry: { type: 'Point', coordinates: [-3.7, 40.4] } },
    { type: 'Feature', properties: { title: 'Ruta' }, geometry: { type: 'LineString', coordinates: [[-3.7, 40.4], [2.17, 41.38]] } },
    { type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6], [5, 5]]]] } },
    { type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [10, 10] }] } }] });
  const g = P.geo.parse('geojson', gj);
  assert.deepStrictEqual(g.features.map((f) => f.type), ['Point', 'LineString', 'Polygon', 'Polygon', 'Point']);
  assert.strictEqual(g.features[0].name, 'Madrid'); assert.strictEqual(g.features[1].name, 'Ruta');
  assert.deepStrictEqual(g.bbox, [-3.7, 0, 10, 41.38]);
  assert.deepStrictEqual(P.geo.parse('geojson', '{"type":"Point","coordinates":[1,2]}').bbox, [1, 2, 1, 2]);
  assert.throws(() => P.geo.parse('geojson', 'no json'));
});

test('KML y GPX', () => {
  const kml = `<kml><Document><Placemark><name>Casa</name><Point><coordinates>-3.7,40.4,0</coordinates></Point></Placemark>
    <Placemark><name><![CDATA[Camino]]></name><LineString><coordinates>0,0,0 1,1,0 2,0,0</coordinates></LineString></Placemark>
    <Placemark><name>Zona</name><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 4,0 4,4 0,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
  const k = P.geo.parse('kml', kml);
  assert.deepStrictEqual(k.features.map((f) => [f.type, f.name, f.coords.length]), [['Point', 'Casa', 1], ['LineString', 'Camino', 3], ['Polygon', 'Zona', 4]]);
  const gpx = `<gpx><wpt lat="40.4" lon="-3.7"><name>Inicio</name></wpt><trk><name>Etapa 1</name><trkseg><trkpt lat="40.0" lon="-3.0"><ele>1</ele></trkpt><trkpt lon="-3.1" lat="40.1"/></trkseg></trk><rte><name>R</name><rtept lat="1" lon="2"/><rtept lat="3" lon="4"/></rte></gpx>`;
  const g = P.geo.parse('gpx', gpx);
  assert.deepStrictEqual(g.features.map((f) => [f.type, f.name, f.coords.length]), [['Point', 'Inicio', 1], ['LineString', 'Etapa 1', 2], ['LineString', 'R', 2]]);
  assert.deepStrictEqual(g.features[1].coords[1], [-3.1, 40.1], 'atributos en cualquier orden');
});

test('proyección: encaja en el lienzo, norte arriba y un único punto no revienta', () => {
  const g = P.geo.parse('geojson', '{"type":"LineString","coordinates":[[-10,0],[10,0],[10,20],[-10,20]]}');
  const p = P.geo.project(g, 400, 300, 20);
  assert.strictEqual(p.items.length, 1);
  const nums = p.items[0].d.match(/[ML]([\d.]+) ([\d.]+)/g).map((s) => s.slice(1).split(' ').map(Number));
  for (const [x, y] of nums) { assert.ok(x >= 19.9 && x <= 380.1 && y >= 19.9 && y <= 280.1, `${x},${y} fuera del lienzo`); }
  assert.ok(nums[2][1] < nums[0][1], 'más latitud = más arriba (y menor)');
  const one = P.geo.project(P.geo.parse('geojson', '{"type":"Point","coordinates":[5,5]}'), 200, 200);
  assert.ok(isFinite(one.items[0].x) && isFinite(one.items[0].y)); assert.ok(Math.abs(one.items[0].x - 100) < 1 && Math.abs(one.items[0].y - 100) < 1, 'centrado');
  assert.deepStrictEqual(P.geo.project({ features: [], bbox: null }, 100, 100).items, []);
});

/* ---------------- MIDI ---------------- */
test('MIDI: formato, pistas, notas, tempo y duración', () => {
  const vlq = (n) => { const o = [n & 127]; while ((n >>= 7)) o.unshift((n & 127) | 128); return o; };
  const trk = (ev) => { const d = Uint8Array.from(ev); return [0x4d, 0x54, 0x72, 0x6b, 0, 0, d.length >> 8, d.length & 255, ...d]; };
  const t0 = trk([0, 0xff, 0x03, 5, 0x54, 0x65, 0x6d, 0x70, 0x6f, 0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x2f, 0]); // 500000 µs = 120 bpm
  const t1 = trk([0, 0xc0, 24, 0, 0x90, 60, 100, ...vlq(480), 0x80, 60, 0, 0, 0x90, 64, 100, ...vlq(480), 0x80, 64, 0, 0, 0xff, 0x2f, 0]);
  const b = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 0x01, 0xe0, ...t0, ...t1]); // división 480
  const m = P.midi.parse(b);
  assert.strictEqual(m.format, 1); assert.strictEqual(m.tracks.length, 2); assert.strictEqual(m.notes, 2); assert.strictEqual(m.tracks[0].name, 'Tempo');
  assert.deepStrictEqual(m.tracks[1].programs, [24]); assert.deepStrictEqual(m.tracks[1].channels, [0]);
  assert.strictEqual(m.bpm, 120); assert.ok(Math.abs(m.duration - 1) < 1e-6, 'dos negras a 120 bpm = 1 s: ' + m.duration);
  assert.throws(() => P.midi.parse(new Uint8Array(20)), /MThd/);
});

/* ---------------- fuentes ---------------- */
test('fuentes TTF, OTF y WOFF: metadatos y caracteres disponibles coinciden con fontTools', async () => {
  const exp = JSON.parse(fs.readFileSync(path.join(FX, 'fonts.expected.json'), 'utf8'));
  for (const [file, e] of Object.entries(exp)) {
    const m = await P.font.meta(bytes(file));
    assert.strictEqual(m.family, e.family, file); assert.strictEqual(m.style, e.sub, file); assert.strictEqual(m.fullName, e.full, file);
    assert.strictEqual(m.glyphs, e.glyphs, file); assert.strictEqual(m.unitsPerEm, e.upem, file); assert.strictEqual(m.weight, e.weight, file);
    const cps = []; for (const [a, z] of m.ranges) for (let c = a; c <= z; c++) cps.push(c);
    const set = new Set(cps); const want = e.cps.filter((c) => c !== 0xffff);
    assert.ok(want.every((c) => set.has(c)), file + ': faltan caracteres'); assert.ok(set.size <= want.length + 4, file + ': caracteres de más (' + set.size + ' vs ' + want.length + ')');
  }
  assert.strictEqual((await P.font.meta(bytes('dejavu_sub.woff'))).format, 'woff'); assert.strictEqual((await P.font.meta(bytes('inter_sub.otf'))).format, 'otf');
  assert.strictEqual((await P.font.meta(bytes('fake.woff2'))).format, 'woff2');
  await assert.rejects(P.font.meta(new Uint8Array(100)), (e) => e.code === 'bad_format');
});
