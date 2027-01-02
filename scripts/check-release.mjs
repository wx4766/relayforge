#!/usr/bin/env node
/**
 * Open-source v0.1 release gate (RF-020).
 *
 * Verifies that community/legal files, the release workflow (SBOM + keyless
 * signing + verification), the machine-readable release manifest, Domain Pack
 * declarations and split migration inventory are all present and consistent.
 * Pure Node.js so it can run in CI, local dev and release automation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMMUNITY_FILES = [
  'LICENSE',
  'SECURITY.md',
  'SUPPORT.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'CODEOWNERS',
  '.env.example',
  'examples/README.md',
];

function readText(root, relative) {
  const full = path.join(root, relative);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}

function migrationCount(dir) {
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_[a-z0-9_]+$/.test(entry.name)).length;
}

/** Returns human-readable issues; an empty array means the release gate passes. */
export function checkReleaseGate(root = DEFAULT_ROOT) {
  const issues = [];
  const pkgText = readText(root, 'package.json');
  if (!pkgText) return ['package.json is missing'];

  const pkg = JSON.parse(pkgText);
  const version = pkg.version;
  const manifestRelative = `docs/releases/v${version}-manifest.json`;
  const manifestText = readText(root, manifestRelative);
  if (!manifestText) return [`${manifestRelative} is missing`];

  const manifest = JSON.parse(manifestText);

  if (manifest.apiVersion !== 'ack.release/v1' || manifest.kind !== 'ReleaseManifest') {
    issues.push('release manifest must be ack.release/v1 ReleaseManifest');
  }
  if (manifest.metadata?.version !== version) {
    issues.push(
      `release manifest version ${manifest.metadata?.version} != package.json ${version}`,
    );
  }
  if (manifest.metadata?.license !== 'Apache-2.0')
    issues.push('release manifest license must be Apache-2.0');
  if (manifest.runtime?.ackCore !== '0.1.0' || manifest.runtime?.ackRuntime !== '0.1.0') {
    issues.push('runtime versions in release manifest must be 0.1.0');
  }
  if (!fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) issues.push('pnpm-lock.yaml is missing');
  for (const script of ['check:release', 'migrate:all']) {
    if (!pkg.scripts?.[script]) issues.push(`package.json missing script ${script}`);
  }

  for (const file of COMMUNITY_FILES) {
    const content = readText(root, file);
    if (content === null || content.trim().length === 0) {
      issues.push(`missing or empty community file: ${file}`);
    }
  }
  const license = readText(root, 'LICENSE') ?? '';
  if (!license.includes('Apache License') || !license.includes('Version 2.0')) {
    issues.push('LICENSE must be Apache License 2.0');
  }
  const security = readText(root, 'SECURITY.md') ?? '';
  if (!security.includes('Private Vulnerability Reporting') || !security.includes('3 个工作日')) {
    issues.push('SECURITY.md must document private reporting and response SLA');
  }

  const releaseNotes = readText(root, `docs/releases/v${version}.md`);
  if (!releaseNotes || !releaseNotes.includes(`# RelayForge v${version}`)) {
    issues.push(`docs/releases/v${version}.md must exist with the version heading`);
  }
  if (!releaseNotes || !/SBOM/.test(releaseNotes) || !/cosign/i.test(releaseNotes)) {
    issues.push('release notes must document SBOM and image signature verification');
  }

  const workflow = readText(root, '.github/workflows/release.yml') ?? '';
  for (const required of [
    'id-token: write',
    'anchore/sbom-action',
    'cosign sign',
    'cosign verify',
    'softprops/action-gh-release',
    'docs/releases/${{ github.ref_name }}-manifest.json',
  ]) {
    if (!workflow.includes(required)) issues.push(`release workflow missing: ${required}`);
  }
  const ci = readText(root, '.github/workflows/ci.yml') ?? '';
  if (!ci.includes('pnpm check:release')) issues.push('CI quality job must run pnpm check:release');

  const packs = manifest.domainPacks ?? [];
  if (packs.length < 2) issues.push('release manifest must declare at least two Domain Packs');
  let domainMigrations = 0;
  for (const pack of packs) {
    const manifestPath = path.join(root, pack.path, 'domain-pack.yaml');
    if (!fs.existsSync(manifestPath)) {
      issues.push(`missing pack manifest: ${pack.path}/domain-pack.yaml`);
      continue;
    }
    const packYaml = fs.readFileSync(manifestPath, 'utf8');
    const id = /^\s*id:\s*(\S+)\s*$/m.exec(packYaml)?.[1];
    if (id !== pack.id) issues.push(`pack id mismatch in ${pack.path}: ${id} != ${pack.id}`);
    const count = migrationCount(path.join(root, pack.path, 'migrations'));
    if (count !== pack.migrations) {
      issues.push(`${pack.id} migration count ${count} != manifest ${pack.migrations}`);
    }
    domainMigrations += count;
  }

  const coreMigrations = migrationCount(
    path.join(root, 'applications/relayforge-engineering/backend/prisma/migrations'),
  );
  if (coreMigrations !== manifest.migrations?.ackCore) {
    issues.push(
      `ACK Core migration count ${coreMigrations} != manifest ${manifest.migrations?.ackCore}`,
    );
  }
  if (domainMigrations !== manifest.migrations?.domainPacks) {
    issues.push(
      `domain migration count ${domainMigrations} != manifest ${manifest.migrations?.domainPacks}`,
    );
  }
  if (coreMigrations + domainMigrations !== manifest.migrations?.total) {
    issues.push('release manifest migrations.total != core + domain');
  }

  return issues;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = checkReleaseGate(DEFAULT_ROOT);
  if (issues.length > 0) {
    console.error('[check:release] FAILED:');
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exit(1);
  }
  const version = JSON.parse(readText(DEFAULT_ROOT, 'package.json')).version;
  const manifest = JSON.parse(readText(DEFAULT_ROOT, `docs/releases/v${version}-manifest.json`));
  console.log(
    `[check:release] PASSED (v${manifest.metadata.version}, ${manifest.domainPacks.length} domain packs, ${manifest.migrations.total} migrations, ${COMMUNITY_FILES.length} community files, SBOM + cosign keyless)`,
  );
}
