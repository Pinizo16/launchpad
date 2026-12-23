<?php
/**
 * Launchpad — conversión de imágenes con GD (disponible en casi todos los hostings).
 * Formatos: png, jpg/jpeg, gif, webp, bmp, ico (+ imagen → PDF).
 *
 * Garantías:
 *  - comprimir NUNCA cambia el tamaño en píxeles (solo recodifica con menos calidad);
 *  - reducir resolución mantiene la proporción y nunca amplía;
 *  - la transparencia se conserva (png, webp, gif, ico) o se aplana sobre blanco (jpg, bmp, pdf);
 *  - se rechazan imágenes que no caben en memoria en lugar de provocar un error fatal.
 * Compatible con PHP 7.4+.
 */
if (defined('LP_CONVIMG_LOADED')) {
    return;
}
define('LP_CONVIMG_LOADED', true);

function lp_cimg_gd_ok(): bool
{
    return extension_loaded('gd') && function_exists('imagecreatetruecolor');
}

function lp_cimg_can_encode(string $ext): bool
{
    switch ($ext) {
        case 'png':
        case 'ico':
            return function_exists('imagepng');
        case 'jpg':
        case 'jpeg':
            return function_exists('imagejpeg');
        case 'gif':
            return function_exists('imagegif');
        case 'webp':
            return function_exists('imagewebp');
        case 'bmp':
            return function_exists('imagebmp');
    }
    return false;
}

function lp_cimg_can_decode(string $ext): bool
{
    switch ($ext) {
        case 'png':
            return function_exists('imagecreatefrompng');
        case 'jpg':
        case 'jpeg':
            return function_exists('imagecreatefromjpeg');
        case 'gif':
            return function_exists('imagecreatefromgif');
        case 'webp':
            return function_exists('imagecreatefromwebp');
        case 'bmp':
            return function_exists('imagecreatefrombmp');
        case 'ico':
            return function_exists('imagecreatefromstring');
    }
    return false;
}

function lp_cimg_memory_limit(): int
{
    $v = trim((string)ini_get('memory_limit'));
    if ($v === '' || $v === '-1') {
        return PHP_INT_MAX;
    }
    $n = (int)$v;
    $u = strtolower(substr($v, -1));
    if ($u === 'g') {
        $n *= 1073741824;
    } elseif ($u === 'm') {
        $n *= 1048576;
    } elseif ($u === 'k') {
        $n *= 1024;
    }
    return $n > 0 ? $n : PHP_INT_MAX;
}

function lp_cimg_check_size(int $w, int $h, string &$err): bool
{
    if ($w <= 0 || $h <= 0) {
        $err = 'Imagen no válida.';
        return false;
    }
    if ($w * $h > 100000000) {
        $err = 'La imagen es demasiado grande (más de 100 megapíxeles).';
        return false;
    }
    // Decodificada: 4 bytes/píxel; con la copia de trabajo, el doble; más margen para PHP
    $need = $w * $h * 8 + 24 * 1048576;
    $lim = lp_cimg_memory_limit();
    if ($lim !== PHP_INT_MAX && $need > $lim - memory_get_usage()) {
        $err = 'La imagen es demasiado grande para procesarla en este servidor (' . $w . '×' . $h . ' px).';
        return false;
    }
    return true;
}

