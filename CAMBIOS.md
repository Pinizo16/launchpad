# Cambios respecto a la versión revisada

## Bugs
1. Pestañas por defecto: una sola fuente en el servidor (`lp_default_tabs()` en `_lib.php`); `tests/default-tabs.test.js` la compara con `util.js`.
2. Registro de uso: `track()` usa `fetch` con `keepalive` y se lanza antes de navegar (preventivo; no se pudo reproducir la pérdida en localhost).
3. Selector de orden: `data-i18n` en el propio `<option>`.
4. Atributos `data-i18n-aria` duplicados eliminados.
5. `config.local.php` fuera del zip; `.htaccess` (raíz y `app/api/`) bloquea `config*`, `secrets*`, `_*.php` y `lib/`; plantillas en `private-example/`.
6. `pagehide`: solo se limpia la cola si `sendBeacon` devuelve `true`; si no, `fetch` con `keepalive`.
7. Límite de uso: IP real tras proxy de confianza (`trusted_proxies`, `client_ip_header`), APCu si existe y, si no, ficheros repartidos en 16.
8. Eliminado código muerto (rama `'*'`, `persist()`, recurso `files`) y mensajes que remitían a documentos inexistentes.
9. RSS: lectura de Atom (`<entry>`); Google News conserva el enlace (marcado como redirección).
10. Alcance de Drive: sin cambios (decisión del propietario).
11. PWA: iconos PNG (192, 512, maskable, apple-touch) y `sw.js` mínimo sin caché.
12. CSP sin `unsafe-inline` en estilos: estilos en línea pasados a clases; `docs/legal.css`; scripts y `onclick` en línea de docs externalizados.

## Optimizaciones
2. Rutas de Drive extraídas a `app/api/_drive.php`.
3. `node scripts/stamp-assets.js` versiona los assets por hash (`--check` para comprobar).
4. Brotli con gzip de respaldo; `sw.js` y manifest sin caché.
5. Caché por petición (2 s) de las lecturas JSON.
6. APCu para el límite de uso.
8. `npm test` (21 pruebas de Node).
9. Salud del cron por módulo en `health`.
(7 ya estaba hecha en la landing.)

1. `app.js` troceado (4 871 → 3 373 líneas): `drive.js` (Archivos) y `settings.js` (Ajustes y tutorial) se cargan bajo demanda mediante fábricas; `tests/lazy-modules.test.js` vigila el contrato.
10. `lp_clean_config`: reglas de enumerados y enteros en tablas (mismo comportamiento y orden de claves). El resto de saneadores no se tocó. `tests/php/sanitizers.php` (ejecútalo con `php`) comprueba los saneadores, las pestañas por defecto y el cálculo de CIDR.
4. (resto) No se trocea ni se minifica el CSS: con Brotli el ahorro es de unos pocos KB y alterar el orden de la cascada puede cambiar estilos sin avisar.

## Pendiente de tu lado
- Ejecutar `php -l` en todos los `.php`, `php tests/php/sanitizers.php` y probar `cron/admin` y `health` antes de desplegar: el PHP de esta tanda no se pudo ejecutar.

## Noticias (barra en Inicio + pestaña)
- Servidor: `app/api/_news.php` (catálogo de medios, parser RSS/Atom, pool compartido en `data/newscache/`, perfil y ranking por usuario, índice `data/news_users.json`, rutas `news/feed|feedback|reset|sources`, `cron/news` y `cron/news-check`). Se engancha a `cron/admin` y a `lp_hk_run`; `wipe` borra lo de noticias.
- Cliente: `app/js/news.js` y `app/css/news.css` (carga bajo demanda). `config.newsPrefs` y `sidebarTabs.news` pasan la lista blanca de `lp_clean_config`.
- Valores por defecto: barra activada, pestaña desactivada (se abre con «Ver todas» y su botón desaparece al cambiar de vista), personalización activada.
- Las URLs de feed del catálogo están sin verificar: ejecuta `?path=cron/news-check&secret=…` y corrige las que fallen.

