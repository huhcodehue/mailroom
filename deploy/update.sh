#!/usr/bin/env bash
# Run on the VPS as root after you push changes to GitHub:  bash /opt/mailroom/deploy/update.sh
set -euo pipefail
cd /opt/mailroom
git pull --ff-only
cd server
npm install --omit=dev
mkdir -p data && chown -R mailroom:mailroom data
systemctl restart mailroom
echo "Updated and restarted."
