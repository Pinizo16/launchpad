# Launchpad

Panel de inicio personal y multiusuario: en una sola web reúne tus atajos, grupos de pestañas, archivos de Google Drive, chat con IAs, noticias, calculadora, reloj y planificador. Se entra con la cuenta de Google y está disponible en español e inglés.

## Qué incluye

- **Inicio**: atajos por secciones, fijados, más usados y recientes, búsqueda web, paleta de comandos (Ctrl+K), panel lateral con notas y tareas.
- **Grupos**: conjuntos de páginas que se abren a la vez.
- **Archivos**: Google Drive con subida, ZIP de carpetas, conversión, papelera, búsqueda con filtros, compartir y visor.
- **IAs**: chat con proveedores propios (OpenAI y compatibles, Anthropic, Gemini y personalizados), herramientas, biblioteca y conversación por voz.
- **Organización**: calculadora científica, alarmas, temporizador, Pomodoro, zonas horarias y planificador con avisos por correo.
- **Noticias**, **apariencia** (temas, paletas y fondos) e instalación como **PWA**.

## Tecnología

| Parte | Con qué está hecha |
|---|---|
| Interfaz | HTML, CSS y JavaScript sin framework ni paso de compilación |
| Servidor | Rust (axum, sqlx) |
| Base de datos | PostgreSQL, con migraciones al arrancar |
| Servicios externos | Google OAuth y Drive, SMTP y las APIs de IA que configure cada usuario |

El backend PHP original sigue en `app/api/` como **referencia histórica**: ya no se mantiene y el servidor Rust no lo sirve.

## Puesta en marcha (local)

**Requisitos**

- Rust reciente (1.88 o superior; `Cargo.toml` declara 1.75, pero las dependencias actuales no compilan con él).
- PostgreSQL en marcha y una base de datos vacía.
- Un cliente OAuth de Google (Google Cloud Console) con la API de Drive activada.
- Opcional: ffmpeg, LibreOffice, poppler, qpdf o ghostscript, ImageMagick y pandoc para conversiones y vistas previas.
- Opcional: Node.js para los tests y los scripts.

**Pasos**

1. Copia `backend/.env.example` a `backend/.env` y rellena `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `LP_TOKEN_KEY` (mínimo 32 caracteres aleatorios).
2. En Google Cloud, añade como URI de redirección `http://localhost:8080/app/api/auth/callback.php`.
3. Arranca el servidor:

   ```bash
   cd backend
   cargo run --release
   ```

4. Abre <http://localhost:8080/app/>. Para comprobar el estado: <http://localhost:8080/app/api/health>.

En Windows, `backend/iniciar_launchpad.bat` compila si hace falta, arranca el servidor y abre Opera GX.

**Tareas periódicas** (correos, noticias, recomendaciones y limpieza): define `LP_CRON_SECRET` y ejecuta `./scripts/cron-local.sh`, o llama cada minuto a `/app/api/index.php?path=cron/admin&secret=…`.

La lista completa de variables está en [`backend/README.md`](backend/README.md).

## Tests

```bash
npm test                                # interfaz (node:test)
cargo test --manifest-path backend/Cargo.toml
node scripts/stamp-assets.js --check    # versiones ?v= al día
```

Si la ruta del proyecto tiene **espacios** (por ejemplo `launchpad - copia`), falla el test del certificado X.509 porque llama a `openssl` sin comillas. Sin espacios, pasan 137 y se omite 1.

Tras cambiar JS, CSS o textos, ejecuta `npm run stamp`.

## Estructura

| Carpeta | Contenido |
|---|---|
| [`app/`](app/README.md) | La aplicación web |
| [`backend/`](backend/README.md) | Servidor Rust y migraciones |
| [`assets/`](assets/README.md) | Recursos de la página de presentación e iconos |
| [`docs/`](docs/README.md) | Documentación, ayuda de usuario y textos legales |
| [`scripts/`](scripts/README.md) | Utilidades de desarrollo |
| [`tests/`](tests/README.md) | Tests y muestras |
| [`email-templates/`](email-templates/README.md) | Plantillas de correo |
| [`channel-videos/`](channel-videos/README.md) | Material para vídeos promocionales |
| `index.html` | Página de presentación |

El detalle de cómo encajan las piezas está en [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md).

## Estado

En desarrollo. La migración a Rust está probada a mano hasta el núcleo de IA; las fases posteriores están escritas pero sin verificar contra servicios reales. Del visor faltan varios formatos y el intérprete. Ver [`docs/migration/00-plan-y-estado.md`](docs/migration/00-plan-y-estado.md) y [`docs/CAMBIOS.md`](docs/CAMBIOS.md).

## Seguridad

- `backend/.env` contiene secretos: no lo compartas ni lo subas a un repositorio.
- El servidor Rust solo sirve `index.html`, `app/`, `assets/` y `docs/`. Si publicas la carpeta con Apache, el `.htaccess` actual **no bloquea `backend/`**.
