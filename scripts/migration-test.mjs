#!/usr/bin/env node
/**
 * Migration test gate (docs/roadmap/06 M0-04, docs/development/migration-policy.md).
 *
 * Verifies against a real PostgreSQL:
 *   1. Prisma schema is valid.
 *   2. `prisma migrate deploy` applies all migrations on a clean database.
 *   3. The expected table exists and `_prisma_migrations` records the migration.
 *   4. Re-running `prisma:migrate:deploy` is a no-op (idempotent, safe re-deploy).
 *
 * Uses TEST_DATABASE_URL when provided (CI service container); otherwise starts
 * the docker-compose PostgreSQL service under an isolated project name.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require('pg');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE_PROJECT = 'relayforge-migration-test';
const DOCKER_PORT = '55432';
const LOCAL_URL = `postgresql://relayforge:relayforge@127.0.0.1:${DOCKER_PORT}/relayforge_test`;
const externalUrl = process.env.TEST_DATABASE_URL;
const useDocker = !externalUrl;
const databaseUrl = externalUrl ?? LOCAL_URL;

function run(command, args, env = {}) {
  return execFileSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATABASE_URL: databaseUrl, ...env },
  });
}

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
  console.log(`  ok  ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForPostgres() {
  for (let attempt = 1; attempt <= 45; attempt += 1) {
    try {
      const out = run('docker', [
        'compose',
        '-p',
        COMPOSE_PROJECT,
        'exec',
        '-T',
        'postgres',
        'pg_isready',
        '-U',
        'relayforge',
        '-d',
        'relayforge_test',
      ]);
      if (out.includes('accepting connections')) return;
    } catch {
      // still starting
    }
    await sleep(1000);
  }
  fail('PostgreSQL did not become ready within 45s');
}

async function waitForHostConnection() {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const client = new Client({ connectionString: databaseUrl });
    try {
      await client.connect();
      await client.query('select 1');
      await client.end();
      return;
    } catch {
      try {
        await client.end();
      } catch {
        // ignore
      }
    }
    await sleep(500);
  }
  fail('PostgreSQL host port did not become reachable within 15s');
}

async function query(client, sql) {
  const result = await client.query(sql);
  return result.rows;
}

async function main() {
  console.log(
    `Migration test — mode: ${useDocker ? 'docker compose (clean volume)' : 'external TEST_DATABASE_URL'}`,
  );

  if (useDocker) {
    try {
      run('docker', ['compose', '-p', COMPOSE_PROJECT, 'down', '-v']);
    } catch {
      // nothing to clean
    }
    run('docker', ['compose', '-p', COMPOSE_PROJECT, 'up', '-d', 'postgres'], {
      POSTGRES_PORT: DOCKER_PORT,
      POSTGRES_USER: 'relayforge',
      POSTGRES_PASSWORD: 'relayforge',
      POSTGRES_DB: 'relayforge_test',
    });
    await waitForPostgres();
    await waitForHostConnection();
    console.log('  ok  clean PostgreSQL container ready (host port reachable)');
  }

  const backendFilter = ['--filter', '@relayforge/engineering-backend', 'exec'];
  const migrateScript = [
    '--filter',
    '@relayforge/engineering-backend',
    'run',
    'prisma:migrate:deploy',
  ];
  const validateOut = run('pnpm', [...backendFilter, 'prisma', 'validate']);
  assert(validateOut.includes('The schema'), 'prisma schema is valid');

  const firstDeploy = run('pnpm', migrateScript);
  assert(
    /migrations? found|Applying migration|No pending migrations/.test(firstDeploy),
    'prisma migrate deploy completed',
  );

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const tables = await query(client, "select to_regclass('public.system_meta') as name");
    assert(tables[0]?.name === 'system_meta', 'baseline table public.system_meta exists');

    const expectedTables = [
      'principals',
      'credentials',
      'agent_registrations',
      'organizations',
      'organization_memberships',
      'projects',
      'project_memberships',
      'teams',
      'team_memberships',
      'permissions',
      'roles',
      'role_permissions',
      'resource_acls',
      'audit_events',
      'conversations',
      'conversation_members',
      'channels',
      'channel_members',
      'subscriptions',
      'threads',
      'messages',
      'artifacts',
      'message_artifacts',
      'audience_snapshots',
      'audience_snapshot_members',
      'outbox_events',
      'deliveries',
      'inbox_entries',
      'idempotency_records',
      'work_items',
      'executions',
      'leases',
      'collaboration_sessions',
      'session_participants',
      'workflow_instances',
      'decisions',
      'defect_cases',
      'defect_case_evidence',
      'patch_proposals',
      'verification_runs',
      'github_webhook_deliveries',
      'rate_limit_buckets',
    ];
    for (const table of expectedTables) {
      const exists = await query(client, `select to_regclass('public.${table}') as name`);
      assert(exists[0]?.name === table, `table public.${table} exists`);
    }

    const seedCounts = await query(
      client,
      `select
        (select count(*)::int from permissions) as permissions,
        (select count(*)::int from roles) as roles,
        (select count(*)::int from role_permissions) as role_permissions`,
    );
    assert(
      seedCounts[0]?.permissions === 51,
      '51 permissions seeded (40 ACK + 11 Engineering Pack)',
    );
    assert(seedCounts[0]?.roles === 5, '5 system roles seeded');
    assert(seedCounts[0]?.role_permissions === 104, '104 role-permission grants seeded');

    const immutability = await query(
      client,
      "select count(*)::int as count from pg_trigger where tgname = 'messages_immutable'",
    );
    assert(immutability[0]?.count === 1, 'messages append-only trigger exists');

    const artifactFk = await query(
      client,
      `select count(*)::int as count
         from information_schema.table_constraints
        where constraint_name = 'message_artifacts_artifact_id_fkey'
          and table_name = 'message_artifacts'`,
    );
    assert(
      artifactFk[0]?.count === 1,
      'message_artifacts.artifact_id references artifacts (FK exists)',
    );

    const applied = await query(
      client,
      'select migration_name from "_prisma_migrations" where finished_at is not null and rolled_back_at is null order by started_at',
    );
    const names = applied.map((row) => row.migration_name);
    assert(
      names.includes('20261226000000_init'),
      'migration 20261226000000_init recorded as applied',
    );
    assert(
      names.includes('20261226010000_m1_ack_foundation'),
      'migration 20261226010000_m1_ack_foundation recorded as applied',
    );
    assert(
      names.includes('20261226020000_m2_collaboration'),
      'migration 20261226020000_m2_collaboration recorded as applied',
    );
    assert(
      names.includes('20261226030000_m3_reliable_delivery'),
      'migration 20261226030000_m3_reliable_delivery recorded as applied',
    );
    assert(
      names.includes('20261226040000_m4_durable_work'),
      'migration 20261226040000_m4_durable_work recorded as applied',
    );
    assert(
      names.includes('20261226050000_m5_evidence'),
      'migration 20261226050000_m5_evidence recorded as applied',
    );
    assert(
      names.includes('20261227060000_m6_defect_case_domain'),
      'migration 20261227060000_m6_defect_case_domain recorded as applied',
    );
    assert(
      names.includes('20261228090000_m7_patch_verification_merge'),
      'migration 20261228090000_m7_patch_verification_merge recorded as applied',
    );
    assert(
      names.includes('20261229090000_p0_evidence_immutability'),
      'migration 20261229090000_p0_evidence_immutability recorded as applied',
    );
    assert(
      names.includes('20261229100000_p1_lease_tokens_and_rate_limit'),
      'migration 20261229100000_p1_lease_tokens_and_rate_limit recorded as applied',
    );
    assert(
      names.includes('20261229110000_p1_runner_attestation'),
      'migration 20261229110000_p1_runner_attestation recorded as applied',
    );
    assert(
      names.includes('20261230120000_phase4_health_indexes'),
      'migration 20261230120000_phase4_health_indexes recorded as applied',
    );
    assert(
      names.includes('20261231120000_p1_ops_dlq_replay'),
      'migration 20261231120000_p1_ops_dlq_replay recorded as applied',
    );
    const healthIndexes = await query(
      client,
      `select indexname from pg_indexes
        where schemaname = 'public'
          and indexname in ('inbox_entries_status_created_at_idx', 'artifacts_status_created_at_idx')`,
    );
    assert(
      healthIndexes.length === 2,
      'Phase 4 health/lifecycle indexes exist on inbox_entries and artifacts',
    );

    const secondDeploy = run('pnpm', migrateScript);
    assert(
      secondDeploy.includes('No pending migrations to apply'),
      're-running migrate deploy is a no-op (idempotent)',
    );

    const appliedAgain = await query(
      client,
      'select count(*)::int as count from "_prisma_migrations" where finished_at is not null and rolled_back_at is null',
    );
    assert(appliedAgain[0]?.count === names.length, 'migration history unchanged after re-run');
  } finally {
    await client.end();
  }

  console.log('Migration test PASSED');
}

try {
  await main();
} catch (error) {
  if (!process.exitCode) {
    console.error(`[FAIL] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
} finally {
  if (useDocker) {
    try {
      run('docker', ['compose', '-p', COMPOSE_PROJECT, 'down', '-v']);
    } catch {
      // best-effort cleanup
    }
  }
}
