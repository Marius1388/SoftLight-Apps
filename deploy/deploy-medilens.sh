#!/usr/bin/env bash
# Build and deploy medilens.softlightapps.com. Run from anywhere (Git Bash):
#   VPS_IP=1.2.3.4 bash deploy/deploy-medilens.sh   or   VPS=myserver bash deploy/deploy-medilens.sh
set -euo pipefail

VPS="${VPS:-deploy@${VPS_IP:?Set VPS or VPS_IP, e.g. VPS=myserver bash deploy/deploy-medilens.sh}}"
APP="${MEDILENS_DIR:-$(cd "$(dirname "$0")/../.." && pwd)/medilens-web}"

cd "$APP"
echo "==> Building"
npm run build

echo "==> Packaging"
tar czf /tmp/medilens-deploy.tgz dist server.prod.mjs package.json package-lock.json

echo "==> Uploading"
scp /tmp/medilens-deploy.tgz "$VPS:/tmp/"

echo "==> Installing on server"
ssh "$VPS" '
  set -e
  cd /srv/medilens
  rm -rf dist.prev
  [ -d dist ] && mv dist dist.prev
  tar xzf /tmp/medilens-deploy.tgz
  rm /tmp/medilens-deploy.tgz
  npm ci --omit=dev
  if [ "$(id -u)" = 0 ]; then chown -R deploy:deploy /srv/medilens; fi
  sudo systemctl restart medilens
'

rm /tmp/medilens-deploy.tgz
echo "Deployed. Check https://medilens.softlightapps.com"
