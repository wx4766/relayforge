#!/usr/bin/env node
/**
 * Lightweight repository secret scan (docs/roadmap/06 M0-04).
 * Complements dependency scanning in CI. Deterministic and offline.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', 'generated']);
const IGNORED_FILES = new Set(['pnpm-lock.yaml']);
const BINARY_EXTENSIONS = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|pdf|zip|gz|mp4)$/i;
const MAX_BYTES = 512 * 1024;

const RULES = [
  { id: 'private-key', pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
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

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

const findings = [];
let scanned = 0;

for (const file of walk(repoRoot)) {
  const name = path.basename(file);
  if (IGNORED_FILES.has(name) || BINARY_EXTENSIONS.test(name)) continue;
  try {
    if (statSync(file).size > MAX_BYTES) continue;
    const content = readFileSync(file, 'utf8');
    scanned += 1;
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(content)) !== null) {
        const matchText = match[0];
        if (rule.skip && rule.skip(file, matchText)) continue;
        const line = content.slice(0, match.index).split('\n').length;
        findings.push({
          rule: rule.id,
          file: path.relative(repoRoot, file).split(path.sep).join('/'),
          line,
        });
      }
    }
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
