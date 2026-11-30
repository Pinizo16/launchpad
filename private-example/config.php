<?php
/**
 * Configuración NO secreta de Launchpad.
 * Cópialo a  <carpeta fuera del webroot>/private/config.php  (hermana de public_html),
 * o apunta a otra ruta con la variable de entorno LAUNCHPAD_CONFIG.
 * NO lo despliegues dentro del webroot (app/api/config.local.php solo se admite por compatibilidad).
 */
return [
    'google_redirect_uri' => 'https://TU-DOMINIO/app/api/auth/callback.php',
    'app_url'             => 'https://TU-DOMINIO/app/',
    // 'drive' = acceso completo al Drive (listar todo). 'drive.file' = solo lo que crea/abre la app.
    'drive_scope'         => 'drive',
    'zip_rate_kbps'       => 6000,

    // Detrás de un proxy o CDN (Cloudflare, nginx…): sin esto todos los usuarios comparten la IP del
    // proxy y, por tanto, el mismo límite de uso. La cabecera solo se lee si la conexión llega desde
    // una de estas IP/CIDR (si no, cualquiera podría falsear su IP).
    // 'trusted_proxies'  => ['203.0.113.10', '10.0.0.0/8'],
    // 'client_ip_header' => 'X-Forwarded-For',   // o 'CF-Connecting-IP', 'X-Real-IP'
];
