import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const EXTRACTED_MODULES = [
  'acl',
  'agents',
  'artifacts',
  'audit',
  'auth',
  'channels',
  'common',
  'conversations',
  'delivery',
  'health',
  'messaging',
  'observability',
  'organizations',
  'policy',
  'principals',
  'prisma',
  'projects',
  'teams',
  'work',
];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function readList(source: string, name: string): string[] {
  const match = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(source);
  expect(match, `${name} manifest missing`).not.toBeNull();
  return [...match![1].matchAll(/'(\d{14}_[a-z0-9_]+)'/g)].map((entry) => entry[1]);
}

describe('ADR-0022 E2-A extraction boundary invariants', () => {
  it('keeps packages/ack-server free of application and domain-pack references', () => {
    const files = walk(path.join(repoRoot, 'packages/ack-server/src'));
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect(stripped, path.relative(repoRoot, file)).not.toMatch(
        /applications\/|domain-packs\/|@relayforge\/engineering-/,
      );
    }
  });

  it('does not recreate extracted generic modules inside the engineering backend', () => {
    const backendSrc = path.join(repoRoot, 'applications/relayforge-engineering/backend/src');
    for (const moduleName of EXTRACTED_MODULES) {
      expect(existsSync(path.join(backendSrc, moduleName)), moduleName).toBe(false);
    }
  });

  it('enforces R8/R9 and scans ack-server in authorization coverage', () => {
    const architecture = readFileSync(
      path.join(repoRoot, 'scripts/check-architecture.mjs'),
      'utf8',
    );
    expect(architecture).toContain('10 rules');
    expect(architecture).toMatch(/addViolation\(\s*'R8'/);
    expect(architecture).toMatch(/addViolation\(\s*'R9'/);
    const authz = readFileSync(path.join(repoRoot, 'scripts/check-authz-coverage.mjs'), 'utf8');
    expect(authz).toContain('packages/ack-server/src');
  });

  it('keeps the minimal host example free of Engineering Backend imports and dependencies (R10)', () => {
    const hostRoot = path.join(repoRoot, 'examples/ack-host-minimal');
    const manifest = JSON.parse(readFileSync(path.join(hostRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const name of Object.keys(deps)) {
      expect(name.startsWith('@relayforge/engineering-')).toBe(false);
    }
    for (const required of [
      '@relayforge/ack-core',
      '@relayforge/ack-api',
      '@relayforge/ack-sdk',
      '@relayforge/ack-server',
    ]) {
      expect(deps[required]).toBe('workspace:*');
    }
    const files = walk(path.join(hostRoot, 'src'));
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const stripped = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect(stripped, path.relative(repoRoot, file)).not.toMatch(
        /@relayforge\/engineering-|applications\//,
      );
    }
    const architecture = readFileSync(
      path.join(repoRoot, 'scripts/check-architecture.mjs'),
      'utf8',
    );
    expect(architecture).toMatch(/addViolation\(\s*'R10'/);
    expect(architecture).toContain('examples/ack-host-minimal');
  });

  it('keeps the explicit ACK_MIGRATIONS / DOMAIN_MIGRATIONS partition aligned with disk', () => {
    const runner = readFileSync(path.join(repoRoot, 'scripts/migrate-all.mjs'), 'utf8');
    const ack = readList(runner, 'ACK_MIGRATIONS');
    const domain = readList(runner, 'DOMAIN_MIGRATIONS');
    const coreDir = path.join(
      repoRoot,
      'applications/relayforge-engineering/backend/prisma/migrations',
    );
    const core = readdirSync(coreDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_[a-z0-9_]+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    const packMigrations = readdirSync(path.join(repoRoot, 'domain-packs'), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const dir = path.join(repoRoot, 'domain-packs', entry.name, 'migrations');
        if (!existsSync(dir)) return [];
        return readdirSync(dir, { withFileTypes: true })
          .filter((item) => item.isDirectory() && /^\d{14}_[a-z0-9_]+$/.test(item.name))
          .map((item) => item.name);
      })
      .sort();
    expect([...ack].sort()).toEqual(core);
    expect([...domain].sort()).toEqual(packMigrations);
    expect(ack.length + domain.length).toBe(13);
    expect(new Set([...ack, ...domain]).size).toBe(13);
  });
});
