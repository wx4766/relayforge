#!/usr/bin/env node
/**
 * One-command local demo (Phase 2, D-03).
 *
 * Starts PostgreSQL + s3mock (docker compose), applies migrations, builds the
 * workspace (backend + console), launches the backend with the built console
 * served single-origin, seeds the demo workspace over HTTP, then runs the
 * delivery worker and the demo Agent loop. Ctrl+C stops the app processes and
 * leaves the data containers running (`pnpm db:down` stops them).
 */
import { spawn, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.PORT ?? '3000';

const env = {
  ...process.env,
  DATABASE_URL:
    process.env.DATABASE_URL ?? 'postgresql://relayforge:relayforge@localhost:5432/relayforge',
  POSTGRES_USER: process.env.POSTGRES_USER ?? 'relayforge',
  POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD ?? 'relayforge',
  POSTGRES_DB: process.env.POSTGRES_DB ?? 'relayforge',
  POSTGRES_PORT: process.env.POSTGRES_PORT ?? '5432',
  S3_PORT: process.env.S3_PORT ?? '9000',
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET ?? 'relayforge-demo-jwt-secret-0123456789abcdef',
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
  S3_REGION: process.env.S3_REGION ?? 'us-east-1',
  S3_BUCKET: process.env.S3_BUCKET ?? 'relayforge-artifacts',
  S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? 'relayforge',
  S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? 'relayforge-dev-secret',
  S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE ?? 'true',
  S3_AUTO_CREATE_BUCKET: process.env.S3_AUTO_CREATE_BUCKET ?? 'true',
  PORT: port,
  FRONTEND_DIST_DIR:
    process.env.FRONTEND_DIST_DIR ?? 'applications/relayforge-engineering/frontend/dist',
  WORKER_POLL_INTERVAL_MS: process.env.WORKER_POLL_INTERVAL_MS ?? '1000',
};

const children = [];
let shuttingDown = false;

function run(command, args) {
  console.log(`\n[demo:up] $ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`);
  }
}

async function waitFor(label, check, { attempts = 60, delayMs = 1000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      if (await check()) {
        console.log(`[demo:up] ${label} ready`);
        return;
      }
    } catch {
      // retry until the deadline
    }
    if (attempt === attempts) {
      throw new Error(`${label} was not ready after ${attempts} attempts`);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
  }
}

function startChild(label, args) {
  console.log(`[demo:up] starting ${label}: node ${args.join(' ')}`);
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`[demo:up] ${label} exited (code=${code}, signal=${signal})`);
    }
  });
  children.push({ label, child });
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(exitCode), 600);
}

process.on('SIGINT', () => {
  console.log('\n[demo:up] stopping backend / worker / demo agent…');
  shutdown(0);
});
process.on('SIGTERM', () => shutdown(0));

async function main() {
  run('docker', ['compose', 'up', '-d', 'postgres', 's3mock']);
  await waitFor(
    'PostgreSQL',
    () => {
      const result = spawnSync(
        'docker',
        [
          'exec',
          'relayforge-postgres',
          'pg_isready',
          '-U',
          env.POSTGRES_USER,
          '-d',
          env.POSTGRES_DB,
        ],
        { stdio: 'ignore' },
      );
      return result.status === 0;
    },
    { attempts: 45 },
  );
  await waitFor(
    's3mock',
    async () => {
      const response = await fetch(env.S3_ENDPOINT);
      return response.status > 0;
    },
    { attempts: 30, delayMs: 800 },
  );

  run('pnpm', ['--filter', '@relayforge/engineering-backend', 'run', 'prisma:migrate:deploy']);
  run('pnpm', ['build']);

  startChild('backend', ['applications/relayforge-engineering/backend/dist/main.js']);
  await waitFor(
    'backend /api/v1/health',
    async () => {
      const response = await fetch(`http://localhost:${port}/api/v1/health`);
      return response.ok;
    },
    { attempts: 60, delayMs: 500 },
  );

  run(process.execPath, ['scripts/demo-seed.mjs']);

  startChild('worker', ['applications/relayforge-engineering/backend/dist/worker.js']);
  startChild('demo-agent', ['scripts/demo-agent.mjs']);

  console.log('');
  console.log('[demo:up] ready');
  console.log(`  Console : http://localhost:${port}/`);
  console.log('  Login   : demo@relayforge.local / RelayForge-demo-2026');
  console.log('[demo:up] Ctrl+C stops backend, worker and demo agent (data containers stay up).');
}

main().catch((error) => {
  console.error(`[demo:up] ${error instanceof Error ? error.message : String(error)}`);
  shutdown(1);
});
