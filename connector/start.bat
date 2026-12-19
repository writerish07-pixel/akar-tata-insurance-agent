@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required. Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 22 (
  echo Node.js 22 or newer is required. This PC has:
  node -v
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing connector packages...
  call npm install
  if errorlevel 1 (
    echo Package install failed. The connector can still upload a file you download yourself.
  )
)

echo Starting the office Insights connector...
start "" "http://127.0.0.1:3847"
set CONNECTOR_OPEN=0
node server.js
pause
