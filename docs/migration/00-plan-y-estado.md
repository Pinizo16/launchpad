# Migración de Launchpad a Rust + PostgreSQL: plan y estado

Rama: `feat/rust-postgres-migration` (una única pull request; las fases siguientes se añaden como commits).

**Prioridad absoluta: no perder datos ni funcionalidades.** Ningún JSON original se borra ni se deja de leer hasta que la importación esté verificada.

## Estado por fase

| # | Fase | Estado |
|---|------|--------|
| 1 | Inspección y documentación de la arquitectura actual | **Parcial**: núcleo leído línea a línea (ver `01-arquitectura-actual.md`); IA, Noticias, ZIP, conversión, correo y limpieza solo a nivel de README |
| 2 | Endpoints y estructuras JSON | **Parcial**: endpoints del router, `data`, `drive/*` y `auth/*` inventariados; faltan los de `ai/*` y `news/*` (`02-endpoints-php-a-rust.md`) |
| 3 | Arquitectura Rust equivalente | Diseñada (abajo) y esqueleto en `backend/` |
| 4 | Esquema PostgreSQL | **Núcleo diseñado** (`03-esquema-postgresql.md`); IA, Noticias, avisos, ZIP y conversión quedan para migraciones posteriores |
| 5 | Migraciones SQL | `0001` escrita, **sin ejecutar todavía** |
| 6 | Conexión y configuración en Rust | Esqueleto escrito, **sin compilar todavía** |
| 7 | Migración progresiva del backend | Pendiente (ningún endpoint migrado) |
| 8 | Importador de JSON | Pendiente (diseño en `03-esquema-postgresql.md`) |
| 9 | Adaptación del frontend | Pendiente; el objetivo es no tocarlo |
| 10 | Pruebas de funcionalidad | Pendiente |

## Aviso de verificación

El asistente que preparó este primer commit trabaja sin Rust, sin PostgreSQL y sin red. **Nada de lo que hay en `backend/` se ha compilado ni ejecutado.** Hasta que lo compiles tú en local, tómalo como código sin verificar. Primer paso en tu máquina: `cd backend && cargo check` y avisar de cualquier error para corregirlo en esta misma PR.

## Arquitectura Rust prevista

```
backend/
  Cargo.toml
  .env.example           (sin credenciales reales)
  migrations/            (SQLx; versiones con marca de tiempo)
  src/
    main.rs              arranque, tracing, cierre ordenado
    config.rs            variables de entorno (.env solo en desarrollo)
    db.rs                pool PostgreSQL y migraciones
    error.rs             AppError → respuestas JSON {error, code} como PHP
    routes.rs            entradas /app/api/<ruta> y /app/api/index.php?path=<ruta> + estáticos
    (por añadir)         models/, repo/, auth/, google/, files/, media/, cron/
```

Puntos de compatibilidad que el servidor Rust debe respetar:

- El frontend cuelga la API de `app/api/`. Hay que responder tanto a `/app/api/<ruta>` (la reescritura de `app/.htaccess`) como a `/app/api/index.php?path=<ruta>`; este segundo formato también está guardado dentro de los datos de los usuarios (iconos de carpeta con `api/index.php?path=drive%2Fcontent&id=...`).
- Las rutas de login son `app/api/auth/login.php` y `app/api/auth/callback.php`.
- Mismas reglas CSRF (`Sec-Fetch-Site`, `Origin`, `Content-Type` JSON o multipart) y mismos códigos de error (`401 auth_required`, `503 data_unreadable`, etc.).
- El servidor estático no debe exponer nunca `app/api/*.php`, `data/`, `private/`, `backend/` ni ficheros ocultos (en Apache lo hacía `.htaccess`).
- Hasta migrar cada endpoint, Rust responde `501 {"code":"not_migrated"}` en vez de fallar en silencio.

## Ejecutar en local (Windows)

1. Haz una copia de seguridad de tu base de datos actual: `pg_dump -U launchpad_app -d launchpad -F c -f launchpad_antes_de_migrar.dump`.
2. Revisa qué hay ya: `SELECT * FROM _sqlx_migrations;` y `\dt`. Tu proyecto de prueba creó `tasks`; **no se toca** (las tareas de Launchpad van en `user_tasks`).
3. `cd backend`, copia `.env.example` a `.env` y pon tu contraseña en `DATABASE_URL`.
4. `cargo run` (con las herramientas de Rust y MSVC que ya tienes). Escucha en `http://127.0.0.1:8080`.
5. Comprueba `http://127.0.0.1:8080/app/api/health`.

## Variables de entorno

| Variable | Obligatoria | Por defecto | Uso |
|---|---|---|---|
| `DATABASE_URL` | sí | — | Conexión PostgreSQL (la contraseña solo en `.env` o en el entorno real) |
| `LP_BIND_ADDR` | no | `127.0.0.1:8080` | Dirección y puerto del servidor |
| `LP_STATIC_DIR` | no | `..` | Raíz del proyecto desde la que se sirven `index.html`, `app/`, `assets/` y `docs/` |
| `LP_RUN_MIGRATIONS` | no | `true` | Aplica las migraciones al arrancar |
| `LP_DB_MAX_CONNECTIONS` | no | `10` | Tamaño del pool |
| `RUST_LOG` | no | `info,sqlx=warn` | Nivel de registro |

Previstas para la fase de autenticación (aún no se leen): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `LP_TOKEN_KEY` (mínimo 32 caracteres, la misma que `token_key` de PHP para poder descifrar `tokens.json`), `LP_APP_URL`, `LP_CRON_SECRET`, `LP_DATA_DIR`, `LP_ALLOWED_EMAILS`, SMTP y claves de sistema de IA.

## Funcionalidades migradas y pruebas

Ninguna todavía. Esta tabla se rellenará según avancen los commits.
