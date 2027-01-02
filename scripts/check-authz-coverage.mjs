#!/usr/bin/env node
/**
 * Authorization coverage gate (docs/roadmap/06 M1-04).
 *
 * Every controller route under /api/v1 must be declared in
 * tests/security/authorization-manifest.json, either as a public endpoint or as
 * a protected endpoint that the security suite exercises. Fails when:
 *   - a controller route is missing from the manifest;
 *   - a manifest entry no longer exists in code;
 *   - a protected entry lacks a permission (unless explicitly null for self-scoped routes),
 *     a crossTenant flag, or lives on a route marked @Public().
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const controllerRoots = [
  path.join(repoRoot, 'applications/relayforge-engineering/backend/src'),
  path.join(repoRoot, 'packages/ack-server/src'),
];
const manifestPath = path.join(repoRoot, 'tests/security/authorization-manifest.json');
const HTTP_METHOD = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
};

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.controller.ts')) out.push(full);
  }
  return out;
}

function extractStringLiteral(argument) {
  const match = /['"`]([^'"`]*)['"`]/.exec(argument);
  return match ? match[1] : '';
}

function normalizePath(parts) {
  const joined = ['/api/v1', ...parts].join('/').replace(/\/+/g, '/').replace(/\/$/, '');
  return joined === '' ? '/' : joined;
}

function parseController(file) {
  const source = readFileSync(file, 'utf8');
  // A controller file may declare several @Controller classes. Parse each class
  // block independently so no route can silently escape the coverage manifest.
  const classPattern = /@Controller\(([^)]*)\)\s*(?:export\s+)?class\s+\w+/g;
  const classMatches = [...source.matchAll(classPattern)];
  const routes = [];
  for (let index = 0; index < classMatches.length; index += 1) {
    const classMatch = classMatches[index];
    const blockStart = classMatch.index;
    const blockEnd =
      index + 1 < classMatches.length ? classMatches[index + 1].index : source.length;
    const block = source.slice(blockStart, blockEnd);
    const controllerPrefix = extractStringLiteral(classMatch[1]);
    const decoratorPattern = /@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/g;
    let match;
    let previousEnd = 0;
    while ((match = decoratorPattern.exec(block)) !== null) {
      const method = HTTP_METHOD[match[1]];
      const routePath = extractStringLiteral(match[2]);
      const between = block.slice(previousEnd, match.index);
      const isPublic = between.includes('@Public(');
      const fullPath = normalizePath([controllerPrefix, routePath].filter(Boolean));
      routes.push({ method, path: fullPath, isPublic, file: path.relative(repoRoot, file) });
      previousEnd = match.index + match[0].length;
    }
  }
  return routes;
}

const codeRoutes = [];
const seenFiles = new Set();
for (const root of controllerRoots) {
  for (const file of walk(root)) {
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);
    codeRoutes.push(...parseController(file));
  }
}

if (!existsSync(manifestPath)) {
  console.error(`[FAIL] missing manifest: ${path.relative(repoRoot, manifestPath)}`);
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const keyOf = (method, routePath) => `${method} ${routePath}`;
const publicEntries = new Map(
  (manifest.publicEndpoints ?? []).map((entry) => [keyOf(entry.method, entry.path), entry]),
);
const protectedEntries = new Map(
  (manifest.protectedEndpoints ?? []).map((entry) => [keyOf(entry.method, entry.path), entry]),
);
const codeMap = new Map(codeRoutes.map((route) => [keyOf(route.method, route.path), route]));

const violations = [];
for (const route of codeRoutes) {
  const key = keyOf(route.method, route.path);
  if (route.isPublic) {
    if (!publicEntries.has(key)) {
      violations.push(`${key} is @Public() but not listed in publicEndpoints (${route.file})`);
    }
    if (protectedEntries.has(key)) {
      violations.push(`${key} is @Public() in code but listed as protected`);
    }
  } else {
    if (!protectedEntries.has(key)) {
      violations.push(`${key} is protected but missing from protectedEndpoints (${route.file})`);
    }
    if (publicEntries.has(key)) {
      violations.push(`${key} is protected in code but listed as public`);
    }
  }
}

for (const [key, entry] of [...publicEntries, ...protectedEntries]) {
  if (!codeMap.has(key)) {
    violations.push(`manifest entry ${key} does not match any controller route`);
  }
  if (protectedEntries.has(key)) {
    if (typeof entry.crossTenant !== 'boolean') {
      violations.push(`protected entry ${key} must declare crossTenant (boolean)`);
    }
    if (
      !Object.prototype.hasOwnProperty.call(entry, 'permission') ||
      (entry.permission !== null &&
        (typeof entry.permission !== 'string' || entry.permission.length === 0))
    ) {
      violations.push(
        `protected entry ${key} must declare a permission string (or explicit null for self-scoped routes)`,
      );
    }
    const route = codeMap.get(key);
    if (route?.isPublic) {
      violations.push(`protected entry ${key} is marked @Public() in code`);
    }
  }
}

console.log(
  `Authorization coverage — ${codeRoutes.length} controller routes, ${publicEntries.size} public, ${protectedEntries.size} protected`,
);
if (violations.length > 0) {
  for (const violation of violations) console.error(`[FAIL] ${violation}`);
  console.error(`Authorization coverage check FAILED with ${violations.length} violation(s).`);
  process.exit(1);
}
console.log('Authorization coverage check PASSED');
