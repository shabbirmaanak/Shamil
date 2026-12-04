#!/bin/bash
# Double-click to start Shamil on macOS.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Download the LTS version from https://nodejs.org and try again."
  open "https://nodejs.org/en/download"
  read -p "Press Enter to close…"
  exit 1
fi
if ! node scripts/check-deps.js; then
  echo "Installing Shamil components (needs internet once)…"
  npm install --no-audit --no-fund || { read -p "Install failed. Press Enter to close…"; exit 1; }
fi
# Stop an older Shamil that is still running (e.g. from an earlier Terminal window),
# so the newest version always starts. Only processes running Shamil's server are stopped.
for pid in $(lsof -ti tcp:4949 -sTCP:LISTEN 2>/dev/null); do
  if ps -p "$pid" -o command= | grep -q "server/index.js"; then
    echo "Stopping the Shamil that was already running…"
    kill "$pid" 2>/dev/null
    for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.3; done
    kill -9 "$pid" 2>/dev/null
  fi
done
node --max-old-space-size=4096 server/index.js --open
echo
read -p "Shamil has stopped. Press Enter to close this window…"
