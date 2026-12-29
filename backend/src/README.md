# backend/src: módulos

Cada carpeta es un módulo; su `mod.rs` declara los archivos que contiene.

## Raíz: arranque y rutas

| Archivo | Qué hace |
|---|---|
| `main.rs` | Arranque, estado compartido y cierre |
| `routes.rs` | Rutas de la API, estáticos y cabeceras de seguridad |

## `infra/`: infraestructura

| Archivo | Qué hace |
|---|---|
| `config.rs` | Variables de entorno |
| `ctx.rs` | Contexto de cada petición |
| `db.rs` | Conexión y migraciones |
| `error.rs` | Errores como respuestas JSON |
| `ratelimit.rs` | Límite de uso en memoria |
| `util.rs` | Equivalentes de funciones PHP |

## `account/`: cuenta y datos

| Archivo | Qué hace |
|---|---|
| `auth.rs` | Sesiones, OAuth de Google, cifrado y CSRF |
| `google.rs` | Tokens de Google y llamadas a Drive |
| `data_routes.rs` | Rutas de datos de usuario |
| `repo.rs` | Acceso a PostgreSQL |
| `clean.rs` | Saneado de lo que envía el cliente |
| `appearance.rs` | Validación de la apariencia |

## `files/`: archivos

| Archivo | Qué hace |
|---|---|
| `drive.rs` | Operaciones principales de Drive |
| `drive_views.rs` | Papelera, almacenamiento, búsqueda y compartir |
| `zip.rs` | ZIP de carpetas y selecciones |
| `convert.rs` | Conversión y compresión |
| `preview.rs` | Vista previa en servidor |
| `tools.rs` | Detección de entorno y programas instalados |

## `ai/`: IAs

| Archivo | Qué hace |
|---|---|
| `mod.rs` | Ajustes, claves, modelos, chat e historial |
| `ai_x.rs` | Adjuntos, consumo y preferencias |
| `ai_custom.rs` | Proveedores personalizados (el código pegado se analiza, no se ejecuta) |
| `ai_tools.rs` | Wikidata, archivos del chat y memoria |
| `ai_tools/library.rs` | Biblioteca en Drive |
| `ai_web.rs` | Búsqueda y lectura web |
| `ai_rec.rs` | Recomendaciones de cambios del panel |

## `services/`: organización, noticias y tareas

| Archivo | Qué hace |
|---|---|
| `org.rs` | Pomodoro y zonas horarias |
| `news.rs` | Noticias |
| `suggest.rs` | Sugerencias de búsqueda |
| `notify.rs` | Presencia y avisos del planificador |
| `mail.rs` | Envío SMTP |
| `cron.rs` | Tareas periódicas y estado de salud |
