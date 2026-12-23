# Visor de archivos e intérprete (Bloque 4) — estado y diseño

## Entorno: local frente a producción (VPS 2 de Hostinger)
- `LP_ENV=local|production|auto` (por defecto `auto`): se detecta local si la URI de redirección de Google (o la URL de la app) apunta a localhost/127.0.0.1/[::1]/*.localhost/*.local **y** no hay proxy de confianza ni cookies seguras **y** se escucha en loopback. Escuchar en 127.0.0.1 NO basta: en el VPS el backend también va tras un proxy (tests en `config.rs`).
- `LP_SERVER_TOOLS=auto|on|off` (por defecto `auto` = solo en local): permite las herramientas del servidor para las funciones **nuevas** (vista previa con ffmpeg, ImageMagick, LibreOffice, pandoc, ffprobe). En producción quedan desactivadas hasta que se ponga `on`. La conversión/compresión que ya existía (`convert.rs`, `zip.rs`) no depende de este ajuste.
- `GET /api/drive/tools` informa de entorno, herramientas instaladas (con versión) y qué vistas previas se pueden hacer. `GET /api/drive/preview?id=…&as=image|video|audio|pdf|html|probe` las genera (argumentos en array, tiempo y tamaño máximos, 2 a la vez, directorio temporal que se borra siempre). Probado con las herramientas reales (ffmpeg, ImageMagick, pandoc, LibreOffice).

## Librerías de terceros (`app/vendor`, 5,7 MB, solo bajo demanda)
pdf.js (build *legacy*), mammoth, SheetJS CE, sql.js, fengari, highlight.js (+ lenguajes) y paquetes de three.js, YAML/TOML/Parquet/TIFF y sucrase. Receta reproducible: `scripts/vendor.sh` (versiones exactas); `app/vendor/THIRD_PARTY.md` y `MANIFEST.json` (licencias y SHA-256). El CSP (`script-src 'self'`) impide usar CDN, por eso se sirven desde el mismo origen. Pyodide (Python, MPL-2.0, ~12 MB) **no** está incluido.

## Qué está hecho
- Analizadores puros (sin DOM), verificados contra herramientas de referencia: imágenes raras (25 formatos, píxel a píxel contra ImageMagick), CSV, INI/properties/env, iCalendar, vCard, EML/mbox, subtítulos, listas, RTF, ipynb, hex, ZIP (solo tabla central + Range, ZIP64, cifrado, bomba), TAR/gzip, X.509/PEM (contra openssl), G-code, OFF, X3D, mapas, MIDI, fuentes.
- Armazón `viewer.js` (modal accesible, anterior/siguiente, descarga, Drive, límite 5/25/100/250 MB, progreso, errores con alternativas, respaldo en servidor) y el enrutado de **todos** los tipos (`tests/viewer-route.test.js`).
- Visores implementados: imagen (zoom), imágenes raras (cliente y servidor), vídeo/audio (con conversión en servidor si el navegador no puede), fuentes, HTML aislado, Google Docs, texto/código (resaltado por lenguaje, búsqueda, vista parcial de textos enormes), Markdown, hexadecimal paginado, certificados y claves privadas (no se muestran sin confirmar).
- Activación: el visor antiguo sigue siendo el predeterminado; el nuevo se usa para lo que el antiguo no sabe mostrar. Para probar el nuevo con todo: `localStorage.setItem('lp_viewer_all','1')`.

## Qué falta (los analizadores ya existen, falta la parte visual)
tree (JSON/YAML/TOML/XML/INI), table (CSV/Parquet), subtítulos, tarjetas (ics/vcf/eml/mbox), listas, RTF, MIDI, G-code, mapa SVG, notebook; pdf, docx, hojas, epub, pptx (texto), sqlite, npy, office→pdf; archivos comprimidos (listar/extraer/cbz/gz) y visor 3D. `viewer.js` ya los enruta; `IMPLEMENTED` se amplía al añadirlos.

## 4.2 Intérprete (sin empezar) — hallazgos para el diseño
- Ya existe `app/sandbox/` (iframe aislado, Worker desde `blob:`, CSP `connect-src 'none'`, `unsafe-eval` solo ahí). El intérprete debe construirse sobre eso, no en el origen de la app.
- Pyodide necesita `fetch` (wasm + stdlib) y ese CSP lo bloquea: habría que servir sus ficheros con CORS y una página con CSP propia, o precargar los bytes desde la app. sql.js/Lua/WebAssembly y TypeScript (sucrase) no tienen ese problema.
- C, C++, Rust, Go, Java, PHP, Ruby, shell…: **solo lectura** (no se ejecuta nada en el servidor de producción). Un runner externo (contenedor sin red, límites de CPU/memoria/tiempo) queda como propuesta pendiente.
