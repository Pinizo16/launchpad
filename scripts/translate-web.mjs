// Traduce con Ollama los textos de la landing y los docs ya compilados (landing/dist).
// Uso: node scripts/translate-web.mjs [--lang=fr] [--dry-run]   (antes: compilar la landing)
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = fileURLToPath(new URL('../landing/', import.meta.url));
const OUT = join(root, 'public/assets/site/i18n');
const NAMES = { en: 'English', 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)', ko: 'Korean', de: 'German', fr: 'French', it: 'Italian', da: 'Danish', ja: 'Japanese', pl: 'Polish', ru: 'Russian', bs: 'Bosnian', ar: 'Arabic', no: 'Norwegian', 'pt-BR': 'Portuguese (Brazil)', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', bn: 'Bengali', el: 'Greek', vi: 'Vietnamese' };
const only = process.argv.find((a) => a.startsWith('--lang='))?.slice(7);
if (only && !NAMES[only]) { console.error('Idioma no válido: ' + only); process.exit(1); }
const DRY = process.argv.includes('--dry-run');
const MODEL = process.env.TRANSLATE_MODEL || 'translategemma';
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const clean = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(parseInt(e.slice(1).replace(/^x/i, '0x'))) : ENT[e] ?? m)).replace(/\s+/g, ' ').trim();
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

// texto -> idioma de origen. En los docs bilingües se usa solo el bloque en inglés.
const texts = new Map();
function extract(html) {
  const bilingual = html.includes('data-i18n-en');
  const stack = [];
  const add = (raw) => {
    const t = clean(raw), inEn = stack.some((e) => e.en);
    if (!/\p{L}{2}/u.test(t) || stack.some((e) => e.no) || stack.some((e) => e.es && bilingual)) return;
    texts.set(t, inEn ? 'English' : 'Spanish');
  };
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg|pre|code)\b[\s\S]*?<\/\1>/gi, '');
  for (const [tok] of body.matchAll(/<[^>]+>|[^<]+/g)) {
    if (tok[0] !== '<') { add(tok); continue; }
    const name = tok.match(/^<\/?([a-z0-9-]+)/i)?.[1]?.toLowerCase();
    if (!name) continue;
    if (tok[1] === '/') { const i = stack.map((e) => e.name).lastIndexOf(name); if (i >= 0) stack.length = i; continue; }
    for (const m of tok.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]*)"/g)) add(m[1]);
    if (!VOID.has(name) && !tok.endsWith('/>')) stack.push({ name, en: /\sdata-i18n-en\b/.test(tok), es: /\sdata-i18n-es\b/.test(tok), no: /\stranslate="no"/.test(tok) });
  }
}

if (!existsSync(join(root, 'dist'))) { console.error('Falta landing/dist: compila antes la landing.'); process.exit(1); }
for (const f of readdirSync(join(root, 'dist'), { recursive: true })) if (f.endsWith('.html')) extract(readFileSync(join(root, 'dist', f), 'utf8'));
mkdirSync(OUT, { recursive: true });
let pending = 0, failed = 0, streak = 0;
for (const lang of only ? [only] : Object.keys(NAMES)) {
  const file = join(OUT, lang + '.json');
  const dict = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const jobs = [...texts].filter(([t, from]) => !dict[t] && from !== NAMES[lang]);
  pending += jobs.length;
  if (DRY) continue;
  let n = 0;
  for (const [text, from] of jobs) {
    const content = `You are a professional ${from} to ${NAMES[lang]} translator. Produce only the ${NAMES[lang]} translation, without explanations. Keep product names unchanged. Please translate the following ${from} text into ${NAMES[lang]}:\n\n\n${text}`;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const r = await fetch('http://127.0.0.1:11434/api/chat', { method: 'POST', signal: AbortSignal.timeout(300000), body: JSON.stringify({ model: MODEL, stream: false, options: { temperature: 0.2, num_ctx: 2048 }, messages: [{ role: 'user', content }] }) });
        if (!r.ok) throw new Error(`Ollama HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
        dict[text] = (await r.json()).message.content.trim();
        streak = 0;
        break;
      } catch (e) {
        console.error(`${lang} intento ${attempt}/3: ${e.message}`);
        if (attempt < 3) await new Promise((ok) => setTimeout(ok, 10000));
        else { failed++; streak++; }
      }
    }
    if (streak >= 5) {
      writeFileSync(file, JSON.stringify(dict, null, 1) + '\n');
      console.error('Demasiados fallos seguidos. Reinicia Ollama y vuelve a lanzar el script: seguirá donde quedó.');
      process.exit(1);
    }
    if (++n % 25 === 0 || n === jobs.length) { writeFileSync(file, JSON.stringify(dict, null, 1) + '\n'); console.log(lang, `${n}/${jobs.length}`); }
  }
}
console.log(DRY ? `Faltan ${pending} textos (${texts.size} distintos en la web)` : `Terminado. Sin traducir: ${failed}`);
