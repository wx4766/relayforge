#!/usr/bin/env bash
# RelayForge offsite backup archive (P1-4).
#
# Uploads a verified PostgreSQL dump + its `.sha256` sidecar to an offsite
# destination and verifies the remote checksum before reporting success.
#
# Usage:
#   OFFSITE_DEST=s3://my-backup-bucket/relayforge/db \
#   ./deploy/backup/offsite-archive.sh /var/backups/relayforge/relayforge-<stamp>.dump
#
# Supported OFFSITE_DEST forms:
#   s3://bucket/prefix              AWS CLI (`aws s3 cp`), optional SSE
#   user@host:/path/ or rsync://... rsync over SSH (with remote sha256sum check)
#   /absolute/path or file:///path  local/mounted offsite directory (checksum check)
#
# Environment:
#   OFFSITE_DEST             required destination (see above)
#   OFFSITE_VERIFY           "1" (default) verify remote checksum; "0" skips
#   OFFSITE_S3_SSE           server-side encryption for S3 uploads (default AES256)
#   OFFSITE_S3_STORAGE_CLASS storage class for S3 uploads (optional)
#   AWS_CLI                  aws binary (default aws)
#   RSYNC_BIN / SSH_BIN      rsync / ssh binaries (default rsync / ssh)
#
# Fail-closed rules: the dump must exist, its `.sha256` sidecar must exist and
# match the local bytes, and (unless OFFSITE_VERIFY=0) the uploaded copy is
# checked against the local SHA-256 before exiting 0.
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: offsite-archive.sh <dump-file>" >&2
  exit 1
fi

DUMP_FILE="$1"
OFFSITE_DEST="${OFFSITE_DEST:?OFFSITE_DEST is required}"
OFFSITE_VERIFY="${OFFSITE_VERIFY:-1}"
OFFSITE_S3_SSE="${OFFSITE_S3_SSE-AES256}"
OFFSITE_S3_STORAGE_CLASS="${OFFSITE_S3_STORAGE_CLASS:-}"
AWS_CLI="${AWS_CLI:-aws}"
RSYNC_BIN="${RSYNC_BIN:-rsync}"
SSH_BIN="${SSH_BIN:-ssh}"

[ -f "$DUMP_FILE" ] || { echo "dump not found: $DUMP_FILE" >&2; exit 1; }
SIDECAR="$DUMP_FILE.sha256"
[ -f "$SIDECAR" ] || { echo "checksum sidecar missing: $SIDECAR" >&2; exit 1; }

expected="$(awk '{print $1}' "$SIDECAR")"
actual="$(sha256sum "$DUMP_FILE" | awk '{print $1}')"
if [ "$expected" != "$actual" ]; then
  echo "checksum mismatch for $DUMP_FILE (expected $expected, got $actual)" >&2
  exit 1
fi

remote_checksum() {
  case "$1" in
    s3://*)
      "$AWS_CLI" s3 cp "$1" - --only-show-errors 2>/dev/null | sha256sum | awk '{print $1}'
      ;;
    file://*|/*)
      local path="${1#file://}"
      sha256sum "$path" | awk '{print $1}'
      ;;
    *)
      local host="${1%%:*}"
      local path="${1#*:}"
      "$SSH_BIN" "$host" "sha256sum '$path'" | awk '{print $1}'
      ;;
  esac
}

case "$OFFSITE_DEST" in
  s3://*)
    dest_base="${OFFSITE_DEST%/}"
    remote_dump="$dest_base/$(basename "$DUMP_FILE")"
    remote_sidecar="$remote_dump.sha256"
    aws_args=(s3 cp --only-show-errors)
    if [ -n "$OFFSITE_S3_SSE" ]; then
      aws_args+=(--sse "$OFFSITE_S3_SSE")
    fi
    if [ -n "$OFFSITE_S3_STORAGE_CLASS" ]; then
      aws_args+=(--storage-class "$OFFSITE_S3_STORAGE_CLASS")
    fi
    "$AWS_CLI" "${aws_args[@]}" "$DUMP_FILE" "$remote_dump"
    "$AWS_CLI" "${aws_args[@]}" "$SIDECAR" "$remote_sidecar"
    ;;
  file://*|/*)
    dest_dir="${OFFSITE_DEST#file://}"
    mkdir -p "$dest_dir"
    cp -p "$DUMP_FILE" "$dest_dir/$(basename "$DUMP_FILE")"
    cp -p "$SIDECAR" "$dest_dir/$(basename "$SIDECAR")"
    remote_dump="$dest_dir/$(basename "$DUMP_FILE")"
    ;;
  *:*)
    dest_base="${OFFSITE_DEST%/}"
    remote_dump="$dest_base/$(basename "$DUMP_FILE")"
    remote_sidecar="$remote_dump.sha256"
    "$RSYNC_BIN" -a --partial "$DUMP_FILE" "$SIDECAR" "$dest_base/"
    ;;
  *)
    echo "unsupported OFFSITE_DEST: $OFFSITE_DEST (use s3://, user@host:/path, or /path)" >&2
    exit 1
    ;;
esac

if [ "$OFFSITE_VERIFY" = "1" ]; then
  remote_actual="$(remote_checksum "$remote_dump")"
  if [ "$remote_actual" != "$expected" ]; then
    echo "offsite checksum mismatch for $remote_dump (expected $expected, got $remote_actual)" >&2
    exit 1
  fi
fi

echo "offsite=$remote_dump sha256=$expected bytes=$(stat -c%s "$DUMP_FILE") verified=$OFFSITE_VERIFY"
