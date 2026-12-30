# Arquitectura

Cómo encajan las piezas de la versión actual. El inventario archivo por archivo está en el README de cada carpeta.

## Recorrido de una petición

1. El navegador carga `app/index.html` y `app/js/*`.
2. La interfaz llama a `/app/api/<ruta>` (o `/app/api/index.php?path=<ruta>`, forma heredada que se mantiene por compatibilidad).
3. `routes.rs` comprueba CSRF y sesión y envía la petición al módulo correspondiente.
4. El módulo lee o escribe en PostgreSQL, o llama a Google u otro proveedor. El navegador no habla directamente con terceros.

## Sistemas y archivos

| Sistema | Interfaz (`app/js`) | Servidor (`backend/src`) |
|---|---|---|
| Cuenta y sesión | `app.js`, `settings.js` | `auth.rs`, `google.rs` |
| Inicio y grupos | `app.js`, `panel.js`, `notes-tasks.js`, `palette.js` | `data_routes.rs`, `repo.rs`, `clean.rs`, `suggest.rs` |
| Archivos | `drive.js`, `files-ext.js`, `upload.js`, `convert.js` | `drive.rs`, `drive_views.rs`, `zip.rs`, `convert.rs` |
| Visor | `viewer.js`, `vw-*.js` | `preview.rs`, `tools.rs` |
| IAs | `ai*.js` | `ai*.rs`, `ai_tools/` |
| Organización | `tools.js`, `*-engine.js`, `planner-ui.js`, `focus.js` | `org.rs`, `notify.rs`, `mail.rs` |
| Noticias | `news.js` | `news.rs` |
| Apariencia y PWA | `appearance*.js`, `pwa.js`, `../sw.js` | `appearance.rs` |
| Mantenimiento | — | `cron.rs` |

## Decisiones que conviene conocer

- **TypeScript sin empaquetar.** El código está en `src/` y Bun genera cada `.js` en la misma ruta dentro de `app/` (las tablas nombran esos `.js`). Los módulos se cargan bajo demanda (`ext.js`).
- **Mismo contrato que PHP.** Rutas, códigos de error y reglas CSRF se conservaron para no reescribir la interfaz. Lo no migrado responde 501 `not_migrated`.
- **Saneado en el servidor.** Todo lo que escribe el cliente pasa por `clean.rs`.
- **Datos.** PostgreSQL empieza vacío: no se importan los JSON de la versión PHP.
- **Ejecución de código.** El JavaScript de la IA corre en `app/sandbox/`, sin red.
