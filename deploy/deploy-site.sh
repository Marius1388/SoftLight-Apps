#!/usr/bin/env bash
# Deploy the static softlightapps.com site. Run from this repo (Git Bash):
#   VPS_IP=1.2.3.4 bash deploy/deploy-site.sh   or   VPS=myserver bash deploy/deploy-site.sh
set -euo pipefail

VPS="${VPS:-deploy@${VPS_IP:?Set VPS or VPS_IP, e.g. VPS=myserver bash deploy/deploy-site.sh}}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

ssh "$VPS" 'cd /var/www/softlightapps && stamp=$(date +%Y%m%d%H%M) && cp index.html index.html.bak-$stamp && cp styles.css styles.css.bak-$stamp 2>/dev/null || true'

scp "$SRC/index.html" \
    "$SRC/styles.css" \
    "$SRC/app-ads.txt" \
    "$SRC/favicon.ico" \
    "$SRC/medilens-logo.png" \
    "$SRC/miculpelerin-logo.png" \
    "$SRC/impreunacucerim-logo.png" \
    "$SRC/smilevillage-logo.png" \
    "$VPS:/var/www/softlightapps/"

ssh "$VPS" 'mkdir -p /var/www/softlightapps/assets/layers /var/www/softlightapps/assets/icons'
scp "$SRC"/assets/layers/*.webp "$VPS:/var/www/softlightapps/assets/layers/"
scp "$SRC"/assets/icons/* "$VPS:/var/www/softlightapps/assets/icons/"
ssh "$VPS" 'if [ "$(id -u)" = 0 ]; then chown -R deploy:deploy /var/www/softlightapps; fi'

echo "Deployed. Check https://softlightapps.com"
