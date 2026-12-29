# app/css: estilos

CSS plano. La política de seguridad no permite estilos en línea: los valores dinámicos llegan como variables CSS o desde JavaScript.

## `core/`: base y común

| Archivo | Qué hace |
|---|---|
| `styles.css` | Base, temas claro y oscuro y componentes comunes |
| `motion.css` | Animaciones, forma y contraste ([criterios](../../docs/MAESTRO.md)) |
| `shell.css` | Apariencia, PWA y paleta de comandos |

## `home/`: Inicio

| Archivo | Qué hace |
|---|---|
| `home-hero.css` | Cabecera de Inicio (sin enlazar: solo aparece en la caché de `sw.js`) |
| `panel.css` | Panel lateral de Inicio |
| `news.css` | Noticias |

## `files/`: Archivos

| Archivo | Qué hace |
|---|---|
| `gestion.css` | Archivos › Gestión |
| `files-ext.css` | Papelera, filtros y compartir |
| `folder-icons.css` | Selector de iconos |
| `viewer.css` | Visor de archivos |

## `ai/`: IAs

| Archivo | Qué hace |
|---|---|
| `ai.css` | Pestaña IAs |
| `ai-ext.css` | Extras del chat |
| `ai-voice-orb.css` | Modo voz a pantalla completa |

## `tools/`: Organización

| Archivo | Qué hace |
|---|---|
| `focus.css` | Pomodoro y zonas horarias |
