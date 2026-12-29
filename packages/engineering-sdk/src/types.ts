export interface EngineeringFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type EngineeringFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    signal?: AbortSignal;
  },
) => Promise<EngineeringFetchResponse>;

export interface EngineeringClientOptions {
  /** Platform API base URL including the /api/v1 prefix. */
  baseUrl: string;
  /** Static bearer token (human session or agent access token). */
  accessToken?: string;
  /** Preferred: resolves a fresh access token per request (e.g. from AckConnector auth). */
  getAccessToken?: () => string | Promise<string>;
  fetchImpl?: EngineeringFetch;
  requestTimeoutMs?: number;
  /** Optional fixed 32-hex trace id; every request is linked into this trace (RF-014). */
  traceId?: string;
}

export interface EngineeringArtifact {
  id: string;
  projectId: string;
  name: string;
  artifactType: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  version: number;
  status: string;
}

export type PatchStatus =
  'PROPOSED' | 'MERGED' | 'MERGED_UNAUTHORIZED' | 'SUPERSEDED' | 'WITHDRAWN';
export type VerificationStatus = 'PENDING' | 'PASSED' | 'FAILED' | 'ERROR' | 'CANCELLED';

export interface EngineeringPatchProposal {
  id: string;
  projectId: string;
  defectCaseId: string;
  workItemId: string | null;
  authorPrincipalId: string;
  repository: string;
  pullRequestNumber: number | null;
  targetBranch: string;
  baseCommit: string;
  headSha: string;
  patchArtifactId: string;
  patchArtifactSha256: string | null;
  summary: string;
  riskNotes: string | null;
  status: PatchStatus;
  supersedesPatchId: string | null;
  mergedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EngineeringVerificationRun {
  id: string;
  projectId: string;
  patchProposalId: string;
  verifierPrincipalId: string;
  status: VerificationStatus;
  headSha: string | null;
  reportArtifactId: string | null;
  reportSha256: string | null;
  summary: string | null;
  environment: Record<string, unknown> | null;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EngineeringDecision {
  id: string;
  projectId: string;
  decisionType: string;
  status: string;
  resourceType: string;
  resourceId: string;
  requestedByPrincipalId: string;
  resolvedByPrincipalId: string | null;
  createdAt: string;
}

export interface EngineeringPatchProposalDetail extends EngineeringPatchProposal {
  verifications: EngineeringVerificationRun[];
  mergeAuthorizations: EngineeringDecision[];
}

export interface CreatePatchProposalInput {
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

export interface StartVerificationInput {
  note?: string;
}

export interface CompleteVerificationInput {
  status: 'PASSED' | 'FAILED' | 'ERROR';
  summary: string;
  reportArtifactId?: string;
  environment?: Record<string, unknown>;
}

export interface CreateMergeAuthorizationInput {
  reason?: string;
  expiresInSeconds?: number;
}

export interface MergeAuthorizationResult {
  decision: EngineeringDecision;
  snapshot: Record<string, unknown>;
  snapshotHash: string;
  github: { enabled: boolean; repositoryAllowed: boolean; status: string };
}

export interface MergeSyncResult {
  decisionId: string;
  decisionStatus: string;
  storedSnapshotHash: string;
  currentSnapshotHash: string | null;
  fresh: boolean;
  applied: 'success' | 'failure' | 'none';
  message: string;
  github: { enabled: boolean; status: string; detail: string };
}

export interface UploadArtifactInput {
  name: string;
  contentType: string;
  bytes: Uint8Array;
  artifactType?: string;
  workItemId?: string;
}

export interface TestReportDraft {
  patchHeadSha: string;
  verificationRunId: string;
  suite: string;
  status: 'passed' | 'failed';
  tests: { total: number; passed: number; failed: number; skipped: number };
  environment: { os: string; runtime: string };
}

/** Document accepted by the platform as a `relayforge.engineering.test-report` artifact (schema 1.1). */
export interface TestReportDocument extends TestReportDraft {
  schema: 'relayforge.engineering.test-report';
  schemaVersion: '1.1';
}
