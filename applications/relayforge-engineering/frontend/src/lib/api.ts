import { sha256Hex } from './sha256';
import type {
  AgentRegistration,
  Artifact,
  ArtifactDownloadTicket,
  ArtifactUploadTicket,
  AuditEvent,
  Conversation,
  Decision,
  DefectCaseDetail,
  DefectCaseView,
  DefectSeverity,
  DefectStatus,
  DefectVerdict,
  Message,
  MessagePage,
  MergeAuthorization,
  MergeSyncResult,
  Organization,
  OrganizationMember,
  PatchProposalDetail,
  PatchProposalView,
  Principal,
  Project,
  ProjectMember,
  TokenResponse,
  VerificationRun,
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';
const STORAGE_KEY = 'rf.console.session';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    requestId?: string | null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details ?? null;
    this.requestId = requestId ?? null;
  }
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  principal: Principal;
}

function loadSession(): Session | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

let currentSession: Session | null = loadSession();
const sessionListeners = new Set<(session: Session | null) => void>();

export function getSession(): Session | null {
  return currentSession;
}

export function onSessionChange(listener: (session: Session | null) => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function storeSession(next: Session | null): void {
  currentSession = next;
  if (typeof sessionStorage !== 'undefined') {
    if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(STORAGE_KEY);
  }
  for (const listener of sessionListeners) listener(next);
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
    requestId?: string | null;
  };
}

async function parseError(response: Response): Promise<ApiError> {
  let payload: ErrorEnvelope | null = null;
  try {
    payload = (await response.json()) as ErrorEnvelope;
  } catch {
    payload = null;
  }
  const envelope = payload?.error;
  return new ApiError(
    response.status,
    envelope?.code ?? 'HTTP_ERROR',
    envelope?.message ?? `请求失败（HTTP ${response.status}）`,
    envelope?.details,
    envelope?.requestId ?? response.headers.get('x-request-id'),
  );
}

interface RawOptions {
  method?: string;
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
}

async function rawRequest<T>(path: string, options: RawOptions): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接后端服务，请确认后端已启动');
  }
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

let refreshInFlight: Promise<Session | null> | null = null;

