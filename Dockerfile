# RelayForge production image (Phase 4).
#
# Targets:
#   build   — installs the workspace, builds all libraries/backend/frontend
#             and produces a pruned production deployment under /out.
#   runtime — the API + worker + migrate image (single artifact); the worker
#             runs `node dist/worker.js`, migrations run `scripts/migrate-all.mjs`
#             over the split ACK Core / Domain Pack directories with the bundled
#             Prisma CLI.
#
# The console is built in the build stage and served by the API through
# FRONTEND_DIST_DIR (single-origin deployment behind the TLS reverse proxy).

# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build

ARG NPM_REGISTRY=https://registry.npmjs.org/

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true

RUN corepack enable && corepack prepare pnpm@12.16.1 --activate \
 && pnpm config set registry "${NPM_REGISTRY}"

WORKDIR /app

COPY . .
# Install, build and prune the production deployment in one layer: this avoids
# duplicating the full workspace node_modules across several layers (important
# for vfs/small-disk builders) while keeping the build fully reproducible from
# the lockfile.
RUN pnpm install --frozen-lockfile \
 && pnpm build \
 && pnpm --filter @relayforge/engineering-backend deploy --prod /out \
 && pnpm store prune

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    FRONTEND_DIST_DIR=/app/frontend-dist

WORKDIR /app

COPY --from=build --chown=node:node /out ./
COPY --from=build --chown=node:node /app/applications/relayforge-engineering/frontend/dist ./frontend-dist
COPY --from=build --chown=node:node /app/scripts/migrate-all.mjs ./scripts/migrate-all.mjs
COPY --from=build --chown=node:node /app/domain-packs ./domain-packs

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/v1/health/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/main.js"]
