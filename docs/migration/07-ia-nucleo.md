# Pestaña de IAs en Rust (núcleo)

Port de la primera mitad de `_ai.php` (rutas `ai/*`). Es el módulo más grande del backend (≈ 290 KB de PHP entre `_ai.php`, `_ai_custom.php`, `_ai_tools.php` y `_ai_web.php`), así que se migra por fases.

## Fase A (esta): núcleo de chat

| Ruta | Método | Notas |
|---|---|---|
| `ai/settings` | GET / POST | Proveedores, modelo activo, parámetros, personas, herramientas, búsqueda y sugerencias. Devuelve también qué proveedores tienen clave (solo los 4 últimos caracteres) |
| `ai/key` | POST | Guarda, o borra con clave vacía, la API key de un proveedor, **cifrada** con `LP_TOKEN_KEY`; nunca vuelve al navegador |
| `ai/models` | GET | Lista los modelos del proveedor (OpenAI-compatible, Anthropic, Gemini) |
| `ai/chat` | POST | Proxy de chat con **streaming SSE** o respuesta JSON (`stream:false`) |
| `ai/chats`, `ai/chat-get`, `ai/chat-save`, `ai/chat-meta`, `ai/chat-delete` | GET / POST | Historial de conversaciones |
| `ai/search` | GET | Búsqueda en títulos y mensajes (SQL `ILIKE`) |
| `ai/wipe` | POST | Borra chats, claves o todo (con `confirm: "DELETE"`) |

### Proveedores y streaming

- Tres familias: **OpenAI-compatible** (`/chat/completions`, incluye OpenRouter y Groq), **Anthropic** (`/messages`) y **Gemini** (`streamGenerateContent`).
- Eventos normalizados para el cliente: `delta`, `think`, `usage`, `done`, `error`, con relleno inicial y latido cada 10 s para atravesar proxies.
- Se **adaptan los parámetros que el proveedor rechaza** y se reintenta (hasta 8 veces): `temperature`, `max_tokens` frente a `max_completion_tokens`, `stream_options`, tope de `max_tokens` de Anthropic y el modo de razonamiento (`thinking` / adaptive, `reasoning` de OpenRouter, `reasoning_format` de Groq, `thinkingConfig` de Gemini).
- El razonamiento que algunos modelos mezclan en el contenido entre `<think>` y `</think>` se separa en vivo.
- Si el servidor del proveedor ignora `stream:true` y devuelve el JSON completo, también se procesa.
- Si el cliente se desconecta, se aborta la petición al proveedor.

### Seguridad

- Las URL de proveedor deben ser `https`, sin credenciales ni query. Antes de conectar, el nombre se resuelve y **todas** las IP deben ser públicas (se rechazan privadas, loopback, enlace local, CGNAT, multicast, reservadas y las IPv6 equivalentes); la IP comprobada se fija en la conexión para impedir DNS rebinding. No se siguen redirecciones.
- Las claves se cifran en reposo (AES-256-GCM con `sha256(LP_TOKEN_KEY)`); sin `LP_TOKEN_KEY` no se pueden guardar.
- Límite de 120 peticiones de chat por minuto y usuario.

### Almacenamiento (`20261206000001_ai_core.sql`)

`ai_settings` (una fila por usuario), `ai_providers`, `ai_personas`, `ai_keys`, `ai_chats` y `ai_messages`. Los mensajes son filas (rol, contenido, modelo, uso de tokens…); solo `steps` (rondas de herramientas) y `attachments` van en JSONB. Topes: 400 conversaciones, 1 000 mensajes y 9 MB por conversación, 5 MB de adjuntos con datos.

## Desviaciones respecto a PHP

- Guardar los ajustes **ya no borra** las API keys de búsqueda web (`web:brave`, `web:tavily`); PHP las eliminaba al no figurar entre los proveedores.
- Los proveedores de tipo `custom` (plantillas genéricas de `_ai_custom.php`) se rechazan con un mensaje claro hasta migrarlos.
- El límite de uso es por usuario (PHP lo aplicaba por IP).
- La búsqueda es por subcadena sin distinguir mayúsculas (`ILIKE`), no por regex.

## Fases siguientes

- **B**: herramientas del cliente (`ai/web`, `ai/searchkey`, `ai/files`, `ai/memory`, `ai/wikidata`) y proveedores `custom`.
- **C**: biblioteca en Drive (`ai/library/*`).
- **D**: sugerencias del panel (`ai/insights`, `ai/suggestions`) y recomendaciones del cron.

## Verificación

Escrito sin poder compilar ni ejecutar. Pruebas pendientes: añadir un proveedor y su clave, listar modelos, chatear con streaming (con y sin razonamiento), detener una respuesta, guardar, abrir, renombrar, fijar, buscar y borrar conversaciones, y borrar claves.
