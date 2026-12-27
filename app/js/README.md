# app/js: lógica de la interfaz

JavaScript sin dependencias de compilación. Los archivos `*-engine.js`, `util.js` y `vw-parse*.js` no usan el DOM y se prueban con Node.

## Núcleo

| Archivo | Qué hace |
|---|---|
| `app.js` | Módulo principal: estado, API, guardado, Inicio, Grupos y carga de vistas |
| `util.js` | Funciones puras (escape, URLs seguras, listas) |
| `i18n.js` | Traducción es/en |
| `loader.js` | Pantalla de carga |
| `ext.js` | Carga bajo demanda de módulos opcionales |
| `pwa.js` | Instalación, actualización y estado sin conexión |
| `settings.js` | Ajustes y tutorial de bienvenida |

## Inicio y apariencia

| Archivo | Qué hace |
|---|---|
| `panel.js` | Panel lateral |
| `notes-tasks.js` | Notas y tareas |
| `palette.js` | Paleta de comandos Ctrl+K |
| `appearance.js` | Temas, paletas y fondos |
| `appearance-boot.js` | Aplica la apariencia antes del primer pintado |
| `news.js` | Barra y pestaña de Noticias |

## Archivos

| Archivo | Qué hace |
|---|---|
| `drive.js` | Listado de Drive, selección y menú contextual |
| `files-ext.js` | Papelera, búsqueda con filtros y compartir |
| `upload.js` | Subida de archivos y carpetas |
| `convert.js` | Convertir, comprimir y reducir resolución |
| `filetypes.js` | Fuente única de iconos, categorías y capacidades por tipo |
| `folder-icons.js` | Catálogo de iconos de carpeta (generado) |
| `viewer.js` | Armazón del visor de archivos |
| `vw-basic.js` | Visores básicos |
| `vw-parse.js` | Analizadores de imágenes poco comunes |
| `vw-parse-data.js` | Analizadores de texto y datos |
| `vw-parse-bin.js` | Analizadores de binarios y geometría |

## IAs

| Archivo | Qué hace |
|---|---|
| `ai.js` | Chat, historial, biblioteca y adjuntos |
| `ai-settings.js` | Proveedores, parámetros y personas |
| `ai-hub.js` | Configuración de IA dentro de Ajustes |
| `ai-protocol.js` | Protocolo de rondas entre la app y el modelo |
| `ai-tools.js` | Herramientas que la IA puede pedir |
| `ai-docs.js` | Manual de herramientas que consulta la propia IA |
| `ai-context.js` | Control del tamaño del contexto |
| `ai-md.js` | Markdown seguro |
| `ai-math.js` | Fórmulas matemáticas |
| `ai-ext.js` | Adjuntar desde Drive y otros extras |
| `ai-quick.js` | Chat rápido desde el buscador de Inicio |
| `ai-voice.js` | Dictado por voz |
| `ai-voicechat.js` | Conversación por voz |
| `ai-voice-orb.js` | Esfera animada del modo voz |

## Organización

| Archivo | Qué hace |
|---|---|
| `tools.js` | Interfaz de calculadora, reloj y alarmas |
| `calc-engine.js` | Motor de la calculadora |
| `clock-engine.js` | Motor de cronómetro, temporizador y alarmas |
| `planner-engine.js` | Lógica del planificador |
| `planner-ui.js` | Calendario y detalle del día |
| `focus.js` | Pomodoro y zonas horarias |
| `tick-worker.js` | Latido en segundo plano para que las alarmas no se retrasen |

- `gestion.js`: pestaña Gestión, avisos propios, Ocultar y Ajustes › Archivos.
