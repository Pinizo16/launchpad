# Capturas de la ayuda

Genera `docs/help/img/*.webp` abriendo la **app real** con Playwright. Solo se simula la API (sesión, datos, lista de Drive, noticias); el resto lo pinta el navegador: fuente Inter, iconos Material Symbols, favicons y CSS.

## Instalar (una vez, en tu PC)

```bat
cd "ruta\al\proyecto"
python -m venv .venv-shots
.venv-shots\Scripts\activate
pip install -r docs\help-shots\requirements.txt
playwright install chromium
```

En macOS/Linux: `source .venv-shots/bin/activate`. Si prefieres no descargar Chromium, añade `--channel chrome` (o `msedge`) a los comandos y usa el navegador que ya tienes.

## Usar

```bat
:: 1. Prueba rápida de una pantalla
python docs\help-shots\capture.py --preset compact --only home --lang es --theme dark

:: 2. Todo (es/en x oscuro/claro) en docs\help\img-preview\
python docs\help-shots\capture.py --preset compact

:: 3. Cuando te guste, copiar a docs\help\img\
python docs\help-shots\capture.py --preset compact --apply
```

Revisa `docs/help/img-preview/` antes de usar `--apply`: es lo que evita pisar las imágenes actuales.

## Qué hace que se parezcan más a la realidad

| Antes | Ahora |
|---|---|
| Iconos sustituidos por trazos simples (no había fuente) | Iconos Material Symbols reales; el arnés falla con un aviso si la fuente no carga, en vez de capturar texto como `menu_open` |
| Fuentes de Google bloqueadas | Inter real |
| Favicons de colores inventados | Favicons reales (`--offline` vuelve a los de color) |
| Escala 1,5 | Escala 2 (más nítido al ampliar) |
| Fecha y hora del momento de ejecutar | Reloj fijo (14/12/2026 10:24, Europe/Madrid): reproducible |
| Drive y Noticias vacíos | Lista de archivos y noticias de ejemplo en los dos idiomas |
| Rutas `/home/claude/...` | Rutas relativas al proyecto |

## Versión compacta

`--preset compact` renderiza a **1000×620 px CSS con densidad compacta** (la opción «Compacta» de Ajustes). La ayuda muestra la imagen a unos 780 px de ancho (`.wrap` de `_base.css`):

- una captura de 1280 px se reduce al ~61 %, así que el texto sale pequeño;
- una de 1000 px se reduce solo al ~78 %: el texto se ve más grande;
- la densidad compacta mete más tarjetas y filas en el mismo hueco.

Ajustes útiles:

- Cada pantalla tiene su propio tamaño en `COMPACT_SIZES` (`capture.py`): Inicio usa 1280 px porque el panel lateral derecho solo aparece desde esa anchura; Archivos usa 1120 px para que la tabla no desborde; el resto, 1000 px.
- `--size 1040x640`: un tamaño único para todas las pantallas (anula `COMPACT_SIZES`). **No bajes de ~960 px de ancho**: con 900 px o menos la app cambia a diseño móvil.
- `--preset full`: el formato anterior (1280×800, densidad cómoda), por si quieres comparar.
- Los tamaños y los datos de ejemplo están al principio de `harness.py` (`PRESETS`, `TXT`).

## Notas y límites

- Probado de principio a fin con un Chromium de npm y fuentes locales (Inter y Material Symbols): las 56 capturas salen sin fallos. Si una pantalla falla en tu equipo, el script imprime `FALLO nombre -> motivo` y sigue con las demás.
- Las capturas incluidas en el paquete se hicieron sin red, con **favicons de color** (`--fake-favicons`). En tu PC, sin ese flag, saldrán los favicons reales; es lo único que cambiará al regenerar.
- `build_docs.py` y `build_settings_ai.py` insertan las capturas en las páginas; como los nombres no cambian, no hace falta volver a ejecutarlos. Las pantallas nuevas (`files-*`, `files-menu-*`, `news-*`) se enlazan con `python docs/help-shots/link_new_shots.py` (idempotente; ya está aplicado en `files.html` y `news.html`).
- Pendiente igual que antes: la pestaña IAs de Ajustes y los diálogos de Archivos (comprimir, convertir, compartir), que necesitan simular más rutas de la API.

## Archivos

`python capture.py --only files --out ../help/img` genera las capturas de Archivos: lista, menú, compartidos, papelera, Gestión y ajustes (es/en, claro y oscuro).
