// Traduce con un modelo local de Ollama lo que falte en app/i18n, a partir del inglés.
// Se puede relanzar cuantas veces haga falta: guarda cada 25 textos y solo pide lo pendiente.
//
// Uso (desde la raíz del proyecto):
//   node scripts/translate-i18n.mjs              traduce todos los idiomas
//   node scripts/translate-i18n.mjs --lang=fr    traduce solo un idioma
//   node scripts/translate-i18n.mjs --dry-run    cuenta lo que falta sin traducir
//
// Variables de entorno (opcionales):
//   TRANSLATE_MODEL    modelo de Ollama (por defecto: translategemma)
//   TRANSLATE_NUM_GPU  capas del modelo que van a la GPU (sin definir: decide Ollama)
//   TRANSLATE_NUM_CTX  tamaño de contexto (por defecto: 2048)
//   OLLAMA_URL         servidor de Ollama (por defecto: http://127.0.0.1:11434)

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';

const DIR = new URL('../app/i18n/', import.meta.url);
const OVERRIDES = new URL('./i18n-overrides.json', import.meta.url);

const NAMES = {
  'zh-CN': ['Chinese', 'zh-Hans'], 'zh-TW': ['Chinese', 'zh-Hant'], ko: ['Korean'], de: ['German'],
  fr: ['French'], it: ['Italian'], da: ['Danish'], ja: ['Japanese'], pl: ['Polish'], ru: ['Russian'],
  bs: ['Bosnian'], ar: ['Arabic'], no: ['Norwegian', 'nb'], 'pt-BR': ['Portuguese', 'pt-BR'],
  th: ['Thai'], tr: ['Turkish'], uk: ['Ukrainian'], bn: ['Bengali'], el: ['Greek'], vi: ['Vietnamese'],
};

const only = process.argv.find((a) => a.startsWith('--lang='))?.slice(7);
if (only && !NAMES[only]) { console.error('Idioma no válido: ' + only); process.exit(1); }
const LANGS = only ? [only] : Object.keys(NAMES);

const MODEL = process.env.TRANSLATE_MODEL || 'translategemma';
const OLLAMA = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434') + '/api/chat';
const NUM_CTX = +(process.env.TRANSLATE_NUM_CTX || 2048);
const NUM_GPU = process.env.TRANSLATE_NUM_GPU ? +process.env.TRANSLATE_NUM_GPU : undefined;
const TIMEOUT_MS = +(process.env.TRANSLATE_TIMEOUT_MS || 900000);
const DRY = process.argv.includes('--dry-run');

const read = (u) => (existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null);
const save = (u, o) => writeFileSync(u, JSON.stringify(o, null, 1) + '\n');
const marks = (s) => (s.match(/\{\w+\}|<[^>]+>/g) || []).sort().join();
const FIXED = read(OVERRIDES) || {};
let failed = 0, pending = 0;

async function ask(lang, text) {
  const [name, code = lang] = NAMES[lang];
  const content = `You are a professional English (en) to ${name} (${code}) translator. Your goal is to accurately convey the meaning and nuances of the original English text while adhering to ${name} grammar, vocabulary, and cultural sensitivities.\nProduce only the ${name} translation, without any additional explanations or commentary. Please translate the following English text into ${name}:\n\n\n${text}`;
  const options = { temperature: 0.2, num_ctx: NUM_CTX, ...(NUM_GPU !== undefined ? { num_gpu: NUM_GPU } : {}) };
  const r = await fetch(OLLAMA, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, stream: false, options, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`Ollama HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).message.content.trim();
}

// Reintenta una petición hasta 3 veces (por ejemplo, si se atasca o el modelo se reinicia)
async function askWithRetry(lang, text) {
  for (let n = 1; ; n++) {
    try {
      return await ask(lang, text);
    } catch (e) {
      if (n === 3) throw e;
      console.error(`Reintento ${n} tras error: ${e.message}`);
      await new Promise((ok) => setTimeout(ok, n * 5000));
    }
  }
}

// Recorre el árbol inglés y apunta cada texto que falta en el destino
function missing(en, out, jobs, lang) {
  for (const [k, v] of Object.entries(en)) {
    if (v && typeof v === 'object') missing(v, (out[k] ??= Array.isArray(v) ? [] : {}), jobs, lang);
    else if (typeof v !== 'string') out[k] ??= v;
    else if (FIXED[v]?.[lang]) out[k] = FIXED[v][lang];
    else if (out[k] == null) jobs.push({ out, k, v });
  }
}

async function language(lang) {
  mkdirSync(new URL(`${lang}/`, DIR), { recursive: true });
  for (const file of readdirSync(new URL('en/', DIR)).filter((f) => f.endsWith('.json'))) {
    const url = new URL(`${lang}/${file}`, DIR);
    const out = read(url) || {}, jobs = [];
    missing(read(new URL(`en/${file}`, DIR)), out, jobs, lang);
    pending += jobs.length;
    if (DRY) continue;
    save(url, out);
    if (!jobs.length) continue;

    let n = 0;
    for (const j of jobs) {
      try {
        const res = j.v.trim() ? await askWithRetry(lang, j.v) : j.v;
        if (marks(res) === marks(j.v)) j.out[j.k] = res;
        else failed++;
      } catch (e) {
        save(url, out);
        console.error(e.message, '\n¿Está Ollama abierto y el modelo descargado? Relanza el script para continuar.');
        process.exit(1);
      }
      if (++n % 25 === 0 || n === jobs.length) {
        save(url, out);
        console.log(lang, file, `${n}/${jobs.length}`);
      }
    }
  }
}

for (const lang of LANGS) await language(lang);
console.log(DRY ? `Faltan ${pending} textos` : `Terminado. Sin traducir: ${failed}`);
process.exitCode = failed ? 1 : 0;