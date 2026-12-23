# app/api: backend PHP (histórico)

Versión anterior del servidor. **Ya no se mantiene**: el backend actual está en [`../../backend/`](../../backend/README.md) y el servidor Rust no sirve estos archivos. Se conserva como referencia para la migración.

| Archivos | Qué hace |
|---|---|
| `index.php, _lib.php` | Router, sesiones y saneado |
| `auth/` | Inicio de sesión con Google |
| `_drive.php, _x_drive_views.php` | Google Drive |
| `_zip.php, _convert*.php` | ZIP y conversión |
| `_ai*.php, _x_ai.php` | IAs y herramientas |
| `_news.php, _suggest.php` | Noticias y sugerencias de búsqueda |
| `_mail.php, _notify.php, _housekeeping.php` | Correo, avisos y limpieza |
| `_x_org.php, _panel.php, _appearance.php, _ext.php` | Organización, panel, apariencia y carga de extensiones |
| `lib/PHPMailer/` | Librería de terceros |

Mapa detallado: [`docs/mapa-php-legacy.md`](../../docs/mapa-php-legacy.md).
