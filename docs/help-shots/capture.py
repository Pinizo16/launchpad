"""Genera las capturas de la ayuda (docs/help/img/*.webp).

Ejemplos (desde cualquier carpeta):
  python docs/help-shots/capture.py --preset compact --only home --lang es --theme dark   # prueba rápida
  python docs/help-shots/capture.py --preset compact                                      # todo: es/en x dark/light
  python docs/help-shots/capture.py --preset compact --apply                              # y copia a docs/help/img/

Salida por defecto: docs/help/img-preview/ (no toca las imágenes actuales hasta que uses --apply).
Los nombres son los de siempre ({pantalla}-{idioma}-{tema}.webp), así que las páginas de ayuda no cambian.
"""
import argparse
import re
import shutil
import sys
from pathlib import Path

from PIL import Image

from harness import PRESETS, ROOT, run

IMG = ROOT / "docs" / "help" / "img"
PREVIEW = ROOT / "docs" / "help" / "img-preview"


class Saver:
    def __init__(self, out, quality, keep_png):
        self.out, self.quality, self.keep_png, self.saved = out, quality, keep_png, []
        out.mkdir(parents=True, exist_ok=True)

    def __call__(self, page, name, locator=None):
        png = self.out / f"{name}.png"
        (locator or page).screenshot(path=str(png))
        im = Image.open(png).convert("RGB")
        im.save(png.with_suffix(".webp"), "WEBP", quality=self.quality, method=6)
        if not self.keep_png:
            png.unlink()
        self.saved.append(name)


# Tamaño (ancho, alto en px CSS) de cada pantalla en el preajuste compact; lo que no aparece usa el del preajuste.
# Archivos es más ancha porque a 1000 px la tabla desborda y el botón ⋮ queda fuera de vista.
# Inicio usa 1280 porque el panel lateral derecho solo aparece desde 1280 px (panel.js, WIDE). Ajusta a gusto.
COMPACT_SIZES = {"home": (1280, 760), "groups": (1000, 560), "files": (1120, 840), "news": (1000, 700),
                 "ai": (1000, 640), "calc": (1000, 800), "clock": (1000, 1000), "alarms": (1000, 720), "pomodoro": (1000, 900),
                 "settings": (1000, 780), "settings-panel": (1000, 1800)}

CLEAN_JS = """() => {
  document.querySelectorAll('#toastContainer > *').forEach(e => e.remove());
  window.scrollTo(0, 0);
  document.querySelectorAll('*').forEach(e => { if (e.scrollTop > 0 && !e.closest('#modal')) e.scrollTop = 0; });
}"""


def go(page, view, wait=1500):
    page.click(f'[data-view="{view}"]')
    page.wait_for_timeout(wait)


def clean(page):
    """Quita avisos flotantes y vuelve al principio de la pantalla antes de capturar."""
    page.evaluate(CLEAN_JS)
    page.wait_for_timeout(150)


