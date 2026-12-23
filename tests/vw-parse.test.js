'use strict';
// app/js/vw-parse.js: analizadores puros del visor. Los fixtures de imagen (tests/fixtures/images) se generaron con ImageMagick
// y cada *.rgba es la referencia de píxeles (37×23, RGBA de 8 bits).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../app/js/vw-parse.js');

const FX = path.join(__dirname, 'fixtures', 'images');
const bytes = (f) => new Uint8Array(fs.readFileSync(path.join(FX, f)));
const ref = (f) => new Uint8Array(fs.readFileSync(path.join(FX, f + '.rgba')));
function meanErr(img, r) {
  let d = 0, n = 0;
  for (let i = 0; i < r.length; i++) { if (i % 4 === 3) continue; d += Math.abs(img.rgba[i] - r[i]); n++; }
  return d / n;
}

// [fichero, extensión, error medio máximo por canal]. 0 = idéntico a ImageMagick.
// Excepción: pcx_mono.pcx.rgba es el NEGATIVO de lo que lee ImageMagick: IM ignora la paleta de la cabecera en PCX de 1 bit
// (el fichero que escribe lleva paleta negro/blanco pero con el bit 1 = negro). El visor sigue la paleta, como cualquier lector conforme.
const EXACT = [
  ['pnm_p3.ppm', 'ppm', 0], ['ppm_p6.ppm', 'ppm', 0], ['pgm_p2.pgm', 'pgm', 0], ['pgm_p5.pgm', 'pgm', 0], ['pbm_p1.pbm', 'pbm', 0], ['pbm_p4.pbm', 'pbm', 0],
  ['pam_rgb.pam', 'pam', 0], ['tga_raw.tga', 'tga', 0], ['tga_rle.tga', 'tga', 0], ['tga_pal.tga', 'tga', 0], ['tga_flip.tga', 'tga', 0],
  ['pcx_24.pcx', 'pcx', 0], ['pcx_pal.pcx', 'pcx', 0], ['pcx_mono.pcx', 'pcx', 0], ['xbm_1.xbm', 'xbm', 0], ['xpm_8.xpm', 'xpm', 1], ['wbmp_1.wbmp', 'wbmp', 0],
  ['fits_8.fits', 'fits', 0], ['psd_rgb.psd', 'psd', 0], ['psd_rle.psd', 'psd', 0], ['psd_gray.psd', 'psd', 0], ['psd_16.psd', 'psd', 1],
  ['dds_raw.dds', 'dds', 0], ['dds_dxt1.dds', 'dds', 1], ['dds_dxt3.dds', 'dds', 1], ['dds_dxt5.dds', 'dds', 1],
];

for (const [file, ext, tol] of EXACT) {
  test(`imagen ${file}: coincide con ImageMagick (error medio ≤ ${tol})`, () => {
    const img = P.images.decode(ext, bytes(file));
    assert.strictEqual(img.width, 37); assert.strictEqual(img.height, 23);
    assert.ok(meanErr(img, ref(file)) <= tol, `error medio ${meanErr(img, ref(file))}`);
  });
}

test('FITS de 16 bits: se normaliza a 8 bits y conserva el contraste (correlación ≈ 1)', () => {
  const img = P.images.decode('fits', bytes('fits_16.fits')), g = ref('gray_base');
  let ma = 0, mb = 0; const n = 37 * 23;
  for (let i = 0; i < n; i++) { ma += img.rgba[i * 4]; mb += g[i * 4]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const a = img.rgba[i * 4] - ma, b = g[i * 4] - mb; sab += a * b; saa += a * a; sbb += b * b; }
  assert.ok(sab / Math.sqrt(saa * sbb) > 0.999);
});

test('HDR Radiance (RLE) y PFM de referencia dan la misma imagen', () => {
  const a = P.images.decode('hdr', bytes('hdr_rgbe.hdr')), b = P.images.decode('pfm', bytes('hdr_ref.pfm'));
  assert.strictEqual(a.width, 37); assert.strictEqual(b.height, 23);
  assert.strictEqual(meanErr(a, b.rgba), 0);
});

test('ICNS: extrae el PNG incrustado más grande', () => {
  const png = (w) => { const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]); b[8] = w; return b; };
  const chunk = (type, data) => { const o = new Uint8Array(8 + data.length); o.set([...type].map((c) => c.charCodeAt(0))); new DataView(o.buffer).setUint32(4, o.length); o.set(data, 8); return o; };
  const parts = [chunk('is32', new Uint8Array(20)), chunk('ic07', png(1)), chunk('ic10', (() => { const p = new Uint8Array(100); p.set(png(2)); return p; })())];
  const total = 8 + parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(total);
  out.set([0x69, 0x63, 0x6e, 0x73]); new DataView(out.buffer).setUint32(4, total);
  let o = 8; for (const p of parts) { out.set(p, o); o += p.length; }
  const r = P.images.decode('icns', out);
  assert.strictEqual(r.png.length, 100, 'elige el PNG más grande');
  assert.strictEqual(r.png[8], 2);
  assert.throws(() => P.images.decode('icns', new Uint8Array([0x69, 0x63, 0x6e, 0x73, 0, 0, 0, 8])), /PNG incrustado/);
});

test('extensiones sin decodificador propio devuelven null (el visor probará TIFF o el servidor)', () => {
  for (const e of ['jp2', 'tiff', 'eps', 'png', 'jpg', 'mng', '']) assert.strictEqual(P.images.decode(e, new Uint8Array(10)), null, e);
});

test('imágenes: cabeceras absurdas se rechazan sin reservar memoria', () => {
  const big = new TextEncoder().encode('P6\n100000 100000\n255\n');
  assert.throws(() => P.images.decode('ppm', big), /demasiado grandes|no válidas/);
  assert.throws(() => P.images.decode('ppm', new TextEncoder().encode('XX\n1 1\n255\n')), /no válida/);
  assert.throws(() => P.images.decode('tga', new Uint8Array(5)), /corto/);
  assert.throws(() => P.images.decode('psd', new Uint8Array(40)), /PSD no válido/);
  assert.throws(() => P.images.decode('dds', new Uint8Array(200)), /DDS no válido/);
  assert.throws(() => P.images.decode('pcx', new Uint8Array(200)), /PCX no válido/);
  const w0 = new Uint8Array(128); w0.set([10, 5, 1, 8]); w0.set([0xff, 0xff], 8); w0.set([0xff, 0xff], 10); // 65536 × 65536 px
  assert.throws(() => P.images.decode('pcx', w0), /no válidas|demasiado/);
});

test('imágenes: archivos truncados no se cuelgan ni lanzan errores raros', () => {
  const t0 = Date.now();
  for (const [file, ext] of EXACT) {
    const b = bytes(file);
    for (const cut of [0.9, 0.5, 0.1]) {
      try { P.images.decode(ext, b.subarray(0, Math.floor(b.length * cut))); } catch (e) { assert.ok(e instanceof Error, file); }
    }
  }
  assert.ok(Date.now() - t0 < 4000, 'tardó ' + (Date.now() - t0) + ' ms');
});
