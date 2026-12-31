@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Necesitas instalar Node.js desde https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo Instalando por primera vez...
  call npm install --omit=dev
)
node server.js --abrir
pause
