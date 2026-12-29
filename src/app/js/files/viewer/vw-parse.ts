/**
 * Launchpad — analizadores puros del visor de archivos (sin DOM: se prueban en Node con tests/vw-parse.test.js).
 *   LPViewParse.images.decode(ext, bytes) → { width, height, rgba } | { png } | null   (null = formato no soportado aquí)
 * Cada analizador recibe bytes (Uint8Array) o texto y devuelve estructuras simples; el visor (vw-*.js) las pinta.
 * Nunca se ejecuta nada del archivo: solo se lee. Los límites (tamaño de imagen, nº de entradas…) evitan agotar la memoria.
 */
(function (root, factory) {
  // Varios ficheros (vw-parse*.js) aportan partes del mismo espacio de nombres LPViewParse.
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPViewParse = Object.assign(root.LPViewParse || {}, factory());
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_PIXELS = 64 * 1024 * 1024; // 64 Mpx: más que eso no se decodifica en el navegador
  const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  const u16 = (b, o, le?) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (b, o, le?) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  const ascii = (b, o, n) => { let s = ''; for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]); return s; };
  function bad(msg) { const e = new Error(msg); (e as any).code = 'bad_format'; return e; }
  function canvasOf(w, h) {
    if (!(w > 0 && h > 0) || w * h > MAX_PIXELS) throw bad('Dimensiones de imagen no válidas o demasiado grandes');
    return { width: w, height: h, rgba: new Uint8ClampedArray(w * h * 4) };
  }
  /** Reduce un valor [0..1] (HDR) a 0..255 con mapeo de tonos simple y gamma. */
  const tone = (v) => clamp8(255 * Math.pow(v / (1 + v), 1 / 2.2) * 1.35);

  /* ---------------- PNM / PAM / PFM ---------------- */
  function decodePnm(b) {
    let p = 0;
    const tok = () => {
      for (;;) {
        while (p < b.length && b[p] <= 32) p++;
        if (b[p] === 35) { while (p < b.length && b[p] !== 10) p++; } else break; // # comentario
      }
      let s = '';
      while (p < b.length && b[p] > 32) s += String.fromCharCode(b[p++]);
      return s;
    };
    const magic = tok();
    if (!/^P[1-7fF]$/.test(magic)) throw bad('Cabecera PNM no válida');
    if (magic === 'P7') { // PAM
      const h = ({} as Record<string, any>);
      for (;;) { const k = tok(); if (k === 'ENDHDR' || !k) break; const v = k === 'TUPLTYPE' ? (() => { let s = ''; while (p < b.length && b[p] !== 10) s += String.fromCharCode(b[p++]); return s.trim(); })() : tok(); h[k] = v; }
      p++;
      const w = +h.WIDTH, ht = +h.HEIGHT, d = +h.DEPTH, mv = +h.MAXVAL;
      const img = canvasOf(w, ht), wide = mv > 255, bps = wide ? 2 : 1;
      for (let i = 0; i < w * ht; i++) {
        const v = (c) => { const o = p + (i * d + c) * bps; const x = wide ? u16(b, o) : b[o]; return clamp8(x * 255 / mv); };
        const o = i * 4;
        if (d >= 3) { img.rgba[o] = v(0); img.rgba[o + 1] = v(1); img.rgba[o + 2] = v(2); img.rgba[o + 3] = d >= 4 ? v(3) : 255; }
        else { const g = v(0); img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = g; img.rgba[o + 3] = d === 2 ? v(1) : 255; }
      }
      return img;
    }
    if (magic === 'PF' || magic === 'Pf') { // PFM: flotantes, de abajo arriba
      const w = +tok(), h = +tok(), scale = parseFloat(tok());
      p++;
      const le = scale < 0, ch = magic === 'PF' ? 3 : 1, dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const img = canvasOf(w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = ((h - 1 - y) * w + x) * 4, s = p + ((y * w + x) * ch) * 4;
        for (let c = 0; c < 3; c++) img.rgba[o + c] = tone(Math.max(0, dv.getFloat32(s + (ch === 3 ? c : 0) * 4, le)));
        img.rgba[o + 3] = 255;
      }
      return img;
    }
    const kind = +magic[1], w = +tok(), h = +tok();
    const mv = kind === 1 || kind === 4 ? 1 : +tok();
    const img = canvasOf(w, h), ascii_ = kind <= 3;
    const wide = mv > 255;
    if (!ascii_) p++; // un único espacio tras la cabecera
    if (kind === 4) { // PBM binario: 8 píxeles por byte, filas alineadas a byte
      const rb = (w + 7) >> 3;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const bit = (b[p + y * rb + (x >> 3)] >> (7 - (x & 7))) & 1; const v = bit ? 0 : 255, o = (y * w + x) * 4; img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = v; img.rgba[o + 3] = 255; }
      return img;
    }
    const chans = kind === 3 || kind === 6 ? 3 : 1;
    const n = w * h * chans;
    const next = ascii_
      ? (() => { if (kind === 1) return () => { while (p < b.length && b[p] <= 32) p++; return b[p++] === 49 ? 1 : 0; }; return () => +tok(); })()
      : (wide ? () => { const v = u16(b, p); p += 2; return v; } : () => b[p++]);
    for (let i = 0; i < n / chans; i++) {
      const o = i * 4;
      if (kind === 1) { const v = next() ? 0 : 255; img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = v; }
      else if (chans === 1) { const v = clamp8(next() * 255 / mv); img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = v; }
      else { img.rgba[o] = clamp8(next() * 255 / mv); img.rgba[o + 1] = clamp8(next() * 255 / mv); img.rgba[o + 2] = clamp8(next() * 255 / mv); }
      img.rgba[o + 3] = 255;
    }
    return img;
  }

  /* ---------------- TGA ---------------- */
  function decodeTga(b) {
    if (b.length < 18) throw bad('TGA demasiado corto');
    const idLen = b[0], cmType = b[1], type = b[2], cmStart = u16(b, 3, true), cmLen = u16(b, 5, true), cmBits = b[7];
    const w = u16(b, 12, true), h = u16(b, 14, true), bpp = b[16], desc = b[17], topDown = !!(desc & 0x20);
    const rle = type >= 9, base = rle ? type - 8 : type;
    if (![1, 2, 3].includes(base)) throw bad('Tipo de TGA no soportado');
    const img = canvasOf(w, h);
    let p = 18 + idLen;
    let pal = null;
    if (cmType === 1) {
      const eb = Math.ceil(cmBits / 8);
      pal = [];
      for (let i = 0; i < cmLen; i++) { const o = p + i * eb; pal.push(eb >= 3 ? [b[o + 2], b[o + 1], b[o], eb === 4 ? b[o + 3] : 255] : (() => { const v = u16(b, o, true); return [((v >> 10) & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, (v & 31) * 255 / 31, 255]; })()); }
      p += cmLen * eb;
    }
    const bytes = Math.ceil(bpp / 8);
    const px = (o) => {
      if (base === 1) { const c = pal[(b[o] - cmStart + pal.length) % pal.length] || [0, 0, 0, 255]; return c; }
      if (base === 3) return [b[o], b[o], b[o], bytes === 2 ? b[o + 1] : 255];
      if (bytes === 2) { const v = u16(b, o, true); return [((v >> 10) & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, (v & 31) * 255 / 31, 255]; }
      return [b[o + 2], b[o + 1], b[o], bytes === 4 ? b[o + 3] : 255];
    };
    const total = w * h;
    let i = 0;
    const put = (c) => { const row = Math.floor(i / w), x = i % w, y = topDown ? row : h - 1 - row, o = (y * w + x) * 4; img.rgba[o] = c[0]; img.rgba[o + 1] = c[1]; img.rgba[o + 2] = c[2]; img.rgba[o + 3] = c[3]; i++; };
    if (!rle) { for (; i < total && p + bytes <= b.length;) { put(px(p)); p += bytes; } }
    else {
      while (i < total && p < b.length) {
        const hdr = b[p++], n = (hdr & 127) + 1;
        if (hdr & 128) { const c = px(p); p += bytes; for (let k = 0; k < n && i < total; k++) put(c); }
        else for (let k = 0; k < n && i < total; k++) { put(px(p)); p += bytes; }
      }
    }
    if (bpp === 32 && (desc & 15) === 0) for (let k = 3; k < img.rgba.length; k += 4) img.rgba[k] = 255; // sin bits de alfa declarados
    return img;
  }

  /* ---------------- PCX ---------------- */
  function decodePcx(b) {
    if (b[0] !== 10 || b[2] !== 1) throw bad('PCX no válido');
    const bpp = b[3], x0 = u16(b, 4, true), y0 = u16(b, 6, true), x1 = u16(b, 8, true), y1 = u16(b, 10, true);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, planes = b[65], bpl = u16(b, 66, true);
    const img = canvasOf(w, h);
    let p = 128;
    const line = new Uint8Array(bpl * planes);
    let pal = null;
    if (bpp === 8 && planes === 1 && b[b.length - 769] === 12) { pal = b.subarray(b.length - 768); }
    else if (bpp <= 4 || (bpp === 1 && planes <= 4)) pal = b.subarray(16, 64);
    for (let y = 0; y < h; y++) {
      for (let k = 0; k < line.length;) {
        let c = b[p++]; let run = 1;
        if ((c & 0xc0) === 0xc0) { run = c & 0x3f; c = b[p++]; }
        for (let r = 0; r < run && k < line.length; r++) line[k++] = c;
      }
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        let rgb;
        if (bpp === 8 && planes === 3) rgb = [line[x], line[bpl + x], line[2 * bpl + x]];
        else if (bpp === 8 && planes === 1) rgb = pal ? [pal[line[x] * 3], pal[line[x] * 3 + 1], pal[line[x] * 3 + 2]] : [line[x], line[x], line[x]];
        else { // 1/2/4 bits por plano
          let idx = 0;
          for (let pl = 0; pl < planes; pl++) { const bit = bpp === 1 ? (line[pl * bpl + (x >> 3)] >> (7 - (x & 7))) & 1 : 0; idx |= bit << pl; }
          if (bpp === 4 && planes === 1) idx = (x & 1) ? line[x >> 1] & 15 : line[x >> 1] >> 4;
          rgb = pal ? [pal[idx * 3], pal[idx * 3 + 1], pal[idx * 3 + 2]] : (idx ? [255, 255, 255] : [0, 0, 0]);
        }
        img.rgba[o] = rgb[0]; img.rgba[o + 1] = rgb[1]; img.rgba[o + 2] = rgb[2]; img.rgba[o + 3] = 255;
      }
    }
    return img;
  }

  /* ---------------- XBM / XPM / WBMP ---------------- */
  function decodeXbm(text) {
    const w = +(/_width\s+(\d+)/.exec(text) || [])[1], h = +(/_height\s+(\d+)/.exec(text) || [])[1];
    const m = /\{([\s\S]*?)\}/.exec(text);
    if (!w || !h || !m) throw bad('XBM no válido');
    const bytes = (m[1].match(/0x[0-9a-fA-F]+|\d+/g) || []).map((v) => +v);
    const rb = (w + 7) >> 3, img = canvasOf(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const bit = (bytes[y * rb + (x >> 3)] >> (x & 7)) & 1, v = bit ? 0 : 255, o = (y * w + x) * 4; img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = v; img.rgba[o + 3] = 255; }
    return img;
  }
  const NAMED = { black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], lime: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255], gray: [190, 190, 190], grey: [190, 190, 190], orange: [255, 165, 0], purple: [160, 32, 240], brown: [165, 42, 42], pink: [255, 192, 203], navy: [0, 0, 128], maroon: [176, 48, 96] };
  function xpmColor(s) {
    s = s.trim();
    if (/^none$/i.test(s)) return [0, 0, 0, 0];
    let m = /^#([0-9a-f]{6})$/i.exec(s); if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 255];
    m = /^#([0-9a-f]{12})$/i.exec(s); if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(4, 6), 16), parseInt(m[1].slice(8, 10), 16), 255];
    m = /^#([0-9a-f]{3})$/i.exec(s); if (m) return m[1].split('').map((c) => parseInt(c + c, 16)).concat(255);
    const n = NAMED[s.toLowerCase()];
    return n ? n.concat(255) : [128, 128, 128, 255];
  }
  function decodeXpm(text) {
    const strs = []; const re = /"((?:[^"\\]|\\.)*)"/g; let m;
    while ((m = re.exec(text))) strs.push(m[1]);
    const [w, h, nc, cpp] = (strs[0] || '').trim().split(/\s+/).map(Number);
    if (!(w > 0 && h > 0 && nc > 0 && cpp > 0)) throw bad('XPM no válido');
    const cmap = {};
    for (let i = 1; i <= nc; i++) {
      const s = strs[i] || ''; const key = s.slice(0, cpp);
      const mc = /\b[cgm]\s+(#[0-9a-fA-F]+|\S+)/.exec(s.slice(cpp)) || /\bc\s+(\S+)/.exec(s.slice(cpp));
      cmap[key] = xpmColor(mc ? mc[1] : 'none');
    }
    const img = canvasOf(w, h);
    for (let y = 0; y < h; y++) { const row = strs[nc + 1 + y] || ''; for (let x = 0; x < w; x++) { const c = cmap[row.substr(x * cpp, cpp)] || [0, 0, 0, 0], o = (y * w + x) * 4; img.rgba[o] = c[0]; img.rgba[o + 1] = c[1]; img.rgba[o + 2] = c[2]; img.rgba[o + 3] = c[3]; } }
    return img;
  }
  function decodeWbmp(b) {
    let p = 0;
    const mb = () => { let v = 0, c; do { c = b[p++]; v = (v << 7) | (c & 127); } while (c & 128 && p < b.length); return v; };
    if (mb() !== 0) throw bad('WBMP: solo tipo 0');
    p++; // cabecera fija
    const w = mb(), h = mb(), rb = (w + 7) >> 3, img = canvasOf(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = (b[p + y * rb + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0, o = (y * w + x) * 4; img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = v; img.rgba[o + 3] = 255; }
    return img;
  }

  /* ---------------- FITS ---------------- */
  function decodeFits(b) {
    const cards = ({} as Record<string, any>); let p = 0, done = false;
    while (!done && p + 2880 <= b.length) {
      for (let i = 0; i < 36; i++) {
        const c = ascii(b, p + i * 80, 80);
        const k = c.slice(0, 8).trim();
        if (k === 'END') { done = true; break; }
        if (c[8] === '=') cards[k] = c.slice(10).split('/')[0].trim();
      }
      p += 2880;
    }
    const bitpix = +cards.BITPIX, w = +cards.NAXIS1, h = +cards.NAXIS2, naxis = +cards.NAXIS;
    if (!(naxis >= 2) || !(w > 0 && h > 0)) throw bad('FITS sin imagen 2D');
    const bz = parseFloat(cards.BZERO || '0'), bs = parseFloat(cards.BSCALE || '1');
    const bytes = Math.abs(bitpix) / 8, dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const vals = new Float64Array(w * h);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < w * h; i++) {
      const o = p + i * bytes; let v;
      if (bitpix === 8) v = b[o]; else if (bitpix === 16) v = dv.getInt16(o); else if (bitpix === 32) v = dv.getInt32(o); else if (bitpix === -32) v = dv.getFloat32(o); else if (bitpix === -64) v = dv.getFloat64(o); else throw bad('BITPIX no soportado');
      v = v * bs + bz; vals[i] = v;
      if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    const img = canvasOf(w, h), span = hi - lo || 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = vals[(h - 1 - y) * w + x], g = clamp8(isFinite(v) ? (v - lo) * 255 / span : 0), o = (y * w + x) * 4; img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = g; img.rgba[o + 3] = 255; } // FITS: origen abajo-izquierda
    return img;
  }

  /* ---------------- Radiance HDR (RGBE) ---------------- */
  function decodeHdr(b) {
    let p = 0;
    const line = () => { let s = ''; while (p < b.length && b[p] !== 10) s += String.fromCharCode(b[p++]); p++; return s; };
    if (!/^#\?(RADIANCE|RGBE)/.test(line())) throw bad('HDR no válido');
    for (let l; (l = line()) !== '' && p < b.length;) { /* cabecera hasta línea vacía */ }
    const res = /([-+])Y\s+(\d+)\s+([-+])X\s+(\d+)/.exec(line());
    if (!res) throw bad('HDR sin resolución');
    const h = +res[2], w = +res[4], flipY = res[1] === '+', flipX = res[3] === '-';
    const img = canvasOf(w, h), row = new Uint8Array(w * 4);
    for (let y = 0; y < h; y++) {
      if (w >= 8 && w < 32768 && b[p] === 2 && b[p + 1] === 2 && !(b[p + 2] & 128)) { // RLE nuevo: cuatro canales por línea
        p += 4;
        for (let c = 0; c < 4; c++) for (let x = 0; x < w;) { let n = b[p++]; if (n > 128) { n -= 128; const v = b[p++]; while (n-- > 0 && x < w) row[(x++) * 4 + c] = v; } else while (n-- > 0 && x < w) row[(x++) * 4 + c] = b[p++]; }
      } else for (let x = 0; x < w; x++) { row[x * 4] = b[p++]; row[x * 4 + 1] = b[p++]; row[x * 4 + 2] = b[p++]; row[x * 4 + 3] = b[p++]; }
      const yy = flipY ? h - 1 - y : y;
      for (let x = 0; x < w; x++) {
        const e = row[x * 4 + 3], f = e ? Math.pow(2, e - 136) : 0, xx = flipX ? w - 1 - x : x, o = (yy * w + xx) * 4;
        img.rgba[o] = tone(row[x * 4] * f); img.rgba[o + 1] = tone(row[x * 4 + 1] * f); img.rgba[o + 2] = tone(row[x * 4 + 2] * f); img.rgba[o + 3] = 255;
      }
    }
    return img;
  }

  /* ---------------- PSD (imagen compuesta aplanada) ---------------- */
  function decodePsd(b) {
    if (ascii(b, 0, 4) !== '8BPS' || u16(b, 4) !== 1) throw bad('PSD no válido (¿PSB?)');
    const ch = u16(b, 12), h = u32(b, 14), w = u32(b, 18), depth = u16(b, 22), mode = u16(b, 24);
    if (![1, 3].includes(mode)) throw bad('PSD: solo modos Gris y RGB en el navegador');
    if (![8, 16].includes(depth)) throw bad('PSD: profundidad no soportada');
    let p = 26;
    for (let s = 0; s < 3; s++) p += 4 + u32(b, p); // modo de color, recursos, capas
    const comp = u16(b, p); p += 2;
    const img = canvasOf(w, h), bps = depth / 8, planes = [];
    const rowLen = w * bps;
    if (comp === 0) { for (let c = 0; c < ch; c++) { planes.push(b.subarray(p, p + rowLen * h)); p += rowLen * h; } }
    else if (comp === 1) {
      let counts = p; p += ch * h * 2;
      for (let c = 0; c < ch; c++) {
        const plane = new Uint8Array(rowLen * h);
        for (let y = 0; y < h; y++) {
          const cnt = u16(b, counts); counts += 2;
          const end = p + cnt; let o = y * rowLen, q = p;
          while (q < end && o < (y + 1) * rowLen) { const n = (b[q++] << 24) >> 24; if (n >= 0) { for (let k = 0; k <= n; k++) plane[o++] = b[q++]; } else if (n !== -128) { const v = b[q++]; for (let k = 0; k < 1 - n; k++) plane[o++] = v; } }
          p = end;
        }
        planes.push(plane);
      }
    } else throw bad('PSD: compresión no soportada');
    const val = (c, i) => planes[c][i * bps]; // 16 bits: byte alto
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (mode === 1) { img.rgba[o] = img.rgba[o + 1] = img.rgba[o + 2] = val(0, i); img.rgba[o + 3] = ch >= 2 ? val(1, i) : 255; }
      else { img.rgba[o] = val(0, i); img.rgba[o + 1] = val(1, i); img.rgba[o + 2] = val(2, i); img.rgba[o + 3] = ch >= 4 ? val(3, i) : 255; }
    }
    return img;
  }

  /* ---------------- ICNS (PNG incrustado) ---------------- */
  function decodeIcns(b) {
    if (ascii(b, 0, 4) !== 'icns') throw bad('ICNS no válido');
    let best = null;
    for (let p = 8; p + 8 <= b.length;) {
      const len = u32(b, p + 4);
      if (len < 8) break;
      const d = b.subarray(p + 8, p + len);
      if (d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47) { if (!best || d.length > best.length) best = d; }
      p += len;
    }
    if (!best) throw bad('ICNS sin PNG incrustado (formatos antiguos no soportados)');
    return { png: best };
  }

  /* ---------------- DDS (sin comprimir y DXT1/3/5) ---------------- */
  function c565(v) { return [((v >> 11) & 31) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31]; }
  function decodeDds(b) {
    if (ascii(b, 0, 4) !== 'DDS ') throw bad('DDS no válido');
    const h = u32(b, 12, true), w = u32(b, 16, true), pfFlags = u32(b, 80, true), four = ascii(b, 84, 4), bits = u32(b, 88, true);
    const masks = [u32(b, 92, true), u32(b, 96, true), u32(b, 100, true), u32(b, 104, true)];
    let p = 128, kind = four, dxgi = 0;
    if (four === 'DX10') { dxgi = u32(b, 128, true); p += 20; kind = { 71: 'DXT1', 72: 'DXT1', 74: 'DXT3', 75: 'DXT3', 77: 'DXT5', 78: 'DXT5', 28: 'RGBA', 29: 'RGBA', 87: 'BGRA', 91: 'BGRA' }[dxgi] || 'x'; }
    const img = canvasOf(w, h);
    if (kind === 'DXT1' || kind === 'DXT3' || kind === 'DXT5') {
      const bs = kind === 'DXT1' ? 8 : 16, bw = (w + 3) >> 2, bh = (h + 3) >> 2;
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const o = p + (by * bw + bx) * bs, co = kind === 'DXT1' ? o : o + 8;
        const q0 = u16(b, co, true), q1 = u16(b, co + 2, true), a = c565(q0), c = c565(q1);
        const pal = [a.concat(255), c.concat(255)];
        if (q0 > q1 || kind !== 'DXT1') { pal.push([0, 1, 2].map((i) => (2 * a[i] + c[i]) / 3).concat(255), [0, 1, 2].map((i) => (a[i] + 2 * c[i]) / 3).concat(255)); }
        else pal.push([0, 1, 2].map((i) => (a[i] + c[i]) / 2).concat(255), [0, 0, 0, 0]);
        const bits32 = u32(b, co + 4, true);
        let alpha = null;
        if (kind === 'DXT3') { alpha = (i) => ((b[o + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17; }
        else if (kind === 'DXT5') {
          const a0 = b[o], a1 = b[o + 1], av = [a0, a1];
          if (a0 > a1) for (let i = 1; i <= 6; i++) av.push(((7 - i) * a0 + i * a1) / 7); else { for (let i = 1; i <= 4; i++) av.push(((5 - i) * a0 + i * a1) / 5); av.push(0, 255); }
          let bitsA = 0n; for (let i = 0; i < 6; i++) bitsA |= BigInt(b[o + 2 + i]) << BigInt(8 * i);
          alpha = (i) => av[Number((bitsA >> BigInt(3 * i)) & 7n)];
        }
        for (let i = 0; i < 16; i++) {
          const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
          if (x >= w || y >= h) continue;
          const col = pal[(bits32 >> (2 * i)) & 3], d = (y * w + x) * 4;
          img.rgba[d] = col[0]; img.rgba[d + 1] = col[1]; img.rgba[d + 2] = col[2]; img.rgba[d + 3] = alpha ? alpha(i) : col[3];
        }
      }
      return img;
    }
    if ((pfFlags & 0x40) || kind === 'RGBA' || kind === 'BGRA') { // RGB sin comprimir
      const bytes = (kind === 'RGBA' || kind === 'BGRA') ? 4 : bits / 8;
      const sh = (m) => { if (!m) return -1; let s = 0; while (!((m >>> s) & 1)) s++; return s; };
      const mR = kind === 'RGBA' ? 0xff : kind === 'BGRA' ? 0xff0000 : masks[0], mG = kind === 'x' ? 0 : (kind === 'RGBA' || kind === 'BGRA') ? 0xff00 : masks[1], mB = kind === 'RGBA' ? 0xff0000 : kind === 'BGRA' ? 0xff : masks[2], mA = (kind === 'RGBA' || kind === 'BGRA') ? 0xff000000 : masks[3];
      const ch = (v, m) => { const s = sh(m); if (s < 0) return 255; const max = m >>> s; return ((v >>> s) & max) * 255 / max; };
      for (let i = 0; i < w * h; i++) {
        let v = 0; for (let k = 0; k < bytes; k++) v |= b[p + i * bytes + k] << (8 * k); v >>>= 0;
        const o = i * 4; img.rgba[o] = ch(v, mR); img.rgba[o + 1] = ch(v, mG); img.rgba[o + 2] = ch(v, mB); img.rgba[o + 3] = mA ? ch(v, mA) : 255;
      }
      return img;
    }
    throw bad('DDS: formato de píxel no soportado (' + (four || bits + ' bpp') + ')');
  }

  /** Decodifica por extensión. null = no se sabe hacer aquí (el visor prueba TIFF con UTIF o el servidor). */
  const TEXTUAL = new Set(['xbm', 'xpm']);
  function decode(ext, bytes) {
    ext = String(ext || '').toLowerCase();
    const text = () => new TextDecoder('latin1').decode(bytes);
    switch (ext) {
      case 'pbm': case 'pgm': case 'ppm': case 'pnm': case 'pam': case 'pfm': return decodePnm(bytes);
      case 'tga': return decodeTga(bytes);
      case 'pcx': return decodePcx(bytes);
      case 'xbm': return decodeXbm(text());
      case 'xpm': return decodeXpm(text());
      case 'wbmp': return decodeWbmp(bytes);
      case 'fits': return decodeFits(bytes);
      case 'hdr': return decodeHdr(bytes);
      case 'psd': return decodePsd(bytes);
      case 'icns': return decodeIcns(bytes);
      case 'dds': return decodeDds(bytes);
      default: return null;
    }
  }

  return { images: { decode: decode, decodePnm, decodeTga, decodePcx, decodeXbm, decodeXpm, decodeWbmp, decodeFits, decodeHdr, decodePsd, decodeIcns, decodeDds, MAX_PIXELS, TEXTUAL },
    _u: { u16, u32, ascii, bad, clamp8 } };
});
