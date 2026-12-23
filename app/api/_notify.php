<?php
/**
 * Avisos por correo de Organización › Inicio (planificador) cuando Launchpad NO está abierto.
 *
 * Funcionamiento:
 *  1. El navegador envía un «latido» (POST presence) mientras Launchpad está abierto y visible,
 *     junto con las claves de los avisos que ya ha mostrado dentro de la app (ack).
 *  2. El cron único (?path=cron/admin&secret=…, cada minuto) recorre los usuarios con
 *     planner.notify.email = true y calcula qué recordatorios de HOY deben avisarse ahora
 *     (misma lógica que js/planner-engine.js: día > semana > quincena > patrón).
 *  3. Se envía el correo solo si: el aviso no se mostró ya en la app (ack), no hay sesión activa
 *     reciente (latido < LP_PRESENCE_ACTIVE_SEC) y no se envió antes (estado en planner_mail.json).
 *  4. Cada intento queda registrado: sent / failed (con reintentos y espera) / skipped_ack.
 *     Un correo solo se marca «sent» si el servidor SMTP lo aceptó.
 *
 * El correo solo contiene la acción avisada (título, hora y antelación): nada más del planificador.
 */
if (defined('LP_NOTIFY_LOADED')) {
    return;
}
define('LP_NOTIFY_LOADED', true);

const LP_PRESENCE_ACTIVE_SEC = 150;   // latido más reciente que esto = «Launchpad abierto»
const LP_PLANNER_MAIL_TTL = 3 * 86400;
const LP_PLANNER_MAIL_MAX_ATTEMPTS = 3;
const LP_PLANNER_MAIL_RETRY_SEC = 240;
const LP_PLANNER_MAIL_GRACE_SEC = 300; // pasado el inicio del bloque ya no tiene sentido avisar

/* ------------------------------ presencia ------------------------------ */

/** Claves válidas de aviso del planificador: pl:YYYY-MM-DD:<idBloque>:<minutos> */
function lp_presence_clean_acks($list): array
{
    $out = [];
    if (!is_array($list)) {
        return $out;
    }
    foreach ($list as $k) {
        if (is_string($k) && preg_match('/^pl:\d{4}-\d{2}-\d{2}:[\w\-]{1,40}:\d{1,4}$/', $k)) {
            $out[$k] = true;
        }
        if (count($out) >= 200) {
            break;
        }
    }
    return array_keys($out);
}

function lp_presence_touch(string $userDir, array $acks): void
{
    $file = $userDir . '/presence.json';
    lp_with_lock($userDir, 'presence', function () use ($file, $acks) {
        $r = lp_read_json_file($file);
        $p = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
        $acked = (isset($p['acks']) && is_array($p['acks'])) ? $p['acks'] : [];
        $now = time();
        foreach ($acks as $k) {
            $acked[$k] = $now;
        }
        foreach ($acked as $k => $ts) {
            if (!is_int($ts) || $now - $ts > LP_PLANNER_MAIL_TTL) {
                unset($acked[$k]);
            }
        }
        lp_write_atomic($file, lp_json_encode(['lastSeen' => $now, 'acks' => $acked]));
    });
}

function lp_presence_load(string $userDir): array
{
    $r = lp_read_json_file($userDir . '/presence.json');
    $p = ($r['ok'] && is_array($r['data'])) ? $r['data'] : [];
    return [
        'lastSeen' => (int)($p['lastSeen'] ?? 0),
        'acks' => (isset($p['acks']) && is_array($p['acks'])) ? $p['acks'] : [],
    ];
}

/* ------------------- planificador: qué toca un día ------------------- */
/* Port de js/planner-engine.js (resolveDay). Mantener ambos en sincronía.  */

function lp_pl_days(string $s): int
{
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $s, new DateTimeZone('UTC'));
    return $d ? (int)floor($d->getTimestamp() / 86400) : 0;
}

function lp_pl_add_days(string $s, int $n): string
{
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $s, new DateTimeZone('UTC'));
    return $d ? $d->modify(($n >= 0 ? '+' : '') . $n . ' days')->format('Y-m-d') : $s;
}

function lp_pl_weekday(string $s): int
{
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $s, new DateTimeZone('UTC'));
    return $d ? (int)$d->format('N') : 1; // lunes = 1 … domingo = 7
}

function lp_pl_monday(string $s): string
{
    return lp_pl_add_days($s, 1 - lp_pl_weekday($s));
}

function lp_pl_mod(int $a, int $n): int
{
    return (($a % $n) + $n) % $n;
}