async function refreshSession(): Promise<Session | null> {
  if (!currentSession) return null;
  if (!refreshInFlight) {
    const refreshToken = currentSession.refreshToken;
    refreshInFlight = (async () => {
      try {
        const result = await rawRequest<TokenResponse>('/auth/refresh', {
          method: 'POST',
          body: { refreshToken },
        });
        const next: Session = {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          principal: result.principal,
        };
        storeSession(next);
        return next;
      } catch {
        storeSession(null);
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
  retry?: boolean;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const auth = options.auth ?? true;
  const token = auth ? (currentSession?.accessToken ?? null) : null;
  try {
    return await rawRequest<T>(path, {
      method: options.method,
      body: options.body,
      token,
      headers: options.headers,
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      auth &&
      currentSession &&
      options.retry !== false
    ) {
      const refreshed = await refreshSession();
      if (refreshed) return request<T>(path, { ...options, retry: false });
    }
    if (error instanceof ApiError && error.status === 401 && auth) {
      storeSession(null);
    }
    throw error;
  }
}

function idempotencyHeaders(key?: string): Record<string, string> {
  if (key) return { 'idempotency-key': key };
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return { 'idempotency-key': crypto.randomUUID() };
  }
  return {};
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export interface CreateDefectInput {
  title: string;
  description?: string;
  severity?: DefectSeverity;
}

export interface UpdateDefectInput {
  title?: string;
  description?: string | null;
  severity?: DefectSeverity;
}

export interface CreatePatchInput {
  defectCaseId: string;
  patchArtifactId: string;
  repository: string;
  pullRequestNumber?: number;
  targetBranch: string;
  baseCommit: string;
  headSha: string;
  summary: string;
  riskNotes?: string;
  supersedesPatchId?: string;
}

export interface CompleteVerificationInput {
  status: 'PASSED' | 'FAILED' | 'ERROR';
  reportArtifactId?: string;
  summary: string;
  environment?: Record<string, unknown>;
}

export interface ClassifyDefectInput {
  verdict: DefectVerdict;
  rationale: string;
  rootCauseAnalysis?: string;
  evidenceArtifactIds?: string[];
}

export interface CreateDecisionInput {
  decisionType?: string;
  title?: string;
  resourceType: string;
  resourceId: string;
  action: string;
  reason?: string;
  payload?: Record<string, unknown>;
  expiresInSeconds?: number;
  workItemId?: string;
}

export interface UploadArtifactInput {
  name: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  artifactType?: string;
  workItemId?: string;
  executionId?: string;
}

export interface SendMessageInput {
  intent: string;
  schema?: string;
  schemaVersion?: string;
  payload: Record<string, unknown>;
  artifactRefs?: string[];
}

async function login(email: string, password: string): Promise<Principal> {
  const result = await rawRequest<TokenResponse>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  storeSession({
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    principal: result.principal,
  });
  return result.principal;
}

async function logout(): Promise<void> {
  const refreshToken = currentSession?.refreshToken;
  try {
    await request<void>('/auth/logout', {
      method: 'POST',
      body: refreshToken ? { refreshToken } : {},
    });
  } catch {
    // Best effort: the local session is cleared regardless.
  }
  storeSession(null);
}

export const api = {
  login,
  logout,
  getMe: () => request<Principal>('/principals/me'),

  listOrganizations: () => request<Organization[]>('/organizations'),
  listProjects: (organizationId: string) =>
    request<Project[]>(`/organizations/${organizationId}/projects`),
  createProject: (
    organizationId: string,
    body: { slug: string; name: string; description?: string },
  ) =>
    request<Project>(`/organizations/${organizationId}/projects`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  listOrganizationMembers: (organizationId: string) =>
    request<OrganizationMember[]>(`/organizations/${organizationId}/members`),
  createHumanMember: (
    organizationId: string,
    body: { displayName: string; email: string; password: string },
  ) =>
    request<{ principal: Principal }>(`/organizations/${organizationId}/principals`, {
      method: 'POST',
      body: { kind: 'HUMAN', ...body },
    }),
  listProjectMembers: (projectId: string) =>
    request<ProjectMember[]>(`/projects/${projectId}/members`),
  addProjectMember: (projectId: string, body: { principalId: string; roleKey: string }) =>
    request<ProjectMember>(`/projects/${projectId}/members`, { method: 'POST', body }),

  listProjectAgents: (projectId: string) =>
    request<AgentRegistration[]>(`/projects/${projectId}/agents`),

  listDefectCases: (projectId: string, filters: { status?: string; severity?: string } = {}) =>
    request<DefectCaseView[]>(
      `/projects/${projectId}/defect-cases${queryString({
        status: filters.status,
        severity: filters.severity,
      })}`,
    ),
  getDefectCase: (projectId: string, defectCaseId: string) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases/${defectCaseId}`),
  createDefectCase: (projectId: string, body: CreateDefectInput) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  updateDefectCase: (projectId: string, defectCaseId: string, body: UpdateDefectInput) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases/${defectCaseId}`, {
      method: 'PATCH',
      body,
    }),
  transitionDefect: (
    projectId: string,
    defectCaseId: string,
    body: { status: DefectStatus; note?: string },
  ) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases/${defectCaseId}/status`, {
      method: 'POST',
      body,
    }),
  addDefectEvidence: (
    projectId: string,
    defectCaseId: string,
    body: { artifactIds: string[]; note?: string },
  ) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases/${defectCaseId}/evidence`, {
      method: 'POST',
      body,
    }),
  classifyDefect: (projectId: string, defectCaseId: string, body: ClassifyDefectInput) =>
    request<DefectCaseDetail>(`/projects/${projectId}/defect-cases/${defectCaseId}/classify`, {
      method: 'POST',
      body,
    }),

  listPatchProposals: (
    projectId: string,
    filters: { defectCaseId?: string; status?: string } = {},
  ) =>
    request<PatchProposalView[]>(
      `/projects/${projectId}/patch-proposals${queryString({
        defectCaseId: filters.defectCaseId,
        status: filters.status,
      })}`,
    ),
  getPatchProposal: (projectId: string, patchId: string) =>
    request<PatchProposalDetail>(`/projects/${projectId}/patch-proposals/${patchId}`),
  createPatchProposal: (projectId: string, body: CreatePatchInput) =>
    request<PatchProposalDetail>(`/projects/${projectId}/patch-proposals`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  createPatchVerification: (projectId: string, patchId: string, note?: string) =>
    request<VerificationRun>(`/projects/${projectId}/patch-proposals/${patchId}/verifications`, {
      method: 'POST',
      body: note ? { note } : {},
    }),
  completePatchVerification: (
    projectId: string,
    patchId: string,
    verificationId: string,
    body: CompleteVerificationInput,
  ) =>
    request<VerificationRun>(
      `/projects/${projectId}/patch-proposals/${patchId}/verifications/${verificationId}/complete`,
      { method: 'POST', body },
    ),
  createMergeAuthorization: (
    projectId: string,
    patchId: string,
    body: { reason?: string; expiresInSeconds?: number } = {},
  ) =>
    request<MergeAuthorization>(
      `/projects/${projectId}/patch-proposals/${patchId}/merge-authorizations`,
      { method: 'POST', body, headers: idempotencyHeaders() },
    ),
  syncMergeAuthorization: (projectId: string, patchId: string, decisionId: string) =>
    request<MergeSyncResult>(
      `/projects/${projectId}/patch-proposals/${patchId}/merge-authorizations/${decisionId}/sync`,
      { method: 'POST', body: {} },
    ),

  listArtifacts: (projectId: string) => request<Artifact[]>(`/projects/${projectId}/artifacts`),
  createArtifact: (projectId: string, body: UploadArtifactInput) =>
    request<ArtifactUploadTicket>(`/projects/${projectId}/artifacts`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  finalizeArtifact: (projectId: string, artifactId: string) =>
    request<Artifact>(`/projects/${projectId}/artifacts/${artifactId}/finalize`, {
      method: 'POST',
    }),
  createArtifactDownloadUrl: (projectId: string, artifactId: string) =>
    request<ArtifactDownloadTicket>(`/projects/${projectId}/artifacts/${artifactId}/download-url`, {
      method: 'POST',
    }),

  listDecisions: (projectId: string, filters: { status?: string } = {}) =>
    request<Decision[]>(
      `/projects/${projectId}/decisions${queryString({ status: filters.status })}`,
    ),
  createDecision: (projectId: string, body: CreateDecisionInput) =>
    request<Decision>(`/projects/${projectId}/decisions`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  approveDecision: (projectId: string, decisionId: string, note?: string) =>
    request<Decision>(`/projects/${projectId}/decisions/${decisionId}/approve`, {
      method: 'POST',
      body: note ? { note } : {},
    }),
  rejectDecision: (projectId: string, decisionId: string, note?: string) =>
    request<Decision>(`/projects/${projectId}/decisions/${decisionId}/reject`, {
      method: 'POST',
      body: note ? { note } : {},
    }),

  listConversations: (projectId: string) =>
    request<Conversation[]>(`/projects/${projectId}/conversations`),
  listMessages: (projectId: string, conversationId: string, limit = 50) =>
    request<MessagePage>(
      `/projects/${projectId}/conversations/${conversationId}/messages?limit=${limit}`,
    ),
  sendMessage: (projectId: string, conversationId: string, body: SendMessageInput) =>
    request<Message>(`/projects/${projectId}/conversations/${conversationId}/messages`, {
      method: 'POST',
      body,
      headers: idempotencyHeaders(),
    }),
  listAuditEvents: (
    organizationId: string,
    filters: {
      projectId?: string;
      resourceType?: string;
      resourceId?: string;
      limit?: number;
    },
  ) =>
    request<{ items: AuditEvent[]; limit: number; offset: number }>(
      `/organizations/${organizationId}/audit-events${queryString(filters)}`,
    ),
};

/**
 * Full browser upload flow: hash the file locally, ask for a presigned ticket,
 * PUT bytes straight to object storage (no bearer token), then finalize.
 */
export async function uploadArtifactFile(
  projectId: string,
  options: {
    file: File;
    artifactType?: string;
    workItemId?: string | null;
    name?: string;
    contentType?: string;
  },
): Promise<Artifact> {
  const bytes = await options.file.arrayBuffer();
  const sha256 = await sha256Hex(bytes);
  const name = (options.name ?? options.file.name ?? 'upload.bin').slice(0, 255);
  const ticket = await api.createArtifact(projectId, {
    name,
    contentType: options.contentType || options.file.type || 'application/octet-stream',
    sizeBytes: bytes.byteLength,
    sha256,
    ...(options.artifactType ? { artifactType: options.artifactType } : {}),
    ...(options.workItemId ? { workItemId: options.workItemId } : {}),
  });
  let uploadResponse: Response;
  try {
    uploadResponse = await fetch(ticket.upload.url, {
      method: ticket.upload.method,
      headers: ticket.upload.headers,
      body: options.file,
    });
  } catch {
    throw new ApiError(0, 'ARTIFACT_UPLOAD_FAILED', '对象存储上传失败（无法连接存储端点）');
  }
  if (!uploadResponse.ok) {
    throw new ApiError(
      uploadResponse.status,
      'ARTIFACT_UPLOAD_FAILED',
      `对象存储上传失败（HTTP ${uploadResponse.status}）`,
    );
  }
  return api.finalizeArtifact(projectId, ticket.artifact.id);
}

/** Opens a short-lived artifact download URL in a new tab. */
export async function openArtifactDownload(projectId: string, artifactId: string): Promise<void> {
  const ticket = await api.createArtifactDownloadUrl(projectId, artifactId);
  window.open(ticket.url, '_blank', 'noopener,noreferrer');
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.code ? `${error.message}（${error.code}）` : error.message;
  }
  if (error instanceof Error) return error.message;
  return '未知错误';
}
