# Arquitectura actual de Launchpad (lo que hace realmente el código)

Base: rama `main` en el commit `84caaaee`. Se marca cada módulo como **leído en detalle** o **solo README**.

## 1. Hallazgos que cambian el diseño

1. **Los JSON no están en Google Drive.** Viven en disco del servidor: `data/users/<sub>/<recurso>.json` (carpeta configurable con `data_dir`). Drive se usa para los archivos del usuario, la biblioteca de la IA y los iconos de enlaces.
2. **El README del repo está desactualizado.** No cita los recursos `notes`, `tasks`, `countdowns`, el panel lateral (`config.panel`, `config.modes`) ni las Noticias, que sí están en el código.
3. **El comentario de `index.php` dice «no hay almacenamiento de ficheros locales», pero sí lo hay** para trabajos de ZIP y conversión (`zipjobs/`, `convjobs/`), cachés y sesiones.
4. **Las sesiones son ficheros PHP** (`data/sessions/sess_*`). No son migrables: tras el cambio cada usuario tendrá que iniciar sesión una vez. Sus datos y sus tokens de Google sí se conservan.
5. **Los tokens de Google se guardan cifrados** (AES-256-GCM) en `data/users/<sub>/tokens.json` con el formato `{"enc":"v1","data":base64(iv[12] + tag[16] + ciphertext)}` y la clave `sha256(token_key)`. Si el servidor Rust usa la misma `token_key` puede descifrarlos y nadie tiene que reautorizar Drive.
6. **Hay iconos guardados como URL interna** `api/index.php?path=drive%2Fcontent&id=<id>` dentro de los datos; esa forma de URL debe seguir funcionando.

## 2. Flujo de una petición

Navegador → `app/index.html` + `app/js/*` → `app/api/index.php?path=<recurso>` (la reescritura de `app/.htaccess` convierte `api/x` en `api/index.php?path=x`) → `_lib.php` (cabeceras, sesión, saneado) → módulo del dominio → `data/users/<sub>/*.json` o API de Google.

## 3. Núcleo (leído en detalle)

### 3.1 Seguridad en `index.php` y `_lib.php`

- Sin CORS. En métodos que cambian estado: `Sec-Fetch-Site` debe ser `same-origin` o `none`; si hay `Origin`, su host debe coincidir con `Host` (y `Origin: null` se rechaza); `Content-Type` debe ser `application/json` o `multipart/form-data` (415 si no). Cuerpo JSON máximo 6 MB (413).
- Cabeceras: `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, HSTS si hay HTTPS.
- Sesión perezosa: solo existe fichero si la cookie `LPSESSID` apunta a una sesión real o si se está en login/callback. Caducidad absoluta de 14 días e inactividad de 7. Cookie `HttpOnly`, `SameSite=Lax`, `Secure` con HTTPS.
- Límite de uso por IP (`lp_rate_limit`): login 20/5 min, callback 30/5 min, cron-auth 20/5 min, y otros por módulo. Respeta `trusted_proxies` y `client_ip_header` de la configuración.
- Todo lo que escribe el cliente pasa por un saneador por recurso (`lp_clean_*`), con topes (p. ej. 100 secciones, 500 enlaces por sección, 200 grupos, 500 historial, 500 usos, 2 000 búsquedas, 500 excepciones del planificador, 50 alarmas, 200 notas, 500 tareas, 30 cuentas atrás, 6 modos).

### 3.2 OAuth con Google (`auth/login.php`, `auth/callback.php`)

- Authorization Code + PKCE (S256) + `state` (16 bytes aleatorios) guardados en la sesión; el callback exige que no hayan pasado más de 600 s.
- Parámetros: `scope = openid email profile <drive_scope>`, `access_type=offline`, `prompt=consent`.
- `drive_scope` se lee de la configuración: por defecto `https://www.googleapis.com/auth/drive`; si se configura un valor fuera de la lista permitida (`drive`, `drive.file`, `drive.readonly`) cae a `drive.file`.
- Callback: intercambia el código (`oauth2.googleapis.com/token`), pide `openidconnect.googleapis.com/v1/userinfo`, exige un `sub` con formato `[0-9A-Za-z_-]{1,64}`, aplica la lista blanca opcional `allowed_emails` (requiere `email_verified`), escribe `profile.json` (`sub, email, name, picture, created_at, last_login`), cifra y guarda los tokens (conserva el `refresh_token` anterior si Google no envía otro), regenera la sesión y redirige a `app_url`.
- Renovación: `getValidAccessToken` renueva si faltan menos de 60 s; `driveCall` reintenta una vez tras un 401. La renovación va bajo bloqueo por usuario para que dos procesos no la dupliquen.
- Secretos fuera del webroot: `private/secrets.php` (`token_key`, `google_client_id`, `google_client_secret`, `google_redirect_uri`, `cron_secret`, SMTP, claves de sistema de IA) y `private/config.php` (`app_url`, `data_dir`, `drive_scope`, `allowed_emails`, `upload_max_mb`, `trusted_proxies`).

