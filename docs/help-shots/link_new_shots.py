"""Enlaza las capturas nuevas (Archivos y Noticias) en las páginas de ayuda. Idempotente.
Ejecutar desde la raíz del proyecto:  python docs/help-shots/link_new_shots.py
No quita ninguna figura SVG: añade la captura real encima de la sección correspondiente."""
from pathlib import Path

H = Path(__file__).resolve().parents[1] / "help"


def shot(name, cap, lang):
    imgs = "".join(f'<img class="t-{t}" src="img/{lang}/{name}-{lang}-{t}.webp" alt="{cap}" loading="lazy" />' for t in ("dark", "light"))
    return f'\n      <figure class="shot">{imgs}<figcaption>{cap}</figcaption></figure>'


CAP = {
    "files": ("Pestaña Archivos en «Mis archivos»: buscador y filtros arriba, zona para soltar archivos y la tabla con las acciones de cada fila (captura de la propia app con datos de ejemplo).",
              "Files tab on “My files”: search and filters on top, a drop zone and the table with each row’s actions (captured from the app itself with sample data)."),
    "files-menu": ("Menú ⋮ de un archivo: convertir, comprimir y reducir resolución arriba; vista previa, descargar, renombrar y eliminar debajo. En la barra superior se ven las acciones para la selección.",
                   "⋮ menu of a file: convert, compress and reduce resolution on top; preview, download, rename and delete below. The bar above shows the actions for the selection."),
    "news": ("Pestaña Noticias: «Para ti» y «Recientes» arriba, filtro por tema, la antigüedad de cada titular y el menú ⋮ de cada tarjeta (captura de la propia app con datos de ejemplo).",
             "News tab: “For you” and “Recent” on top, a topic filter, how old each headline is and the ⋮ menu on every card (captured from the app itself with sample data)."),
}
# (archivo, marcador es, marcador en, captura)
JOBS = [
    ("files.html", '<h2 id="navegacion">Navegación</h2>', '<h2 id="navegacion">Navigation</h2>', "files"),
    ("files.html", '<h2 id="acciones">Acciones</h2>', '<h2 id="acciones">Actions</h2>', "files-menu"),
    ("news.html", '<h2 id="vista">Vista general</h2>', '<h2 id="vista">Overview</h2>', "news"),
]
for fn, m_es, m_en, name in JOBS:
    p = H / fn
    s = p.read_text(encoding="utf-8")
    if f"img/es/{name}-es-dark.webp" in s:
        print("ya enlazada:", fn, name); continue
    for marker, lang, i in ((m_es, "es", 0), (m_en, "en", 1)):
        if s.count(marker) != 1:
            raise SystemExit(f"{fn}: no encuentro (o hay varios) «{marker}»")
        s = s.replace(marker, marker + shot(name, CAP[name][i], lang))
    p.write_text(s, encoding="utf-8"); print("enlazada:", fn, name)
