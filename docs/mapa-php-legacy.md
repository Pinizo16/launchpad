# Launchpad (versión PHP): mapa de archivos y sistemas

> **Documento histórico.** Describe la versión PHP de Launchpad (antes de la migración a Rust + PostgreSQL). Ya no se mantiene en paralelo; para el estado actual consulta [`ARQUITECTURA.md`](ARQUITECTURA.md) y [`migration/`](migration/README.md).

Mapa generado a partir de `dashboard.zip` (123 archivos, unas 43 400 líneas; unas 7 200 son PHPMailer de terceros). Contenido: resumen, arquitectura, sistemas funcionales, inventario archivo por archivo, flujos clave y alcance del mapa.

## 1. Resumen

**Qué es.** Launchpad es un panel de inicio personal multiusuario con acceso mediante Google: atajos por secciones, grupos de pestañas, explorador de Google Drive con conversión y ZIP, chat con IAs (con proveedores configurables por el usuario), calculadora, reloj, alarmas y planificador con avisos por correo.

**Stack.** PHP 7.4+ sin framework ni base de datos (JSON en disco con bloqueo `flock` y escritura atómica), JavaScript vanilla sin paso de compilación (IIFE y carga perezosa por pestaña), CSS plano, i18n es/en, Apache `.htaccess` y cron por URL. Está pensado para hosting compartido (los comentarios mencionan Hostinger).

## 2. Arquitectura general

**Flujo de una petición.** Navegador, `app/index.html` y `app/js/*`, luego `api/index.php?path=<recurso>` (la reescritura de `app/.htaccess` convierte `/api/x` en `api/index.php?path=x`), después `_lib.php` (cabeceras, sesión, saneado) y el módulo del dominio, que lee o escribe `data/users/<sub>/*.json` o llama a las APIs de Google.

**Carpetas que se crean en ejecución (no vienen en el zip).**

- `data/users/<sub>/`: `links, sections, pinned, usage, history, searches, groups, config, planner` (`.json`), `profile.json`, tokens de Google cifrados (AES-256-GCM), `ai_suggestions.json`, estado de presencia y de correos del planificador, `chats/`, `zipjobs/`, `convjobs/`.
- `data/sessions`, `data/ratelimit`, `data/suggestcache`, `data/webcache`, `data/wdcache`: sesiones y cachés, limpiadas por el cron.
- `private/` (fuera del webroot): `secrets.php` (token_key, client_secret, cron_secret, claves de sistema de OpenRouter, SMTP), `config.php` y `phpmailer/`. La API localiza esta carpeta subiendo directorios; `app/api/config.local.php` queda como compatibilidad (obsoleto, está bloqueado por `.htaccess` y no viaja en el zip; hay plantillas en `private-example/`).

**Capas de seguridad.**

- HTTPS forzado, cabeceras (`nosniff`, `X-Frame-Options`, HSTS, Referrer-Policy, Permissions-Policy) y CSP estricta (`script-src 'self'`, `connect-src 'self'`): el navegador no puede hablar con terceros, todo dato externo pasa por el servidor.
- CSRF: en métodos que cambian estado se exige `Sec-Fetch-Site` same-origin, `Origin` coherente y `Content-Type` JSON o multipart.
- Sesiones perezosas en directorio propio (14 días absolutos, 7 de inactividad), OAuth con PKCE y `state`.
- Saneado por recurso (`lp_clean_*`): lo que escribe el cliente nunca se guarda tal cual.
- Anti-SSRF para las IAs y la herramienta web: solo https, IP pública, DNS fijado con `CURLOPT_RESOLVE`, redirecciones manuales revalidadas.
- Sandbox de JavaScript de la IA: iframe sin `allow-same-origin`, Worker, sin red, 5 s.
- Límite de uso por IP (`lp_rate_limit`) y por usuario; módulos internos `_*.php` bloqueados por URL.

## 3. Sistemas funcionales y archivos que los forman

