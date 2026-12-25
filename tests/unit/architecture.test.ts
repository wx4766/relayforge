import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('architecture boundary gate', () => {
  it('passes the repository architecture check (ACK / domain / frontend / backend boundaries)', () => {
    const output = execFileSync(process.execPath, ['scripts/check-architecture.mjs'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(output).toContain('Architecture check PASSED');
  });
});
