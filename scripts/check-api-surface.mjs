#!/usr/bin/env node
/**
 * Public API / SDK export-surface compatibility gate (H1).
 *
 * Snapshots the top-level exports of the public packages using the TypeScript
 * type checker (not regex over text), so accidental removals or signature
 * changes are detected deterministically in CI.
 *
 * Usage:
 *   node scripts/check-api-surface.mjs            # check against snapshot
 *   node scripts/check-api-surface.mjs --update   # review and update snapshot
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SNAPSHOT_RELATIVE_PATH = 'docs/releases/api-surface-v0.1.json';

/** Public entry points whose top-level exports are part of the compatibility contract. */
export const PUBLIC_PACKAGES = [
  { name: '@relayforge/ack-api', entry: 'packages/ack-api/src/index.ts' },
  { name: '@relayforge/ack-core', entry: 'packages/ack-core/src/index.ts' },
  { name: '@relayforge/ack-sdk', entry: 'packages/ack-sdk/src/index.ts' },
  { name: '@relayforge/ack-runtime', entry: 'packages/ack-runtime/src/index.ts' },
  { name: '@relayforge/ack-server', entry: 'packages/ack-server/src/index.ts' },
  { name: '@relayforge/engineering-sdk', entry: 'packages/engineering-sdk/src/index.ts' },
];

function normalizeSignature(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function describeSymbol(symbol, checker) {
  const declarations = symbol.declarations ?? [];
  const isTypeOnly =
    (symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) !== 0 &&
    (symbol.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Class | ts.SymbolFlags.Enum)) === 0;
  const type = isTypeOnly
    ? checker.getDeclaredTypeOfSymbol(symbol)
    : checker.getTypeOfSymbolAtLocation(symbol, declarations[0] ?? undefined);
  let signature = normalizeSignature(
    checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation),
  );
  if (signature.length === 0) {
    signature = normalizeSignature(checker.symbolToString(symbol));
  }
  return signature;
}

/** Collects the current public export surface for all public packages. */
export function collectApiSurface(root = DEFAULT_ROOT) {
  const surface = {};
  for (const pkg of PUBLIC_PACKAGES) {
    const entry = path.join(root, pkg.entry);
    if (!fs.existsSync(entry)) {
      throw new Error(`Public package entry missing: ${pkg.entry}`);
    }
    const program = ts.createProgram([entry], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      skipLibCheck: true,
      noEmit: true,
      strict: false,
      types: [],
    });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(entry);
    const moduleSymbol = source ? checker.getSymbolAtLocation(source) : undefined;
    if (!moduleSymbol) {
      throw new Error(`Cannot resolve module symbol for ${pkg.entry}`);
    }
    const symbols = {};
    for (const symbol of checker
      .getExportsOfModule(moduleSymbol)
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const resolved =
        (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
      symbols[symbol.name] = describeSymbol(resolved, checker);
    }
    surface[pkg.name] = symbols;
  }
  return surface;
}

export function readSnapshot(root = DEFAULT_ROOT) {
  const full = path.join(root, SNAPSHOT_RELATIVE_PATH);
  return fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, 'utf8')) : null;
}

export function writeSnapshot(root, surface) {
  const full = path.join(root, SNAPSHOT_RELATIVE_PATH);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const payload = {
    schemaVersion: 'ack.api-surface/v1',
    policy: 'docs/development/api-sdk-compatibility-policy.md',
    packages: surface,
  };
  fs.writeFileSync(full, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return full;
}

/**
 * Compares snapshot against current surface.
 * Returns { breaking, added, removedPackages, addedPackages }.
 */
export function compareApiSurface(snapshot, current) {
  const expected = snapshot?.packages ?? {};
  const breaking = [];
  const added = [];
  const addedPackages = [];
  const removedPackages = [];

  for (const pkg of Object.keys(expected)) {
    if (!(pkg in current)) {
      removedPackages.push(pkg);
      continue;
    }
    for (const [name, signature] of Object.entries(expected[pkg])) {
      if (!(name in current[pkg])) {
        breaking.push(`${pkg}.${name}: export removed`);
      } else if (current[pkg][name] !== signature) {
        breaking.push(`${pkg}.${name}: signature changed`);
      }
    }
    for (const name of Object.keys(current[pkg])) {
      if (!(name in expected[pkg])) {
        added.push(`${pkg}.${name}`);
      }
    }
  }
  for (const pkg of Object.keys(current)) {
    if (!(pkg in expected)) {
      addedPackages.push(pkg);
      for (const name of Object.keys(current[pkg])) added.push(`${pkg}.${name}`);
    }
  }
  return { breaking, added, removedPackages, addedPackages };
}

export function checkApiSurface(root = DEFAULT_ROOT, { update = false } = {}) {
  const current = collectApiSurface(root);
  const snapshot = readSnapshot(root);
  if (!snapshot) {
    if (update) {
      const file = writeSnapshot(root, current);
      return {
        ok: true,
        updated: file,
        breaking: [],
        added: [],
        removedPackages: [],
        addedPackages: [],
      };
    }
    return {
      ok: false,
      missingSnapshot: true,
      breaking: [`Snapshot missing: ${SNAPSHOT_RELATIVE_PATH} (run with --update after review)`],
      added: [],
      removedPackages: [],
      addedPackages: [],
    };
  }
  const diff = compareApiSurface(snapshot, current);
  const ok =
    diff.breaking.length === 0 && diff.added.length === 0 && diff.removedPackages.length === 0;
  if (update) {
    const file = writeSnapshot(root, current);
    return { ...diff, ok: true, updated: file };
  }
  return { ...diff, ok };
}

function main() {
  const update = process.argv.includes('--update');
  const result = checkApiSurface(DEFAULT_ROOT, { update });
  if (result.updated) {
    console.log(
      `[check:api-surface] Snapshot updated: ${path.relative(DEFAULT_ROOT, result.updated)}`,
    );
    console.log(
      `[check:api-surface] ${PUBLIC_PACKAGES.length} packages, ${Object.values(collectApiSurface(DEFAULT_ROOT)).reduce((sum, symbols) => sum + Object.keys(symbols).length, 0)} exports`,
    );
    return;
  }
  if (result.ok) {
    const total = Object.values(collectApiSurface(DEFAULT_ROOT)).reduce(
      (sum, symbols) => sum + Object.keys(symbols).length,
      0,
    );
    console.log(
      `[check:api-surface] PASSED (${PUBLIC_PACKAGES.length} packages, ${total} exports)`,
    );
    return;
  }
  console.error('[check:api-surface] FAILED — public export surface drift detected:');
  for (const item of result.breaking) console.error(`  BREAKING: ${item}`);
  for (const item of result.removedPackages) console.error(`  BREAKING: package removed ${item}`);
  for (const item of result.added) console.error(`  ADDED: ${item} (review, then run --update)`);
  console.error(`  Policy: ${'docs/development/api-sdk-compatibility-policy.md'}`);
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
