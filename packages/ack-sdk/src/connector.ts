import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AckSdkConfigurationError, normalizeBaseUrl, type AckClientConfig } from './config';
import {
  InMemoryOutboundQueue,
  SqliteOutboundQueue,
  type AckOutboundQueue,
  type AckStoredOutbound,
} from './outbox';

/**
 * Minimal transport contract so the connector runs on any Node.js fetch
 * implementation and can be unit-tested without a network.
 */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface AckConnectorOptions {
  /** Platform API base URL including the /api/v1 prefix. */
  baseUrl: string;
  credentialId: string;
  secret: string;
  /** Optional fetch implementation (defaults to globalThis.fetch). */
  fetchImpl?: FetchLike;
  requestTimeoutMs?: number;
  /** Bounded local outbound buffer used while the platform is unreachable (M3-03). */
  maxBufferSize?: number;
  /**
   * Durable local outbound queue (RF-012). When set, buffered messages survive
   * process restarts and are replayed with their original Idempotency-Key.
   */
  outbox?: AckOutboundQueue;
  /** Convenience: open a SQLite-backed outbox at this file path. */
  outboxPath?: string;
  /**
   * Optional fixed 32-hex trace id. When set, every connector API call carries
   * `x-trace-id` and a W3C `traceparent` sharing this trace (RF-014).
   */
  traceId?: string;
}

export interface AckConnectorTarget {
  projectId: string;
  conversationId?: string;
  channelId?: string;
}

export interface AckOutgoingMessage {
  intent: string;
  payload: Record<string, unknown>;
  schema?: string;
  schemaVersion?: string;
  artifactRefs?: string[];
  correlationId?: string;
  causationId?: string;
}

export interface AckMessage {
  id: string;
  projectId: string;
  conversationId: string | null;
  channelId: string | null;
  threadId: string | null;
  senderPrincipalId: string;
  intent: string;
  schema: string;
  schemaVersion: string;
  payload: Record<string, unknown>;
  schemaRegistered: boolean;
  artifactRefs: string[];
  correlationId: string | null;
  causationId: string | null;
  correctsMessageId: string | null;
  createdAt: string;
}

export interface AckInboxEntry {
  id: string;
  projectId: string;
  deliveryId: string;
  messageId: string;
  recipientPrincipalId: string;
  status: 'PENDING' | 'ACKNOWLEDGED' | 'PROCESSED';
  acknowledgedAt: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
  message: AckMessage;
}

