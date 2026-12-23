# Fase 8 (parte), 10: web de la IA, biblioteca, suggest, presence, correo y cron

Todo compila y tiene tests unitarios, pero **no se ha ejecutado contra PostgreSQL, Drive ni SMTP**.

## Módulos nuevos

| Módulo | Sustituye a | Rutas |
|---|---|---|
| `ai_web.rs` | `_ai_web.php` | `POST ai/web` (search/fetch), `POST ai/searchkey` |
| `ai_tools/library.rs` (submódulo de `ai_tools`) | `lp_ai_handle_library` | `GET ai/library`, `POST ai/library/save`, `GET ai/library/read`, `POST ai/library/delete`, `POST ai/library/folder` |
| `suggest.rs` | `_suggest.php` | `GET suggest?q=&lang=` |
| `notify.rs` | `_notify.php` | `POST presence`; motor del planificador (`resolve_day`) y cron de avisos |
| `mail.rs` | `_mail.php` | SMTP (lettre/rustls) y cron de avisos de alarmas |
| `cron.rs` | rutas `cron/*` de `index.php`, `lp_cron_health_*` | `cron/admin`, `reminders`, `test-mail`, `housekeeping`; estado en `GET health` |

## Migraciones

- `20261210000001_ai_library.sql`: `ai_drive_state.lib_sub` (ids de notes/images/prompts).
- `20261211000001_presence_and_mail.sql`: `user_presence`.
- `20261211000002_cron_state.sql`: `cron_health`, `planner_mail_state`.

## Diferencias deliberadas con PHP

- Cachés de `ai/web` y `suggest`: en memoria (PHP usaba ficheros `webcache` y `suggestcache`).
- `ai/web`: las fechas se normalizan a AAAA-MM-DD sin convertir zona horaria; los espacios de las consultas se codifican con `+`.
- Correo: sin direcciones por defecto de terceros (`LP_SMTP_USER`/`LP_SMTP_FROM` vacíos = desactivado). `alarms.email_sent_at_ms` guarda **segundos**, como PHP (el cliente solo mira si es distinto de 0).
- Zonas horarias con `chrono-tz`: `alarm.tz` → `clockPrefs.timezone` → `LP_TIMEZONE` → UTC.
- Cron: la limpieza de ZIP y conversiones ya corre en segundo plano en Rust; el mantenimiento ahora limpia filas (sesiones caducadas, estado de avisos, caché de tamaños) en vez de ficheros.
- Los pasos de IA (recomendaciones) y noticias del `cron/admin` devuelven `{ok:true, skipped}` y no anotan salud hasta migrarse.
- `cron/*` solo lee el secreto de la query (`?secret=`), no de un cuerpo de formulario.

## Pendiente

`custom` y `ai/custom-test`, `ai/insights`, `ai/suggestions` + recomendaciones del cron, Noticias (`news/*`, `_news.php`), `_panel.php`, sincronizar con `main`.