1. **Entrada pública y marketing**: `index.html`, `assets/landing.*`, `assets/logo.svg`, `assets/media/*`. Landing con vídeo hero por idioma, tema y resolución; detecta si hay sesión (`path=me`) para cambiar el botón a Abrir panel.
2. **Autenticación y sesión**: `app/api/auth/login.php`, `auth/callback.php` y, en `_lib.php`, sesión, PKCE, cifrado de tokens; la renovación del token está en `refreshAccessToken` de `index.php`. Lista blanca opcional `allowed_emails`.
3. **Núcleo de API y persistencia**: `app/api/index.php` (router, CSRF, recursos `data`, `links`, `sections`, `pinned`, `usage`, `history`, `searches`, `groups`, `config`, `planner`, `track`, `wipe`, `presence`, `suggest`, `me`, `health`, `logout`, `cron`) y `_lib.php`.
4. **Inicio (atajos y búsqueda)**: en `app.js` (secciones, tarjetas, edición, Fijadas, Más usadas, Recientes, búsqueda Web/Imágenes/Vídeo con autocompletado, búsqueda global Ctrl+K) y `_suggest.php` (proxy de sugerencias de Google y DuckDuckGo).
5. **Grupos de pestañas**: `renderGroups`, `openGroupModal` y `openGroupLinks` en `app.js`; saneado en `lp_clean_groups`.
6. **Archivos (Google Drive)**: rutas `drive/*` en `_drive.php` (list, meta, content en streaming, upload, mkdir, rename, move, delete, folder-size, icon-upload, icon-delete) y la parte Drive en `drive.js` (tabla, breadcrumb, selección múltiple, iconos de carpeta, vista previa interna con resaltado de código y reproductor propio, ejecución segura de código en iframe, menú contextual, deshacer).
7. **ZIP en servidor**: `_zip.php` (trabajos por tandas de 14 s o 32 MB, ZIP64, CRC combinado, cuota global de ancho de banda y reparto justo) y el dock de ZIP de `app.js`.
8. **Conversión de archivos**: `_convert.php` (orquestador por tandas: descargar, procesar, subir de forma reanudable a Drive), `_convert_img.php` (GD), `_convert_docs.php` (txt, html, docx, odt a txt, html, docx, odt, pdf sin programas externos) y `js/convert.js` (menú, diálogos, progreso). Motores opcionales: ffmpeg y soffice.
9. **IAs (chat)**: `_ai.php`, `_ai_custom.php`, `_ai_tools.php`, `_ai_web.php` y, en cliente, `ai.js`, `ai-settings.js`, `ai-protocol.js`, `ai-tools.js`, `ai-context.js`, `ai-md.js`, `ai-math.js`, `css/ai.css`. Soporta OpenAI, Anthropic, Gemini y proveedores personalizados; streaming SSE; historial; biblioteca y memoria en Drive; herramientas `js`, `wikidata`, `files`, `web`, `memory`.
10. **Recomendaciones del panel por IA**: `lp_ai_collect_panel`, `lp_ai_run_recommendations` y `lp_cron_ai_recommendations` en `_ai.php`, más el banner y el modal de `app.js`. Analiza búsquedas, uso y apertura conjunta de atajos y propone añadir, cambiar o quitar elementos (máx. 10, como mucho cada 7 días, con rechazos recordados 60 días).
11. **Organización (Calculadora y Reloj)**: `calc-engine.js`, `clock-engine.js`, `planner-engine.js`, `planner-ui.js`, `tools.js`, `tick-worker.js`, `sounds/*.mp3`. Motores puros sin DOM y una capa de interfaz.
12. **Avisos por correo**: `_notify.php` (latido de presencia y recordatorios del planificador), `_mail.php` (PHPMailer, alarmas por correo, zona horaria) y `lib/PHPMailer/*`.
13. **Cron y mantenimiento**: ruta `cron/*` de `index.php` y `_housekeeping.php` (sesiones caducadas, cachés, temporales, trabajos viejos; con presupuesto de tiempo para no agotar inodos).
14. **Interfaz base**: `app/index.html`, `css/styles.css`, `i18n.js` e `i18n/*.json`, `loader.js` (animación de marca), `util.js` (puro y testeable con Node), temas, atajos, modales, toasts y carga perezosa.
15. **Sandbox**: `app/sandbox/*`.
16. **Ayuda y legal**: `docs/help/*`, `docs/privacy.html`, `docs/terms.html`, `email-templates/*`.
17. **PWA**: `manifest.webmanifest` (instalable como app independiente; sin service worker).

