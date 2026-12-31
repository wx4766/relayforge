#!/usr/bin/env bash
# RelayForge scheduled backup wrapper (P1-4).
#
# Runs the PostgreSQL backup (dump + checksum + retention), then archives the
# new dump offsite with checksum verification. Safe for cron: takes a
# non-blocking flock, loads an environment file, and fails non-zero so cron /
# monitoring can alert.
#
# Usage (cron):
#   /opt/relayforge/deploy/backup/backup-scheduled.sh
#
# Environment (or BACKUP_ENV_FILE, default /etc/relayforge/backup.env):
#   DATABASE_URL             required by backup-postgres.sh
#   BACKUP_DIR               local dump directory (default ./backups)
#   BACKUP_RETENTION_DAYS    default 14
#   BACKUP_RETENTION_COUNT   default 30
#   OFFSITE_DEST             required by offsite-archive.sh (s3:// / user@host:/path / /path)
#   OFFSITE_VERIFY           default 1
#   BACKUP_LOCK_FILE         default /var/lock/relayforge-backup.lock
#   BACKUP_ENV_FILE          optional env file sourced before running (0600)
#   BACKUP_POST_HOOK         optional command run after success (e.g. alert/log push)
#
# Example crontab (daily 02:15 UTC, log rotated by logrotate):
#   15 2 * * * /opt/relayforge/deploy/backup/backup-scheduled.sh >> /var/log/relayforge-backup.log 2>&1
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${BACKUP_ENV_FILE:-/etc/relayforge/backup.env}"
if [ -f "$ENV_FILE" ]; then
  # Export everything from the env file so child scripts (backup/offsite) inherit it.
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

log() {
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [relayforge-backup] $*"
}

: "${DATABASE_URL:?DATABASE_URL is required (set it in the environment or BACKUP_ENV_FILE)}"
: "${OFFSITE_DEST:?OFFSITE_DEST is required for offsite archival}"

LOCK_FILE="${BACKUP_LOCK_FILE:-/var/lock/relayforge-backup.lock}"
mkdir -p "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "another backup is already running (lock: $LOCK_FILE); skipping"
  exit 0
fi

BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"

log "starting PostgreSQL backup into $BACKUP_DIR"
backup_output="$("$SCRIPT_DIR/backup-postgres.sh")"
log "$backup_output"

dump_file="$(printf '%s\n' "$backup_output" | sed -n 's/^backup=\([^ ]*\).*/\1/p' | tail -n 1)"
if [ -z "$dump_file" ] || [ ! -f "$dump_file" ]; then
  log "ERROR: backup script did not report a usable dump file"
  exit 1
fi

log "archiving $dump_file offsite to $OFFSITE_DEST"
offsite_output="$("$SCRIPT_DIR/offsite-archive.sh" "$dump_file")"
log "$offsite_output"

if [ -n "${BACKUP_POST_HOOK:-}" ]; then
  log "running post-backup hook"
  bash -c "$BACKUP_POST_HOOK"
fi

log "backup complete: $offsite_output"
