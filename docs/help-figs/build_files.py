import re,sys
sys.path.insert(0,'.')
from figs import fig
D='../docs/launchpad-main/docs/help/'
s=open(D+'files.html').read()

def sec(lg):
    es=lg=='es'
    if es:
        return f'''<h2 id="convertir">Convertir, comprimir y reducir resolución</h2>
      <p>Las tres opciones <strong>crean una copia</strong>; el archivo original no se modifica. Se abren desde el menú <strong>⋮</strong> de cada fila, con clic derecho en una carpeta, o desde la barra de selección cuando hay varios elementos marcados.</p>
      {fig('menu',lg,'Menú ⋮ de un archivo (izquierda) y de una carpeta (centro). Las opciones que el servidor no admite aparecen desactivadas; el motivo se ve al pasar el ratón.')}
      <h3 id="convertir-uno">Convertir a…</h3>
      {fig('convert',lg,'Diálogo «Convertir archivo»: (1) los formatos se agrupan por tipo; (2) al elegir uno aparece un aviso si hay limitaciones.')}
      <ul>
        <li><strong>Imágenes:</strong> PNG, JPG, ICO, WebP, BMP, GIF y PDF. El ICO incluye varios tamaños (16 a 256 px); al pasar a JPG la transparencia se sustituye por fondo blanco; de un GIF animado solo se convierte el primer fotograma.</li>
        <li><strong>Vídeo:</strong> MP4, MOV, AVI y WebM; también extraer el audio (MP3, WAV, M4A) o crear un GIF de hasta 15 segundos, sin audio.</li>
        <li><strong>Audio:</strong> MP3, WAV, M4A, OGG y FLAC.</li>
        <li><strong>Documentos:</strong> PDF, DOCX, TXT, ODT y HTML. Un documento también puede pasar a PNG o JPG (solo la primera página). De PDF a texto se extrae solo el texto (no sirve con PDF escaneados) y de PDF a DOCX o similar se conservan texto, títulos, listas y negritas, pero no imágenes ni tablas con formato.</li>
        <li><strong>Documentos de Google</strong> (Docs, Hojas, Presentaciones): se exportan a DOCX, XLSX, PPTX, PDF…</li>
      </ul>
      <h3 id="comprimir-uno">Comprimir…</h3>
      {fig('compress',lg,'Diálogo «Comprimir archivo»: (1) tres niveles; (2) el texto bajo los niveles explica qué hace cada uno con este tipo de archivo; (3) imágenes y vídeos conservan su resolución.')}
      <p>Reduce el peso <strong>sin cambiar la resolución</strong>: en imágenes y vídeos solo se recodifica con menos calidad. Si el archivo ya está muy optimizado se avisa y no se crea ninguna copia. Los tipos que no tienen compresión propia se empaquetan en un ZIP.</p>
      <div class="tbl-wrap"><table>
        <thead><tr><th>Nivel</th><th>Imágenes</th><th>PDF</th></tr></thead>
        <tbody>
          <tr><td>Suave</td><td>Calidad alta (≈85 %). PNG: sin pérdida.</td><td>Sin pérdida: recomprime el PDF sin tocar las imágenes.</td></tr>
          <tr><td>Equilibrada</td><td>Calidad media (≈72 %). PNG: sin pérdida.</td><td>Reduce las imágenes a 300 ppp.</td></tr>
          <tr><td>Máxima</td><td>Calidad reducida (≈55 %). PNG: paleta de 256 colores.</td><td>Reduce las imágenes a 150 ppp (pantalla y lectura).</td></tr>
        </tbody>
      </table></div>
      <h3 id="reducir">Reducir resolución</h3>
      {fig('resize',lg,'Diálogo «Reducir resolución»: (1) el rectángulo discontinuo es el original y el azul el resultado, a escala; (2) ancho y alto van enlazados.')}
      <ul>
        <li>Disponible para <strong>imágenes y vídeos</strong>. Al abrirlo, el servidor lee las dimensiones del archivo.</li>
        <li>Escribe el <strong>ancho</strong> o el <strong>alto</strong> en píxeles: el otro se ajusta para mantener la proporción. Debajo ves cuántos píxeles se ahorran respecto al original.</li>
        <li>Valores rápidos: <strong>75 %, 50 % y 25 %</strong> en imágenes; <strong>1080p, 720p, 480p, 360p y 240p</strong> en vídeos (solo los menores que el original).</li>
        <li><strong>Nunca amplía</strong>: el máximo es el tamaño original. En vídeo las medidas se ajustan a números pares.</li>
        <li>Si no se pueden leer las dimensiones, se ofrecen valores predefinidos: 75 / 50 / 25 % o lado mayor de 3840, 1920, 1280 u 800 px en imágenes, y alturas de vídeo de 1080 a 240p.</li>
      </ul>
      <h3 id="audio">Reducir calidad de audio</h3>
      <p>Para MP3, M4A y OGG el menú muestra <em>Reducir calidad (kbps)…</em> en lugar de reducir resolución. No hay previsualización: eliges <strong>320, 256, 192, 160, 128, 96 o 64 kbps</strong>, o escribes otro valor entre 32 y 320. Si el audio ya tiene un bitrate igual o menor, se avisa y no se crea copia. WAV y FLAC no tienen pérdida: conviértelos a MP3 o M4A.</p>
      <h3 id="lote">Varios archivos y carpetas a la vez</h3>
      {fig('batch',lg,'Comprimir una selección: el diálogo (izquierda) y la tarjeta de progreso abajo a la derecha, con (1) el avance del lote y (2) la carpeta resultado resaltada.')}
      <ul>
        <li>Selecciona los elementos y usa <em>Convertir a…</em> o <em>Comprimir…</em> en la barra de selección. Las carpetas se recorren por dentro y conservan su estructura.</li>
        <li>Todo el resultado va a una <strong>carpeta nueva</strong> dentro de la carpeta actual: <em>comprimidos</em> (o <em>convertidos</em>); si ya existe, <em>comprimidos (2)</em>, <em>comprimidos (3)</em>…</li>
        <li>Se procesan hasta <strong>300 archivos</strong> por lote, de dos en dos. Si hay más, solo se procesan los primeros 300 y se avisa.</li>
        <li><strong>Convertir varios a un mismo formato:</strong> no hace falta que compartan formato de origen. Cada formato de destino indica cuántos archivos lo admiten (por ejemplo <em>JPG 4/6</em>: PNG, PDF y HTML pueden pasar a JPG). Los que no se pueden convertir se omiten y se te dice cuántos y por qué.</li>
        <li><strong>Comprimir varios:</strong> eliges un único nivel; los archivos sin compresión propia se guardan en ZIP.</li>
        <li><strong>Resumen:</strong> al terminar, la tarjeta muestra cuántos se completaron, cuáles se omitieron (por ejemplo «ya está muy optimizado») y cuáles fallaron, con el motivo. Si cancelas, lo ya creado se queda en Drive. Si no se creó nada, la carpeta vacía se envía a la papelera.</li>
      </ul>
      <h3 id="progreso">Progreso y resultado</h3>
      {fig('dock',lg,'Cada trabajo pasa por cuatro fases en la tarjeta «Conversiones en curso».')}
      <ul>
        <li>La tarjeta aparece abajo a la derecha, donde también se ve la preparación de un ZIP para descargar. Puedes seguir usando la aplicación, pero <strong>no cierres la pestaña</strong> hasta que termine.</li>
        <li>Si el servidor está ocupado, el trabajo queda <em>en cola</em> y se reanuda solo.</li>
        <li><strong>La copia nueva</strong> (archivo o carpeta) aparece resaltada en azul con botones grandes de <em>Descargar</em> y <em>Eliminar</em>. Al salir de la pestaña Archivos y volver, se ve como cualquier otro elemento.</li>
        <li>Qué conversiones hay depende del servidor: las que necesitan ffmpeg (audio y vídeo), las herramientas de PDF o la extensión GD de PHP aparecen desactivadas si faltan.</li>
      </ul>
'''
    return f'''<h2 id="convertir">Convert, compress and reduce resolution</h2>
      <p>All three options <strong>create a copy</strong>; the original file is not modified. They open from each row's <strong>⋮</strong> menu, from a right-click on a folder, or from the selection bar when several items are checked.</p>
      {fig('menu',lg,'⋮ menu of a file (left) and of a folder (center). Options the server does not support appear disabled; hover to see why.')}
      <h3 id="convertir-uno">Convert to…</h3>
      {fig('convert',lg,'“Convert file” dialog: (1) formats are grouped by type; (2) choosing one shows a notice when there are limitations.')}
      <ul>
        <li><strong>Images:</strong> PNG, JPG, ICO, WebP, BMP, GIF and PDF. ICO contains several sizes (16 to 256 px); converting to JPG replaces transparency with a white background; for an animated GIF only the first frame is converted.</li>
        <li><strong>Video:</strong> MP4, MOV, AVI and WebM; you can also extract the audio (MP3, WAV, M4A) or create a GIF of up to 15 seconds, without audio.</li>
        <li><strong>Audio:</strong> MP3, WAV, M4A, OGG and FLAC.</li>
        <li><strong>Documents:</strong> PDF, DOCX, TXT, ODT and HTML. A document can also become PNG or JPG (first page only). PDF to text extracts only the text (it does not work with scanned PDFs), and PDF to DOCX or similar keeps text, headings, lists and bold, but not images or formatted tables.</li>
        <li><strong>Google documents</strong> (Docs, Sheets, Slides) are exported to DOCX, XLSX, PPTX, PDF…</li>
      </ul>
      <h3 id="comprimir-uno">Compress…</h3>
      {fig('compress',lg,'“Compress file” dialog: (1) three levels; (2) the text under the levels explains what each does for this file type; (3) images and videos keep their resolution.')}
      <p>It reduces the weight <strong>without changing the resolution</strong>: images and videos are only re-encoded at lower quality. If the file is already well optimized you get a notice and no copy is created. Types with no compression of their own are packed into a ZIP.</p>
      <div class="tbl-wrap"><table>
        <thead><tr><th>Level</th><th>Images</th><th>PDF</th></tr></thead>
        <tbody>
          <tr><td>Light</td><td>High quality (≈85 %). PNG: lossless.</td><td>Lossless: recompresses the PDF without touching images.</td></tr>
          <tr><td>Balanced</td><td>Medium quality (≈72 %). PNG: lossless.</td><td>Reduces images to 300 dpi.</td></tr>
          <tr><td>Maximum</td><td>Reduced quality (≈55 %). PNG: 256-color palette.</td><td>Reduces images to 150 dpi (screen and reading).</td></tr>
        </tbody>
      </table></div>
      <h3 id="reducir">Reduce resolution</h3>
      {fig('resize',lg,'“Reduce resolution” dialog: (1) the dashed rectangle is the original and the blue one the result, to scale; (2) width and height are linked.')}
      <ul>
        <li>Available for <strong>images and videos</strong>. When opened, the server reads the file's dimensions.</li>
        <li>Type the <strong>width</strong> or the <strong>height</strong> in pixels: the other adjusts to keep the aspect ratio. Below you see how many pixels are saved compared with the original.</li>
        <li>Quick values: <strong>75 %, 50 % and 25 %</strong> for images; <strong>1080p, 720p, 480p, 360p and 240p</strong> for videos (only those smaller than the original).</li>
        <li><strong>It never upscales</strong>: the maximum is the original size. For video, sizes are rounded to even numbers.</li>
        <li>If the dimensions cannot be read, preset values are offered: 75 / 50 / 25 % or longest side of 3840, 1920, 1280 or 800 px for images, and video heights from 1080 to 240p.</li>
      </ul>
      <h3 id="audio">Reduce audio quality</h3>
      <p>For MP3, M4A and OGG the menu shows <em>Reduce quality (kbps)…</em> instead of reduce resolution. There is no preview: pick <strong>320, 256, 192, 160, 128, 96 or 64 kbps</strong>, or type another value between 32 and 320. If the audio already has an equal or lower bitrate you get a notice and no copy is created. WAV and FLAC are lossless: convert them to MP3 or M4A.</p>
      <h3 id="lote">Several files and folders at once</h3>
      {fig('batch',lg,'Compressing a selection: the dialog (left) and the progress card at the bottom right, with (1) batch progress and (2) the highlighted result folder.')}
      <ul>
        <li>Select the items and use <em>Convert to…</em> or <em>Compress…</em> in the selection bar. Folders are scanned inside and keep their structure.</li>
        <li>All results go into a <strong>new folder</strong> inside the current one: <em>compressed</em> (or <em>converted</em>); if it already exists, <em>compressed (2)</em>, <em>compressed (3)</em>…</li>
        <li>Up to <strong>300 files</strong> are processed per batch, two at a time. If there are more, only the first 300 are processed and you are told.</li>
        <li><strong>Converting several to one format:</strong> they do not need to share a source format. Each target format shows how many files support it (for example <em>JPG 4/6</em>: PNG, PDF and HTML can become JPG). Those that cannot be converted are skipped and you are told how many and why.</li>
        <li><strong>Compressing several:</strong> you pick a single level; files with no compression of their own are saved in a ZIP.</li>
        <li><strong>Summary:</strong> when done, the card shows how many completed, which were skipped (for example “already well optimized”) and which failed, with the reason. If you cancel, what was already created stays in Drive. If nothing was created, the empty folder is sent to the trash.</li>
      </ul>
      <h3 id="progreso">Progress and result</h3>
      {fig('dock',lg,'Each job goes through four phases in the “Conversions in progress” card.')}
      <ul>
        <li>The card appears at the bottom right, where ZIP preparation for download also shows. You can keep using the app, but <strong>do not close the tab</strong> until it finishes.</li>
        <li>If the server is busy, the job waits <em>in the queue</em> and resumes by itself.</li>
        <li><strong>The new copy</strong> (file or folder) is highlighted in blue with large <em>Download</em> and <em>Delete</em> buttons. Once you leave the Files tab and come back, it looks like any other item.</li>
        <li>Which conversions exist depends on the server: those needing ffmpeg (audio and video), the PDF tools or PHP's GD extension appear disabled if missing.</li>
      </ul>
'''
# reemplazar secciones antiguas
for lg,(h_old,h_next) in {'es':('<h2>Convertir, comprimir y reducir resolución</h2>','<h2>Permisos</h2>'),'en':('<h2>Convert, compress and reduce resolution</h2>','<h2>Permissions</h2>')}.items():
    a=s.index(h_old); b=s.index(h_next,a)
    s=s[:a]+sec(lg)+'\n      '+s[b:]
