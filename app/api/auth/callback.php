<?php
/**
 * Callback OAuth de Google (Authorization Code + PKCE).
 */
require __DIR__ . '/../_lib.php';

@ini_set('display_errors', '0');
lp_security_headers();
header('Cache-Control: no-store');

if (!lp_rate_limit('callback', 30, 300)) {
    lp_auth_page(429, 'Demasiados intentos', 'Espera unos minutos y vuelve a intentarlo.');
}

lp_session_start(true);
$config = lp_config();
if (empty($config['google_client_id'])) {
    lp_auth_page(503, 'Auth no configurado', 'Falta la configuración de Google (google_client_id / google_client_secret / google_redirect_uri / token_key). Revisa private/secrets.php y private/config.php en el servidor.');
}

if (isset($_GET['error'])) {
    lp_auth_page(400, 'Acceso cancelado', 'No se concedió el acceso con Google. Puedes volver a intentarlo.');
}

$state = isset($_GET['state']) && is_string($_GET['state']) ? $_GET['state'] : '';
$code = isset($_GET['code']) && is_string($_GET['code']) ? $_GET['code'] : '';
$expected = (string)($_SESSION['oauth_state'] ?? '');
$verifier = (string)($_SESSION['oauth_verifier'] ?? '');
$started = (int)($_SESSION['oauth_time'] ?? 0);
unset($_SESSION['oauth_state'], $_SESSION['oauth_verifier'], $_SESSION['oauth_time']);

if ($state === '' || $code === '' || strlen($code) > 2048 || $expected === '' || $verifier === ''
    || !hash_equals($expected, $state) || (time() - $started) > 600) {
    lp_auth_page(400, 'Sesión de acceso no válida', 'El enlace caducó o no es válido. Vuelve a iniciar sesión.');
}

list($tc, $traw) = lp_http('POST', 'https://oauth2.googleapis.com/token', [], http_build_query([
    'code' => $code,
    'client_id' => $config['google_client_id'],
    'client_secret' => $config['google_client_secret'] ?? '',
    'redirect_uri' => $config['google_redirect_uri'] ?? '',
    'grant_type' => 'authorization_code',
    'code_verifier' => $verifier,
]), 20, 'application/x-www-form-urlencoded');
if ($traw === false || $tc >= 400) {
    lp_auth_page(502, 'Error de autenticación', 'No se pudo completar el intercambio con Google.');
}
$tokens = json_decode((string)$traw, true);
$access = is_array($tokens) ? (string)($tokens['access_token'] ?? '') : '';
if ($access === '') {
    lp_auth_page(502, 'Error de autenticación', 'Respuesta de token no válida.');
}

list($pc, $praw) = lp_http('GET', 'https://openidconnect.googleapis.com/v1/userinfo', ['Authorization: Bearer ' . $access], null, 15);
$profile = json_decode($praw ? (string)$praw : '{}', true);
$sub = is_array($profile) ? (string)($profile['sub'] ?? '') : '';
if ($pc >= 400 || $sub === '' || !preg_match('/^[0-9A-Za-z_-]{1,64}$/', $sub)) {
    lp_auth_page(502, 'Error de autenticación', 'No se pudo obtener la identidad de Google.');
}
$email = strtolower((string)($profile['email'] ?? ''));

// Lista blanca opcional de cuentas (instancia privada)
$allowed = $config['allowed_emails'] ?? [];
if (is_array($allowed) && count($allowed) > 0) {
    $allowed = array_map('strtolower', $allowed);
    if ($email === '' || empty($profile['email_verified']) || !in_array($email, $allowed, true)) {
        lp_auth_page(403, 'Cuenta no autorizada', 'Esta instancia es privada y tu cuenta no está en la lista de acceso.');
    }
}

$userDir = lp_users_dir() . '/' . $sub;
lp_mkdir(lp_users_dir());
lp_mkdir($userDir);

// Perfil (conserva created_at)
$old = lp_read_json_file($userDir . '/profile.json');
$createdAt = ($old['ok'] && is_array($old['data']) && !empty($old['data']['created_at'])) ? $old['data']['created_at'] : date('c');
$meta = [
    'sub' => $sub,
    'email' => $email,
    'name' => lp_clean_text($profile['name'] ?? '', 200),
    'picture' => lp_safe_http_url($profile['picture'] ?? '') ?? '',
    'created_at' => $createdAt,
    'last_login' => date('c'),
];
lp_write_atomic($userDir . '/profile.json', lp_json_encode($meta));

// Tokens cifrados en reposo; se conserva el refresh_token anterior si Google no envía uno nuevo
$store = [
    'access_token' => $access,
    'refresh_token' => $tokens['refresh_token'] ?? null,
    'expires_at' => time() + (int)($tokens['expires_in'] ?? 3600),
    'scope' => (string)($tokens['scope'] ?? ''),
];
if (empty($store['refresh_token'])) {
    $prev = lp_tokens_load($userDir);
    if ($prev && !empty($prev['refresh_token'])) {
        $store['refresh_token'] = $prev['refresh_token'];
    }
}
$saved = lp_with_lock($userDir, 'tokens', function () use ($userDir, $store) {
    return lp_tokens_save($userDir, $store);
});
if (!$saved) {
    lp_auth_page(500, 'Error del servidor', 'No se pudieron guardar las credenciales de forma segura. Revisa token_key y los permisos de data/.');
}

// Los datos del panel (enlaces, secciones…) se crean con valores por defecto
// la primera vez que la API los lee: una única fuente de verdad (api/index.php).

session_regenerate_id(true);
$_SESSION['user_sub'] = $sub;
$_SESSION['user_email'] = $meta['email'];
$_SESSION['user_name'] = $meta['name'];
$_SESSION['lp_created'] = time();
$_SESSION['lp_last'] = time();

header('Location: ' . lp_app_url());
exit;