### 3.3 Recursos de datos (`LP_WRITABLE`)

`links, sections, pinned, usage, history, searches, groups, config, planner, notes, tasks, countdowns`. Cada uno es un fichero `data/users/<sub>/<recurso>.json`; si no existe se siembra con `getDefaults()` (4 secciones y 6 enlaces de ejemplo, `config` con `theme=dark`, `language=auto`, `autoBackup=true`, `maxHistory=100`, `defaultsVersion=3`, `tutorialDone=false`). Un fichero ilegible devuelve `503 data_unreadable` (no se pisa).

Formas:

- `links`: `{ idSección: [ {id, name, url, img, added?} ] }` (`{}` si está vacío).
- `sections`: `[ {id, name, order} ]`.
- `pinned`: lista de enlaces (máx. 200).
- `usage`: `{ url: {name, url, img, count, lastUsed} }` (máx. 500, se queda con los más usados).
- `history`: `[ {id, name, url, img, timestamp} ]` (máx. 500; el tope efectivo es `config.maxHistory`).
- `searches`: `[ {q, ts} ]` (acepta también cadenas sueltas).
- `groups`: `[ {id, name, description, icon, links[], created, opens, lastOpened, openLog[]} ]`.
- `planner`: `{v, anchor, base:{mode, week:{1..7:[bloque]}, fortnight:{0..13:[bloque]}}, exceptions:[{id,scope,key,label,off,weekdays,blocks}], notify:{browser,email}}`; bloque = `{id, type: action|break, start, end|minutes, title, remind[]}`.
- `notes`: `[ {id, title, body, pinned, updatedAt} ]` (una sola destacada).
- `tasks`: `[ {id, title, done, due, priority, order, doneAt} ]`.
- `countdowns`: `[ {id, title, at, emoji, archived} ]`.
- `config`: solo claves conocidas: booleanos (`autoBackup, tutorialDone, showRecent, reduceMotion, aiRecommendations, hidePinned, hideMostUsed`), enumerados (`theme, language, density, openLinksIn`), enteros (`maxHistory, aiRecommendationsLastRun, defaultsVersion`), `defaultSection`, `sidebarTabs`, `panel`, `modes`, `newsPrefs`, `alarms[]`, `clockPrefs`, `calc`, `shortcuts`, `folderIcons`.

Otros ficheros por usuario (según README y código): `profile.json`, `tokens.json`, `foldersize.json` (caché de 10 min de tamaños de carpeta), `ai_suggestions.json`, presencia y correos del planificador, `chats/`, `zipjobs/`, `convjobs/`, y datos de Noticias. Globales: `data/sessions`, `data/ratelimit`, `data/suggestcache`, `data/webcache`, `data/wdcache`, `data/cron_health.json`.

### 3.4 Drive (`_drive.php`, leído en detalle)

Todo va contra `https://www.googleapis.com/drive/v3/files` con el token del usuario: listado (50 por página, `trashed = false`, orden carpeta/nombre), renombrar, mover a la papelera (máx. 100), metadatos, mkdir, subida reanudable en streaming (máx. 20 archivos, `upload_max_mb`, 25 por defecto), contenido en streaming con soporte de `Range` y exportación de Google Docs/Sheets/Slides (html, pdf, csv, txt) con CSP restrictiva, tamaño de carpeta (con tope de 15 s y 60 carpetas, parcial sin caché) y mover (`addParents/removeParents`). Los iconos propios se suben a `Launchpad/Link Icons`.

## 4. Módulos no leídos en detalle (solo README)

`_ai.php` (4 053 líneas), `_ai_custom.php`, `_ai_tools.php`, `_ai_web.php`, `_news.php`, `_zip.php`, `_convert.php`, `_convert_docs.php`, `_convert_img.php`, `_mail.php`, `_notify.php`, `_housekeeping.php`, `_suggest.php`. Se inspeccionarán antes de migrar cada uno y este documento se completará en el mismo commit que su migración.

Observaciones ya conocidas:

- **Conversión**: el README dice que usa GD y código propio, con `ffmpeg` y `soffice` como motores opcionales. Rust ejecutará `ffmpeg` como proceso externo con `tokio::process`.
- **ZIP**: trabajos reanudables por tandas (14 s o 32 MB) con estado en `zipjobs/`.
- **Cron**: un único endpoint `cron/admin` protegido por `cron_secret` ejecutado cada minuto (correos de alarmas y planificador, recomendaciones de IA, limpieza de ZIP, Noticias, mantenimiento).
- **Frontend**: `app.js` (≈3 370 líneas) no se ha leído; hay que comprobar qué formato de URL de API usa antes de dar por buena la compatibilidad.
