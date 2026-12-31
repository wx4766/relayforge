import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const scheduledScript = path.join(repoRoot, 'deploy/backup/backup-scheduled.sh');
const offsiteScript = path.join(repoRoot, 'deploy/backup/offsite-archive.sh');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'relayforge-backup-test-'));
  tempDirs.push(dir);
  return dir;
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function makeFakePgTools(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const fakeDump = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'file=""',
    'for arg in "$@"; do',
    '  case "$arg" in',
    '    --file=*) file="${arg#--file=}" ;;',
    '  esac',
    'done',
    '[ -n "$file" ] || { echo "missing --file" >&2; exit 1; }',
    'printf "PGDMP fake dump %s\\n" "$(date -u +%s%N)" > "$file"',
    '',
  ].join('\n');
  const fakeRestore = ['#!/usr/bin/env bash', 'exit 0', ''].join('\n');
  for (const [name, content] of [
    ['pg_dump', fakeDump],
    ['pg_restore', fakeRestore],
  ] as const) {
    const file = path.join(dir, name);
    writeFileSync(file, content, 'utf8');
    chmodSync(file, 0o755);
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('P1-4 backup cron and offsite archive scripts', () => {
  it('runs a scheduled backup and archives it to a local offsite target with checksum verification', () => {
    const temp = makeTempDir();
    const fakeBin = path.join(temp, 'bin');
    const backupDir = path.join(temp, 'backups');
    const offsiteDir = path.join(temp, 'offsite');
    const envFile = path.join(temp, 'backup.env');
    makeFakePgTools(fakeBin);
    writeFileSync(
      envFile,
      [
        'DATABASE_URL=postgresql://relayforge:test@127.0.0.1:5432/relayforge',
        `BACKUP_DIR=${backupDir}`,
        `OFFSITE_DEST=${offsiteDir}`,
        `BACKUP_LOCK_FILE=${path.join(temp, 'backup.lock')}`,
        'BACKUP_RETENTION_DAYS=14',
        'BACKUP_RETENTION_COUNT=3',
        '',
      ].join('\n'),
    );
    const result = spawnSync('bash', [scheduledScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_ENV_FILE: envFile,
        PG_DUMP_BIN: path.join(fakeBin, 'pg_dump'),
        PG_RESTORE_BIN: path.join(fakeBin, 'pg_restore'),
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('starting PostgreSQL backup');
    expect(result.stdout).toContain('backup complete:');
    expect(result.stdout).toContain('verified=1');

    const dumps = readdirSync(backupDir).filter((file) => file.endsWith('.dump'));
    expect(dumps).toHaveLength(1);
    const dumpPath = path.join(backupDir, dumps[0]);
    const sidecarPath = `${dumpPath}.sha256`;
    expect(existsSync(sidecarPath)).toBe(true);
    const dumpBytes = readFileSync(dumpPath);
    expect(readFileSync(sidecarPath, 'utf8').trim()).toBe(sha256(dumpBytes));
    const offsiteDump = path.join(offsiteDir, dumps[0]);
    expect(existsSync(offsiteDump)).toBe(true);
    expect(readFileSync(offsiteDump).equals(dumpBytes)).toBe(true);
    expect(existsSync(`${offsiteDump}.sha256`)).toBe(true);
  });

  it('refuses to archive a dump with a missing or mismatched checksum sidecar', () => {
    const temp = makeTempDir();
    const dump = path.join(temp, 'relayforge-20261231T000000Z.dump');
    writeFileSync(dump, 'fake-dump-bytes', 'utf8');
    const offsiteDir = path.join(temp, 'offsite');

    const missing = spawnSync('bash', [offsiteScript, dump], {
      encoding: 'utf8',
      env: { ...process.env, OFFSITE_DEST: offsiteDir },
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('checksum sidecar missing');

    writeFileSync(`${dump}.sha256`, `${'0'.repeat(64)}  ${path.basename(dump)}\n`, 'utf8');
    const mismatch = spawnSync('bash', [offsiteScript, dump], {
      encoding: 'utf8',
      env: { ...process.env, OFFSITE_DEST: offsiteDir },
    });
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toContain('checksum mismatch');
    expect(existsSync(offsiteDir)).toBe(false);
  });

  it('skips overlapping scheduled runs while another backup holds the lock', async () => {
    const temp = makeTempDir();
    const lockFile = path.join(temp, 'backup.lock');
    const holder = spawn('bash', ['-c', 'exec 9>"$1"; flock 9; sleep 5', '_', lockFile], {
      stdio: 'ignore',
    });
    try {
      // Give the holder a moment to acquire the flock.
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
      const result = spawnSync('bash', [scheduledScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          BACKUP_ENV_FILE: path.join(temp, 'missing.env'),
          DATABASE_URL: 'postgresql://relayforge:test@127.0.0.1:5432/relayforge',
          OFFSITE_DEST: path.join(temp, 'offsite'),
          BACKUP_LOCK_FILE: lockFile,
        },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('another backup is already running');
    } finally {
      holder.kill('SIGKILL');
    }
  });
});
