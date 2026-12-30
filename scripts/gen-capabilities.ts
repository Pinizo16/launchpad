#!/usr/bin/env bun
// Genera docs/archivos-capacidades.md a partir de src/app/js/files/filetypes.ts (fuente de verdad; antes, bun run build). Uso: bun scripts/gen-capabilities.ts
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const win: { LPFileTypes?: any } = {};
vm.runInContext(fs.readFileSync(path.join(import.meta.dir, '..', 'app/js/files/filetypes.js'), 'utf8'), vm.createContext({ window: win }));
const F = win.LPFileTypes;

const PREV = (p) => {
  const [k, v] = p.split(':');
  const how = { native: 'Navegador', lib: 'Librería JS/WASM', server: 'Servidor', text: 'Texto (resaltado)', hex: 'Visor hexadecimal', cert: 'Certificado decodificado', secret: 'No se renderiza (clave privada)', none: 'No posible' }[k] || k;
  return v ? `${how} · ${v}` : how;
};
const RUN = { '': '—', js: 'Ejecutar (Worker/iframe sandbox)', ts: 'Transpilar y ejecutar (sandbox)', python: 'Pyodide (WASM)', html: 'iframe sandbox', sql: 'sql.js en memoria', lua: 'fengari', wasm: 'Instanciar y listar exports', readonly: 'Solo lectura (ver decisión)' };
const ZIP = (z) => z.map((x) => ({ zip: 'zip', targz: 'tar.gz', '7z': '7z', extract: 'descomprimir', 'recompress:image': 'recomprimir (calidad/tamaño)', 'recompress:audio': 'recomprimir (bitrate)', 'recompress:video': 'recomprimir (CRF/resolución)', 'recompress:pdf': 'optimizar PDF' }[x] || x)).join(', ');
const ORDER = F.CATEGORIES;
const CAT_ES = { audio: 'Audio', code: 'Código', archive: 'Comprimidos', data: 'Datos', document: 'Documentos', font: 'Fuentes', image: 'Imágenes', model3d: 'Modelos 3D', other: 'Otros / binarios', video: 'Vídeo' };
const rows = F.all();
let md = `# Matriz de capacidades por tipo de archivo

> **Generado** con \`bun scripts/gen-capabilities.ts\` a partir de \`src/app/js/files/filetypes.ts\` (fuente de verdad). No editar a mano.
> Las columnas de vista previa, intérprete, conversión y compresión son **decisiones de diseño** para los Bloques 4 y 5: hoy solo el icono y la
> categoría están implementados en la interfaz.

Total: **${rows.length}** tipos en ${ORDER.length} categorías.

## Decisiones

- **Vista previa**: lo que el navegador reproduce de forma nativa se usa tal cual; el resto, librería JS/WASM cargada bajo demanda (módulos separados) y, si no hay una razonable, conversión en servidor (ffmpeg, ImageMagick, pandoc, LibreOffice) solo si la herramienta existe en el VPS; si no, mensaje claro y descarga.
- **Contenido de terceros** siempre en \`iframe sandbox\` o Worker; nunca HTML/JS del archivo en el origen de la app.
- **Claves privadas** (\`.key\` y \`.pem\` privados): se avisa y no se renderiza el contenido por defecto.
- **Intérprete**: solo lo que corre aislado en el navegador (JS, TS transpilado, Python con Pyodide, HTML/CSS, SQL en memoria, Lua, WebAssembly). C, C++, Rust, Go, Java, PHP, Ruby, shell y similares quedan **solo lectura**: no se ejecuta nada en el servidor de producción. Un runner externo (contenedor sin red, límites de CPU/memoria/tiempo) se evaluará en el Bloque 4.2 como propuesta con pros/contras y coste.
- **Conversión/compresión**: se decide por formato si corre en cliente (WASM, sin subir nada) o en servidor (cola con estado, límites, directorio temporal aislado, argumentos en array y nunca shell con entrada del usuario).
`;
for (const cat of ORDER) {
  const list = rows.filter((r) => r.cat === cat).sort((a, b) => a.key.localeCompare(b.key));
  md += `\n## ${CAT_ES[cat]} (${list.length})\n\n| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |\n|---|---|---|---|---|---|---|---|\n`;
  for (const r of list) {
    const key = r.key.charAt(0) === '@' ? r.label : '.' + r.key;
    md += `| \`${key}\` | ${r.label} | \`${r.icon}\` | \`#${r.color}\` | ${PREV(r.prev)} | ${RUN[r.run] || r.run} | ${r.conv.join(', ') || '—'} | ${ZIP(r.zip)} |\n`;
  }
}
const out = path.join(import.meta.dir, '..', 'docs', 'archivos-capacidades.md');
fs.writeFileSync(out, md);
console.log('escrito', path.relative(process.cwd(), out), rows.length, 'tipos');
