'use strict';
// app/js/filetypes.js: todo el corpus del Bloque 4 (ejemplo.*) debe resolverse a un tipo conocido con icono y color propios.
// Validación opcional de iconos contra la lista oficial: MATERIAL_CODEPOINTS=/ruta/MaterialSymbolsOutlined.codepoints npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const win = {};
vm.createContext({ window: win });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app/js/filetypes.js'), 'utf8'), vm.createContext({ window: win }));
const F = win.LPFileTypes;

const W = (s) => s.split(/\s+/).filter(Boolean);
const CORPUS = {
  audio: W('3ga aac ac3 adts aif aiff au caf dfpwm dts eac3 flac gsm ircam m4a m4b mid mka mmf mp2 mp3 oga ogg opus pcm ra raw rso sbc sf snd spx tta voc w64 wav wma wv'),
  code: W('asm bash bat c cjs clj cmake cmd coffee cpp cs css dart erl ex exs f90 go gradle graphql groovy h hpp hs java jl js json5 jsx kt less lock lua mjs mk ml nim php pl proto ps1 py pyi r rb rs scala scss sh sol svelte swift tf ts tsx v vbs vhd vue wasm wat zig zsh'),
  codeNames: ['.editorconfig', '.gitignore', 'Dockerfile', 'Makefile'],
  archive: W('7z apk ar cbz crx ear jar nupkg tar tar.bz2 tar.gz tar.xz tar.zst tbz2 tgz txt.br txt.bz2 txt.gz txt.lzma txt.xz txt.zst txz war whl xpi zip'),
  data: W('ass atom avro bib cbor cfg csv cue db desktop dot dta eml env feather geojson gpx h5 har ics ini json jsonl kml m3u mbox msgpack npy npz parquet pkl plist pls properties rss sql sqlite sqlite3 srt toml tsv url vcf vtt webmanifest xml xsd xsl yaml yml'),
  document: W('1 adoc csv ctx dbk doc docx dotx epub fb2 fods fodt haddock htm html icml ipynb jats.xml log markdown md muse odg odp ods odt opml org ott pdf potx ppt pptx rst rtf tei.xml tex texi textile txt wiki xls xlsx xltx xml'),
  font: W('otf ttf woff woff2'),
  image: W('art avif bmp cin cur dcx dds dpx eps fits gif gray hdr icns ico im jng jp2 jpc jpeg jpg miff mng msp mtv palm pam pbm pcd pcx pfm pgm pict png pnm ppm ps psd rgb sgi sun svg tga tif tiff tim viff wbmp webp wpg xbm xpm apng'),
  model3d: W('dae gcode glb gltf mtl obj off ply stl x3d'),
  other: W('a bak bin crt dat elf key o pcap pem reg so tmp'),
  video: W('3g2 3gp asf av1.mp4 avi divx f4v flv gif h264 h265 hevc hevc.mp4 ivf m1v m2ts m2v m4v mkv mov mp4 mpe mpeg mpg mts mxf nut ogm ogv prores.mov rm roq swf ts vob vp9.webm webm wmv xvid y4m yuv'),
  extra: ['ejemplo_tabla.html', 'ejemplo_tabla.md', 'ejemplo_imagen.pdf', 'ejemplo_transparente.png', 'ejemplo_binario.stl'],
};
// Extensiones que el enunciado lista en varias categorías: vale cualquiera de ellas
const ALSO = { csv: ['data', 'document'], xml: ['data', 'document'], gif: ['image', 'video'], ts: ['code', 'video'], html: ['document', 'data'], md: ['document', 'data'], png: ['image'] };
const ALL_CATS = { audio: 'audio', code: 'code', codeNames: 'code', archive: 'archive', data: 'data', document: 'document', font: 'font', image: 'image', model3d: 'model3d', other: 'other', video: 'video' };
const PREV = /^(native:[a-z-]+|lib:[a-z0-9-]+|server:[a-z]+|text|hex|cert|secret|none)$/;
const RUN = new Set(['', 'js', 'ts', 'python', 'html', 'sql', 'lua', 'wasm', 'readonly']);

test('el corpus completo del enunciado se detecta como tipo conocido, en su categoría y sin caer en el genérico global', () => {
  let n = 0;
  for (const [group, list] of Object.entries(CORPUS)) {
    for (const item of list) {
      const name = group === 'codeNames' || group === 'extra' ? item : 'ejemplo.' + item;
      const mime = item === 'ts' && group === 'video' ? 'video/mp2t' : undefined;
      const i = F.info(name, mime);
      n++;
      if (group === 'extra') { assert.ok(i.known, name); continue; }
      assert.ok(i.known, `${name} no se reconoce`);
      const want = ALSO[item] || [ALL_CATS[group]];
      assert.ok(want.includes(i.cat) || (group === 'video' && item === 'gif' && i.cat === 'image'), `${name}: categoría ${i.cat}, esperada ${want}`);
      assert.notStrictEqual(i.icon, F.GENERIC.icon, `${name} cae en el genérico global`);
      assert.match(i.icon, /^[a-z0-9_]{1,32}$/, `${name}: icono ${i.icon} no cabe en el saneador (≤32 con «__rrggbb»)`);
      assert.match(i.color, /^[0-9a-f]{6}$/i, `${name}: color ${i.color}`);
      assert.ok(i.label, `${name} sin etiqueta`);
    }
  }
  assert.ok(n >= 350, `corpus de ${n}`);
});

