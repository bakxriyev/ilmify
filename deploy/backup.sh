#!/bin/bash
# Daily backup: database + uploaded files, keeps the last 7 days.
# Install (as root):  crontab -e   ->   30 3 * * * /var/www/ilmify/deploy/backup.sh >> /var/log/ilmify-backup.log 2>&1
# Copy /var/backups/ilmify somewhere else now and then (your computer, another server): one disk is not a backup.
set -euo pipefail

DIR=/var/backups/ilmify
STAMP=$(date +%Y-%m-%d_%H%M)
mkdir -p "$DIR"

sudo -u postgres pg_dump -Fc ilmify > "$DIR/db_$STAMP.dump"
tar -czf "$DIR/uploads_$STAMP.tar.gz" -C /var/www/ilmify/backend uploads

find "$DIR" -type f -mtime +7 -delete
echo "$(date) backup ok: $(du -sh "$DIR" | cut -f1) in $DIR"
