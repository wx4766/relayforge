import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

interface Finding {
  rule: string;
  file: string;
  line: number;
}

const scriptUrl = new URL('../../scripts/check-secrets.mjs', import.meta.url).href;
const scanner = (await import(scriptUrl)) as {
  scanContent: (file: string, content: string) => Finding[];
  isIgnoredPath: (relativePath: string) => boolean;
};

describe('check-secrets scanner', () => {
  it('terminates and reports every private key (non-global rule is promoted to global)', () => {
    const content = [
      'const a = 1;',
      '-----BEGIN PRIVATE KEY-----',
      'more text',
      '-----BEGIN RSA PRIVATE KEY-----',
      '',
    ].join('\n');
    const findings = scanner.scanContent(`${process.cwd()}/src/leak.ts`, content);
    expect(findings).toEqual([
      { rule: 'private-key', file: 'src/leak.ts', line: 2 },
      { rule: 'private-key', file: 'src/leak.ts', line: 4 },
    ]);
  });

  it('still detects generic secret literals in non-test source files', () => {
    const findings = scanner.scanContent(
      `${process.cwd()}/src/config.ts`,
      "const password = 'hunter2hunter2';\n",
    );
    expect(findings).toEqual([{ rule: 'generic-secret-literal', file: 'src/config.ts', line: 1 }]);
  });

  it('ignores gitignored local runtime directories (TLS keys, deployment secrets, demo output)', () => {
    expect(scanner.isIgnoredPath('deploy/certs/privkey.pem')).toBe(true);
    expect(scanner.isIgnoredPath('deploy/secrets/database_url')).toBe(true);
    expect(scanner.isIgnoredPath('.demo/credentials.json')).toBe(true);
    expect(scanner.isIgnoredPath('src/config.ts')).toBe(false);
    expect(scanner.isIgnoredPath('deploy/README.md')).toBe(false);
  });

  it('runs as a CLI over the repository and exits 0 when clean', () => {
    const result = spawnSync(process.execPath, ['scripts/check-secrets.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Secret scan — scanned \d+ files, 5 rules/);
    expect(result.stdout).toContain('Secret scan PASSED');
  });
});
