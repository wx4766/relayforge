import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadFileSecrets } from '../../applications/relayforge-engineering/backend/src/env';

describe('secret file injection (_FILE)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rf-env-secrets-'));
  const secretFile = (name: string, content: string): string => {
    const file = path.join(dir, name);
    writeFileSync(file, content, 'utf8');
    return file;
  };

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('loads *_FILE variables into their base variables and strips trailing newlines', () => {
    const jwtFile = secretFile('jwt', 'super-secret-value\n');
    const s3File = secretFile('s3', 'line-one\r\nline-two\r\n');
    const env: NodeJS.ProcessEnv = {
      AUTH_JWT_SECRET_FILE: jwtFile,
      S3_SECRET_KEY_FILE: s3File,
      GITHUB_TOKEN: 'explicit-token',
      GITHUB_TOKEN_FILE: secretFile('github', 'file-token\n'),
      S3_ACCESS_KEY_FILE: '',
      _FILE: jwtFile,
      // Unrelated variables ending in _FILE are ignored (allowlist only).
      IDE_VSCODE_VERSION_UPDATE_FILE: 'https://example.invalid/version.json',
    };
    expect(loadFileSecrets(env)).toEqual(['AUTH_JWT_SECRET', 'S3_SECRET_KEY']);
    expect(env.AUTH_JWT_SECRET).toBe('super-secret-value');
    expect(env.S3_SECRET_KEY).toBe('line-one\r\nline-two');
    // Explicit environment variables always win over secret files.
    expect(env.GITHUB_TOKEN).toBe('explicit-token');
    expect(env.S3_ACCESS_KEY).toBeUndefined();
  });

  it('fails fast on unreadable secret files and skips empty secret files', () => {
    const missing = path.join(dir, 'missing-secret');
    expect(() => loadFileSecrets({ AUTH_JWT_SECRET_FILE: missing })).toThrow(
      `Secret file for AUTH_JWT_SECRET_FILE could not be read at ${missing}`,
    );
    const empty = secretFile('empty', '\n\n');
    const env: NodeJS.ProcessEnv = { AUTH_JWT_SECRET_FILE: empty };
    expect(loadFileSecrets(env)).toEqual([]);
    expect(env.AUTH_JWT_SECRET).toBeUndefined();
  });

  it('is a no-op when no secret files are configured', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
    expect(loadFileSecrets(env)).toEqual([]);
    expect(env).toEqual({ NODE_ENV: 'test' });
  });
});
