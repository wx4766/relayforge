import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

/**
 * Contract gate for per-endpoint governance metadata
 * (docs/architecture/04 §12, AGENTS.md §6, ADR-0010).
 *
 * Every OpenAPI operation must declare actor, permission, scope, idempotency,
 * audit actions and whether agents may call it. The permission declaration must
 * agree with tests/security/authorization-manifest.json so the contract and the
 * authorization test baseline cannot drift apart.
 */
const repoRoot = path.resolve(__dirname, '../..');
const openapi = yaml.load(
  readFileSync(path.join(repoRoot, 'packages/ack-api/openapi/openapi.yaml'), 'utf8'),
) as {
  paths: Record<string, Record<string, Record<string, unknown>>>;
};
const manifest = JSON.parse(
  readFileSync(path.join(repoRoot, 'tests/security/authorization-manifest.json'), 'utf8'),
) as {
  publicEndpoints: { method: string; path: string }[];
  protectedEndpoints: { method: string; path: string; permission: string | null }[];
};
const catalog = readFileSync(path.join(repoRoot, 'docs/api/endpoint-catalog.md'), 'utf8');

const ACTORS = new Set(['public', 'human', 'agent', 'any']);
const SCOPES = new Set(['public', 'self', 'organization', 'project', 'deployment']);
const IDEMPOTENCY = new Set(['read-only', 'natural', 'none', 'idempotency-key']);
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface OperationRow {
  key: string;
  operationId: string;
  method: string;
  path: string;
  op: Record<string, unknown>;
  manifest?: { permission: string | null; public: boolean };
}

const manifestByKey = new Map<string, { permission: string | null; public: boolean }>();
for (const entry of manifest.publicEndpoints) {
  manifestByKey.set(`${entry.method} ${entry.path}`, { permission: null, public: true });
}
for (const entry of manifest.protectedEndpoints) {
  manifestByKey.set(`${entry.method} ${entry.path}`, {
    permission: entry.permission,
    public: false,
  });
}

const rows: OperationRow[] = [];
for (const [pathKey, item] of Object.entries(openapi.paths)) {
  for (const method of METHODS) {
    const op = item?.[method] as Record<string, unknown> | undefined;
    if (!op) continue;
    const apiPath = `/api/v1${pathKey.replace(/\{(\w+)\}/g, ':$1')}`;
    rows.push({
      key: `${method.toUpperCase()} ${apiPath}`,
      operationId: String(op.operationId),
      method: method.toUpperCase(),
      path: apiPath,
      op,
      manifest: manifestByKey.get(`${method.toUpperCase()} ${apiPath}`),
    });
  }
}

describe('endpoint governance contract', () => {
  it('documents every operation with complete x-ack-* metadata', () => {
    expect(rows.length).toBe(132);
    for (const { key, op } of rows) {
      expect(op['x-ack-actor'], `${key} actor`).toBeTypeOf('string');
      expect(ACTORS.has(op['x-ack-actor'] as string), `${key} actor value`).toBe(true);
      expect(
        Object.prototype.hasOwnProperty.call(op, 'x-ack-permission'),
        `${key} permission`,
      ).toBe(true);
      expect(SCOPES.has(op['x-ack-scope'] as string), `${key} scope value`).toBe(true);
      expect(IDEMPOTENCY.has(op['x-ack-idempotency'] as string), `${key} idempotency value`).toBe(
        true,
      );
      expect(typeof op['x-ack-agent-callable'], `${key} agent callable`).toBe('boolean');
      expect(Array.isArray(op['x-ack-audit']), `${key} audit`).toBe(true);
      for (const action of op['x-ack-audit'] as unknown[]) {
        expect(typeof action, `${key} audit entry`).toBe('string');
      }
    }
  });

  it('keeps actor, agent callable and idempotency declarations consistent', () => {
    for (const { key, method, op } of rows) {
      const actor = op['x-ack-actor'] as string;
      const agentCallable = op['x-ack-agent-callable'] as boolean;
      expect(agentCallable, `${key} agent callable for ${actor}`).toBe(actor !== 'human');
      const idempotency = op['x-ack-idempotency'] as string;
      if (method === 'GET') expect(idempotency, `${key} GET idempotency`).toBe('read-only');
      if (method === 'PUT') {
        expect(idempotency, `${key} PUT idempotency`).toBe('natural');
      }
      if (method === 'DELETE') {
        // DELETE is naturally idempotent; state-changing deletes may additionally
        // accept Idempotency-Key so replays return the original outcome (RF-008).
        expect(['natural', 'idempotency-key'], `${key} DELETE idempotency`).toContain(idempotency);
      }
      if (method === 'POST' || method === 'PATCH') {
        expect(['none', 'natural', 'idempotency-key'], `${key} ${method} idempotency`).toContain(
          idempotency,
        );
      }
    }
  });

  it('matches permissions against the authorization manifest', () => {
    for (const { key, op, manifest: manifestEntry } of rows) {
      expect(manifestEntry, `${key} missing from authorization manifest`).toBeDefined();
      expect(op['x-ack-permission'], `${key} permission`).toEqual(
        manifestEntry?.permission ?? null,
      );
      if (manifestEntry?.public) {
        expect(op.security, `${key} public operation must opt out of global security`).toEqual([]);
      }
      const actor = op['x-ack-actor'] as string;
      expect(actor === 'public', `${key} public actor only on public operations`).toBe(
        Boolean(manifestEntry?.public && key.startsWith('GET /api/v1/health')),
      );
    }
  });

  it('keeps the generated endpoint catalog in sync with all operation ids', () => {
    for (const { operationId } of rows) {
      expect(catalog, `catalog missing ${operationId}`).toContain(`\`${operationId}\``);
    }
  });
});
