@echo off
setlocal
cd /d "%~dp0"

if /i "%~1"=="--background" goto background

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or is not available on PATH.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm is not available on PATH. Reinstall Node.js or fix your PATH.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Dependencies are missing. Run npm install in this folder first.
  pause
  exit /b 1
)

echo Building the shared package...
call npm run build:shared
if errorlevel 1 goto failed

echo Starting the Discord bot. Keep this window open while it runs.
title GuardBot Discord Bot
call npm run dev:bot
set "BOT_EXIT_CODE=%ERRORLEVEL%"

echo.
echo The bot process has stopped with exit code %BOT_EXIT_CODE%.
pause
exit /b %BOT_EXIT_CODE%

:failed
echo.
echo The bot could not be started. Check the error above.
pause
exit /b 1

:background
set "LOG_FILE=%~dp0bot-run.txt"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or is not available on PATH. > "%LOG_FILE%"
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm is not available on PATH. Reinstall Node.js or fix your PATH. > "%LOG_FILE%"
  exit /b 1
)

if not exist "node_modules" (
  echo Dependencies are missing. Run npm install in this folder first. > "%LOG_FILE%"
  exit /b 1
)

echo Building the shared package... > "%LOG_FILE%"
call npm run build:shared >> "%LOG_FILE%" 2>&1
if errorlevel 1 exit /b 1

echo Starting the Discord bot in background mode... >> "%LOG_FILE%"
title GuardBot Discord Bot
call npm run dev:bot >> "%LOG_FILE%" 2>&1
exit /b %ERRORLEVEL%
