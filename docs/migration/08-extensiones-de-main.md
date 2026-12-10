# Extensiones de `main` en Rust: IAs (bloque D), Organización (bloque B) y Archivos (bloque C)

En PHP, `_ext.php` carga los ficheros `_x_*.php` y despacha sus rutas **antes** que el núcleo; si la ruta no es suya, el núcleo sigue. En Rust se reproduce en `routes.rs`: cada módulo de extensión atiende lo suyo y, si no, devuelve el control (`ai_x` llama a `ai::route`; `drive_views` devuelve `None`). Los ganchos `wipe` de las extensiones se ejecutan tras restablecer los datos.

## IAs, bloque D (`ai_x.rs`, `_x_ai.php`)

- `POST ai/chat`: antes de pasar al núcleo, **expande los adjuntos de Drive** (`⟦lpd:ID.FIRMA⟧`) leyendo el archivo en el servidor, y al terminar (o al cortarse) **anota el consumo** de tokens por mes, proveedor y modelo. Se hace envolviendo la respuesta SSE, así que el núcleo no cambia.
- `POST ai/x/attach`: valida un archivo de Drive, lo lee como comprobación, y devuelve una referencia firmada (HMAC-SHA256 ligado al usuario y al archivo) y el coste aproximado en tokens. El contenido nunca pasa por el navegador.
- Lectura de archivos: Google Docs/Sheets/Slides, texto y código (UTF-8 o Windows-1252), PDF (nativo para Anthropic y Gemini hasta 3 MB; si no, `pdftotext`), docx, odt, pptx y xlsx (extractor propio de XML, sin entidades externas). Máx. 5 archivos por mensaje, 10 MB cada uno y 360 000 caracteres por solicitud.
- `GET/POST ai/x/prefs`, `GET ai/x/usage`, `POST ai/x/usage-reset`.
- `POST ai/news`: responde «módulo no disponible» hasta migrar Noticias.
- Tablas: `ai_ext_prefs`, `ai_usage` (migración `20261207000001`).
- Diferencias: docx/odt con extractor propio (PHP usaba `_convert_docs.php`); PDF sin lectura nativa requiere `pdftotext`; límites de uso en memoria.

## Organización, bloque B (`org.rs`, `_x_org.php`)

- **Enfoque:** `GET focus` (preferencias, hoy, últimos 7 días, 90 días por día, sesiones recientes), `POST focus/log` (idempotente por usuario e instante), `focus/prefs` y `focus/clear`. Se guardan hasta 2 000 sesiones y 90 días; lo más antiguo se agrega por día (máx. 800).
- **Zonas horarias:** `GET/POST zones` (máx. 8), validadas contra las zonas IANA de PostgreSQL.
- La zona del usuario sale de `config.clockPrefs.timezone`, de `LP_TIMEZONE` o de Europe/Madrid (la función `lp_user_timezone` de PHP no estaba en los ficheros leídos; se asume ese criterio).
- Tablas: `focus_prefs`, `focus_sessions`, `focus_daily`, `user_zones` (migración `20261208000001`).

## Archivos, bloque C (`drive_views.rs`, `_x_drive_views.php`)

`drive/trash`, `restore`, `purge` (solo lo que ya está en la papelera), `empty-trash` (`confirm:true`), `large` (por espacio real), `storage`, `search` (nombre/contenido, tipos, fechas, tamaño y ámbito, con `pageToken`) y `share` (GET y POST: nivel de acceso por enlace, que se vuelve a leer de Google y solo se da por bueno si coincide).

- Las consultas de Drive se construyen con **lista blanca**: los textos del usuario van escapados y el cliente solo envía claves de tipo.
- Límite de uso por usuario y operación, en memoria (PHP usaba el fichero `driverl.json`).
- El filtro `types` se recibe como cadena separada por comas.

## Verificación

Escrito sin poder compilar ni ejecutar. Pruebas pendientes: adjuntar un archivo de Drive a un mensaje de la IA (texto, PDF, docx, xlsx) y comprobar el consumo, usar el Pomodoro y añadir zonas horarias, y en Archivos la papelera (restaurar y borrar), archivos grandes, almacenamiento, búsqueda con filtros y compartir por enlace.
