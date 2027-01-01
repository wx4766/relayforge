# Deployment secrets (not committed)

`docker-compose.prod.yml` mounts each file below as a Docker secret and passes
its path through the matching `<NAME>_FILE` variable. The backend loads it at
startup (`loadFileSecrets` in `src/env.ts`); explicit environment variables win
over files, unreadable files fail fast, and empty files leave an optional
variable unset. Secret values are never logged.

Only an allowlist of variables is resolved from files (unrelated process
variables ending in `_FILE`, such as IDE integration settings, are ignored):
`DATABASE_URL`, `AUTH_JWT_SECRET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`,
`GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, `VERIFICATION_TRUSTED_RUNNERS`,
`POSTGRES_PASSWORD`.

Create the directory and files once on the deployment host. `deploy/secrets/*`
and `deploy/certs/*` are gitignored.

> **Ownership matters.** Compose `file:` secrets are bind-mounted into the
> container with the host file's owner and mode, and the production image runs
> as the non-root `node` user (uid/gid `1000`). A `root:root 0600` file is
> unreadable inside the container and the API/worker/migrate fail fast at
> startup with `EACCES ... /run/secrets/...`. After writing the files, make
> them owned by `1000:1000` and readable only by that owner/group
> (`0400` or `0440`).

| File | Required | Purpose |
|---|---|---|
| `postgres_password` | yes | PostgreSQL superuser/application password (used by the `postgres` container) |
| `database_url` | yes | Full connection URL used by the API, worker and migration job; must embed the same password, e.g. `postgresql://relayforge:<password>@postgres:5432/relayforge` |
| `auth_jwt_secret` | yes | JWT signing key, at least 32 characters (`openssl rand -hex 32`) |
| `s3_access_key` | yes | S3-compatible access key id |
| `s3_secret_key` | yes | S3-compatible secret access key |
| `github_token` | optional | Fine-grained PAT / GitHub App installation token (empty file disables the GitHub gate) |
| `github_webhook_secret` | optional | HMAC secret configured on the GitHub webhook (empty disables webhook processing) |

```bash
mkdir -p deploy/secrets && chmod 700 deploy/secrets
printf '%s\n' "$(openssl rand -base64 32 | tr -d '/+=' | cut -c1-32)" > deploy/secrets/postgres_password
printf '%s\n' "postgresql://relayforge:$(cat deploy/secrets/postgres_password)@postgres:5432/relayforge" > deploy/secrets/database_url
openssl rand -hex 32 > deploy/secrets/auth_jwt_secret
printf '%s\n' "<s3-access-key>"  > deploy/secrets/s3_access_key
printf '%s\n' "<s3-secret-key>"  > deploy/secrets/s3_secret_key
: > deploy/secrets/github_token               # or write a real token
: > deploy/secrets/github_webhook_secret      # or write the webhook secret
# Container runtime user is uid/gid 1000 (`node`); Compose bind-mounts these
# files with their host owner/mode, so root-only 0600 files cause EACCES.
chown 1000:1000 deploy/secrets/*
chmod 440 deploy/secrets/*
```

Verify with `ls -ln deploy/secrets`: every secret file should show
`-r--r----- 1 1000 1000` (the README itself is not mounted).

For external secret managers (Vault, AWS/GCP Secrets Manager, systemd
credentials, Kubernetes secrets), mount each secret as a file and keep using
the same `<NAME>_FILE` variables. When you manage everything as plain
environment variables instead, the `_FILE` mechanism can simply be omitted.

TLS certificates: put `fullchain.pem` and `privkey.pem` in `deploy/certs/`
(mounted read-only into nginx). `deploy/certs/` is gitignored; provision with
certbot/ACME using the HTTP-01 path `/.well-known/acme-challenge/` on port 80.
