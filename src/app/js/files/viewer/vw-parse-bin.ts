/**
 * Launchpad — analizadores puros del visor, parte 3: binarios y geometría (sin DOM; tests/vw-parse-bin.test.js).
 *   zip (listar leyendo solo la tabla central y extraer una entrada, con Range), tar, gzip, pem/x509, gcode, off, x3d, geo, midi, font
 * El contenido de un archivo nunca se ejecuta. Toda descompresión tiene un tope de salida (anti «bomba zip»).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPViewParse = Object.assign(root.LPViewParse || {}, factory());
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 4294967296;
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const err = (code, msg) => { const e = new Error(msg); (e as any).code = code; (e as any).lp = true; return e; }; // lp: error propio (los de zlib/streams llevan otros códigos)
  const sizeText = (n) => (n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const utf8 = (b) => new TextDecoder('utf-8', { fatal: false }).decode(b);
  const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };

  /* ---------------- descompresión con tope ---------------- */
  /** gzip / deflate / deflate-raw con DecompressionStream; si la salida supera `max` bytes se aborta (code 'too_big'). */
  async function inflate(bytes, format, max) {
    max = max || 64 * 1024 * 1024;
    const ds = new DecompressionStream(format || 'deflate-raw');
    const w = ds.writable.getWriter();
    const writing = w.write(bytes).then(() => w.close()).catch(() => {});
    const r = ds.readable.getReader(); const chunks = []; let total = 0;
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        total += value.length;
        if (total > max) { await r.cancel().catch(() => {}); throw err('too_big', 'El contenido descomprimido supera el límite (' + sizeText(max) + ')'); }
        chunks.push(value);
      }
    } catch (e) { if (e && e.lp) throw e; throw err('bad_format', 'Datos comprimidos no válidos'); }
    await writing;
    const out = new Uint8Array(total); let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  const gunzip = (bytes, max) => inflate(bytes, 'gzip', max);

  /* ---------------- ZIP ---------------- */
  const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
  /** Sin la marca UTF-8, muchos zip (Info-ZIP en Linux/macOS) igualmente guardan UTF-8: si es UTF-8 válido se usa; si no, CP437 clásico. */
  function maybeUtf8(b) { let ascii = true; for (let i = 0; i < b.length; i++) if (b[i] > 127) { ascii = false; break; } if (ascii) return latin1(b); try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) { return cp437(b); } }
  const cp437 = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += b[i] < 128 ? String.fromCharCode(b[i]) : CP437[b[i] - 128]; return s; };
  const dosDate = (d, t) => { const y = 1980 + (d >> 9), mo = (d >> 5) & 15, da = d & 31, h = t >> 11, mi = (t >> 5) & 63, s = (t & 31) * 2; return mo && da ? `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}` : ''; };
  const fromBytes = (u8) => (a, b) => Promise.resolve(u8.subarray(a, Math.min(b, u8.length)));

  /**
   * Lista un ZIP leyendo solo el final (directorio central). `getRange(start, end)` → Promise<Uint8Array> (end exclusivo):
   * con un archivo remoto se piden solo esos bytes. Admite ZIP64. → { entries, comment }
   */
  async function zipList(getRange, size, opts) {
    const maxEntries = (opts && opts.maxEntries) || 100000;
    const tailLen = Math.min(size, 65557 + 22);
    const tailStart = size - tailLen;
    const tail = await getRange(tailStart, size);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6) { e = i; break; }
    if (e < 0) throw err('bad_format', 'No es un ZIP válido (no se encuentra el directorio central)');
    let count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
    const comment = utf8(tail.subarray(e + 22, e + 22 + u16(tail, e + 20)));
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) { // ZIP64
      const loc = e - 20;
      if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
        const z64off = u64(tail, loc + 8);
        const z = await getRange(z64off, z64off + 56);
        if (u32(z, 0) !== 0x06064b50) throw err('bad_format', 'ZIP64 dañado');
        count = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48);
      }
    }
    if (cdOff + cdSize > size || cdSize > 256 * 1024 * 1024) throw err('bad_format', 'Directorio central fuera de rango');
    const cd = await getRange(cdOff, cdOff + cdSize);
    const entries = []; let p = 0;
    while (p + 46 <= cd.length && entries.length < maxEntries) {
      if (u32(cd, p) !== 0x02014b50) break;
      const flags = u16(cd, p + 8), method = u16(cd, p + 10), time = u16(cd, p + 12), date = u16(cd, p + 14), crc = u32(cd, p + 16);
      let csize = u32(cd, p + 20), usize = u32(cd, p + 24);
      const nl = u16(cd, p + 28), xl = u16(cd, p + 30), cl = u16(cd, p + 32);
      let off = u32(cd, p + 42);
      const nameBytes = cd.subarray(p + 46, p + 46 + nl);
      let name = flags & 0x800 ? utf8(nameBytes) : maybeUtf8(nameBytes);
      for (let x = p + 46 + nl, xe = x + xl; x + 4 <= xe;) { // campos extra
        const id = u16(cd, x), len = u16(cd, x + 2);
        if (id === 0x7075 && len > 5 && cd[x + 4] === 1) name = utf8(cd.subarray(x + 9, x + 4 + len)); // Info-ZIP «Unicode Path»
        if (id === 1) { let q = x + 4; if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; } if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; } if (off === 0xffffffff) off = u64(cd, q); }
        x += 4 + len;
      }
      entries.push({ name, size: usize, csize, method, offset: off, crc, encrypted: !!(flags & 1), isDir: name.endsWith('/'), mtime: dosDate(date, time) });
      p += 46 + nl + xl + cl;
    }
    return { entries, comment, total: count };
  }
  /** Extrae una entrada (descargando solo su rango). `max` = tope de bytes descomprimidos. */
  async function zipExtract(getRange, entry, max) {
    if (entry.encrypted) throw err('encrypted', 'La entrada está cifrada con contraseña');
    max = max || 64 * 1024 * 1024;
    if (entry.size > max) throw err('too_big', 'La entrada supera el límite de vista previa');
    const h = await getRange(entry.offset, entry.offset + 30);
    if (u32(h, 0) !== 0x04034b50) throw err('bad_format', 'Cabecera local no válida');
    const start = entry.offset + 30 + u16(h, 26) + u16(h, 28);
    const data = await getRange(start, start + entry.csize);
    if (entry.method === 0) return data.slice();
    if (entry.method === 8) return inflate(data, 'deflate-raw', max);
    throw err('unsupported', 'Método de compresión ' + entry.method + ' no soportado en el navegador');
  }

  /* ---------------- TAR (+ .tar.gz) ---------------- */
  /** → { entries: [{ name, size, type, mtime, offset, link }] } ; type: 'file' | 'dir' | 'symlink' | 'other' */
  function tarList(b, maxEntries) {
    maxEntries = maxEntries || 100000;
    const entries = []; let p = 0, longName = null, paxPath = null, paxSize = null;
    const str = (o, n) => { let e = o; while (e < o + n && b[e]) e++; return utf8(b.subarray(o, e)); };
    const oct = (o, n) => { if (b[o] & 0x80) { let v = 0; for (let i = 1; i < n; i++) v = v * 256 + b[o + i]; return v; } const s = str(o, n).trim(); return s ? parseInt(s, 8) : 0; };
    while (p + 512 <= b.length && entries.length < maxEntries) {
      let zero = true; for (let i = 0; i < 512; i++) if (b[p + i]) { zero = false; break; }
      if (zero) break;
      let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : b[p + i];
      if (sum !== oct(p + 148, 8)) throw err('bad_format', 'Cabecera TAR dañada (suma de comprobación)');
      const tf = String.fromCharCode(b[p + 156] || 48);
      let size = paxSize !== null ? paxSize : oct(p + 124, 12);
      let name = str(p, 100); const prefix = str(p + 345, 155);
      if (prefix && str(p + 257, 5) === 'ustar') name = prefix + '/' + name;
      const dataStart = p + 512;
      if (tf === 'L') { longName = utf8(b.subarray(dataStart, dataStart + size)).replace(/\0.*$/, ''); }
      else if (tf === 'x' || tf === 'g') {
        const t = utf8(b.subarray(dataStart, dataStart + size));
        if (tf === 'x') for (const line of t.split('\n')) { const m = /^\d+ (\w+)=(.*)$/.exec(line); if (m) { if (m[1] === 'path') paxPath = m[2]; else if (m[1] === 'size') paxSize = +m[2]; } }
      } else {
        if (longName) { name = longName; longName = null; } else if (paxPath) { name = paxPath; }
        paxPath = null; paxSize = null;
        entries.push({ name, size, type: tf === '5' || name.endsWith('/') ? 'dir' : tf === '0' || tf === '\0' || tf === '7' ? 'file' : tf === '2' || tf === '1' ? 'symlink' : 'other', mtime: oct(p + 136, 12), offset: dataStart, link: tf === '2' || tf === '1' ? str(p + 157, 100) : '' });
      }
      p = dataStart + Math.ceil(size / 512) * 512;
    }
    return { entries };
  }

  /* ---------------- DER / PEM / X.509 ---------------- */
  function derNode(b, o, end) {
    if (o + 2 > end) throw err('bad_format', 'DER truncado');
    const tag = b[o]; let len = b[o + 1], hl = 2;
    if (len & 0x80) { const n = len & 0x7f; if (n < 1 || n > 4 || o + 2 + n > end) throw err('bad_format', 'Longitud DER no válida'); len = 0; for (let i = 0; i < n; i++) len = len * 256 + b[o + 2 + i]; hl = 2 + n; }
    if (o + hl + len > end) throw err('bad_format', 'DER truncado');
    return { tag, cls: tag >> 6, cons: !!(tag & 0x20), num: tag & 0x1f, start: o + hl, len, end: o + hl + len, hdr: o };
  }
  function derKids(b, n) { const k = []; for (let o = n.start; o < n.end;) { const c = derNode(b, o, n.end); k.push(c); o = c.end; } return k; }
  function derOid(b, n) {
    const v = b.subarray(n.start, n.end); if (!v.length) return '';
    const out = [Math.floor(v[0] / 40), v[0] % 40]; let x = 0;
    for (let i = 1; i < v.length; i++) { x = x * 128 + (v[i] & 127); if (!(v[i] & 128)) { out.push(x); x = 0; } }
    return out.join('.');
  }
  function derString(b, n) { const v = b.subarray(n.start, n.end); return n.num === 30 ? new TextDecoder('utf-16be').decode(v) : n.num === 12 ? utf8(v) : latin1(v); }
  function derTime(b, n) {
    const s = latin1(b.subarray(n.start, n.end)); const m = (n.num === 23 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z?$/ : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z?$/).exec(s); if (!m) return s;
    let y = +m[1]; if (n.num === 23) y += y >= 50 ? 1900 : 2000;
    return `${y}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}Z`;
  }
  const derInt = (b, n) => { let s = ''; let i = n.start; while (i < n.end - 1 && b[i] === 0) i++; for (; i < n.end; i++) s += b[i].toString(16).padStart(2, '0'); return s; };
  const OIDS = {
    '2.5.4.3': 'CN', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.5': 'serialNumber', '2.5.4.9': 'street', '2.5.4.12': 'title', '2.5.4.4': 'SN', '2.5.4.42': 'GN', '1.2.840.113549.1.9.1': 'emailAddress', '0.9.2342.19200300.100.1.25': 'DC',
    '1.2.840.113549.1.1.1': 'RSA', '1.2.840.113549.1.1.5': 'sha1WithRSAEncryption', '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption', '1.2.840.113549.1.1.12': 'sha384WithRSAEncryption', '1.2.840.113549.1.1.13': 'sha512WithRSAEncryption', '1.2.840.113549.1.1.10': 'RSASSA-PSS',
    '1.2.840.10045.2.1': 'EC', '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256', '1.2.840.10045.4.3.3': 'ecdsa-with-SHA384', '1.2.840.10045.4.3.4': 'ecdsa-with-SHA512', '1.3.101.112': 'Ed25519', '1.3.101.113': 'Ed448',
    '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521',
    '2.5.29.17': 'subjectAltName', '2.5.29.19': 'basicConstraints', '2.5.29.15': 'keyUsage', '2.5.29.37': 'extKeyUsage',
  };
  function dn(b, n) {
    const out = [];
    for (const rdn of derKids(b, n)) for (const atv of derKids(b, rdn)) { const [o, v] = derKids(b, atv); out.push({ key: OIDS[derOid(b, o)] || derOid(b, o), value: derString(b, v) }); }
    return out;
  }
  const dnText = (list) => list.map((x) => x.key + '=' + x.value).join(', ');
  /** Bloques PEM: [{ label, der }]. */
  function pemBlocks(text) {
    const out = []; const re = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g; let m;
    while ((m = re.exec(String(text)))) { try { const bin = typeof atob === 'function' ? atob(m[2].replace(/[^A-Za-z0-9+/=]/g, '')) : Buffer.from(m[2], 'base64').toString('binary'); const d = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) d[i] = bin.charCodeAt(i); out.push({ label: m[1], der: d }); } catch (_) { out.push({ label: m[1], der: new Uint8Array(0) }); } }
    return out;
  }
  /** ¿Contiene una clave privada? (PEM de cualquier tipo, o DER binario con forma de clave). Nunca se debe mostrar su contenido. */
  function hasPrivateKey(textOrBytes) {
    if (typeof textOrBytes === 'string') return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(textOrBytes) || /-----BEGIN (PGP PRIVATE KEY BLOCK)-----/.test(textOrBytes);
    const t = latin1(textOrBytes.subarray(0, 4096));
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(t) || /-----BEGIN PGP PRIVATE KEY BLOCK-----/.test(t)) return true;
    return textOrBytes[0] === 0x30 && !/-----BEGIN/.test(t) && derLooksPrivate(textOrBytes);
  }
  /**
   * ¿Este DER es una clave privada? Por estructura: PKCS#1 (RSA), SEC1 (EC), PKCS#8 y PKCS#12 empiezan por un INTEGER;
   * PKCS#8 cifrado tiene un OCTET STRING como segundo elemento. Un certificado o una petición (CSR) empiezan por una SEQUENCE
   * y tienen otra SEQUENCE como segundo elemento. Si no se puede analizar, se trata como secreto (la opción prudente).
   */
  function derLooksPrivate(b) {
    try { const top = derNode(b, 0, b.length); if (top.tag !== 0x30) return true; const k = derKids(b, top); if (!k.length) return true; return k[0].tag === 0x02 || (k[1] && k[1].tag === 0x04); } catch (_) { return true; }
  }
  function generalNames(b, n) {
    return derKids(b, n).map((g) => {
      const v = b.subarray(g.start, g.end);
      if (g.cls === 2 && g.num === 2) return { type: 'DNS', value: latin1(v) };
      if (g.cls === 2 && g.num === 1) return { type: 'email', value: latin1(v) };
      if (g.cls === 2 && g.num === 6) return { type: 'URI', value: latin1(v) };
      if (g.cls === 2 && g.num === 7) return { type: 'IP', value: v.length === 4 ? Array.from(v).join('.') : Array.from({ length: v.length / 2 }, (_, i) => ((v[2 * i] << 8) | v[2 * i + 1]).toString(16)).join(':') };
      return { type: 'otro', value: '' };
    });
  }
  /** Decodifica un certificado X.509 (DER). Solo campos públicos. */
  function x509Parse(b) {
    const cert = derNode(b, 0, b.length);
    const [tbs, sigAlg] = derKids(b, cert);
    let k = derKids(b, tbs), i = 0, version = 1;
    if (k[0].cls === 2 && k[0].num === 0) { version = b[derKids(b, k[0])[0].start] + 1; i = 1; }
    const serial = derInt(b, k[i]), tbsSig = derKids(b, k[i + 1]), issuer = dn(b, k[i + 2]);
    const [nb, na] = derKids(b, k[i + 3]), subject = dn(b, k[i + 4]);
    const spki = derKids(b, k[i + 5]), spkiAlg = derKids(b, spki[0]), pkAlg = OIDS[derOid(b, spkiAlg[0])] || derOid(b, spkiAlg[0]);
    const key = ({ algorithm: pkAlg } as Record<string, any>);
    if (pkAlg === 'RSA') { const bits = spki[1]; const rsa = derKids(b, derNode(b, bits.start + 1, bits.end)); const mod = rsa[0]; /* BIT STRING → SEQUENCE { módulo, exponente } */ let s = mod.start; while (b[s] === 0) s++; key.bits = (mod.end - s - 1) * 8 + (32 - Math.clz32(b[s])); }
    else if (pkAlg === 'EC') { key.curve = spkiAlg[1] ? (OIDS[derOid(b, spkiAlg[1])] || derOid(b, spkiAlg[1])) : ''; key.bits = { 'P-256': 256, 'P-384': 384, 'P-521': 521 }[key.curve] || 0; }
    else if (pkAlg === 'Ed25519') key.bits = 256; else if (pkAlg === 'Ed448') key.bits = 456;
    const out = { version, serial, signatureAlgorithm: OIDS[derOid(b, tbsSig[0])] || derOid(b, tbsSig[0]), issuer, subject, issuerText: dnText(issuer), subjectText: dnText(subject), notBefore: derTime(b, nb), notAfter: derTime(b, na), publicKey: key, san: [], isCA: null, selfSigned: false };
    out.selfSigned = out.issuerText === out.subjectText;
    const ext = k.find((x) => x.cls === 2 && x.num === 3);
    if (ext) for (const e of derKids(b, derKids(b, ext)[0])) {
      const f = derKids(b, e), oid = OIDS[derOid(b, f[0])] || derOid(b, f[0]), val = f[f.length - 1];
      const inner = derNode(b, val.start, val.end);
      if (oid === 'subjectAltName') out.san = generalNames(b, inner);
      else if (oid === 'basicConstraints') { const kk = derKids(b, inner); out.isCA = !!(kk[0] && kk[0].tag === 1 && b[kk[0].start] !== 0); }
    }
    return out;
  }
  /** Para .crt/.pem/.cer: acepta PEM o DER. → { certs: [...], privateKey: boolean, labels } */
  function certFile(bytes) {
    const text = latin1(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
    if (hasPrivateKey(bytes)) return { certs: [], privateKey: true, labels: pemBlocks(text).map((x) => x.label) };
    const blocks = pemBlocks(text);
    if (blocks.length) { const certs = []; const other = []; for (const bl of blocks) { if (/CERTIFICATE$/.test(bl.label) && !/REQUEST/.test(bl.label)) { try { certs.push(x509Parse(bl.der)); } catch (e) { certs.push({ error: e.message }); } } else other.push(bl.label); } return { certs, privateKey: false, labels: blocks.map((x) => x.label), other }; }
    if (bytes[0] === 0x30) { try { return { certs: [x509Parse(bytes)], privateKey: false, labels: ['CERTIFICATE'] }; } catch (e) { return { certs: [], privateKey: false, labels: [], error: e.message }; } }
    return { certs: [], privateKey: false, labels: [] };
  }

  /* ---------------- G-code ---------------- */
  /** → { layers: [{ z, segs: [x0,y0,x1,y1,…] }], bbox:{minX,maxX,minY,maxY,maxZ}, moves, truncated } (solo movimientos con extrusión) */
  function gcodeParse(text, opts) {
    const maxSegs = (opts && opts.maxSegs) || 400000;
    const layers = []; let layer = null, x = 0, y = 0, z = 0, e = 0, abs = true, absE = true, segs = 0, moves = 0, truncated = false;
    const bb = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, maxZ: 0 };
    const ensure = () => { if (!layer || layer.z !== z) { layer = { z, segs: [] }; layers.push(layer); } };
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.split(';')[0].trim();
      if (!line) continue;
      const m = /^([GM])(\d+)/i.exec(line); if (!m) continue;
      const code = m[1].toUpperCase() + +m[2];
      if (code === 'G90') abs = true; else if (code === 'G91') abs = false; else if (code === 'M82') absE = true; else if (code === 'M83') absE = false;
      else if (code === 'G92') { const em = /E(-?[\d.]+)/i.exec(line); if (em) e = +em[1]; }
      else if (code === 'G0' || code === 'G1') {
        moves++;
        const get = (a) => { const q = new RegExp('\\b' + a + '(-?[\\d.]+)', 'i').exec(line); return q ? +q[1] : null; };
        const nx = get('X'), ny = get('Y'), nz = get('Z'), ne = get('E');
        const px = x, py = y;
        if (nx !== null) x = abs ? nx : x + nx; if (ny !== null) y = abs ? ny : y + ny; if (nz !== null) z = abs ? nz : z + nz;
        let extruding = false;
        if (ne !== null) { extruding = absE ? ne > e : ne > 0; e = absE ? ne : e + ne; }
        if (extruding && (nx !== null || ny !== null)) {
          if (segs >= maxSegs) { truncated = true; continue; }
          ensure(); layer.segs.push(px, py, x, y); segs++;
          bb.minX = Math.min(bb.minX, px, x); bb.maxX = Math.max(bb.maxX, px, x); bb.minY = Math.min(bb.minY, py, y); bb.maxY = Math.max(bb.maxY, py, y); bb.maxZ = Math.max(bb.maxZ, z);
        }
      }
    }
    if (!layers.length) { bb.minX = bb.maxX = bb.minY = bb.maxY = 0; }
    return { layers, bbox: bb, moves, segments: segs, truncated };
  }

  /* ---------------- OFF y X3D → mallas ---------------- */
  /** → { positions: Float32Array, indices: Uint32Array } (caras trianguladas en abanico) */
  function offParse(text) {
    const tokens = String(text).replace(/#.*$/gm, '').trim().split(/\s+/);
    let p = 0;
    const head = tokens[p++] || '';
    if (!/^[CNn4]*OFF$/.test(head)) throw err('bad_format', 'Cabecera OFF no válida');
    if (/^N?C?OFF$/.test(head) === false && head !== 'OFF') { /* variantes con color/normales: se leen igual */ }
    const nv = +tokens[p++], nf = +tokens[p++]; p++; // aristas (ignoradas)
    if (!(nv > 0) || !(nf >= 0) || nv > 5e6 || nf > 1e7) throw err('bad_format', 'Recuentos OFF no válidos');
    const stride = head.startsWith('N') ? 6 : 3, extra = head.includes('C') ? 4 : 0;
    const positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) { positions[i * 3] = +tokens[p]; positions[i * 3 + 1] = +tokens[p + 1]; positions[i * 3 + 2] = +tokens[p + 2]; p += stride + extra; }
    const idx = [];
    for (let f = 0; f < nf; f++) {
      const n = +tokens[p++]; const face = []; for (let k = 0; k < n; k++) face.push(+tokens[p++]);
      if (!(n >= 3) || face.some((v) => !(v >= 0 && v < nv))) throw err('bad_format', 'Cara OFF fuera de rango');
      for (let k = 1; k < n - 1; k++) idx.push(face[0], face[k], face[k + 1]);
      // color opcional al final de la cara (hasta 4 valores): se descarta si no cabe como índice
      while (p < tokens.length && /^[\d.]+$/.test(tokens[p]) && tokens[p].includes('.')) p++;
    }
    return { positions, indices: Uint32Array.from(idx) };
  }
  /** X3D (XML): IndexedFaceSet, IndexedTriangleSet y Box → [{ kind:'mesh'|'box', positions, indices, size, color }] */
  function x3dParse(text) {
    const meshes = []; const t = String(text);
    const attr = (s, n) => { const m = new RegExp('\\b' + n + '\\s*=\\s*"([^"]*)"').exec(s); return m ? m[1] : null; };
    const nums = (s) => (s || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
    const shapes = t.split(/<Shape\b/).slice(1);
    for (const sh of shapes) {
      const body = sh.split('</Shape>')[0];
      const mat = /<Material\b([^>]*)\/?>/.exec(body); const dc = mat ? nums(attr(mat[1], 'diffuseColor')) : [];
      const color = dc.length === 3 ? dc : [0.7, 0.7, 0.75];
      let m = /<IndexedFaceSet\b([^>]*)>/.exec(body);
      if (m) {
        const pt = /<Coordinate\b([^>]*)\/?>/.exec(body); const pos = nums(pt ? attr(pt[1], 'point') : ''), ci = nums(attr(m[1], 'coordIndex')), idx = []; let face = [];
        for (const v of ci) { if (v < 0) { for (let k = 1; k < face.length - 1; k++) idx.push(face[0], face[k], face[k + 1]); face = []; } else face.push(v); }
        for (let k = 1; k < face.length - 1; k++) idx.push(face[0], face[k], face[k + 1]);
        if (pos.length && idx.length) meshes.push({ kind: 'mesh', positions: Float32Array.from(pos), indices: Uint32Array.from(idx), color });
        continue;
      }
      m = /<IndexedTriangleSet\b([^>]*)>/.exec(body);
      if (m) { const pt = /<Coordinate\b([^>]*)\/?>/.exec(body); const pos = nums(pt ? attr(pt[1], 'point') : ''), idx = nums(attr(m[1], 'index')); if (pos.length && idx.length) meshes.push({ kind: 'mesh', positions: Float32Array.from(pos), indices: Uint32Array.from(idx), color }); continue; }
      m = /<Box\b([^>]*)\/?>/.exec(body);
      if (m) { const s = nums(attr(m[1], 'size')); meshes.push({ kind: 'box', size: s.length === 3 ? s : [2, 2, 2], color }); }
    }
    return meshes;
  }

  /* ---------------- mapas: GeoJSON / KML / GPX ---------------- */
  /** → { features: [{ type: 'Point'|'LineString'|'Polygon', coords, name }], bbox: [minLon,minLat,maxLon,maxLat] | null } */
  function geoParse(ext, text) {
    ext = String(ext).toLowerCase(); const feats = [];
    const add = (type, coords, name) => feats.push({ type, coords, name: name || '' });
    const ring = (r) => r.map((c) => [+c[0], +c[1]]);
    const geom = (g, name?) => {
      if (!g) return;
      switch (g.type) {
        case 'Point': add('Point', [[+g.coordinates[0], +g.coordinates[1]]], name); break;
        case 'MultiPoint': g.coordinates.forEach((c) => add('Point', [[+c[0], +c[1]]], name)); break;
        case 'LineString': add('LineString', ring(g.coordinates), name); break;
        case 'MultiLineString': g.coordinates.forEach((l) => add('LineString', ring(l), name)); break;
        case 'Polygon': g.coordinates.forEach((r) => add('Polygon', ring(r), name)); break;
        case 'MultiPolygon': g.coordinates.forEach((pg) => pg.forEach((r) => add('Polygon', ring(r), name))); break;
        case 'GeometryCollection': (g.geometries || []).forEach((x) => geom(x, name)); break;
        default: break;
      }
    };
    if (ext === 'geojson' || ext === 'json') {
      const j = JSON.parse(text);
      const nameOf = (f) => String((f.properties && (f.properties.name || f.properties.title || f.properties.NAME)) || '');
      if (j.type === 'FeatureCollection') (j.features || []).forEach((f) => geom(f.geometry, nameOf(f)));
      else if (j.type === 'Feature') geom(j.geometry, nameOf(j));
      else geom(j);
    } else if (ext === 'kml') {
      const parse = (s) => s.trim().split(/\s+/).map((c) => c.split(',').map(Number)).filter((c) => c.length >= 2 && isFinite(c[0]) && isFinite(c[1]));
      for (const pm of String(text).split(/<Placemark\b/).slice(1)) {
        const name = ((/<name>([\s\S]*?)<\/name>/.exec(pm) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
        const body = pm.split('</Placemark>')[0];
        for (const m of body.matchAll(/<Point>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)) { const c = parse(m[1]); if (c[0]) add('Point', [c[0]], name); }
        for (const m of body.matchAll(/<LineString>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)) add('LineString', parse(m[1]), name);
        for (const m of body.matchAll(/<(?:outerBoundaryIs|innerBoundaryIs)>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)) add('Polygon', parse(m[1]), name);
      }
    } else if (ext === 'gpx') {
      const t = String(text);
      for (const m of t.matchAll(/<wpt\b([^>]*)>([\s\S]*?)<\/wpt>/g)) { const la = /lat="([^"]+)"/.exec(m[1]), lo = /lon="([^"]+)"/.exec(m[1]); if (la && lo) add('Point', [[+lo[1], +la[1]]], ((/<name>([\s\S]*?)<\/name>/.exec(m[2]) || [])[1] || '').trim()); }
      for (const m of t.matchAll(/<trk>([\s\S]*?)<\/trk>/g)) { const name = ((/<name>([\s\S]*?)<\/name>/.exec(m[1]) || [])[1] || '').trim(); for (const seg of m[1].matchAll(/<trkseg>([\s\S]*?)<\/trkseg>/g)) { const pts = [...seg[1].matchAll(/<trkpt\b[^>]*?lat="([^"]+)"[^>]*?lon="([^"]+)"|<trkpt\b[^>]*?lon="([^"]+)"[^>]*?lat="([^"]+)"/g)].map((p) => (p[1] ? [+p[2], +p[1]] : [+p[3], +p[4]])); if (pts.length) add('LineString', pts, name); } }
      for (const m of t.matchAll(/<rte>([\s\S]*?)<\/rte>/g)) { const pts = [...m[1].matchAll(/<rtept\b[^>]*?lat="([^"]+)"[^>]*?lon="([^"]+)"/g)].map((p) => [+p[2], +p[1]]); if (pts.length) add('LineString', pts, ((/<name>([\s\S]*?)<\/name>/.exec(m[1]) || [])[1] || '').trim()); }
    }
    let bbox = null;
    for (const f of feats) for (const c of f.coords) { if (!isFinite(c[0]) || !isFinite(c[1])) continue; if (!bbox) bbox = [c[0], c[1], c[0], c[1]]; else { bbox[0] = Math.min(bbox[0], c[0]); bbox[1] = Math.min(bbox[1], c[1]); bbox[2] = Math.max(bbox[2], c[0]); bbox[3] = Math.max(bbox[3], c[1]); } }
    return { features: feats, bbox };
  }
  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
  /** Proyección Web Mercator ajustada a un lienzo (sin teselas ni servicios de terceros). → { items: [{ type, d|x,y, name }], scale } */
  function geoProject(geo, W, H, pad) {
    pad = pad === undefined ? 24 : pad;
    if (!geo.bbox) return { items: [], scale: 1 };
    const [x0, y0, x1, y1] = geo.bbox; const mx0 = x0 * Math.PI / 180, mx1 = x1 * Math.PI / 180, my0 = mercY(y0), my1 = mercY(y1);
    const dw = Math.max(mx1 - mx0, 1e-9), dh = Math.max(my1 - my0, 1e-9);
    const scale = Math.min((W - 2 * pad) / dw, (H - 2 * pad) / dh) * (dw < 1e-6 || dh < 1e-6 ? 0.0 : 1) || Math.min((W - 2 * pad), (H - 2 * pad)) / 0.02;
    const ox = (W - dw * scale) / 2, oy = (H - dh * scale) / 2;
    const px = (lon) => ox + (lon * Math.PI / 180 - mx0) * scale, py = (lat) => oy + (my1 - mercY(lat)) * scale;
    const items = geo.features.map((f) => {
      if (f.type === 'Point') return { type: 'Point', x: px(f.coords[0][0]), y: py(f.coords[0][1]), name: f.name };
      const d = f.coords.map((c, i) => (i ? 'L' : 'M') + px(c[0]).toFixed(1) + ' ' + py(c[1]).toFixed(1)).join('') + (f.type === 'Polygon' ? 'Z' : '');
      return { type: f.type, d, name: f.name };
    });
    return { items, scale };
  }

  /* ---------------- MIDI ---------------- */
  /** Resumen de un .mid: formato, pistas, notas, duración (con los cambios de tempo) y programas. */
  function midiParse(b) {
    if (latin1(b.subarray(0, 4)) !== 'MThd') throw err('bad_format', 'No es un MIDI (falta MThd)');
    const hl = be32(b, 4), format = be16(b, 8), ntrks = be16(b, 10), div = be16(b, 12);
    if (div & 0x8000) throw err('unsupported', 'MIDI con división SMPTE no soportado');
    let p = 8 + hl; const tracks = []; const tempos = [[0, 500000]]; let endTick = 0;
    for (let t = 0; t < ntrks && p + 8 <= b.length; t++) {
      if (latin1(b.subarray(p, p + 4)) !== 'MTrk') break;
      const len = be32(b, p + 4); let q = p + 8; const end = Math.min(b.length, q + len);
      const tr = { name: '', notes: 0, channels: [], programs: [], events: 0 }; let tick = 0, status = 0; const ch = new Set();
      const vlq = () => { let v = 0, c; do { c = b[q++]; v = (v << 7) | (c & 127); } while (c & 128 && q < end); return v; };
      while (q < end) {
        tick += vlq(); let s = b[q];
        if (s < 0x80) s = status; else { q++; if (s < 0xf0) status = s; }
        tr.events++;
        if (s === 0xff) { const type = b[q++], l = vlq(); if (type === 3 && !tr.name) tr.name = latin1(b.subarray(q, q + l)); if (type === 0x51 && l === 3) tempos.push([tick, (b[q] << 16) | (b[q + 1] << 8) | b[q + 2]]); q += l; if (type === 0x2f) break; }
        else if (s === 0xf0 || s === 0xf7) { q += vlq(); }
        else { const hi = s & 0xf0; const n = hi === 0xc0 || hi === 0xd0 ? 1 : 2; if (hi === 0x90 && b[q + 1] > 0) { tr.notes++; ch.add(s & 15); } if (hi === 0xc0) tr.programs.push(b[q]); q += n; }
      }
      tr.channels = [...ch].sort((a, c) => (a as any) - (c as any)); endTick = Math.max(endTick, tick); tracks.push(tr); p += 8 + len;
    }
    tempos.sort((a, c) => a[0] - c[0]);
    let sec = 0, last = 0, us = 500000;
    for (const [tk, t] of tempos) { if (tk > endTick) break; sec += ((tk - last) * us) / div / 1e6; last = tk; us = t; }
    sec += ((endTick - last) * us) / div / 1e6;
    return { format, tracks, division: div, duration: sec, bpm: Math.round(60000000 / (tempos.length > 1 ? tempos[1][1] : 500000)), notes: tracks.reduce((a, t) => a + t.notes, 0) };
  }

  /* ---------------- fuentes: metadatos y caracteres disponibles ---------------- */
  /** TTF/OTF/TTC/WOFF → { format, family, style, fullName, version, copyright, license, glyphs, unitsPerEm, weight, ranges:[[ini,fin]] } (WOFF2 no: ver `format`). */
  async function fontMeta(b) {
    const sig = latin1(b.subarray(0, 4));
    if (sig === 'wOF2') return { format: 'woff2', family: '', style: '', note: 'woff2' };
    let tables = {}; let format;
    const rd = async (tag) => tables[tag] ? tables[tag]() : null;
    if (sig === 'wOFF') {
      format = 'woff'; const n = be16(b, 12);
      for (let i = 0; i < n; i++) { const o = 44 + i * 20, tag = latin1(b.subarray(o, o + 4)), off = be32(b, o + 4), cl = be32(b, o + 8), ol = be32(b, o + 12); tables[tag] = async () => { const d = b.subarray(off, off + cl); return cl === ol ? d : inflate(d, 'deflate', 32 * 1024 * 1024); }; }
    } else {
      let base = 0; if (sig === 'ttcf') base = be32(b, 12);
      const tag0 = latin1(b.subarray(base, base + 4));
      if (!(tag0 === 'OTTO' || tag0 === 'true' || be32(b, base) === 0x00010000)) throw err('bad_format', 'No es una fuente TrueType/OpenType');
      format = tag0 === 'OTTO' ? 'otf' : sig === 'ttcf' ? 'ttc' : 'ttf';
      const n = be16(b, base + 4);
      for (let i = 0; i < n; i++) { const o = base + 12 + i * 16, tag = latin1(b.subarray(o, o + 4)), off = be32(b, o + 8), len = be32(b, o + 12); tables[tag] = async () => b.subarray(off, off + len); }
    }
    const meta = { format, family: '', style: '', fullName: '', version: '', copyright: '', license: '', glyphs: 0, unitsPerEm: 0, weight: 0, ranges: [] };
    const name = await rd('name');
    if (name) {
      const cnt = be16(name, 2), so = be16(name, 4); const best = {};
      for (let i = 0; i < cnt; i++) {
        const o = 6 + i * 12, plat = be16(name, o), enc = be16(name, o + 2), lang = be16(name, o + 4), id = be16(name, o + 6), len = be16(name, o + 8), off = be16(name, o + 10);
        const raw = name.subarray(so + off, so + off + len);
        const s = plat === 3 || plat === 0 ? new TextDecoder('utf-16be').decode(raw) : latin1(raw);
        const rank = plat === 3 && (lang === 0x409 || lang === 0x40a) ? 3 : plat === 3 ? 2 : 1;
        if (!best[id] || rank > best[id].rank) best[id] = { s, rank };
      }
      const g = (i) => (best[i] ? best[i].s : '');
      meta.family = g(16) || g(1); meta.style = g(17) || g(2); meta.fullName = g(4); meta.version = g(5); meta.copyright = g(0); meta.license = g(13);
    }
    const maxp = await rd('maxp'); if (maxp) meta.glyphs = be16(maxp, 4);
    const head = await rd('head'); if (head) meta.unitsPerEm = be16(head, 18);
    const os2 = await rd('OS/2'); if (os2) meta.weight = be16(os2, 4);
    const cmap = await rd('cmap');
    if (cmap) {
      const n = be16(cmap, 2); let best = null;
      for (let i = 0; i < n; i++) { const plat = be16(cmap, 4 + i * 8), enc = be16(cmap, 6 + i * 8), off = be32(cmap, 8 + i * 8), fmt = be16(cmap, off); if ((plat === 3 && (enc === 10 || enc === 1)) || (plat === 0 && enc >= 3)) { if (!best || fmt === 12 || (best.fmt !== 12 && enc === 10)) best = { off, fmt }; } }
      if (best) {
        const o = best.off; const r = [];
        if (best.fmt === 4) { const sc = be16(cmap, o + 6) / 2; const endO = o + 14, startO = endO + sc * 2 + 2; for (let i = 0; i < sc; i++) { const e = be16(cmap, endO + i * 2), s = be16(cmap, startO + i * 2); if (s !== 0xffff && e >= s) r.push([s, e]); } }
        else if (best.fmt === 12) { const g = be32(cmap, o + 12); for (let i = 0; i < Math.min(g, 20000); i++) { r.push([be32(cmap, o + 16 + i * 12), be32(cmap, o + 20 + i * 12)]); } }
        meta.ranges = r;
      }
    }
    return meta;
  }

  return { zip: { list: zipList, extract: zipExtract, fromBytes }, tar: { list: tarList }, inflate, gunzip,
    der: { parse: derNode }, pem: { blocks: pemBlocks, hasPrivateKey }, x509: { parse: x509Parse, file: certFile },
    gcode: { parse: gcodeParse }, off: { parse: offParse }, x3d: { parse: x3dParse }, geo: { parse: geoParse, project: geoProject }, midi: { parse: midiParse }, font: { meta: fontMeta } };
});
