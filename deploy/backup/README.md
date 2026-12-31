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

See `docs/development/phase4-readiness-record.md` §Backup restore drill for the
executed evidence and measured row counts.
