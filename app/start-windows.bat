@echo off
rem Double-click to start Shamil on Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org and try again.
  start "" "https://nodejs.org/en/download"
  pause
  exit /b 1
)
node scripts\check-deps.js
if errorlevel 1 (
  echo Installing Shamil components ^(needs internet once^)...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Install failed.
    pause
    exit /b 1
  )
)
rem Stop an older Shamil still running on port 4949, so the newest version starts.
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 4949 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess); if ($p.CommandLine -like '*server\index.js*') { Write-Host 'Stopping the Shamil that was already running...'; Stop-Process -Id $_.OwningProcess -Force } }"
node --max-old-space-size=4096 server\index.js --open
pause
