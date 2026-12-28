// Datos reales extraídos directamente del repositorio de Launchpad.
// No se inventan cifras, testimonios ni integraciones no verificadas.

export const coreModules = [
  {
    id: 'inicio',
    name: 'Inicio',
    icon: 'house',
    color: 'var(--c-home)',
    soft: 'var(--c-home-soft)',
    summary: 'Tus atajos ordenados por secciones, fijados, recientes y búsqueda web desde la misma barra.',
    detail: 'Incluye paleta de comandos con Ctrl K, atajos de teclado y un panel lateral con notas y tareas.',
  },
  {
    id: 'grupos',
    name: 'Grupos',
    icon: 'squaresFour',
    color: 'var(--c-groups)',
    soft: 'var(--c-groups-soft)',
    summary: 'Reúne varias páginas en un mismo grupo y ábrelas a la vez al empezar una tarea.',
    detail: 'Separa estudio, desarrollo o gestiones personales sin mantener decenas de pestañas fijadas.',
  },
  {
    id: 'ia',
    name: 'IAs',
    icon: 'sparkle',
    color: 'var(--c-ai)',
    soft: 'var(--c-ai-soft)',
    summary: 'Chatea con tus propios proveedores y claves cifradas, con historial, archivos y memoria en Drive.',
    detail: 'Admite respuestas en flujo continuo, chat rápido desde Inicio y dictado o conversación por voz.',
  },
  {
    id: 'archivos',
    name: 'Archivos',
    icon: 'folder',
    color: 'var(--c-files)',
    soft: 'var(--c-files-soft)',
    summary: 'Guarda hasta 50 MB propios sin conceder permisos o suma varias cuentas de Google Drive.',
    detail: 'Conectar varias cuentas es una gran forma de ampliar tu espacio en la nube en una sola vista.',
  },
  {
    id: 'organizacion',
    name: 'Organización',
    icon: 'clock',
    color: 'var(--c-org)',
    soft: 'var(--c-org-soft)',
    summary: 'Calculadora científica, reloj, alarmas, temporizador, Pomodoro, zonas horarias y planificador.',
    detail: 'Incluye avisos por correo y un reloj en segundo plano para que las alarmas no se retrasen.',
  },
];

export const primaryIntegrations = [
  {
    name: 'Google OAuth y Drive',
    role: 'Acceso seguro y suma de varias cuentas de Drive para ampliar tu espacio en la nube.',
    category: 'Cuenta y archivos',
    color: 'var(--c-files)',
    soft: 'var(--c-files-soft)',
  },
  {
    name: 'OpenAI y compatibles',
    role: 'Conecta tu clave privada con modelos propios o cualquier API compatible.',
    category: 'Inteligencia artificial',
    color: 'var(--c-ai)',
    soft: 'var(--c-ai-soft)',
  },
  {
    name: 'Anthropic Claude',
    role: 'Conversación con historial, adjuntos de Drive y herramientas del panel.',
    category: 'Inteligencia artificial',
    color: 'var(--c-groups)',
    soft: 'var(--c-groups-soft)',
  },
  {
    name: 'Google Gemini',
    role: 'Integrado como proveedor nativo dentro del mismo selector de modelos.',
    category: 'Inteligencia artificial',
    color: 'var(--c-home)',
    soft: 'var(--c-home-soft)',
  },
  {
    name: 'OpenRouter',
    role: 'Acceso directo a un catálogo gratuito por defecto o al catálogo completo.',
    category: 'Inteligencia artificial',
    color: 'var(--c-org)',
    soft: 'var(--c-org-soft)',
  },
  {
    name: 'Búsqueda web y RSS',
    role: 'Consultas con Google, DuckDuckGo o Brave y lectura de titulares en Noticias.',
    category: 'Consulta diaria',
    color: 'var(--c-news)',
    soft: 'var(--c-news-soft)',
  },
];