## 4. Inventario archivo por archivo

### 4.1 Raíz y marketing

- `.htaccess` (41 líneas): redirige a HTTPS, bloquea `data/`, `tests/`, `scripts/`, `private-example/`, `.github/`, cualquier `config*.php`, `secrets*.php`, `_*.php`, `package.json` y los `.md`; cabeceras de seguridad; CSP para HTML; compresión y caducidades (JS/CSS 7 días, audio/vídeo/webp 30 días).
- `index.html` (119): landing con hero, cinco pestañas destacadas, enlaces a ayuda y legales.
- `assets/landing.css` (197) y `assets/landing.js` (229): estilo y lógica de la landing (idioma por navegador, tema claro/oscuro, textos i18n propios, elección de vídeo con respaldo, botón de pausa, respeta `prefers-reduced-motion`, comprueba sesión).
- `assets/logo.svg`: logotipo (favicon, manifest y barra lateral).
- `assets/media/`: 8 vídeos `hero-{en,es}-{1080p,720p}-{dark,light}.mp4` (unos 5,7 MB en total), 4 pósters `poster-*.webp` y 20 capturas `shot-{home,groups,files,ai,org}-{en,es}-{dark,light}.webp`.

### 4.2 Interfaz de la app (`app/`)

- `.htaccess` (4): reescritura de `api/*` hacia `api/index.php?path=`.
- `index.html` (229): estructura de la SPA (barra lateral con Inicio, Grupos, Archivos, IAs, Actividad, Calculadora y Organización; secciones `view-*`; modal y toasts) y carga de `util`, `i18n`, `loader`, `convert` y `app` con versión `?v=20261127a`.
- `manifest.webmanifest` (11): nombre, colores e icono SVG.
- `css/styles.css` (2 902 líneas, 109 KB): tema oscuro y claro, rejilla de tarjetas, tabla de archivos, modales, previsualizaciones, Organización, densidad compacta, `reduce-motion`.
- `css/ai.css` (364): estilos de la pestaña IAs (se carga al abrirla).
- `i18n/es.json` y `i18n/en.json` (1 032 líneas, 1 030 claves cada uno): `nav.*`, `settings.*`, `ai.*`, `tools.*`, `conv.*`, etc.
- `sounds/` (6 mp3): `campana`, `carillon`, `digital`, `retro`, `sirena`, `suave`, para alarmas y temporizador.
- `sandbox/.htaccess` (8): CSP propia (`default-src 'none'`, `connect-src 'none'`, `unsafe-eval` solo aquí). `sandbox.html` (3) y `sandbox.js` (56): ejecutan el código de la IA en un Worker con `fetch`, XHR, WebSocket, IndexedDB y similares anulados, con tiempo máximo.

### 4.3 JavaScript (`app/js/`)

