# Documentación de Launchpad

| Documento | Para qué sirve |
|---|---|
| [`../README.md`](../README.md) | Visión general, cómo ejecutarlo en local, estructura y módulos |
| [`MAESTRO.md`](MAESTRO.md) | Idea, objetivo, estilos, movimiento y reglas de entrega: leer primero |
| [`ARQUITECTURA.md`](ARQUITECTURA.md) | Cómo encajan la interfaz y el servidor |
| [`CAMBIOS.md`](CAMBIOS.md) | Registro de trabajo por bloques (bugs, destacados, iconos…), con lo verificado y lo no verificado |
| [`migration/`](migration/) | Migración de PHP a Rust + PostgreSQL: plan y estado (`00`), arquitectura, endpoints, esquema, Drive, ZIP y conversión, IAs, correo y cron |
| [`archivos-capacidades.md`](archivos-capacidades.md) | Matriz de capacidades por tipo de archivo (generada con `node scripts/gen-capabilities.js`; no editar a mano) |
| [`voz-esfera.md`](voz-esfera.md) | Modo voz a pantalla completa (esfera animada) |
| [`visor.md`](visor.md) | Visor de archivos e intérprete (Bloque 4): visores, analizadores, librerías vendorizadas (`app/vendor`), estado y pendientes |
| [`mapa-php-legacy.md`](mapa-php-legacy.md) | Mapa archivo por archivo de la versión PHP (solo referencia histórica) |
| [`help/`](help/) | Ayuda de usuario (HTML bilingüe, con tema claro y oscuro) |
| [`help-shots/`](help-shots/README.md) | Generador de las capturas de la ayuda (Playwright) |
| [`help-figs/`](help-figs/README.md) | Generadores antiguos de figuras SVG |
| `referencias/` | Vídeo de referencia de la esfera del modo voz |
| `privacy.html`, `terms.html` (con `.js` y `legal.css`) | Textos legales |

## Convenciones

- Las páginas de ayuda llevan cada texto en dos bloques, `data-i18n-es` y `data-i18n-en`: al cambiar uno, cambia el otro.
- Las capturas siguen el nombre `{pantalla}-{idioma}-{tema}.webp` en `help/img/`; la página muestra la del idioma y tema activos.
- Documenta lo que **no** se ha podido verificar (como en `CAMBIOS.md`): es lo que más ahorra tiempo después.
