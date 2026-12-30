# Lógica del lanzador sin interfaz (compatible con Windows PowerShell 5.1).

function Read-DotEnv([string]$Path) {
    $v = @{}
    if (-not (Test-Path -LiteralPath $Path)) { return $v }
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -notmatch '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') { continue }
        $k = $Matches[1]; $x = $Matches[2].Trim()
        if ($x -match '^"([^"]*)"' -or $x -match "^'([^']*)'") { $x = $Matches[1] }
        else { $x = ($x -replace '\s+#.*$', '').Trim() }
        $v[$k] = $x
    }
    return $v
}

# Dirección de la app: el host de Google, para que la cookie de sesión sea siempre la misma.
function Get-LaunchInfo($envs) {
    $port = 8080
    if ($envs['LP_BIND_ADDR'] -match ':(\d+)$') { $port = [int]$Matches[1] }
    $origin = "http://localhost:$port"
    $uri = $null
    if ($envs['GOOGLE_REDIRECT_URI'] -and [Uri]::TryCreate($envs['GOOGLE_REDIRECT_URI'], 'Absolute', [ref]$uri)) {
        if (@('localhost', '127.0.0.1') -contains $uri.Host) { $origin = $uri.GetLeftPart('Authority') }
    }
    return @{ Port = $port; Url = "$origin/app/"; Api = "http://127.0.0.1:$port/app/api"; Secret = $envs['LP_CRON_SECRET'] }
}

# Últimas líneas de un registro que otro proceso está escribiendo, sin códigos de color.
function Read-LogTail([string]$Path, [int]$Bytes = 48000) {
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
    try {
        if ($fs.Length -gt $Bytes) { [void]$fs.Seek(-$Bytes, 'End') }
        $text = (New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)).ReadToEnd()
    } finally { $fs.Dispose() }
    return ($text -replace "\x1b\[[0-9;]*[A-Za-z]", '') -replace "`r(?!`n)", "`n"
}

# Avance real de Cargo: "Building [===>  ] 23/310: serde, syn"
function Get-BuildProgress([string]$Log) {
    $m = [regex]::Matches($Log, 'Building \[[^\]]*\]\s+(\d+)/(\d+)(?::[ \t]*([^\r\n]*))?')
    if ($m.Count -eq 0) { return $null }
    $g = $m[$m.Count - 1].Groups
    return @{ Done = [int]$g[1].Value; Total = [int]$g[2].Value; Crate = ($g[3].Value -split ',')[0].Trim() }
}

function Write-PageState([string]$Dir, $State) {
    $State['at'] = [long]([DateTime]::UtcNow - [DateTime]'1970-01-01').TotalMilliseconds
    $js = 'window.LP(' + ($State | ConvertTo-Json -Compress) + ');'
    try { [IO.File]::WriteAllText((Join-Path $Dir 'estado.js'), $js, (New-Object Text.UTF8Encoding($false))) } catch { }
}

# Convierte la respuesta JSON del servidor en texto sangrado y legible.
function Format-Report($Value, [string]$Indent = '') {
    $pairs = @()
    if ($Value -is [Collections.IDictionary]) { foreach ($k in $Value.Keys) { $pairs += , @([string]$k, $Value[$k]) } }
    elseif ($Value -is [Management.Automation.PSCustomObject]) { foreach ($p in $Value.PSObject.Properties) { $pairs += , @($p.Name, $p.Value) } }
    elseif ($Value -is [Collections.IList]) { $i = 0; foreach ($x in $Value) { $i++; $pairs += , @("$i", $x) } }
    else { return "$Indent$Value" }
    foreach ($pair in $pairs) {
        $k = $pair[0]; $v = $pair[1]
        if ($v -is [Collections.IDictionary] -or $v -is [Management.Automation.PSCustomObject] -or $v -is [Collections.IList]) {
            if (@(Format-Report $v).Count -eq 0) { "$Indent${k}: -" } else { "$Indent${k}:"; Format-Report $v "$Indent    " }
        } elseif ($null -eq $v -or "$v" -eq '') { "$Indent${k}: -" }
        else { "$Indent${k}: " + ("$v" -replace "`r?`n", "`n$Indent    ") }
    }
}

# Resumen de las recomendaciones de IA que va delante del informe completo.
function Get-AiSummary($Report, $L) {
    $ai = $Report.ai_recommendations
    if (-not $ai) { return }
    if ($ai.busy) { $L.iaocupada; return }
    if ($ai.error) { ($L.iafallo -f $ai.error); return }
    ($L.iaresumen -f [int]$ai.ran, [int]$ai.saved, [int]$ai.skipped, [int]$ai.failed)
    foreach ($d in @($ai.details)) {
        if ($d.error) { ($L.iafallo -f $d.error) }
        foreach ($s in @($d.suggestions)) { if ($s) { "  - [$($s.kind)] $($s.title): $($s.detail)" } }
    }
    foreach ($r in @($ai.skipped_reasons)) { if ($r) { "  ($($r.reason))" } }
    if ([int]$ai.saved -gt 0) { $L.iarevisar }
    elseif ([int]$ai.ran -eq 0) { $L.iaactivar }
}

