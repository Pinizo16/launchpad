<?php
/**
 * Envío de correo (PHPMailer). No imprime nada.
 */
if (defined('LP_MAIL_LOADED')) {
    return;
}
define('LP_MAIL_LOADED', true);

// Preferir private/phpmailer/; fallback app/api/lib/PHPMailer/
$__lp_pm_dirs = [];
if (function_exists('lp_private_dir')) {
    $__pd = lp_private_dir();
    if ($__pd) {
        $__lp_pm_dirs[] = $__pd . '/phpmailer';
        $__lp_pm_dirs[] = $__pd . '/PHPMailer';
        $__lp_pm_dirs[] = $__pd . '/phpmailer/src';
    }
}
$__lp_pm_dirs[] = __DIR__ . '/lib/PHPMailer';
$__lp_pm_loaded = false;
foreach ($__lp_pm_dirs as $__d) {
    if (is_file($__d . '/PHPMailer.php') && is_file($__d . '/SMTP.php') && is_file($__d . '/Exception.php')) {
        require_once $__d . '/Exception.php';
        require_once $__d . '/PHPMailer.php';
        require_once $__d . '/SMTP.php';
        $__lp_pm_loaded = true;
        break;
    }
    if (is_file($__d . '/PHPMailer/PHPMailer.php')) {
        require_once $__d . '/PHPMailer/Exception.php';
        require_once $__d . '/PHPMailer/PHPMailer.php';
        require_once $__d . '/PHPMailer/SMTP.php';
        $__lp_pm_loaded = true;
        break;
    }
}
if (!$__lp_pm_loaded) {
    // No tumbar toda la API si falta PHPMailer: el correo fallará al usarse
    error_log('[launchpad] PHPMailer no encontrado en private/phpmailer ni en app/api/lib/PHPMailer');
}
unset($__lp_pm_dirs, $__lp_pm_loaded, $__d, $__pd);

function lp_mail_config(): array
{
    $c = lp_config();
    $s = lp_secrets();
    return [
        'host' => (string)($c['smtp_host'] ?? $s['smtp_host'] ?? 'smtp.hostinger.com'),
        'port' => (int)($c['smtp_port'] ?? $s['smtp_port'] ?? 465),
        'user' => (string)($c['smtp_user'] ?? $s['smtp_user'] ?? 'no-reply@losllanosrestaurante.com'),
        'pass' => (string)($s['smtp_password'] ?? ''),
        'from' => (string)($c['smtp_from'] ?? $s['smtp_from'] ?? 'no-reply@losllanosrestaurante.com'),
        'from_name' => (string)($c['smtp_from_name'] ?? $s['smtp_from_name'] ?? 'Launchpad'),
        'secure' => (string)($c['smtp_secure'] ?? $s['smtp_secure'] ?? 'ssl'),
    ];
}

function lp_mail_last_error(?string $set = null): string
{
    static $err = '';
    if ($set !== null) {
        $err = $set;
    }
    return $err;
}

function lp_send_mail(string $to, string $subject, string $body, string $html = ''): bool
{
    lp_mail_last_error('');
    if (!class_exists('\\PHPMailer\\PHPMailer\\PHPMailer')) {
        lp_mail_last_error('PHPMailer no cargado');
        return false;
    }
    $cfg = lp_mail_config();
    if ($cfg['pass'] === '') {
        lp_mail_last_error('smtp_password vacío en private/secrets.php');
        return false;
    }
    if ($to === '' || !filter_var($to, FILTER_VALIDATE_EMAIL)) {
        lp_mail_last_error('destinatario inválido: ' . $to);
        return false;
    }
    $mail = new \PHPMailer\PHPMailer\PHPMailer(true);
    try {
        $mail->isSMTP();
        $mail->Host = $cfg['host'];
        $mail->SMTPAuth = true;
        $mail->Username = $cfg['user'];
        $mail->Password = $cfg['pass'];
        $mail->Port = $cfg['port'] > 0 ? $cfg['port'] : 465;
        if (strtolower($cfg['secure']) === 'tls') {
            $mail->SMTPSecure = \PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_STARTTLS;
        } else {
            $mail->SMTPSecure = \PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_SMTPS;
        }
        $mail->Timeout = 20;
        $mail->CharSet = 'UTF-8';
        $mail->setFrom($cfg['from'], $cfg['from_name']);
        $mail->addAddress($to);
        $mail->Subject = $subject;
        if ($html !== '') {
            $mail->isHTML(true);
            $mail->Body = $html;
            $mail->AltBody = $body;
        } else {
            $mail->Body = $body;
        }
        $mail->send();
        return true;
    } catch (\Throwable $e) {
        $msg = $e->getMessage();
        lp_mail_last_error($msg);
        error_log('[launchpad mail] ' . $msg);
        return false;
    }
}

