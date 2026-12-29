/**
 * Compila src/**.ts → JavaScript en las mismas rutas de siempre (src/app/js/x.ts → app/js/x.js).
 *
 *   bun scripts/build.ts           escribe lo que haya cambiado
 *   bun scripts/build.ts --check   no escribe; sale con código 1 si algún .js está desactualizado
 *
 * Se transpila archivo a archivo (sin empaquetar): la app usa <script> clásicos, carga bajo demanda y CSP estricta.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const CHECK = process.argv.includes('--check');
const transpiler = new Bun.Transpiler({ loader: 'ts', target: 'browser' });
// Bloque del service worker que reescribe stamp-assets: se copia tal cual, porque sus marcas son comentarios.
const STAMP = /\/\* stamp:begin \*\/[\s\S]*?\/\* stamp:end \*\//;
const HOLE = '__lpStampBlock__();';

let stale = 0;
let total = 0;
for await (const rel of new Bun.Glob('{app,assets}/**/*.ts').scan({ cwd: path.join(ROOT, 'src') })) {
  total++;
  const source = readFileSync(path.join(ROOT, 'src', rel), 'utf8');
  const block = source.match(STAMP)?.[0];
  let js = transpiler.transformSync(block ? source.replace(STAMP, () => HOLE) : source);
  if (block) {
    if (!js.includes(HOLE)) throw new Error(`${rel}: se perdió el bloque stamp`);
    js = js.replace(HOLE, () => block);
  }
  const posix = rel.replace(/\\/g, '/');
  js = `// Generado desde src/${posix} con Bun. No editar aquí.\n${js.trimEnd()}\n`;
  const out = path.join(ROOT, posix.replace(/\.ts$/, '.js'));
  // En sw.js las versiones las pone stamp-assets: no cuentan como diferencia.
  const norm = (s: string) => s.replace(STAMP, '');
  if (existsSync(out) && norm(readFileSync(out, 'utf8')) === norm(js)) continue;
  stale++;
  if (!CHECK) {
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, js);
  }
}
console.log(`${total} archivos TypeScript · ${stale} ${CHECK ? 'desactualizados' : 'compilados'}`);
if (CHECK && stale) process.exit(1);
