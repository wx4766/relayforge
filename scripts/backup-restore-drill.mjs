#!/usr/bin/env node
/**
 * Backup/restore drill (Phase 4 / RF-016).
 *
 * Proves that a PostgreSQL backup of the live schema can be restored into a
 * NEW database and used for real business reads/writes (optionally including
 * an artifact byte download through the S3 driver).
 *
 * Required env:
 *   DRILL_SOURCE_DATABASE_URL  source PostgreSQL URL (backed up read-only)
 * Optional env:
 *   DRILL_ADMIN_DATABASE_URL   maintenance DB URL for CREATE/DROP DATABASE
 *                              (default: same server + port with database "postgres")
 *   DRILL_BACKUP_DIR           where to write the drill dump (default ./backup-drill)
 *   DRILL_PG_CONTAINER         docker container name running PostgreSQL; uses
 *                              pg_dump/pg_restore inside it (no host client tools needed)
 *   DRILL_PG_DUMP_BIN / DRILL_PG_RESTORE_BIN  client binaries (default pg_dump / pg_restore)
 *   DRILL_VERIFY_EMAIL / DRILL_VERIFY_PASSWORD  admin login for the restored API
 *   DRILL_VERIFY_PROJECT_ID    project used for the write check (default: first project)
 *   DRILL_VERIFY_ARTIFACT      "false" to skip the artifact download check
 *   DRILL_VERIFY_ARTIFACT_ID   specific AVAILABLE artifact id to download
 *                              (default: earliest AVAILABLE artifact)
 *   DRILL_KEEP_DATABASE        "true" to keep the restored database for inspection
 *
 * The restored API is started from the built backend (`dist/main.js`) with the
 * restored DATABASE_URL and the caller's storage/observability env; it is shut
 * down after the checks.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require('pg');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendDist = path.join(repoRoot, 'applications/relayforge-engineering/backend/dist/main.js');

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function parseDatabaseUrl(raw) {
  const url = new URL(raw);
  return {
    url,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    host: url.hostname,
    port: url.port || '5432',
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),
  };
}

function urlWithDatabase(raw, database) {
  const url = new URL(raw);
  url.pathname = `/${database}`;
  return url.toString();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed (status ${result.status}): ${String(result.stderr ?? '').trim()}`,
    );
  }
  return String(result.stdout ?? '');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function collectStats(client, databaseLabel) {
  const migrations = (
    await client.query(
      'select migration_name from "_prisma_migrations" where finished_at is not null and rolled_back_at is null order by started_at',
    )
  ).rows.map((row) => row.migration_name);
  const tables = (
    await client.query(
      "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
    )
  ).rows.map((row) => row.table_name);
  const rowCounts = {};
  let totalRows = 0;
  for (const table of tables) {
    const safe = table.replace(/"/g, '""');
    const result = await client.query(`select count(*)::int as count from "${safe}"`);
    const count = result.rows[0]?.count ?? 0;
    rowCounts[table] = count;
    totalRows += count;
  }
  return { database: databaseLabel, migrations, tables, rowCounts, totalRows };
}

function printStats(label, stats) {
  console.log(
    `  ${label}: tables=${stats.tables.length} migrations=${stats.migrations.length} rows=${stats.totalRows}`,
  );
}

function assertSameStats(source, target) {
  if (source.migrations.length !== target.migrations.length) {
    throw new Error('migration history differs after restore');
  }
  if (source.tables.length !== target.tables.length) {
    throw new Error('table count differs after restore');
  }
  for (const table of source.tables) {
    if (!(table in target.rowCounts))
      throw new Error(`restored database is missing table ${table}`);
    if (target.rowCounts[table] !== source.rowCounts[table]) {
      throw new Error(
        `row count mismatch for ${table}: source=${source.rowCounts[table]} target=${target.rowCounts[table]}`,
      );
    }
  }
}

function dumpDatabase({ container, sourceUrl, parsed, dumpFile }) {
  if (container) {
    const fd = openSync(dumpFile, 'w');
    try {
      const result = spawnSync(
        'docker',
        [
          'exec',
          '-e',
          `PGPASSWORD=${parsed.password}`,
          container,
          'pg_dump',
          '-U',
          parsed.username,
          '-d',
          parsed.database,
          '--format=custom',
          '--no-owner',
          '--no-privileges',
          '--compress=6',
        ],
        { stdio: ['ignore', fd, 'pipe'], encoding: 'utf8' },
      );
      if (result.status !== 0) {
        throw new Error(`pg_dump in container failed: ${String(result.stderr ?? '').trim()}`);
      }
    } finally {
      closeSync(fd);
    }
  } else {
    const pgDump = process.env.DRILL_PG_DUMP_BIN ?? 'pg_dump';
    run(pgDump, [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--compress=6',
      `--file=${dumpFile}`,
      sourceUrl,
    ]);
  }
}

function listDump({ container, parsed, dumpFile }) {
  if (container) {
    const fd = openSync(dumpFile, 'r');
    try {
      const result = spawnSync(
        'docker',
        ['exec', '-i', '-e', `PGPASSWORD=${parsed.password}`, container, 'pg_restore', '--list'],
        { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' },
      );
      if (result.status !== 0) {
        throw new Error(`pg_restore --list failed: ${String(result.stderr ?? '').trim()}`);
      }
      return String(result.stdout ?? '');
    } finally {
      closeSync(fd);
    }
  }
  const pgRestore = process.env.DRILL_PG_RESTORE_BIN ?? 'pg_restore';
  return run(pgRestore, ['--list', dumpFile]);
}

function restoreDatabase({ container, parsed, targetDatabase, targetUrl, dumpFile }) {
  if (container) {
    const fd = openSync(dumpFile, 'r');
    try {
      const result = spawnSync(
        'docker',
        [
          'exec',
          '-i',
          '-e',
          `PGPASSWORD=${parsed.password}`,
          container,
          'pg_restore',
          '-U',
          parsed.username,
          '-d',
          targetDatabase,
          '--no-owner',
          '--no-privileges',
          '--clean',
          '--if-exists',
          '--single-transaction',
        ],
        { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' },
      );
      if (result.status !== 0) {
        throw new Error(`pg_restore in container failed: ${String(result.stderr ?? '').trim()}`);
      }
    } finally {
      closeSync(fd);
    }
  } else {
    const pgRestore = process.env.DRILL_PG_RESTORE_BIN ?? 'pg_restore';
    run(pgRestore, [
      '--no-owner',
      '--no-privileges',
      '--clean',
      '--if-exists',
      '--single-transaction',
      `--dbname=${targetUrl}`,
      dumpFile,
    ]);
  }
}

async function startRestoredApi(targetUrl) {
  if (!existsSync(backendDist)) {
    throw new Error(`Built backend not found at ${backendDist}; run "pnpm build" before the drill`);
  }
  const port = await freePort();
  const child = spawn(process.execPath, [backendDist], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: targetUrl,
      PORT: String(port),
      AUTH_JWT_SECRET:
        process.env.AUTH_JWT_SECRET && process.env.AUTH_JWT_SECRET.length >= 32
          ? process.env.AUTH_JWT_SECRET
          : 'relayforge-drill-only-jwt-secret-0123456789abcdef',
      FRONTEND_DIST_DIR: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`restored API exited early (${child.exitCode}): ${output.slice(-1000)}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.ok) break;
    } catch {
      // still starting
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`restored API did not become ready in 30s: ${output.slice(-1000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return {
    baseUrl,
    child,
    output: () => output,
    async stop() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 8000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
  };
}

async function callJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: 'application/json',
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    throw new Error(
      `${options.method ?? 'GET'} ${url} failed with HTTP ${response.status}: ${JSON.stringify(body)}`,
    );
  }
  return body;
}

async function main() {
  const sourceUrl = requireEnv('DRILL_SOURCE_DATABASE_URL');
  const parsed = parseDatabaseUrl(sourceUrl);
  const adminUrl = process.env.DRILL_ADMIN_DATABASE_URL ?? urlWithDatabase(sourceUrl, 'postgres');
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  const targetDatabase = `relayforge_restore_${stamp}_${randomBytes(2).toString('hex')}`;
  const targetUrl = urlWithDatabase(sourceUrl, targetDatabase);
  const backupDir = path.resolve(process.env.DRILL_BACKUP_DIR ?? './backup-drill');
  mkdirSync(backupDir, { recursive: true });
  const dumpFile = path.join(backupDir, `relayforge-drill-${stamp}.dump`);
  const container = process.env.DRILL_PG_CONTAINER || null;

  const sourceClient = new Client({ connectionString: sourceUrl });
  const adminClient = new Client({ connectionString: adminUrl });
  await sourceClient.connect();
  await adminClient.connect();
  let restoredApi = null;
  let targetCreated = false;
  try {
    console.log(`[drill] source database: ${parsed.database} @ ${parsed.host}:${parsed.port}`);
    const sourceStats = await collectStats(sourceClient, parsed.database);
    printStats('source', sourceStats);

    console.log(
      `[drill] dumping to ${dumpFile}${container ? ` (via container ${container})` : ''}`,
    );
    dumpDatabase({ container, sourceUrl, parsed, dumpFile });
    const dumpBuffer = readFileSync(dumpFile);
    const digest = sha256(dumpBuffer);
    const shaFile = `${dumpFile}.sha256`;
    writeFileSync(shaFile, `${digest}  ${path.basename(dumpFile)}\n`);
    const toc = listDump({ container, parsed, dumpFile });
    const tocEntries = toc.split('\n').filter((line) => line.includes(';')).length;
    if (tocEntries < 50) throw new Error(`dump TOC looks incomplete (${tocEntries} entries)`);
    console.log(
      `[drill] backup file=${path.basename(dumpFile)} bytes=${dumpBuffer.length} sha256=${digest} tocEntries=${tocEntries}`,
    );

    await adminClient.query(`CREATE DATABASE "${targetDatabase}"`);
    targetCreated = true;
    console.log(`[drill] created fresh target database ${targetDatabase}`);
    restoreDatabase({ container, parsed, targetDatabase, targetUrl, dumpFile });

    // Re-running migrations on the restored database must be a safe no-op when
    // the backup is at the current schema head.
    const migrate = spawnSync(
      'pnpm',
      ['--filter', '@relayforge/engineering-backend', 'run', 'prisma:migrate:deploy'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: targetUrl },
      },
    );
    if (migrate.status !== 0) {
      throw new Error(`prisma migrate deploy on restored DB failed: ${migrate.stderr}`);
    }
    const migrateOut = `${migrate.stdout}${migrate.stderr}`;
    const migrated = /No pending migrations to apply/.test(migrateOut);
    if (!migrated) {
      throw new Error(
        `restored DB unexpectedly had pending migrations:\n${migrateOut.slice(-800)}`,
      );
    }

    const targetClient = new Client({ connectionString: targetUrl });
    await targetClient.connect();
    try {
      const targetStats = await collectStats(targetClient, targetDatabase);
      printStats('restored', targetStats);
      assertSameStats(sourceStats, targetStats);
      console.log('[drill] stats match: migrations, tables and per-table row counts are identical');

      console.log('[drill] starting built API against the restored database');
      restoredApi = await startRestoredApi(targetUrl);
      const health = await callJson(`${restoredApi.baseUrl}/health/ready`);
      if (health.status !== 'ok') throw new Error(`unexpected readiness status: ${health.status}`);
      console.log(
        `[drill] restored API ready (db=${health.checks.database.status}, migrations=${health.checks.migrations.status})`,
      );

      let apiVerification = 'health-only';
      const email = process.env.DRILL_VERIFY_EMAIL;
      const password = process.env.DRILL_VERIFY_PASSWORD;
      if (email && password) {
        const login = await callJson(`${restoredApi.baseUrl}/auth/login`, {
          method: 'POST',
          body: { email, password },
        });
        const token = login.accessToken;
        const headers = { authorization: `Bearer ${token}` };
        const projectId =
          process.env.DRILL_VERIFY_PROJECT_ID ||
          (await targetClient.query('select id from projects order by created_at asc limit 1'))
            .rows[0]?.id;
        if (!projectId) throw new Error('no project found in restored database for write check');
        const created = await callJson(`${restoredApi.baseUrl}/projects/${projectId}/work-items`, {
          method: 'POST',
          headers,
          body: { title: `restore-drill write ${stamp}`, priority: 'LOW' },
        });
        const readBack = await callJson(
          `${restoredApi.baseUrl}/projects/${projectId}/work-items/${created.id}`,
          { headers },
        );
        if (readBack.id !== created.id || readBack.title !== `restore-drill write ${stamp}`) {
          throw new Error('restored API read-back mismatch for the created work item');
        }
        apiVerification = `write+read ok (workItem=${created.id})`;
        console.log(`[drill] business read/write on restored API: ${apiVerification}`);

        if (process.env.DRILL_VERIFY_ARTIFACT !== 'false') {
          const requestedArtifactId = process.env.DRILL_VERIFY_ARTIFACT_ID;
          const artifact = (
            requestedArtifactId
              ? await targetClient.query(
                  `select id, project_id, sha256, name from artifacts where status = 'AVAILABLE' and id = $1 limit 1`,
                  [requestedArtifactId],
                )
              : await targetClient.query(
                  `select id, project_id, sha256, name from artifacts where status = 'AVAILABLE' order by created_at asc limit 1`,
                )
          ).rows[0];
          if (!artifact) {
            console.log(
              '[drill] no AVAILABLE artifact in restored DB; artifact byte check skipped',
            );
          } else {
            const ticket = await callJson(
              `${restoredApi.baseUrl}/projects/${artifact.project_id}/artifacts/${artifact.id}/download-url`,
              { method: 'POST', headers, body: {} },
            );
            const download = await fetch(ticket.url);
            if (!download.ok) {
              throw new Error(
                `artifact download from restored environment failed: HTTP ${download.status}`,
              );
            }
            const bytes = Buffer.from(await download.arrayBuffer());
            const actual = sha256(bytes);
            if (actual !== artifact.sha256) {
              throw new Error(
                `artifact sha256 mismatch after restore: expected ${artifact.sha256}, got ${actual}`,
              );
            }
            console.log(
              `[drill] artifact byte check ok (${artifact.name}, ${bytes.length} bytes, sha256=${actual.slice(0, 16)}…)`,
            );
            apiVerification += `; artifact download ok (${artifact.name})`;
          }
        }
      } else {
        console.log(
          '[drill] DRILL_VERIFY_EMAIL/PASSWORD not set: verified readiness only (no business write check)',
        );
      }

      const summary = {
        ok: true,
        backupFile: dumpFile,
        backupSha256: digest,
        dumpBytes: dumpBuffer.length,
        source: {
          tables: sourceStats.tables.length,
          migrations: sourceStats.migrations.length,
          rows: sourceStats.totalRows,
        },
        restored: {
          database: targetDatabase,
          tables: targetStats.tables.length,
          migrations: targetStats.migrations.length,
          rows: targetStats.totalRows,
        },
        apiVerification,
        keptDatabase: process.env.DRILL_KEEP_DATABASE === 'true' ? targetDatabase : null,
      };
      console.log(`[drill] DRILL PASSED ${JSON.stringify(summary)}`);
    } finally {
      await targetClient.end();
    }
  } finally {
    if (restoredApi) await restoredApi.stop();
    if (targetCreated && process.env.DRILL_KEEP_DATABASE !== 'true') {
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS "${targetDatabase}" WITH (FORCE)`);
        console.log(`[drill] dropped target database ${targetDatabase}`);
      } catch (error) {
        console.error(
          `[drill] failed to drop ${targetDatabase}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    await sourceClient.end();
    await adminClient.end();
  }
}

main().catch((error) => {
  console.error(`[drill] FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
