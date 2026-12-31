#!/usr/bin/env bash
# XSplit — aggiornamento rapido su VPS (systemd: servizio "xsplit", app in /opt/xsplit)
# Uso:  sudo bash deploy/deploy.sh
set -euo pipefail

APP_DIR="${XSPLIT_APP_DIR:-/opt/xsplit}"
cd "$APP_DIR"

echo "==> Pull del codice"
git pull --ff-only

echo "==> Build web app + server"
npm ci --no-audit --no-fund
npm run build
npm run build:server

echo "==> Riavvio del servizio"
sudo systemctl restart xsplit

echo "==> Stato"
sudo systemctl --no-pager --lines=5 status xsplit || true
curl -fsS http://127.0.0.1:3001/api/health && echo " <- health OK"
