import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  CompleteVerificationInput,
  CreateMergeAuthorizationInput,
  CreatePatchProposalInput,
  EngineeringArtifact,
  EngineeringClientOptions,
  EngineeringDecision,
  EngineeringFetch,
  EngineeringFetchResponse,
  EngineeringPatchProposal,
  EngineeringPatchProposalDetail,
  EngineeringVerificationRun,
  MergeAuthorizationResult,
  MergeSyncResult,
  StartVerificationInput,
  TestReportDocument,
  TestReportDraft,
  UploadArtifactInput,
} from './types';

export const ENGINEERING_SDK_PACKAGE = '@relayforge/engineering-sdk';
export const TEST_REPORT_SCHEMA = 'relayforge.engineering.test-report';
export const TEST_REPORT_SCHEMA_VERSION = '1.1';
export const PATCH_ARTIFACT_TYPE = 'relayforge.engineering.patch';
export const TEST_REPORT_ARTIFACT_TYPE = 'relayforge.engineering.test-report';

export class EngineeringApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: unknown;
  /** Trace id echoed by the platform (or the one sent with the request), for log/audit lookup. */
  readonly traceId: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null,
    details: unknown,
    traceId: string | null = null,
  ) {
    super(message);
    this.name = 'EngineeringApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
    this.traceId = traceId;
  }
}

export class EngineeringClientConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineeringClientConfigurationError';
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;

function normalizeBaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new EngineeringClientConfigurationError('baseUrl must be a valid absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new EngineeringClientConfigurationError('baseUrl must use http or https');
  }
  if (parsed.username || parsed.password) {
    throw new EngineeringClientConfigurationError('baseUrl must not embed credentials');
  }
  return raw.trim().replace(/\/+$/, '');
}

/**
 * Typed client for the RelayForge Engineering Pack (RF-011). Kept separate
 * from `@relayforge/ack-sdk` so the domain-neutral ACK SDK never references
 * engineering-domain concepts (architecture rule R3).
 */
export class EngineeringClient {
  private readonly baseUrl: string;
  private readonly accessToken?: string;
  private readonly getAccessToken?: () => string | Promise<string>;
  private readonly fetchImpl: EngineeringFetch;
  private readonly timeoutMs: number;
  private readonly traceId?: string;
  private lastTraceIdValue: string | null = null;

