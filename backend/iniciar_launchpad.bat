@echo off
setlocal

cd /d "%~dp0"

set "EXE=%~dp0target\release\launchpad-backend.exe"
set "URL=http://127.0.0.1:8080/app/"
set "HEALTH=http://127.0.0.1:8080/app/api/health"

REM Servir siempre los archivos de esta carpeta, aunque el .env diga otra
set "LP_STATIC_DIR=%~dp0.."

if not exist "%~dp0..\app\index.html" (
    echo ERROR: Falta app\index.html al lado de la carpeta backend.
    pause
    exit /b 1
)

REM Cerrar un Launchpad anterior para no reutilizar una copia vieja
taskkill /F /IM launchpad-backend.exe >nul 2>&1

REM Cargo solo recompila lo que ha cambiado
echo Compilando Launchpad...
cargo build --release
if errorlevel 1 (
    echo ERROR: No se ha podido compilar Launchpad.
    pause
    exit /b 1
)

start "" /min /D "%~dp0" "%EXE%"

REM Esperar a que responda el backend
for /L %%I in (1,1,60) do (
    curl.exe --silent --fail "%HEALTH%" >nul 2>&1
    if not errorlevel 1 goto :ABRIR
    timeout /t 1 /nobreak >nul
)

echo ERROR: Launchpad no ha respondido.
pause
exit /b 1

:ABRIR
echo Launchpad esta disponible. Abriendo Opera GX...

REM Buscar Opera GX en las ubicaciones habituales
if exist "%ProgramFiles%\Opera GX\opera.exe" (
    start "" "%ProgramFiles%\Opera GX\opera.exe" "%URL%"
    exit /b 0
)

if exist "%ProgramFiles(x86)%\Opera GX\opera.exe" (
    start "" "%ProgramFiles(x86)%\Opera GX\opera.exe" "%URL%"
    exit /b 0
)

if exist "%LOCALAPPDATA%\Programs\Opera GX\opera.exe" (
    start "" "%LOCALAPPDATA%\Programs\Opera GX\opera.exe" "%URL%"
    exit /b 0
)

echo ERROR: No se ha encontrado Opera GX.
echo Comprueba que Opera GX este instalado.
pause
exit /b 1
