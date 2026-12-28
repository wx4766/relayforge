export type PrincipalKind = 'HUMAN' | 'AGENT';

export interface Principal {
  id: string;
  kind: PrincipalKind;
  displayName: string;
  email: string | null;
  status?: string;
  agentName?: string | null;
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  status: string;
  description?: string | null;
}

export interface Project {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  description?: string | null;
  status: string;
}

export type DefectStatus =
  | 'SUSPECTED'
  | 'EVIDENCE_COLLECTION'
  | 'INVESTIGATING'
  | 'NEED_MORE_EVIDENCE'
  | 'CONFIRMED'
  | 'NOT_A_DEFECT'
  | 'DUPLICATE';

export type DefectSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type DefectVerdict = 'CONFIRMED' | 'NOT_A_DEFECT' | 'DUPLICATE' | 'NEED_MORE_EVIDENCE';

export interface DefectClassification {
  verdict: DefectVerdict;
  rationale: string;
  rootCauseAnalysis: string | null;
  evidenceArtifactIds: string[];
  classifiedByPrincipalId: string | null;
  classifiedAt: string | null;
}

export interface DefectEvidenceArtifact {
  id: string;
  name: string;
  artifactType: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  status: string;
}

export interface DefectEvidenceView {
  artifactId: string;
  note: string | null;
  submittedByPrincipalId: string;
  createdAt: string;
  artifact: DefectEvidenceArtifact | null;
}

export interface DefectCaseView {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  severity: DefectSeverity | null;
  status: DefectStatus;
  workItemId: string | null;
  createdByPrincipalId: string;
  classification: DefectClassification | null;
  createdAt: string;
  updatedAt: string;
}

export interface DefectCaseDetail extends DefectCaseView {
  evidence: DefectEvidenceView[];
}

export interface OrganizationMember {
  id: string;
  organizationId: string;
  principalId: string;
  roleKey: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  principal: Principal & { status?: string };
}

export interface ProjectMember {
  id: string;
  projectId: string;
  principalId: string;
  roleKey: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  principal: Principal & { status?: string };
}

export type PatchStatus =
  'PROPOSED' | 'MERGED' | 'MERGED_UNAUTHORIZED' | 'SUPERSEDED' | 'WITHDRAWN';
export type VerificationStatus = 'PENDING' | 'PASSED' | 'FAILED' | 'ERROR' | 'CANCELLED';

export interface VerificationRun {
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

export interface PatchProposalView {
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

export interface PatchProposalDetail extends PatchProposalView {
  verifications: VerificationRun[];
  mergeAuthorizations: Decision[];
}

export interface MergeAuthorization {
  decision: Decision;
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

export type ArtifactStatus = 'PENDING_UPLOAD' | 'AVAILABLE' | 'REJECTED' | 'DELETED';

export interface Artifact {
  id: string;
  projectId: string;
  name: string;
  artifactType: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  version: number;
  supersedesArtifactId: string | null;
  status: ArtifactStatus;
  sourcePrincipalId: string;
  workItemId: string | null;
  executionId: string | null;
  retentionUntil: string | null;
  availableAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactUploadTicket {
  artifact: Artifact;
  upload: {
    url: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresAt: string;
  };
}

export interface ArtifactDownloadTicket {
  url: string;
  method: 'GET';
  expiresAt: string;
}

export type DecisionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';

export interface Decision {
  id: string;
  projectId: string;
  workflowInstanceId: string | null;
  workItemId: string | null;
  decisionType: string;
  title: string | null;
  resourceType: string;
  resourceId: string;
  action: string;
  requestedByPrincipalId: string;
  reason: string | null;
  payload: Record<string, unknown> | null;
  status: DecisionStatus;
  resolutionNote: string | null;
  resolvedByPrincipalId: string | null;
  resolvedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  organizationId: string | null;
  projectId: string | null;
  actorPrincipalId: string | null;
  actorKind: PrincipalKind | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  requestId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface Conversation {
  id: string;
  projectId: string;
  type: string;
  title: string | null;
  createdByPrincipalId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  projectId: string;
  conversationId: string | null;
  channelId: string | null;
  threadId: string | null;
  senderPrincipalId: string;
  intent: string;
  schema: string | null;
  schemaVersion: string | null;
  payload: Record<string, unknown>;
  schemaRegistered: boolean;
  artifactRefs: string[];
  createdAt: string;
}

export interface MessagePage {
  items: Message[];
  limit: number;
  offset: number;
  total: number;
}

export interface AgentRegistration {
  id: string;
  principalId: string;
  name: string;
  status: string;
  runtimeType: string | null;
  presence: {
    online: boolean;
    lastHeartbeatAt: string | null;
    onlineWindowSeconds: number;
  };
}

export interface TokenResponse {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresIn: number;
  principal: Principal;
}