function lp_pl_anchor(array $p, string $today): string
{
    $a = isset($p['anchor']) && is_string($p['anchor']) && lp_planner_date($p['anchor']) !== null ? $p['anchor'] : $today;
    return lp_pl_monday($a);
}

function lp_pl_fortnight_offset(array $p, string $s, string $today): int
{
    return lp_pl_mod(lp_pl_days($s) - lp_pl_days(lp_pl_anchor($p, $today)), 14);
}

function lp_pl_exception_key(array $p, string $scope, string $s, string $today): string
{
    if ($scope === 'day') {
        return $s;
    }
    if ($scope === 'week') {
        return lp_pl_monday($s);
    }
    return lp_pl_add_days($s, -lp_pl_fortnight_offset($p, $s, $today));
}

/** @return array lista de bloques (arrays) que toca ese día */
function lp_pl_resolve_day(array $p, string $s, string $today): array
{
    $exceptions = (isset($p['exceptions']) && is_array($p['exceptions'])) ? $p['exceptions'] : [];
    foreach (['day', 'week', 'fortnight'] as $scope) {
        $key = lp_pl_exception_key($p, $scope, $s, $today);
        $found = null;
        foreach ($exceptions as $e) {
            if (is_array($e) && ($e['scope'] ?? '') === $scope && ($e['key'] ?? '') === $key) {
                $found = $e;
                break;
            }
        }
        if ($found === null) {
            continue;
        }
        $wd = (isset($found['weekdays']) && is_array($found['weekdays'])) ? $found['weekdays'] : [];
        if ($scope !== 'day' && $wd && !in_array(lp_pl_weekday($s), array_map('intval', $wd), true)) {
            continue;
        }
        if (!empty($found['off'])) {
            return [];
        }
        return (isset($found['blocks']) && is_array($found['blocks'])) ? $found['blocks'] : [];
    }
    $base = (isset($p['base']) && is_array($p['base'])) ? $p['base'] : [];
    $mode = (($base['mode'] ?? '') === 'fortnight') ? 'fortnight' : 'week';
    $map = (isset($base[$mode]) && is_array($base[$mode])) ? $base[$mode] : [];
    $k = ($mode === 'week') ? (string)lp_pl_weekday($s) : (string)lp_pl_fortnight_offset($p, $s, $today);
    $list = $map[$k] ?? ($map[(int)$k] ?? []);
    return is_array($list) ? $list : [];
}

function lp_pl_hhmm_to_min(string $t): int
{
    if (!preg_match('/^(\d{1,2}):(\d{2})$/', $t, $m)) {
        return 0;
    }
    return min(1439, (int)$m[1] * 60 + (int)$m[2]);
}

/**
 * Recordatorios de $day cuyo momento de aviso ya llegó y aún no ha pasado el inicio (+ margen).
 * @return array [{key, block, offset, startTs, fireTs}]
 */
function lp_pl_due_reminders(array $planner, DateTimeZone $tz, int $now): array
{
    $nowLocal = (new DateTimeImmutable('@' . $now))->setTimezone($tz);
    $day = $nowLocal->format('Y-m-d');
    $out = [];
    foreach (lp_pl_resolve_day($planner, $day, $day) as $b) {
        if (!is_array($b) || !isset($b['start']) || !is_string($b['start'])) {
            continue;
        }
        $rem = (isset($b['remind']) && is_array($b['remind'])) ? $b['remind'] : [];
        $startMin = lp_pl_hhmm_to_min($b['start']);
        $startDt = DateTimeImmutable::createFromFormat('!Y-m-d H:i', $day . ' ' . sprintf('%02d:%02d', intdiv($startMin, 60), $startMin % 60), $tz);
        if (!$startDt) {
            continue;
        }
        $startTs = $startDt->getTimestamp();
        foreach ($rem as $off) {
            if (!is_numeric($off)) {
                continue;
            }
            $off = (int)$off;
            if ($off < 0 || $off > 1440 || $startMin - $off < 0) {
                continue; // como en el cliente: los avisos no cruzan la medianoche
            }
            $fireTs = $startTs - $off * 60;
            if ($now < $fireTs || $now > $startTs + LP_PLANNER_MAIL_GRACE_SEC) {
                continue;
            }
            $id = (string)($b['id'] ?? '');
            if ($id === '') {
                continue;
            }
            $out[] = [
                'key' => 'pl:' . $day . ':' . $id . ':' . $off,
                'block' => $b,
                'offset' => $off,
                'startTs' => $startTs,
                'fireTs' => $fireTs,
                'day' => $day,
            ];
        }
    }
    return $out;
}