- `util.js` (94): `escapeHtml`, `safeHttpUrl`, `safeImgSrc`, `driveId`, `normalizeLinkList`, `findDuplicates` y `DEFAULT_TABS`/`tabEnabled`. Doble uso navegador y Node.
- `i18n.js` (73): `LPI18n` con `t()`, `setPref`, `getLang`, `add`, `apply` (atributos `data-i18n*`).
- `loader.js` (249): pantalla de carga con animación de chevron y barra de progreso (`LaunchpadLoader`).
- `app.js` (≈3 370): módulo principal. Estado, cliente API, guardado diferido (400 ms, cola serializada, `sendBeacon`/`fetch keepalive` al cerrar), carga inicial, secciones, tarjetas, barra lateral, Grupos, Estadísticas, búsqueda, atajos, avisos de ZIP y los stubs de los módulos bajo demanda.
- `drive.js` (≈1 230): Archivos (Google Drive): listado, selección, vista previa (código, medios, HTML/SVG), iconos de carpeta, menú contextual, renombrar. Fábrica `LPDriveFactory(ctx)` que `app.js` carga al abrir la vista; los stubs (`loadDriveFolder`, `renderFiles`, `openDriveItem`…) están en `app.js`.
- `settings.js` (≈370): Ajustes y tutorial de bienvenida. Fábrica `LPSettingsFactory(ctx)`, cargada al abrirlos por primera vez. `tests/lazy-modules.test.js` vigila el contrato con `app.js`.
- `convert.js` (909): menús Convertir, Comprimir y Reducir resolución; lotes de 2 trabajos; progreso por tandas.
- `calc-engine.js` (353): analizador y evaluador de expresiones (funciones, trigonometría en grados o radianes, factorial, formato).
- `clock-engine.js` (324): lógica de cronómetro, temporizador, hora, alarmas y recurrencias.
- `planner-engine.js` (174): modelo del planificador (patrón semanal o quincenal, excepciones por día, recordatorios); lógica pura que espeja la del servidor.
- `planner-ui.js` (301): calendario mensual, detalle del día, modo edición y selección múltiple.
- `tools.js` (1 859): interfaz de Calculadora y Reloj, alarmas, temporizador, aviso sonoro y visual, integración con el planificador y zona horaria.
- `tick-worker.js` (6): latido de 1 s en un Worker para que los avisos no se ralenticen con la pestaña en segundo plano.
- `ai.js` (1 864), `ai-settings.js` (659), `ai-protocol.js` (213), `ai-tools.js` (186), `ai-context.js` (152), `ai-md.js` (271), `ai-math.js` (264): chat, ajustes de proveedores y personas, protocolo de rondas por etiquetas (`reasoning`, `tool`, `answer`), herramientas, resumen interno cuando se agota la ventana de contexto, Markdown seguro y LaTeX propio sin dependencias.

### 4.4 Backend (`app/api/`)

- `.htaccess` (3): redirige lo que no sea fichero a `index.php`.
- `index.php` (≈760): router, CSRF, cron (con salud por módulo), valores por defecto (`getDefaults`), `LP_WRITABLE`, rutas de datos con caché de lectura por petición, `track`, `wipe`, ayudantes de Drive y streaming remoto.
- `_drive.php` (≈625): rutas `drive/*` (`lp_drive_route`), extraídas de `index.php`.
- `_lib.php` (1 357): rutas y secretos, sesión, JSON seguro, cifrado de tokens, todos los saneadores (enlaces, secciones, grupos, historial, uso, búsquedas, planner, alarmas, calculadora, `config`), `lp_rate_limit`, `lp_http`, PKCE y páginas de error de auth.
- `_suggest.php` (88): sugerencias de búsqueda con caché de 10 min y límite de 180 por minuto.
- `_zip.php` (1 015), `_convert.php` (2 003), `_convert_docs.php` (1 122), `_convert_img.php` (507): ver sistemas 7 y 8.
- `_ai.php` (4 053): proveedores y claves cifradas aparte, guard anti-SSRF, constructores de petición por proveedor, streaming SSE, separación del razonamiento, modelos, historial de chats (hasta 400 chats, 1 000 mensajes y 9 MB cada uno), adjuntos, búsqueda en chats, biblioteca Drive (`Launchpad AI/{notes,images,prompts}`), recomendaciones y router `ai/*`.
- `_ai_custom.php` (728): proveedor Otros. El código estilo Guzzle se analiza, no se ejecuta.
- `_ai_tools.php` (1 267): `wikidata`, `files` (carpeta por chat, 100 KB por archivo, 10 MB por chat) y `memory` (`memory.json` global en Drive).
- `_ai_web.php` (679): herramienta `web` (búsqueda y lectura) con Bing, DuckDuckGo, Google News (RSS), Wikipedia, Brave, Tavily o SearXNG.
- `_housekeeping.php` (201), `_mail.php` (436), `_notify.php` (391): ver sistemas 12 y 13.
- `config.local.php`: ya no se incluye en el zip; copia `private-example/` a `private/` (fuera del webroot).
- `auth/login.php` (48) y `auth/callback.php` (119): OAuth Google con PKCE; `callback` guarda el perfil, cifra los tokens y regenera la sesión.
- `lib/PHPMailer/*` (Exception 40, PHPMailer 5 525, SMTP 1 617): librería de terceros.

