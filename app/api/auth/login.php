<?php
/**
 * Inicia el flujo OAuth de Google (Authorization Code + PKCE).
 * Requiere configuración (ver config.example.php).
 */
require __DIR__ . '/../_lib.php';

@ini_set('display_errors', '0');
lp_security_headers();
header('Cache-Control: no-store');

if (!lp_rate_limit('login', 20, 300)) {
    lp_auth_page(429, 'Demasiados intentos', 'Espera unos minutos y vuelve a intentarlo.');
}

$config = lp_config();
$clientId = (string)($config['google_client_id'] ?? '');
$redirect = (string)($config['google_redirect_uri'] ?? '');
if ($clientId === '' || $redirect === '') {
    lp_auth_page(503, 'Google Auth no está configurado', 'Falta la configuración del servidor (google_client_id / google_redirect_uri). Revisa private/secrets.php y private/config.php.');
}
try {
    lp_token_key();
} catch (Throwable $e) {
    lp_auth_page(503, 'Configuración incompleta', 'Falta token_key (mínimo 32 caracteres aleatorios) en private/secrets.php.');
}

lp_session_start(true);
$state = bin2hex(random_bytes(16));
list($verifier, $challenge) = lp_pkce_pair();
$_SESSION['oauth_state'] = $state;
$_SESSION['oauth_verifier'] = $verifier;
$_SESSION['oauth_time'] = time();

$params = http_build_query([
    'client_id' => $clientId,
    'redirect_uri' => $redirect,
    'response_type' => 'code',
    'scope' => 'openid email profile ' . lp_drive_scope(),
    'access_type' => 'offline',
    'prompt' => 'consent',
    'state' => $state,
    'code_challenge' => $challenge,
    'code_challenge_method' => 'S256',
]);

header('Location: https://accounts.google.com/o/oauth2/v2/auth?' . $params);
exit;
