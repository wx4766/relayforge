import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadHostEnv, parseEnvFile, resolveSecretFiles } from '../src/env';

describe('minimal host env loader', () => {
  let tempDir: string | undefined;
  const makeTempDir = (): string => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'ack-host-env-'));
    return tempDir;
  };

  afterEach(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('parses KEY=VALUE lines, quotes and comments while ignoring duplicates and invalid keys', () => {
    const parsed = parseEnvFile(
      [
        '# comment',
        'DATABASE_URL=postgres://host/db',
        'PORT = 3100',
        'QUOTED="hello world"',
        "SINGLE='x y'",
        'DUP=first',
        'DUP=second',
        '1INVALID=nope',
        'NO_EQUALS',
        'EMPTY=',
      ].join('\n'),
    );
    expect(parsed).toEqual({
      DATABASE_URL: 'postgres://host/db',
      PORT: '3100',
      QUOTED: 'hello world',
      SINGLE: 'x y',
      DUP: 'first',
      EMPTY: '',
    });
  });

  it('loads env files in order without overriding explicit env, then resolves _FILE secrets', () => {
    const dir = makeTempDir();
    const first = path.join(dir, 'first.env');
    const second = path.join(dir, 'second.env');
    const secret = path.join(dir, 'jwt.secret');
    writeFileSync(first, 'DATABASE_URL=postgres://from-file\nSHARED=first\n');
    writeFileSync(second, 'SHARED=second\nS3_ACCESS_KEY=from-second\n');
    writeFileSync(secret, 'host-secret-value\n');
    const env: NodeJS.ProcessEnv = {
      SHARED: 'explicit',
      AUTH_JWT_SECRET_FILE: secret,
    };
    const result = loadHostEnv({
      env,
      envFiles: [first, second, path.join(dir, 'missing.env')],
    });
    expect(result.loadedFiles).toEqual([first, second]);
    expect(result.loadedSecrets).toEqual(['AUTH_JWT_SECRET']);
    expect(env.DATABASE_URL).toBe('postgres://from-file');
    expect(env.SHARED).toBe('explicit');
    expect(env.S3_ACCESS_KEY).toBe('from-second');
    expect(env.AUTH_JWT_SECRET).toBe('host-secret-value');
  });

  it('keeps explicit secrets, ignores empty secret files and fails fast on unreadable files', () => {
    const dir = makeTempDir();
    const empty = path.join(dir, 'empty.secret');
    writeFileSync(empty, '\n');
    const explicit: NodeJS.ProcessEnv = {
      DATABASE_URL: 'postgres://explicit',
      DATABASE_URL_FILE: path.join(dir, 'missing.secret'),
    };
    expect(resolveSecretFiles(explicit)).toEqual([]);
    expect(explicit.DATABASE_URL).toBe('postgres://explicit');

    const emptySecret: NodeJS.ProcessEnv = { S3_SECRET_KEY_FILE: empty };
    expect(resolveSecretFiles(emptySecret)).toEqual([]);
    expect(emptySecret.S3_SECRET_KEY).toBeUndefined();

    expect(() =>
      resolveSecretFiles({ S3_ACCESS_KEY_FILE: path.join(dir, 'missing.secret') }),
    ).toThrow();
  });
});
