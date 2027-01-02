import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SNAPSHOT_RELATIVE_PATH,
  checkApiSurface,
  collectApiSurface,
  compareApiSurface,
  readSnapshot,
} from '../../scripts/check-api-surface.mjs';

const ROOT = process.cwd();

describe('H1 — public API / SDK export surface compatibility gate', () => {
  let fixtureRoot: string;

  beforeAll(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'relayforge-api-surface-'));
  });

  afterAll(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it('keeps the committed snapshot identical to the current public export surface', () => {
    const result = checkApiSurface(ROOT);
    expect(result.breaking).toEqual([]);
    expect(result.added).toEqual([]);
    expect(result.removedPackages).toEqual([]);
    expect(result.ok).toBe(true);

    const snapshot = readSnapshot(ROOT);
    expect(snapshot?.schemaVersion).toBe('ack.api-surface/v1');
    expect(Object.keys(snapshot?.packages ?? {})).toHaveLength(6);
    expect(
      Object.values(snapshot?.packages ?? {}).reduce(
        (sum, symbols) => sum + Object.keys(symbols as Record<string, string>).length,
        0,
      ),
    ).toBe(276);
  });

  it('classifies removal, signature change, addition and package drift', () => {
    const baseline = {
      '@relayforge/ack-api': { apiPath: '(path: string) => string', ACK_API_VERSION: '"0.1.0"' },
      '@relayforge/ack-core': { PERMISSIONS: '{}' },
    };
    const current = {
      '@relayforge/ack-api': { ACK_API_VERSION: '"0.2.0"', newHelper: '() => void' },
      '@relayforge/ack-sdk': { AckConnector: 'class AckConnector' },
    };
    const diff = compareApiSurface({ packages: baseline }, current);
    expect(diff.breaking).toContain('@relayforge/ack-api.apiPath: export removed');
    expect(diff.breaking).toContain('@relayforge/ack-api.ACK_API_VERSION: signature changed');
    expect(diff.removedPackages).toEqual(['@relayforge/ack-core']);
    expect(diff.addedPackages).toEqual(['@relayforge/ack-sdk']);
    expect(diff.added).toEqual(
      expect.arrayContaining(['@relayforge/ack-api.newHelper', '@relayforge/ack-sdk.AckConnector']),
    );
  });

  it('reports drift on a modified fixture without touching the committed snapshot', () => {
    const committed = readFileSync(join(ROOT, SNAPSHOT_RELATIVE_PATH), 'utf8');
    const parsed = JSON.parse(committed);
    parsed.packages['@relayforge/ack-api'].ACK_API_VERSION = '"9.9.9"';
    parsed.packages['@relayforge/ack-api'].removedSymbol = '() => void';
    const snapshotFile = join(fixtureRoot, SNAPSHOT_RELATIVE_PATH);
    mkdirSync(join(fixtureRoot, 'docs/releases'), { recursive: true });
    writeFileSync(snapshotFile, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');

    const result = compareApiSurface(
      JSON.parse(readFileSync(snapshotFile, 'utf8')),
      collectApiSurface(ROOT),
    );
    expect(result.breaking).toEqual(
      expect.arrayContaining([
        '@relayforge/ack-api.ACK_API_VERSION: signature changed',
        '@relayforge/ack-api.removedSymbol: export removed',
      ]),
    );
    expect(readFileSync(join(ROOT, SNAPSHOT_RELATIVE_PATH), 'utf8')).toBe(committed);
  });

  it('runs as a CLI over the repository and fails on a drifted fixture', () => {
    const ok = spawnSync(process.execPath, ['scripts/check-api-surface.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('[check:api-surface] PASSED (6 packages, 276 exports)');
  });
});