def jobs_for(tag, save, only, size, sizes=None):
    w, h = size
    sizes = sizes or {}

    def vh(page, key):
        ww, hh = sizes.get(key, (w, h))
        page.set_viewport_size({"width": ww, "height": hh})
        page.wait_for_timeout(250)

    def snap(page, name, key, locator=None):
        clean(page); save(page, name, locator)

    def home(page, n):
        vh(page, "home"); go(page, "home", 700); snap(page, f"home-{tag}", "home")

    def groups(page, n):
        vh(page, "groups"); go(page, "groups", 900); snap(page, f"groups-{tag}", "groups")

    def files(page, n):
        vh(page, "files"); go(page, "files", 1800); snap(page, f"files-{tag}", "files")
        page.locator('#filesBody .file-act[data-act="more"]').first.click(); page.wait_for_timeout(500)
        page.evaluate("() => document.querySelectorAll('#toastContainer > *').forEach(e => e.remove())")
        save(page, f"files-menu-{tag}")  # sin clean(): no hay que mover el scroll con el menú abierto
        page.keyboard.press("Escape"); page.wait_for_timeout(200)
        page.mouse.click(5, 500); page.wait_for_timeout(200)
        for name, tab in (("shared", '.fx-tab[data-fxview="shared"]'), ("trash", '.fx-tab[data-fxview="trash"]'), ("gestion", "[data-gs]")):
            page.locator(tab).click(); page.wait_for_timeout(1600)
            save(page, f"files-{name}-{tag}")
        page.locator("#settingsBtn").click(); page.wait_for_timeout(600)
        page.locator('[data-stab="archivos"]').click(); page.wait_for_timeout(500)
        save(page, f"files-settings-{tag}")
        page.locator("#modalClose").click(); page.wait_for_timeout(300)
        page.locator('.fx-tab[data-fxview="mine"]').click(); page.wait_for_timeout(500)

    def news(page, n):
        vh(page, "news"); go(page, "news", 1800); snap(page, f"news-{tag}", "news")

    def ai(page, n):
        vh(page, "ai"); go(page, "ai", 1500); snap(page, f"ai-connect-{tag}", "ai")

    def calc(page, n):
        vh(page, "calc"); go(page, "calculator", 1200)
        page.click('.seg-btn[data-value="sci"]'); page.wait_for_timeout(2500)
        key = lambda k: page.locator(".calc-key").filter(has_text=re.compile(rf"^\s*{re.escape(k)}\s*$")).first.click()
        for k in ["sin", "3", "0", ")", "M+"]:  # sin(30) = 0,5 y se guarda en memoria (avisa «Memoria: 0,5»)
            key(k)
        page.wait_for_timeout(250)
        page.evaluate("() => { window.scrollTo(0, 0); document.querySelectorAll('*').forEach(e => { if (e.scrollTop > 0 && !e.closest('#modal')) e.scrollTop = 0; }); }")
        page.wait_for_timeout(100); save(page, f"calc-{tag}")  # sin clean(): se conserva el aviso de memoria

    def clock(page, n):
        vh(page, "clock"); go(page, "clock", 1500); snap(page, f"org-planner-{tag}", "clock")
        for tab, name in [("alarms", "alarms"), ("timer", "timer"), ("focus", "pomodoro")]:
            vh(page, "pomodoro" if name == "pomodoro" else "alarms")
            page.click(f"#tab-{tab}"); page.wait_for_timeout(1000); snap(page, f"org-{name}-{tag}", "alarms")

    def settings(page, n):
        vh(page, "settings"); go(page, "home", 300); page.click("#settingsBtn"); page.wait_for_timeout(700)
        for tab in ["cuenta", "panel", "atajos"]:
            page.click(f'[data-stab="{tab}"]'); page.wait_for_timeout(400)
            if tab == "panel":  # esta pestaña es alta: se amplía el viewport solo para ella
                vh(page, "settings-panel"); page.wait_for_timeout(300)
            save(page, f"settings-{tab}-{tag}", page.locator("#modal"))
            if tab == "panel":
                vh(page, "settings")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)

    all_jobs = [("home", home), ("groups", groups), ("files", files), ("news", news), ("ai", ai),
                ("calc", calc), ("clock", clock), ("settings", settings)]
    return [j for j in all_jobs if not only or j[0] in only]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--preset", choices=list(PRESETS), default="compact")
    ap.add_argument("--lang", choices=["es", "en"], action="append", help="repite el flag para varios; por defecto es y en")
    ap.add_argument("--theme", choices=["dark", "light"], action="append", help="por defecto dark y light")
    ap.add_argument("--only", help="pantallas separadas por comas: home,groups,files,news,ai,calc,clock,settings")
    ap.add_argument("--size", help="anula el tamaño del preajuste, p. ej. 1040x640 (no bajes de 960 de ancho)")
    ap.add_argument("--quality", type=int, default=90, help="calidad WebP (por defecto 90)")
    ap.add_argument("--png", action="store_true", help="conserva también los PNG sin pérdida")
    ap.add_argument("--offline-icons", action="store_true", help="sin red: iconos simplificados (aspecto menos fiel)")
    ap.add_argument("--fake-favicons", action="store_true", help="favicons de color con la inicial (útil sin red; con red salen los reales)")
    ap.add_argument("--offline", action="store_true", help="sin red: iconos simplificados, sin fuentes y favicons de color")
    ap.add_argument("--channel", help="usa un Chrome/Edge instalado, p. ej. chrome o msedge, en vez del Chromium de Playwright")
    ap.add_argument("--out", help="carpeta de salida (por defecto docs/help/img-preview)")
    ap.add_argument("--apply", action="store_true", help="al terminar, copia las capturas a docs/help/img/")
    a = ap.parse_args()

    only = set(a.only.split(",")) if a.only else None
    size = tuple(int(x) for x in a.size.lower().split("x")) if a.size else (PRESETS[a.preset]["w"], PRESETS[a.preset]["h"])
    out = Path(a.out) if a.out else PREVIEW
    sizes = COMPACT_SIZES if (a.preset == "compact" and not a.size) else {}
    save = Saver(out, a.quality, a.png)
    for lang in a.lang or ["es", "en"]:
        for theme in a.theme or ["dark", "light"]:
            tag = f"{lang}-{theme}"
            print(f"== {a.preset} {size[0]}x{size[1]} · {tag}")
            run(jobs_for(tag, save, only, size, sizes), preset=a.preset, theme=theme, lang=lang,
                offline=a.offline, offline_icons=a.offline_icons, size=size, browser_channel=a.channel, fake_favicons=a.fake_favicons)
    print(f"{len(save.saved)} capturas en {out}")
    if a.apply:
        IMG.mkdir(parents=True, exist_ok=True)
        n = 0
        for f in out.glob("*.webp"):
            dst = IMG / f.stem.split("-")[-2]; dst.mkdir(exist_ok=True)  # es / en
            shutil.copy2(f, dst / f.name); n += 1
        print(f"{n} archivos copiados a {IMG}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
