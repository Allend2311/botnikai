@echo off
setlocal
cd /d "%~dp0"

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo PowerShell is not available on PATH.
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-bot.ps1"
if errorlevel 1 (
  taskkill /FI "WINDOWTITLE eq GuardBot Discord Bot" /T /F >nul 2>nul
  if errorlevel 1 (
    echo Could not find or stop the local GuardBot process.
    exit /b 1
  )
)

if exist "%~dp0bot-run.pid" del "%~dp0bot-run.pid"
echo The local GuardBot process has been stopped.
exit /b 0
