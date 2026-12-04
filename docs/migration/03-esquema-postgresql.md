# Esquema PostgreSQL (fase núcleo)

Migraciones en `backend/migrations/`: `20261203000001_core_schema.sql` (esquema) y `20261204000001_drop_legacy_imports.sql` (retira una tabla de importación que ya no hace falta). **Escritas, sin ejecutar.** Requieren PostgreSQL 13 o superior (`gen_random_uuid()`).

**No hay importación de datos de usuarios**: las tablas empiezan vacías y el backend siembra los valores por defecto la primera vez que un usuario lee sus datos (igual que `getDefaults()` en PHP).

## Decisiones

- **Aislamiento por usuario**: todas las tablas de datos llevan `user_id uuid` con `ON DELETE CASCADE`, y toda consulta debe filtrar por el usuario de la sesión.
- **Relacional donde hay estructura, JSONB donde hay flexibilidad**: enlaces, secciones, grupos, historial, uso, búsquedas, notas, tareas, cuentas atrás, planificador y alarmas son tablas. JSONB solo en subárboles de configuración libres (`sidebar_tabs`, `panel`, `news_prefs`, `clock_prefs`, `calc`, `shortcuts`).
- **Sin choque con el proyecto de prueba**: la tabla `tasks` existente no se toca; las tareas de Launchpad son `user_tasks`.
- **Versiones por marca de tiempo** para no colisionar con la versión `1` que probablemente ya está en `_sqlx_migrations`; el arranque usa `set_ignore_missing(true)` porque SQLx rechaza por defecto una base con migraciones aplicadas que no conoce.
- **Identificadores del cliente**: los `id` que genera el frontend se guardan en `client_id`; solo son únicos por usuario donde el saneador de PHP ya lo garantizaba (notas, tareas, cuentas atrás, alarmas, modos).
- **Valores ausentes**: `user_settings` usa columnas anulables (`NULL` = clave no guardada) y el backend debe omitir los `NULL` al devolver `config`.
- **Orden**: `pos` conserva el orden del array; `sort_order` conserva el campo `order` de secciones y tareas.
- **Tokens de Google**: `google_tokens.payload_enc` guarda un sobre `v1:` + base64(nonce 12 B + AES-256-GCM) con clave `sha256(LP_TOKEN_KEY)`.
- **Sesiones**: `sessions` guarda el SHA-256 del identificador de la cookie, no la cookie.
- **Límite de uso por IP**: en memoria, no en la base.

## Tablas

`users`, `sessions`, `google_tokens`, `user_settings`, `work_modes`, `folder_icons`, `alarms`, `sections`, `links`, `pinned_links`, `link_groups`, `group_links`, `link_usage`, `link_history`, `search_history`, `notes`, `user_tasks`, `countdowns`, `planner_settings`, `planner_exceptions`, `planner_blocks`, `folder_size_cache`.

## Pendiente para migraciones posteriores

Chats e historial de IA, proveedores y claves de IA, perfil y ranking de Noticias, presencia y correos enviados, metadatos de trabajos de ZIP y conversión, caché de sugerencias y salud del cron. Se diseñarán tras leer sus módulos.

## Reversión

Solo se crean tablas nuevas: se revierte con `DROP TABLE` de las listadas (sin tocar `tasks` ni `_sqlx_migrations`).
