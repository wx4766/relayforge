#!/usr/bin/env node
/**
 * Unified migration runner for the split directory layout (Q-08, RF-019).
 *
 * ACK Core migrations live in `applications/relayforge-engineering/backend/prisma/migrations`
 * and Domain Pack migrations live in `domain-packs/<pack>/migrations`. This
 * script validates that boundary, then combines both directories in global
 * timestamp order into a temporary Prisma directory and runs the native
 * `prisma migrate deploy` so `_prisma_migrations` checksums stay unchanged.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// In the workspace, Prisma lives under applications/.../backend/prisma; the
// production image produced by `pnpm deploy --prod /out` flattens it to /app/prisma.
const workspaceBackendPrisma = path.join(
  repoRoot,
  'applications/relayforge-engineering/backend/prisma',
);
const backendPrismaDir = fs.existsSync(path.join(workspaceBackendPrisma, 'schema.prisma'))
  ? workspaceBackendPrisma
  : path.join(repoRoot, 'prisma');
const coreMigrationsDir = path.join(backendPrismaDir, 'migrations');
const domainPacksDir = path.join(repoRoot, 'domain-packs');
const MIGRATION_NAME_PATTERN = /^\d{14}_[a-z0-9_]+$/;

/**
 * Logical migration partition (ADR-0022 §3 / E2-A). Physical migration
 * directories stay at their original paths so global timestamp ordering and
 * `_prisma_migrations` checksums remain byte-identical for existing databases
 * and backup/restore evidence. Any new migration must be classified here and
 * this runner fails closed on drift.
 */
const ACK_MIGRATIONS = [
  '20261226000000_init',
  '20261226010000_m1_ack_foundation',
  '20261226020000_m2_collaboration',
  '20261226030000_m3_reliable_delivery',
  '20261226040000_m4_durable_work',
  '20261226050000_m5_evidence',
  '20261229090000_p0_evidence_immutability',
  '20261229100000_p1_lease_tokens_and_rate_limit',
  '20261230120000_phase4_health_indexes',
  '20261231120000_p1_ops_dlq_replay',
];
const DOMAIN_MIGRATIONS = [
  '20261227060000_m6_defect_case_domain',
  '20261228090000_m7_patch_verification_merge',
  '20261229110000_p1_runner_attestation',
];
const TABLE_REFERENCE_PATTERN =
  /(?:CREATE\s+(?:UNIQUE\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|CREATE\s+(?:UNIQUE\s+)?INDEX\s+\S+\s+ON)\s+"([a-z0-9_]+)"/gi;
const CREATE_TABLE_PATTERN = /CREATE\s+TABLE\s+"([a-z0-9_]+)"/gi;

function readOwnedTables(packDir) {
  const yaml = fs.readFileSync(path.join(packDir, 'domain-pack.yaml'), 'utf8');
  const namespace = /namespace:\s*(\S+)/.exec(yaml)?.[1];
  if (!namespace || namespace === 'none') return { namespace: null, tables: [] };
  const tables = [];
  let inOwnedTables = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*ownedTables:\s*$/.test(line)) {
      inOwnedTables = true;
      continue;
    }
    if (!inOwnedTables) continue;
    const item = /^\s+-\s+([a-z0-9_]+)\s*$/.exec(line);
    if (item) tables.push(item[1]);
    else if (line.trim() !== '') break;
  }
  return { namespace, tables };
}

function readMigrationDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && MIGRATION_NAME_PATTERN.test(entry.name))
    .map((entry) => {
      const sqlFile = path.join(dir, entry.name, 'migration.sql');
      if (!fs.existsSync(sqlFile)) {
        throw new Error(`Missing migration.sql in ${path.join(dir, entry.name)}`);
      }
      return { name: entry.name, sourceDir: dir, sql: fs.readFileSync(sqlFile, 'utf8') };
    });
}

function referencedTables(sql) {
  return new Set([...sql.matchAll(TABLE_REFERENCE_PATTERN)].map((match) => match[1].toLowerCase()));
}