function lp_mail_alarm_html(string $label, string $when): string
{
    $label = htmlspecialchars($label, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $when = htmlspecialchars($when, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    return '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        . '<title>Launchpad</title></head>'
        . '<body style="margin:0;padding:0;background:#0f1115;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#e8eaed;">'
        . '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0f1115;padding:32px 16px;">'
        . '<tr><td align="center">'
        . '<table role="presentation" width="100%" style="max-width:480px;background:#1a1d24;border:1px solid #2a2f3a;border-radius:16px;overflow:hidden;">'
        . '<tr><td style="padding:20px 24px;border-bottom:1px solid #2a2f3a;">'
        . '<div style="font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#8b93a7;font-weight:600;">Launchpad</div>'
        . '<div style="margin-top:6px;font-size:20px;font-weight:700;color:#f3f4f6;">Aviso de alarma</div>'
        . '</td></tr>'
        . '<tr><td style="padding:28px 24px;">'
        . '<p style="margin:0 0 18px;font-size:15px;line-height:1.5;color:#c5cad3;">Tienes una alarma programada.</p>'
        . '<table role="presentation" width="100%" style="background:#12151b;border:1px solid #2a2f3a;border-radius:12px;">'
        . '<tr><td style="padding:16px 18px;">'
        . '<div style="font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Título</div>'
        . '<div style="font-size:17px;font-weight:600;color:#f3f4f6;margin-bottom:14px;">' . $label . '</div>'
        . '<div style="font-size:12px;color:#8b93a7;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Fecha y hora</div>'
        . '<div style="font-size:17px;font-weight:600;color:#8b9cff;">' . $when . '</div>'
        . '</td></tr></table>'
        . '<p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#8b93a7;">Este correo es solo un aviso previo. El sonido en el navegador suena solo si Launchpad está abierto.</p>'
        . '</td></tr>'
        . '<tr><td style="padding:16px 24px;border-top:1px solid #2a2f3a;font-size:12px;color:#6b7280;">— Launchpad</td></tr>'
        . '</table>'
        . '</td></tr></table></body></html>';
}

function lp_cron_alarm_emails(bool $debug = false): array
{
    $sent = 0;
    $skipped = 0;
    $failed = 0;
    $details = [];
    $reasons = [
        'no_config' => 0,
        'no_alarms' => 0,
        'no_profile_email' => 0,
        'disabled' => 0,
        'no_email_flag' => 0,
        'not_oneshot' => 0,
        'already_sent' => 0,
        'bad_time' => 0,
        'outside_window' => 0,
        'smtp_fail' => 0,
        'sent' => 0,
    ];
    $usersDir = lp_users_dir();
    if (!is_dir($usersDir)) {
        return [
            'sent' => 0,
            'skipped' => 0,
            'failed' => 0,
            'users_dir' => $usersDir,
            'users_dir_ok' => false,
            'reasons' => $reasons,
            'hint' => 'No existe el directorio de usuarios',
        ];
    }
    $now = time();
    $userCount = 0;
    $alarmSamples = [];
    foreach (scandir($usersDir) ?: [] as $sub) {
        if ($sub === '.' || $sub === '..' || !is_dir($usersDir . '/' . $sub)) {
            continue;
        }
        $userCount++;
        $userDir = $usersDir . '/' . $sub;
        $cfgFile = $userDir . '/config.json';
        $profFile = $userDir . '/profile.json';
        $r = lp_read_json_file($cfgFile);
        if (!$r['ok'] || !is_array($r['data'])) {
            $reasons['no_config']++;
            if ($debug) {
                $details[] = ['user' => $sub, 'reason' => 'no config.json'];
            }
            continue;
        }
        $config = $r['data'];
        $alarms = isset($config['alarms']) && is_array($config['alarms']) ? $config['alarms'] : [];
        if (!$alarms) {
            $reasons['no_alarms']++;
            if ($debug) {
                $details[] = ['user' => $sub, 'reason' => 'sin alarmas en config'];
            }
            continue;
        }
        $pr = lp_read_json_file($profFile);
        $email = '';
        if ($pr['ok'] && is_array($pr['data'])) {
            $email = strtolower((string)($pr['data']['email'] ?? ''));
        }
        if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $reasons['no_profile_email']++;
            if ($debug) {
                $details[] = ['user' => $sub, 'reason' => 'sin email en profile', 'alarms' => count($alarms)];
            }
            continue;
        }
        $changed = false;
        foreach ($alarms as $i => $a) {
            if (!is_array($a)) {
                continue;
            }
            $id = (string)($a['id'] ?? $i);
            $label = trim((string)($a['label'] ?? ''));
            if ($label === '') {
                $label = 'Alarma';
            }
            $sample = [
                'id' => $id,
                'time' => $a['time'] ?? '',
                'date' => $a['date'] ?? '',
                'days' => $a['days'] ?? null,
                'enabled' => !empty($a['enabled']),
                'emailRemind' => !empty($a['emailRemind']),
                'emailHoursBefore' => isset($a['emailHoursBefore']) ? (int)$a['emailHoursBefore'] : null,
                'emailSentAt' => isset($a['emailSentAt']) ? (int)$a['emailSentAt'] : 0,
            ];
            if (count($alarmSamples) < 5) {
                $alarmSamples[] = $sample;
            }
            if (empty($a['enabled'])) {
                $reasons['disabled']++;
                continue;
            }
            if (empty($a['emailRemind'])) {
                $reasons['no_email_flag']++;
                continue;
            }
            $oneShot = (!empty($a['date']) || empty($a['days']) || (is_array($a['days']) && count($a['days']) === 0));
            if (!$oneShot) {
                $reasons['not_oneshot']++;
                continue;
            }
            if (!empty($a['emailSentAt'])) {
                $skipped++;
                $reasons['already_sent']++;
                continue;
            }
            $hours = isset($a['emailHoursBefore']) ? (int)$a['emailHoursBefore'] : 0;
            if ($hours <= 0) {
                $hours = 3;
            }
            $at = lp_alarm_occurrence_ts($a, $config);
            if ($at === null) {
                $reasons['bad_time']++;
                continue;
            }
            $windowStart = $at - ($hours * 3600);
            $windowEnd = $at + 600;
            if ($now < $windowStart || $now > $windowEnd) {
                $reasons['outside_window']++;
                if ($debug) {
                    $details[] = [
                        'user' => $sub,
                        'alarm' => $id,
                        'label' => $label,
                        'reason' => 'fuera de ventana',
                        'now' => date('c', $now),
                        'window_start' => date('c', $windowStart),
                        'alarm_at' => date('c', $at),
                        'hours_before' => $hours,
                    ];
                }
                continue;
            }
            $tzName = lp_user_timezone($config, $a);
            try {
                $tz = new DateTimeZone($tzName);
                $when = (new DateTimeImmutable('@' . $at))->setTimezone($tz)->format('d/m/Y H:i') . ' (' . $tzName . ')';
            } catch (\Exception $e) {
                $when = date('d/m/Y H:i', $at) . ' UTC';
            }
            $subject = 'Launchpad · Aviso: ' . $label;
            $body = "Hola,\n\nTienes una alarma programada en Launchpad.\n\n"
                . "Título: {$label}\n"
                . "Fecha y hora: {$when}\n\n"
                . "Este correo es solo un aviso previo. El sonido en el navegador suena solo si Launchpad está abierto.\n\n"
                . "— Launchpad\n";
            $html = lp_mail_alarm_html($label, $when);
            if (lp_send_mail($email, $subject, $body, $html)) {
                $alarms[$i]['emailSentAt'] = $now;
                $changed = true;
                $sent++;
                $reasons['sent']++;
            } else {
                $failed++;
                $reasons['smtp_fail']++;
                if ($debug) {
                    $details[] = ['user' => $sub, 'alarm' => $id, 'reason' => 'fallo SMTP', 'error' => lp_mail_last_error()];
                }
            }
        }
        if ($changed) {
            $config['alarms'] = lp_clean_alarms($alarms);
            lp_write_atomic($cfgFile, lp_json_encode($config));
        }
    }
    $mc = lp_mail_config();
    $priv = lp_private_dir();
    $hint = '';
    if ($reasons['no_alarms'] && !$reasons['sent']) {
        $hint = 'No hay alarmas en config.json del usuario';
    } elseif ($reasons['no_email_flag'] && !$reasons['sent']) {
        $hint = 'Hay alarmas pero ninguna con emailRemind=true en el servidor';
    } elseif ($reasons['outside_window'] && !$reasons['sent']) {
        $hint = 'Hay avisos por correo pero ahora está fuera de la ventana de envío';
    } elseif ($reasons['no_profile_email']) {
        $hint = 'El profile.json no tiene email';
    } elseif ($reasons['smtp_fail']) {
        $hint = 'Fallo SMTP: ' . lp_mail_last_error();
    } elseif (!$mc['pass']) {
        $hint = 'smtp_password vacío en private/secrets.php';
    }
    $out = [
        'sent' => $sent,
        'skipped' => $skipped,
        'failed' => $failed,
        'users_scanned' => $userCount,
        'users_dir_ok' => true,
        'users_dir' => $usersDir,
        'server_time' => date('c', $now),
        'timezone' => date_default_timezone_get(),
        'app_timezone' => function_exists('lp_app_timezone') ? lp_app_timezone() : 'Europe/Madrid',
        'reasons' => $reasons,
        'hint' => $hint,
        'mail' => [
            'host' => $mc['host'],
            'port' => $mc['port'],
            'user' => $mc['user'],
            'from' => $mc['from'],
            'secure' => $mc['secure'],
            'password_set' => $mc['pass'] !== '',
            'private_dir' => $priv !== null ? $priv : null,
            'secrets_loaded' => $priv !== null && is_file($priv . '/secrets.php'),
        ],
        'alarm_samples' => $alarmSamples,
    ];
    if ($debug) {
        $out['details'] = $details;
        $out['last_error'] = lp_mail_last_error();
    }
    return $out;
}


/** Zona por defecto del servidor/app (fallback). */
function lp_app_timezone(): string
{
    $c = lp_config();
    $tz = (string)($c['timezone'] ?? 'Europe/Madrid');
    try {
        new DateTimeZone($tz);
        return $tz;
    } catch (\Exception $e) {
        return 'Europe/Madrid';
    }
}

/** Zona del usuario: alarm.tz → clockPrefs.timezone → app. */
function lp_user_timezone(?array $config = null, ?array $alarm = null): string
{
    $candidates = [];
    if (is_array($alarm) && !empty($alarm['tz']) && is_string($alarm['tz'])) {
        $candidates[] = $alarm['tz'];
    }
    if (is_array($config) && isset($config['clockPrefs']) && is_array($config['clockPrefs'])) {
        $ptz = $config['clockPrefs']['timezone'] ?? '';
        if (is_string($ptz) && $ptz !== '') {
            $candidates[] = $ptz;
        }
    }
    $candidates[] = lp_app_timezone();
    foreach ($candidates as $name) {
        try {
            new DateTimeZone($name);
            return $name;
        } catch (\Exception $e) {
            // siguiente
        }
    }
    return 'UTC';
}

/** Timestamp Unix del próximo disparo en la zona del usuario/alarma. */
function lp_alarm_occurrence_ts(array $a, ?array $config = null): ?int
{
    $time = $a['time'] ?? '';
    if (!is_string($time) || !preg_match('/^([01]?\d|2[0-3]):([0-5]\d)$/', $time, $m)) {
        return null;
    }
    $hh = (int)$m[1];
    $mm = (int)$m[2];
    try {
        $tz = new DateTimeZone(lp_user_timezone($config, $a));
    } catch (\Exception $e) {
        $tz = new DateTimeZone('UTC');
    }
    $now = new DateTimeImmutable('now', $tz);

    if (!empty($a['date']) && is_string($a['date']) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $a['date'], $d)) {
        $dt = DateTimeImmutable::createFromFormat(
            '!Y-m-d H:i',
            sprintf('%04d-%02d-%02d %02d:%02d', (int)$d[1], (int)$d[2], (int)$d[3], $hh, $mm),
            $tz
        );
        return $dt ? $dt->getTimestamp() : null;
    }

    $today = $now->setTime($hh, $mm, 0);
    if ($today->getTimestamp() > $now->getTimestamp()) {
        return $today->getTimestamp();
    }
    return $today->modify('+1 day')->getTimestamp();
}
