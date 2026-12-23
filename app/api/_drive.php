<?php
/**
 * Launchpad — rutas de Google Drive (/api/drive/*), extraídas de index.php.
 *
 * Listado, renombrar, borrar, metadatos, iconos de carpeta, subida, nueva carpeta, contenido
 * (vista previa/descarga), tamaño de carpeta, conversión, trabajos ZIP y mover.
 * Usa las utilidades globales de index.php (jsonOut, getBody, needDriveId, driveCall, userFile,
 * lp_disposition, lp_stream_remote…), que ya están definidas cuando se llama a esta función.
 * Si ninguna acción coincide, vuelve sin hacer nada y el enrutador responde 404.
 */
function lp_drive_route($method, $segments, $userDir)
{
    $action = $segments[1] ?? '';

    // ----- Listado -----
    if ($action === 'list' && $method === 'GET') {
        $folderId = needDriveId($_GET['folderId'] ?? 'root');
        $pageToken = '';
        if (isset($_GET['pageToken']) && $_GET['pageToken'] !== '') {
            $pt = lp_drive_page_token($_GET['pageToken']);
            if ($pt === null) {
                jsonOut(['error' => 'pageToken no válido'], 400);
            }
            $pageToken = $pt;
        }
        $params = [
            'q' => "'" . $folderId . "' in parents and trashed = false",
            'pageSize' => 50,
            'fields' => 'nextPageToken,files(id,name,mimeType,modifiedTime,size,iconLink,webViewLink,parents)',
            'orderBy' => 'folder,name',
        ];
        if ($pageToken !== '') {
            $params['pageToken'] = $pageToken;
        }
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
        if ($code >= 400) {
            $msg = driveError($raw, 'Drive API error ' . $code);
            if ($code === 403 || stripos($msg, 'insufficient') !== false) {
                jsonOut([
                    'error' => $msg,
                    'code' => 'drive_permission',
                    'hint' => 'El scope drive.file solo ve archivos creados/abiertos por Launchpad. Para listar todo el Drive hace falta el scope drive o drive.readonly (ver config).',
                ], 403);
            }
            jsonOut(['error' => $msg, 'code' => 'drive_error'], $code >= 500 ? 502 : $code);
        }
        $data = json_decode((string)$raw, true) ?: [];
        $files = [];
        foreach (($data['files'] ?? []) as $f) {
            $isFolder = ($f['mimeType'] ?? '') === 'application/vnd.google-apps.folder';
            $files[] = [
                'id' => $f['id'],
                'name' => $f['name'] ?? '',
                'type' => $isFolder ? 'folder' : 'file',
                'mime' => $f['mimeType'] ?? '',
                'size' => isset($f['size']) ? (int)$f['size'] : 0,
                'modified' => $f['modifiedTime'] ?? '',
                'iconLink' => $f['iconLink'] ?? '',
                'webViewLink' => $f['webViewLink'] ?? '',
                'parentId' => $folderId === 'root' ? null : $folderId,
            ];
        }
        jsonOut([
            'files' => $files,
            'folderId' => $folderId,
            'nextPageToken' => $data['nextPageToken'] ?? null,
            'source' => 'google_drive',
        ]);
    }

    // ----- Renombrar -----
    if ($action === 'rename' && $method === 'POST') {
        $body = getBody() ?: [];
        $fileId = needDriveId($body['id'] ?? '', false);
        $name = lp_clean_text($body['name'] ?? '', 255);
        if ($name === '') {
            jsonOut(['error' => 'id y name requeridos'], 400);
        }
        list($code, $raw) = driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId), ['name' => $name]);
        if ($code >= 400) {
            jsonOut(['error' => driveError($raw, 'Error ' . $code), 'code' => 'drive_rename'], $code >= 500 ? 502 : 400);
        }
        jsonOut(['ok' => true, 'file' => json_decode((string)$raw, true)]);
    }

    // ----- Enviar a la papelera (recuperable) -----
    if ($action === 'delete' && $method === 'POST') {
        $body = getBody() ?: [];
        $ids = $body['ids'] ?? [];
        if (!is_array($ids) || !count($ids)) {
            $ids = !empty($body['id']) ? [$body['id']] : [];
        }
        if (!count($ids)) {
            jsonOut(['error' => 'ids requeridos'], 400);
        }
        if (count($ids) > 100) {
            jsonOut(['error' => 'Máximo 100 elementos'], 400);
        }
        $results = [];
        foreach ($ids as $rawId) {
            $fileId = needDriveId($rawId, false);
            list($code, $raw) = driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId), ['trashed' => true]);
            $results[] = ['id' => $fileId, 'ok' => ($code === 200), 'code' => $code, 'trashed' => ($code === 200)];
        }
        jsonOut(['ok' => true, 'trashed' => true, 'results' => $results]);
    }

    // ----- Metadatos -----
    if ($action === 'meta' && $method === 'GET') {
        $fileId = needDriveId($_GET['id'] ?? ($segments[2] ?? ''));
        if ($fileId === 'root') {
            jsonOut(['id' => 'root', 'name' => 'Mi unidad', 'parents' => []]);
        }
        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '?fields=id,name,parents,mimeType');
        if ($code >= 400) {
            jsonOut(['error' => 'No se pudo obtener metadatos', 'code' => $code], 400);
        }
        jsonOut(json_decode((string)$raw, true) ?: []);
    }

    // ----- Borrar icono gestionado por Launchpad (a la papelera) -----
    if ($action === 'icon-delete' && $method === 'POST') {
        $body = getBody() ?: [];
        $fileId = needDriveId($body['id'] ?? '', false);
        list($code, $raw) = driveCall($userDir, 'PATCH', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId), ['trashed' => true]);
        if ($code !== 200 && $code !== 404) {
            jsonOut(['error' => driveError($raw, 'Error ' . $code), 'code' => $code], 400);
        }
        jsonOut(['ok' => true, 'id' => $fileId]);
    }

    // ----- Subir icono personalizado a la carpeta "Launchpad/Link Icons" -----
    if ($action === 'icon-upload' && $method === 'POST') {
        $file = $_FILES['icon'] ?? ($_FILES['file'] ?? null);
        if (!$file || !is_array($file) || is_array($file['error'] ?? null) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            jsonOut(['error' => 'No se recibió imagen válida'], 400);
        }
        if (($file['size'] ?? 0) > 2 * 1024 * 1024) {
            jsonOut(['error' => 'Máximo 2 MB'], 400);
        }
        $finfo = finfo_open(FILEINFO_MIME_TYPE);
        $mime = $finfo ? (string)finfo_file($finfo, $file['tmp_name']) : '';
        if ($finfo) {
            finfo_close($finfo);
        }
        $okMimes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
        if (!in_array($mime, $okMimes, true)) {
            jsonOut(['error' => 'Solo imágenes PNG, JPEG, GIF o WebP'], 400);
        }

        // Carpeta «Launchpad/Link Icons» (migra sola la antigua «iconosaccesos» de la raíz de Drive)
        try {
            $folderId = lp_ai_icons_folder($userDir);
        } catch (Throwable $e) {
            jsonOut(['error' => $e->getMessage() ?: 'No se pudo preparar la carpeta Link Icons', 'code' => 'drive_folder'], 403);
        }

        $safe = preg_replace('/[^a-zA-Z0-9._-]/', '_', basename((string)($file['name'] ?: 'icon.png')));
        $uploadName = date('Ymd_His') . '_' . substr((string)$safe, 0, 100);
        // Subida reanudable en streaming (antes: multipart armado en memoria)
        $upFile = lp_drive_upload_file($userDir, (string)$file['tmp_name'], $uploadName, $mime, (string)$folderId);
        if ($upFile === null) {
            jsonOut(['error' => 'No se pudo subir el icono a Drive', 'code' => 'drive_upload'], 502);
        }
        $fid = $upFile['id'] ?? '';
        if (lp_drive_id($fid) === null) {
            jsonOut(['error' => 'Subida sin id'], 502);
        }
        jsonOut([
            'ok' => true,
            'id' => $fid,
            'name' => $upFile['name'] ?? $uploadName,
            'iconUrl' => 'api/index.php?path=' . rawurlencode('drive/content') . '&id=' . rawurlencode($fid),
            'url' => 'api/index.php?path=' . rawurlencode('drive/content') . '&id=' . rawurlencode($fid),
            'folder' => 'Launchpad/Link Icons',
        ]);
    }

    // ----- Subir la imagen de fondo de la interfaz a «Launchpad/Backgrounds» -----
    if ($action === 'background-upload' && $method === 'POST') {
        $file = $_FILES['file'] ?? null;
        if (!$file || !is_array($file) || is_array($file['error'] ?? null) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            jsonOut(['error' => 'No se recibió imagen válida'], 400);
        }
        if (($file['size'] ?? 0) > 8 * 1024 * 1024) {
            jsonOut(['error' => 'Máximo 8 MB'], 400);
        }
        $finfo = finfo_open(FILEINFO_MIME_TYPE);
        $mime = $finfo ? (string)finfo_file($finfo, $file['tmp_name']) : '';
        if ($finfo) {
            finfo_close($finfo);
        }
        if (!in_array($mime, ['image/png', 'image/jpeg', 'image/gif', 'image/webp'], true)) {
            jsonOut(['error' => 'Solo imágenes PNG, JPEG, GIF o WebP'], 400);
        }
        try {
            $folderId = lp_ai_backgrounds_folder($userDir);
        } catch (Throwable $e) {
            jsonOut(['error' => $e->getMessage() ?: 'No se pudo preparar la carpeta Backgrounds', 'code' => 'drive_folder'], 403);
        }
        $ext = ['image/png' => 'png', 'image/jpeg' => 'jpg', 'image/gif' => 'gif', 'image/webp' => 'webp'][$mime];
        $uploadName = 'fondo_' . date('Ymd_His') . '.' . $ext;
        $upFile = lp_drive_upload_file($userDir, (string)$file['tmp_name'], $uploadName, $mime, (string)$folderId);
        if ($upFile === null) {
            jsonOut(['error' => 'No se pudo subir la imagen a Drive', 'code' => 'drive_upload'], 502);
        }
        $fid = $upFile['id'] ?? '';
        if (lp_drive_id($fid) === null) {
            jsonOut(['error' => 'Subida sin id'], 502);
        }
        jsonOut(['ok' => true, 'id' => $fid, 'name' => $upFile['name'] ?? $uploadName, 'folder' => 'Launchpad/Backgrounds']);
    }

    // ----- Subir archivos a la carpeta actual -----
    if ($action === 'upload' && $method === 'POST') {
        $parent = needDriveId(($_POST['parentId'] ?? '') === '' ? 'root' : $_POST['parentId']);
        $files = $_FILES['files'] ?? ($_FILES['file'] ?? null);
        if (!$files) {
            jsonOut(['error' => 'No files'], 400);
        }
        $list = [];
        if (is_array($files['name'])) {
            $n = min(count($files['name']), 20);
            for ($i = 0; $i < $n; $i++) {
                $list[] = [
                    'name' => $files['name'][$i], 'tmp_name' => $files['tmp_name'][$i],
                    'error' => $files['error'][$i], 'size' => $files['size'][$i],
                ];
            }
        } else {
            $list[] = $files;
        }
        $token = getValidAccessToken($userDir);
        if (!$token) {
            jsonOut(['error' => 'Sin token', 'code' => 'token_missing'], 401);
        }
        // Ya se sube en streaming (sin cargar el archivo en memoria): el límite es configurable (upload_max_mb, 25 por defecto)
        $maxUpload = max(1, min(500, (int)(lp_config()['upload_max_mb'] ?? 25))) * 1024 * 1024;
        $uploaded = [];
        $tooBig = 0;
        foreach ($list as $f) {
            if (($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) {
                continue;
            }
            if ((int)$f['size'] > $maxUpload) {
                $tooBig++;
                continue;
            }
            $finfo = finfo_open(FILEINFO_MIME_TYPE);
            $mime = $finfo ? (string)finfo_file($finfo, $f['tmp_name']) : '';
            if ($finfo) {
                finfo_close($finfo);
            }
            if (!preg_match('#^[a-z0-9.+-]+/[a-z0-9.+-]+$#i', $mime)) {
                $mime = 'application/octet-stream';
            }
            $name = lp_clean_text(basename((string)($f['name'] ?: 'file')), 200);
            if ($name === '') {
                $name = 'file';
            }
            $up = lp_drive_upload_file($userDir, (string)$f['tmp_name'], $name, $mime, $parent);
            if ($up !== null) {
                $uploaded[] = $up;
            }
        }
        jsonOut(['ok' => true, 'uploaded' => $uploaded, 'count' => count($uploaded), 'tooLarge' => $tooBig]);
    }

    // ----- Crear carpeta -----
    if ($action === 'mkdir' && $method === 'POST') {
        $body = getBody() ?: [];
        $name = lp_clean_text($body['name'] ?? '', 255);
        $parent = needDriveId(($body['parentId'] ?? '') === '' ? 'root' : $body['parentId']);
        if ($name === '') {
            jsonOut(['error' => 'Nombre requerido'], 400);
        }
        list($code, $raw) = driveCall($userDir, 'POST', 'https://www.googleapis.com/drive/v3/files', [
            'name' => $name,
            'mimeType' => 'application/vnd.google-apps.folder',
            'parents' => [$parent],
        ]);
        if ($code >= 400) {
            jsonOut(['error' => driveError($raw, 'No se pudo crear la carpeta'), 'code' => $code], 400);
        }
        jsonOut(['ok' => true, 'folder' => json_decode((string)$raw, true)]);
    }

    // ----- Contenido (vista previa / descarga) -----
    if ($action === 'content' && $method === 'GET') {
        $fileId = needDriveId($_GET['id'] ?? '', false);
        $asDownload = isset($_GET['download']);

        list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '?fields=id,name,mimeType,size');
        if ($code >= 400) {
            jsonOut(['error' => 'No se pudo leer el archivo', 'code' => $code], 400);
        }
        $meta = json_decode((string)$raw, true) ?: [];
        $mime = (string)($meta['mimeType'] ?? 'application/octet-stream');
        $name = (string)($meta['name'] ?? 'file');
        if ($mime === 'application/vnd.google-apps.folder') {
            jsonOut(['error' => 'Es una carpeta'], 400);
        }

        $format = strtolower((string)($_GET['format'] ?? ''));
        $workspaceDefaults = [
            'application/vnd.google-apps.document' => 'html',
            'application/vnd.google-apps.spreadsheet' => 'html',
            'application/vnd.google-apps.presentation' => 'pdf',
        ];
        $htmlPreview = false;
        if (isset($workspaceDefaults[$mime])) {
            if (!in_array($format, ['html', 'pdf', 'csv', 'txt'], true)) {
                $format = $workspaceDefaults[$mime];
            }
            if ($mime === 'application/vnd.google-apps.spreadsheet' && $format === 'csv') {
                $exportMime = 'text/csv';
                $ext = 'csv';
            } elseif ($format === 'html') {
                $exportMime = 'text/html';
                $ext = 'html';
                $htmlPreview = !$asDownload;
            } elseif ($format === 'txt') {
                $exportMime = 'text/plain';
                $ext = 'txt';
            } else {
                $exportMime = 'application/pdf';
                $ext = 'pdf';
            }
            $url = 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '/export?mimeType=' . rawurlencode($exportMime);
            if (!preg_match('/\.' . preg_quote($ext, '/') . '$/i', $name)) {
                $name .= '.' . $ext;
            }
            $mime = $exportMime;
        } elseif (strpos($mime, 'application/vnd.google-apps.') === 0) {
            jsonOut(['error' => 'Tipo de archivo de Google no previsualizable'], 415);
        } else {
            $url = 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '?alt=media';
        }

        // Solo estos tipos pueden mostrarse "en línea"; el resto siempre se descarga.
        $inlineOk = [
            'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp',
            'image/x-icon', 'image/vnd.microsoft.icon', 'image/avif', 'image/svg+xml',
            'video/mp4', 'video/webm', 'video/ogg', 'audio/mpeg', 'audio/ogg', 'audio/wav',
            'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/flac', 'audio/opus', 'audio/webm',
            'text/plain', 'text/csv',
        ];
        $csp = "default-src 'none'; sandbox";
        if ($htmlPreview) {
            $ctype = 'text/html; charset=utf-8';
            $disposition = lp_disposition('inline', $name);
            $csp = "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; sandbox";
        } else {
            $isInline = !$asDownload && in_array($mime, $inlineOk, true);
            $ctype = in_array($mime, $inlineOk, true) ? $mime : 'application/octet-stream';
            if (strpos($ctype, 'text/') === 0) {
                $ctype .= '; charset=utf-8';
            }
            $disposition = lp_disposition($isInline ? 'inline' : 'attachment', $name);
            if ($mime === 'application/pdf') {
                $csp = ''; // el visor de PDF del navegador no funciona con "sandbox"
            }
        }

        $range = '';
        if (strpos($url, 'alt=media') !== false && isset($_SERVER['HTTP_RANGE'])
            && preg_match('/^bytes=\d*-\d*$/', (string)$_SERVER['HTTP_RANGE'])) {
            $range = (string)$_SERVER['HTTP_RANGE'];
        }
        $token = getValidAccessToken($userDir);
        if (!$token) {
            jsonOut(['error' => 'Sin token', 'code' => 'token_missing'], 401);
        }
        list($ok, $st) = lp_stream_remote($url, $token, [
            'ctype' => $ctype, 'disposition' => $disposition, 'csp' => $csp, 'range' => $range,
        ]);
        if (!$ok && $st === 401) {
            $t = refreshAccessToken($userDir);
            if ($t) {
                list($ok, $st) = lp_stream_remote($url, $t, [
                    'ctype' => $ctype, 'disposition' => $disposition, 'csp' => $csp, 'range' => $range,
                ]);
            }
        }
        if (!$ok) {
            jsonOut(['error' => 'No se pudo descargar el contenido', 'code' => $st], 502);
        }
        exit;
    }

    // ----- Tamaño total de carpeta (con caché de 10 min) -----
    if ($action === 'folder-size' && $method === 'GET') {
        $folderId = needDriveId($_GET['id'] ?? '', false);
        $cacheFile = userFile($userDir, 'foldersize');
        $r = lp_read_json_file($cacheFile);
        $cache = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        if (isset($cache[$folderId]) && (time() - (int)($cache[$folderId]['ts'] ?? 0)) < 600) {
            $c = $cache[$folderId];
            jsonOut(['id' => $folderId, 'size' => (int)$c['size'], 'fileCount' => (int)$c['files'], 'unknownSizeCount' => (int)$c['unknown'], 'cached' => true]);
        }
        $total = 0;
        $files = 0;
        $unknown = 0;
        $queue = [$folderId];
        $guard = 0;
        $deadline = time() + 15; // antes 25 s: retenía un worker de PHP demasiado tiempo
        $complete = true;
        $pageToken = '';
        while ($queue && $guard < 60 && time() < $deadline) {
            $guard++;
            $fid = array_shift($queue);
            $pageToken = '';
            do {
                $params = [
                    'q' => "'" . $fid . "' in parents and trashed = false",
                    'fields' => 'nextPageToken,files(id,mimeType,size)',
                    'pageSize' => 200,
                ];
                if ($pageToken !== '') {
                    $params['pageToken'] = $pageToken;
                }
                list($code, $raw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files?' . http_build_query($params));
                if ($code >= 400) {
                    $complete = false;
                    break 2;
                }
                $data = json_decode((string)$raw, true) ?: [];
                foreach (($data['files'] ?? []) as $f) {
                    if (($f['mimeType'] ?? '') === 'application/vnd.google-apps.folder') {
                        if (lp_drive_id($f['id'] ?? null) !== null) {
                            $queue[] = $f['id'];
                        }
                    } elseif (isset($f['size'])) {
                        $total += (int)$f['size'];
                        $files++;
                    } else {
                        $unknown++;
                    }
                }
                $pageToken = (string)($data['nextPageToken'] ?? '');
                if ($pageToken !== '' && lp_drive_page_token($pageToken) === null) {
                    $pageToken = '';
                }
            } while ($pageToken !== '' && time() < $deadline);
        }
        // Si el recorrido quedó a medias (tiempo, 60 carpetas o error de Drive) el total es parcial:
        // se devuelve marcado y NO se cachea (antes se guardaba 10 min como si fuera el total real).
        if ($queue || !$complete || $pageToken !== '') {
            jsonOut(['id' => $folderId, 'size' => $total, 'fileCount' => $files, 'unknownSizeCount' => $unknown, 'partial' => true]);
        }
        $cache[$folderId] = ['size' => $total, 'files' => $files, 'unknown' => $unknown, 'ts' => time()];
        if (count($cache) > 200) {
            uasort($cache, function ($a, $b) {
                return ((int)$b['ts']) <=> ((int)$a['ts']);
            });
            $cache = array_slice($cache, 0, 200, true);
        }
        lp_with_lock($userDir, 'foldersize', function () use ($cacheFile, $cache) {
            lp_write_atomic($cacheFile, lp_json_encode($cache));
        });
        jsonOut(['id' => $folderId, 'size' => $total, 'fileCount' => $files, 'unknownSizeCount' => $unknown]);
    }

    // ----- Convertir / comprimir / reducir resolución (ver _convert.php) -----
    if ($action === 'convert-caps' && $method === 'GET') {
        jsonOut(lp_conv_caps_public());
    }
    if ($action === 'convert') {
        $sub = $segments[2] ?? '';
        if ($sub === 'start' && $method === 'POST') {
            $sb = getBody() ?: [];
            // Los lotes (con carpeta de destino) ya pasaron por plan/dest; tope aparte para no frenar a un lote legítimo
            if (!empty($sb['dest']) ? !lp_rate_limit('convert-batch', 600, 600) : !lp_rate_limit('convert', 40, 600)) {
                jsonOut(['error' => 'Demasiadas conversiones seguidas. Espera unos minutos.', 'code' => 'rate_limited'], 429);
            }
            $job = lp_conv_start($userDir, $sb);
            jsonOut(lp_conv_public($job, 200));
        }
        if ($sub === 'probe' && $method === 'GET') {
            if (!lp_rate_limit('convert-probe', 120, 600)) {
                jsonOut(['error' => 'Demasiadas consultas. Espera un momento.', 'code' => 'rate_limited'], 429);
            }
            jsonOut(lp_conv_probe($userDir, needDriveId($_GET['id'] ?? '', false)));
        }
        if ($sub === 'plan' && $method === 'POST') {
            if (!lp_rate_limit('convert-plan', 30, 600)) {
                jsonOut(['error' => 'Demasiadas consultas. Espera un momento.', 'code' => 'rate_limited'], 429);
            }
            jsonOut(lp_conv_plan($userDir, getBody() ?: []));
        }
        if ($sub === 'dest' && $method === 'POST') {
            if (!lp_rate_limit('convert-dest', 20, 600)) {
                jsonOut(['error' => 'Demasiados lotes seguidos. Espera unos minutos.', 'code' => 'rate_limited'], 429);
            }
            jsonOut(lp_conv_dest($userDir, getBody() ?: []));
        }
        $b = $method === 'POST' ? (getBody() ?: []) : [];
        $jid = (string)($b['job'] ?? ($_GET['job'] ?? ''));
        if (!lp_conv_valid_id($jid)) {
            jsonOut(['error' => 'Trabajo no válido'], 400);
        }
        $jdir = lp_conv_dir($userDir, $jid);
        if (!is_dir($jdir)) {
            jsonOut(['error' => 'El trabajo ya no existe (caducó o se canceló).', 'code' => 'conv_gone'], 404);
        }
        if ($sub === 'cancel' && $method === 'POST') {
            lp_conv_cancel($userDir, $jid);
            jsonOut(['ok' => true]);
        }
        if ($sub === 'status' && $method === 'GET') {
            $job = lp_conv_load($userDir, $jid);
            if ($job === null) {
                jsonOut(['error' => 'El trabajo ya no existe', 'code' => 'conv_gone'], 404);
            }
            jsonOut(lp_conv_public($job, 1000));
        }
        if ($sub === 'tick' && $method === 'POST') {
            lp_with_lock($jdir, 'tick', function () use ($userDir, $jid, $jdir) {
                $job = lp_conv_load($userDir, $jid);
                if ($job === null) {
                    jsonOut(['error' => 'El trabajo ya no existe', 'code' => 'conv_gone'], 404);
                }
                $wait = 0;
                if (in_array($job['phase'], ['download', 'process', 'upload'], true)) {
                    $wait = lp_conv_tick($userDir, $job, $jdir);
                }
                jsonOut(lp_conv_public($job, $wait));
            });
        }
        jsonOut(['error' => 'Acción de conversión desconocida'], 404);
    }

    // ----- ZIP por tandas (trabajos reanudables; ver _zip.php) -----
    if ($action === 'zip-job') {
        $sub = $segments[2] ?? '';
        if ($sub === 'start' && $method === 'POST') {
            $body = getBody() ?: [];
            $flat = false;
            if (!empty($body['folderId'])) {
                $ids = [needDriveId($body['folderId'], false)];
                $flat = true;
            } else {
                $list = $body['ids'] ?? [];
                if (!is_array($list) || !count($list) || count($list) > 200) {
                    jsonOut(['error' => 'ids requeridos (máximo 200)'], 400);
                }
                $ids = [];
                foreach ($list as $v) {
                    $ids[] = needDriveId($v, false);
                }
            }
            $started = lp_zipjob_start($userDir, $ids, $flat);
            lp_zip_global_touch(basename($userDir), $started['id'], 'scan', 0, 0);
            jsonOut(lp_zipjob_public($started));
        }

        $bodyJ = $method === 'POST' ? (getBody() ?: []) : [];
        $jid = $method === 'POST' ? ($bodyJ['job'] ?? '') : ($_GET['job'] ?? '');
        if (!lp_zipjob_valid_id($jid)) {
            jsonOut(['error' => 'Trabajo no válido'], 400);
        }
        $jdir = lp_zipjob_dir($userDir, $jid);

        if ($sub === 'tick' && $method === 'POST') {
            lp_with_lock($userDir, 'zipjob-' . $jid, function () use ($userDir, $jid, $jdir) {
                $job = lp_zipjob_load($userDir, $jid);
                if ($job === null) {
                    jsonOut(['error' => 'El trabajo ya no existe (caducó o se canceló).', 'code' => 'zip_gone'], 404);
                }
                $wait = 0;
                if ($job['phase'] === 'scan' || $job['phase'] === 'download') {
                    $wait = lp_zipjob_tick($userDir, $job, $jdir);
                }
                lp_zip_global_touch(basename($userDir), $jid, (string)$job['phase'], (int)($job['stats']['bytesDone'] ?? 0), (int)($job['stats']['bytesTotal'] ?? 0));
                jsonOut(lp_zipjob_public($job, $wait));
            });
        }
        if ($sub === 'status' && $method === 'GET') {
            $job = lp_zipjob_load($userDir, $jid);
            if ($job === null) {
                jsonOut(['error' => 'El trabajo ya no existe.', 'code' => 'zip_gone'], 404);
            }
            jsonOut(lp_zipjob_public($job));
        }
        if ($sub === 'cancel' && $method === 'POST') {
            lp_with_lock($userDir, 'zipjob-' . $jid, function () use ($userDir, $jid, $jdir) {
                lp_rrmdir($jdir);
                lp_zip_global_remove(basename($userDir), $jid);
            });
            jsonOut(['ok' => true]);
        }
        // Cliente confirma descarga iniciada/terminada → borra el ZIP del servidor
        if ($sub === 'delivered' && $method === 'POST') {
            lp_with_lock($userDir, 'zipjob-' . $jid, function () use ($userDir, $jid, $jdir) {
                $job = lp_zipjob_load($userDir, $jid);
                if ($job !== null) {
                    $job['deliveredAt'] = time();
                    $job['phase'] = 'delivered';
                    lp_zipjob_save($jdir, $job);
                }
                lp_rrmdir($jdir);
                lp_zip_global_remove(basename($userDir), $jid);
            });
            jsonOut(['ok' => true]);
        }
        if ($sub === 'download' && $method === 'GET') {
            $job = lp_zipjob_load($userDir, $jid);
            if ($job === null) {
                jsonOut(['error' => 'El ZIP ya no está disponible (caduca a los 30 minutos o tras descargarse).', 'code' => 'zip_gone'], 404);
            }
            lp_zipjob_send($job, $jdir);
        }
    }

    // Mover archivos/carpetas de Drive a otra carpeta (addParents/removeParents)
    if ($action === 'move' && $method === 'POST') {
        $body = getBody() ?: [];
        $ids = $body['ids'] ?? [];
        $target = needDriveId($body['folderId'] ?? '', false);
        if (!is_array($ids) || !count($ids)) {
            jsonOut(['error' => 'ids requeridos'], 400);
        }
        if (count($ids) > 100) {
            jsonOut(['error' => 'Máximo 100 elementos'], 400);
        }
        $results = [];
        foreach ($ids as $rawId) {
            $fileId = needDriveId($rawId, false);
            if ($fileId === $target) {
                $results[] = ['id' => $fileId, 'ok' => false, 'error' => 'destino inválido'];
                continue;
            }
            list($gCode, $gRaw) = driveCall($userDir, 'GET', 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId) . '?fields=id,parents');
            if ($gCode >= 400) {
                $results[] = ['id' => $fileId, 'ok' => false, 'error' => 'no legible'];
                continue;
            }
            $meta = json_decode($gRaw, true) ?: [];
            $parents = $meta['parents'] ?? [];
            if (!is_array($parents) || !count($parents)) {
                $parents = ['root'];
            }
            $remove = implode(',', $parents);
            $url = 'https://www.googleapis.com/drive/v3/files/' . rawurlencode($fileId)
                . '?addParents=' . rawurlencode($target)
                . '&removeParents=' . rawurlencode($remove)
                . '&fields=id,parents';
            list($code, $raw) = driveCall($userDir, 'PATCH', $url, null);
            $results[] = ['id' => $fileId, 'ok' => $code < 400, 'code' => $code];
        }
        $cacheFile = userFile($userDir, 'foldersize');
        if (is_file($cacheFile)) {
            @unlink($cacheFile);
        }
        jsonOut(['ok' => true, 'results' => $results]);
    }
}