export const allAiProviders = [
  { name: 'OpenAI', group: 'Pago', protocol: 'OpenAI', detail: 'Con soporte para modelos como gpt 4o y gpt 4o mini con tu clave.' },
  { name: 'Anthropic Claude', group: 'Pago', protocol: 'Anthropic', detail: 'Protocolo nativo de Anthropic para conversación y uso de herramientas.' },
  { name: 'Google Gemini', group: 'Pago', protocol: 'Gemini', detail: 'Protocolo nativo con modelos gemini 2.5 flash y gemini 2.5 pro.' },
  { name: 'Mistral', group: 'Pago', protocol: 'OpenAI', detail: 'Compatible mediante endpoint oficial con tu propia clave.' },
  { name: 'DeepSeek', group: 'Pago', protocol: 'OpenAI', detail: 'Modelos deepseek chat y deepseek reasoner configurados de base.' },
  { name: 'xAI Grok', group: 'Pago', protocol: 'OpenAI', detail: 'Conexión directa al endpoint compatible con OpenAI.' },
  { name: 'Together AI', group: 'Pago', protocol: 'OpenAI', detail: 'Acceso a modelos alojados en Together con clave propia.' },
  { name: 'Perplexity', group: 'Pago', protocol: 'OpenAI', detail: 'Modelos sonar y sonar pro preconfigurados.' },
  { name: 'OpenRouter', group: 'Gratuito', protocol: 'OpenAI', detail: 'Por defecto usa el catálogo gratuito con selección automática.' },
  { name: 'Groq', group: 'Gratuito', protocol: 'OpenAI', detail: 'Inferencia rápida con tu propia clave desde la consola de Groq.' },
  { name: 'Proveedor compatible', group: 'Propio', protocol: 'OpenAI', detail: 'Cualquier URL base compatible con OpenAI que quieras configurar.' },
  { name: 'API personalizada', group: 'Propio', protocol: 'Libre', detail: 'Método, tipo de entrada, cuerpo y ruta de respuesta configurables.' },
];

export const aiInternalTools = [
  { key: 'js', title: 'Ejecución de JavaScript', detail: 'Corre código en un entorno aislado en app/sandbox sin acceso a la red.' },
  { key: 'web', title: 'Búsqueda y lectura web', detail: 'Consulta resultados con modo automático sin clave, Brave, Tavily o SearXNG.' },
  { key: 'wikidata', title: 'Datos en Wikidata', detail: 'Resuelve entidades y hechos estructurados con caché de una hora en el servidor.' },
  { key: 'files', title: 'Espacio de archivos del chat', detail: 'Lee y guarda documentos de trabajo dentro de la carpeta del chat en Drive.' },
  { key: 'memory', title: 'Memoria persistente', detail: 'Conserva notas globales en Drive con control de versión y bloqueo de claves.' },
  { key: 'documentation', title: 'Manual de herramientas', detail: 'La propia IA consulta la guía exacta de cada herramienta antes de usarla.' },
  { key: 'complex', title: 'Modo de rondas complejas', detail: 'Divide tareas largas en rondas controladas con seguimiento de pasos.' },
  { key: 'voz', title: 'Dictado y conversación por voz', detail: 'Usa el micrófono del navegador con una esfera animada en pantalla completa.' },
];

export const searchEngines = [
  { name: 'Google', note: 'Buscador web predeterminado en la barra de Inicio.' },
  { name: 'DuckDuckGo', note: 'Opción orientada a privacidad con un clic en Ajustes.' },
  { name: 'Bing', note: 'Disponible para consultas directas desde el panel.' },
  { name: 'Brave', note: 'Integrado tanto en la barra web como en la búsqueda de IA.' },
  { name: 'Ecosia', note: 'Alternativa seleccionable como motor de búsqueda diario.' },
];

export const aiSearchModes = [
  { name: 'Automático sin clave', detail: 'Combina Bing, DuckDuckGo, Google News y Wikipedia.' },
  { name: 'Brave Search API', detail: 'Resultados web y de noticias usando tu propia clave.' },
  { name: 'Tavily Search API', detail: 'Orientado a búsquedas para asistentes con clave propia.' },
  { name: 'SearXNG propio', detail: 'Conecta tu instancia pública con salida JSON por HTTPS.' },
];

export const newsFeeds = [
  'RTVE',
  'El País',
  'El Mundo',
  '20minutos',
  'Europa Press',
  'La Vanguardia',
  'BBC Mundo',
  'DW Español',
  'Xataka',
  'Marca',
  'Vandal',
  'Expansión',
  'Cinco Días',
  'BBC News',
  'The Verge',
  'Ars Technica',
  'ScienceDaily',
];