function findPrismaCli() {
  const candidates = [
    process.env.RELAYFORGE_PRISMA_CLI,
    path.join(repoRoot, 'node_modules/prisma/build/index.js'),
    path.join(coreMigrationsDir, '../../node_modules/prisma/build/index.js'),
    path.join(backendPrismaDir, '../node_modules/prisma/build/index.js'),
    path.join(process.cwd(), 'node_modules/prisma/build/index.js'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Prisma CLI not found; set RELAYFORGE_PRISMA_CLI. Tried: ${candidates.join(', ')}`,
  );
}

function main() {
  const coreEntries = readMigrationDir(coreMigrationsDir);
  const coreTables = new Set();
  for (const entry of coreEntries) {
    for (const match of entry.sql.matchAll(CREATE_TABLE_PATTERN)) {
      coreTables.add(match[1].toLowerCase());
    }
  }

  const packDirs = fs
    .readdirSync(domainPacksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(domainPacksDir, entry.name))
    .filter((dir) => fs.existsSync(path.join(dir, 'migrations')));

  const domainEntries = [];
  for (const packDir of packDirs) {
    const { namespace, tables } = readOwnedTables(packDir);
    if (!namespace) throw new Error(`Domain pack ${packDir} has migrations but no namespace`);
    const owned = new Set(tables.map((table) => table.toLowerCase()));
    for (const entry of readMigrationDir(path.join(packDir, 'migrations'))) {
      const touched = referencedTables(entry.sql);
      const leakedCore = [...touched].filter((table) => coreTables.has(table) && !owned.has(table));
      if (leakedCore.length > 0) {
        throw new Error(
          `Domain migration ${entry.name} touches ACK Core tables: ${leakedCore.join(', ')}`,
        );
      }
      if (![...touched].some((table) => owned.has(table))) {
        throw new Error(`Domain migration ${entry.name} touches none of its owned tables`);
      }
      domainEntries.push({ ...entry, owner: namespace });
    }
  }

  const ownedByDomain = new Set(domainEntries.map((entry) => entry.name));
  const allEntries = [
    ...coreEntries
      .filter((entry) => !ownedByDomain.has(entry.name))
      .map((entry) => ({ ...entry, owner: 'ack-core' })),
    ...domainEntries,
  ];
  for (const entry of coreEntries) {
    const touched = referencedTables(entry.sql);
    const domainTables = new Set(
      packDirs.flatMap((dir) => readOwnedTables(dir).tables.map((table) => table.toLowerCase())),
    );
    const leakedDomain = [...touched].filter((table) => domainTables.has(table));
    if (leakedDomain.length > 0) {
      throw new Error(
        `ACK Core migration ${entry.name} touches domain tables: ${leakedDomain.join(', ')}`,
      );
    }
  }

  const plan = allEntries.sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  for (const entry of plan) {
    if (seen.has(entry.name)) throw new Error(`Duplicate migration name: ${entry.name}`);
    seen.add(entry.name);
  }
  const assertPartition = (label, actual, expected) => {
    const missing = expected.filter((name) => !actual.has(name));
    const extra = [...actual].filter((name) => !expected.includes(name));
    if (missing.length > 0 || extra.length > 0) {
      throw new Error(
        `${label} drift — update ACK_MIGRATIONS/DOMAIN_MIGRATIONS in migrate-all.mjs: missing=[${missing.join(', ')}] extra=[${extra.join(', ')}]`,
      );
    }
  };
  assertPartition('ACK_MIGRATIONS', new Set(coreEntries.map((e) => e.name)), ACK_MIGRATIONS);
  assertPartition(
    'DOMAIN_MIGRATIONS',
    new Set(domainEntries.map((e) => e.name)),
    DOMAIN_MIGRATIONS,
  );
  console.log(
    `[migrate-all] ${plan.length} migrations (${ACK_MIGRATIONS.length} ACK_MIGRATIONS / ${DOMAIN_MIGRATIONS.length} DOMAIN_MIGRATIONS)`,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relayforge-migrations-'));
  try {
    const tmpMigrations = path.join(tmpDir, 'migrations');
    fs.mkdirSync(tmpMigrations);
    fs.copyFileSync(
      path.join(coreMigrationsDir, 'migration_lock.toml'),
      path.join(tmpMigrations, 'migration_lock.toml'),
    );
    fs.copyFileSync(
      path.join(backendPrismaDir, 'schema.prisma'),
      path.join(tmpDir, 'schema.prisma'),
    );
    for (const entry of plan) {
      const target = path.join(tmpMigrations, entry.name);
      fs.mkdirSync(target);
      fs.copyFileSync(
        path.join(entry.sourceDir, entry.name, 'migration.sql'),
        path.join(target, 'migration.sql'),
      );
    }
    const cli = findPrismaCli();
    execFileSync(
      process.execPath,
      [cli, 'migrate', 'deploy', '--schema', path.join(tmpDir, 'schema.prisma')],
      {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? '' },
        stdio: 'inherit',
      },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
