# app: la aplicación web

Interfaz escrita en TypeScript (`src/app/`) y compilada con Bun; los `.js` de esta carpeta se generan y no se editan. Los módulos pesados se cargan solo al abrir la vista que los necesita.

| Archivo | Qué hace |
|---|---|
| `index.html` | Estructura de la aplicación de una sola página |
| `manifest.webmanifest` | Datos de instalación como PWA |
| `sw.js` | Service worker: caché de la interfaz; nunca guarda respuestas de `api/` |

| Carpeta | Qué hace |
|---|---|
| `js/` | Lógica ([detalle](js/README.md)) |
| `css/` | Estilos ([detalle](css/README.md)) |
| `i18n/` | Textos es/en ([detalle](i18n/README.md)) |
| `sounds/` | Sonidos de alarma y temporizador: campana, carillón, digital, retro, sirena y suave |
| `sandbox/` | Iframe aislado y sin red donde se ejecuta el JavaScript que propone la IA |
| `vendor/` | Librerías de terceros generadas ([detalle](vendor/THIRD_PARTY.md)); no editar a mano |
