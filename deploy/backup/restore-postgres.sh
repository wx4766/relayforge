#!/usr/bin/env bash
# RelayForge PostgreSQL restore (Phase 4 / RF-016).
#
# Usage:
#   ./deploy/backup/restore-postgres.sh <dump-file> <target-database-url> [--allow-missing-checksum]
#
# Verifies the SHA-256 sidecar, then restores the custom-format dump into a
# NEW/empty target database in a single transaction (`--clean --if-exists`
# makes reruns idempotent). After restoring, apply migrations (should be a
# no-op on a backup taken at the current schema) and run the restore drill
# checks (scripts/backup-restore-drill.mjs).
#
# The checksum sidecar is mandatory (RF-017 #3): a missing `<dump>.sha256`
# fails closed so a deleted/corrupted sidecar cannot silently disable
# integrity verification. Pass `--allow-missing-checksum` only for deliberate
# manual recovery of a legacy backup that never had a sidecar.
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "usage: restore-postgres.sh <dump-file> <target-database-url> [--allow-missing-checksum]" >&2
  exit 1
fi

DUMP_FILE="$1"
TARGET_URL="$2"
ALLOW_MISSING_CHECKSUM=0
shift 2
for arg in "$@"; do
  case "$arg" in
    --allow-missing-checksum) ALLOW_MISSING_CHECKSUM=1 ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done
PG_RESTORE_BIN="${PG_RESTORE_BIN:-pg_restore}"

[ -f "$DUMP_FILE" ] || { echo "dump not found: $DUMP_FILE" >&2; exit 1; }
if [ -f "$DUMP_FILE.sha256" ]; then
  expected="$(awk '{print $1}' "$DUMP_FILE.sha256")"
  actual="$(sha256sum "$DUMP_FILE" | awk '{print $1}')"
  if [ "$expected" != "$actual" ]; then
    echo "checksum mismatch for $DUMP_FILE (expected $expected, got $actual)" >&2
    exit 1
  fi
elif [ "$ALLOW_MISSING_CHECKSUM" -eq 1 ]; then
  echo "WARNING: checksum sidecar $DUMP_FILE.sha256 is missing; proceeding because --allow-missing-checksum was given" >&2
else
  echo "checksum sidecar missing: $DUMP_FILE.sha256 (refusing to restore without integrity verification; pass --allow-missing-checksum to override)" >&2
  exit 1
fi

"$PG_RESTORE_BIN" --no-owner --no-privileges --clean --if-exists \
  --single-transaction --dbname="$TARGET_URL" "$DUMP_FILE"
echo "restored $DUMP_FILE into target database"