/* ------------------------------- correo ------------------------------- */

function lp_pl_mail_content(array $r, DateTimeZone $tz): array
{
    $b = $r['block'];
    $title = trim((string)preg_replace('/[\r\n]+/', ' ', lp_clean_text($b['title'] ?? '', 120)));
    if ($title === '') {
        $title = (($b['type'] ?? '') === 'break') ? 'Descanso' : 'Acción sin título';
    }
    $start = (new DateTimeImmutable('@' . $r['startTs']))->setTimezone($tz);
    $startTxt = $start->format('H:i');
    $dateTxt = $start->format('d/m/Y');
    $range = $startTxt;
    if (($b['type'] ?? '') === 'break') {
        $range .= ' · ' . max(1, (int)($b['minutes'] ?? 15)) . ' min';
    } elseif (!empty($b['end']) && is_string($b['end'])) {
        $range .= '–' . $b['end'];
    }
    $when = ($r['offset'] === 0) ? 'Empieza ahora' : 'Empieza en ' . $r['offset'] . ' min';
    $subject = 'Launchpad · ' . $title . ' — ' . ($r['offset'] === 0 ? 'ahora' : 'en ' . $r['offset'] . ' min');
    $text = "Hola,\n\nAviso de tu planificador de Launchpad.\n\n"
        . "Acción: {$title}\n"
        . "{$when} · {$range} ({$dateTxt}, " . $tz->getName() . ")\n\n"
        . "Recibes este correo porque tienes activado el aviso por correo en Organización y Launchpad no estaba abierto. "
        . "Puedes desactivarlo en Organización › Inicio.\n\n— Launchpad\n";
    $e = function ($s) {
        return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    };
    $html = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Launchpad</title></head>'
        . '<body style="margin:0;padding:0;background:#0f1115;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#e8eaed;">'
        . '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0f1115;padding:32px 16px;"><tr><td align="center">'
        . '<table role="presentation" width="100%" style="max-width:480px;background:#1a1d24;border:1px solid #2a2f3a;border-radius:16px;overflow:hidden;">'
        . '<tr><td style="padding:20px 24px;border-bottom:1px solid #2a2f3a;">'
        . '<div style="font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#8b93a7;font-weight:600;">Launchpad</div>'
        . '<div style="margin-top:6px;font-size:20px;font-weight:700;color:#f3f4f6;">Aviso del planificador</div></td></tr>'
        . '<tr><td style="padding:28px 24px;">'
        . '<table role="presentation" width="100%" style="background:#12151b;border:1px solid #2a2f3a;border-radius:12px;"><tr><td style="padding:16px 18px;">'
        . '<div style="font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Acción</div>'
        . '<div style="font-size:17px;font-weight:600;color:#f3f4f6;margin-bottom:14px;">' . $e($title) . '</div>'
        . '<div style="font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">' . $e($when) . '</div>'
        . '<div style="font-size:17px;font-weight:600;color:#8b9cff;">' . $e($range) . ' · ' . $e($dateTxt) . '</div>'
        . '</td></tr></table>'
        . '<p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#8b93a7;">Recibes este correo porque tienes activado el aviso por correo en Organización y Launchpad no estaba abierto. Puedes desactivarlo en Organización › Inicio.</p>'
        . '</td></tr><tr><td style="padding:16px 24px;border-top:1px solid #2a2f3a;font-size:12px;color:#6b7280;">— Launchpad</td></tr></table>'
        . '</td></tr></table></body></html>';
    return [$subject, $text, $html];
}

/* -------------------------------- cron -------------------------------- */

/** Pensado para el cron único que se ejecuta cada minuto: un fallo aquí no debe romper el resto del cron. */
function lp_cron_planner_emails_safe(bool $debug = false): array
{
    try {
        return lp_cron_planner_emails($debug);
    } catch (\Throwable $e) {
        error_log('[launchpad planner-mail] ' . $e->getMessage());
        return ['ok' => false, 'error' => 'excepción en avisos del planificador (ver log del servidor)'];
    }
}

