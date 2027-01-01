@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed or is not on PATH.
  echo Install Node.js, then double-click this file again.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo First run: installing app files. This may take a few minutes.
  call npm.cmd install
  if errorlevel 1 goto failed
)

echo Starting DataCharts. Leave this window open while using the app.
call npm.cmd run dev
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo The app could not start. Read the error above.
pause
exit /b 1
