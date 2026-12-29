// Traduce todo lo que falte en app/i18n a partir del inglés. Se puede relanzar: solo pide lo pendiente.
// Usa un modelo local con Ollama (sin claves ni coste por uso).
// Uso: node scripts/translate-i18n.mjs [--lang=fr] [--dry-run]
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
const DIR = new URL('../app/i18n/', import.meta.url);
const NAMES = { 'zh-CN': ['Chinese', 'zh-Hans'], 'zh-TW': ['Chinese', 'zh-Hant'], ko: ['Korean'], de: ['German'], fr: ['French'], it: ['Italian'], da: ['Danish'], ja: ['Japanese'], pl: ['Polish'], ru: ['Russian'], bs: ['Bosnian'], ar: ['Arabic'], no: ['Norwegian', 'nb'], 'pt-BR': ['Portuguese', 'pt-BR'], th: ['Thai'], tr: ['Turkish'], uk: ['Ukrainian'], bn: ['Bengali'], el: ['Greek'], vi: ['Vietnamese'] };
const only = process.argv.find((a) => a.startsWith('--lang='))?.slice(7);
if (only && !NAMES[only]) { console.error('Idioma no válido: ' + only); process.exit(1); }
const LANGS = only ? [only] : Object.keys(NAMES);
const MODEL = process.env.TRANSLATE_MODEL || 'translategemma';
const URL_OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434') + '/api/chat';
const DRY = process.argv.includes('--dry-run');
const read = (u) => (existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null);
const marks = (s) => (s.match(/\{\w+\}|<[^>]+>/g) || []).sort().join();
let failed = 0, pending = 0;

async function ask(lang, text) {
  const [name, code = lang] = NAMES[lang];
  const content = `You are a professional English (en) to ${name} (${code}) translator. Your goal is to accurately convey the meaning and nuances of the original English text while adhering to ${name} grammar, vocabulary, and cultural sensitivities.\nProduce only the ${name} translation, without any additional explanations or commentary. Please translate the following English text into ${name}:\n\n\n${text}`;
  const r = await fetch(URL_OLLAMA, { method: 'POST', body: JSON.stringify({ model: MODEL, stream: false, options: { temperature: 0.2 }, messages: [{ role: 'user', content }] }) });
  if (!r.ok) throw new Error(`Ollama HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).message.content.trim();
}

// Recorre el árbol inglés y apunta cada texto que falta en el destino
function missing(en, out, jobs) {
  for (const [k, v] of Object.entries(en)) {
    if (v && typeof v === 'object') missing(v, (out[k] ??= Array.isArray(v) ? [] : {}), jobs);
    else if (typeof v !== 'string') out[k] ??= v;
    else if (out[k] == null) jobs.push({ out, k, v });
  }
}

async function language(lang) {
  mkdirSync(new URL(`${lang}/`, DIR), { recursive: true });
  for (const file of readdirSync(new URL('en/', DIR)).filter((f) => f.endsWith('.json'))) {
    const url = new URL(`${lang}/${file}`, DIR), out = read(url) || {}, jobs = [];
    missing(read(new URL(`en/${file}`, DIR)), out, jobs);
    pending += jobs.length;
    if (DRY || !jobs.length) continue;
    let n = 0;
    for (const j of jobs) {
      try {
        const res = j.v.trim() ? await ask(lang, j.v) : j.v;
        if (marks(res) === marks(j.v)) j.out[j.k] = res;
        else failed++;
      } catch (e) {
        writeFileSync(url, JSON.stringify(out, null, 1) + '\n');
        console.error(e.message, '\n¿Está Ollama abierto y el modelo descargado?');
        process.exit(1);
      }
      if (++n % 25 === 0 || n === jobs.length) {
        writeFileSync(url, JSON.stringify(out, null, 1) + '\n');
        console.log(lang, file, `${n}/${jobs.length}`);
      }
    }
  }
}

for (const lang of LANGS) await language(lang);
console.log(DRY ? `Faltan ${pending} textos` : `Terminado. Sin traducir: ${failed}`);
process.exitCode = failed ? 1 : 0;
