"""Arnés de capturas de la ayuda de Launchpad.

Abre la app REAL (app/index.html) con Playwright, simula solo la API y deja que el
navegador pinte todo lo demás: fuente Inter, iconos Material Symbols, favicons, CSS.
Es portable (Windows, macOS, Linux): no hay rutas absolutas.

Diferencias con la versión anterior:
  - Iconos y fuentes reales por defecto (antes se sustituían por trazos simples).
    Si no hay red, usa --offline-icons y vuelve al modo anterior.
  - Reloj fijo y zona horaria Europe/Madrid: las capturas son reproducibles.
  - Datos de ejemplo más completos (secciones llenas, archivos de Drive, noticias).
  - Preajustes de tamaño: «full» (1280x800) y «compact» (1000x620, densidad compacta).
  - device_scale_factor 2 (antes 1,5).
"""
import functools
import http.server
import json
import re
import socketserver
import threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]  # raíz del proyecto: contiene index.html, app/ y docs/

# Instante «de hoy» en todas las capturas (10:24 en Madrid = 09:24 UTC en invierno).
NOW = datetime(2026, 12, 14, 9, 24, 0, tzinfo=timezone.utc)
NOW_MS = int(NOW.timestamp() * 1000)

# w/h en píxeles CSS. Con 900 px o menos la app cambia a diseño móvil: no bajes de ~960.
PRESETS = {
    "full": dict(w=1280, h=800, density="comfortable", scale=2),
    "compact": dict(w=1000, h=620, density="compact", scale=2),
}

# ------------------------------------------------------------------ datos de ejemplo
def L(name, url):
    return {"name": name, "url": url}


