# Conversión, compresión y ZIP en Rust

Port de `_zip.php` y `_convert.php` (rutas `drive/zip-job/*`, `drive/convert/*` y `drive/convert-caps`). El contrato con el cliente es el mismo (`start`, `tick`, `status`, `cancel`, … y los mismos campos), pero el trabajo corre en una **tarea de Tokio** desde `start` en lugar de avanzar por tandas en cada `tick`; `tick` y `status` solo informan del progreso y de cuánto esperar (`waitMs`).

El estado de los trabajos está **en memoria** y los ficheros en el directorio temporal del sistema (`launchpad-zip/`, `launchpad-conv/`). Si el servidor se reinicia, los trabajos en curso se pierden y los temporales se borran al arrancar. En un VPS con una sola instancia es lo esperado; PostgreSQL guarda solo datos permanentes.

## ZIP de carpetas y selecciones (`zip.rs`)

- Inventario recursivo (profundidad 12, hasta 3 000 archivos, 9 GiB por archivo, 800 llamadas a Drive), con nombres únicos en el ZIP.
- ZIP escrito en disco sin compresión y con zip64; cada archivo se descarga en streaming y, si se corta, se **reanuda con `Range`** (hasta 6 reintentos con espera creciente); si falla se omite y se anota en `LEEME-omitidos.txt`.
- Los documentos de Google se exportan a PDF.
- Máximo 2 trabajos por usuario (`429 zip_busy`). Caducidad: listo 30 min, error 10 min, cualquier trabajo 24 h.
- `download` sirve el ZIP con `Range`; `delivered` y `cancel` lo borran.

## Conversión (`convert.rs`)

Flujo: descargar de Drive (o exportar si es un documento de Google) → procesar → subir una **copia** a la misma carpeta (o a la de destino de un lote). Máximo 3 trabajos activos por usuario (`429 conv_busy`); caducidad: terminado o fallido 10 min, cualquier trabajo 6 h. Límites de origen por tipo en MB: imagen 40, documento 30, PDF 60, audio 150, vídeo 400, otros 100, Google 10.

Los programas externos se ejecutan **sin shell** (argumentos separados), con tiempo máximo de 25 min, cancelación y un límite global de procesos simultáneos (`LP_CONV_MAX_PARALLEL`, 2 por defecto). Los nombres de archivo del usuario nunca llegan a una línea de comandos.

| Motor | Programa | Hace |
|---|---|---|
| `ffmpeg` | ffmpeg | Vídeo y audio (convertir, comprimir, reducir) e imágenes (convertir a png/jpg/webp/bmp/gif, comprimir, reducir) |
| `soffice` / `doc2img` | LibreOffice | txt/html/docx/odt → txt/html/docx/odt/pdf y a png/jpg (con poppler o ghostscript) |
| `pdftext` | pdftotext | PDF → txt y html |
| `pdfimg` | pdftoppm o ghostscript | PDF → png/jpg (1.ª página) |
| `pdfcompress` | qpdf o ghostscript | Comprimir PDF |
| `zip` | (propio, deflate) | Comprimir cualquier archivo en ZIP |
| `export` | Drive | Google Docs/Sheets/Slides → docx/xlsx/pptx/pdf/csv/txt/html |

`drive/convert-caps` informa de lo que hay instalado y de qué formatos se pueden convertir, comprimir o reducir; **el cliente solo ofrece lo que anuncia**. Los programas se buscan por `LP_BIN_<NOMBRE>` (p. ej. `LP_BIN_FFMPEG`), `LP_BIN_DIR`, el `PATH` y rutas habituales.

Variables nuevas (opcionales): `LP_BIN_DIR`, `LP_BIN_FFMPEG` (y `_SOFFICE`, `_PDFTOTEXT`, `_PDFTOPPM`, `_GS`, `_QPDF`), `LP_CONV_THREADS` (hilos de ffmpeg, 2 por defecto), `LP_CONV_MAX_PARALLEL`.

## Otras rutas de conversión

`probe` (dimensiones del original a partir de Drive), `plan` (expande carpetas: 6 niveles, 300 archivos, 20 s) y `dest` (crea la carpeta de destino del lote, «comprimidos» / «comprimidos (2)»…, y las subcarpetas).

## No portado todavía

El motor de imágenes con GD y el de documentos escrito en PHP puro:

- Imagen → PDF y destino `.ico`.
- Conversión de documentos **sin LibreOffice**, y PDF → docx/odt.
- Reducción con paleta de color propia en PNG (se usa la paleta de ffmpeg en el nivel alto).
- `probe` no lee la cabecera de la imagen cuando Drive no da las dimensiones.

Por eso `convert-caps` no anuncia esas opciones: sin ffmpeg no se ofrecen conversiones de imagen/vídeo/audio, y sin LibreOffice no se ofrecen conversiones de documentos. Los límites de PHP configurables (`conv_limits_mb`, `conv_max_parallel`, `conv_threads`, `conv_bin`) pasan a constantes o variables de entorno.

## Verificación

Escrito sin poder compilar ni ejecutar. En Windows local, ffmpeg y los demás programas tienen que estar en el `PATH` (o en `LP_BIN_DIR`). Pruebas pendientes: ZIP de una carpeta y de una selección (y cancelarlo), convertir un vídeo y un audio, comprimir y reducir una imagen, convertir un Google Doc a docx y a PDF, convertir un PDF a texto y a imagen, y un lote con carpeta de destino.
