# Estado de las imágenes de la ayuda

Las ilustraciones SVG dibujadas con código se están sustituyendo por **capturas reales** de la interfaz (carpeta `docs/help/img/`, WebP, una por idioma y tema; la página muestra la que corresponde).

- **Capturas reales ya insertadas:** Inicio, Grupos (vista), Calculadora (científica), Organización (Inicio, Alarmas, Pomodoro), Ajustes (Cuenta, Panel, Atajos) e IAs (pantalla de conexión), Archivos (listado y menú) y Noticias.
- **Reescritas contra el código:** Ajustes (4 pestañas reales), Organización (4 subpestañas) e IAs (chat rápido con «?»).
- **Pueden quedar figuras SVG** junto a las capturas (comprimir, convertir, lote, configuración de Noticias, editor de grupo y modos de Inicio): `link_new_shots.py` añade capturas sin quitar figuras.
- **Cómo regenerar:** `help-shots/capture.py` abre la app real con Playwright, simula la API (`harness.py`) y guarda las capturas; `help-shots/build_docs.py` y `build_settings_ai.py` las insertan en las páginas. Usa iconos y fuentes reales; sin red, `--offline-icons`.
- **Pendiente:** capturar la pestaña IAs de Ajustes (el arnés debe simular `apiGet` del módulo `aihub`) y los diálogos de Archivos.

## Plantilla
"Escribe un SVG autocontenido (viewBox 760×N, sin imágenes externas, fuentes `var(--font)`, colores solo con `var(--bg|--card|--border|--text|--muted|--accent)`) que ilustre {PANTALLA}. Muestra {ELEMENTOS}. Texto en {IDIOMA}. Marcadores de flecha con id único por idioma. Devuelve solo el SVG."

## Por página
- **Archivos / barra de selección:** botones de la barra con varios elementos marcados (falta; el menú ⋮ ya está).
- **Archivos / Compartir enlace:** diálogo con los 4 niveles (Restringido, ver, comentar, editar) y el aviso de confirmación de edición.
- **Archivos / filtros de búsqueda:** popover con Buscar en, Tipo, fechas, tamaño y contador de filtros activos.
- **Ajustes / pestañas Cuenta, Panel, Atajos:** tres maquetas con sus opciones; pide captura de cada pestaña.
- **Organización / Pomodoro y zonas horarias:** anillo de progreso con puntos de ciclo y lista de hasta 8 zonas con día/noche.
- **IAs:** pantalla «Conecta tu primera IA» y el selector de modelos; pide captura y qué proveedor mostrar.