test('dobles extensiones y nombres especiales', () => {
  const k = (n, m) => F.info(n, m).key;
  assert.strictEqual(k('a.tar.gz'), 'tar.gz'); assert.strictEqual(k('a.tgz'), 'tgz');
  assert.strictEqual(k('x.jats.xml'), 'jats.xml'); assert.strictEqual(k('x.tei.xml'), 'tei.xml'); assert.strictEqual(k('x.xml'), 'xml');
  assert.strictEqual(k('v.av1.mp4'), 'av1.mp4'); assert.strictEqual(k('v.hevc.mp4'), 'hevc.mp4'); assert.strictEqual(k('v.mp4'), 'mp4');
  assert.strictEqual(k('v.prores.mov'), 'prores.mov'); assert.strictEqual(k('v.vp9.webm'), 'vp9.webm');
  assert.strictEqual(k('n.txt.br'), 'txt.br'); assert.strictEqual(k('n.txt.zst'), 'txt.zst'); assert.strictEqual(k('n.txt'), 'txt');
  assert.strictEqual(k('Dockerfile'), '@dockerfile'); assert.strictEqual(k('dockerfile'), '@dockerfile'); assert.strictEqual(k('Makefile'), '@makefile');
  assert.strictEqual(k('.gitignore'), '@.gitignore'); assert.strictEqual(k('.editorconfig'), '@.editorconfig');
  assert.strictEqual(k('.env'), 'env'); assert.strictEqual(k('.env.production'), 'env'); assert.strictEqual(k('Cargo.lock'), 'lock');
  assert.strictEqual(F.info('A.TAR.GZ').key, 'tar.gz', 'sin distinguir mayúsculas');
  assert.strictEqual(F.info('Dockerfile.dev').key, '@dockerfile');
});

test('.ts es TypeScript salvo que Drive lo declare vídeo (MPEG-TS)', () => {
  assert.strictEqual(F.info('app.ts').cat, 'code');
  assert.strictEqual(F.info('app.ts', 'application/octet-stream').cat, 'code');
  assert.strictEqual(F.info('clip.ts', 'video/mp2t').cat, 'video');
});

test('MIME: sin extensión útil se usa el MIME; lo desconocido cae en el genérico de su categoría, no en el global', () => {
  assert.strictEqual(F.info('Informe', 'application/vnd.google-apps.document').cat, 'document');
  assert.strictEqual(F.info('Hoja', 'application/vnd.google-apps.spreadsheet').icon, 'table_chart');
  assert.strictEqual(F.info('x.qqq', 'image/x-nuevo').cat, 'image');
  assert.strictEqual(F.info('x.qqq', 'image/x-nuevo').icon, F.CAT_DEFAULT.image.icon);
  assert.strictEqual(F.info('x.qqq', 'audio/x-nuevo').icon, F.CAT_DEFAULT.audio.icon);
  assert.strictEqual(F.info('x.qqq', 'video/x-nuevo').icon, F.CAT_DEFAULT.video.icon);
  assert.strictEqual(F.info('x.qqq', 'font/x-nuevo').cat, 'font');
  const unk = F.info('raro.qqq'); assert.strictEqual(unk.known, false); assert.strictEqual(unk.cat, 'other');
  assert.doesNotThrow(() => { F.info(); F.info(null); F.info(''); F.info('...'); F.info('.', 'text/'); });
});

test('capacidades coherentes: prev/run válidos, conversiones y compresión definidas', () => {
  for (const t of F.all()) {
    assert.match(t.prev, PREV, `${t.key}: prev «${t.prev}»`);
    assert.ok(RUN.has(t.run), `${t.key}: run «${t.run}»`);
    assert.ok(Array.isArray(t.conv) && Array.isArray(t.zip) && t.zip.length, `${t.key}: conv/zip`);
    assert.ok(F.CATEGORIES.includes(t.cat), `${t.key}: categoría ${t.cat}`);
  }
  // decisiones del enunciado
  const g = (n) => F.info(n);
  assert.strictEqual(g('a.js').run, 'js'); assert.strictEqual(g('a.py').run, 'python'); assert.strictEqual(g('a.sql').run, 'sql');
  assert.strictEqual(g('a.lua').run, 'lua'); assert.strictEqual(g('a.wasm').run, 'wasm'); assert.strictEqual(g('a.html').run, 'html');
  for (const e of ['c', 'cpp', 'rs', 'go', 'java', 'php', 'rb', 'sh']) assert.strictEqual(g('a.' + e).run, 'readonly', `${e} no debe ejecutarse`);
  assert.strictEqual(g('a.key').prev, 'secret', 'las claves privadas no se renderizan');
  assert.strictEqual(g('a.crt').prev, 'cert');
  assert.ok(g('a.png').conv.includes('webp') && g('a.mp3').conv.includes('opus') && g('a.mp4').conv.includes('gif'));
  assert.ok(g('a.zip').zip.includes('extract'));
});

test('los iconos existen en Material Symbols (si se indica la lista oficial)', (t) => {
  const p = process.env.MATERIAL_CODEPOINTS;
  if (!p) return t.skip('define MATERIAL_CODEPOINTS=/ruta/MaterialSymbolsOutlined.codepoints para validar');
  const names = new Set(fs.readFileSync(p, 'utf8').split('\n').map((l) => l.split(' ')[0]).filter(Boolean));
  const bad = [];
  for (const x of [...F.all(), ...Object.values(F.CAT_DEFAULT), F.GENERIC]) if (!names.has(x.icon)) bad.push(x.key + ':' + x.icon);
  assert.deepStrictEqual(bad, []);
});
