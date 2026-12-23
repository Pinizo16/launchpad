@echo off
setlocal

cd /d "%~dp0"

set "EXE=%~dp0target\release\launchpad-backend.exe"
set "URL=http://127.0.0.1:8080/app/"
set "HEALTH=http://127.0.0.1:8080/app/api/health"

REM Compilar solamente si no existe el ejecutable
if not exist "%EXE%" (
    echo Compilando Launchpad...
    cargo build --release
    if errorlevel 1 (
        echo ERROR: No se ha podido compilar Launchpad.
        pause
        exit /b 1
    )
)

REM Comprobar si Launchpad ya esta funcionando
curl.exe --silent --fail "%HEALTH%" >nul 2>&1

if errorlevel 1 (
    REM Iniciar backend sin recompilar
    start "" /min /D "%~dp0" "%EXE%"
)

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
