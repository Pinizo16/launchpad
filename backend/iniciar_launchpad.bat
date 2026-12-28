@echo off
REM Todo ocurre en lanzador\launchpad.ps1: sin consolas, con pagina de carga y panel de control.
start "" "%SystemRoot%\System32\conhost.exe" --headless powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0lanzador\launchpad.ps1"
exit /b 0
