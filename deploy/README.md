# RelayForge production deployment package (Phase 4)

This directory (plus the root `Dockerfile`, `.dockerignore` and
`docker-compose.prod.yml`) is the self-hosted deployment package for RelayForge:
one production image (API + worker + migration CLI), PostgreSQL, a TLS reverse
proxy, controlled secret injection, S3-compatible object storage, observability
and backup/restore tooling.

## Topology

```text
          HTTPS (443) / HTTP->HTTPS (80)
                    │
              nginx (TLS termination, security headers, 4m body cap)
                    │  http://api:3000
       ┌────────────┴─────────────┐
       │                          │
  relayforge-api             relayforge-worker        postgres:16 (volume)
  (serves built console,     (outbox/delivery,
   REST + health probes)      lease expiry, sweeps)
       │                          │
       └────────────┬─────────────┘
                    │
       external S3-compatible object storage (versioning required)
                    │
       optional OTel Collector (traces/metrics/logs) → backends
```

`relayforge-migrate` runs `scripts/migrate-all.mjs` (split ACK Core / Domain Pack directories, native `prisma migrate deploy`) once per deployment before API
and worker start (`depends_on: service_completed_successfully`).

## Image

`Dockerfile` is multi-stage:

- **build**: installs the pnpm workspace from the lockfile, builds every
  package/backend/frontend, then produces a pruned production deployment with
  `pnpm --filter @relayforge/engineering-backend deploy --prod /out`
  (`@prisma/client` and the Prisma CLI are included so the same image can run
  migrations at deploy time).
- **runtime**: `node:22-bookworm-slim`, non-root `node` user, production
  dependencies only, console static assets at `/app/frontend-dist`, health check
  against `/api/v1/health/ready` (the compose `worker` service disables this
  inherited check because it does not serve HTTP; worker health is observed via
  the API at `/api/v1/health/worker`). Runs as API (`node dist/main.js`), worker
  (`node dist/worker.js`) or migrations
  (`node scripts/migrate-all.mjs`).

```bash
# Build (override the npm registry when needed)
docker build --build-arg NPM_REGISTRY=https://registry.npmjs.org/ -t relayforge:latest .
```

The image contains no secrets and no `.env`; configuration is injected at run
time (environment + `_FILE` secrets).

## First deployment

1. **Prepare secrets** — follow `deploy/secrets/README.md` to write the files
   under `deploy/secrets/` (gitignored). The `database_url` secret must embed
   the same password as `postgres_password`. Compose `file:` secrets keep the
   host owner/mode and the container runs as uid 1000, so `chown 1000:1000`
   and `chmod 440` every secret file (a root-only 0600 file fails at startup
   with EACCES).
2. **TLS certificates** — place `fullchain.pem` and `privkey.pem` in
   `deploy/certs/` (gitignored). Point your DNS/DDNS name at the host and allow
   inbound 80/443. HTTP-01 challenges are served from `/var/www/certbot`.
3. **Object storage** — provision an S3-compatible bucket (MinIO, Ceph RGW,
   AWS S3, cloud vendor). Configure:
   - **bucket versioning enabled** (required for immutable version ids and
     noncurrent-version retention);
   - bucket policy least-privilege: `s3:GetObject`, `s3:PutObject`,
     `s3:DeleteObject`, `s3:ListBucket`, `s3:GetBucketVersioning`,
     `s3:GetBucketLocation` on the bucket; multipart uploads if you enable
     resumable multipart uploads later;
   - apply `deploy/s3/lifecycle-policy.json` (abort incomplete multipart
     uploads after 1 day, keep the newest 3 noncurrent versions for 90 days,
     remove expired delete markers) — adjust retention to your audit policy;
   - `S3_AUTO_CREATE_BUCKET` is `false` in production; pre-create the bucket and
     confirm `GET /api/v1/health/dependencies` reports
     `objectStorage.versioning = "Enabled"`.
4. **Environment** — export the non-secret deployment variables expected by
   `docker-compose.prod.yml` (in a host `.env` or your orchestrator):
   `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`,
   `POSTGRES_USER`, `POSTGRES_DB`, `CONSOLE_BASE_URL`,
   `GITHUB_ALLOWED_REPOSITORIES`, optional `OTEL_*`, rate-limit/verification
   policies.