/** Decodifica a GD (truecolor con alfa), aplicando la orientación EXIF. */
function lp_cimg_load(string $path, string $ext, string &$err)
{
    if ($ext === 'ico') {
        return lp_cimg_ico_decode($path, $err);
    }
    $info = @getimagesize($path);
    if (!$info) {
        $err = 'No se reconoce el archivo como imagen.';
        return null;
    }
    $t = (int)$info[2];
    if (!lp_cimg_check_size((int)$info[0], (int)$info[1], $err)) {
        return null;
    }
    $im = null;
    if ($t === IMAGETYPE_JPEG && function_exists('imagecreatefromjpeg')) {
        $im = @imagecreatefromjpeg($path);
    } elseif ($t === IMAGETYPE_PNG && function_exists('imagecreatefrompng')) {
        $im = @imagecreatefrompng($path);
    } elseif ($t === IMAGETYPE_GIF && function_exists('imagecreatefromgif')) {
        $im = @imagecreatefromgif($path);
    } elseif (defined('IMAGETYPE_WEBP') && $t === IMAGETYPE_WEBP && function_exists('imagecreatefromwebp')) {
        $im = @imagecreatefromwebp($path);
    } elseif ($t === IMAGETYPE_BMP && function_exists('imagecreatefrombmp')) {
        $im = @imagecreatefrombmp($path);
    }
    if (!$im) {
        $raw = @file_get_contents($path);
        if ($raw !== false) {
            $im = @imagecreatefromstring($raw);
            unset($raw);
        }
    }
    if (!$im) {
        $err = 'No se pudo leer la imagen (formato no soportado por el servidor).';
        return null;
    }
    if (!imageistruecolor($im) && function_exists('imagepalettetotruecolor')) {
        imagepalettetotruecolor($im);
    }
    // Las fotos de móvil llevan la orientación en EXIF; al recodificar se pierde, así que se aplica aquí
    if ($t === IMAGETYPE_JPEG && function_exists('exif_read_data') && function_exists('imagerotate')) {
        $ex = @exif_read_data($path);
        $o = is_array($ex) ? (int)($ex['Orientation'] ?? 1) : 1;
        $angle = 0;
        if ($o === 3) {
            $angle = 180;
        } elseif ($o === 6) {
            $angle = -90;
        } elseif ($o === 8) {
            $angle = 90;
        }
        if ($angle !== 0) {
            $r = @imagerotate($im, $angle, 0);
            if ($r) {
                imagedestroy($im);
                $im = $r;
            }
        }
    }
    imagealphablending($im, false);
    imagesavealpha($im, true);
    return $im;
}

function lp_cimg_copy($im)
{
    $w = imagesx($im);
    $h = imagesy($im);
    $c = imagecreatetruecolor($w, $h);
    imagealphablending($c, false);
    imagesavealpha($c, true);
    imagefill($c, 0, 0, imagecolorallocatealpha($c, 0, 0, 0, 127));
    imagecopy($c, $im, 0, 0, 0, 0, $w, $h);
    return $c;
}

/** Copia aplanada sobre fondo blanco (para formatos sin transparencia). */
function lp_cimg_flat_copy($im)
{
    $w = imagesx($im);
    $h = imagesy($im);
    $bg = imagecreatetruecolor($w, $h);
    imagefilledrectangle($bg, 0, 0, $w, $h, imagecolorallocate($bg, 255, 255, 255));
    imagealphablending($bg, true);
    imagecopy($bg, $im, 0, 0, 0, 0, $w, $h);
    return $bg;
}

function lp_cimg_resize($im, int $nw, int $nh)
{
    $w = imagesx($im);
    $h = imagesy($im);
    $dst = imagecreatetruecolor($nw, $nh);
    imagealphablending($dst, false);
    imagesavealpha($dst, true);
    imagefill($dst, 0, 0, imagecolorallocatealpha($dst, 0, 0, 0, 127));
    imagecopyresampled($dst, $im, 0, 0, 0, 0, $nw, $nh, $w, $h);
    return $dst;
}

function lp_cimg_gif_animated(string $path): bool
{
    $raw = @file_get_contents($path, false, null, 0, 20000000);
    if ($raw === false) {
        return false;
    }
    return preg_match_all('/\x00\x21\xF9\x04/', $raw) > 1;
}

function lp_cimg_png_blob($im): string
{
    imagealphablending($im, false);
    imagesavealpha($im, true);
    ob_start();
    imagepng($im, null, 9);
    $b = ob_get_clean();
    return $b === false ? '' : $b;
}

