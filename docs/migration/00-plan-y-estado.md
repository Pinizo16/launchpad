# Migración de Launchpad a Rust + PostgreSQL: plan y estado

Rama: `feat/rust-postgres-migration` (una única pull request; las fases siguientes se añaden como commits).

## Alcance (corregido)

- Se migra **el backend** (PHP → Rust) y **el almacenamiento hacia delante** (JSON → PostgreSQL).
- **No se migran datos de usuarios existentes**: no hay importador de JSON, ni copia, ni verificación contra los ficheros de `data/users/`. PostgreSQL empieza vacío y cada usuario se crea al iniciar sesión con Google (con los valores por defecto de siempre).
- Se conservan todas las funcionalidades, el diseño y el frontend actual.
- Los ficheros de `data/` del servidor PHP no se tocan.

## Estado por fase

| # | Fase | Estado |
|---|------|--------|
| 1 | Inspección y documentación de la arquitectura actual | **Parcial**: núcleo leído línea a línea; IA, Noticias, ZIP, conversión, correo y limpieza solo a nivel de README |
| 2 | Endpoints y estructuras de datos | **Parcial**: faltan `ai/*` y `news/*` |
| 3 | Arquitectura Rust | Compila y arranca (probado por el usuario hasta el login) |
| 4 | Esquema PostgreSQL | Núcleo diseñado (`0001`, `0002`, `0003`); IA, Noticias, avisos, ZIP y conversión, pendientes |
| 5 | Migraciones SQL | `0001` aplicada y probada por el usuario; `0002` y `0003` escritas, sin ejecutar |
| 6 | Conexión y configuración | Probada |
| 7 | Autenticación Google, sesiones, `me`, `logout` | **Probada por el usuario** (login con su cuenta de Google funciona) |
| 8 | Recursos de datos (`data`, 12 recursos, `track`, `wipe`) | Escritos, **sin compilar ni probar** (`04-recursos-de-datos.md`) |
| 9 | Drive, ZIP, conversión con FFmpeg, IA, Noticias, correo, cron | Pendiente |
| 10 | Adaptación del frontend y pruebas completas | Pendiente |

## Aviso de verificación

El entorno del asistente no tiene Rust, PostgreSQL ni red. Lo confirmado por el usuario: compila el esqueleto y funciona el login con Google. **Lo posterior (recursos de datos) está sin compilar hasta que lo compiles tú**: ejecuta `cargo check` y pasa los errores.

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
    auth.rs              sesiones, OAuth Google (PKCE), cifrado de tokens, CSRF
    util.rs              equivalentes de funciones PHP (casts, lp_clean_*, URL y fechas)
    clean.rs             saneadores de los recursos de datos
    repo.rs              consultas SQLx de los recursos, siembra, track y wipe
    data_routes.rs       manejadores de data, recursos, track y wipe
    routes.rs            /app/api/<ruta> y /app/api/index.php?path=<ruta> + estáticos
    (por añadir)         google/ (Drive), files/, media/, cron/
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
3. `cargo run` y abre `http://localhost:8080/app/`.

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
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | para login | — | Cliente OAuth de Google |
| `LP_TOKEN_KEY` | para login | — | Mínimo 32 caracteres aleatorios; cifra los tokens de Google en la base |
| `LP_DRIVE_SCOPE` | no | `https://www.googleapis.com/auth/drive` | Uno de `drive`, `drive.file`, `drive.readonly` |
| `LP_ALLOWED_EMAILS` | no | vacío | Lista blanca separada por comas |
| `RUST_LOG` | no | `info,sqlx=warn` | Nivel de registro |

Previstas: `LP_CRON_SECRET`, SMTP y claves de sistema de IA.

## Funcionalidades migradas y pruebas

| Funcionalidad | Estado |
|---|---|
| `health`, login con Google, callback, `me`, `logout`, CSRF, sesiones | Probado por el usuario (login) |
| `data` y los 12 recursos, `track`, `wipe`, siembra de valores por defecto | Escrito, **sin compilar ni probar** |

El resto, pendiente: Drive, ZIP, conversión, IA, Noticias, sugerencias, presencia, correo y cron.
