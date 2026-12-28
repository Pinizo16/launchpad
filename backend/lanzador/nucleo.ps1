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
        m_mail='Alarm emails'; m_planner_mail='Planner notices'; m_ai_recommendations='AI recommendations'; m_news='News'; m_housekeeping='Cleanup' }
}