TXT = {
    "es": dict(
        sections=[("trabajo", "Trabajo"), ("estudio", "Estudio"), ("ocio", "Ocio")],
        group1="Mañana de trabajo", group2="Estudio", searches=["horarios de tren", "receta de tortilla", "tiempo en Madrid"],
        user="Lucía Martín", email="lucia@ejemplo.com",
        drive=[("Facturas", "folder", 0), ("Fotos de viaje", "folder", 0), ("Proyectos", "folder", 0),
               ("vacaciones.png", "image/png", 4404019), ("Presupuesto 2027.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 86016),
               ("Informe trimestral.pdf", "application/pdf", 1887436), ("Contrato.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 48230),
               ("clase-fisica.mp4", "video/mp4", 52428800), ("copia-seguridad.zip", "application/zip", 9437184)],
        news=[("Nuevo récord de energía solar en Europa durante el otoño", "El Diario Verde", "diarioverde.example"),
              ("Cómo preparar una mudanza sin estrés: lista de 12 pasos", "Hogar Práctico", "hogarpractico.example"),
              ("La NASA confirma la fecha del próximo lanzamiento lunar", "Ciencia Hoy", "cienciahoy.example"),
              ("Guía para elegir portátil: qué mirar en 2027", "TecnoGuía", "tecnoguia.example"),
              ("Las cinco series que no te puedes perder este invierno", "Pantalla Abierta", "pantallaabierta.example"),
              ("El tren nocturno Madrid–Lisboa amplía frecuencias", "Viajar Más", "viajarmas.example")],
    ),
    "en": dict(
        sections=[("trabajo", "Work"), ("estudio", "Study"), ("ocio", "Leisure")],
        group1="Work morning", group2="Study", searches=["train times", "omelette recipe", "weather in Madrid"],
        user="Lucía Martín", email="lucia@example.com",
        drive=[("Invoices", "folder", 0), ("Trip photos", "folder", 0), ("Projects", "folder", 0),
               ("holiday.png", "image/png", 4404019), ("Budget 2027.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 86016),
               ("Quarterly report.pdf", "application/pdf", 1887436), ("Contract.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 48230),
               ("physics-class.mp4", "video/mp4", 52428800), ("backup.zip", "application/zip", 9437184)],
        news=[("Record solar output across Europe this autumn", "Green Daily", "greendaily.example"),
              ("How to plan a stress-free move: a 12-step checklist", "Home Practical", "homepractical.example"),
              ("NASA confirms the date of the next lunar launch", "Science Today", "sciencetoday.example"),
              ("Laptop buying guide: what to look for in 2027", "TechGuide", "techguide.example"),
              ("Five series you can't miss this winter", "Open Screen", "openscreen.example"),
              ("The Madrid–Lisbon night train adds more departures", "Travel More", "travelmore.example")],
    ),
}


def build_data(lang, theme, density):
    t = TXT[lang]
    links = {
        "trabajo": [L("Gmail", "https://mail.google.com/"), L("Calendar", "https://calendar.google.com/"), L("Drive", "https://drive.google.com/"),
                    L("Notion", "https://www.notion.so/"), L("GitHub", "https://github.com/"), L("Slack", "https://slack.com/"),
                    L("Figma", "https://www.figma.com/"), L("Trello", "https://trello.com/")],
        "estudio": [L("Wikipedia", "https://es.wikipedia.org/"), L("Khan Academy", "https://www.khanacademy.org/"), L("Coursera", "https://www.coursera.org/"),
                    L("Duolingo", "https://www.duolingo.com/"), L("Scholar", "https://scholar.google.com/"), L("Desmos", "https://www.desmos.com/")],
        "ocio": [L("YouTube", "https://www.youtube.com/"), L("Spotify", "https://open.spotify.com/"), L("Netflix", "https://www.netflix.com/"),
                 L("Twitch", "https://www.twitch.tv/"), L("Reddit", "https://www.reddit.com/"), L("Steam", "https://store.steampowered.com/")],
    }
    sections = [{"id": i, "name": n, "order": k} for k, (i, n) in enumerate(t["sections"])]
    return {
        "sections": sections,
        "links": links,
        "pinned": [links["trabajo"][0], links["trabajo"][4], links["ocio"][0]],
        "usage": {},
        "history": [links["estudio"][0], links["trabajo"][2], links["ocio"][1]],
        "searches": t["searches"],
        "groups": [
            {"id": "g1", "name": t["group1"], "links": links["trabajo"][:4]},
            {"id": "g2", "name": t["group2"], "links": links["estudio"][:3]},
        ],
        "notes": [], "tasks": [], "countdowns": [],
        "config": {
            "tutorialDone": True, "theme": theme, "language": lang, "density": density, "showRecent": True,
            "sidebarTabs": {"news": True, "groups": True, "files": True, "ai": True, "stats": True, "calculator": True, "clock": True},
        },
    }


def cuentas(lang):
    return ["lucia", "lucia.trabajo" if lang == "es" else "lucia.work"]


def storage_info(lang):
    a, b = cuentas(lang)
    dom = "ejemplo.com" if lang == "es" else "example.com"
    g = 1024 ** 3
    files = [{"id": f"gd_{i}", "name": n, "mime": m, "size": s * 1024 ** 2, "modified": "2025-03-01T10:00:00Z", "owner": a} for i, (n, m, s) in enumerate(
        [("video.mp4", "video/mp4", 840), ("fotos.zip", "application/zip", 310), ("audio.wav", "audio/wav", 120), ("portada.png", "image/png", 36)])]
    ids = [{"id": "a", "email": f"{a}@{dom}", "used": 4 * g, "free": 11 * g}, {"id": "b", "email": f"{b}@{dom}", "used": 2 * g, "free": 13 * g}]
    folders = [n for n, m, _ in TXT[lang]["drive"] if m == "folder"]
    return {"mode": "folder", "dbUsed": 12 * 1024 ** 2, "dbQuota": 50 * 1024 ** 2, "app": 3 * 1024 ** 2, "purgeDays": 30, "types": [],
            "accounts": ids, "account": {x["id"]: {"alias": "", "email": x["email"], "paused": False, "reserve": 0, "full": True} for x in ids},
            "drive": files, "shared": [files[1]], "folders": [],
            "tops": [{"name": n, "size": (3 - i % 3) * g // 2, "account": [a, b][i % 2]} for i, n in enumerate(folders)]}


def shared_list(lang):
    out = drive_list(lang)["files"][:3]
    for f in out:
        f.update(owner="Carlos Ruiz", foreign=True)
    return out


def trash_list(lang):
    out = drive_list(lang)["files"][3:6]
    for f in out:
        f["trashedTime"] = f["modified"]
    hidden = shared_list(lang)[0]
    hidden.update(hidden=True, trashedTime="")
    return out + [hidden]


def drive_list(lang):
    out = []
    for k, (name, mime, size) in enumerate(TXT[lang]["drive"]):
        folder = mime == "folder"
        mod = datetime.fromtimestamp(NOW.timestamp() - (k + 1) * 86400 * 1.7, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        out.append({
            "id": f"mock{k}", "name": name, "type": "folder" if folder else "file",
            "mime": "application/vnd.google-apps.folder" if folder else mime,
            "size": size, "modified": mod, "iconLink": "", "webViewLink": "https://drive.google.com/",
            "starred": k in (0, 5), "parentId": None, "owner": cuentas(lang)[k % 2],
        })
    return {"files": out, "folderId": "root", "nextPageToken": None, "source": "mock"}


CONVERT_CAPS = {
    "caps": {"zip": True, "ffmpeg": True, "soffice": True, "gd": True, "pdf": True},
    "formats": {
        "mp4": {"kind": "video", "convert": ["mp3", "webm", "gif"], "compress": "video", "resize": "video"},
        "png": {"kind": "image", "convert": ["jpg", "webp"], "compress": "image", "resize": "image"},
        "pdf": {"kind": "pdf", "convert": ["png", "txt"], "compress": "pdf", "resize": None},
        "docx": {"kind": "doc", "convert": ["pdf", "odt", "txt"], "compress": "zip", "resize": None},
    },
}


def focus_summary(lang):
    """Estadísticas del Pomodoro (ruta `focus`): hoy, últimos 7 días y sesiones recientes."""
    secs = [3000, 4500, 0, 6000, 3600, 5400, 3000]
    week = [{"day": datetime.fromtimestamp(NOW.timestamp() - (6 - k) * 86400, tz=timezone.utc).strftime("%Y-%m-%d"), "s": v}
            for k, v in enumerate(secs)]
    lab = ["Informe trimestral", "Repasar física", "Correos", ""] if lang == "es" else ["Quarterly report", "Physics review", "E-mails", ""]
    recent = [{"l": lab[i], "s": [1500, 1500, 900, 1500][i], "ok": i != 2, "at": NOW_MS - (i + 1) * 45 * 60000} for i in range(4)]
    return {"today": {"s": 3000, "n": 2}, "week": week, "recent": recent}


def news_feed(lang):
    items, sources = [], {}
    for k, (title, src, site) in enumerate(TXT[lang]["news"]):
        sid = f"src{k}"
        sources[sid] = {"name": src, "site": f"https://{site}/"}
        items.append({"id": f"n{k}", "title": title, "source": src, "sourceId": sid, "url": f"https://{site}/a/{k}",
                      "ts": NOW_MS - (k * 47 + 12) * 60000, "desc": "", "rd": k == 4, "lk": k == 2})
    return {"status": "ready", "items": items, "sources": sources, "next": None, "counts": {}, "total": len(items)}


# ------------------------------------------------------------------ servidor estático
class _Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".webp": "image/webp",
                      ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json"}

    def log_message(self, *a):
        pass


def serve():
    handler = functools.partial(_Quiet, directory=str(ROOT))
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def _tile(route):
    """Modo --offline: favicon de color con la inicial del dominio (sin tocar la red)."""
    u = route.request.url
    q = parse_qs(urlparse(u).query)
    dom = (q.get("domain") or q.get("domain_url") or [urlparse(u).netloc])[0]
    dom = re.sub(r"^https?://", "", dom).replace("www.", "")
    ch = (dom[:1] or "?").upper()
    hue = sum(map(ord, dom)) % 360
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="hsl({hue},55%,48%)"/>'
           f'<text x="32" y="43" font-family="Inter,Arial" font-size="32" font-weight="700" fill="#fff" text-anchor="middle">{ch}</text></svg>')
    if route.request.resource_type == "image":
        return route.fulfill(status=200, content_type="image/svg+xml", body=svg)
    route.abort()


# ------------------------------------------------------------------ ejecución
def run(jobs, preset="full", theme="dark", lang="es", offline=False, offline_icons=False, size=None, browser_channel=None, launch_opts=None, page_hook=None, fake_favicons=False):
    """jobs: lista de (nombre, fn(page, nombre)). `offline` también implica iconos de respaldo."""
    p_ = dict(PRESETS[preset])
    if size:
        p_["w"], p_["h"] = size
    offline_icons = offline_icons or offline
    srv, port = serve()
    data = build_data(lang, theme, p_["density"])
    user = TXT[lang]

    def api(route):
        m = re.search(r"path=([^&]+)", route.request.url)
        path = unquote(m.group(1)) if m else ""
        if path == "me":
            body = {"authenticated": True, "name": user["user"], "email": user["email"], "picture": ""}
        elif path == "data":
            body = json.loads(json.dumps(data))
        elif path == "drive/storage-info":
            body = storage_info(lang)
        elif path == "drive/storage-job":
            body = {"running": False}
        elif path == "drive/trash":
            body = {"files": trash_list(lang), "nextPageToken": None}
        elif path == "drive/search" and "scope=shared" in route.request.url:
            body = {"files": shared_list(lang), "nextPageToken": None}
        elif path.startswith("drive/folder-size"):
            body = {"size": 3 * 1024 ** 2, "partial": False}
        elif path.startswith("drive/list"):
            body = drive_list(lang)
        elif path == "focus":
            body = focus_summary(lang)
        elif path.startswith("drive/convert-caps"):
            body = CONVERT_CAPS
        elif path.startswith("news/feed"):
            body = news_feed(lang)
        else:
            body = {}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    with sync_playwright() as pw:
        launch = dict(channel=browser_channel) if browser_channel else {}
        launch.update(launch_opts or {})
        browser = pw.chromium.launch(**launch)
        ctx = browser.new_context(
            viewport={"width": p_["w"], "height": p_["h"]}, device_scale_factor=p_["scale"],
            locale="es-ES" if lang == "es" else "en-GB", timezone_id="Europe/Madrid", reduced_motion="reduce",
        )
        page = ctx.new_page()
        page.clock.set_fixed_time(NOW)
        page.route(re.compile(r"/api/index\.php"), api)
        if offline or fake_favicons:
            page.route(re.compile(rf"^https?://(?!127\.0\.0\.1:{port})"), _tile)
        if offline:
            page.route("**/fonts.googleapis.com/**", lambda r: r.abort())
            page.route("**/fonts.gstatic.com/**", lambda r: r.abort())
        if page_hook:
            page_hook(page)  # p. ej. servir fuentes locales
        if offline_icons:
            page.add_init_script((HERE / "icons_fallback.js").read_text(encoding="utf-8"))
        page.goto(f"http://127.0.0.1:{port}/app/index.html", wait_until="load")
        page.wait_for_timeout(2500)
        if not offline_icons:
            ok = page.evaluate("""async () => { await document.fonts.ready;
                await document.fonts.load('20px "Material Symbols Outlined"');
                return document.fonts.check('20px "Material Symbols Outlined"'); }""")
            if not ok:
                browser.close()
                raise RuntimeError("No se cargó la fuente de iconos (Material Symbols). Comprueba la conexión o usa --offline-icons.")
        for name, fn in jobs:
            try:
                fn(page, name)
            except Exception as e:  # sigue con el resto y lo cuenta al final
                print("FALLO", name, "->", str(e).splitlines()[0])
        browser.close()
    srv.shutdown()
