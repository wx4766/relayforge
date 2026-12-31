import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyRunnerAttestation } from '../../applications/relayforge-engineering/backend/src/patches/attestation';

const script = resolve(__dirname, '../../scripts/trusted-runner.mjs');
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-runner-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.VERIFICATION_TRUSTED_RUNNERS;
  for (const dir of dirs.splice(0, dirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('trusted-runner.mjs (P0-2)', () => {
  it('generates a key pair and signs an attestation accepted by the server verifier', () => {
    const dir = tempDir();
    execFileSync(process.execPath, [script, 'keygen', '--out', dir, '--issuer', 'ci-runner'], {
      encoding: 'utf8',
    });
    const publicInfo = JSON.parse(readFileSync(join(dir, 'runner-public.json'), 'utf8'));
    expect(publicInfo.issuer).toBe('ci-runner');
    expect(publicInfo.publicKeySpkiBase64.length).toBeGreaterThan(20);
    const keyPath = join(dir, 'runner-private.pem');

    const reportPath = join(dir, 'test-report.json');
    const reportBytes = Buffer.from('{"schema":"relayforge.engineering.test-report"}\n');
    writeFileSync(reportPath, reportBytes);
    const reportSha256 = createHash('sha256').update(reportBytes).digest('hex');
    const verificationRunId = randomUUID();
    const headSha = 'a'.repeat(40);
    const repository = 'wx4766/relayforge';
    const attestationPath = join(dir, 'attestation.json');

    execFileSync(
      process.execPath,
      [
        script,
        'sign',
        '--key',
        keyPath,
        '--issuer',
        'ci-runner',
        '--repository',
        repository,
        '--workflow',
        'relayforge-ci',
        '--run-id',
        '12345',
        '--head-sha',
        headSha,
        '--run',
        verificationRunId,
        '--report',
        reportPath,
        '--out',
        attestationPath,
      ],
      { encoding: 'utf8' },
    );
    const attestation = JSON.parse(readFileSync(attestationPath, 'utf8'));

    process.env.VERIFICATION_TRUSTED_RUNNERS = JSON.stringify({
      'ci-runner': publicInfo.publicKeySpkiBase64,
    });
    const expected = { verificationRunId, headSha, reportSha256, repository };
    expect(verifyRunnerAttestation(attestation, expected)).toMatchObject({
      ok: true,
      result: { issuer: 'ci-runner' },
    });

    // A tampered statement no longer verifies, and an unknown issuer is not trusted.
    expect(verifyRunnerAttestation({ ...attestation, repository: 'evil/repo' }, expected).ok).toBe(
      false,
    );
    expect(
      verifyRunnerAttestation(attestation, { ...expected, reportSha256: 'f'.repeat(64) }).ok,
    ).toBe(false);
    process.env.VERIFICATION_TRUSTED_RUNNERS = JSON.stringify({});
    expect(verifyRunnerAttestation(attestation, expected).ok).toBe(false);
  });
});