/** ICO con varios tamaños (PNG embebido, compatible con Windows Vista+ y todos los navegadores). */
function lp_cimg_ico_blob($im): string
{
    $w = imagesx($im);
    $h = imagesy($im);
    $m = max($w, $h);
    $sizes = [];
    foreach ([16, 32, 48, 64, 128, 256] as $s) {
        if ($s <= $m) {
            $sizes[] = $s;
        }
    }
    if (!$sizes) {
        $sizes = [max(1, $m)];
    }
    $pngs = [];
    foreach ($sizes as $s) {
        $c = imagecreatetruecolor($s, $s);
        imagealphablending($c, false);
        imagesavealpha($c, true);
        imagefill($c, 0, 0, imagecolorallocatealpha($c, 0, 0, 0, 127));
        $ratio = $s / $m;
        $nw = max(1, (int)round($w * $ratio));
        $nh = max(1, (int)round($h * $ratio));
        imagecopyresampled($c, $im, (int)(($s - $nw) / 2), (int)(($s - $nh) / 2), 0, 0, $nw, $nh, $w, $h);
        $pngs[] = lp_cimg_png_blob($c);
        imagedestroy($c);
    }
    $n = count($pngs);
    $dir = '';
    $data = '';
    $offset = 6 + 16 * $n;
    foreach ($pngs as $i => $png) {
        $s = $sizes[$i];
        $b = $s >= 256 ? 0 : $s;
        $dir .= pack('CCCCvvVV', $b, $b, 0, 0, 1, 32, strlen($png), $offset);
        $offset += strlen($png);
        $data .= $png;
    }
    return pack('vvv', 0, 1, $n) . $dir . $data;
}

/** Lee un .ico: entradas PNG embebidas o DIB de 24/32 bits (las más habituales). */
function lp_cimg_ico_decode(string $path, string &$err)
{
    $raw = @file_get_contents($path, false, null, 0, 4000000);
    if ($raw === false || strlen($raw) < 22) {
        $err = 'Archivo ICO no válido.';
        return null;
    }
    $h = unpack('vres/vtype/vcount', substr($raw, 0, 6));
    if ((int)$h['type'] !== 1 || (int)$h['count'] < 1) {
        $err = 'Archivo ICO no válido.';
        return null;
    }
    $best = null;
    $bestScore = -1;
    $count = min((int)$h['count'], 64);
    for ($i = 0; $i < $count; $i++) {
        $chunk = substr($raw, 6 + 16 * $i, 16);
        if (strlen($chunk) < 16) {
            break;
        }
        $e = unpack('Cw/Ch/Cc/Cr/vp/vb/Vsize/Voff', $chunk);
        $w = $e['w'] ?: 256;
        $hh = $e['h'] ?: 256;
        $score = $w * $hh * 100 + (int)$e['b'];
        if ($score > $bestScore) {
            $bestScore = $score;
            $best = $e;
        }
    }
    if ($best === null) {
        $err = 'Archivo ICO sin imágenes.';
        return null;
    }
    $data = substr($raw, (int)$best['off'], (int)$best['size']);
    if (strncmp($data, "\x89PNG", 4) === 0) {
        $im = @imagecreatefromstring($data);
        if (!$im) {
            $err = 'No se pudo leer el PNG del ICO.';
            return null;
        }
        if (!imageistruecolor($im) && function_exists('imagepalettetotruecolor')) {
            imagepalettetotruecolor($im);
        }
        imagealphablending($im, false);
        imagesavealpha($im, true);
        return $im;
    }
    if (strlen($data) < 40) {
        $err = 'Archivo ICO no válido.';
        return null;
    }
    $d = unpack('VhSize/lW/lH/vplanes/vbpp/Vcomp', substr($data, 0, 20));
    $W = (int)$d['W'];
    $H = intdiv(abs((int)$d['H']), 2);
    $bpp = (int)$d['bpp'];
    if ($W < 1 || $W > 256 || $H < 1 || $H > 256 || ($bpp !== 32 && $bpp !== 24) || ((int)$d['comp'] !== 0 && (int)$d['comp'] !== 3)) {
        $err = 'Este tipo de ICO (paleta o tamaño inusual) no se puede leer en el servidor.';
        return null;
    }
    $off = (int)$d['hSize'];
    $stride = $bpp === 32 ? $W * 4 : intdiv($W * 3 + 3, 4) * 4;
    if (strlen($data) < $off + $stride * $H) {
        $err = 'Archivo ICO incompleto.';
        return null;
    }
    $im = imagecreatetruecolor($W, $H);
    imagealphablending($im, false);
    imagesavealpha($im, true);
    for ($y = 0; $y < $H; $y++) {
        $rowPos = $off + ($H - 1 - $y) * $stride;
        for ($x = 0; $x < $W; $x++) {
            if ($bpp === 32) {
                $p = $rowPos + $x * 4;
                $a = ord($data[$p + 3]);
                $col = ((127 - intdiv($a, 2)) << 24) | (ord($data[$p + 2]) << 16) | (ord($data[$p + 1]) << 8) | ord($data[$p]);
            } else {
                $p = $rowPos + $x * 3;
                $col = (ord($data[$p + 2]) << 16) | (ord($data[$p + 1]) << 8) | ord($data[$p]);
            }
            imagesetpixel($im, $x, $y, $col);
        }
    }
    return $im;
}

