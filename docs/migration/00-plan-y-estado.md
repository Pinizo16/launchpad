# Migración de Launchpad a Rust + PostgreSQL: plan y estado

Rama: `feat/rust-postgres-migration`. **Los cambios se hacen solo en esta rama; la pull request se creará al terminar todo.**

## Alcance (corregido)

- Se migra **el backend** (PHP → Rust) y **el almacenamiento hacia delante** (JSON → PostgreSQL).
- **No se migran datos de usuarios existentes**: no hay importador de JSON, ni copia, ni verificación contra los ficheros de `data/users/`. PostgreSQL empieza vacío y cada usuario se crea al iniciar sesión con Google (con los valores por defecto de siempre).
- Se conservan todas las funcionalidades, el diseño y el frontend actual.
- Los ficheros de `data/` del servidor PHP no se tocan.

## Estado por fase

| # | Fase | Estado |
|---|------|--------|
| 1 | Esqueleto Rust, configuración, migraciones | Probado por el usuario |
| 2 | Autenticación Google, sesiones, `me`, `logout` | Probado por el usuario |
| 3 | Recursos de datos (`data`, 12 recursos, `track`, `wipe`) | Probado por el usuario (`04`) |
| 4 | Drive, ZIP de carpetas, conversión (ffmpeg, LibreOffice, poppler, qpdf) | Probado por el usuario (`05`, `06`) |
| 5 | IAs, núcleo: ajustes, claves cifradas, modelos, chat con streaming, historial | Probado por el usuario (`07`) |
| 6 | Extensiones de `main`: IAs bloque D (adjuntos de Drive, consumo, preferencias), Organización (enfoque y zonas), Archivos bloque C (papelera, grandes, almacenamiento, búsqueda, compartir) | Escrito, **sin compilar ni probar** (`08`) |
| 7 | Herramientas de IA: `wikidata`, `files` (archivos del chat en Drive) y `memory` | Escrito, **sin compilar ni probar** |
| 8 | IA restante: herramienta `web` y `searchkey`, biblioteca en Drive | Escrito y **compila** (tests unitarios de `ai_web`); sin probar contra Drive/PostgreSQL (`09`) |
| 8b | IA restante: proveedores `custom` (+ `custom-test`), sugerencias del panel (`insights`, `suggestions`) y recomendaciones del cron | Escrito (`ai_custom.rs`, `ai_rec.rs`), sin verificar |
| 9 | Noticias (`news/*`, herramienta `ai/news`, cron de Noticias) | Escrito (`news.rs`), sin verificar |
| 10 | Sugerencias de búsqueda (`suggest`), `presence`, correo (alarmas y planificador), cron, mantenimiento | Escrito y **compila** (tests unitarios); sin probar con SMTP/PostgreSQL reales (`09`). El cron ya llama a los pasos de IA y noticias |
| 11 | Sincronizar con lo último de `main` y revisar el frontend (`app.js`) | Pendiente |
| 12 | Pruebas completas y pull request | Pendiente |

## Cambios de `main` ya incorporados

- `config.searchEngine` (selector de buscador).
- Cabecera `Permissions-Policy: microphone=(self)` (dictado por voz).
- Extensiones: IAs bloque D, Organización bloque B y Archivos bloque C. `_ai.php` no ha cambiado desde la subida inicial; las novedades de IAs están en `_x_ai.php`.

**Antes de cerrar hay que releer `main`**: según el usuario siguen en marcha panel lateral, organización, archivos, IAs, actividad, apariencia y seguridad, y puede haber nuevos `_x_*.php`.

## Aviso de verificación

El entorno del asistente no tiene PostgreSQL ni acceso a Google/SMTP. Lo confirmado por el usuario llega hasta la fase 5. Las fases 6 a 10 (parte hecha) **compilan** (`cargo check`, 18 tests unitarios en verde con una toolchain reciente) pero **no se han ejecutado contra una base de datos ni servicios reales**: pruébalas como las anteriores.

Nota: `Cargo.lock` está versionado. Usa una toolchain reciente (1.88 o superior): con Cargo 1.75 no compila.

## Arquitectura Rust

```
backend/
  Cargo.toml
  .env.example           (sin credenciales reales)
  migrations/            (SQLx; versiones con marca de tiempo)
  src/
    main.rs              arranque, estado, limpieza de sesiones, cierre ordenado
    config.rs            variables de entorno (.env solo en desarrollo)
    db.rs                pool PostgreSQL y migraciones
    error.rs             AppError → respuestas JSON {error, code} como PHP
    ratelimit.rs         límite de uso en memoria
    ctx.rs               contexto de la petición (método, cabeceras, query, IP, cuerpo)
    auth.rs              sesiones, OAuth Google (PKCE), cifrado de tokens, CSRF
    google.rs            tokens de Google, renovación, llamadas a Drive y cifrado reutilizable
    util.rs              equivalentes de funciones PHP (casts, lp_clean_*, URL y fechas)
    clean.rs, repo.rs, data_routes.rs   recursos de datos
    drive.rs             Drive (núcleo)
    drive_views.rs       Archivos bloque C (extensión)
    zip.rs               ZIP de carpetas y selecciones
    convert.rs           conversión, compresión y reducción
    ai.rs                IAs: núcleo (ajustes, claves, modelos, chat, historial)
    ai_x.rs              IAs: bloque D (extensión; va delante de ai.rs)
    ai_tools.rs          IAs: wikidata, files y memory
    org.rs               Organización: enfoque y zonas horarias (extensión)
    routes.rs            /app/api/<ruta> y /app/api/index.php?path=<ruta> + estáticos
```

Compatibilidad que respeta el servidor Rust:

