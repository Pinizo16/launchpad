# Equivalencia de endpoints PHP → Rust

Todos cuelgan de `app/api/`. Entrada única en PHP: `index.php?path=<recurso>[/<acción>]`. «Estado» = estado de la migración (nada migrado todavía salvo `health` en el esqueleto, sin compilar).

## Núcleo (leído en detalle)

| Ruta | Método | Auth | Respuesta / notas | Estado |
|---|---|---|---|---|
| `health` | GET | no | `{ok, app, authenticated, cron}`; con `?secret=` añade errores del cron | Esqueleto |
| `me` | GET | no | `{authenticated:false}` o `{authenticated, sub, email, name, picture}` | Pendiente |
| `logout` | POST | no | `{ok:true}` y destruye la sesión | Pendiente |
| `auth/login.php` | GET | no | 302 a Google (PKCE + state) | Pendiente |
| `auth/callback.php` | GET | no | 302 a `app_url`; páginas HTML de error 400/403/429/502/503 | Pendiente |
| `data` (o vacío) | GET | sí | Todos los recursos + `user:{email,name}`; registra actividad para Noticias | Pendiente |
| `data` | POST | sí | Cuerpo parcial; cada clave de `LP_WRITABLE` se sanea y se guarda; `{ok:true}` | Pendiente |
| `links`, `sections`, `pinned`, `usage`, `history`, `searches`, `groups`, `config`, `planner`, `notes`, `tasks`, `countdowns` | GET | sí | Devuelve el recurso (`{}` en mapas vacíos) | Pendiente |
| (mismos) | POST/PUT | sí | Sanea y guarda; `config` sincroniza el índice de Noticias | Pendiente |
| `track` | POST | sí | Suma uso del enlace y lo añade al historial bajo bloqueo; `{ok:true}` | Pendiente |
| `wipe` | POST | sí | Exige `{confirm:"DELETE"}`; restablece los recursos y el perfil de Noticias | Pendiente |
| `presence` | POST | sí | Latido para los avisos por correo; `{ok:true}` | Pendiente |
| `suggest` | GET | sí | Proxy de sugerencias de búsqueda (caché 10 min, 180/min) | Pendiente (módulo sin leer) |
| `cron/admin`, `cron/housekeeping`, `cron/news`, `cron/news-check`, `cron/reminders`, `cron/test-mail` | GET/POST | `?secret=` | JSON con el resultado por módulo | Pendiente |

## Drive (leído en detalle)

| Ruta | Método | Notas | Estado |
|---|---|---|---|
| `drive/list` | GET | `folderId`, `pageToken` → `{files, folderId, nextPageToken, source:"google_drive"}` | Pendiente |
| `drive/rename` | POST | `{id, name}` | Pendiente |
| `drive/delete` | POST | `{ids[]}` máx. 100, a la papelera | Pendiente |
| `drive/meta` | GET | `id` en query o en el segmento | Pendiente |
| `drive/mkdir` | POST | `{name, parentId}` | Pendiente |
| `drive/upload` | POST multipart | hasta 20 archivos; `{ok, uploaded, count, tooLarge}` | Pendiente |
| `drive/icon-upload`, `drive/icon-delete` | POST | PNG/JPEG/GIF/WebP ≤ 2 MB en `Launchpad/Link Icons` | Pendiente |
| `drive/content` | GET | streaming con `Range`, `download`, `format` | Pendiente |
| `drive/folder-size` | GET | caché de 10 min; `partial:true` si no terminó | Pendiente |
| `drive/move` | POST | `{ids[], folderId}` máx. 100 | Pendiente |
| `drive/convert-caps` | GET | capacidades del servidor | Pendiente |
| `drive/convert/{start,probe,plan,dest,cancel,status,tick}` | POST/GET | trabajos por tandas | Pendiente |
| `drive/zip-job/{start,tick,status,cancel,delivered,download}` | POST/GET | trabajos por tandas | Pendiente |

## Por inventariar (módulos sin leer)

- `ai/*` (`_ai.php`): proveedores, chat SSE, historial, biblioteca en Drive, recomendaciones.
- `news/*` (`_news.php`): feed, feedback, reinicio de perfil, catálogo de medios.

Ambos se completarán antes de implementar su migración.