# ids y lead + toc
toc={'es':'<nav class="toc" aria-label="Índice"><a href="#navegacion">Navegación</a><a href="#acciones">Acciones</a><a href="#papelera">Papelera</a><a href="#buscar">Buscar y filtrar</a><a href="#compartir">Compartir enlace</a><a href="#convertir">Convertir y comprimir</a><a href="#lote">Varios archivos</a><a href="#permisos">Permisos</a></nav>',
     'en':'<nav class="toc" aria-label="Index"><a href="#navegacion">Navigation</a><a href="#acciones">Actions</a><a href="#papelera">Trash</a><a href="#buscar">Search and filter</a><a href="#compartir">Share link</a><a href="#convertir">Convert and compress</a><a href="#lote">Several files</a><a href="#permisos">Permissions</a></nav>'}
s=s.replace('<p>La pestaña <strong>Archivos</strong> es un explorador de tu Google Drive dentro de Launchpad.</p>','<p class="lead">La pestaña <strong>Archivos</strong> es un explorador de tu Google Drive dentro de Launchpad: navega, sube, descarga, comparte, convierte y comprime sin salir del panel.</p>\n      '+toc['es'])
s=s.replace('<p>The <strong>Files</strong> tab is a Google Drive browser inside Launchpad.</p>','<p class="lead">The <strong>Files</strong> tab is a Google Drive browser inside Launchpad: browse, upload, download, share, convert and compress without leaving the panel.</p>\n      '+toc['en'])
for old,new in [('<h2>Navegación</h2>','<h2 id="navegacion">Navegación</h2>'),('<h2>Acciones</h2>','<h2 id="acciones">Acciones</h2>'),('<h2>Papelera</h2>','<h2 id="papelera">Papelera</h2>'),('<h2>Buscar y filtrar</h2>','<h2 id="buscar">Buscar y filtrar</h2>'),('<h2>Compartir enlace</h2>','<h2 id="compartir">Compartir enlace</h2>'),('<h2>Permisos</h2>','<h2 id="permisos">Permisos</h2>'),
 ('<h2>Navigation</h2>','<h2 id="navegacion">Navigation</h2>'),('<h2>Actions</h2>','<h2 id="acciones">Actions</h2>'),('<h2>Trash</h2>','<h2 id="papelera">Trash</h2>'),('<h2>Search and filter</h2>','<h2 id="buscar">Search and filter</h2>'),('<h2>Share link</h2>','<h2 id="compartir">Share link</h2>'),('<h2>Permissions</h2>','<h2 id="permisos">Permissions</h2>')]:
    s=s.replace(old,new)
# toc duplicates ids between es/en: ok (se oculta uno)
open(D+'files.html','w').write(s)
print(len(s))