- Responde a `/app/api/<ruta>` y a `/app/api/index.php?path=<ruta>` (esta forma está incrustada en URLs de iconos).
- Login en `/app/api/auth/login.php` y `/app/api/auth/callback.php`.
- Mismas reglas CSRF y mismos códigos de error que PHP.
- Solo se sirven `index.html`, `app/`, `assets/` y `docs/`; nunca `app/api/*.php`, `data/`, `private/`, `backend/` ni ficheros ocultos.
- Endpoints no migrados: `501 {"code":"not_migrated"}`.
- Las extensiones se despachan **antes** que el núcleo, como `lp_ext_dispatch` en PHP.

## Ejecutar en local (Windows)

1. `cd backend`, copia `.env.example` a `.env` y rellena `DATABASE_URL`, `GOOGLE_*` y `LP_TOKEN_KEY`.
2. En Google Cloud Console, añade como URI de redirección `http://localhost:8080/app/api/auth/callback.php` (y pón lo mismo en `GOOGLE_REDIRECT_URI`).
3. Para las conversiones, instala lo que quieras ofrecer y ponlo en el `PATH`: ffmpeg (vídeo, audio, imágenes), LibreOffice (documentos), poppler (`pdftotext`, `pdftoppm`), qpdf o ghostscript (PDF).
4. `cargo run` y abre `http://localhost:8080/app/`.

Si la base ya tiene la tabla `tasks` y migraciones del proyecto de prueba, no se tocan (las tareas de Launchpad son `user_tasks`; el arranque ignora migraciones desconocidas).

## Variables de entorno

| Variable | Obligatoria | Por defecto | Uso |
|---|---|---|---|
| `DATABASE_URL` | sí | — | Conexión PostgreSQL (la contraseña solo en `.env` o en el entorno real) |
| `LP_BIND_ADDR` | no | `127.0.0.1:8080` | Dirección y puerto |
| `LP_STATIC_DIR` | no | `..` | Raíz del proyecto para los estáticos |
| `LP_RUN_MIGRATIONS` | no | `true` | Aplica migraciones al arrancar |
| `LP_DB_MAX_CONNECTIONS` | no | `10` | Tamaño del pool |
| `LP_APP_URL` | no | `/app/` | A dónde vuelve el usuario tras el login |
| `LP_COOKIE_SECURE` | no | `false` | `true` en producción con HTTPS |
| `LP_TRUST_PROXY` | no | `false` | `true` detrás de nginx: usa `X-Forwarded-For` para el límite por IP |
| `LP_UPLOAD_MAX_MB` | no | `25` | Tamaño máximo por archivo subido a Drive (1-500) |
| `LP_TIMEZONE` | no | `Europe/Madrid` | Zona horaria de la aplicación (meses del consumo de IA, días del enfoque) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | para login | — | Cliente OAuth de Google |
| `LP_TOKEN_KEY` | para login | — | Mínimo 32 caracteres aleatorios; cifra los tokens de Google y las API keys de IA, y firma las referencias de adjuntos |
| `LP_DRIVE_SCOPE` | no | `https://www.googleapis.com/auth/drive` | Uno de `drive`, `drive.file`, `drive.readonly` |
| `LP_ALLOWED_EMAILS` | no | vacío | Lista blanca separada por comas |
| `LP_BIN_DIR`, `LP_BIN_FFMPEG`, `LP_BIN_SOFFICE`, `LP_BIN_PDFTOTEXT`, `LP_BIN_PDFTOPPM`, `LP_BIN_GS`, `LP_BIN_QPDF` | no | busca en el `PATH` | Ubicación de los programas externos |
| `LP_CONV_THREADS` | no | `2` | Hilos de ffmpeg |
| `LP_CONV_MAX_PARALLEL` | no | `2` | Conversiones simultáneas en todo el servidor |
| `RUST_LOG` | no | `info,sqlx=warn` | Nivel de registro |

| `LP_OPENROUTER_KEY` (o `OPENROUTER_API_KEY`), `LP_OPENROUTER_MODEL` | para recomendaciones de IA | —, `openrouter/free` | Clave y modelo de sistema (OpenRouter) con los que el cron genera las recomendaciones de cambios del panel |
| `LP_CRON_SECRET` | para el cron | — | Secreto de `/cron/*` (`?secret=`). Sin él, el cron responde 403 |
| `LP_SMTP_HOST`, `LP_SMTP_PORT` | no | `smtp.hostinger.com`, `465` | Servidor SMTP |
| `LP_SMTP_USER`, `LP_SMTP_PASSWORD`, `LP_SMTP_FROM`, `LP_SMTP_FROM_NAME` | para correo | vacío, vacío, = usuario, `Launchpad` | Cuenta y remitente. Sin contraseña no se envía nada |
| `LP_SMTP_SECURE` | no | `ssl` | `ssl` = SMTPS (465); `tls` = STARTTLS (587) |

Cron: llama cada minuto a `GET /app/api/index.php?path=cron/admin&secret=…` (también `cron/reminders`, `cron/test-mail?to=…`, `cron/housekeeping`).

## Funcionalidades migradas

Ver la tabla de fases. Detalle por módulo: `04-recursos-de-datos.md`, `05-drive.md`, `06-zip-y-conversion.md`, `07-ia-nucleo.md`, `08-extensiones-de-main.md`.

`ai_tools.rs` (`ai/wikidata`, `ai/files`, `ai/memory`): wikidata con caché en memoria de 1 h; `files` y `memory` son un proxy hacia Drive con el OAuth del usuario (el servidor no guarda archivos ni memorias; solo los identificadores de carpeta en `ai_drive_state` y `ai_chat_folders`); plazo de 8 s por operación; la memoria se escribe con comprobación de versión de Drive y rechaza contraseñas y claves.
