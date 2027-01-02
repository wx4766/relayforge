#!/usr/bin/env node
/**
 * Architecture boundary gate (docs/architecture/02 §17, docs/architecture/05 §3.3).
 *
 * Enforces, without external tooling:
 *   R1  ACK packages have no workspace/domain package dependencies.
 *   R2  ACK source files never import @relayforge/* packages or application code.
 *   R3  ACK source files contain no software-engineering domain identifiers.
 *   R4  Frontend never imports backend/domain/integrations or ACK core internals.
 *   R5  Domain/integrations packages never import backend or frontend.
 *   R6  Backend never imports frontend code.
 *   R7  Backend ACK runtime modules (everything outside domain-owned modules
 *       such as src/defects) never import the engineering domain/integrations
 *       packages (ADR-0018).
 *   R8  `packages/ack-server` never imports `applications/**`, `domain-packs/**`
 *       or `@relayforge/engineering-*` (ADR-0022).
 *   R9  Generic ACK modules stay extracted in `packages/ack-server`; they are
 *       not recreated inside the Engineering Backend (ADR-0022 E2-A).
 *   R10 The minimal independent ACK host (`examples/ack-host-minimal`) never
 *       imports `applications/**` or `@relayforge/engineering-*` packages
 *       (ADR-0022 E3 / threat T-14).
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'generated']);
const ACK_PACKAGES = [
  'packages/ack-core',
  'packages/ack-api',
  'packages/ack-sdk',
  'packages/ack-adapters',
];
const FORBIDDEN_ACK_IDENTIFIERS = [
  'DefectCase',
  'SuspectedIssue',
  'PatchProposal',
  'PullRequest',
  'MergeRequest',
  'TestReport',
  'RegressionRun',
  'CodeReview',
  'Defect',
  'Patch',
  'Repository',
  'Commit',
  'Regression',
  'TestCase',
  'Bug',
];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const IMPORT_PATTERN =
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function extractImports(source) {
  const cleaned = stripComments(source);
  const specifiers = [];
  let match;
  IMPORT_PATTERN.lastIndex = 0;
  while ((match = IMPORT_PATTERN.exec(cleaned)) !== null) {
    const specifier = match[1] ?? match[2] ?? match[3];
    if (specifier) specifiers.push(specifier);
  }
  return specifiers;
}

function relativeToRoot(file) {
  return path.relative(repoRoot, file).split(path.sep).join('/');
}

function resolvesInto(file, specifier, targetDir) {
  if (!specifier.startsWith('.')) return false;
  const resolved = path.resolve(path.dirname(file), specifier);
  return resolved === targetDir || resolved.startsWith(`${targetDir}${path.sep}`);
}

/** Backend directories that are allowed to depend on the domain pack (ADR-0018). */
const DOMAIN_MODULE_PREFIXES = [
  'applications/relayforge-engineering/backend/src/defects/',
  'applications/relayforge-engineering/backend/src/patches/',
  'applications/relayforge-engineering/backend/src/cli/',
  'applications/relayforge-engineering/backend/src/bootstrap/',
];

const ACK_SERVER_ROOT = 'packages/ack-server/src/';
const HOST_EXAMPLE_ROOT = 'examples/ack-host-minimal/';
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

const violations = [];
const scanned = new Set();

function addViolation(rule, file, detail) {
  violations.push({ rule, file, detail });
}