# Qué está configurado en .env (nunca se muestran los valores).
function Get-ConfigReport($envs, $L) {
    $groups = [ordered]@{
        $L.c_db = @('DATABASE_URL'); $L.c_login = @('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'LP_TOKEN_KEY')
        $L.c_secret = @('LP_CRON_SECRET'); $L.c_ia = @('LP_OPENROUTER_KEY'); $L.c_correo = @('LP_SMTP_USER', 'LP_SMTP_PASSWORD', 'LP_SMTP_FROM')
    }
    foreach ($g in $groups.Keys) {
        $missing = @($groups[$g] | Where-Object { -not $envs[$_] })
        if ($missing.Count) { "$g`: $($L.falta) $($missing -join ', ')" } else { "$g`: OK" }
    }
}

# Añade LP_CRON_SECRET aleatorio a .env (sustituye una línea vacía si la hay).
function Add-CronSecret([string]$Path) {
    $bytes = New-Object byte[] 24
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose()
    $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $text = [IO.File]::ReadAllText($Path)
    $line = '(?m)^[ \t]*(?:export[ \t]+)?LP_CRON_SECRET[ \t]*=[^\r\n]*'
    if ($text -match $line) { $text = [regex]::Replace($text, $line, "LP_CRON_SECRET=$secret") }
    else { $text = $text.TrimEnd() + [Environment]::NewLine + "LP_CRON_SECRET=$secret" + [Environment]::NewLine }
    [IO.File]::WriteAllText($Path, $text, (New-Object Text.UTF8Encoding($false)))
}

# Huella de las fuentes web: cambia al guardar, crear o borrar un archivo.
function Get-SourceStamp([string]$Root) {
    $files = @(Get-ChildItem -LiteralPath (Join-Path $Root 'src') -Recurse -File -ErrorAction SilentlyContinue)
    $files += @(Get-Item -Path (Join-Path $Root 'astro.config.mjs'), (Join-Path $Root 'tsconfig.json'), (Join-Path $Root 'package.json') -ErrorAction SilentlyContinue)
    $sum = [long]0; foreach ($f in $files) { $sum += $f.LastWriteTimeUtc.Ticks % 1000000000000 }
    return "$($files.Count):$sum"
}

$script:TXT = @{
    es = @{ compilando='Compilando'; arrancando='Arrancando el servidor'; marcha='En marcha'; parado='Detenido'; error='Algo ha fallado'
        paquetes='{0} de {1} paquetes'; preparando='Preparando la compilación'; enlazando='Enlazando la aplicación'
        abrir='Abrir Launchpad'; reiniciar='Reiniciar'; detener='Detener'; iniciar='Iniciar'; salir='Salir y apagar'; panel='Mostrar panel'
        tiempo='Tiempo activo'; memoria='Memoria'; base='Base de datos'; conectada='Conectada'; sinresp='Sin respuesta'
        tareas='Tareas periódicas'; auto='Cada minuto'; ahora='Ejecutar ahora'; ejecutando='Ejecutando…'; hace='hace {0}'; nunca='Todavía no se ha ejecutado ninguna.'
        sinsecreto='Añade LP_CRON_SECRET en backend\.env y reinicia para activar las tareas.'; fallocron='La última llamada ha fallado: {0}'
        registro='Registro'; problemas='Solo problemas'; sinproblemas='Sin avisos ni errores.'; env='Editar .env'; logs='Abrir registros'; atajo='Crear acceso directo'
        atajook='Acceso directo creado en el escritorio'; bandeja='Launchpad sigue en marcha aquí, junto al reloj.'
        nocargo='No se encuentra Cargo. Instala Rust desde rustup.rs y reinicia.'; fallocomp='La compilación ha fallado. Los detalles están en el registro.'
        caido='El servidor se ha cerrado. Revisa el registro (¿PostgreSQL está en marcha?).'; lento='El servidor no responde. Revisa el registro.'
        webc='Compilando TypeScript y Astro'; webok='Web actualizada ({0}). Recarga la página.'; webfallo='La compilación web ha fallado. Se mantiene la versión anterior.'
        nobun='Falta Bun 1.4.4 o superior. Instálalo desde bun.sh o ejecuta: bun upgrade'; herr='Herramientas'; vigilar='Recompilar al guardar'
        t_web='Compilar web'; t_ia='Recomendaciones IA'; t_avisos='Enviar avisos'; t_correo='Probar correo'; t_news='Actualizar noticias'
        t_feeds='Comprobar fuentes'; t_limpieza='Limpieza'; t_diag='Diagnóstico'; t_config='Configuración'; t_url='Copiar URL del cron'; t_secreto='Crear secreto'
        resultado='Resultado'; volver='Ver registro'; copiar='Copiar'; copiado='Copiado'; paracorreo='Correo de destino'; malcorreo='Escribe un correo válido en el cuadro.'
        trabajando='Ejecutando: {0}…'; urlok='URL copiada. Contiene el secreto: no la compartas.'; secretook='Secreto creado en .env. Reiniciando.'; noenv='No existe backend\.env. Créalo a partir de .env.example.'
        iaresumen='Usuarios analizados: {0} · con sugerencias nuevas: {1} · omitidos: {2} · fallidos: {3}'; iaocupada='Ya hay un análisis en marcha. Prueba en un momento.'
        iafallo='La IA ha fallado: {0}'; iarevisar='Abre Launchpad para aceptar o rechazar los cambios.'; iaactivar='Si nadie se ha analizado, activa las recomendaciones de IA en los ajustes de la app.'
        falta='falta'; c_db='Base de datos'; c_login='Inicio de sesión'; c_secret='Secreto del cron'; c_ia='Recomendaciones IA'; c_correo='Correo'
        m_mail='Correos de alarmas'; m_planner_mail='Avisos del planificador'; m_ai_recommendations='Recomendaciones de IA'; m_news='Noticias'; m_housekeeping='Limpieza' }
    en = @{ compilando='Building'; arrancando='Starting the server'; marcha='Running'; parado='Stopped'; error='Something failed'
        paquetes='{0} of {1} packages'; preparando='Preparing the build'; enlazando='Linking the app'
        abrir='Open Launchpad'; reiniciar='Restart'; detener='Stop'; iniciar='Start'; salir='Quit and shut down'; panel='Show panel'
        tiempo='Uptime'; memoria='Memory'; base='Database'; conectada='Connected'; sinresp='No response'
        tareas='Scheduled tasks'; auto='Every minute'; ahora='Run now'; ejecutando='Running…'; hace='{0} ago'; nunca='Nothing has run yet.'
        sinsecreto='Add LP_CRON_SECRET to backend\.env and restart to enable tasks.'; fallocron='The last call failed: {0}'
        registro='Log'; problemas='Problems only'; sinproblemas='No warnings or errors.'; env='Edit .env'; logs='Open logs'; atajo='Create shortcut'
        atajook='Shortcut created on the desktop'; bandeja='Launchpad keeps running here, next to the clock.'
        nocargo='Cargo was not found. Install Rust from rustup.rs and restart.'; fallocomp='The build failed. See the log for details.'
        caido='The server stopped. Check the log (is PostgreSQL running?).'; lento='The server is not responding. Check the log.'
        webc='Building TypeScript and Astro'; webok='Web updated ({0}). Reload the page.'; webfallo='The web build failed. The previous version is kept.'
        nobun='Bun 1.4.4 or newer is required. Install it from bun.sh or run: bun upgrade'; herr='Tools'; vigilar='Rebuild on save'
        t_web='Build web'; t_ia='AI suggestions'; t_avisos='Send notices'; t_correo='Test email'; t_news='Refresh news'
        t_feeds='Check feeds'; t_limpieza='Cleanup'; t_diag='Diagnostics'; t_config='Configuration'; t_url='Copy cron URL'; t_secreto='Create secret'
        resultado='Result'; volver='Show log'; copiar='Copy'; copiado='Copied'; paracorreo='Recipient email'; malcorreo='Type a valid email address in the box.'
        trabajando='Running: {0}…'; urlok='URL copied. It contains the secret: do not share it.'; secretook='Secret created in .env. Restarting.'; noenv='backend\.env does not exist. Create it from .env.example.'
        iaresumen='Users analysed: {0} · with new suggestions: {1} · skipped: {2} · failed: {3}'; iaocupada='An analysis is already running. Try again shortly.'
        iafallo='The AI failed: {0}'; iarevisar='Open Launchpad to accept or reject the changes.'; iaactivar='If nobody was analysed, enable AI suggestions in the app settings.'
        falta='missing'; c_db='Database'; c_login='Sign-in'; c_secret='Cron secret'; c_ia='AI suggestions'; c_correo='Email'
        m_mail='Alarm emails'; m_planner_mail='Planner notices'; m_ai_recommendations='AI recommendations'; m_news='News'; m_housekeeping='Cleanup' }
}
