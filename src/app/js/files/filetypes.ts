/**
 * Launchpad — tipos de archivo: FUENTE DE VERDAD de iconos, categorías y capacidades (Bloques 3, 4 y 5).
 *   LPFileTypes.info(nombre, mime?) → { key, ext, cat, icon, color, label, prev, run, conv, zip, known }
 *   LPFileTypes.CATEGORIES, LPFileTypes.all() → una entrada por extensión conocida
 *
 * Detección (en este orden): nombre especial (Dockerfile, Makefile, .gitignore, .env…) → doble extensión (tar.gz, jats.xml,
 * av1.mp4, txt.br…) → última extensión → MIME → genérico de la categoría. Un tipo sin icono propio cae en el genérico de su
 * categoría y solo en último extremo en el genérico global.
 *
 * Campos de capacidades (son DECISIONES de diseño del Bloque 4/5; docs/archivos-capacidades.md se genera de aquí con
 * `node scripts/gen-capabilities.js`):
 *   prev  → 'native:<visor>' (el navegador) | 'lib:<visor>' (librería JS/WASM bajo demanda) | 'server:<herramienta>' | 'text' | 'hex' | 'none'
 *   run   → 'js' | 'ts' | 'python' | 'html' | 'sql' | 'lua' | 'wasm' | 'readonly' | '' (no se ejecuta)
 *   conv  → formatos de destino posibles ([] = ninguno)
 *   zip   → opciones de compresión: 'zip' 'targz' '7z' (empaquetar), 'recompress:<tipo>' (imagen/audio/vídeo), 'extract'
 */
