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
| 1 | Inspección y documentación de la arquitectura actual | **Parcial**: núcleo, Drive, ZIP y conversión leídos línea a línea; IA, Noticias, correo y limpieza solo a nivel de README |
| 2 | Endpoints y estructuras de datos | **Parcial**: faltan `ai/*`, `news/*` y las extensiones (`_ext.php`) |
| 3 | Esqueleto Rust, configuración, migraciones | Probado por el usuario |
| 4 | Autenticación Google, sesiones, `me`, `logout` | Probado por el usuario |
| 5 | Recursos de datos (`data`, 12 recursos, `track`, `wipe`) | Probado por el usuario (`04-recursos-de-datos.md`) |
| 6 | Drive: listar, renombrar, papelera, mover, subir, contenido, tamaño, iconos | Escrito, **sin compilar ni probar** (`05-drive.md`) |
| 7 | ZIP por trabajos, conversión con ffmpeg/LibreOffice/poppler/qpdf | Escrito, **sin compilar ni probar** (`06-zip-y-conversion.md`) |
| 8 | IA, Noticias, sugerencias, presencia, correo, cron, extensiones | Pendiente |
| 9 | Sincronizar con los cambios nuevos de `main` | Pendiente (ver abajo) |
| 10 | Adaptación del frontend y pruebas completas | Pendiente |

## Cambios de `main` que hay que incorporar antes de terminar

La base de esta rama es `84caaaee`. Desde entonces `main` ha recibido (hasta `5f910ba4`):

- **Organización (Bloque B)**: registro de extensiones (`_ext.php`, ficheros `_x_*.php`), rutas y ganchos de extensión (`lp_ext_dispatch`, `lp_ext_fire('wipe', …)`), módulo de enfoque (Pomodoro con registro de sesiones) y zonas horarias. Tienen datos propios por usuario que aquí aún no existen.
- **Ajustes: selector de buscador** (`config.searchEngine`; ya contemplado).
- `lp_news_wipe_user` en `wipe` y `lp_news_touch` / `lp_news_index_sync` en los datos (Noticias).

Según el usuario siguen en marcha: panel lateral, organización, archivos, IAs, actividad, apariencia y seguridad. **Antes de cerrar hay que releer `main` y portar lo que haya cambiado** (incluido `_drive.php`, `_zip.php` y `_convert*.php` si cambian por «archivos»).

## Aviso de verificación

El entorno del asistente no tiene Rust, PostgreSQL ni red. Lo confirmado por el usuario: compila el esqueleto, funciona el login con Google y funcionan los recursos de datos. **Drive, ZIP y conversión están sin compilar hasta que lo compiles tú**: ejecuta `cargo check` y pasa los errores.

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
    ratelimit.rs         límite de uso por IP en memoria
    ctx.rs               contexto de la petición (método, cabeceras, query, IP, cuerpo)
    auth.rs              sesiones, OAuth Google (PKCE), cifrado de tokens, CSRF
    google.rs            tokens de Google, renovación y llamadas a la API de Drive
    util.rs              equivalentes de funciones PHP (casts, lp_clean_*, URL y fechas)
    clean.rs             saneadores de los recursos de datos
    repo.rs              consultas SQLx de los recursos, siembra, track y wipe
    data_routes.rs       manejadores de data, recursos, track y wipe
    drive.rs             rutas de Google Drive
    zip.rs               ZIP de carpetas y selecciones
    convert.rs           conversión, compresión y reducción de archivos
    routes.rs            /app/api/<ruta> y /app/api/index.php?path=<ruta> + estáticos
    (por añadir)         IA, Noticias, correo, cron
```

Compatibilidad que respeta el servidor Rust:

- Responde a `/app/api/<ruta>` y a `/app/api/index.php?path=<ruta>` (esta forma está incrustada en URLs de iconos).
- Login en `/app/api/auth/login.php` y `/app/api/auth/callback.php`.
- Mismas reglas CSRF y mismos códigos de error que PHP.
- Solo se sirven `index.html`, `app/`, `assets/` y `docs/`; nunca `app/api/*.php`, `data/`, `private/`, `backend/` ni ficheros ocultos.
- Endpoints no migrados: `501 {"code":"not_migrated"}`.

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
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | para login | — | Cliente OAuth de Google |
| `LP_TOKEN_KEY` | para login | — | Mínimo 32 caracteres aleatorios; cifra los tokens de Google en la base |
| `LP_DRIVE_SCOPE` | no | `https://www.googleapis.com/auth/drive` | Uno de `drive`, `drive.file`, `drive.readonly` |
| `LP_ALLOWED_EMAILS` | no | vacío | Lista blanca separada por comas |
| `LP_BIN_DIR`, `LP_BIN_FFMPEG`, `LP_BIN_SOFFICE`, `LP_BIN_PDFTOTEXT`, `LP_BIN_PDFTOPPM`, `LP_BIN_GS`, `LP_BIN_QPDF` | no | busca en el `PATH` | Ubicación de los programas de conversión |
| `LP_CONV_THREADS` | no | `2` | Hilos de ffmpeg |
| `LP_CONV_MAX_PARALLEL` | no | `2` | Conversiones simultáneas en todo el servidor |
| `RUST_LOG` | no | `info,sqlx=warn` | Nivel de registro |

Previstas: `LP_CRON_SECRET`, SMTP y claves de sistema de IA.

## Funcionalidades migradas y pruebas

| Funcionalidad | Estado |
|---|---|
| `health`, login con Google, callback, `me`, `logout`, CSRF, sesiones | Probado por el usuario |
| `data`, los 12 recursos, `track`, `wipe`, siembra de valores por defecto | Probado por el usuario |
| Drive (listar, renombrar, papelera, mover, mkdir, subir, contenido, tamaño, iconos) | Escrito, **sin compilar ni probar** |
| ZIP de carpetas y selecciones | Escrito, **sin compilar ni probar** |
| Conversión, compresión y reducción (ffmpeg, LibreOffice, poppler, qpdf, zip) | Escrito, **sin compilar ni probar**; no portados el motor GD y el de documentos PHP |

Pendiente: IA, Noticias, sugerencias, presencia, correo, cron y extensiones.