5. **Start**:

   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   docker compose -f docker-compose.prod.yml ps          # migrate exited 0; api healthy
   docker compose -f docker-compose.prod.yml logs -f api worker
   ```

6. **Bootstrap the first admin** (idempotent, only when the organization does
   not exist yet):

   ```bash
   docker compose -f docker-compose.prod.yml run --rm api \
     node dist/cli/bootstrap.js --email admin@example.com --password '<strong>' \
     --org-name 'My Org' --org-slug my-org
   ```

   See `docs/development/production-deployment.md` for the full runbook
   (post-deploy verification, upgrades, migration policy, backups, observability
   wiring and incident checks).

## Secrets & TLS

- Secrets are Docker secrets mounted under `/run/secrets/*` and resolved by the
  backend through the allowlisted `<NAME>_FILE` convention. Explicit environment
  variables win; unreadable files fail startup; empty files leave optional
  values unset (e.g. GitHub integration stays disabled). Because `file:`
  secrets are bind-mounted with their host permissions and the runtime image
  runs as the non-root `node` user (uid/gid 1000), secret files must be owned
  by `1000:1000` and readable by that user (`0440`).
- For an external secret manager, mount each secret as a file and keep the same
  `_FILE` variables (no code change required).
- `deploy/nginx/relayforge.conf` terminates TLS 1.2/1.3 with HSTS,
  `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy` and
  `Permissions-Policy`, redirects 80→443, caps request bodies at 4 MiB (artifact
  bytes go directly to S3 via presigned URLs) and sets `X-Forwarded-For` for the
  API (`TRUST_PROXY=1` trusts exactly the nginx hop for rate-limit IPs).
- Validate configuration changes with:

  ```bash
  docker run --rm --add-host api:127.0.0.1 \
    -v "$PWD/deploy/nginx/relayforge.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$PWD/deploy/certs:/etc/nginx/certs:ro" \
    nginx:1.27-alpine nginx -t
  ```

## Health & readiness

| Probe | Purpose | Behaviour |
|---|---|---|
| `GET /api/v1/health/live` | liveness | process alive; never touches dependencies; use for container liveness |
| `GET /api/v1/health/ready` | readiness | DB reachable + migration table present + no unfinished migrations; 503 otherwise; use for load-balancer/container readiness |
| `GET /api/v1/health/dependencies` | diagnostics | database, object storage (with bucket versioning status), GitHub — reported separately; non-critical outages do not gate traffic |
| `GET /api/v1/health/worker` | worker health | outbox backlog/DLQ, delivery backlog/DLQ, inbox pending/age, lease health, last success time; `degraded` on DLQ, backlog over threshold, inbox age over threshold or overdue leases; 503 if DB unavailable |

Worker health thresholds: `WORKER_HEALTH_MAX_BACKLOG` (default 100) and
`WORKER_HEALTH_MAX_INBOX_AGE_SECONDS` (default 300).

## Observability

- Set `OTEL_ENABLED=true` with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at an OTel
  Collector (see `deploy/observability/otel-collector.yaml`); traces, metrics
  and logs are pushed over OTLP/HTTP. Logs are structured single-line JSON with
  `traceId`/`requestId` context and are also exported as OTel log records.
- **Real Collector + Prometheus overlay**: add
  `-f deploy/observability/docker-compose.observability.yml` to the compose
  command to run `otel-collector` (OTLP `:4318/:4317`, Prometheus exporter
  `:8889`) and `prometheus` (`:9090`, loading `prometheus.yml` +
  `prometheus-alerts.yml` 10 rules) on the `backend` network. Requires
  `TRACE_BACKEND_ENDPOINT` (and optionally `TRACE_BACKEND_AUTH_HEADER`); see
  `deploy/observability/README.md` for verification and troubleshooting.
- Optionally expose `OTEL_METRICS_PROMETHEUS_PORT` for direct Prometheus
  scraping, and load `deploy/observability/prometheus-alerts.yml`.
- Without a Collector, the API health probes and structured JSON logs still
  provide the operational signals used in the runbook.

## Backups & lifecycle

See `deploy/backup/README.md`: PostgreSQL custom-format dumps with SHA-256
sidecars and retention (`backup-postgres.sh` / `restore-postgres.sh`), artifact
bucket replication/versioning guidance, `deploy/s3/lifecycle-policy.json`, and
the automated `scripts/backup-restore-drill.mjs`.
For unattended operation install `deploy/backup/relayforge-backup.cron` (runs
`backup-scheduled.sh`, which dumps, archives offsite via `offsite-archive.sh`
to S3 / rsync-over-SSH / local path and verifies the remote checksum, guarded
by a non-blocking `flock`).

## Operations (DLQ replay + runbook)

Dead-lettered outbox events and deliveries can be inspected and replayed by a
human `PROJECT_ADMIN` (`ack.ops.manage`, agent calls return 403
`HUMAN_REQUIRED`):

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/projects/{projectId}/ops/dead-letters?limit=50` | dead-letter counts + outbox/delivery rows (limit 1..200) |
| `POST /api/v1/projects/{projectId}/ops/dead-letters/replay` | replay selected ids; `Idempotency-Key` supported; audited per replayed row (`ops.dlq.replayed`) |

See `docs/development/ops-runbook.md` for the alert → diagnose → replay →
verify procedure, scheduled backup verification and KPI inspection.

## Local production smoke (without Docker Compose)

The image can also be exercised directly against a local PostgreSQL and
S3-compatible server (see `docs/development/phase4-readiness-record.md`):

```bash
docker run -d --name relayforge-prod-smoke --env-file .env.production -p 3100:3000 relayforge:latest
curl -fsS http://127.0.0.1:3100/api/v1/health/ready
```
