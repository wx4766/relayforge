#!/usr/bin/env bash
# RelayForge PostgreSQL restore (Phase 4 / RF-016).
#
# Usage:
#   ./deploy/backup/restore-postgres.sh <dump-file> <target-database-url>
#
# Verifies the SHA-256 sidecar, then restores the custom-format dump into a
# NEW/empty target database in a single transaction (`--clean --if-exists`
# makes reruns idempotent). After restoring, apply migrations (should be a
# no-op on a backup taken at the current schema) and run the restore drill
# checks (scripts/backup-restore-drill.mjs).
set -euo pipefail

DUMP_FILE="${1:?usage: restore-postgres.sh <dump-file> <target-database-url>}"
TARGET_URL="${2:?usage: restore-postgres.sh <dump-file> <target-database-url>}"
PG_RESTORE_BIN="${PG_RESTORE_BIN:-pg_restore}"

[ -f "$DUMP_FILE" ] || { echo "dump not found: $DUMP_FILE" >&2; exit 1; }
if [ -f "$DUMP_FILE.sha256" ]; then
  expected="$(awk '{print $1}' "$DUMP_FILE.sha256")"
  actual="$(sha256sum "$DUMP_FILE" | awk '{print $1}')"
  if [ "$expected" != "$actual" ]; then
    echo "checksum mismatch for $DUMP_FILE (expected $expected, got $actual)" >&2
    exit 1
  fi
fi

"$PG_RESTORE_BIN" --no-owner --no-privileges --clean --if-exists \
  --single-transaction --dbname="$TARGET_URL" "$DUMP_FILE"
echo "restored $DUMP_FILE into target database"
