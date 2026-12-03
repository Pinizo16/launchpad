# Esquema PostgreSQL (fase núcleo)

Migración `backend/migrations/20261203000001_core_schema.sql`. **Escrita pero no ejecutada.** Requiere PostgreSQL 13 o superior (`gen_random_uuid()`).

## Decisiones

- **Aislamiento por usuario**: todas las tablas de datos llevan `user_id uuid` con `ON DELETE CASCADE`, y toda consulta del backend debe filtrar por el usuario de la sesión.
- **Relacional donde hay estructura, JSONB donde hay flexibilidad**: enlaces, secciones, grupos, historial, uso, búsquedas, notas, tareas, cuentas atrás, planificador y alarmas son tablas. Se dejan como JSONB solo subárboles de configuración que el cliente define libremente (`sidebar_tabs`, `panel`, `news_prefs`, `clock_prefs`, `calc`, `shortcuts`).
- **Sin nombres que choquen con tu proyecto de prueba**: la tabla `tasks` existente no se toca; las tareas de Launchpad son `user_tasks`.
- **Migraciones con versión por marca de tiempo** (`20261203000001`) para no colisionar con la versión `1` que probablemente ya está en `_sqlx_migrations` por el proyecto de prueba. Además el arranque usa `set_ignore_missing(true)`, porque SQLx rechaza por defecto una base de datos que tiene migraciones aplicadas desconocidas para este proyecto.
- **Identificadores del cliente**: los `id` que genera el frontend (`d1`, hashes hexadecimales…) se guardan en `client_id` y no son únicos por usuario salvo donde el saneador de PHP ya lo garantiza (notas, tareas, cuentas atrás, alarmas). Los demás usan clave sustituta para no rechazar datos antiguos duplicados.
- **Valores ausentes**: el saneador de `config` conserva solo las claves guardadas, así que `user_settings` usa columnas anulables (`NULL` = no guardado, el cliente aplica su valor por defecto) y el backend debe omitir los `NULL` al devolver `config`.
- **Orden**: `pos` conserva el orden del array original; `sort_order` conserva el campo `order` de las secciones y tareas.
- **Tokens de Google**: `google_tokens.payload_enc` guarda el mismo sobre cifrado que `tokens.json`, de modo que se importa tal cual y Rust lo descifra con `LP_TOKEN_KEY`.
- **Sesiones**: tabla `sessions` con el hash SHA-256 del identificador de la cookie (no el valor). Las sesiones PHP no se migran.
- **Límite de uso por IP**: se hará en memoria, no en la base de datos.

## Tablas

`users`, `sessions`, `google_tokens`, `user_settings`, `work_modes`, `folder_icons`, `alarms`, `sections`, `links`, `pinned_links`, `link_groups`, `group_links`, `link_usage`, `link_history`, `search_history`, `notes`, `user_tasks`, `countdowns`, `planner_settings`, `planner_exceptions`, `planner_blocks`, `folder_size_cache`, `legacy_imports`.

## Pendiente para migraciones posteriores

Chats e historial de IA, proveedores y claves de IA, perfil y ranking de Noticias, presencia y correos enviados, trabajos de ZIP y conversión (metadatos), caché de sugerencias y salud del cron. Se diseñarán tras leer sus módulos.

## Importación de JSON (diseño, sin implementar)

Binario `import-json` dentro del mismo crate:

1. **Copia de seguridad** previa de `data/users/` a una carpeta con marca de tiempo (comprobando que no está dentro de un directorio versionado; `data/` y `backups/` quedan en `.gitignore`).
2. Recorre `data/users/<sub>/` y crea o localiza el `users` por `google_sub` leyendo `profile.json`.
3. Por usuario y recurso: calcula SHA-256 del fichero, consulta `legacy_imports`; si coincide, lo omite (idempotente); si no, en **una transacción** reemplaza las filas de ese recurso e inserta el nuevo hash.
4. Claves de `links` sin sección correspondiente: se crea una sección marcada para no perder los enlaces.
5. Ficheros ilegibles: se registran y se continúa; nunca se aborta toda la importación ni se modifica el original.
6. **Verificación** (`--verify`): reconstruye cada recurso desde PostgreSQL y lo compara con el JSON saneado con las mismas reglas que PHP; informa de las diferencias.
7. Modo `--dry-run` que solo informa.

Durante la transición, PHP sigue siendo la fuente de verdad y reimportar desde JSON reemplaza lo importado antes. Esa decisión se revisará antes de que Rust escriba datos.

## Reversión

La migración solo crea tablas nuevas, así que se revierte con `DROP TABLE` de las tablas listadas arriba (sin tocar `tasks` ni `_sqlx_migrations`).
