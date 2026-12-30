# app/js: lógica de la interfaz

Salida compilada: el código fuente está en TypeScript en `src/app/js/`, con las mismas rutas (`x.js` sale de `x.ts`). No se edita aquí; se regenera con `bun run build`. Los archivos `*-engine.js`, `util.js` y `vw-parse*.js` no usan el DOM y se prueban con Node.

Las rutas de cada tabla son relativas a la carpeta que indica su título.

## `core/`: núcleo

| Archivo | Qué hace |
|---|---|
| `app.js` | Módulo principal: estado, API, guardado, Inicio, Grupos y carga de vistas |
| `util.js` | Funciones puras (escape, URLs seguras, listas) |
| `i18n.js` | Traducción es/en |
| `loader.js` | Pantalla de carga |
| `ext.js` | Carga bajo demanda de módulos opcionales |
| `pwa.js` | Instalación, actualización y estado sin conexión |
| `motion.js` | Animaciones de la interfaz |
| `settings.js` | Ajustes y tutorial de bienvenida |

## `home/`: Inicio y apariencia

| Archivo | Qué hace |
|---|---|
| `panel.js` | Panel lateral |
| `notes-tasks.js` | Notas y tareas |
| `palette.js` | Paleta de comandos Ctrl+K |
| `appearance.js` | Temas, paletas y fondos |
| `appearance-boot.js` | Aplica la apariencia antes del primer pintado |
| `news.js` | Barra y pestaña de Noticias |
| `home-hero.js` | Cabecera de Inicio |

## `files/`: Archivos

| Archivo | Qué hace |
|---|---|
| `drive.js` | Listado de Drive, selección y menú contextual |
| `files-ext.js` | Papelera, búsqueda con filtros y compartir |
| `upload.js` | Subida de archivos y carpetas |
| `convert.js` | Convertir, comprimir y reducir resolución |
| `filetypes.js` | Fuente única de iconos, categorías y capacidades por tipo |
| `folder-icons.js` | Catálogo de iconos de carpeta (generado) |
| `gestion.js` | Pestaña Gestión, avisos propios, Ocultar y Ajustes › Archivos |
| `storage-card.js` | Tarjeta de almacenamiento (aún sin cargar) |

### `files/viewer/`: visor

| Archivo | Qué hace |
|---|---|
| `viewer.js` | Armazón del visor de archivos |
| `vw-basic.js` | Visores básicos |
| `vw-docs.js` | Documentos (PDF, Office, SQLite…) |
| `vw-archive.js` | Archivos comprimidos |
| `vw-3d.js` | Modelos 3D |
| `vw-parse.js` | Analizadores de imágenes poco comunes |
| `vw-parse-data.js` | Analizadores de texto y datos |
| `vw-parse-bin.js` | Analizadores de binarios y geometría |

## `ai/`: IAs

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

## `tools/`: Organización

| Archivo | Qué hace |
|---|---|
| `tools.js` | Interfaz de calculadora, reloj y alarmas |
| `calc-engine.js` | Motor de la calculadora |
| `clock-engine.js` | Motor de cronómetro, temporizador y alarmas |
| `planner-engine.js` | Lógica del planificador |
| `planner-ui.js` | Calendario y detalle del día |
| `focus.js` | Pomodoro y zonas horarias |
| `tick-worker.js` | Latido en segundo plano para que las alarmas no se retrasen |
