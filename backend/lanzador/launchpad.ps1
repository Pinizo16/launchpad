# Lanzador de Launchpad: servidor y cron sin ventanas, página de carga y panel de control.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing, System.Net.Http

try {
. (Join-Path $PSScriptRoot 'nucleo.ps1')
$Backend = Split-Path $PSScriptRoot -Parent
$Data = Join-Path $env:LOCALAPPDATA 'Launchpad'
[void](New-Item -ItemType Directory -Force -Path $Data)
$BuildLog = Join-Path $Data 'compilacion.log'
$ServerLog = Join-Path $Data 'servidor.log'
$WebLog = Join-Path $Data 'web.log'
$Root = Split-Path $Backend -Parent
$EnvFile = Join-Path $Backend '.env'
$Exe = Join-Path $Backend 'target\release\launchpad-backend.exe'
$L = $TXT['en']; if ((Get-UICulture).TwoLetterISOLanguageName -eq 'es') { $L = $TXT['es'] }
$script:Info = Get-LaunchInfo (Read-DotEnv (Join-Path $Backend '.env'))

function Open-Browser([string]$Target) {
    $opera = @("$env:ProgramFiles\Opera GX\opera.exe", "${env:ProgramFiles(x86)}\Opera GX\opera.exe", "$env:LOCALAPPDATA\Programs\Opera GX\opera.exe") |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($opera) { Start-Process -FilePath $opera -ArgumentList "`"$Target`"" } else { Start-Process $Target }
}

# Una sola copia: un segundo doble clic muestra el panel y abre la app.
$first = $false
$mutex = New-Object Threading.Mutex($true, 'Local\LaunchpadLanzador', [ref]$first)
$showEvent = New-Object Threading.EventWaitHandle($false, 'AutoReset', 'Local\LaunchpadMostrar')
if (-not $first) { [void]$showEvent.Set(); Open-Browser $Info.Url; return }

[xml]$xaml = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'panel.xaml') -Raw -Encoding UTF8
$win = [Windows.Markup.XamlReader]::Load((New-Object Xml.XmlNodeReader $xaml))
$ui = @{}
foreach ($n in $xaml.SelectNodes("//*[@*[local-name()='Name']]")) { $ui[$n.Name] = $win.FindName($n.Name) }

function Brush([string]$Hex) { New-Object Windows.Media.SolidColorBrush ([Windows.Media.ColorConverter]::ConvertFromString($Hex)) }
$light = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue).AppsUseLightTheme -eq 1
if ($light) {
    foreach ($p in @{ Bg='#f4f5f7'; Card='#ffffff'; Hover='#f0f1f3'; Line='#e2e5eb'; Text='#1a1d23'; Muted='#5f6368'; Accent='#4f46e5' }.GetEnumerator()) { $win.Resources[$p.Key] = Brush $p.Value }
}
$motion = [Windows.SystemParameters]::ClientAreaAnimation
$ease = New-Object Windows.Media.Animation.CubicEase; $ease.EasingMode = 'EaseOut'
function Anim($Target, $Property, [double]$To, [int]$Ms, [switch]$Loop) {
    if (-not $motion) { $Ms = 0; $Loop = $false }
    $a = New-Object Windows.Media.Animation.DoubleAnimation
    $a.To = $To; $a.Duration = [Windows.Duration][TimeSpan]::FromMilliseconds($Ms); $a.EasingFunction = $ease
    if ($Loop) { $a.AutoReverse = $true; $a.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever }
    $Target.BeginAnimation($Property, $a)
}

foreach ($p in @{ BtnOpen='abrir'; BtnRestart='reiniciar'; BtnEnv='env'; BtnLogs='logs'; BtnShortcut='atajo'; BtnQuit='salir'; BtnCron='ahora'; BtnWeb='t_web'; BtnAi='t_ia'; BtnReminders='t_avisos'; BtnMail='t_correo'; BtnNews='t_news'; BtnFeeds='t_feeds'; BtnClean='t_limpieza'; BtnDiag='t_diag'; BtnConfig='t_config'; BtnUrl='t_url'; BtnSecret='t_secreto'; BtnBack='volver'; BtnCopy='copiar' }.GetEnumerator()) { $ui[$p.Key].Content = $L[$p.Value] }
$ui.LUp.Text = $L.tiempo; $ui.LMem.Text = $L.memoria; $ui.LDb.Text = $L.base
$ui.CronTitle.Text = $L.tareas; $ui.ChkAuto.Content = $L.auto; $ui.LogTitle.Text = $L.registro; $ui.ChkProblems.Content = $L.problemas
$ui.ToolsTitle.Text = $L.herr; $ui.ChkWatch.Content = $L.vigilar; $ui.MailTo.ToolTip = $L.paracorreo

$http = New-Object Net.Http.HttpClient; $http.Timeout = [TimeSpan]::FromSeconds(4)
$cronHttp = New-Object Net.Http.HttpClient; $cronHttp.Timeout = [TimeSpan]::FromSeconds(420)
$script:Phase = 'parado'; $script:Proc = $null; $script:Since = Get-Date
$script:HealthTask = $null; $script:HealthAt = Get-Date; $script:CronTask = $null; $script:CronAt = Get-Date
$script:Quitting = $false; $script:Told = $false; $script:Msg = ''; $script:Pct = 0
# CronJob: tarea del cron en curso; Pending: la pedida a mano que espera su turno.
$script:CronJob = $null; $script:Pending = $null; $script:ShowingResult = $false
$script:Web = $null; $script:WebThenServer = $false; $script:Stamp = ''; $script:WatchAt = Get-Date

function Start-Hidden([string]$Command, [string]$Dir = $Backend) {
    $si = New-Object Diagnostics.ProcessStartInfo
    $si.FileName = $env:ComSpec; $si.Arguments = "/d /s /c `"$Command`""
    $si.WorkingDirectory = $Dir; $si.UseShellExecute = $false; $si.CreateNoWindow = $true
    return [Diagnostics.Process]::Start($si)
}
function Stop-With([string]$Filter) { Start-Process taskkill.exe -ArgumentList "/F /T $Filter" -WindowStyle Hidden -Wait }
function Stop-Web {
    if ($Web -and -not $Web.HasExited) { Stop-With "/PID $($Web.Id)"; [void]$Web.WaitForExit(5000) }
    $script:Web = $null
}
function Stop-Tree {
    Stop-Web
    if ($Proc -and -not $Proc.HasExited) { Stop-With "/PID $($Proc.Id)"; [void]$Proc.WaitForExit(5000) }
    $script:Proc = $null
}

# Icono de la bandeja: el color indica el estado.
$tray = New-Object Windows.Forms.NotifyIcon
function New-Icon([string]$Hex) {
    $bmp = New-Object Drawing.Bitmap 32, 32
    $g = [Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
    $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($Hex))), 2, 2, 28, 28)
    $g.FillEllipse([Drawing.Brushes]::White, 11, 11, 10, 10); $g.Dispose()
    return [Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{}; $colors = @{ compilando='#f59e0b'; arrancando='#f59e0b'; marcha='#22c55e'; parado='#6b7280'; error='#ef4444' }
foreach ($k in $colors.Keys) { $icons[$k] = New-Icon $colors[$k] }

function Set-Progress([double]$Pct) {
    $script:Pct = $Pct
    Anim $ui.Fill ([Windows.FrameworkElement]::WidthProperty) ([Math]::Max(0, $ui.Track.ActualWidth * $Pct / 100)) 500
}
function Update-Buttons {
    $online = $Phase -eq 'marcha'
    $free = $online -and $Info.Secret -and -not ($CronJob -and $CronJob.Manual) -and -not $Pending
    foreach ($b in 'BtnCron', 'BtnAi', 'BtnReminders', 'BtnMail', 'BtnNews', 'BtnFeeds', 'BtnClean') { $ui[$b].IsEnabled = [bool]$free }
    $ui.BtnDiag.IsEnabled = $online
    $ui.BtnUrl.IsEnabled = [bool]$Info.Secret
    $ui.BtnSecret.Visibility = if ($Info.Secret) { 'Collapsed' } else { 'Visible' }
    $ui.BtnWeb.IsEnabled = -not $Web -and $Phase -ne 'compilando'
}
function Show-Result([string]$Title, [string]$Text) {
    $script:ShowingResult = $true
    $ui.LogTitle.Text = "$($L.resultado): $Title"; $ui.Log.Text = $Text; $ui.Log.ScrollToHome()
    $ui.ChkProblems.Visibility = 'Collapsed'; $ui.BtnBack.Visibility = 'Visible'; $ui.BtnCopy.Visibility = 'Visible'
    $ui.BtnCopy.Content = $L.copiar
    $ui.CronCard.Visibility = 'Collapsed'
}
function Show-Log {
    $script:ShowingResult = $false
    $ui.CronCard.Visibility = 'Visible'
    $ui.LogTitle.Text = $L.registro; $ui.Log.Text = ''
    $ui.ChkProblems.Visibility = 'Visible'; $ui.BtnBack.Visibility = 'Collapsed'; $ui.BtnCopy.Visibility = 'Collapsed'
    Update-Log
}
function Set-Phase([string]$New, [string]$Detail = '') {
    $script:Phase = $New; $script:Msg = $Detail; $script:Since = Get-Date
    $ui.Title.Text = $L[$New]; $ui.Sub.Text = $Detail
    if ($New -eq 'marcha') { $ui.Sub.Text = $Info.Url }
    $ui.Orb.Fill = Brush $colors[$New]; $ui.Halo.Fill = Brush $colors[$New]
    $busy = @('compilando', 'arrancando') -contains $New
    $ui.Track.Visibility = if ($busy) { 'Visible' } else { 'Collapsed' }
    $ui.Stats.Visibility = if ($New -eq 'marcha') { 'Visible' } else { 'Collapsed' }
    $ui.BtnOpen.IsEnabled = $New -eq 'marcha'
    Update-Buttons
    $ui.BtnStop.Content = if (@('parado', 'error') -contains $New) { $L.iniciar } else { $L.detener }
    # El halo late deprisa mientras trabaja, despacio en marcha y se queda quieto parado.
    $scale = $ui.Halo.RenderTransform
    foreach ($pr in [Windows.Media.ScaleTransform]::ScaleXProperty, [Windows.Media.ScaleTransform]::ScaleYProperty) {
        $scale.BeginAnimation($pr, $null)
        if ($busy) { Anim $scale $pr 1.15 600 -Loop } elseif ($New -eq 'marcha') { Anim $scale $pr 1.08 1800 -Loop }
    }
    $tray.Icon = $icons[$New]; $tray.Text = "Launchpad: $($L[$New])"
}

function Start-All {
    Stop-Tree
    $script:CronJob = $null; $script:Pending = $null; $script:CronTask = $null; $script:HealthTask = $null
    if ($ShowingResult) { Show-Log }
    # Restos de un arranque anterior (incluida la ventana de cron del .bat antiguo)
    Stop-With '/IM launchpad-backend.exe'
    Stop-With '/FI "WINDOWTITLE eq LaunchpadCron*"'
    $script:Info = Get-LaunchInfo (Read-DotEnv $EnvFile)
    $ui.CronNote.Text = if ($Info.Secret) { $L.nunca } else { $L.sinsecreto }
    $ui.CronList.Children.Clear()
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { Set-Phase 'error' $L.nocargo; return }
    Set-Progress 0
    Set-Phase 'compilando' $L.webc
    Start-Web $true
    if (-not $Web) { Complete-Web $false $L.nobun $true }
}
function Start-Cargo {
    Set-Content -LiteralPath $BuildLog -Value ''
    $env:CARGO_TERM_PROGRESS_WHEN = 'always'; $env:CARGO_TERM_PROGRESS_WIDTH = '80'; $env:CARGO_TERM_COLOR = 'never'
    Set-Phase 'compilando' $L.preparando
    $script:Proc = Start-Hidden "cargo build --release > `"$BuildLog`" 2>&1"
}
function Test-Bun {
    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { return $false }
    $v = $null
    if (-not [Version]::TryParse(((& bun --version) -replace '-.*$', ''), [ref]$v)) { return $false }
    return $v -ge [Version]'1.4.4'
}
# Instala dependencias si hace falta, comprueba tipos, compila TypeScript y Astro y versiona los assets.
function Start-Web([bool]$ThenServer = $false) {
    if ($Web -or -not (Test-Bun)) { return }
    $script:WebThenServer = $ThenServer
    $script:Stamp = Get-SourceStamp $Root
    Set-Content -LiteralPath $WebLog -Value ''
    $env:NO_COLOR = '1'
    $script:Web = Start-Hidden "(bun install --frozen-lockfile && bun run build) > `"$WebLog`" 2>&1" $Root
    Update-Buttons
}
function Complete-Web([bool]$Ok, [string]$Why, [bool]$ThenServer) {
    $built = (Test-Path -LiteralPath (Join-Path $Root 'app\index.html')) -and (Test-Path -LiteralPath (Join-Path $Root 'app\js\core\app.js'))
    if (-not $Ok) {
        $detail = "$Why`r`n`r`n$(Read-LogTail $WebLog 12000)"
        Show-Result $L.t_web $detail
        $tray.ShowBalloonTip(5000, 'Launchpad', $Why, 'Warning')
    }
    if ($ThenServer) {
        if ($Ok -or $built) { Start-Cargo } else { Set-Phase 'error' $Why }
    } elseif ($Ok) {
        $msg = $L.webok -f (Get-Date -Format 'HH:mm:ss')
        # Solo sustituye la vista si se pidió con el botón: al vigilar, no pisa lo que estés leyendo.
        if ($ShowingResult -and $ui.LogTitle.Text.EndsWith($L.t_web)) { Show-Result $L.t_web "$msg`r`n`r`n$(Read-LogTail $WebLog 12000)" }
        elseif ($Phase -eq 'marcha') { $ui.Sub.Text = "$($Info.Url)`n$msg" }
    }
    Update-Buttons
}
function Start-Server {
    $env:LP_STATIC_DIR = $Root; $env:NO_COLOR = '1'
    Set-Phase 'arrancando'; Set-Progress 94
    $script:Proc = Start-Hidden "`"$Exe`" > `"$ServerLog`" 2>&1"
}

function Show-Cron($cron) {
    $ui.CronList.Children.Clear()
    foreach ($name in 'mail', 'planner_mail', 'ai_recommendations', 'news', 'housekeeping') {
        $r = $cron.$name; if (-not $r) { continue }
        $row = New-Object Windows.Controls.DockPanel; $row.Margin = '0,4,0,0'
        $age = [int]$r.age_sec
        $ago = if ($age -lt 60) { "$age s" } elseif ($age -lt 3600) { "$([int][Math]::Floor($age / 60)) min" } elseif ($age -lt 86400) { "$([int][Math]::Floor($age / 3600)) h" } else { "$([int][Math]::Floor($age / 86400)) d" }
        $dot = New-Object Windows.Shapes.Ellipse; $dot.Width = 8; $dot.Height = 8; $dot.Margin = '0,0,10,0'
        $dot.Fill = Brush $(if ($r.ok) { '#22c55e' } else { '#ef4444' })
        $when = New-Object Windows.Controls.TextBlock; $when.Text = $L.hace -f $ago; $when.SetResourceReference([Windows.Controls.TextBlock]::ForegroundProperty, 'Muted')
        [Windows.Controls.DockPanel]::SetDock($when, 'Right')
        $label = New-Object Windows.Controls.TextBlock; $label.Text = $L["m_$name"]
        if ($r.error) { $row.ToolTip = [string]$r.error }
        foreach ($c in $dot, $when, $label) { [void]$row.Children.Add($c) }
        [void]$ui.CronList.Children.Add($row)
    }
    if ($ui.CronList.Children.Count) { $ui.CronNote.Text = '' }
}
function Get-CronUrl([string]$Action, [string]$Extra = '') {
    return "$($Info.Api)/index.php?path=cron/$Action&secret=$([Uri]::EscapeDataString($Info.Secret))$Extra"
}
function Start-CronJob($Job) {
    $script:CronJob = $Job
    $script:CronTask = $cronHttp.GetAsync((Get-CronUrl $Job.Action $Job.Extra))
    if (-not $Job.Manual) { $ui.BtnCron.Content = $L.ejecutando }
    Update-Buttons
}
# Acción pedida a mano: muestra su informe. Si el cron automático está en marcha, espera a que termine.
function Request-Cron([string]$Title, [string]$Action, [string]$Extra = '') {
    if ($Phase -ne 'marcha' -or -not $Info.Secret) { return }
    $job = @{ Title = $Title; Action = $Action; Extra = $Extra; Manual = $true }
    Show-Result $Title ($L.trabajando -f $Title)
    if ($CronTask) { $script:Pending = $job; Update-Buttons } else { Start-CronJob $job }
}
function Invoke-Cron {
    if ($Phase -ne 'marcha' -or -not $Info.Secret -or $CronTask) { return }
    Start-CronJob @{ Action = 'admin'; Extra = ''; Manual = $false }
}
function Complete-Cron {
    $job = $CronJob; $failure = ''; $body = ''; $ok = $false
    if ($CronTask.Status -eq 'RanToCompletion') {
        $res = $CronTask.Result
        $body = $res.Content.ReadAsStringAsync().Result
        $ok = $res.IsSuccessStatusCode
        if (-not $ok) { $failure = "HTTP $([int]$res.StatusCode)" }
    } else { $failure = if ($CronTask.Exception) { $CronTask.Exception.GetBaseException().Message } else { 'timeout' } }
    $script:CronTask = $null; $script:CronJob = $null; $script:CronAt = (Get-Date).AddSeconds(60)
    $script:HealthAt = Get-Date
    $ui.CronNote.Text = if ($ok) { '' } else { $L.fallocron -f $failure }
    $ui.BtnCron.Content = $L.ahora
    if ($job.Manual) {
        $text = @()
        if ($failure) { $text += $L.fallocron -f $failure }
        try {
            $json = $body | ConvertFrom-Json
            if ($job.Action -eq 'admin') { $text += @(Get-AiSummary $json $L); $text += '' }
            $text += @(Format-Report $json)
        } catch { $text += $body }
        Show-Result $job.Title ($text -join "`r`n")
    }
    if ($Pending) { $next = $Pending; $script:Pending = $null; Start-CronJob $next }
    Update-Buttons
}
function Show-Diagnostics {
    try {
        $q = ''; if ($Info.Secret) { $q = "?secret=$([Uri]::EscapeDataString($Info.Secret))" }
        $h = $http.GetStringAsync("$($Info.Api)/health$q").Result | ConvertFrom-Json
        Show-Result $L.t_diag (@(Format-Report $h) -join "`r`n")
    } catch { Show-Result $L.t_diag $_.Exception.GetBaseException().Message }
}

function Update-Log {
    if ($ShowingResult) { return }
    $path = if ($Web) { $WebLog } elseif ($Phase -eq 'compilando' -or ($Phase -eq 'error' -and $Msg -eq $L.fallocomp)) { $BuildLog } else { $ServerLog }
    $lines = (Read-LogTail $path) -split "`r?`n" | Where-Object { $_.Trim() -and $_ -notmatch '^\s*Building \[' }
    if ($ui.ChkProblems.IsChecked) {
        $lines = $lines | Where-Object { $_ -match '\b(WARN|ERROR)\b|^\s*(warning|error)\b|panicked' }
        if (-not $lines) { $lines = $L.sinproblemas }
    }
    $text = (@($lines) | Select-Object -Last 200) -join "`r`n"
    if ($ui.Log.Text -ne $text) { $ui.Log.Text = $text; $ui.Log.ScrollToEnd() }
}

function Invoke-Tick {
    if ($showEvent.WaitOne(0)) { Show-Panel }
    $now = Get-Date
    if ($Web -and $Web.HasExited) {
        $ok = $Web.ExitCode -eq 0; $then = $WebThenServer
        $script:Web = $null
        Complete-Web $ok $L.webfallo $then
    }
    # Vigila src/: al guardar un .ts o .astro se vuelve a compilar (no hace falta reiniciar el servidor).
    if ($Phase -eq 'marcha' -and -not $Web -and $ui.ChkWatch.IsChecked -and $now -ge $WatchAt) {
        $script:WatchAt = $now.AddSeconds(2)
        if ($Stamp -and (Get-SourceStamp $Root) -ne $Stamp) { Start-Web }
    }
    if ($Phase -eq 'compilando' -and -not $Web -and $Proc) {
        if ($Proc.HasExited) {
            if ($Proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $Exe)) { Start-Server } else { Set-Phase 'error' $L.fallocomp }
        } else {
            $b = Get-BuildProgress (Read-LogTail $BuildLog 6000)
            if ($b) {
                $what = $b.Crate; if ($what -like 'launchpad-backend*') { $what = $L.enlazando }
                $ui.Sub.Text = ($L.paquetes -f $b.Done, $b.Total) + "`n" + $what; $script:Msg = $ui.Sub.Text
                Set-Progress (90 * $b.Done / [Math]::Max(1, $b.Total))
            }
        }
    } elseif (@('arrancando', 'marcha') -contains $Phase) {
        if ($Proc.HasExited) { Set-Phase 'error' $L.caido }
        elseif ($Phase -eq 'arrancando' -and ($now - $Since).TotalSeconds -gt 60) { Stop-Tree; Set-Phase 'error' $L.lento }
        else {
            if ($HealthTask -and $HealthTask.IsCompleted) {
                if ($HealthTask.Status -eq 'RanToCompletion') {
                    $h = $HealthTask.Result | ConvertFrom-Json
                    if ($Phase -eq 'arrancando') { Set-Progress 100; Set-Phase 'marcha'; $script:CronAt = $now }
                    $ui.VDb.Text = if ($h.database -eq 'up') { $L.conectada } else { $L.sinresp }
                    if ($h.cron) { Show-Cron $h.cron }
                } else { $ui.VDb.Text = $L.sinresp }
                $script:HealthTask = $null
            }
            if (-not $HealthTask -and $now -ge $HealthAt) {
                $q = ''; if ($Info.Secret) { $q = "?secret=$([Uri]::EscapeDataString($Info.Secret))" }
                $script:HealthTask = $http.GetStringAsync("$($Info.Api)/health$q")
                $script:HealthAt = $now.AddSeconds($(if ($Phase -eq 'marcha') { 3 } else { 0.5 }))
            }
        }
    }
    if ($Phase -eq 'marcha') {
        $up = $now - $Since
        $ui.VUp.Text = '{0:00}:{1:00}:{2:00}' -f [Math]::Floor($up.TotalHours), $up.Minutes, $up.Seconds
        $srv = Get-Process launchpad-backend -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($srv) { $ui.VMem.Text = '{0:N0} MB' -f ($srv.WorkingSet64 / 1MB) }
        if ($ui.ChkAuto.IsChecked -and $now -ge $CronAt) { Invoke-Cron }
    }
    if ($CronTask -and $CronTask.IsCompleted) { Complete-Cron }
    Write-PageState $Data @{ phase = $Phase; pct = [int]$Pct; detail = $Msg; url = $Info.Url; lang = $(if ($L -eq $TXT['es']) { 'es' } else { 'en' }); title = $L[$Phase] }
    if ($win.IsVisible) { Update-Log }
}

function Show-Panel { $win.Show(); $win.WindowState = 'Normal'; [void]$win.Activate() }
function Stop-App {
    $script:Quitting = $true; $timer.Stop(); Stop-Tree
    Set-Phase 'parado'; Write-PageState $Data @{ phase = 'parado'; pct = 0; title = $L.parado; detail = '' }
    $tray.Visible = $false; $tray.Dispose(); $app.Shutdown()
}

$ui.BtnOpen.Add_Click({ Open-Browser $Info.Url })
$ui.BtnRestart.Add_Click({ Start-All })
$ui.BtnStop.Add_Click({ if (@('parado', 'error') -contains $Phase) { Start-All } else { Stop-Tree; Set-Phase 'parado' } })
$ui.BtnCron.Add_Click({ Request-Cron $L.tareas 'admin' })
$ui.BtnWeb.Add_Click({ if (Test-Bun) { Show-Result $L.t_web $L.webc; Start-Web } else { Show-Result $L.t_web $L.nobun } })
$ui.BtnAi.Add_Click({ Request-Cron $L.t_ia 'admin' '&debug=1&force=1' })
$ui.BtnReminders.Add_Click({ Request-Cron $L.t_avisos 'reminders' '&debug=1' })
$ui.BtnNews.Add_Click({ Request-Cron $L.t_news 'news' '&debug=1&force=1' })
$ui.BtnFeeds.Add_Click({ Request-Cron $L.t_feeds 'news-check' })
$ui.BtnClean.Add_Click({ Request-Cron $L.t_limpieza 'housekeeping' })
$ui.BtnMail.Add_Click({
    $to = $ui.MailTo.Text.Trim()
    if ($to -notmatch '^[^@\s]+@[^@\s]+$') { Show-Result $L.t_correo $L.malcorreo; return }
    Request-Cron $L.t_correo 'test-mail' "&to=$([Uri]::EscapeDataString($to))"
})
$ui.BtnDiag.Add_Click({ Show-Diagnostics })
$ui.BtnConfig.Add_Click({ Show-Result $L.t_config (@(Get-ConfigReport (Read-DotEnv $EnvFile) $L) -join "`r`n") })
$ui.BtnUrl.Add_Click({
    [Windows.Clipboard]::SetText((Get-CronUrl 'admin' '&debug=1'))
    Show-Result $L.t_url $L.urlok
})
$ui.BtnSecret.Add_Click({
    if (-not (Test-Path -LiteralPath $EnvFile)) { Show-Result $L.t_secreto $L.noenv; return }
    Add-CronSecret $EnvFile
    Start-All
    Show-Result $L.t_secreto $L.secretook
})
$ui.BtnBack.Add_Click({ Show-Log })
$ui.BtnCopy.Add_Click({ if ($ui.Log.Text) { [Windows.Clipboard]::SetText($ui.Log.Text); $ui.BtnCopy.Content = $L.copiado } })
$ui.BtnEnv.Add_Click({ Start-Process notepad.exe -ArgumentList "`"$(Join-Path $Backend '.env')`"" })
$ui.BtnLogs.Add_Click({ Start-Process explorer.exe -ArgumentList "`"$Data`"" })
$ui.BtnQuit.Add_Click({ Stop-App })
$ui.BtnShortcut.Add_Click({
    # conhost --headless: arranca sin que llegue a aparecer ninguna consola
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Launchpad.lnk'))
    $s.TargetPath = "$env:SystemRoot\System32\conhost.exe"
    $s.Arguments = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File `"$PSCommandPath`""
    $s.WorkingDirectory = $Backend; $s.Save()
    $ui.BtnShortcut.Content = $L.atajook
})

$menu = New-Object Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add($L.abrir, $null, { Open-Browser $Info.Url })
[void]$menu.Items.Add($L.panel, $null, { Show-Panel })
[void]$menu.Items.Add($L.reiniciar, $null, { Start-All })
[void]$menu.Items.Add($L.salir, $null, { Stop-App })
$tray.ContextMenuStrip = $menu
$tray.Add_MouseDoubleClick({ Show-Panel })

# Cerrar el panel lo guarda en la bandeja; el servidor sigue.
$win.Add_Closing({ param($s, $e)
    if ($Quitting) { return }
    $e.Cancel = $true; $win.Hide()
    if (-not $Told) { $tray.ShowBalloonTip(4000, 'Launchpad', $L.bandeja, 'Info'); $script:Told = $true }
})
$win.Add_ContentRendered({
    $ui.Root.Opacity = 0; $ui.Root.RenderTransform.Y = 8
    Anim $ui.Root ([Windows.UIElement]::OpacityProperty) 1 450
    Anim $ui.Root.RenderTransform ([Windows.Media.TranslateTransform]::YProperty) 0 450
})

$app = New-Object Windows.Application
$app.ShutdownMode = 'OnExplicitShutdown'
$app.Add_SessionEnding({ $script:Quitting = $true; Stop-Tree })
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(400)
$timer.Add_Tick({ try { Invoke-Tick } catch { Add-Content -LiteralPath (Join-Path $Data 'lanzador.log') -Value "$(Get-Date -Format s) $_" } })

$tray.Visible = $true
Start-All
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'cargando.html') -Destination $Data -Force
Write-PageState $Data @{ phase = $Phase; pct = 0; detail = $Msg; url = $Info.Url; title = $L[$Phase] }
Open-Browser (([Uri](Join-Path $Data 'cargando.html')).AbsoluteUri)
Show-Panel
$timer.Start()
[void]$app.Run()
}
catch {
    [void][Windows.MessageBox]::Show("$($_.Exception.Message)`n`n$($_.InvocationInfo.PositionMessage)", 'Launchpad')
    if ($tray) { $tray.Visible = $false }
    if ($Proc -and -not $Proc.HasExited) { & taskkill.exe /F /T /PID $Proc.Id | Out-Null }
}
