#!/usr/bin/env node
/**
 * Lightweight repository secret scan (docs/roadmap/06 M0-04).
 * Complements dependency scanning in CI. Deterministic and offline.
 *
 * Runtime-only directories that are gitignored and never committed (local
 * demo output, screenshots, TLS material, deployment secret files) are skipped
 * so a developer's local checkout does not produce false positives.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  'generated',
  '.demo',
  'test-results',
  'playwright-report',
]);
// Gitignored local-only directories (never committed, created by operators).
const IGNORED_PREFIXES = ['deploy/certs/', 'deploy/secrets/'];
const IGNORED_FILES = new Set(['pnpm-lock.yaml']);
const BINARY_EXTENSIONS = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|pdf|zip|gz|mp4)$/i;
const MAX_BYTES = 512 * 1024;

const RULES = [
  {
    id: 'private-key',
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
    skip: (file) => /test|fixture|mock/i.test(toPosixRelative(file)),
  },
  { id: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { id: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  {
    id: 'generic-secret-literal',
    pattern:
      /(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*['"`]([^'"`\s]{8,})['"`]/gi,
    skip: (file, matchText) => {
      const rel = path.relative(repoRoot, file).split(path.sep).join('/');
      if (/\.(md|example)$/i.test(rel) || rel.endsWith('.env.example')) return true;
      if (/test|fixture|mock/i.test(rel)) return true;
      return /(example|placeholder|changeme|dummy|sample|relayforge|dev-secret)/i.test(matchText);
    },
  },
];

function toPosixRelative(file) {
  return path.relative(repoRoot, file).split(path.sep).join('/');
}

export function isIgnoredPath(relativePath) {
  const rel = relativePath.split(path.sep).join('/');
  if (IGNORED_PREFIXES.some((prefix) => rel === prefix.slice(0, -1) || rel.startsWith(prefix))) {
    return true;
  }
  return rel.split('/').some((segment) => IGNORED_DIRS.has(segment));
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isIgnoredPath(toPosixRelative(full))) continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

/**
 * Scans a single file's content. Always executes the pattern as a global regex
 * so the exec loop terminates even for rules declared without the `g` flag
 * (a non-global regex would return the same match forever and OOM the scan).
 */
export function scanContent(file, content) {
  const findings = [];
  for (const rule of RULES) {
    const pattern = rule.pattern.global
      ? rule.pattern
      : new RegExp(rule.pattern.source, `${rule.pattern.flags}g`);
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(content)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        continue;
      }
      const matchText = match[0];
      if (rule.skip && rule.skip(file, matchText)) continue;
      const line = content.slice(0, match.index).split('\n').length;
      findings.push({ rule: rule.id, file: toPosixRelative(file), line });
    }
  }
  return findings;
}

function main() {
  const findings = [];
  let scanned = 0;

  for (const file of walk(repoRoot)) {
    const name = path.basename(file);
    if (IGNORED_FILES.has(name) || BINARY_EXTENSIONS.test(name)) continue;
    try {
      if (statSync(file).size > MAX_BYTES) continue;
      const content = readFileSync(file, 'utf8');
      scanned += 1;
      findings.push(...scanContent(file, content));
    } catch {
      // Unreadable or non-UTF8 file — skipped by design.
    }
  }

  console.log(`Secret scan — scanned ${scanned} files, ${RULES.length} rules`);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(`[FAIL] ${finding.rule} ${finding.file}:${finding.line}`);
    }
    console.error(`Secret scan FAILED with ${findings.length} finding(s).`);
    process.exit(1);
  }
  console.log('Secret scan PASSED (no credential patterns detected)');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
