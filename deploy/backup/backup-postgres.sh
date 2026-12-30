#!/usr/bin/env bash
# RelayForge PostgreSQL backup (Phase 4 / RF-016).
#
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/relayforge \
#   BACKUP_DIR=/var/backups/relayforge ./deploy/backup/backup-postgres.sh
#
# Produces a custom-format dump + SHA-256 sidecar, verifies the archive is
# listable, then applies age-based and count-based retention. Run on a schedule
# (cron/systemd timer) from a host that has pg_dump/pg_restore installed
# (postgresql-client-16). For the docker-compose deployment:
#   docker compose -f docker-compose.prod.yml exec -T postgres \
#     pg_dump -U relayforge -d relayforge --format=custom --no-owner --no-privileges > backup.dump
set -euo pipefail

DATABASE_URL="${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
RETENTION_COUNT="${BACKUP_RETENTION_COUNT:-30}"
PG_DUMP_BIN="${PG_DUMP_BIN:-pg_dump}"
PG_RESTORE_BIN="${PG_RESTORE_BIN:-pg_restore}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
FILE="$BACKUP_DIR/relayforge-${STAMP}.dump"

"$PG_DUMP_BIN" --format=custom --no-owner --no-privileges --compress=6 \
  --file="$FILE" "$DATABASE_URL"
sha256sum "$FILE" | awk '{print $1}' > "$FILE.sha256"

# A dump that cannot be listed is not a usable backup: fail before retention runs.
"$PG_RESTORE_BIN" --list "$FILE" >/dev/null

# Retention: remove dumps older than RETENTION_DAYS, then keep only the newest
# RETENTION_COUNT dumps (with their checksum sidecars).
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'relayforge-*.dump*' -mtime +"$RETENTION_DAYS" -delete
mapfile -t dumps < <(ls -1t "$BACKUP_DIR"/relayforge-*.dump 2>/dev/null || true)
if [ "${#dumps[@]}" -gt "$RETENTION_COUNT" ]; then
  for old in "${dumps[@]:$RETENTION_COUNT}"; do
    rm -f "$old" "$old.sha256"
  done
fi

echo "backup=$FILE sha256=$(cat "$FILE.sha256") bytes=$(stat -c%s "$FILE") retained=$(find "$BACKUP_DIR" -maxdepth 1 -name 'relayforge-*.dump' | wc -l)"