function lp_cimg_save($im, string $out, string $ext, int $q, bool $palette): bool
{
    $q = max(1, min(100, $q));
    switch ($ext) {
        case 'jpg':
        case 'jpeg':
            $f = lp_cimg_flat_copy($im);
            imageinterlace($f, true); // progresivo: algo más pequeño y carga mejor
            $ok = imagejpeg($f, $out, $q);
            imagedestroy($f);
            return (bool)$ok;
        case 'png':
            $c = $palette ? lp_cimg_copy($im) : $im;
            if ($palette && function_exists('imagetruecolortopalette')) {
                imagealphablending($c, false);
                imagesavealpha($c, true);
                imagetruecolortopalette($c, true, 256);
            }
            imagealphablending($c, false);
            imagesavealpha($c, true);
            $ok = imagepng($c, $out, 9);
            if ($palette) {
                imagedestroy($c);
            }
            return (bool)$ok;
        case 'webp':
            if (function_exists('imagepalettetotruecolor') && !imageistruecolor($im)) {
                imagepalettetotruecolor($im);
            }
            imagealphablending($im, false);
            imagesavealpha($im, true);
            return (bool)imagewebp($im, $out, $q);
        case 'gif':
            $c = lp_cimg_copy($im);
            imagetruecolortopalette($c, true, 255);
            $n = imagecolorstotal($c);
            for ($i = 0; $i < $n; $i++) {
                $col = imagecolorsforindex($c, $i);
                if ((int)$col['alpha'] >= 64) {
                    imagecolortransparent($c, $i);
                    break;
                }
            }
            $ok = imagegif($c, $out);
            imagedestroy($c);
            return (bool)$ok;
        case 'bmp':
            $f = lp_cimg_flat_copy($im);
            $ok = imagebmp($f, $out, false);
            imagedestroy($f);
            return (bool)$ok;
        case 'ico':
            $blob = lp_cimg_ico_blob($im);
            return $blob !== '' && @file_put_contents($out, $blob) === strlen($blob);
    }
    return false;
}

/**
 * Convierte / comprime / redimensiona.
 * $o: quality (int), palette (bool), scale (porcentaje 5-95), width (px, el alto sale de la proporción), maxSide (px)
 * @return array{ok:bool,error?:string,code?:string,note?:string}
 */