export const fileCategories = [
  {
    id: 'codigo',
    name: 'Código',
    count: 67,
    preview: 'Texto con resaltado de sintaxis; ejecución aislada solo para formatos de navegador.',
    examples: ['.js', '.ts', '.tsx', '.py', '.rs', '.go', '.java', '.c', '.cpp', '.sql', '.css', '.sh', '.vue', '.svelte', 'Dockerfile', 'Makefile', '.wasm'],
  },
  {
    id: 'imagenes',
    name: 'Imágenes',
    count: 53,
    preview: 'Nativas en el navegador, decodificación JS/WASM o ImageMagick en servidor.',
    examples: ['.png', '.jpg', '.webp', '.avif', '.svg', '.gif', '.bmp', '.ico', '.psd', '.tiff', '.tga', '.dds', '.hdr', '.jp2', '.eps', '.icns'],
  },
  {
    id: 'datos',
    name: 'Datos',
    count: 50,
    preview: 'Tablas, árboles, mapas, SQLite en memoria, subtítulos y registros.',
    examples: ['.json', '.jsonl', '.csv', '.tsv', '.yaml', '.toml', '.xml', '.sql', '.sqlite', '.parquet', '.avro', '.geojson', '.gpx', '.ics', '.eml', '.srt', '.vtt'],
  },
  {
    id: 'documentos',
    name: 'Documentos',
    count: 43,
    preview: 'PDF, Office, OpenDocument, Markdown, EPUB, cuadernos Jupyter y LaTeX.',
    examples: ['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.odt', '.ods', '.odp', '.md', '.txt', '.epub', '.rtf', '.ipynb', '.tex', '.org', '.html'],
  },
  {
    id: 'video',
    name: 'Vídeo',
    count: 40,
    preview: 'Reproducción nativa en navegador o conversión mediante ffmpeg si está instalado.',
    examples: ['.mp4', '.webm', '.mkv', '.mov', '.m4v', '.avi', '.flv', '.3gp', '.m2ts', '.hevc.mp4', '.av1.mp4', '.h264', '.h265'],
  },
  {
    id: 'audio',
    name: 'Audio',
    count: 38,
    preview: 'Audio nativo en navegador, MIDI por librería o ffmpeg en servidor.',
    examples: ['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.aiff', '.wma', '.mid', '.m4b', '.ac3', '.dts', '.pcm'],
  },
  {
    id: 'comprimidos',
    name: 'Comprimidos',
    count: 26,
    preview: 'Inspección y descompresión en cliente o en servidor para formatos raros.',
    examples: ['.zip', '.7z', '.tar', '.tar.gz', '.tar.xz', '.tar.bz2', '.tar.zst', '.tgz', '.cbz', '.apk', '.jar', '.whl', '.crx', '.xpi'],
  },
  {
    id: 'otros',
    name: 'Otros y binarios',
    count: 13,
    preview: 'Visor hexadecimal, lectura de certificados y bloqueo preventivo de claves privadas.',
    examples: ['.crt', '.pem', '.key', '.bin', '.dat', '.elf', '.pcap', '.reg', '.so', '.o', '.a', '.bak', '.tmp'],
  },
  {
    id: 'modelos3d',
    name: 'Modelos 3D',
    count: 10,
    preview: 'Visor con Three.js y lectura de trayectorias G code para impresión.',
    examples: ['.glb', '.gltf', '.obj', '.stl', '.ply', '.dae', '.off', '.x3d', '.gcode', '.mtl'],
  },
  {
    id: 'fuentes',
    name: 'Fuentes',
    count: 4,
    preview: 'Previsualización tipográfica nativa del navegador.',
    examples: ['.woff2', '.woff', '.ttf', '.otf'],
  },
];

export const serverTools = [
  { name: 'ffmpeg y ffprobe', scope: 'Vídeo y audio', purpose: 'Conversiones multimedia, vistas previas no nativas y lectura de metadatos.' },
  { name: 'ImageMagick', scope: 'Imágenes', purpose: 'Procesado de formatos como PSD, TGA, EPS o JPEG 2000.' },
  { name: 'LibreOffice', scope: 'Documentos Office', purpose: 'Conversión de presentaciones y documentos a PDF u otros formatos.' },
  { name: 'Pandoc', scope: 'Texto estructurado', purpose: 'Conversión y vista previa de LaTeX, RST, Org, AsciiDoc y similares.' },
  { name: '7z', scope: 'Archivos comprimidos', purpose: 'Soporte para paquetes comprimidos fuera del estándar ZIP.' },
  { name: 'Poppler pdftoppm', scope: 'PDF a imagen', purpose: 'Generación de páginas de PDF como imágenes.' },
  { name: 'qpdf y Ghostscript', scope: 'Optimización PDF', purpose: 'Reprocesado y reducción de tamaño en documentos PDF.' },
];