function scanImports(file) {
  scanned.add(file);
  const source = readFileSync(file, 'utf8');
  const imports = extractImports(source);
  const rel = relativeToRoot(file);
  const ackRoot = ACK_PACKAGES.some((pkg) => rel.startsWith(`${pkg}/src/`));
  const appBase = path.join(repoRoot, 'applications/relayforge-engineering');
  const frontendRoot = path.join(appBase, 'frontend');
  const backendRoot = path.join(appBase, 'backend');
  const domainRoot = path.join(appBase, 'domain');
  const integrationsRoot = path.join(appBase, 'integrations');

  if (ackRoot) {
    for (const specifier of imports) {
      if (specifier.startsWith('@relayforge/')) {
        addViolation('R2', rel, `ACK source must not import workspace package "${specifier}"`);
      }
      if (resolvesInto(file, specifier, appBase) || /(^|\/)applications(\/|$)/.test(specifier)) {
        addViolation('R2', rel, `ACK source must not import application code "${specifier}"`);
      }
    }
    const stripped = stripComments(source);
    const pattern = new RegExp(`\\b(${FORBIDDEN_ACK_IDENTIFIERS.join('|')})\\b`);
    const hit = stripped.match(pattern);
    if (hit) {
      addViolation('R3', rel, `ACK source references domain identifier "${hit[1]}"`);
    }
  }

  if (rel.startsWith('applications/relayforge-engineering/frontend/')) {
    for (const specifier of imports) {
      const blockedPackage = [
        '@relayforge/ack-core',
        '@relayforge/ack-sdk',
        '@relayforge/ack-adapters',
        '@relayforge/engineering-domain',
        '@relayforge/engineering-integrations',
        '@relayforge/engineering-backend',
      ].includes(specifier);
      if (
        blockedPackage ||
        resolvesInto(file, specifier, backendRoot) ||
        resolvesInto(file, specifier, domainRoot) ||
        resolvesInto(file, specifier, integrationsRoot)
      ) {
        addViolation('R4', rel, `frontend must not import server/domain code "${specifier}"`);
      }
    }
  }

  if (
    rel.startsWith('applications/relayforge-engineering/domain/') ||
    rel.startsWith('applications/relayforge-engineering/integrations/')
  ) {
    for (const specifier of imports) {
      if (
        resolvesInto(file, specifier, backendRoot) ||
        resolvesInto(file, specifier, frontendRoot) ||
        specifier === '@relayforge/engineering-backend'
      ) {
        addViolation(
          'R5',
          rel,
          `domain/integrations must not import backend or frontend "${specifier}"`,
        );
      }
    }
  }

  if (rel.startsWith('applications/relayforge-engineering/backend/')) {
    for (const specifier of imports) {
      if (
        resolvesInto(file, specifier, frontendRoot) ||
        specifier === '@relayforge/engineering-frontend'
      ) {
        addViolation('R6', rel, `backend must not import frontend code "${specifier}"`);
      }
    }
  }

  // R7: ACK runtime modules must stay domain-neutral; only domain-owned
  // backend modules (ADR-0018) may import the engineering domain pack.
  if (
    rel.startsWith('applications/relayforge-engineering/backend/') &&
    !DOMAIN_MODULE_PREFIXES.some((prefix) => rel.startsWith(prefix))
  ) {
    for (const specifier of imports) {
      const domainImport =
        specifier === '@relayforge/engineering-domain' ||
        specifier === '@relayforge/engineering-integrations' ||
        resolvesInto(file, specifier, domainRoot) ||
        resolvesInto(file, specifier, integrationsRoot);
      if (domainImport) {
        addViolation(
          'R7',
          rel,
          `ACK runtime module must not import the domain pack "${specifier}" (ADR-0018)`,
        );
      }
    }
  }

  // R8 / R9: extracted ACK server runtime boundary (ADR-0022).
  if (rel.startsWith(ACK_SERVER_ROOT)) {
    for (const specifier of imports) {
      if (
        resolvesInto(file, specifier, appBase) ||
        resolvesInto(file, specifier, path.join(repoRoot, 'domain-packs')) ||
        /(^|\/)applications(\/|$)|(^|\/)domain-packs(\/|$)/.test(specifier) ||
        specifier.startsWith('@relayforge/engineering-')
      ) {
        addViolation(
          'R8',
          rel,
          `ack-server must not import application/domain code "${specifier}"`,
        );
      }
    }
  }
  if (rel.startsWith('applications/relayforge-engineering/backend/src/')) {
    const moduleName = rel
      .slice('applications/relayforge-engineering/backend/src/'.length)
      .split('/')[0];
    if (EXTRACTED_MODULES.includes(moduleName)) {
      addViolation(
        'R9',
        rel,
        `generic ACK module "${moduleName}" must live in packages/ack-server (ADR-0022)`,
      );
    }
  }

  // R10: minimal independent ACK host boundary (ADR-0022 E3 / threat T-14).
  if (rel.startsWith(HOST_EXAMPLE_ROOT)) {
    for (const specifier of imports) {
      if (
        resolvesInto(file, specifier, appBase) ||
        /(^|\/)applications(\/|$)/.test(specifier) ||
        specifier.startsWith('@relayforge/engineering-')
      ) {
        addViolation(
          'R10',
          rel,
          `minimal ACK host must not import Engineering Backend/domain code "${specifier}"`,
        );
      }
    }
  }
}

// R1: ACK package manifests must not depend on other workspace packages.
for (const pkg of ACK_PACKAGES) {
  const manifestPath = path.join(repoRoot, pkg, 'package.json');
  if (!existsSync(manifestPath)) {
    addViolation('R1', pkg, 'missing package.json');
    continue;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const allDeps = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  };
  for (const [name, version] of Object.entries(allDeps)) {
    if (name.startsWith('@relayforge/') || String(version).startsWith('workspace:')) {
      addViolation(
        'R1',
        `${pkg}/package.json`,
        `ACK package must not depend on workspace package "${name}"`,
      );
    }
  }
}

for (const root of ['packages', 'applications', 'examples', 'domain-packs']) {
  for (const file of walk(path.join(repoRoot, root))) {
    if (/\.(ts|tsx|mjs|js)$/.test(file) && !file.endsWith('.d.ts')) {
      scanImports(file);
    }
  }
}

const hostManifestPath = path.join(repoRoot, 'examples/ack-host-minimal/package.json');
if (existsSync(hostManifestPath)) {
  const hostManifest = JSON.parse(readFileSync(hostManifestPath, 'utf8'));
  const allDeps = {
    ...hostManifest.dependencies,
    ...hostManifest.devDependencies,
    ...hostManifest.peerDependencies,
  };
  for (const name of Object.keys(allDeps)) {
    if (name === '@relayforge/engineering-backend' || name.startsWith('@relayforge/engineering-')) {
      addViolation(
        'R10',
        'examples/ack-host-minimal/package.json',
        `minimal ACK host must not depend on Engineering package "${name}"`,
      );
    }
  }
}

console.log(`Architecture check — scanned ${scanned.size} source files, 10 rules`);
if (violations.length > 0) {
  for (const violation of violations) {
    console.error(`[FAIL] ${violation.rule} ${violation.file}: ${violation.detail}`);
  }
  console.error(`Architecture check FAILED with ${violations.length} violation(s).`);
  process.exit(1);
}
console.log('Architecture check PASSED');