(function () {
  'use strict';

  const CATEGORIES = ['audio', 'code', 'archive', 'data', 'document', 'font', 'image', 'model3d', 'other', 'video'];
  // Genérico por categoría: lo que se usa cuando una extensión no tiene icono propio
  const CAT_DEFAULT = {
    audio: { icon: 'audio_file', color: '8e4ec6' }, code: { icon: 'code', color: '7b8794' }, archive: { icon: 'folder_zip', color: 'f5b800' },
    data: { icon: 'database', color: '0e8fa0' }, document: { icon: 'description', color: '3e63dd' }, font: { icon: 'font_download', color: '7b8794' },
    image: { icon: 'image', color: '12a594' }, model3d: { icon: 'view_in_ar', color: '30a46c' }, other: { icon: 'draft', color: '889096' },
    video: { icon: 'movie', color: 'd6409f' },
  };
  const GENERIC = { icon: 'insert_drive_file', color: '889096' };

  const AUDIO_CONV = ['mp3', 'aac', 'ogg', 'opus', 'flac', 'wav', 'm4a'];
  const IMG_CONV = ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'tiff', 'ico'];
  const VID_CONV = ['mp4', 'webm', 'mkv', 'gif', 'mp3'];
  const DOC_CONV = ['docx', 'odt', 'rtf', 'md', 'html', 'txt', 'epub', 'pdf'];
  const SHEET_CONV = ['xlsx', 'ods', 'csv', 'tsv', 'json'];
  const DATA_CONV = ['json', 'yaml', 'toml', 'xml', 'csv'];
  const PACK = ['zip', 'targz', '7z'];

  const TYPES = {};
  /** Registra extensiones: `rows` = «ext|etiqueta|icono|color» (icono/color opcionales: heredan de `base`). */
  function add(cat, base, rows) {
    rows.split('\n').forEach((line) => {
      line = line.trim();
      if (!line) return;
      const p = line.split('|');
      const key = p[0].trim();
      const def = CAT_DEFAULT[cat];
      TYPES[key] = Object.assign({ cat: cat, icon: def.icon, color: def.color, prev: 'none', run: '', conv: [], zip: PACK.slice(), label: key.toUpperCase() }, base, {
        label: (p[1] || '').trim() || (base.label || key.toUpperCase()),
        icon: (p[2] || '').trim() || base.icon || def.icon,
        color: (p[3] || '').trim() || base.color || def.color,
      });
    });
  }

  /* ---------- audio ---------- */
  const NATIVE_AUDIO = { prev: 'native:audio', conv: AUDIO_CONV, zip: ['recompress:audio'].concat(PACK) };
  const SERVER_AUDIO = { prev: 'server:ffmpeg', conv: AUDIO_CONV, zip: ['recompress:audio'].concat(PACK) };
  add('audio', NATIVE_AUDIO, 'mp3|MP3|music_note|8e4ec6\nm4a|M4A (AAC)|music_note|8e4ec6\naac|AAC|music_note|8e4ec6\nadts|AAC (ADTS)|music_note|8e4ec6\nogg|Ogg Vorbis|music_note|a050d4\noga|Ogg Audio|music_note|a050d4\nopus|Opus|music_note|a050d4\nflac|FLAC|graphic_eq|6e56cf\nwav|WAV|graphic_eq|6e56cf');
  add('audio', SERVER_AUDIO, 'aif|AIFF|graphic_eq|6e56cf\naiff|AIFF|graphic_eq|6e56cf\nm4b|Audiolibro M4B|menu_book|8e4ec6\nmp2|MP2|music_note|8e4ec6\nwma|WMA|music_note|7c66dc\nmka|Matroska Audio|audio_file|8e4ec6\nwv|WavPack|graphic_eq|6e56cf\ntta|TTA|graphic_eq|6e56cf\nac3|Dolby AC-3|surround_sound|7c66dc\neac3|Dolby E-AC-3|surround_sound|7c66dc\ndts|DTS|surround_sound|7c66dc\n3ga|3GPP Audio|phone_android|8e4ec6\nau|Sun AU|audio_file|8e4ec6\nsnd|Sun SND|audio_file|8e4ec6\nra|RealAudio|audio_file|8e4ec6\ncaf|Core Audio|graphic_eq|6e56cf\nw64|Wave64|graphic_eq|6e56cf\nircam|IRCAM|science|8e4ec6\nsf|Sound Font IRCAM|science|8e4ec6\nrso|RSO|audio_file|8e4ec6\nmmf|Yamaha SMAF|ring_volume|8e4ec6\nsbc|SBC (Bluetooth)|bluetooth_audio|8e4ec6\ndfpwm|DFPWM|memory|8e4ec6');
  add('audio', { prev: 'server:ffmpeg', conv: AUDIO_CONV, zip: ['recompress:audio'].concat(PACK) }, 'gsm|GSM|mic|8e4ec6\nspx|Speex|mic|8e4ec6\nvoc|Creative VOC|audio_file|8e4ec6');
  add('audio', { prev: 'lib:midi', conv: [], zip: PACK.slice() }, 'mid|MIDI|piano|7c66dc');
  add('audio', { prev: 'hex', conv: ['wav', 'mp3', 'flac'], zip: PACK.slice() }, 'pcm|PCM sin cabecera|graphic_eq|889096\nraw|Audio RAW|graphic_eq|889096');

  /* ---------- vídeo ---------- */
  const NATIVE_VIDEO = { prev: 'native:video', conv: VID_CONV, zip: ['recompress:video'].concat(PACK) };
  const SERVER_VIDEO = { prev: 'server:ffmpeg', conv: VID_CONV, zip: ['recompress:video'].concat(PACK) };
  add('video', NATIVE_VIDEO, 'mp4|MP4|movie|d6409f\nm4v|M4V|movie|d6409f\nmov|QuickTime|movie|c2338f\nwebm|WebM|smart_display|e5484d\nogv|Ogg Video|movie|d6409f\nmkv|Matroska|video_file|b4308f\nav1.mp4|MP4 (AV1)|movie|d6409f\nhevc.mp4|MP4 (HEVC)|movie|d6409f\nvp9.webm|WebM (VP9)|smart_display|e5484d\nprores.mov|QuickTime (ProRes)|movie|c2338f');
  add('video', SERVER_VIDEO, 'avi|AVI|video_file|b4308f\nwmv|WMV|video_file|b4308f\nasf|ASF|video_file|b4308f\nflv|Flash Video|smart_display|e5484d\nf4v|Flash MP4|smart_display|e5484d\n3gp|3GPP|phone_android|d6409f\n3g2|3GPP2|phone_android|d6409f\nmpg|MPEG|video_file|d6409f\nmpeg|MPEG|video_file|d6409f\nmpe|MPEG|video_file|d6409f\nm1v|MPEG-1|video_file|d6409f\nm2v|MPEG-2|video_file|d6409f\nm2ts|Blu-ray M2TS|hd|d6409f\nmts|AVCHD|hd|d6409f\n@mpegts|MPEG-TS|live_tv|d6409f\nvob|DVD VOB|album|d6409f\nogm|Ogg Media|movie|d6409f\ndivx|DivX|video_file|b4308f\nxvid|Xvid|video_file|b4308f\nrm|RealMedia|video_file|b4308f\nroq|Quake RoQ|sports_esports|d6409f\nmxf|MXF (broadcast)|videocam|b4308f\nnut|NUT|video_file|d6409f\nswf|Flash SWF|smart_display|e5484d\nivf|IVF|video_file|d6409f\nh264|H.264 elemental|movie_edit|d6409f\nh265|H.265 elemental|movie_edit|d6409f\nhevc|HEVC elemental|movie_edit|d6409f');
  add('video', { prev: 'hex', conv: ['mp4'], zip: ['recompress:video'].concat(PACK) }, 'y4m|YUV4MPEG|movie_edit|889096\nyuv|YUV sin cabecera|movie_edit|889096');

  /* ---------- imágenes ---------- */
  const NATIVE_IMG = { prev: 'native:image', conv: IMG_CONV, zip: ['recompress:image'].concat(PACK) };
  add('image', NATIVE_IMG, 'png|PNG|image|12a594\njpg|JPEG|photo|12a594\njpeg|JPEG|photo|12a594\ngif|GIF|gif_box|12a594\nwebp|WebP|image|12a594\navif|AVIF|image|12a594\nbmp|Bitmap|image|12a594\nico|Icono|favorite|12a594\napng|PNG animado|animation|12a594');
  add('image', { prev: 'native:image', conv: ['png'], zip: ['recompress:image'].concat(PACK) }, 'svg|SVG|polyline|12a594\ncur|Cursor|ads_click|12a594');
  add('image', { prev: 'lib:image-decode', conv: IMG_CONV, zip: ['recompress:image'].concat(PACK) }, 'tif|TIFF|photo_library|12a594\ntiff|TIFF|photo_library|12a594\npsd|Photoshop|layers|1f8fd1\ntga|Targa|image|12a594\ndds|DirectDraw Surface|texture|12a594\nhdr|Radiance HDR|hdr_strong|12a594\npcx|PCX|image|12a594\npbm|PBM|image|12a594\npgm|PGM|image|12a594\nppm|PPM|image|12a594\npnm|PNM|image|12a594\npam|PAM|image|12a594\npfm|PFM|image|12a594\nxbm|XBM|image|12a594\nxpm|XPM|image|12a594\nwbmp|WBMP|image|12a594\nfits|FITS (astronomía)|satellite_alt|12a594');
  add('image', { prev: 'server:imagemagick', conv: IMG_CONV, zip: ['recompress:image'].concat(PACK) }, 'jp2|JPEG 2000|photo|12a594\njpc|JPEG 2000 codestream|photo|12a594\nicns|Icono de macOS|apps|12a594\nart|AOL ART|image|12a594\ncin|Cineon|movie_filter|12a594\ndcx|DCX|image|12a594\ndpx|DPX|movie_filter|12a594\ngray|Gris RAW|image|12a594\nim|IM|image|12a594\njng|JNG|image|12a594\nmiff|MIFF|image|12a594\nmng|MNG|animation|12a594\nmsp|Microsoft Paint|brush|12a594\nmtv|MTV|image|12a594\npalm|Palm|image|12a594\npcd|Photo CD|album|12a594\npict|PICT|image|12a594\nrgb|RGB RAW|palette|12a594\nsgi|SGI|image|12a594\nsun|Sun Raster|image|12a594\ntim|PlayStation TIM|sports_esports|12a594\nviff|VIFF|image|12a594\nwpg|WordPerfect Graphics|image|12a594\neps|EPS|draw|12a594\nps|PostScript|draw|12a594');

  /* ---------- documentos ---------- */
  const DOC_BASE = { conv: DOC_CONV };
  add('document', { prev: 'lib:pdfjs', conv: ['png', 'txt'], zip: ['recompress:pdf'].concat(PACK) }, 'pdf|PDF|picture_as_pdf|e5484d');
  add('document', Object.assign({ prev: 'lib:docx' }, DOC_BASE), 'docx|Word|description|3e63dd\ndotx|Plantilla de Word|description|3e63dd\ndoc|Word 97-2003|description|3e63dd\nodt|OpenDocument Texto|description|2e7bd6\nott|Plantilla ODT|description|2e7bd6\nfodt|ODT plano (XML)|description|2e7bd6\nrtf|Texto enriquecido|description|3e63dd');
  add('document', { prev: 'lib:sheet', conv: SHEET_CONV, run: '', zip: PACK.slice() }, 'xlsx|Excel|table_chart|2e9d5b\nxltx|Plantilla de Excel|table_chart|2e9d5b\nxls|Excel 97-2003|table_chart|2e9d5b\nods|OpenDocument Hoja|table_chart|2e9d5b\nfods|ODS plano (XML)|table_chart|2e9d5b');
  add('document', { prev: 'server:libreoffice', conv: ['pdf', 'pptx', 'odp'], zip: PACK.slice() }, 'pptx|PowerPoint|slideshow|f76b15\npotx|Plantilla de PowerPoint|slideshow|f76b15\nppt|PowerPoint 97-2003|slideshow|f76b15\nodp|OpenDocument Presentación|slideshow|f76b15\nodg|OpenDocument Dibujo|draw|f76b15');
  add('document', { prev: 'lib:epub', conv: ['pdf', 'html', 'txt', 'docx'], zip: PACK.slice() }, 'epub|EPUB|auto_stories|b0643c\nfb2|FictionBook|auto_stories|b0643c');
  add('document', { prev: 'lib:markdown', run: '', conv: ['html', 'docx', 'pdf', 'txt', 'epub', 'odt'], zip: PACK.slice() }, 'md|Markdown|markdown|5a6570\nmarkdown|Markdown|markdown|5a6570');
  add('document', { prev: 'native:html-sandbox', run: 'html', conv: ['md', 'docx', 'pdf', 'txt', 'epub', 'odt'], zip: PACK.slice() }, 'html|HTML|html|e5603c\nhtm|HTML|html|e5603c');
  add('document', { prev: 'server:pandoc', conv: ['html', 'docx', 'md', 'txt', 'pdf', 'epub', 'odt'], zip: PACK.slice() }, 'adoc|AsciiDoc|article|7b8794\nctx|ConTeXt|article|7b8794\ndbk|DocBook|article|7b8794\nhaddock|Haddock|article|7b8794\nicml|InCopy ICML|article|7b8794\njats.xml|JATS XML|article|7b8794\ntei.xml|TEI XML|article|7b8794\nmuse|Muse|article|7b8794\norg|Org-mode|article|7b8794\nrst|reStructuredText|article|7b8794\ntex|LaTeX|function|3a7d6b\ntexi|Texinfo|article|7b8794\ntextile|Textile|article|7b8794\nwiki|Wiki|article|7b8794\nopml|OPML|account_tree|7b8794\n1|Página de manual (man)|menu_book|7b8794');
  add('document', { prev: 'lib:notebook', conv: ['md', 'html', 'py'], zip: PACK.slice() }, 'ipynb|Jupyter Notebook|science|e5784a');
  add('document', { prev: 'text', conv: ['html', 'md'], zip: PACK.slice() }, 'txt|Texto|article|7b8794\nlog|Registro|receipt_long|7b8794');

  /* ---------- fuentes ---------- */
  add('font', { prev: 'native:font', conv: ['woff2', 'woff', 'ttf', 'otf'], zip: PACK.slice() }, 'ttf|TrueType|font_download|7b8794\notf|OpenType|font_download|6e56cf\nwoff|WOFF|text_fields|7b8794\nwoff2|WOFF2|text_fields|6e56cf');

  /* ---------- modelos 3D ---------- */
  add('model3d', { prev: 'lib:three', zip: PACK.slice() }, 'gltf|glTF|deployed_code|30a46c\nglb|glTF binario|deployed_code|30a46c\nobj|Wavefront OBJ|view_in_ar|30a46c\nstl|STL|view_in_ar|30a46c\nply|PLY|view_in_ar|30a46c\ndae|COLLADA|view_in_ar|30a46c\noff|OFF|view_in_ar|30a46c\nx3d|X3D|view_in_ar|30a46c');
  add('model3d', { prev: 'text', zip: PACK.slice() }, 'mtl|Material OBJ|texture|30a46c');
  add('model3d', { prev: 'lib:gcode', zip: PACK.slice() }, 'gcode|G-code|print|30a46c');

  /* ---------- comprimidos ---------- */
  const ARCH = { prev: 'lib:archive', zip: ['extract'] };
  add('archive', ARCH, 'zip|ZIP|folder_zip|f5b800\n7z|7-Zip|folder_zip|f5b800\ntar|TAR|folder_zip|e5a400\ntar.gz|TAR.GZ|folder_zip|e5a400\ntgz|TGZ|folder_zip|e5a400\ntar.bz2|TAR.BZ2|folder_zip|e5a400\ntbz2|TBZ2|folder_zip|e5a400\ntar.xz|TAR.XZ|folder_zip|e5a400\ntxz|TXZ|folder_zip|e5a400\ntar.zst|TAR.ZST|folder_zip|e5a400\nar|AR (biblioteca)|folder_zip|e5a400\near|Enterprise Archive|deployed_code|e76f00\njar|Java JAR|coffee|e76f00\nwar|Web Archive|deployed_code|e76f00\napk|Android APK|android|3ddc84\nwhl|Python wheel|package_2|3776ab\nnupkg|NuGet|package_2|1f6feb\ncrx|Extensión Chrome|extension|4285f4\nxpi|Extensión Firefox|extension|e66000');
  add('archive', { prev: 'lib:archive-comic', zip: ['extract'] }, 'cbz|Cómic (CBZ)|auto_stories|d6409f');
  add('archive', { prev: 'server:decompress', zip: ['extract'], conv: [] }, 'txt.gz|Texto GZIP|folder_zip|e5a400\ntxt.bz2|Texto BZIP2|folder_zip|e5a400\ntxt.xz|Texto XZ|folder_zip|e5a400\ntxt.zst|Texto ZSTD|folder_zip|e5a400\ntxt.lzma|Texto LZMA|folder_zip|e5a400\ntxt.br|Texto Brotli|folder_zip|e5a400');

  /* ---------- datos ---------- */
  const TREE = { prev: 'lib:tree', conv: DATA_CONV, zip: PACK.slice() };
  add('data', TREE, 'json|JSON|data_object|e5a400\njsonl|JSON Lines|data_object|e5a400\nxml|XML|data_array|5a6570\nyaml|YAML|data_array|cb3837\nyml|YAML|data_array|cb3837\ntoml|TOML|data_array|9c4221\nini|INI|tune|7b8794\ncfg|Configuración|tune|7b8794\nproperties|Properties|tune|7b8794\nenv|Variables de entorno|key|e5a400\nplist|Property list|data_array|7b8794\nwebmanifest|Web manifest|data_object|e5a400\nxsd|XML Schema|schema|5a6570\nxsl|XSLT|transform|5a6570\ndot|Graphviz DOT|schema|3e63dd\ndesktop|Lanzador .desktop|desktop_windows|7b8794');
  add('data', { prev: 'lib:table', conv: ['json', 'xlsx', 'csv', 'tsv'], zip: PACK.slice() }, 'csv|CSV|table_chart|2e9d5b\ntsv|TSV|table_chart|2e9d5b\ndta|Stata|analytics|0e8fa0\nparquet|Parquet|table_chart|0e8fa0\nfeather|Feather|table_chart|0e8fa0\navro|Avro|table_chart|0e8fa0');
  add('data', { prev: 'lib:sqlite', run: 'sql', conv: ['csv', 'json'], zip: PACK.slice() }, 'sqlite|SQLite|database|0e8fa0\nsqlite3|SQLite|database|0e8fa0\ndb|Base de datos|database|0e8fa0\nsql|SQL|database|0e8fa0');
  add('data', { prev: 'lib:hdf5', zip: PACK.slice() }, 'h5|HDF5|database|0e8fa0\nnpy|NumPy array|analytics|0e8fa0\nnpz|NumPy comprimido|analytics|0e8fa0');
  add('data', { prev: 'hex', zip: PACK.slice() }, 'pkl|Pickle (Python)|data_object|889096\ncbor|CBOR|data_object|889096\nmsgpack|MessagePack|data_object|889096');
  add('data', { prev: 'lib:map', conv: ['geojson', 'kml', 'gpx'], zip: PACK.slice() }, 'geojson|GeoJSON|map|2e9d5b\nkml|KML|map|2e9d5b\ngpx|GPX|route|2e9d5b');
  add('data', { prev: 'lib:cards', zip: PACK.slice() }, 'ics|Calendario (ICS)|calendar_month|3e63dd\nvcf|Contacto (vCard)|contact_page|3e63dd\neml|Correo (EML)|mail|3e63dd\nmbox|Buzón (mbox)|mail|3e63dd');
  add('data', { prev: 'lib:subtitles', conv: ['srt', 'vtt', 'ass'], zip: PACK.slice() }, 'srt|Subtítulos SRT|subtitles|d6409f\nvtt|Subtítulos WebVTT|subtitles|d6409f\nass|Subtítulos ASS|subtitles|d6409f');
  add('data', { prev: 'text', zip: PACK.slice() }, 'm3u|Lista M3U|queue_music|8e4ec6\npls|Lista PLS|queue_music|8e4ec6\ncue|Hoja CUE|album|8e4ec6\nbib|BibTeX|menu_book|b0643c\nurl|Acceso directo web|language|3e63dd\nrss|RSS|rss_feed|f76b15\natom|Atom|rss_feed|f76b15');
  add('data', { prev: 'lib:tree', conv: ['json', 'csv'], zip: PACK.slice() }, 'har|HTTP Archive|http|7b8794');

  /* ---------- código ---------- */
  const CODE_RO = { prev: 'text', run: 'readonly', zip: PACK.slice() };
  add('code', { prev: 'text', run: 'js', zip: PACK.slice() }, 'js|JavaScript|javascript|e5a400\nmjs|JavaScript (módulo)|javascript|e5a400\ncjs|JavaScript (CommonJS)|javascript|e5a400\njsx|JSX|javascript|1f9ec0');
  add('code', { prev: 'text', run: 'ts', zip: PACK.slice() }, 'ts|TypeScript|code|3178c6\ntsx|TSX|code|3178c6');
  add('code', { prev: 'text', run: 'python', zip: PACK.slice() }, 'py|Python|code|3776ab\npyi|Python (stubs)|code|3776ab');
  add('code', { prev: 'text', run: 'lua', zip: PACK.slice() }, 'lua|Lua|code|2c2d72');
  add('code', { prev: 'text', run: 'wasm', zip: PACK.slice() }, 'wasm|WebAssembly|memory|654ff0\nwat|WebAssembly (texto)|memory|654ff0');
  add('code', { prev: 'text', run: 'html', zip: PACK.slice() }, 'css|CSS|css|2965f1\nscss|SCSS|css|cd6799\nless|Less|css|1d365d');
  add('code', CODE_RO, 'php|PHP|php|777bb3\nrb|Ruby|code|cc342d\nc|C|code|5a7fb8\nh|Cabecera C|code|5a7fb8\ncpp|C++|code|00599c\nhpp|Cabecera C++|code|00599c\ncs|C#|code|68217a\njava|Java|code|e76f00\nkt|Kotlin|code|7f52ff\ngo|Go|code|00add8\nrs|Rust|code|b7410e\nswift|Swift|code|f05138\ndart|Dart|code|0175c2\nscala|Scala|code|dc322f\ngroovy|Groovy|code|4298b8\ngradle|Gradle|code|02303a\nclj|Clojure|code|5881d8\nerl|Erlang|code|a90533\nex|Elixir|code|6e4a7e\nexs|Elixir (script)|code|6e4a7e\nhs|Haskell|code|5e5086\nml|OCaml|code|ee6a1a\nnim|Nim|code|d6a400\nzig|Zig|code|f7a41d\njl|Julia|code|9558b2\nr|R|code|276dc3\npl|Perl|code|39457e\ncoffee|CoffeeScript|code|7b5a3c\nf90|Fortran|code|734f96\nv|Verilog|memory|7b8794\nvhd|VHDL|memory|7b8794\nasm|Ensamblador|memory|7b8794\nsol|Solidity|token|7b8794\nsvelte|Svelte|code|ff3e00\nvue|Vue|code|42b883\ngraphql|GraphQL|hub|e10098\nproto|Protocol Buffers|schema|7b8794\ntf|Terraform|cloud|7b42bc\njson5|JSON5|data_object|e5a400');
  add('code', { prev: 'text', run: 'readonly', zip: PACK.slice() }, 'sh|Shell|terminal|4eaa25\nbash|Bash|terminal|4eaa25\nzsh|Zsh|terminal|4eaa25\nbat|Batch|terminal|4eaa25\ncmd|Batch (cmd)|terminal|4eaa25\nps1|PowerShell|terminal|012456\nvbs|VBScript|terminal|4eaa25\nmk|Makefile (.mk)|build|7b8794\ncmake|CMake|build|064f8c');
  add('code', { prev: 'text', zip: PACK.slice() }, 'lock|Fichero de bloqueo|lock|7b8794');
  // Por nombre de fichero (sin extensión útil)
  add('code', { prev: 'text', zip: PACK.slice() }, '@dockerfile|Dockerfile|deployed_code|2496ed\n@makefile|Makefile|build|7b8794\n@.gitignore|.gitignore|visibility_off|f05133\n@.editorconfig|.editorconfig|tune|7b8794');

  /* ---------- otros / binarios ---------- */
  add('other', { prev: 'hex', zip: PACK.slice() }, 'bin|Binario|memory|889096\ndat|Datos|memory|889096\nelf|Ejecutable ELF|terminal|889096\nso|Biblioteca compartida|extension|889096\na|Biblioteca estática|extension|889096\no|Objeto compilado|extension|889096\nbak|Copia de seguridad|settings_backup_restore|889096\ntmp|Temporal|auto_delete|889096\nreg|Registro de Windows|app_registration|3e63dd');
  add('other', { prev: 'hex', zip: PACK.slice() }, 'pcap|Captura de red|lan|889096');
  add('other', { prev: 'cert', zip: PACK.slice() }, 'crt|Certificado|verified_user|2e9d5b\npem|PEM|workspace_premium|2e9d5b');
  add('other', { prev: 'secret', zip: PACK.slice() }, 'key|Clave privada|vpn_key|e5484d');

  // Nombres especiales (se buscan antes que la extensión). Clave → entrada de TYPES.
  const SPECIAL = { 'dockerfile': '@dockerfile', 'makefile': '@makefile', 'gnumakefile': '@makefile', '.gitignore': '@.gitignore', '.dockerignore': '@.gitignore', '.gitattributes': '@.gitignore', '.editorconfig': '@.editorconfig', '.env': 'env' };
  const SPECIAL_PREFIX = [['.env.', 'env'], ['dockerfile.', '@dockerfile']];
  const MIME_CAT = [['image/', 'image'], ['video/', 'video'], ['audio/', 'audio'], ['font/', 'font'], ['model/', 'model3d'], ['text/', 'document']];
  const MIME_EXACT = {
    'application/vnd.google-apps.document': 'docx', 'application/vnd.google-apps.spreadsheet': 'xlsx', 'application/vnd.google-apps.presentation': 'pptx',
    'application/vnd.google-apps.drawing': 'odg', 'application/pdf': 'pdf', 'application/json': 'json', 'application/xml': 'xml', 'text/xml': 'xml',
    'application/zip': 'zip', 'application/gzip': 'tar.gz', 'application/x-tar': 'tar', 'application/x-7z-compressed': '7z', 'application/x-sqlite3': 'sqlite',
    'application/vnd.sqlite3': 'sqlite', 'application/epub+zip': 'epub', 'application/javascript': 'js', 'text/javascript': 'js', 'application/x-sh': 'sh',
    'text/markdown': 'md', 'text/html': 'html', 'text/csv': 'csv', 'text/plain': 'txt', 'application/x-yaml': 'yaml', 'application/toml': 'toml',
    'application/wasm': 'wasm', 'application/x-x509-ca-cert': 'crt', 'application/vnd.tcpdump.pcap': 'pcap', 'application/octet-stream': 'bin',
  };
  const COMPOUND = Object.keys(TYPES).filter((k) => k.indexOf('.') > 0).sort((a, b) => b.length - a.length); // tar.gz antes que gz

  function finish(key, t, name, known) {
    return { key: key, ext: key.charAt(0) === '@' ? '' : key, name: name, cat: t.cat, icon: t.icon, color: t.color, label: t.label, prev: t.prev, run: t.run, conv: t.conv.slice(), zip: t.zip.slice(), known: known };
  }
  function generic(cat) {
    const d = CAT_DEFAULT[cat] || GENERIC;
    return { key: '', ext: '', name: '', cat: CATEGORIES.indexOf(cat) >= 0 ? cat : 'other', icon: d.icon, color: d.color, label: '', prev: cat === 'image' ? 'native:image' : cat === 'video' ? 'native:video' : cat === 'audio' ? 'native:audio' : 'none', run: '', conv: [], zip: PACK.slice(), known: false };
  }

  /** Detecta el tipo de un archivo por nombre (y MIME si el nombre no basta). Nunca devuelve null. */
  function info(fileName, mime) {
    const name = String(fileName || '');
    const lower = name.toLowerCase();
    if (SPECIAL[lower] && TYPES[SPECIAL[lower]]) return finish(SPECIAL[lower], TYPES[SPECIAL[lower]], name, true);
    for (const p of SPECIAL_PREFIX) if (lower.indexOf(p[0]) === 0 && TYPES[p[1]]) return finish(p[1], TYPES[p[1]], name, true);
    for (const c of COMPOUND) if (lower.length > c.length + 1 && lower.slice(-c.length - 1) === '.' + c) return finish(c, TYPES[c], name, true);
    const m = /\.([a-z0-9]+)$/.exec(lower);
    if (m && m[1] === 'ts' && /^video\//i.test(String(mime || ''))) return finish('@mpegts', TYPES['@mpegts'], name, true); // Drive etiqueta el MPEG-TS como vídeo
    if (m && TYPES[m[1]]) return finish(m[1], TYPES[m[1]], name, true);
    const mm = String(mime || '').toLowerCase().split(';')[0].trim();
    if (mm) {
      const ex = MIME_EXACT[mm];
      if (ex && TYPES[ex]) { const r = finish(ex, TYPES[ex], name, false); r.known = false; return r; }
      for (const p of MIME_CAT) if (mm.indexOf(p[0]) === 0) return Object.assign(generic(p[1]), { name: name });
    }
    if (m) { // extensión desconocida: se intenta la categoría por las primeras letras sería adivinar; se queda en «otros»
      const g = generic('other'); g.name = name; g.ext = m[1]; return g;
    }
    const g = generic('other'); g.name = name; return g;
  }

  function all() { return Object.keys(TYPES).map((k) => finish(k, TYPES[k], '', true)); }

  window.LPFileTypes = { info: info, all: all, CATEGORIES: CATEGORIES.slice(), CAT_DEFAULT: CAT_DEFAULT, GENERIC: GENERIC };
})();