export const builtInPalettes = [
  { name: 'midnight', base: 'oscura', bg: '#0b1020', card: '#141b34', text: '#e6e9f5', accent: '#7c8cff' },
  { name: 'ocean', base: 'oscura', bg: '#06141b', card: '#0d2530', text: '#dff3f7', accent: '#22d3ee' },
  { name: 'forest', base: 'oscura', bg: '#0c1511', card: '#14231c', text: '#e3f1e8', accent: '#34d399' },
  { name: 'sunset', base: 'oscura', bg: '#1a0f14', card: '#2a1820', text: '#fbe9e4', accent: '#fb923c' },
  { name: 'graphite', base: 'oscura', bg: '#111214', card: '#1b1d20', text: '#ececec', accent: '#94a3b8' },
  { name: 'contrast', base: 'oscura', bg: '#000000', card: '#0b0b0b', text: '#ffffff', accent: '#ffd400' },
  { name: 'rose', base: 'clara', bg: '#fdf2f5', card: '#ffffff', text: '#3b1a24', accent: '#c2185b' },
  { name: 'sand', base: 'clara', bg: '#f6f1e7', card: '#fffdf8', text: '#2d2a22', accent: '#9a6410' },
  { name: 'sky', base: 'clara', bg: '#eef6ff', card: '#ffffff', text: '#12263f', accent: '#2563eb' },
];

export const homeFaqs = [
  {
    q: '¿Necesito conceder acceso a Google Drive al entrar?',
    a: 'No. Entrar con Google no te pide permisos de Drive. Cada cuenta incluye 50 MB para tus archivos y chats de IA, y puedes conectar tus cuentas de Drive más adelante cuando lo necesites.',
  },
  {
    q: '¿Dónde se guardan mis claves de proveedores de IA?',
    a: 'Tus claves se guardan cifradas de forma privada y nunca quedan visibles en tu navegador ni se comparten con terceros. Puedes cambiarlas o eliminarlas en cualquier momento desde los ajustes.',
  },
  {
    q: '¿Puedo usar modelos de IA gratuitos?',
    a: 'Sí. OpenRouter viene preparado con su catálogo gratuito por defecto y también puedes conectar tu propia clave de Groq o cualquier servicio compatible.',
  },
  {
    q: '¿En qué idiomas está disponible?',
    a: 'Toda la interfaz y la ayuda de usuario están en español e inglés. El panel detecta tu idioma inicial y permite cambiarlo cuando quieras.',
  },
  {
    q: '¿Qué pasa con mis archivos si conecto varias cuentas de Drive?',
    a: 'Es una muy buena opción para sumar más espacio de almacenamiento en la nube sin pagar de más. Mi unidad reúne todas tus cuentas en una sola vista y te muestra dónde está cada archivo. Además, Ordenar ahora agrupa cada carpeta principal en una sola cuenta y lo compartido contigo tiene su propia pestaña.',
  },
];

export const exploreFaqs = [
  {
    q: '¿Están activos hoy los 344 visores y conversiones?',
    a: 'No todavía. Los 344 tipos tienen ya su icono y categoría activos dentro de la interfaz, mientras que los visores avanzados y conversiones se completan por fases según la matriz del proyecto.',
  },
  {
    q: '¿Se ejecuta código peligroso en el servidor?',
    a: 'No. El código JavaScript que prueba la IA corre aislado en tu propio navegador sin acceso a internet. Otros lenguajes como C, Rust, Go o shell se muestran solo como lectura.',
  },
  {
    q: '¿Cómo se protegen las claves y sesiones?',
    a: 'Todas las claves de IA y accesos de Google se guardan cifrados de forma privada en el servidor y las peticiones pasan por protecciones frente a accesos cruzados. Nunca quedan expuestas en el navegador.',
  },
  {
    q: '¿Cuánto ocupa un ZIP de carpeta o selección?',
    a: 'La descarga en ZIP admite hasta 1 GB. Por ahora, convertir y comprimir no funcionan sobre archivos alojados en cuentas de Drive conectadas aparte.',
  },
  {
    q: '¿Qué ocurre si pulso Vaciar papelera?',
    a: 'Vaciar papelera no vacía las papeleras de tus cuentas de Google Drive. Solo Eliminar definitivamente borra un archivo sin posibilidad de deshacerlo.',
  },
];
