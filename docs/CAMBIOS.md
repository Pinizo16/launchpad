# CAMBIOS

## 2026-12-26 — Papelera, resolución y documentación

Sin menú de tres puntos en Papelera; la resolución original se muestra también con archivos de cuentas; fuera la nota sobre proporción y calidad; ayuda de Archivos con capturas nuevas.

## 2026-12-26 — Almacenamiento propio y varias cuentas

Detalle en el [README](../README.md#archivos-almacenamiento-y-cuentas-de-drive). Probado con un Drive simulado, no contra Google real. Incluye además un cambio, sin probar contra OpenRouter, para mostrar el motivo real de «Provider returned error».

Estado del trabajo sobre `Launchpad.zip`. Honesto: están hechos los **Bloques 1, 2, 3 y 7** (con una segunda ronda de ajustes de voz); el **Bloque 4 está a medias** (ver `docs/visor.md`) y los Bloques 5 y 6 están pendientes. Además, el **Bloque F** (apariencia, paleta de comandos Ctrl+K y PWA) llegó en otro zip y se unificó con el resto (ver «Unificación de `Archivos.zip`»). Alcance: solo Rust y JS.

**Alcance (decidido el 2026-12-16):** PHP queda fuera. Desde el Bloque 2 solo se toca Rust y JS; `app/api/*.php` ya no se mantiene en paralelo (los arreglos PHP del Bloque 1 se quedan como estaban).

## Entorno de verificación (importante)

- No tengo credenciales de Google Drive ni un navegador contra tu cuenta: **nada de lo que depende de la respuesta real de Drive está verificado en vivo**.
- Herramientas instaladas en el sandbox para poder ejecutar las comprobaciones: PHP 8.3 (apt) y Rust 1.91 (apt; el `cargo 1.75` de apt no compila las dependencias actuales, hace falta ≥ 1.88).
- El zip no traía `.git`: la línea base es el contenido del zip tal cual.
- `npm test` apunta a `tests/*.test.js` pero **no existe la carpeta `tests/`** (0 tests JS). No hay tests PHP.
- Al empezar, `node scripts/stamp-assets.js --check` ya fallaba (`app/index.html` sin sellar): un navegador podía servir JS antiguo. Ya está sellado.
- `stamp-assets.js` solo hashea `app/js/*.js`, `app/css/*.css`, `app/i18n/*.json` (no subcarpetas). Si los bloques 4/7 crean `app/js/viewers/…`, hay que ampliarlo.

## Bloque 1 — Bugs (hecho en código)

### 1.1 Recientes y Destacados vacíos / filtro no válido
Causas reproducidas con tests (fallan con el código original, pasan con el arreglo):
1. `scope=starred|recent` sin otro criterio caía en la guarda «Indica al menos un criterio de búsqueda» → 400 `bad_filter`. Ahora ambos ámbitos cuentan como criterio.
2. `'me' in owners or sharedWithMe = true` iba sin paréntesis y se unía con `and`: se evalúa como `(A and B and C) or D`. Ahora va entre paréntesis.

Decisión documentada: **Recientes = archivos (sin carpetas), `orderBy=modifiedTime desc`**. Las carpetas «cambian» cada vez que se toca su contenido y ensucian la lista. No he adoptado `viewedByMeTime desc` porque no puedo validarlo contra Drive aquí; queda como mejora posible.
`starred = true`, `orderBy=modifiedTime desc` y `fields` con `starred` no los puedo confirmar contra la API real (no hay credenciales).
Frontend: `loadView` en `files-ext.js` es el único punto que llama a `drive/search`, tanto en la primera carga como en «más»; el `scope` se envía en ambas. No hizo falta cambiarlo.

### 1.2 «Cargar más» → «pageToken no válido»
- **Causa más probable (hipótesis fuerte, no verificada contra Drive real):** `drive/list` devolvía a la UI el `nextPageToken` de Google sin filtrar, pero al reenviarlo el validador (`[A-Za-z0-9_\-=+/.~%]`) lo rechazaba. Los tokens de Drive v3 suelen llevar `!` (formato `~!!~…`). Ahora el token se trata como opaco: ASCII imprimible, sin espacios, ≤ 2048 (Rust `drive.rs`, `drive_views.rs`; PHP `lp_drive_page_token`).
- Doble codificación: `getJson` y `driveList` aplican `encodeURIComponent` una sola vez; en servidor `url_with`/`http_build_query` codifican una sola vez. No encontré doble codificación.
- Vistas: `loadView(false)` resetea `S.next`; las peticiones obsoletas se descartan con `S.seq`. Correcto.
- «Mis archivos» (`drive.js`): el botón «Cargar más» solo se creaba en la ruta sin caché; en la ruta con caché faltaba o quedaba uno de otra carpeta. Ahora `syncLoadMore(folderId)` lo centraliza y descarta la respuesta si cambiaste de carpeta.
- Papelera: usa la misma ruta de `files-ext.js`; sin cambios.

### Tests y verificación
- Rust: 5 tests nuevos en `drive_views.rs` (34 en total, todos OK). Con el código original 4 de los 5 fallan (comprobado).
- PHP: script ad hoc que extrae las funciones reales: original 4 fallos, corregido 8/8. No está en el repo (no hay infraestructura de tests PHP).
- JS (`syncLoadMore`): **sin test automático**; solo `node --check`. Necesita prueba manual en el navegador con tu Drive.

Comandos ejecutados (todos OK al final): `cargo check` (4 avisos preexistentes), `cargo test` (34/34), `php -l` sobre 26 ficheros (0 errores), `node --check app/js/drive.js app/js/files-ext.js`, `node scripts/stamp-assets.js --check` (exit 0).

## Bloque 2 — Destacados (estrella) en «Mis archivos» (hecho en código)

**Backend (solo Rust)**
- `drive/list` no pedía ni devolvía `starred`, así que la UI no podía pintar la estrella. Ahora pide el campo y lo devuelve (`list_item`).
- Revisión de `drive/star` (ya existía): (a) compartía la cubeta de límite `trashwrite` (60/10 min) con papelera/restaurar/purgar y se agotaba al alternar estrellas → cubeta propia `star` (120/10 min); (b) un error a mitad de lote abortaba todo y se perdían los resultados → ahora cada id devuelve su resultado, con `error` de Drive cuando falla, y los no procesados (error o 25 s de plazo) vuelven como `ok:false`; (c) el límite de 100 ids sin repetir ya lo aplicaba `body_ids` y se mantiene.

**Frontend (`drive.js`, `files-ext.js`, `app.js`, `index.html`, `styles.css`, i18n es/en)**
- `setStarred(ids, want)`: optimista (la estrella cambia al instante), lotes de 100, reversión **por elemento** si falla o falta en `results`, aviso con recuento; tras un error de red/límite no insiste con los lotes siguientes; ignora ids con petición en curso.
- Fila: estrella rellena junto al nombre (con `aria-label`) y botón de alternar en las acciones. Menú contextual de archivos y de carpetas (`folderMenu` en `files-ext.js`), y botón «Destacar / Quitar de destacados» en la barra de selección múltiple (la etiqueta depende de si **todos** los seleccionados ya lo están). Funciona con carpetas y archivos.
- Limitación: las filas «recién creadas» por una conversión (`fresh-row`) no llevan el botón de estrella en la fila (sí el indicador, el menú contextual y la barra de selección).

**Tests y verificación**
- Rust: 3 tests nuevos (37 en total, todos OK): `list_item` conserva `starred`, y `star_item` (ok / error por elemento).
- JS: `tests/drive-star.test.js` (9 tests con `node --test`, primera infraestructura de tests JS del repo): carga el `drive.js` real con un DOM mínimo simulado y cubre optimismo, reversión total y parcial, id ausente de `results`, quitar estrella, lotes de 100 (100/100/30), no insistir tras error y doble clic.
- Los tests de este bloque no se vieron fallar contra el código original (las funciones no existían); su valor es de regresión hacia delante.
- **No verificado:** el flujo real en navegador con tu Drive (aspecto de la estrella, menús, barra de selección, `PATCH starred` real). El test JS usa un DOM simulado, no comprueba el HTML pintado.

## Bloque 3 — Iconos (hecho en código)

**3.1 Catálogo de iconos de carpeta** (`app/js/folder-icons.js`, `app/css/folder-icons.css`, `app/i18n/foldericons.{es,en}.json`)
- 22 categorías (trabajo, estudio, proyectos, documentos, fotos, música, vídeo, finanzas, viajes, código, juegos, salud, hogar, comida, naturaleza, compras, personas, herramientas, ciencia, arte, seguridad…) y **386 iconos distintos**, con buscador (sin distinguir mayúsculas ni acentos, todas las palabras), chips de categoría y etiquetas es/en accesibles.
- Se carga solo al abrir un selector (módulo `foldericons` de `ext.js`); sustituye la rejilla corta en **los tres selectores** (nueva carpeta, cambiar icono, renombrar carpeta). Si el módulo falla queda la rejilla corta de siempre.
- `scripts/gen-folder-icons.py` genera el módulo y los textos y **valida cada nombre contra la lista oficial de Material Symbols** (`--codepoints`), el formato `[a-z0-9_]` y ≤ 32 caracteres (el saneador de `clean.rs` admite 1–40 y con `__rrggbb` quedan 32).

**3.2 `app/js/filetypes.js`** — fuente de verdad única: 344 tipos en 10 categorías con icono, color, etiqueta y capacidades (`prev`, `run`, `conv`, `zip`).
- Detección: nombre especial (Dockerfile, Makefile, .gitignore, .editorconfig, `.env*`) → doble extensión (`tar.gz`, `jats.xml`, `av1.mp4`, `txt.br`…) → extensión → MIME (incluidos los tipos de Google Docs) → genérico **de la categoría** (solo en último extremo el genérico global). `.ts` es TypeScript salvo que Drive lo declare vídeo.
- Sustituye `FILE_KINDS` de `drive.js`. Las vistas Recientes/Destacados/Búsqueda/Papelera (`files-ext.js`) pintaban un `draft` genérico para todo: ahora usan el mismo módulo.
- `docs/archivos-capacidades.md` se **genera** (`node scripts/gen-capabilities.js`). Las columnas de vista previa/intérprete/conversión/compresión son decisiones de diseño de los Bloques 4 y 5, aún sin implementar.
- Interpretación de «icono y color propios»: cada extensión tiene su icono y color resueltos por el módulo (distintos por familia y lenguaje), pero Material Symbols no tiene un glifo por cada extensión: muchos tipos comparten icono y se distinguen por color y etiqueta.

**Tests y verificación**
- `tests/filetypes.test.js`: los 352 elementos del corpus del enunciado se reconocen, en su categoría, sin caer en el genérico global; dobles extensiones, nombres especiales, `.ts`, MIME y coherencia de capacidades. Con `MATERIAL_CODEPOINTS=/ruta/…codepoints npm test` valida además que **todos los iconos existen** en Material Symbols (pasado).
- `tests/folder-icons.test.js`: nombres válidos para el backend, textos es/en completos, búsqueda.
- Fuera del repo (jsdom): el selector montado con las traducciones reales en es y en (búsqueda por «musica»/«playa»/«beach», categorías, selección, `aria-*`, `destroy`).
- **No verificado:** el aspecto en un navegador real (tamaño del selector dentro de cada modal, colores) ni el flujo guardar → recargar contra tu backend.

## Bloque 7 — Modo voz a pantalla completa con esfera (hecho en código)
Documentado en `docs/voz-esfera.md` (diseño, decisiones, **cómo diagnosticar que no sale el botón** y qué no se pudo probar). Resumen: `app/js/ai-voice-orb.js` (`LPVoiceOrb.mount`), overlay en `ai-voicechat.js` reutilizando el bucle existente, `LPVoiceChat.diagnose()`, referencia en `docs/referencias/`.
- Tests en repo: `tests/voice-orb.test.js`, `tests/voicechat.test.js`. Fuera del repo: render real de fotogramas con node-canvas (comparado con la referencia) y pruebas de overlay y de aparición del botón con jsdom (cascada real `ext.js` → `ai-ext.js` → `ai-voice.js` → `ai-voicechat.js`).
- **No probado:** audio y reconocimiento reales en Chrome, FPS en móviles, aspecto en un navegador real.

## Ronda de ajustes de voz (2026-12-17) — hecho
Esfera al hablar ~89 % más lenta (70 → 7 px/s medido), la IA sabe que es una conversación por voz (números en palabras, sin Markdown, sin razonamiento, `<status>` hablado), habla mientras genera y mientras usa herramientas, y se puede interrumpir por voz (con filtro de eco), con botón o tocando la esfera. Detalle y limitaciones en `docs/voz-esfera.md`.

## Bloque 4 — Visor e intérprete (parcial; detalle en `docs/visor.md`)
**Hecho y probado:** detección de entorno local (`LP_ENV`, `LP_SERVER_TOOLS`) con tests; `drive/tools` y `drive/preview` (verificados con ffmpeg, ImageMagick, pandoc y LibreOffice reales); `?as=` seguro en `drive/content`; librerías vendorizadas con receta, licencias y test de humo; analizadores puros verificados contra herramientas de referencia (ImageMagick, openssl, zip/tar, fontTools, ffmpeg…); armazón del visor y 13 visores (imagen, imágenes raras, medios, fuentes, HTML aislado, Google Docs, texto/código, Markdown, hex, certificados, claves privadas, sin vista previa); enrutado de todos los tipos.
**Probado solo con jsdom (no en un navegador real):** el armazón y los visores de texto, hex, certificado y clave privada, el límite de tamaño, la vista parcial con Range y el foco/teclado.
**Sin hacer:** los visores de tree, tabla, subtítulos, tarjetas, listas, RTF, MIDI, G-code, mapa, notebook, PDF, docx, hojas, epub, pptx, sqlite, parquet, npy, office, comprimidos y 3D (los analizadores y librerías ya están); el intérprete 4.2 completo.
**No verificado:** aspecto real en navegador, reproducción real de medios y conversión en vuestro VPS.

## Bloque 5 — Conversión y compresión
Ya existía `convert.rs`/`zip.rs` (cola de trabajos, límites, sin shell). No se ha revisado contra la matriz de capacidades ni se ha tocado.

## Bloque 6 — sin empezar

## Unificación de `Archivos.zip` con `Launchpad-bloque4_1.zip` (2026-12-20)

Había dos líneas de trabajo con un ancestro común (el commit `ef5d23a`, Bloques 1, 2, 3 y 7):
- **bloque4** (con `.git`): ronda de voz, detección de entorno, librerías vendorizadas, analizadores y visor, tests.
- **Archivos**: Bloque F (apariencia, paleta, PWA, service worker), `drive/background-upload`, ayuda con capturas nuevas, `docs/help-shots`, mapa PHP legacy.

Método: fusión **a tres bandas** contra `ef5d23a` (no se sobrescribió nada a ciegas). 61 ficheros solo cambiados por Archivos y 30 solo añadidos por Archivos se copiaron tal cual; 14 solo cambiados por bloque4 se mantuvieron; los 5 cambiados por ambos se fusionaron: `app/js/ext.js`, `app/js/ai.js`, `backend/src/drive.rs` y `backend/src/main.rs` sin conflicto, y `app/index.html` con 2 conflictos que eran solo sellos `?v=` (se mantuvo la lista de A, que añade `shell.css`, y se volvió a sellar).

Decisiones:
- `backend/.env`: el de Archivos traía **credenciales reales** (Google, OpenRouter, claves internas); se conservó el de bloque4, con los valores censurados. Si ese zip se compartió o subió a algún sitio, conviene **rotar** esas claves.
- `docs/CAMBIOS.md` y `docs/voz-esfera.md`: Archivos tenía las versiones anteriores a la ronda de voz y al visor; se conservaron las de bloque4 y se añadió esta sección. `README.md` solo lo había cambiado Archivos (Bloque F), así que se conserva el de Archivos; **no menciona aún el visor ni la detección de entorno** (ver `docs/visor.md`).
- Se vuelve a ejecutar `node scripts/stamp-assets.js`: el hash del `index.html` y del `sw.js` ahora cubre también los ficheros del visor (`viewer.js`, `vw-*.js`, `viewer.css`, `viewer.*.json`), que entran en el precache del service worker.

Verificación hecha sobre el resultado (resumen en el apartado de tests): `node --check` de todo el JS, JSON válidos y paridad es/en, `php -l` de los 24 ficheros PHP, `cargo test`, `npm test` (suite de bloque4 + `tests/shell-integration.test.js`, nuevo) y `stamp-assets.js --check`.

**Sigue sin verificar (igual que antes de unir):** el aspecto en un navegador real de la pestaña Apariencia, la paleta y el visor; la instalación PWA y el aviso de actualización del service worker; `drive/background-upload` contra tu Drive; y las rutas `?as=` y `drive/preview` con las herramientas de tu VPS. Los visores `vw-docs`, `vw-archive` y `vw-3d` siguen registrados en `ext.js` pero sin fichero (pendiente documentado del Bloque 4; `tests/shell-integration.test.js` falla si cambia esa lista).

## Pendiente (sin empezar)
- Bloque 4: visores restantes e intérprete (ver arriba); Bloque 5: revisión contra la matriz; Bloque 6: las cinco propuestas en `docs/` y su implementación.

## Documentación reorganizada (2026-12-22)

- `README.md` pasa a ser una guía del proyecto; la estructura se explica en `docs/ARQUITECTURA.md` y en un README por carpeta.
- Se restaura `backend/.env.example` (estaba borrado en la copia de trabajo) y se le añaden `LP_ENV` y `LP_SERVER_TOOLS`.
- Actualizados el estado de la migración y las notas de capturas.
- Comprobado: `npm test` en una ruta sin espacios (137 correctos, 1 omitido) y `stamp-assets.js --check`. Rust no se ha compilado.
