# Backup & restore runbook (Phase 4 / RF-016)

RelayForge has two stateful assets:

1. **PostgreSQL** — the source of truth for principals, projects, messages,
   artifacts metadata, patches, verifications, decisions, audit events, etc.
2. **S3-compatible object storage** — immutable artifact bytes addressed by
   `storage_key` (`projects/{projectId}/artifacts/{artifactId}`) plus one-time
   `projects/{projectId}/staging/{artifactId}` objects.

Recovery objective: restore PostgreSQL into a fresh instance and re-point the
API/worker at the same (or a replicated) bucket, then verify a business
read/write flow. Backups must include **both**; a database-only backup cannot
serve artifact downloads.

## 1. PostgreSQL

Scripts: `deploy/backup/backup-postgres.sh`, `deploy/backup/restore-postgres.sh`.
Requires PostgreSQL 16 client tools (`pg_dump`, `pg_restore`, `sha256sum`).

```bash
# Backup (custom format, checksum sidecar, verified listable, retention)
DATABASE_URL=postgresql://relayforge:PASS@db:5432/relayforge \
BACKUP_DIR=/var/backups/relayforge BACKUP_RETENTION_DAYS=14 BACKUP_RETENTION_COUNT=30 \
./deploy/backup/backup-postgres.sh

# Restore into a NEW database (verifies checksum + single transaction)
./deploy/backup/restore-postgres.sh /var/backups/relayforge/relayforge-<stamp>.dump \
  postgresql://relayforge:PASS@new-db:5432/relayforge_restore
# The `<dump>.sha256` sidecar is mandatory: a missing sidecar fails closed
# (integrity verification cannot be skipped silently). Only for deliberate
# recovery of a legacy dump without a sidecar, pass --allow-missing-checksum.

# Apply migrations against the restored DB; a current dump is already at head
# ("No pending migrations to apply") and older dumps roll forward idempotently.
DATABASE_URL=postgresql://relayforge:PASS@new-db:5432/relayforge_restore \
  node applications/relayforge-engineering/backend/node_modules/prisma/build/index.js \
  migrate deploy --schema applications/relayforge-engineering/backend/prisma/schema.prisma
```

For the Docker deployment, run `pg_dump` inside the database container (or
mount client tools into a backup sidecar) and persist dumps off-host:

```bash
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U relayforge -d relayforge --format=custom --no-owner --no-privileges \
  > relayforge-$(date -u +%Y%m%dT%H%M%SZ).dump
sha256sum relayforge-*.dump > relayforge-$(date -u +%Y%m%dT%H%M%SZ).dump.sha256
```

Retention: the script removes dumps older than `BACKUP_RETENTION_DAYS` and
keeps at most `BACKUP_RETENTION_COUNT` newest dumps (default 14 days / 30
dumps). Copy dumps encrypted off-host (S3 versioning/object lock, restic,
Borg, or your backup platform).

## 2. Object storage (artifacts)

- Enable **bucket versioning** on the artifact bucket. `finalize` promotes a
  verified staging object with a server-side `CopyObject` and records the
  returned version id in `artifacts.storage_version_id`; replaying an old
  presigned PUT to staging can never alter an AVAILABLE object.
- Apply `deploy/s3/lifecycle-policy.json` (abort incomplete multipart uploads
  after 1 day; keep the newest 3 noncurrent versions for 90 days; remove
  expired delete markers). Adjust retention to your audit/legal requirements.
- Replicate or sync the bucket (e.g. `aws s3 sync --delete` to a second
  bucket/region, or the storage vendor's native replication). Backups must be
  taken **before** destructive lifecycle changes, and restored objects must
  keep their original keys/versions.
- Staging objects (`projects/*/staging/*`) are disposable; stale PENDING_UPLOAD
  artifacts are swept by the worker (`ARTIFACT_PENDING_UPLOAD_TTL_SECONDS`,
  default 24h) and their staging objects deleted best-effort.
- Soft-deleted artifacts (`status=DELETED`) have their bytes removed; S3
  versioning/noncurrent retention is the recovery window for accidental deletes.
- After restoring a bucket from backup, spot-check that every AVAILABLE
  artifact referenced in PostgreSQL has an object and matching SHA-256
  (the restore drill reports counts and verifies a sampled artifact).

## 3. Restore drill (reproducible)

`node scripts/backup-restore-drill.mjs` automates a full drill:

1. dumps the source database with `pg_dump` (or `docker exec` when
   `DRILL_PG_CONTAINER` is set and client binaries are absent),
2. restores into a fresh database with checksum verification,
3. compares migration history, table count and per-table row counts,
4. starts the built API against the restored database and performs a real
   login + write + read + artifact download check (when `DRILL_VERIFY_*` env
   is provided),
5. prints a signed-off summary and exits non-zero on any mismatch.

See `docs/development/phase4-production-readiness.md` §Backup restore drill for
the executed evidence and measured row counts.

## 4. Scheduled backup + offsite archive (P1-4)

Two scripts close the cron gap:

- `backup-scheduled.sh` — sources `BACKUP_ENV_FILE` (default
  `/etc/relayforge/backup.env`), takes a non-blocking `flock` (an overlapping
  run logs `another backup is already running ... skipping` and exits 0),
  runs `backup-postgres.sh`, then archives the new dump with
  `offsite-archive.sh`. Any failure exits non-zero; optional `BACKUP_POST_HOOK`
  runs after success.
- `offsite-archive.sh <dump>` — verifies the dump + `.sha256` sidecar locally,
  uploads both, and re-reads the remote copy to compare SHA-256. Supported
  `OFFSITE_DEST` forms:

  | Form | Transport | Verification |
  |---|---|---|
  | `s3://bucket/prefix` | `aws s3 cp` (SSE default `AES256`; `OFFSITE_S3_SSE=` empty disables; optional `OFFSITE_S3_STORAGE_CLASS`) | `aws s3 cp - \| sha256sum` |
  | `user@host:/path/` | `rsync -a --partial` over SSH | remote `sha256sum` over SSH |
  | `/abs/path` or `file:///abs/path` | `cp -p` (local/mounted offsite disk) | local `sha256sum` |

  `OFFSITE_VERIFY=1` (default) fails closed on checksum mismatch. Output:
  `offsite=<dest> sha256=<hex> bytes=<n> verified=<1|0>`.

Install the cron entry and env file as documented in
`deploy/backup/relayforge-backup.cron`:

```bash
sudo cp deploy/backup/relayforge-backup.cron /etc/cron.d/relayforge-backup
sudo install -m 600 /dev/null /etc/relayforge/backup.env
# edit /etc/relayforge/backup.env: DATABASE_URL, BACKUP_DIR, OFFSITE_DEST, ...
sudo systemctl reload cron
```

Minimal `/etc/relayforge/backup.env`:

```bash
DATABASE_URL=postgresql://relayforge:PASS@db:5432/relayforge
BACKUP_DIR=/var/backups/relayforge
BACKUP_RETENTION_DAYS=14
BACKUP_RETENTION_COUNT=30
OFFSITE_DEST=s3://my-backup-bucket/relayforge/db
OFFSITE_VERIFY=1
# OFFSITE_S3_SSE=AES256
# OFFSITE_S3_STORAGE_CLASS=STANDARD_IA
# BACKUP_POST_HOOK='echo relayforge backup ok | mail -s "backup ok" ops@example.com'
```

Operational details and failure handling are covered in
`docs/development/ops-runbook.md` §3.
