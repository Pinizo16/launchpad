# Recursos de datos en Rust + PostgreSQL

Implementa en Rust lo que en PHP hacen `loadJSON`/`saveJSON`, `cleanFor`, `getDefaults`, `track` y `wipe` de `index.php`, con los saneadores de `_lib.php` y `_panel.php`.

## Endpoints (mismas rutas, métodos y respuestas que PHP)

| Ruta | Método | Comportamiento |
|---|---|---|
| `data` (o ruta vacía) | GET | `links, sections, pinned, usage, history, searches, groups, notes, tasks, countdowns, config` y `user:{email,name}` |
| `data` | POST | Guarda las claves presentes (`links, sections, pinned, usage, history, searches, groups, config, planner, notes, tasks, countdowns`) en **una transacción** (todo o nada); responde `{ok:true}` |
| `<recurso>` (los 12 anteriores) | GET | Devuelve el recurso |
| `<recurso>` | POST / PUT | Sanea y reemplaza el recurso; `{ok:true}`; `400 Invalid JSON` si el cuerpo no es válido |
| `track` | POST | Suma uso del enlace (máx. 500 más usados) y lo añade al historial respetando `maxHistory`, bajo bloqueo por usuario |
| `wipe` | POST | Exige `{"confirm":"DELETE"}`; borra y vuelve a sembrar los valores por defecto |

Todos exigen sesión (`401 auth_required`) y las reglas CSRF de PHP. Cada consulta filtra por el `user_id` de la sesión.

## Módulos

- `util.rs`: `is_array`, `(int)`, `(bool)`, `is_numeric`, `lp_clean_text`, `lp_clean_id`, `lp_safe_http_url`, `lp_safe_img` y fechas válidas.
- `clean.rs`: saneadores por recurso con los mismos topes que PHP (100 secciones, 500 enlaces por sección, 200 grupos, 500 historial, 500 usos, 2 000 búsquedas, 500 excepciones, 50 alarmas, 200 notas, 500 tareas, 30 cuentas atrás, 6 modos).
- `repo.rs`: guardar (borrar y reinsertar el recurso del usuario) y leer desde las tablas relacionales; siembra de valores por defecto; `track`; `wipe`.
- `data_routes.rs`: manejadores HTTP.

## Siembra de valores por defecto

En PHP se sembraba el fichero cuando no existía. Aquí `users.data_seeded_at` marca que el usuario ya fue sembrado; la primera lectura o escritura siembra las 4 secciones, los 6 enlaces de ejemplo y la `config` inicial. Un usuario que vacía sus enlaces no se vuelve a sembrar.

## Cambios de esquema (migración `20261205000001`)

Al leer el código de los saneadores se detectó que:

- `links.json` y `sections.json` son independientes en PHP, así que se quita la FK entre `links.section_id` y `sections`. Al leer, cada sección aparece en el mapa de enlaces aunque esté vacía.
- Faltaba `config.searchEngine`: nueva columna `user_settings.search_engine`.
- Nueva columna `users.data_seeded_at`.

## Desviaciones conocidas respecto a PHP

- Secciones con `id` repetido: se conserva la primera (la clave primaria lo exige). Alarmas con `id` repetido: reciben uno nuevo.
- Fechas: el año empieza en 1 (PostgreSQL no tiene año 0).
- Zonas horarias (`clockPrefs.timezone`, `alarm.tz`): se validan por formato, no contra la base de zonas.
- `config.newsPrefs`: se guarda tal cual (máx. 16 KB) hasta migrar Noticias; falta su saneador específico (`lp_news_clean_prefs`).
- No se llama a `lp_news_touch` ni a `lp_news_index_sync` (Noticias aún en PHP).
- Orden de claves JSON: se conserva el de inserción (`preserve_order`).

## Verificación

Escrito sin poder compilar ni ejecutar. Pendiente de `cargo check` y de probar en la app: cargar `app/`, ver los datos por defecto, añadir/editar/borrar enlaces y secciones, grupos, notas, tareas, cuentas atrás, planificador, alarmas y modos, `track` (el historial y los más usados) y `wipe`.
