import { describe, expect, it } from 'vitest';
import {
  ENGINEERING_SDK_PACKAGE,
  EngineeringApiError,
  EngineeringClient,
  EngineeringClientConfigurationError,
  createTestReport,
  type EngineeringFetch,
  type EngineeringFetchResponse,
} from './index';

function response(status: number, body: unknown): EngineeringFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'x-request-id' ? 'req-42' : null) },
    json: async () => body,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
}

function scripted(handler: (call: Call) => EngineeringFetchResponse): {
  fetchImpl: EngineeringFetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl: EngineeringFetch = async (url, init) => {
    const call: Call = { method: init.method, url, headers: { ...init.headers }, body: init.body };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

const ARTIFACT = {
  id: 'art-1',
  projectId: 'p1',
  name: 'fix.patch',
  artifactType: 'relayforge.engineering.patch',
  contentType: 'text/x-diff',
  sizeBytes: 5,
  sha256: 'a'.repeat(64),
  version: 1,
  status: 'AVAILABLE',
};

describe('EngineeringClient configuration', () => {
  it('exposes package identity and validates constructor input', () => {
    expect(ENGINEERING_SDK_PACKAGE).toBe('@relayforge/engineering-sdk');
    expect(() => new EngineeringClient({ baseUrl: 'ftp://x', accessToken: 't' })).toThrow(
      EngineeringClientConfigurationError,
    );
    expect(() => new EngineeringClient({ baseUrl: 'https://x.test/api/v1' })).toThrow(
      'accessToken or getAccessToken is required',
    );
    expect(
      () =>
        new EngineeringClient({
          baseUrl: 'https://user:pass@x.test/api/v1',
          accessToken: 't',
        }),
    ).toThrow('must not embed credentials');
  });
});

describe('EngineeringClient requests', () => {
  it('creates a patch proposal with bearer token and idempotency key', async () => {
    const { fetchImpl, calls } = scripted(() =>
      response(201, {
        id: 'patch-1',
        status: 'PROPOSED',
        verifications: [],
        mergeAuthorizations: [],
      }),
    );
    let tokenCalls = 0;
    const client = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1/',
      getAccessToken: async () => {
        tokenCalls += 1;
        return `token-${tokenCalls}`;
      },
      fetchImpl,
    });
    const created = await client.createPatchProposal(
      'p1',
      {
        defectCaseId: 'defect-1',
        patchArtifactId: 'art-1',
        repository: 'wx4766/relayforge',
        pullRequestNumber: 7,
        targetBranch: 'main',
        baseCommit: 'b'.repeat(40),
        headSha: 'a'.repeat(40),
        summary: 'Fix null guard',
      },
      'key-1',
    );
    expect(created.id).toBe('patch-1');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('https://relayforge.test/api/v1/projects/p1/patch-proposals');
    expect(calls[0]?.headers.authorization).toBe('Bearer token-1');
    expect(calls[0]?.headers['idempotency-key']).toBe('key-1');
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({
      defectCaseId: 'defect-1',
      patchArtifactId: 'art-1',
      headSha: 'a'.repeat(40),
    });
    expect(tokenCalls).toBe(1);
  });

  it('drives verification and merge authorization endpoints', async () => {
    const { fetchImpl, calls } = scripted((call) => {
      if (call.url.endsWith('/verifications')) {
        return response(201, { id: 'run-1', status: 'PENDING' });
      }
      if (call.url.endsWith('/complete')) {
        return response(200, { id: 'run-1', status: 'PASSED' });
      }
      if (call.url.includes('/merge-authorizations') && call.url.endsWith('/sync')) {
        return response(200, { decisionId: 'dec-1', applied: 'success', fresh: true });
      }
      return response(201, {
        decision: { id: 'dec-1' },
        snapshot: {},
        snapshotHash: 'f'.repeat(64),
      });
    });
    const client = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 'static-token',
      fetchImpl,
    });
    const run = await client.startVerification(
      'p1',
      'patch-1',
      { note: 'run tests' },
      'verify-key',
    );
    expect(run.id).toBe('run-1');
    expect(calls[0]?.headers['idempotency-key']).toBe('verify-key');
    expect(JSON.parse(String(calls[0]?.body))).toEqual({ note: 'run tests' });

    await client.completeVerification('p1', 'patch-1', 'run-1', {
      status: 'PASSED',
      reportArtifactId: 'report-1',
      summary: 'green',
      environment: { runner: 'agent-2' },
    });
    expect(calls[1]?.url).toBe(
      'https://relayforge.test/api/v1/projects/p1/patch-proposals/patch-1/verifications/run-1/complete',
    );
    expect(JSON.parse(String(calls[1]?.body))).toMatchObject({
      status: 'PASSED',
      reportArtifactId: 'report-1',
    });

    const authorization = await client.createMergeAuthorization(
      'p1',
      'patch-1',
      { reason: 'verified', expiresInSeconds: 3600 },
      'merge-key',
    );
    expect(authorization.decision.id).toBe('dec-1');
    expect(calls[2]?.headers['idempotency-key']).toBe('merge-key');
    expect(JSON.parse(String(calls[2]?.body))).toEqual({
      reason: 'verified',
      expiresInSeconds: 3600,
    });
    const synced = await client.syncMergeAuthorization('p1', 'patch-1', 'dec-1');
    expect(synced.applied).toBe('success');
    expect(calls[3]?.url).toBe(
      'https://relayforge.test/api/v1/projects/p1/patch-proposals/patch-1/merge-authorizations/dec-1/sync',
    );
  });

  it('uploads patch bytes via presign, anonymous PUT and finalize', async () => {
    const bytes = new TextEncoder().encode('diff');
    const { fetchImpl, calls } = scripted((call) => {
      if (call.method === 'POST' && call.url.endsWith('/artifacts')) {
        return response(201, {
          artifact: { ...ARTIFACT, status: 'PENDING_UPLOAD' },
          upload: {
            url: 'https://storage.test/bucket/staging-key?sig=1',
            method: 'PUT',
            headers: { 'Content-Type': 'text/x-diff' },
            expiresAt: '2026-12-29T00:00:00.000Z',
          },
        });
      }
      if (call.method === 'PUT') return response(200, {});
      if (call.method === 'POST' && call.url.endsWith('/finalize')) return response(200, ARTIFACT);
      return response(404, { error: { code: 'NOT_FOUND', message: 'missing' } });
    });
    const client = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 'agent-token',
      fetchImpl,
    });
    const artifact = await client.uploadArtifact(
      'p1',
      {
        name: 'fix.patch',
        contentType: 'text/x-diff',
        bytes,
        artifactType: 'relayforge.engineering.patch',
      },
      'upload-key',
    );
    expect(artifact).toEqual(ARTIFACT);
    expect(calls).toHaveLength(3);
    expect(calls[0]?.headers['idempotency-key']).toBe('upload-key');
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({
      name: 'fix.patch',
      artifactType: 'relayforge.engineering.patch',
      contentType: 'text/x-diff',
      sizeBytes: 4,
    });
    // Presigned PUT carries only the ticket headers, never the bearer token or trace context.
    expect(calls[1]?.url).toBe('https://storage.test/bucket/staging-key?sig=1');
    expect(calls[1]?.headers.authorization).toBeUndefined();
    expect(calls[1]?.headers['x-trace-id']).toBeUndefined();
    expect(calls[1]?.headers.traceparent).toBeUndefined();
    expect(calls[0]?.headers['x-trace-id']).toMatch(/^[0-9a-f]{32}$/);
    expect(calls[0]?.headers.traceparent).toMatch(
      new RegExp(`^00-${calls[0]?.headers['x-trace-id']}-[0-9a-f]{16}-01$`),
    );
    expect(calls[1]?.headers['Content-Type']).toBe('text/x-diff');
    expect(calls[1]?.body).toBe(bytes);
    expect(calls[2]?.url).toBe(
      'https://relayforge.test/api/v1/projects/p1/artifacts/art-1/finalize',
    );
  });

  it('propagates trace context and surfaces echoed trace ids on results and errors', async () => {
    const fixedTrace = 'a'.repeat(32);
    const okCalls: Call[] = [];
    const okFetch: EngineeringFetch = async (url, init) => {
      const call: Call = { method: init.method, url, headers: { ...init.headers } };
      okCalls.push(call);
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name) => {
            const lower = name.toLowerCase();
            if (lower === 'x-request-id') return 'req-ok';
            if (lower === 'x-trace-id') return call.headers['x-trace-id'] ?? null;
            return null;
          },
        },
        json: async () => [],
        text: async () => '[]',
      };
    };
    const client = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 't',
      fetchImpl: okFetch,
      traceId: fixedTrace,
    });
    await expect(client.listPatchProposals('p1')).resolves.toEqual([]);
    expect(okCalls[0]?.headers['x-trace-id']).toBe(fixedTrace);
    expect(okCalls[0]?.headers.traceparent).toMatch(
      new RegExp(`^00-${fixedTrace}-[0-9a-f]{16}-01$`),
    );
    expect(client.lastTraceId).toBe(fixedTrace);

    const errorFetch: EngineeringFetch = async () => ({
      ok: false,
      status: 409,
      headers: { get: (name) => (name.toLowerCase() === 'x-trace-id' ? 'b'.repeat(32) : null) },
      json: async () => ({ error: { code: 'CONFLICT', message: 'Stale' } }),
      text: async () => JSON.stringify({ error: { code: 'CONFLICT', message: 'Stale' } }),
    });
    const failing = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 't',
      fetchImpl: errorFetch,
    });
    await expect(failing.getPatchProposal('p1', 'patch-1')).rejects.toMatchObject({
      status: 409,
      traceId: 'b'.repeat(32),
    });

    const network = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 't',
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    });
    await expect(network.listPatchProposals('p1')).rejects.toMatchObject({
      status: 0,
      traceId: network.lastTraceId,
    });
    expect(network.lastTraceId).toMatch(/^[0-9a-f]{32}$/);

    expect(
      () =>
        new EngineeringClient({
          baseUrl: 'https://relayforge.test/api/v1',
          accessToken: 't',
          traceId: 'not-hex',
        }),
    ).toThrow('traceId must be 32 lowercase hex characters');
  });

  it('maps API error envelopes to EngineeringApiError and network failures to status 0', async () => {
    const { fetchImpl } = scripted(() =>
      response(409, {
        error: {
          code: 'CONFLICT',
          message: 'Snapshot is stale',
          requestId: 'req-envelope',
          details: { currentSnapshotHash: 'abc' },
        },
      }),
    );
    const client = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 't',
      fetchImpl,
    });
    await expect(client.getPatchProposal('p1', 'patch-1')).rejects.toMatchObject({
      name: 'EngineeringApiError',
      status: 409,
      code: 'CONFLICT',
      message: 'Snapshot is stale',
      requestId: 'req-envelope',
      details: { currentSnapshotHash: 'abc' },
    });
    await expect(client.getPatchProposal('p1', 'patch-1')).rejects.toBeInstanceOf(
      EngineeringApiError,
    );

    const failing = new EngineeringClient({
      baseUrl: 'https://relayforge.test/api/v1',
      accessToken: 't',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(failing.listPatchProposals('p1')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });
});