### 4.5 Ayuda, legal y plantillas

- `docs/help/{home,groups,files,ai,calculator,clock,activity,settings}.html`, `_base.css` y `_base.js`: ayuda bilingüe con tema e idioma guardados.
- `docs/privacy.html` (180) y `docs/terms.html` (131).
- `email-templates/aviso-cambio-terminos-privacidad.{html,txt,ejemplo.html}`: aviso de cambio de condiciones con marcadores `{{fecha_vigencia}}`, `{{resumen_cambios}}` y `{{url_*}}`.

## 5. Flujos clave

- **Arranque.** `app.js` ejecuta `loadAll()`: `GET me` (si no hay sesión redirige a `api/auth/login.php`), `GET data`, normaliza enlaces con `safeHttpUrl`, aplica tema e idioma, `renderAll()`, carga `tools` solo si hay alarmas activas o un temporizador en marcha, reanuda un ZIP pendiente y, a los 1,8 s, precarga la raíz de Drive.
- **Guardado.** `scheduleSave({key,data})` acumula claves en `pendingSaves`, espera 400 ms y envía un `POST data` serializado (nunca dos a la vez). El servidor pasa cada clave de `LP_WRITABLE` por `cleanFor()`. Si falla se reencola; al cerrar la pestaña se intenta `sendBeacon`.
- **Uso de atajos.** `openLink()` abre la URL y llama a `POST track`, que con bloqueo por usuario actualiza `usage` (contador y última vez) e `history`.
- **Login.** `login.php` genera `state` y PKCE y redirige a Google; `callback.php` valida `state`, intercambia el código, comprueba la lista blanca, guarda `profile.json`, cifra tokens, regenera la sesión y vuelve a `app_url`.
- **Chat IA.** `POST ai/chat` libera la sesión, valida proveedor y clave, construye la petición del proveedor y reenvía en streaming SSE con latidos. Las herramientas (`js`, `wikidata`, `files`, `web`, `memory`) las pide el modelo con etiquetas y las ejecuta el cliente o el servidor.
- **ZIP y conversión.** Trabajos por tandas (ZIP 14 s o 32 MB; conversión 12 s): el cliente encadena `tick` hasta terminar; el estado vive en `data/users/<sub>/zipjobs` y `convjobs`.
- **Cron único** (`?path=cron/admin&secret=...`, cada minuto): correos de alarmas, correos del planificador, recomendaciones IA (como mucho semanales por usuario), limpieza global de ZIP y mantenimiento. Responde un JSON con el resultado de cada módulo.

## 6. Alcance del mapa

Los archivos centrales (router, sesión, autenticación, núcleo de IA, arranque de `app.js`, `.htaccess`, `util.js`) se leyeron con detalle. El resto se describe a partir de sus cabeceras, comentarios y listas de funciones, por lo que el nivel de detalle interno de módulos como Drive/ZIP/conversión, `tools.js`, `ai.js` y los CSS es menor.
