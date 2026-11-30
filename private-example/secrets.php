<?php
/**
 * Secretos de Launchpad. Cópialo a  <carpeta fuera del webroot>/private/secrets.php
 * Tienen prioridad sobre config.php. Permisos recomendados: 0600.
 */
return [
    'google_client_id'     => 'XXXXXXXX.apps.googleusercontent.com',
    'google_client_secret' => 'CAMBIAR',
    // Clave de cifrado de tokens y API keys en reposo: aleatoria y larga (p. ej. `openssl rand -hex 32`).
    // Si la cambias, los tokens y claves guardados dejan de poder descifrarse.
    'token_key'            => 'CAMBIAR',
    'cron_secret'          => 'CAMBIAR',
    // SMTP (opcional)
    // 'smtp_host' => '', 'smtp_port' => 587, 'smtp_secure' => 'tls',
    // 'smtp_user' => '', 'smtp_password' => '', 'smtp_from' => '', 'smtp_from_name' => 'Launchpad',
];