describe('createTestReport', () => {
  it('builds schema 1.1 documents and rejects inconsistent counts', () => {
    const report = createTestReport({
      patchHeadSha: 'a'.repeat(40),
      verificationRunId: '00000000-0000-4000-8000-000000000001',
      suite: 'unit',
      status: 'passed',
      tests: { total: 3, passed: 3, failed: 0, skipped: 0 },
      environment: { os: 'linux', runtime: 'node 22' },
    });
    expect(report).toMatchObject({
      schema: 'relayforge.engineering.test-report',
      schemaVersion: '1.1',
      suite: 'unit',
    });
    expect(() =>
      createTestReport({
        patchHeadSha: 'a'.repeat(40),
        verificationRunId: '00000000-0000-4000-8000-000000000001',
        suite: 'unit',
        status: 'passed',
        tests: { total: 2, passed: 0, failed: 0, skipped: 2 },
        environment: { os: 'linux', runtime: 'node 22' },
      }),
    ).toThrow('at least one passed');
    expect(() =>
      createTestReport({
        patchHeadSha: 'a'.repeat(40),
        verificationRunId: '00000000-0000-4000-8000-000000000001',
        suite: 'unit',
        status: 'failed',
        tests: { total: 2, passed: 2, failed: 0, skipped: 0 },
        environment: { os: 'linux', runtime: 'node 22' },
      }),
    ).toThrow('at least one failed');
  });
});
