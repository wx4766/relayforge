import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = resolve(__dirname, '../../deploy/backup/restore-postgres.sh');
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-restore-'));
  dirs.push(dir);
  return dir;
}

function fakePgRestore(dir: string): { bin: string; marker: string } {
  const bin = join(dir, 'pg_restore');
  const marker = join(dir, 'pg_restore.invoked');
  writeFileSync(bin, '#!/usr/bin/env bash\nprintf "%s" "$*" > "$MARKER"\nexit 0\n');
  chmodSync(bin, 0o755);
  return { bin, marker };
}

function run(args: string[], env: Record<string, string>) {
  return spawnSync('bash', [script, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const dir of dirs.splice(0, dirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('restore-postgres.sh checksum policy (RF-017 #3)', () => {
  it('fails closed when the checksum sidecar is missing', () => {
    const dir = tempDir();
    const dump = join(dir, 'relayforge.dump');
    writeFileSync(dump, 'dump-bytes');
    const { bin, marker } = fakePgRestore(dir);

    const result = run([dump, 'postgresql://user@db/target'], {
      PG_RESTORE_BIN: bin,
      MARKER: marker,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('checksum sidecar missing');
    expect(existsSync(marker)).toBe(false);
  });

  it('fails on checksum mismatch', () => {
    const dir = tempDir();
    const dump = join(dir, 'relayforge.dump');
    writeFileSync(dump, 'dump-bytes');
    writeFileSync(`${dump}.sha256`, `${'0'.repeat(64)}  ${dump}\n`);
    const { bin, marker } = fakePgRestore(dir);

    const result = run([dump, 'postgresql://user@db/target'], {
      PG_RESTORE_BIN: bin,
      MARKER: marker,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('checksum mismatch');
    expect(existsSync(marker)).toBe(false);
  });

  it('restores when the sidecar matches', () => {
    const dir = tempDir();
    const dump = join(dir, 'relayforge.dump');
    const bytes = Buffer.from('dump-bytes');
    writeFileSync(dump, bytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(`${dump}.sha256`, `${digest}  ${dump}\n`);
    const { bin, marker } = fakePgRestore(dir);

    const result = run([dump, 'postgresql://user@db/target'], {
      PG_RESTORE_BIN: bin,
      MARKER: marker,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('restored');
    expect(existsSync(marker)).toBe(true);
  });

  it('proceeds without a sidecar only with the explicit --allow-missing-checksum override', () => {
    const dir = tempDir();
    const dump = join(dir, 'relayforge.dump');
    writeFileSync(dump, 'dump-bytes');
    const { bin, marker } = fakePgRestore(dir);

    const result = run([dump, 'postgresql://user@db/target', '--allow-missing-checksum'], {
      PG_RESTORE_BIN: bin,
      MARKER: marker,
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('--allow-missing-checksum');
    expect(existsSync(marker)).toBe(true);
  });

  it('rejects unknown arguments', () => {
    const dir = tempDir();
    const dump = join(dir, 'relayforge.dump');
    writeFileSync(dump, 'dump-bytes');
    const result = run([dump, 'postgresql://user@db/target', '--bogus'], {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unknown argument');
  });
});