  constructor(options: EngineeringClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    if (!options.accessToken && !options.getAccessToken) {
      throw new EngineeringClientConfigurationError('accessToken or getAccessToken is required');
    }
    if (options.traceId !== undefined && !/^[0-9a-f]{32}$/.test(options.traceId)) {
      throw new EngineeringClientConfigurationError('traceId must be 32 lowercase hex characters');
    }
    this.traceId = options.traceId;
    this.accessToken = options.accessToken;
    this.getAccessToken = options.getAccessToken;
    const globalFetch = (globalThis as { fetch?: EngineeringFetch }).fetch;
    if (!options.fetchImpl && !globalFetch) {
      throw new EngineeringClientConfigurationError('No fetch implementation is available');
    }
    this.fetchImpl = options.fetchImpl ?? (globalFetch as EngineeringFetch);
    this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async token(): Promise<string> {
    if (this.getAccessToken) return this.getAccessToken();
    return this.accessToken as string;
  }

  /** Trace id sent/echoed for the most recent API call (RF-014). */
  get lastTraceId(): string | null {
    return this.lastTraceIdValue;
  }

  private nextTraceHeaders(): { traceId: string; headers: Record<string, string> } {
    const traceId = this.traceId ?? randomBytes(16).toString('hex');
    const spanId = randomBytes(8).toString('hex');
    this.lastTraceIdValue = traceId;
    return {
      traceId,
      headers: { 'x-trace-id': traceId, traceparent: `00-${traceId}-${spanId}-01` },
    };
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    options: {
      body?: Record<string, unknown>;
      idempotencyKey?: string;
      anonymous?: boolean;
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    const trace = options.anonymous ? null : this.nextTraceHeaders();
    if (!options.anonymous) headers.authorization = `Bearer ${await this.token()}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    if (trace) Object.assign(headers, trace.headers);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: EngineeringFetchResponse;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${path.replace(/^\/+/, '')}`, {
        method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      throw new EngineeringApiError(
        0,
        'NETWORK_ERROR',
        error instanceof Error ? error.message : 'Network request failed',
        null,
        null,
        trace?.traceId ?? null,
      );
    }
    clearTimeout(timer);
    const echoedTraceId = response.headers.get('x-trace-id');
    if (echoedTraceId) this.lastTraceIdValue = echoedTraceId;
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const envelope =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? (parsed as { error?: Record<string, unknown> }).error
          : undefined;
      throw new EngineeringApiError(
        response.status,
        typeof envelope?.code === 'string' ? envelope.code : 'HTTP_ERROR',
        typeof envelope?.message === 'string'
          ? envelope.message
          : `Request failed (HTTP ${response.status})`,
        typeof envelope?.requestId === 'string'
          ? envelope.requestId
          : response.headers.get('x-request-id'),
        envelope?.details ?? null,
        response.headers.get('x-trace-id') ?? trace?.traceId ?? null,
      );
    }
    return parsed as T;
  }

  private projectPath(projectId: string): string {
    return `projects/${encodeURIComponent(projectId)}`;
  }

  listPatchProposals(
    projectId: string,
    filters: { defectCaseId?: string; status?: string } = {},
  ): Promise<EngineeringPatchProposal[]> {
    const params = new URLSearchParams();
    if (filters.defectCaseId) params.set('defectCaseId', filters.defectCaseId);
    if (filters.status) params.set('status', filters.status);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return this.request('GET', `${this.projectPath(projectId)}/patch-proposals${suffix}`);
  }

  getPatchProposal(
    projectId: string,
    patchProposalId: string,
  ): Promise<EngineeringPatchProposalDetail> {
    return this.request(
      'GET',
      `${this.projectPath(projectId)}/patch-proposals/${encodeURIComponent(patchProposalId)}`,
    );
  }

  createPatchProposal(
    projectId: string,
    input: CreatePatchProposalInput,
    idempotencyKey: string = randomUUID(),
  ): Promise<EngineeringPatchProposalDetail> {
    return this.request('POST', `${this.projectPath(projectId)}/patch-proposals`, {
      body: input as unknown as Record<string, unknown>,
      idempotencyKey,
    });
  }

  startVerification(
    projectId: string,
    patchProposalId: string,
    input: StartVerificationInput = {},
    idempotencyKey: string = randomUUID(),
  ): Promise<EngineeringVerificationRun> {
    return this.request(
      'POST',
      `${this.projectPath(projectId)}/patch-proposals/${encodeURIComponent(patchProposalId)}/verifications`,
      {
        body: input.note ? { note: input.note } : {},
        idempotencyKey,
      },
    );
  }

  completeVerification(
    projectId: string,
    patchProposalId: string,
    verificationId: string,
    input: CompleteVerificationInput,
    idempotencyKey?: string,
  ): Promise<EngineeringVerificationRun> {
    return this.request(
      'POST',
      `${this.projectPath(projectId)}/patch-proposals/${encodeURIComponent(patchProposalId)}/verifications/${encodeURIComponent(verificationId)}/complete`,
      {
        body: input as unknown as Record<string, unknown>,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
    );
  }

  createMergeAuthorization(
    projectId: string,
    patchProposalId: string,
    input: CreateMergeAuthorizationInput = {},
    idempotencyKey: string = randomUUID(),
  ): Promise<MergeAuthorizationResult> {
    const body: Record<string, unknown> = {};
    if (input.reason !== undefined) body.reason = input.reason;
    if (input.expiresInSeconds !== undefined) body.expiresInSeconds = input.expiresInSeconds;
    return this.request(
      'POST',
      `${this.projectPath(projectId)}/patch-proposals/${encodeURIComponent(patchProposalId)}/merge-authorizations`,
      { body, idempotencyKey },
    );
  }

  syncMergeAuthorization(
    projectId: string,
    patchProposalId: string,
    decisionId: string,
  ): Promise<MergeSyncResult> {
    return this.request(
      'POST',
      `${this.projectPath(projectId)}/patch-proposals/${encodeURIComponent(patchProposalId)}/merge-authorizations/${encodeURIComponent(decisionId)}/sync`,
      { body: {} },
    );
  }

  /** Presign -> PUT bytes (ticket headers only) -> finalize. */
  async uploadArtifact(
    projectId: string,
    input: UploadArtifactInput,
    idempotencyKey: string = randomUUID(),
  ): Promise<EngineeringArtifact> {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const ticket = await this.request<{
      artifact: EngineeringArtifact;
      upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresAt: string };
    }>('POST', `${this.projectPath(projectId)}/artifacts`, {
      body: {
        name: input.name,
        contentType: input.contentType,
        sizeBytes: input.bytes.byteLength,
        sha256,
        ...(input.artifactType ? { artifactType: input.artifactType } : {}),
        ...(input.workItemId ? { workItemId: input.workItemId } : {}),
      },
      idempotencyKey,
    });
    const response = await this.fetchImpl(ticket.upload.url, {
      method: ticket.upload.method,
      headers: { ...ticket.upload.headers },
      body: input.bytes,
    });
    if (!response.ok) {
      throw new EngineeringApiError(
        response.status,
        'ARTIFACT_UPLOAD_FAILED',
        `Artifact object upload failed with status ${response.status}`,
        response.headers.get('x-request-id'),
        null,
        this.lastTraceIdValue,
      );
    }
    return this.request<EngineeringArtifact>(
      'POST',
      `${this.projectPath(projectId)}/artifacts/${encodeURIComponent(ticket.artifact.id)}/finalize`,
      { body: {} },
    );
  }
}

/** Builds a schema 1.1 test report document and rejects internally inconsistent counts. */
export function createTestReport(draft: TestReportDraft): TestReportDocument {
  const { tests } = draft;
  const values = [tests.total, tests.passed, tests.failed, tests.skipped];
  if (values.some((value) => !Number.isInteger(value) || value < 0)) {
    throw new EngineeringClientConfigurationError('test counts must be non-negative integers');
  }
  if (tests.passed + tests.failed + tests.skipped !== tests.total || tests.total < 1) {
    throw new EngineeringClientConfigurationError('test counts are inconsistent with total');
  }
  if (draft.status === 'passed' && (tests.failed > 0 || tests.passed < 1)) {
    throw new EngineeringClientConfigurationError(
      'a passed report requires at least one passed test and zero failed tests',
    );
  }
  if (draft.status === 'failed' && tests.failed < 1) {
    throw new EngineeringClientConfigurationError(
      'a failed report requires at least one failed test',
    );
  }
  return {
    schema: TEST_REPORT_SCHEMA,
    schemaVersion: TEST_REPORT_SCHEMA_VERSION,
    ...draft,
  };
}

export type { EngineeringDecision };
