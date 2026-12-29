import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AckConnector,
  AckConnectorHttpError,
  type FetchLike,
  type FetchResponseLike,
} from './connector';
import { AckSdkConfigurationError } from './config';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): FetchResponseLike {
  const lower = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
}

function scriptedFetch(
  handler: (call: RecordedCall) => Promise<FetchResponseLike> | FetchResponseLike,
): { fetchImpl: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: RecordedCall = {
      url,
      method: init.method,
      headers: init.headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

const TOKEN = {
  tokenType: 'Bearer',
  accessToken: 'access-token-1',
  expiresIn: 900,
  principal: { id: 'principal-1', kind: 'AGENT', displayName: 'Agent One' },
};
const BASE = 'https://relayforge.example/api/v1';

const MESSAGE = {
  id: 'message-1',
  projectId: 'project-1',
  conversationId: 'conversation-1',
  channelId: null,
  threadId: null,
  senderPrincipalId: 'agent-1',
  intent: 'NOTIFY',
  schema: 'ack.message.text',
  schemaVersion: '1.0',
  payload: { text: 'hello' },
  schemaRegistered: true,
  artifactRefs: [],
  correlationId: null,
  causationId: null,
  correctsMessageId: null,
  createdAt: '2026-12-26T00:00:00.000Z',
};

describe('AckConnector', () => {
  it('validates configuration and message targets', async () => {
    expect(() => new AckConnector({ baseUrl: BASE, credentialId: '', secret: 's' })).toThrow(
      AckSdkConfigurationError,
    );
    const { fetchImpl } = scriptedFetch(() => jsonResponse(200, TOKEN));
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    await expect(
      connector.sendMessage({ projectId: 'p1' }, { intent: 'NOTIFY', payload: { text: 'x' } }),
    ).rejects.toBeInstanceOf(AckSdkConfigurationError);
    await expect(
      connector.sendMessage(
        { projectId: 'p1', conversationId: 'c1', channelId: 'ch1' },
        { intent: 'NOTIFY', payload: { text: 'x' } },
      ),
    ).rejects.toBeInstanceOf(AckSdkConfigurationError);
  });

  it('authenticates once and attaches the bearer token and query parameters', async () => {
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      if (call.url.includes('/agents/me/inbox')) {
        return jsonResponse(200, {
          items: [],
          limit: 20,
          offset: 0,
          total: 0,
          nextCursor: null,
          hasMore: false,
        });
      }
      return jsonResponse(200, { online: true });
    });
    const connector = new AckConnector({
      baseUrl: `${BASE}/`,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    const page = await connector.listInbox({ status: 'PENDING', limit: 20, offset: 0 });
    expect(page.total).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ url: `${BASE}/agent/auth`, method: 'POST' });
    expect(JSON.parse(String(calls[0]?.body ?? '{}'))).toEqual({
      credentialId: 'cred-1',
      secret: 'secret-1',
    });
    expect(calls[1]?.url).toBe(`${BASE}/agents/me/inbox?status=PENDING&limit=20&offset=0`);
    expect(calls[1]?.headers.authorization).toBe('Bearer access-token-1');
    expect(calls[1]?.headers.accept).toBe('application/json');

    await connector.heartbeat();
    expect(calls[2]?.url).toBe(`${BASE}/agents/me/heartbeat`);
    expect(calls[2]?.method).toBe('POST');
    expect(calls[2]?.headers.authorization).toBe('Bearer access-token-1');
  });

  it('propagates a configured trace id on auth and API calls', async () => {
    const traceId = 'c'.repeat(32);
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      return jsonResponse(200, { online: true });
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
      traceId,
    });
    await connector.heartbeat();
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.headers['x-trace-id']).toBe(traceId);
      expect(call.headers.traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    }
    expect(
      () =>
        new AckConnector({
          baseUrl: BASE,
          credentialId: 'cred-1',
          secret: 'secret-1',
          fetchImpl,
          traceId: 'not-hex',
        }),
    ).toThrow(AckSdkConfigurationError);
  });

  it('re-authenticates once when an access token is rejected with 401', async () => {
    let inboxAttempts = 0;
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) {
        const accessToken =
          calls.filter((item) => item.url.endsWith('/agent/auth')).length === 1
            ? 'expired-token'
            : 'fresh-token';
        return jsonResponse(200, { ...TOKEN, accessToken });
      }
      inboxAttempts += 1;
      if (inboxAttempts === 1) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token', requestId: 'r1' },
        });
      }
      return jsonResponse(200, {
        items: [],
        limit: 50,
        offset: 0,
        total: 0,
        nextCursor: null,
        hasMore: false,
      });
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    await connector.listInbox();
    expect(calls.map((call) => `${call.method} ${call.url.replace(BASE, '')}`)).toEqual([
      'POST /agent/auth',
      'GET /agents/me/inbox',
      'POST /agent/auth',
      'GET /agents/me/inbox',
    ]);
    expect(calls[3]?.headers.authorization).toBe('Bearer fresh-token');
  });

  it('sends messages with Idempotency-Key and returns structured HTTP errors', async () => {
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      if (call.headers['idempotency-key'] === 'conflict-key') {
        return jsonResponse(
          409,
          {
            error: {
              code: 'CONFLICT',
              message: 'Idempotency-Key was reused with a different request',
              requestId: 'req-9',
            },
          },
          { 'x-request-id': 'req-9' },
        );
      }
      return jsonResponse(201, MESSAGE);
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    const sent = await connector.sendMessage(
      { projectId: 'project-1', conversationId: 'conversation-1' },
      { intent: 'NOTIFY', payload: { text: 'hello' } },
      { idempotencyKey: 'key-1' },
    );
    expect(sent.id).toBe('message-1');
    const sendCall = calls[1];
    expect(sendCall?.url).toBe(`${BASE}/projects/project-1/conversations/conversation-1/messages`);
    expect(sendCall?.headers['idempotency-key']).toBe('key-1');
    expect(JSON.parse(String(sendCall?.body ?? '{}'))).toEqual({
      intent: 'NOTIFY',
      payload: { text: 'hello' },
    });

    const conflict = await connector
      .sendMessage(
        { projectId: 'project-1', channelId: 'channel-1' },
        { intent: 'NOTIFY', payload: { text: 'different' } },
        { idempotencyKey: 'conflict-key' },
      )
      .catch((error: unknown) => error);
    expect(conflict).toBeInstanceOf(AckConnectorHttpError);
    expect(conflict).toMatchObject({ status: 409, code: 'CONFLICT', requestId: 'req-9' });
  });

  it('drives the receipt chain in pollOnce and invokes the handler per entry', async () => {
    const entry = {
      id: 'entry-1',
      projectId: 'project-1',
      deliveryId: 'delivery-1',
      messageId: 'message-1',
      recipientPrincipalId: 'agent-1',
      status: 'PENDING',
      acknowledgedAt: null,
      processedAt: null,
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      message: MESSAGE,
    };
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      if (call.method === 'GET' && call.url.includes('/agents/me/inbox')) {
        return jsonResponse(200, {
          items: [entry],
          limit: 50,
          offset: 0,
          total: 1,
          nextCursor: null,
          hasMore: false,
        });
      }
      if (call.url.endsWith('/acknowledge')) {
        return jsonResponse(200, { ...entry, status: 'ACKNOWLEDGED', acknowledgedAt: 't1' });
      }
      if (call.url.endsWith('/process')) {
        return jsonResponse(200, {
          ...entry,
          status: 'PROCESSED',
          acknowledgedAt: 't1',
          processedAt: 't2',
        });
      }
      throw new Error(`unexpected ${call.method} ${call.url}`);
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    const seen: string[] = [];
    const results = await connector.pollOnce({
      limit: 10,
      autoAcknowledge: true,
      autoProcess: true,
      onEntry: (item) => {
        seen.push(`${item.id}:${item.status}`);
      },
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe('PROCESSED');
    expect(seen).toEqual(['entry-1:ACKNOWLEDGED']);
    expect(calls.map((call) => `${call.method} ${call.url.replace(BASE, '')}`)).toEqual([
      'POST /agent/auth',
      'GET /agents/me/inbox?limit=10',
      'POST /agents/me/inbox/entry-1/acknowledge',
      'POST /agents/me/inbox/entry-1/process',
    ]);
  });

  it('buffers outbound messages while offline and flushes with the same idempotency key', async () => {
    let online = false;
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) {
        if (!online) throw new Error('network unreachable');
        return jsonResponse(200, TOKEN);
      }
      if (!online) throw new Error('network unreachable');
      return jsonResponse(201, MESSAGE);
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
      maxBufferSize: 2,
    });

    // First attempt fails at authentication time -> buffered locally.
    const first = await connector.sendMessageOrBuffer(
      { projectId: 'project-1', conversationId: 'conversation-1' },
      { intent: 'NOTIFY', payload: { text: 'offline 1' } },
      { idempotencyKey: 'fixed-key-1' },
    );
    expect(first).toEqual({ delivered: false, buffered: true });
    expect(connector.bufferedCount).toBe(1);

    // Fill the buffer, then reject one more while still offline.
    await connector.sendMessageOrBuffer(
      { projectId: 'project-1', conversationId: 'conversation-1' },
      { intent: 'NOTIFY', payload: { text: 'offline 2' } },
      { idempotencyKey: 'fixed-key-2' },
    );
    await expect(
      connector.sendMessageOrBuffer(
        { projectId: 'project-1', conversationId: 'conversation-1' },
        { intent: 'NOTIFY', payload: { text: 'offline 3' } },
        { idempotencyKey: 'fixed-key-3' },
      ),
    ).rejects.toBeInstanceOf(AckSdkConfigurationError);

    online = true;
    const beforeFlush = calls.length;
    const flushed = await connector.flushOutboundBuffer();
    expect(flushed).toEqual({ flushed: 2, remaining: 0 });
    const sendCalls = calls
      .slice(beforeFlush)
      .filter((call) => call.method === 'POST' && call.url.endsWith('/messages'));
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls.map((call) => call.headers['idempotency-key'])).toEqual([
      'fixed-key-1',
      'fixed-key-2',
    ]);
  });

  it('does not buffer non-retryable client errors', async () => {
    const { fetchImpl } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      return jsonResponse(400, {
        error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', requestId: 'r2' },
      });
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    await expect(
      connector.sendMessageOrBuffer(
        { projectId: 'project-1', conversationId: 'conversation-1' },
        { intent: 'NOTIFY', payload: { text: 'bad' } },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(connector.bufferedCount).toBe(0);
  });

  it('uploads an artifact through create/PUT/finalize and issues a download ticket', async () => {
    const bytes = new TextEncoder().encode('evidence bytes');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const artifact = {
      id: 'artifact-1',
      projectId: 'project-1',
      name: 'log.txt',
      artifactType: 'file',
      contentType: 'text/plain',
      sizeBytes: bytes.byteLength,
      sha256,
      version: 1,
      supersedesArtifactId: null,
      status: 'AVAILABLE',
      sourcePrincipalId: 'agent-1',
      workItemId: null,
      executionId: null,
      retentionUntil: null,
      availableAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      if (call.method === 'POST' && call.url.endsWith('/projects/project-1/artifacts')) {
        return jsonResponse(201, {
          artifact: { ...artifact, status: 'PENDING_UPLOAD' },
          upload: {
            url: 'https://storage.example/upload/123',
            method: 'PUT',
            headers: { 'Content-Type': 'text/plain' },
            expiresAt: '2026-12-27T00:15:00.000Z',
          },
        });
      }
      if (call.method === 'PUT' && call.url === 'https://storage.example/upload/123') {
        return jsonResponse(200, {});
      }
      if (call.method === 'POST' && call.url.endsWith('/artifacts/artifact-1/finalize')) {
        return jsonResponse(200, artifact);
      }
      if (call.method === 'POST' && call.url.endsWith('/artifacts/artifact-1/download-url')) {
        return jsonResponse(200, {
          url: 'https://storage.example/download/123',
          method: 'GET',
          expiresAt: '2026-12-27T00:20:00.000Z',
        });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });

    const uploaded = await connector.uploadArtifact({
      projectId: 'project-1',
      name: 'log.txt',
      contentType: 'text/plain',
      bytes,
    });
    expect(uploaded).toEqual(artifact);

    const createCall = calls.find(
      (call) => call.method === 'POST' && call.url.endsWith('/projects/project-1/artifacts'),
    );
    expect(JSON.parse(String(createCall?.body))).toEqual({
      name: 'log.txt',
      contentType: 'text/plain',
      sizeBytes: bytes.byteLength,
      sha256,
    });
    const putCall = calls.find((call) => call.method === 'PUT');
    expect(putCall?.url).toBe('https://storage.example/upload/123');
    // The presigned PUT uses exactly the ticket headers and never leaks the bearer token.
    expect(putCall?.headers).toEqual({ 'Content-Type': 'text/plain' });
    expect(putCall?.body).toEqual(bytes);
    // Finalize happens only after the bytes were uploaded.
    const order = calls.map((call) => `${call.method} ${call.url}`);
    expect(order.findIndex((entry) => entry.startsWith('PUT '))).toBeLessThan(
      order.findIndex((entry) => entry.endsWith('/finalize')),
    );

    const download = await connector.getArtifactDownloadUrl('project-1', 'artifact-1');
    expect(download).toEqual({
      url: 'https://storage.example/download/123',
      method: 'GET',
      expiresAt: '2026-12-27T00:20:00.000Z',
    });
  });

  it('fails with a typed error when the presigned object upload is rejected', async () => {
    const bytes = new TextEncoder().encode('evidence bytes');
    const { fetchImpl, calls } = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return jsonResponse(200, TOKEN);
      if (call.method === 'POST' && call.url.endsWith('/projects/project-1/artifacts')) {
        return jsonResponse(201, {
          artifact: {
            id: 'artifact-1',
            projectId: 'project-1',
            name: 'log.txt',
            artifactType: 'file',
            contentType: 'text/plain',
            sizeBytes: bytes.byteLength,
            sha256: 'a'.repeat(64),
            version: 1,
            supersedesArtifactId: null,
            status: 'PENDING_UPLOAD',
            sourcePrincipalId: 'agent-1',
            workItemId: null,
            executionId: null,
            retentionUntil: null,
            availableAt: null,
            createdAt: '2026-12-27T00:00:00.000Z',
            updatedAt: '2026-12-27T00:00:00.000Z',
          },
          upload: {
            url: 'https://storage.example/upload/denied',
            method: 'PUT',
            headers: { 'Content-Type': 'text/plain' },
            expiresAt: '2026-12-27T00:15:00.000Z',
          },
        });
      }
      if (call.method === 'PUT') {
        return jsonResponse(403, {}, { 'x-request-id': 'upload-req-1' });
      }
      throw new Error(`unexpected call ${call.method} ${call.url}`);
    });
    const connector = new AckConnector({
      baseUrl: BASE,
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl,
    });
    await expect(
      connector.uploadArtifact({
        projectId: 'project-1',
        name: 'log.txt',
        contentType: 'text/plain',
        bytes,
      }),
    ).rejects.toMatchObject({
      name: 'AckConnectorHttpError',
      status: 403,
      code: 'ARTIFACT_UPLOAD_FAILED',
      requestId: 'upload-req-1',
    });
    expect(calls.some((call) => call.url.endsWith('/finalize'))).toBe(false);
  });
});
