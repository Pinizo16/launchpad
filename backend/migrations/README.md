# backend/migrations

Se aplican en orden al arrancar. **No edites una migración ya aplicada** (cambia su suma de comprobación): crea otra con una fecha posterior.

| Migración | Qué hace |
|---|---|
| `20261203000001_core_schema.sql` | Usuarios, sesiones y datos principales |
| `20261204000001_drop_legacy_imports.sql` | Elimina la tabla de importación |
| `20261205000001_data_resources_adjustments.sql` | Ajustes de enlaces y configuración |
| `20261206000001_ai_core.sql` | Ajustes, proveedores, claves y conversaciones de IA |
| `20261207000001_ai_ext.sql` | Preferencias y consumo de IA |
| `20261208000001_org.sql` | Pomodoro y zonas horarias |
| `20261209000001_ai_drive_state.sql` | Carpetas de Drive de la IA |
| `20261210000001_ai_library.sql` | Carpetas de la biblioteca |
| `20261211000001_presence_and_mail.sql` | Presencia del usuario |
| `20261211000002_cron_state.sql` | Estado del cron y avisos enviados |
| `20261212000001_ai_suggestions.sql` | Recomendaciones del panel |
| `20261213000001_news.sql` | Noticias |
| `20261214000001_search_engine_perplexity.sql` | Añade Perplexity como buscador |
| `20261215000001_appearance_workspaces.sql` | Apariencia |
| `20261216000001_drop_workspaces.sql` | Retira los espacios de trabajo |

## Almacenamiento propio

`20261224000001`–`000003`: archivos, cuentas y extras de gestión. `20261225000001`: ocultos. `20261226000001`: limpia rutas en nombres subidos. Se aplican al arrancar.
