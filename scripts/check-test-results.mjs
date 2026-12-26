#!/usr/bin/env node
/**
 * Test-results gate (test-hardening): a green run must not silently skip cases.
 *
 * Reads the Vitest JSON report written by `pnpm test:ci` and fails when any test
 * failed or was skipped. Database-backed suites use `describe.skipIf` when
 * TEST_DATABASE_URL is unset, so without this check a CI job that forgot the
 * database would still report success while covering only part of the suite.
 *
 * Set ALLOW_SKIPPED_TESTS=1 to downgrade skipped suites to a warning (local
 * runs without PostgreSQL). Failures always fail the gate.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.resolve(
  repoRoot,
  process.argv[2] ?? process.env.TEST_RESULTS_FILE ?? 'test-results/results.json',
);
const allowSkipped = process.env.ALLOW_SKIPPED_TESTS === '1';

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exitCode = 1;
}

if (!existsSync(reportPath)) {
  fail(`Vitest JSON report not found at ${reportPath}. Run \`pnpm test:ci\` first.`);
  process.exit();
}

const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const results = Array.isArray(report.testResults) ? report.testResults : [];
const skippedAssertions = [];
const failedAssertions = [];
const failedFiles = [];

for (const file of results) {
  const relative = path.relative(repoRoot, file.name);
  const assertions = Array.isArray(file.assertionResults) ? file.assertionResults : [];
  if (assertions.length === 0 && file.status !== 'passed') {
    failedFiles.push(`${relative} (${file.status}${file.message ? `: ${file.message}` : ''})`);
  }
  for (const assertion of assertions) {
    if (assertion.status === 'failed') {
      failedAssertions.push(`${relative} > ${assertion.fullName}`);
    } else if (
      assertion.status === 'skipped' ||
      assertion.status === 'pending' ||
      assertion.status === 'todo'
    ) {
      skippedAssertions.push(`${relative} > ${assertion.fullName}`);
    }
  }
}

const total = Number(report.numTotalTests ?? 0);
const passed = Number(report.numPassedTests ?? 0);
const failed = Math.max(Number(report.numFailedTests ?? 0), failedAssertions.length);
const skipped = Math.max(
  Number(report.numPendingTests ?? 0) + Number(report.numTodoTests ?? 0),
  skippedAssertions.length,
);
const failedFilesCount = Number(report.numFailedTestSuites ?? 0);

console.log(
  `[test-results] files=${results.length} total=${total} passed=${passed} failed=${failed} skipped=${skipped}`,
);

if (failed > 0 || failedFiles.length > 0 || failedFilesCount > 0 || report.success === false) {
  for (const failure of failedAssertions.slice(0, 20)) console.error(`  failed: ${failure}`);
  for (const failure of failedFiles.slice(0, 20)) console.error(`  failed file: ${failure}`);
  fail('One or more tests failed.');
}

if (skipped > 0) {
  const byFile = new Map();
  for (const skippedCase of skippedAssertions) {
    const file = skippedCase.split(' > ')[0];
    byFile.set(file, (byFile.get(file) ?? 0) + 1);
  }
  const summary = [...byFile.entries()].map(([file, count]) => `${file} (${count})`).join(', ');
  if (allowSkipped) {
    console.warn(`[WARN] ${skipped} skipped test(s) allowed by ALLOW_SKIPPED_TESTS=1: ${summary}`);
  } else {
    fail(
      `${skipped} test(s) were skipped; set TEST_DATABASE_URL so database suites run, ` +
        `or ALLOW_SKIPPED_TESTS=1 for a local partial run. Skipped: ${summary || 'unknown files'}`,
    );
  }
}

if (process.exitCode !== 1) {
  console.log('[OK] All tests passed with no skipped cases.');
}
