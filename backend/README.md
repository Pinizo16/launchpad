# backend: servidor Rust

Sirve la API (`/app/api/...`) y los archivos estáticos, con PostgreSQL como almacenamiento.

```bash
cp .env.example .env   # y rellenarlo
cargo run --release
cargo test
```

| Elemento | Qué hace |
|---|---|
| `src/` | Código ([detalle](src/README.md)) |
| `migrations/` | Esquema de la base de datos ([detalle](migrations/README.md)) |
| `Cargo.toml, Cargo.lock` | Dependencias |
| `.env.example` | Plantilla de configuración |
| `iniciar_launchpad.bat` | Arranque en Windows y apertura en Opera GX. El panel compila la web (Bun 1.4.4+) y Rust, recompila al guardar en `src/` y lanza las tareas del cron (IA, correos, noticias, limpieza) con `LP_CRON_SECRET` |

## Variables de entorno

| Variable | Por defecto o requisito | Uso |
|---|---|---|
| `DATABASE_URL` | obligatoria | Conexión PostgreSQL |
| `GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI` | para iniciar sesión | Cliente OAuth |
| `LP_TOKEN_KEY` | para iniciar sesión | 32+ caracteres; cifra tokens y claves |
| `LP_BIND_ADDR` | `127.0.0.1:8080` | Dirección de escucha |
| `LP_STATIC_DIR` | `..` | Raíz de los estáticos |
| `LP_APP_URL` | `/app/` | Destino tras el login |
| `LP_RUN_MIGRATIONS` | `true` | Migrar al arrancar |
| `LP_DB_MAX_CONNECTIONS` | `10` | Tamaño del pool |
| `LP_COOKIE_SECURE` | `false` | `true` con HTTPS |
| `LP_TRUST_PROXY` | `false` | `true` detrás de un proxy |
| `LP_ALLOWED_EMAILS` | vacío | Lista blanca, separada por comas |
| `LP_DRIVE_SCOPE` | `drive` | Permiso de Drive |
| `LP_UPLOAD_MAX_MB` | `25` | Máximo por archivo |
| `LP_TIMEZONE` | `Europe/Madrid` | Zona horaria |
| `LP_ENV` | `auto` | `local`, `production` o `auto` |
| `LP_SERVER_TOOLS` | `auto` | Vistas previas con programas del servidor (`auto`: solo en local) |
| `LP_BIN_DIR, LP_BIN_*` | `PATH` | Ubicación de programas externos |
| `LP_CONV_THREADS, LP_CONV_MAX_PARALLEL` | `2` | Límites de conversión |
| `LP_OPENROUTER_KEY, LP_OPENROUTER_MODEL` | vacío, `openrouter/free` | Recomendaciones del cron |
| `LP_CRON_SECRET` | vacío | Protege `/cron/*` |
| `LP_SMTP_HOST, PORT, SECURE` | `smtp.hostinger.com`, `465`, `ssl` | Servidor de correo |
| `LP_SMTP_USER, PASSWORD, FROM, FROM_NAME` | vacío | Cuenta y remitente |
| `RUST_LOG` | `info,sqlx=warn` | Nivel de registro |

## Almacenamiento (`src/files/drive.rs`)

Archivos propios en `db_files`, cuentas en `drive_accounts` (tokens cifrados) y ocultos en `hidden_files`. Las acciones `drive/storage-*` alimentan la pestaña Gestión. Ver el README principal.
