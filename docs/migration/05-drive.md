# Google Drive en Rust

Port de `_drive.php` (`app/api/drive/*`). Los tokens se leen de `google_tokens` (cifrados con `LP_TOKEN_KEY`), se renuevan solos (60 s antes de caducar o tras un 401) y la renovación bloquea la fila del usuario para que dos peticiones no la dupliquen.

## Endpoints migrados

| Ruta | Método | Notas |
|---|---|---|
| `drive/list` | GET | 50 por página, `trashed = false`, carpetas primero; `403 drive_permission` con la pista del scope |
| `drive/rename` | POST | `{id, name}`; errores `drive_rename` |
| `drive/delete` | POST | `{ids[]}` (máx. 100) o `{id}`; a la papelera; todos los ids se validan antes de empezar |
| `drive/meta` | GET | `id` en la query o en el segmento; `root` devuelve «Mi unidad» |
| `drive/mkdir` | POST | `{name, parentId}` |
| `drive/move` | POST | `{ids[], folderId}` (máx. 100); invalida la caché de tamaños |
| `drive/content` | GET | Streaming desde Google con `Range`; exportación de Docs/Sheets/Slides (html, pdf, csv, txt); mismas CSP y lista de tipos «en línea» |
| `drive/folder-size` | GET | Caché de 10 min en `folder_size_cache`; tope de 15 s y 60 carpetas; total parcial marcado `partial:true` y sin caché |
| `drive/upload` | POST multipart | Hasta 20 archivos de `LP_UPLOAD_MAX_MB` (25 por defecto); se guardan en temporales y se suben a Drive en streaming (subida reanudable); `{ok, uploaded, count, tooLarge}` |
| `drive/icon-upload` | POST multipart | PNG/JPEG/GIF/WebP ≤ 2 MB comprobados por firma de bytes; carpeta «Launchpad/Link Icons» |
| `drive/icon-delete` | POST | A la papelera |

## Pendiente en Drive

`drive/convert-caps`, `drive/convert/*` (conversión con FFmpeg y compresión) y `drive/zip-job/*` responden `501 not_migrated`.

## Desviaciones respecto a PHP

- El tipo MIME de `drive/upload` es el que declara el cliente (PHP lo detectaba por contenido).
- La carpeta «Link Icons» no migra la antigua «iconosaccesos» (no hay instalaciones previas).
- Si falla la red hacia Google se responde 502 (PHP trataba el código 0 como respuesta vacía).
- La respuesta de `upload` devuelve estos campos de cada archivo: `id, name, mimeType, size, modifiedTime, webViewLink, iconLink, parents` (PHP no los fijaba en este fichero).

## Verificación

Escrito sin poder compilar ni ejecutar. Pruebas pendientes en la app: listar y navegar carpetas, crear, renombrar, mover, enviar a la papelera, subir uno y varios archivos (y uno que supere el límite), previsualizar imagen/PDF/vídeo (con avance en el reproductor, que usa `Range`), descargar un Google Doc, ver el tamaño de una carpeta y subir y borrar un icono personalizado.