export interface AckInboxPage {
  items: AckInboxEntry[];
  limit: number;
  offset: number;
  total: number;
  /** Opaque keyset cursor for the next page; null when exhausted. */
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AckHeartbeatAck {
  receivedAt: string;
  online: boolean;
  status: string;
  lastHeartbeatAt: string;
  onlineWindowSeconds: number;
}

export interface AckAgentTokenResponse {
  tokenType: string;
  accessToken: string;
  expiresIn: number;
  principal: { id: string; kind: string; displayName: string };
}

export interface AckArtifact {
  id: string;
  projectId: string;
  name: string;
  artifactType: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  version: number;
  supersedesArtifactId: string | null;
  status: 'PENDING_UPLOAD' | 'AVAILABLE' | 'REJECTED' | 'DELETED';
  sourcePrincipalId: string;
  workItemId: string | null;
  executionId: string | null;
  retentionUntil: string | null;
  availableAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AckArtifactUploadInput {
  projectId: string;
  name: string;
  contentType: string;
  bytes: Uint8Array;
  artifactType?: string;
  workItemId?: string;
  executionId?: string;
  retentionUntil?: string;
}

export interface AckArtifactDownloadTicket {
  url: string;
  method: 'GET';
  expiresAt: string;
}

export interface AckPollOptions {
  status?: 'PENDING' | 'ACKNOWLEDGED' | 'PROCESSED';
  limit?: number;
  autoAcknowledge?: boolean;
  autoProcess?: boolean;
  onEntry?: (entry: AckInboxEntry) => void | Promise<void>;
}

export class AckConnectorHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null,
    details?: unknown,
  ) {
    super(message);
    this.name = 'AckConnectorHttpError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER = 50;

function isRetryableNetworkError(error: unknown): boolean {
  if (error instanceof AckConnectorHttpError) {
    return error.status === 429 || error.status >= 500;
  }
  // fetch network failure, abort/timeout, DNS, connection reset, etc.
  return true;
}

/**
 * Outbound-first Agent Connector (ADR-0006, M3-03).
 *
 * The connector authenticates with a one-time agent credential, polls the
 * durable inbox, sends messages with Idempotency-Key headers and buffers a
 * bounded number of outbound messages locally when the platform is
 * unreachable. It performs no reasoning and never opens an inbound port.
 */
export class AckConnector {
  private readonly baseUrl: string;
  private readonly credentialId: string;
  private readonly secret: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxBufferSize: number;
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private readonly outbox: AckOutboundQueue;
  private readonly traceId?: string;

  constructor(options: AckConnectorOptions) {
    const config: AckClientConfig = { baseUrl: options.baseUrl };
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    if (!options.credentialId || !options.secret) {
      throw new AckSdkConfigurationError('credentialId and secret are required');
    }
    if (options.traceId !== undefined && !/^[0-9a-f]{32}$/.test(options.traceId)) {
      throw new AckSdkConfigurationError('traceId must be 32 lowercase hex characters');
    }
    this.traceId = options.traceId;
    this.credentialId = options.credentialId;
    this.secret = options.secret;
    const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
    if (!options.fetchImpl && !globalFetch) {
      throw new AckSdkConfigurationError('No fetch implementation is available');
    }
    this.fetchImpl = options.fetchImpl ?? (globalFetch as FetchLike);
    this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBufferSize = options.maxBufferSize ?? DEFAULT_MAX_BUFFER;
    if (options.outbox && options.outboxPath) {
      throw new AckSdkConfigurationError('Specify either outbox or outboxPath, not both');
    }
    this.outbox =
      options.outbox ??
      (options.outboxPath
        ? new SqliteOutboundQueue(options.outboxPath)
        : new InMemoryOutboundQueue());
  }

  get bufferedCount(): number {
    return this.outbox.size();
  }

  /** Closes the underlying durable outbox, if the store exposes a close hook. */
  close(): void {
    this.outbox.close?.();
  }

  private async rawRequest(
    method: string,
    path: string,
    options: {
      body?: unknown;
      token?: string | null;
      idempotencyKey?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<FetchResponseLike> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.traceId) {
      headers['x-trace-id'] = this.traceId;
      headers.traceparent = `00-${this.traceId}-${randomBytes(8).toString('hex')}-01`;
    }
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    Object.assign(headers, options.headers ?? {});
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${this.baseUrl}/${path.replace(/^\/+/, '')}`;
    try {
      const init: Parameters<FetchLike>[1] = { method, headers, signal: controller.signal };
      if (options.body !== undefined) init.body = JSON.stringify(options.body);
      return await this.fetchImpl(url, init);
    } finally {
      clearTimeout(timer);
    }
  }

  private async errorFrom(response: FetchResponseLike): Promise<AckConnectorHttpError> {
    let code = 'HTTP_ERROR';
    let message = `Request failed with status ${response.status}`;
    let requestId: string | null = response.headers.get('x-request-id');
    let details: unknown;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string; requestId?: string; details?: unknown };
      };
      if (payload?.error) {
        code = payload.error.code ?? code;
        message = payload.error.message ?? message;
        requestId = payload.error.requestId ?? requestId;
        details = payload.error.details;
      }
    } catch {
      // non-JSON error body; keep status-derived defaults
    }
    return new AckConnectorHttpError(response.status, code, message, requestId, details);
  }

  private async authenticate(): Promise<void> {
    const response = await this.rawRequest('POST', 'agent/auth', {
      body: { credentialId: this.credentialId, secret: this.secret },
    });
    if (!response.ok) throw await this.errorFrom(response);
    const payload = (await response.json()) as AckAgentTokenResponse;
    this.token = payload.accessToken;
    this.tokenExpiresAt = Date.now() + Math.max(1, payload.expiresIn) * 1000;
  }

  private async ensureToken(): Promise<string> {
    if (!this.token || Date.now() >= this.tokenExpiresAt - 1000) {
      await this.authenticate();
    }
    return this.token as string;
  }

  private async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; idempotencyKey?: string } = {},
  ): Promise<T> {
    let token = await this.ensureToken();
    let response = await this.rawRequest(method, path, { ...options, token });
    if (response.status === 401) {
      // Token revoked/expired: re-exchange the one-time credential once.
      await this.authenticate();
      token = this.token as string;
      response = await this.rawRequest(method, path, { ...options, token });
    }
    if (!response.ok) throw await this.errorFrom(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /** Exchanges the agent credential for a short-lived access token. */
  async connect(): Promise<void> {
    await this.authenticate();
  }

  async getOwnRegistration(): Promise<Record<string, unknown>> {
    return this.request('GET', 'agents/me/registration');
  }

  async heartbeat(): Promise<AckHeartbeatAck> {
    return this.request('POST', 'agents/me/heartbeat');
  }

  async listInbox(
    query: {
      status?: 'PENDING' | 'ACKNOWLEDGED' | 'PROCESSED';
      limit?: number;
      offset?: number;
      cursor?: string;
    } = {},
  ): Promise<AckInboxPage> {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    if (query.cursor !== undefined) params.set('cursor', query.cursor);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return this.request('GET', `agents/me/inbox${suffix}`);
  }

  async acknowledge(entryId: string): Promise<AckInboxEntry> {
    return this.request('POST', `agents/me/inbox/${encodeURIComponent(entryId)}/acknowledge`);
  }

  async process(entryId: string): Promise<AckInboxEntry> {
    return this.request('POST', `agents/me/inbox/${encodeURIComponent(entryId)}/process`);
  }

  /**
   * Polls the durable inbox (all pages) and optionally drives the receipt
   * chain. autoProcess implies autoAcknowledge because processing requires an
   * acknowledged entry.
   */
  async pollOnce(options: AckPollOptions = {}): Promise<AckInboxEntry[]> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const collected: AckInboxEntry[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await this.listInbox({
        ...(options.status ? { status: options.status } : {}),
        limit,
        ...(cursor ? { cursor } : {}),
      });
      collected.push(...result.items);
      if (result.items.length === 0 || !result.hasMore || !result.nextCursor) break;
      cursor = result.nextCursor;
    }
    const results: AckInboxEntry[] = [];
    for (const entry of collected) {
      let current = entry;
      if (options.autoAcknowledge || options.autoProcess) {
        current = await this.acknowledge(entry.id);
      }
      if (options.onEntry) {
        await options.onEntry(current);
      }
      if (options.autoProcess) {
        current = await this.process(entry.id);
      }
      results.push(current);
    }
    return results;
  }

  /**
   * Uploads an Artifact through the M5 presign/finalize flow (M3-03 closeout):
   * create upload ticket -> PUT bytes to the presigned URL -> finalize.
   * The presigned PUT carries only the ticket headers (never the bearer token).
   */
  async uploadArtifact(input: AckArtifactUploadInput): Promise<AckArtifact> {
    const bytes = input.bytes;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const ticket = await this.request<{
      artifact: AckArtifact;
      upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresAt: string };
    }>('POST', `projects/${encodeURIComponent(input.projectId)}/artifacts`, {
      body: {
        name: input.name,
        contentType: input.contentType,
        sizeBytes: bytes.byteLength,
        sha256,
        ...(input.artifactType ? { artifactType: input.artifactType } : {}),
        ...(input.workItemId ? { workItemId: input.workItemId } : {}),
        ...(input.executionId ? { executionId: input.executionId } : {}),
        ...(input.retentionUntil ? { retentionUntil: input.retentionUntil } : {}),
      },
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let uploadResponse: FetchResponseLike;
    try {
      uploadResponse = await this.fetchImpl(ticket.upload.url, {
        method: ticket.upload.method,
        headers: { ...ticket.upload.headers },
        body: bytes,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!uploadResponse.ok) {
      throw new AckConnectorHttpError(
        uploadResponse.status,
        'ARTIFACT_UPLOAD_FAILED',
        `Artifact object upload failed with status ${uploadResponse.status}`,
        uploadResponse.headers.get('x-request-id'),
        null,
      );
    }
    return this.request<AckArtifact>(
      'POST',
      `projects/${encodeURIComponent(input.projectId)}/artifacts/${encodeURIComponent(ticket.artifact.id)}/finalize`,
    );
  }

  /** Issues a short-lived download URL for an available Artifact (owner or ACL reader). */
  async getArtifactDownloadUrl(
    projectId: string,
    artifactId: string,
  ): Promise<AckArtifactDownloadTicket> {
    return this.request<AckArtifactDownloadTicket>(
      'POST',
      `projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/download-url`,
    );
  }

  private messagePath(target: AckConnectorTarget): string {
    const hasConversation = Boolean(target.conversationId);
    const hasChannel = Boolean(target.channelId);
    if (hasConversation === hasChannel) {
      throw new AckSdkConfigurationError(
        'Target must specify exactly one of conversationId or channelId',
      );
    }
    return hasConversation
      ? `projects/${encodeURIComponent(target.projectId)}/conversations/${encodeURIComponent(target.conversationId as string)}/messages`
      : `projects/${encodeURIComponent(target.projectId)}/channels/${encodeURIComponent(target.channelId as string)}/messages`;
  }

  private envelope(message: AckOutgoingMessage): Record<string, unknown> {
    return {
      intent: message.intent,
      payload: message.payload,
      ...(message.schema ? { schema: message.schema } : {}),
      ...(message.schemaVersion ? { schemaVersion: message.schemaVersion } : {}),
      ...(message.artifactRefs ? { artifactRefs: message.artifactRefs } : {}),
      ...(message.correlationId ? { correlationId: message.correlationId } : {}),
      ...(message.causationId ? { causationId: message.causationId } : {}),
    };
  }

  async sendMessage(
    target: AckConnectorTarget,
    message: AckOutgoingMessage,
    options: { idempotencyKey?: string } = {},
  ): Promise<AckMessage> {
    return this.request<AckMessage>('POST', this.messagePath(target), {
      body: this.envelope(message),
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  }

  async reply(
    projectId: string,
    rootMessageId: string,
    message: AckOutgoingMessage,
    options: { idempotencyKey?: string } = {},
  ): Promise<AckMessage> {
    return this.request<AckMessage>(
      'POST',
      `projects/${encodeURIComponent(projectId)}/messages/${encodeURIComponent(rootMessageId)}/replies`,
      {
        body: this.envelope(message),
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      },
    );
  }

  /**
   * Sends immediately, or buffers the message locally (bounded) when the
   * platform is unreachable. Buffered messages keep their Idempotency-Key so
   * flushing after reconnect cannot create duplicates.
   */
  async sendMessageOrBuffer(
    target: AckConnectorTarget,
    message: AckOutgoingMessage,
    options: { idempotencyKey?: string } = {},
  ): Promise<{ delivered: boolean; buffered: boolean; message?: AckMessage }> {
    const path = this.messagePath(target); // validate target before buffering
    const idempotencyKey = options.idempotencyKey ?? randomUUID();
    try {
      const sent = await this.request<AckMessage>('POST', path, {
        body: this.envelope(message),
        idempotencyKey,
      });
      return { delivered: true, buffered: false, message: sent };
    } catch (error) {
      if (!isRetryableNetworkError(error)) throw error;
      this.enqueue({
        path,
        body: this.envelope(message),
        idempotencyKey,
        queuedAt: new Date().toISOString(),
      });
      return { delivered: false, buffered: true };
    }
  }

  private enqueue(item: AckStoredOutbound): void {
    if (this.outbox.size() >= this.maxBufferSize) {
      throw new AckSdkConfigurationError(
        `Local outbound buffer is full (${this.maxBufferSize} entries)`,
      );
    }
    this.outbox.enqueue(item);
  }

  /** Retries buffered outbound messages in FIFO order; stops at the first retryable failure. */
  async flushOutboundBuffer(): Promise<{ flushed: number; remaining: number }> {
    let flushed = 0;
    for (let guard = 0; guard < this.maxBufferSize + 1; guard += 1) {
      const item = this.outbox.peek();
      if (!item) break;
      try {
        await this.request<AckMessage>('POST', item.path, {
          body: item.body,
          idempotencyKey: item.idempotencyKey,
        });
        this.outbox.remove(item.idempotencyKey);
        flushed += 1;
      } catch (error) {
        if (isRetryableNetworkError(error)) break;
        throw error;
      }
    }
    return { flushed, remaining: this.outbox.size() };
  }
}
