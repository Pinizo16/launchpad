<?php
/**
 * Pruebas de los saneadores y utilidades puras de _lib.php. Sin dependencias:
 *
 *     php tests/php/sanitizers.php
 *
 * Sale con código 1 si falla alguna comprobación. (Escritas sin poder ejecutarlas; si alguna falla,
 * revisa primero si la expectativa o el código es el equivocado.)
 */
require_once __DIR__ . '/../../app/api/_lib.php';

$fails = 0;
$total = 0;
function check(string $name, $got, $want): void
{
    global $fails, $total;
    $total++;
    if ($got !== $want) {
        $fails++;
        echo "FALLA  $name\n   esperado: " . json_encode($want) . "\n   obtenido: " . json_encode($got) . "\n";
    }
}

// --- texto e ids ---
check('clean_text recorta', lp_clean_text("  hola\x00 mundo  ", 200), 'hola mundo');
check('clean_text limita', lp_clean_text('abcdef', 3), 'abc');
check('clean_text no escalar', lp_clean_text(['x'], 10), '');
check('clean_id válido', lp_clean_id('sec_1-a.b:c'), 'sec_1-a.b:c');
check('clean_id con espacio', lp_clean_id('a b'), '');
check('clean_id demasiado largo', lp_clean_id(str_repeat('a', 65)), '');

// --- URLs ---
check('url https', lp_safe_http_url('https://example.com/x?y=1'), 'https://example.com/x?y=1');
check('url javascript:', lp_safe_http_url('javascript:alert(1)'), null);
check('url data:', lp_safe_http_url('data:text/html,<b>'), null);
check('url con comillas', lp_safe_http_url('https://a.com/"x'), null);
check('img data:image/svg no admitido', lp_safe_img('data:image/svg+xml;base64,AAAA'), '');
check('img data:image/png', lp_safe_img('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');

// --- enlaces ---
check('link inválido', lp_clean_link(['url' => 'javascript:1']), null);
$l = lp_clean_link(['url' => 'https://example.com', 'name' => '', 'id' => 'x1']);
check('link usa la URL como nombre', $l['name'] ?? null, 'https://example.com');
check('link conserva el id', $l['id'] ?? null, 'x1');

// --- configuración (reglas de tabla) ---
$c = lp_clean_config(['theme' => 'neon', 'language' => 'en', 'density' => 'x', 'openLinksIn' => 'same']);
check('config enum inválido -> por defecto', $c['theme'] ?? null, 'dark');
check('config enum válido', $c['language'] ?? null, 'en');
check('config density inválido', $c['density'] ?? null, 'comfortable');
check('config openLinksIn válido', $c['openLinksIn'] ?? null, 'same');
check('config orden de claves', array_keys($c), ['theme', 'language', 'density', 'openLinksIn']);
check('maxHistory tope', lp_clean_config(['maxHistory' => 9999])['maxHistory'] ?? null, 500);
check('maxHistory mínimo', lp_clean_config(['maxHistory' => 0])['maxHistory'] ?? null, 1);
check('lastRun no negativo', lp_clean_config(['aiRecommendationsLastRun' => -5])['aiRecommendationsLastRun'] ?? null, 0);
check('defaultsVersion sin límite', lp_clean_config(['defaultsVersion' => '-3'])['defaultsVersion'] ?? null, -3);
check('config ausentes no aparecen', lp_clean_config(['foo' => 1]), []);
check('config no array', lp_clean_config('x'), []);
check('bool', lp_clean_config(['showRecent' => 0])['showRecent'] ?? null, false);

// --- pestañas por defecto ---
check('default tabs', lp_default_tabs(), [
    'home' => true, 'groups' => true, 'files' => true, 'ai' => true,
    'stats' => false, 'calculator' => false, 'clock' => true,
]);

// --- IP / CIDR ---
check('cidr v4 dentro', lp_ip_in_cidr('10.1.2.3', '10.0.0.0/8'), true);
check('cidr v4 fuera', lp_ip_in_cidr('11.1.2.3', '10.0.0.0/8'), false);
check('ip exacta', lp_ip_in_cidr('203.0.113.10', '203.0.113.10'), true);
check('cidr /20', lp_ip_in_cidr('192.168.15.9', '192.168.0.0/20'), true);
check('cidr /20 fuera', lp_ip_in_cidr('192.168.16.9', '192.168.0.0/20'), false);
check('cidr v6', lp_ip_in_cidr('2001:db8::1', '2001:db8::/32'), true);
check('cidr v6 fuera', lp_ip_in_cidr('2001:db9::1', '2001:db8::/32'), false);
check('cidr mezcla v4/v6', lp_ip_in_cidr('10.0.0.1', '2001:db8::/32'), false);
check('cidr basura', lp_ip_in_cidr('10.0.0.1', 'no-es-ip/8'), false);

echo $fails === 0 ? "OK: $total comprobaciones\n" : "$fails de $total fallaron\n";
exit($fails === 0 ? 0 : 1);
