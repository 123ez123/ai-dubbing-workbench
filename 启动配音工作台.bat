@echo off
setlocal
cd /d "%~dp0"

set "APP_URL=http://127.0.0.1:8765/"

where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js first.
  pause
  exit /b 1
)

for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8765"') do (
  taskkill /PID %%a /F >nul 2>nul
)

start "AI Dubbing Server" node.exe "%~dp0server.js"
timeout /t 2 /nobreak >nul
rundll32 url.dll,FileProtocolHandler "%APP_URL%"

exit /b 0