function lp_cimg_process(string $src, string $out, string $srcExt, string $outExt, array $o): array
{
    if (!lp_cimg_gd_ok()) {
        return ['ok' => false, 'error' => 'El servidor no tiene la extensión GD de PHP.'];
    }
    if (!lp_cimg_can_decode($srcExt)) {
        return ['ok' => false, 'error' => 'El servidor no puede leer imágenes ' . strtoupper($srcExt) . '.'];
    }
    if (!lp_cimg_can_encode($outExt)) {
        return ['ok' => false, 'error' => 'El servidor no puede crear imágenes ' . strtoupper($outExt) . '.'];
    }
    if (lp_cimg_memory_limit() < 512 * 1048576) {
        @ini_set('memory_limit', '512M'); // si el hosting no lo permite, lp_cimg_check_size lo detecta
    }
    $err = '';
    $im = lp_cimg_load($src, $srcExt, $err);
    if (!$im) {
        return ['ok' => false, 'error' => $err !== '' ? $err : 'No se pudo leer la imagen.'];
    }
    $note = '';
    if ($srcExt === 'gif' && lp_cimg_gif_animated($src)) {
        $note = 'gif_first_frame';
    }
    $w = imagesx($im);
    $h = imagesy($im);
    $nw = $w;
    $nh = $h;
    if (!empty($o['scale'])) {
        $s = max(5, min(95, (int)$o['scale']));
        $nw = max(1, (int)round($w * $s / 100));
        $nh = max(1, (int)round($h * $s / 100));
    } elseif (!empty($o['width'])) {
        $tw = (int)$o['width'];
        if ($tw >= $w) {
            imagedestroy($im);
            return ['ok' => false, 'code' => 'no_gain', 'error' => 'La imagen ya mide ' . $w . '×' . $h . ' px; no se amplía.'];
        }
        $nw = max(1, $tw);
        $nh = max(1, (int)round($h * $nw / $w));
    } elseif (!empty($o['maxSide'])) {
        $m = max($w, $h);
        $ms = (int)$o['maxSide'];
        if ($ms >= $m) {
            imagedestroy($im);
            return ['ok' => false, 'code' => 'no_gain', 'error' => 'La imagen ya mide ' . $w . '×' . $h . ' px; no se amplía.'];
        }
        $nw = max(1, (int)round($w * $ms / $m));
        $nh = max(1, (int)round($h * $ms / $m));
    }
    if ($nw !== $w || $nh !== $h) {
        $r = lp_cimg_resize($im, $nw, $nh);
        imagedestroy($im);
        $im = $r;
    }
    $q = isset($o['quality']) ? (int)$o['quality'] : ($outExt === 'webp' ? 85 : 90);
    $ok = lp_cimg_save($im, $out, $outExt, $q, !empty($o['palette']));
    imagedestroy($im);
    if (!$ok || !is_file($out) || filesize($out) <= 0) {
        @unlink($out);
        return ['ok' => false, 'error' => 'No se pudo guardar la imagen convertida.'];
    }
    $res = ['ok' => true, 'w' => $nw, 'h' => $nh];
    if ($note !== '') {
        $res['note'] = $note;
    }
    return $res;
}

/** Imagen → PDF de una página (JPEG incrustado tal cual; sin pérdida añadida más allá del JPEG q90). */
function lp_cimg_to_pdf(string $src, string $srcExt, string $out): array
{
    if (!lp_cimg_gd_ok() || !function_exists('imagejpeg')) {
        return ['ok' => false, 'error' => 'El servidor no tiene la extensión GD de PHP.'];
    }
    $err = '';
    $im = lp_cimg_load($src, $srcExt, $err);
    if (!$im) {
        return ['ok' => false, 'error' => $err !== '' ? $err : 'No se pudo leer la imagen.'];
    }
    $w = imagesx($im);
    $h = imagesy($im);
    $f = lp_cimg_flat_copy($im);
    imagedestroy($im);
    ob_start();
    imagejpeg($f, null, 90);
    $jpeg = ob_get_clean();
    imagedestroy($f);
    if ($jpeg === false || $jpeg === '') {
        return ['ok' => false, 'error' => 'No se pudo preparar la imagen para el PDF.'];
    }
    $pdf = lp_cpdf_from_jpeg($jpeg, $w, $h);
    if (@file_put_contents($out, $pdf) !== strlen($pdf)) {
        return ['ok' => false, 'error' => 'No se pudo escribir el PDF.'];
    }
    return ['ok' => true];
}
