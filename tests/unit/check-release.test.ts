import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkReleaseGate } from '../../scripts/check-release.mjs';

const ROOT = process.cwd();
const REQUIRED = [
  'package.json',
  'pnpm-lock.yaml',
  'LICENSE',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'CODEOWNERS',
  '.env.example',
  'examples/README.md',
  'docs/releases',
  '.github/workflows',
  'domain-packs',
  'applications/relayforge-engineering/backend/prisma/migrations',
];

describe('RF-020 — open-source v0.1 release gate', () => {
  let fixtureRoot: string;

  beforeAll(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'relayforge-release-gate-'));
    for (const relative of REQUIRED) {
      cpSync(join(ROOT, relative), join(fixtureRoot, relative), { recursive: true });
    }
    expect(checkReleaseGate(fixtureRoot)).toEqual([]);
  });

  afterAll(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it('runs as a CLI over the repository and passes all release checks', () => {
    const result = spawnSync(process.execPath, ['scripts/check-release.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[check:release] PASSED');
    expect(result.stdout).toContain('SBOM + cosign keyless');
  });

  it('fails when community files, version, workflow signing or migration inventory drift', () => {
    const securityPath = join(fixtureRoot, 'SECURITY.md');
    const originalSecurity = readFileSync(securityPath, 'utf8');
    rmSync(securityPath);
    expect(checkReleaseGate(fixtureRoot)).toContain('missing or empty community file: SECURITY.md');
    writeFileSync(securityPath, originalSecurity);

    const pkgPath = join(fixtureRoot, 'package.json');
    const originalPkg = readFileSync(pkgPath, 'utf8');
    writeFileSync(pkgPath, originalPkg.replace('"version": "0.1.0"', '"version": "0.2.0"'));
    expect(checkReleaseGate(fixtureRoot)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('release manifest version 0.1.0 != package.json 0.2.0'),
      ]),
    );
    writeFileSync(pkgPath, originalPkg);

    const workflowPath = join(fixtureRoot, '.github/workflows/release.yml');
    const originalWorkflow = readFileSync(workflowPath, 'utf8');
    writeFileSync(workflowPath, originalWorkflow.replaceAll('cosign verify', 'echo skipped'));
    expect(checkReleaseGate(fixtureRoot)).toContain('release workflow missing: cosign verify');
    writeFileSync(workflowPath, originalWorkflow);

    const manifestPath = join(fixtureRoot, 'docs/releases/v0.1.0-manifest.json');
    const originalManifest = readFileSync(manifestPath, 'utf8');
    writeFileSync(manifestPath, originalManifest.replace('"ackCore": 10', '"ackCore": 9'));
    expect(checkReleaseGate(fixtureRoot)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ACK Core migration count 10 != manifest 9'),
      ]),
    );
    writeFileSync(manifestPath, originalManifest);

    expect(checkReleaseGate(fixtureRoot)).toEqual([]);
  });
});
