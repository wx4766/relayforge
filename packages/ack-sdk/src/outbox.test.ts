import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AckConnector,
  InMemoryOutboundQueue,
  SqliteOutboundQueue,
  type FetchLike,
  type FetchResponseLike,
} from './index';

const tempDirs: string[] = [];

function tempDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ack-outbox-'));
  tempDirs.push(dir);
  return path.join(dir, 'outbox.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function response(status: number, body: unknown): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'x-request-id' ? 'req-1' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

interface Captured {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

function scriptedFetch(
  handler: (call: Captured) => FetchResponseLike | Promise<FetchResponseLike>,
): {
  fetchImpl: FetchLike;
  calls: Captured[];
} {
  const calls: Captured[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Captured = {
      method: init.method,
      url,
      headers: { ...init.headers },
      ...(typeof init.body === 'string' ? { body: init.body } : {}),
    };
    calls.push(call);
    return handler(call);
  };
  return { fetchImpl, calls };
}

const TOKEN = {
  tokenType: 'Bearer',
  accessToken: 'agent-token',
  expiresIn: 900,
  principal: { id: 'agent-1', kind: 'AGENT', displayName: 'Agent' },
};

const TARGET = { projectId: 'p1', conversationId: 'c1' };
const MESSAGE = { intent: 'NOTIFY', payload: { text: 'durable hello' } };

describe('SqliteOutboundQueue', () => {
  it('persists FIFO items across reopens and deduplicates by idempotency key', () => {
    const dbPath = tempDb();
    const queue = new SqliteOutboundQueue(dbPath);
    queue.enqueue({ idempotencyKey: 'k1', path: 'p/a', body: { n: 1 }, queuedAt: 't1' });
    queue.enqueue({ idempotencyKey: 'k2', path: 'p/b', body: { n: 2 }, queuedAt: 't2' });
    queue.enqueue({ idempotencyKey: 'k1', path: 'p/a', body: { n: 9 }, queuedAt: 't3' });
    expect(queue.size()).toBe(2);
    expect(queue.peek()).toEqual({
      idempotencyKey: 'k1',
      path: 'p/a',
      body: { n: 1 },
      queuedAt: 't1',
    });
    queue.remove('k1');
    queue.close();

    const reopened = new SqliteOutboundQueue(dbPath);
    expect(reopened.size()).toBe(1);
    expect(reopened.peek()?.idempotencyKey).toBe('k2');
    reopened.remove('k2');
    expect(reopened.peek()).toBeNull();
    reopened.close();
  });

  it('keeps the in-memory queue contract', () => {
    const queue = new InMemoryOutboundQueue();
    queue.enqueue({ idempotencyKey: 'a', path: 'x', body: {}, queuedAt: 't' });
    queue.enqueue({ idempotencyKey: 'a', path: 'x', body: {}, queuedAt: 't' });
    expect(queue.size()).toBe(1);
    queue.remove('a');
    expect(queue.size()).toBe(0);
  });
});

describe('AckConnector durable outbox', () => {
  it('survives a restart and replays with the original Idempotency-Key', async () => {
    const dbPath = tempDb();
    const offline = scriptedFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    const first = new AckConnector({
      baseUrl: 'https://relayforge.test/api/v1',
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl: offline.fetchImpl,
      outboxPath: dbPath,
    });
    const buffered = await first.sendMessageOrBuffer(TARGET, MESSAGE, {
      idempotencyKey: 'msg-key-1',
    });
    expect(buffered).toEqual({ delivered: false, buffered: true });
    expect(first.bufferedCount).toBe(1);
    first.close();

    const online = scriptedFetch((call) => {
      if (call.url.endsWith('/agent/auth')) return response(200, TOKEN);
      if (call.method === 'POST' && call.url.includes('/messages')) {
        return response(201, { id: 'm-1', payload: { text: 'durable hello' } });
      }
      return response(404, { error: { code: 'NOT_FOUND', message: 'nope' } });
    });
    const second = new AckConnector({
      baseUrl: 'https://relayforge.test/api/v1',
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl: online.fetchImpl,
      outboxPath: dbPath,
    });
    expect(second.bufferedCount).toBe(1);
    const flushed = await second.flushOutboundBuffer();
    expect(flushed).toEqual({ flushed: 1, remaining: 0 });
    const messageCall = online.calls.find((call) => call.url.includes('/messages'));
    expect(messageCall?.url).toBe(
      'https://relayforge.test/api/v1/projects/p1/conversations/c1/messages',
    );
    expect(messageCall?.headers['idempotency-key']).toBe('msg-key-1');
    expect(messageCall?.headers.authorization).toBe('Bearer agent-token');
    expect(JSON.parse(messageCall?.body ?? '{}')).toEqual(MESSAGE);
    expect(second.bufferedCount).toBe(0);
    second.close();

    // Reopen once more: nothing is replayed twice.
    const reopened = new AckConnector({
      baseUrl: 'https://relayforge.test/api/v1',
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl: online.fetchImpl,
      outboxPath: dbPath,
    });
    expect(reopened.bufferedCount).toBe(0);
    reopened.close();
  });

  it('keeps items when replay still fails with a retryable error and enforces the buffer bound', async () => {
    const dbPath = tempDb();
    const offline = scriptedFetch(() => {
      throw new Error('offline');
    });
    const connector = new AckConnector({
      baseUrl: 'https://relayforge.test/api/v1',
      credentialId: 'cred-1',
      secret: 'secret-1',
      fetchImpl: offline.fetchImpl,
      outboxPath: dbPath,
      maxBufferSize: 1,
    });
    await connector.sendMessageOrBuffer(TARGET, MESSAGE, { idempotencyKey: 'k-a' });
    await expect(
      connector.sendMessageOrBuffer(TARGET, MESSAGE, { idempotencyKey: 'k-b' }),
    ).rejects.toThrow('Local outbound buffer is full');
    const failedFlush = await connector.flushOutboundBuffer();
    expect(failedFlush).toEqual({ flushed: 0, remaining: 1 });
    expect(connector.bufferedCount).toBe(1);
    connector.close();
  });
});
