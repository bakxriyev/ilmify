#!/bin/bash
# Daily backup: database + uploaded files, keeps the last 7 days.
# Install (as root):  crontab -e   ->   30 3 * * * /root/ilmify/deploy/backup.sh >> /var/log/ilmify-backup.log 2>&1
# Copy /var/backups/ilmify somewhere else now and then (your computer, another server): one disk is not a backup.
set -euo pipefail

DIR=/var/backups/ilmify
APP=${APP_DIR:-/root/ilmify}   # the backend folder (holds uploads/)
STAMP=$(date +%Y-%m-%d_%H%M)
mkdir -p "$DIR"

sudo -u postgres pg_dump -Fc ilmify > "$DIR/db_$STAMP.dump"
tar -czf "$DIR/uploads_$STAMP.tar.gz" -C "$APP" uploads
# Candidates' certificates and voices (HR bot): not public, so not in uploads/.
if [ -d "$APP/private-files" ]; then tar -czf "$DIR/private_$STAMP.tar.gz" -C "$APP" private-files; fi

find "$DIR" -type f -mtime +7 -delete
echo "$(date) backup ok: $(du -sh "$DIR" | cut -f1) in $DIR"