function lp_cron_planner_emails(bool $debug = false): array
{
    $usersDir = lp_users_dir();
    $res = ['sent' => 0, 'failed' => 0, 'skipped_ack' => 0, 'skipped_active' => 0, 'retry_wait' => 0, 'already' => 0, 'users_scanned' => 0, 'details' => []];
    if (!is_dir($usersDir)) {
        $res['hint'] = 'No existe el directorio de usuarios';
        return $res;
    }
    $now = time();
    foreach (scandir($usersDir) ?: [] as $sub) {
        if ($sub === '.' || $sub === '..' || !is_dir($usersDir . '/' . $sub)) {
            continue;
        }
        $userDir = $usersDir . '/' . $sub;
        $pr = lp_read_json_file($userDir . '/planner.json');
        if (!$pr['ok'] || !is_array($pr['data'])) {
            continue;
        }
        $planner = $pr['data'];
        if (empty($planner['notify']['email'])) {
            continue; // preferencia del usuario: sin aviso por correo
        }
        $res['users_scanned']++;
        $prof = lp_read_json_file($userDir . '/profile.json');
        $email = ($prof['ok'] && is_array($prof['data'])) ? strtolower((string)($prof['data']['email'] ?? '')) : '';
        if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            if ($debug) {
                $res['details'][] = ['user' => $sub, 'reason' => 'sin email en profile.json'];
            }
            continue;
        }
        $cr = lp_read_json_file($userDir . '/config.json');
        $config = ($cr['ok'] && is_array($cr['data'])) ? $cr['data'] : [];
        try {
            $tz = new DateTimeZone(lp_user_timezone($config, null));
        } catch (\Exception $e) {
            $tz = new DateTimeZone('UTC');
        }
        $due = lp_pl_due_reminders($planner, $tz, $now);
        if (!$due) {
            continue;
        }
        lp_with_lock($userDir, 'plannermail', function () use ($userDir, $due, $email, $tz, $now, $debug, &$res, $sub) {
            $presence = lp_presence_load($userDir);
            $active = ($now - $presence['lastSeen']) < LP_PRESENCE_ACTIVE_SEC;
            $stFile = $userDir . '/planner_mail.json';
            $sr = lp_read_json_file($stFile);
            $state = ($sr['ok'] && is_array($sr['data'])) ? $sr['data'] : [];
            foreach ($state as $k => $v) {
                if (!is_array($v) || $now - (int)($v['t'] ?? 0) > LP_PLANNER_MAIL_TTL) {
                    unset($state[$k]);
                }
            }
            $dirty = false;
            foreach ($due as $r) {
                $k = $r['key'];
                $st = (isset($state[$k]) && is_array($state[$k])) ? $state[$k] : null;
                if ($st && in_array($st['status'] ?? '', ['sent', 'skipped_ack'], true)) {
                    $res['already']++;
                    continue;
                }
                if (isset($presence['acks'][$k])) {
                    $state[$k] = ['status' => 'skipped_ack', 't' => $now];
                    $dirty = true;
                    $res['skipped_ack']++;
                    continue;
                }
                if ($active) {
                    $res['skipped_active']++; // se reevalúa en el siguiente ciclo del cron
                    continue;
                }
                $attempts = (int)($st['attempts'] ?? 0);
                if ($st && ($st['status'] ?? '') === 'failed') {
                    if ($attempts >= LP_PLANNER_MAIL_MAX_ATTEMPTS) {
                        $res['already']++;
                        continue;
                    }
                    if ($now - (int)($st['t'] ?? 0) < LP_PLANNER_MAIL_RETRY_SEC) {
                        $res['retry_wait']++;
                        continue;
                    }
                }
                // Marca el intento ANTES de enviar: si el proceso muere a mitad, no se reenvía en bucle
                $state[$k] = ['status' => 'failed', 'attempts' => $attempts + 1, 't' => $now, 'error' => 'intento en curso'];
                lp_write_atomic($stFile, lp_json_encode($state));
                list($subject, $text, $html) = lp_pl_mail_content($r, $tz);
                if (lp_send_mail($email, $subject, $text, $html)) {
                    $state[$k] = ['status' => 'sent', 'attempts' => $attempts + 1, 't' => $now, 'sentAt' => $now];
                    $res['sent']++;
                } else {
                    $state[$k] = ['status' => 'failed', 'attempts' => $attempts + 1, 't' => $now, 'error' => substr(lp_mail_last_error(), 0, 200)];
                    $res['failed']++;
                    if ($debug) {
                        $res['details'][] = ['user' => $sub, 'key' => $k, 'error' => lp_mail_last_error()];
                    }
                }
                $dirty = true;
                lp_write_atomic($stFile, lp_json_encode($state));
            }
            if ($dirty) {
                lp_write_atomic($stFile, lp_json_encode($state));
            }
        });
    }
    if (!$debug) {
        unset($res['details']);
    }
    return $res;
}
