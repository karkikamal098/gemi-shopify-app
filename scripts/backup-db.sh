#!/usr/bin/env bash
#
# Nightly Gemi database backup, kept on the server for 14 days.
# Cron (04:25 daily, after DrapX's 03:15 backup):
#   25 4 * * * /opt/gemi/scripts/backup-db.sh >> /var/log/gemi-backup.log 2>&1
#
# Restore:
#   gunzip -c /opt/gemi-backups/gemi-<stamp>.sql.gz | docker exec -i gemi-db psql -U gemi -d gemi
# Test a restore into a scratch database once before you need it.
# Also copy backups off the server now and then (or upload them like DrapX
# does): a backup on the same disk doesn't survive losing the server.

set -Eeuo pipefail

DIR=/opt/gemi-backups
KEEP_DAYS="${BACKUP_RETAIN_DAYS:-14}"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
FILE="$DIR/gemi-$STAMP.sql.gz"

log() { printf '[gemi-backup] %s %s\n' "$(date -u +%FT%TZ)" "$*"; }

mkdir -p "$DIR"
umask 077
docker exec gemi-db pg_dump --username=gemi --dbname=gemi --clean --if-exists | gzip -9 > "$FILE.tmp"

SIZE="$(wc -c < "$FILE.tmp")"
if [ "$SIZE" -lt 1024 ]; then
  rm -f "$FILE.tmp"
  log "FAILED: dump is only $SIZE bytes"
  exit 1
fi
mv "$FILE.tmp" "$FILE"
log "saved $FILE ($SIZE bytes)"

find "$DIR" -name 'gemi-*.sql.gz' -mtime +"$KEEP_DAYS" -delete
log "removed backups older than $KEEP_DAYS days"
