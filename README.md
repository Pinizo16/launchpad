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
| Interfaz | HTML, CSS y TypeScript sin framework; Bun lo compila archivo a archivo a JavaScript |
| Servidor | Rust (axum, sqlx) |
| Base de datos | PostgreSQL, con migraciones al arrancar |
| Servicios externos | Google OAuth y Drive, SMTP y las APIs de IA que configure cada usuario |

El backend original en PHP ya ha sido eliminado; toda la API la sirve el servidor Rust (incluyendo las rutas heredadas `/app/api/index.php?path=…` y `/app/api/auth/*.php`).

## Puesta en marcha (local)

**Requisitos**

- Rust reciente (1.88 o superior; `Cargo.toml` declara 1.75, pero las dependencias actuales no compilan con él).
- PostgreSQL en marcha y una base de datos vacía.
- Un cliente OAuth de Google (Google Cloud Console) con la API de Drive activada.
- Opcional: ffmpeg, LibreOffice, poppler, qpdf o ghostscript, ImageMagick y pandoc para conversiones y vistas previas.
- Bun 1.5 o superior para compilar la interfaz y ejecutar los scripts.
- Opcional: Node.js para los tests y para regenerar `app/vendor`.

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

## Herramientas del servidor (vistas previas y conversiones)

Algunos visores y conversiones (vídeos/audios no nativos, metadatos `ffprobe`, imágenes PSD/TGA/EPS/JP2, documentos Office, LaTeX/RST/Org, archivos comprimidos raros) requieren herramientas externas instaladas en el sistema y disponibles en el `PATH`.

- **Windows (`winget`)**:
  ```powershell
  winget install --id Gyan.FFmpeg -e                  # ffmpeg y ffprobe
  winget install --id ImageMagick.ImageMagick -e      # magick (en Windows no usar system32\convert.exe)
  winget install --id TheDocumentFoundation.LibreOffice -e  # soffice
  winget install --id JohnMacFarlane.Pandoc -e        # pandoc
  winget install --id 7zip.7zip -e                    # 7z
  winget install --id oschwartz10612.Poppler -e       # pdftoppm
  winget install --id ArtifexSoftware.Ghostscript -e  # gs
  ```
- **Debian / Ubuntu**:
  ```bash
  sudo apt install ffmpeg imagemagick libreoffice pandoc p7zip-full poppler-utils ghostscript qpdf
  ```
- **macOS (`brew`)**:
  ```bash
  brew install ffmpeg imagemagick libreoffice pandoc p7zip poppler ghostscript qpdf
  ```

Tras instalarlas, **reinicia el servidor Rust** (las herramientas se detectan una sola vez al arrancar). Puedes comprobar cuáles detecta en `/app/api/drive/tools`.

Variables útiles en `backend/.env`:
- `LP_SERVER_TOOLS=auto|on|off` (por defecto `auto`, activado solo en entorno local).
- `LP_BIN_DIR` o `LP_BIN_<NOMBRE>` (por ejemplo `LP_BIN_FFMPEG`) si algún ejecutable no está en el `PATH`.

## Tests

```bash
npm test                                # interfaz (node:test)
cargo test --manifest-path backend/Cargo.toml
bun run typecheck                       # tipos de TypeScript
bun scripts/build.ts --check            # el JavaScript compilado está al día
bun scripts/stamp-assets.ts --check     # versiones ?v= al día
```

Si la ruta del proyecto tiene **espacios** (por ejemplo `launchpad - copia`), falla el test del certificado X.509 porque llama a `openssl` sin comillas. Sin espacios, pasan 137 y se omite 1.

El código de la interfaz se edita en `src/`; los `.js` de `app/` se generan. Tras cambiar TypeScript, CSS o textos, ejecuta `bun run build` (la primera vez, antes `bun install`).

## Estructura

| Carpeta | Contenido |
|---|---|
| [`app/`](app/README.md) | La aplicación web |
| `src/` | Código fuente TypeScript de la interfaz (mismas rutas que su salida) |
| [`backend/`](backend/README.md) | Servidor Rust y migraciones |
| [`assets/`](assets/README.md) | Recursos de la página de presentación e iconos |
| [`docs/`](docs/README.md) | Documentación, ayuda de usuario y textos legales |
| [`scripts/`](scripts/README.md) | Utilidades de desarrollo |
| [`tests/`](tests/README.md) | Tests y muestras |
| [`email-templates/`](email-templates/README.md) | Plantillas de correo |
| [`channel-videos/`](channel-videos/README.md) | Material para vídeos promocionales |
| `index.html` | Página de presentación |

La idea, el objetivo y los estilos están en [`docs/MAESTRO.md`](docs/MAESTRO.md). El detalle de cómo encajan las piezas está en [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md).

## Estado

En desarrollo. La migración a Rust está probada a mano hasta el núcleo de IA; las fases posteriores están escritas pero sin verificar contra servicios reales. Del visor faltan varios formatos y el intérprete. Ver [`docs/migration/00-plan-y-estado.md`](docs/migration/00-plan-y-estado.md) y [`docs/CAMBIOS.md`](docs/CAMBIOS.md).

## Seguridad

- `backend/.env` contiene secretos: no lo compartas ni lo subas a un repositorio.
- El servidor Rust solo sirve `index.html`, `app/`, `assets/` y `docs/`. Si publicas la carpeta con Apache, el `.htaccess` actual **no bloquea `backend/`**.

## Archivos: almacenamiento y cuentas de Drive

- **Sin Drive:** iniciar sesión ya no pide permisos de Drive. Cada usuario tiene 50 MB en la base de datos para sus archivos y chats de IA.
- **Cuentas:** en *Archivos › Gestión* se añaden tantas cuentas de Drive como se quiera. Con alguna conectada, los archivos nuevos van a Drive y «Mi unidad» las muestra juntas; la columna Propietario dice dónde está cada cosa.
- **Google Cloud:** activar la API de Drive, añadir el permiso `https://www.googleapis.com/auth/drive` y, en modo de prueba, cada correo como usuario de prueba (la sesión caduca a los 7 días). La URL de redirección es la del inicio de sesión.
- **Ordenar ahora:** deja cada carpeta de primer nivel en una sola cuenta, en segundo plano. El original va a la papelera de su cuenta solo si la copia está completa. No mueve archivos sueltos, «Launchpad» ni carpetas compartidas con terceros.
- **Compartidos y ocultos:** lo compartido contigo tiene pestaña propia. «Ocultar» lo lleva a la Papelera, donde «Mostrar» lo recupera; no se toca el archivo de su dueño.
- **Borrar:** «Vaciar papelera» no vacía las papeleras de Google. «Eliminar definitivamente» no se puede deshacer.
- **Ajustes › Archivos:** pestañas, pestaña inicial, orden, columnas, densidad, animaciones, confirmaciones, vaciado automático y reparto.
- **Ayuda con capturas:** [`docs/help/files.html`](docs/help/files.html) (botón «?» de Archivos).
- **Limitaciones:** convertir y comprimir no funcionan con archivos de cuentas conectadas. El ZIP admite hasta 1 GB.
