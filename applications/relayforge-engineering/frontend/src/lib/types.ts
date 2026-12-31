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

/* ---------- Work Items, Executions & Sessions ---------- */

/** Mirrors WORK_ITEM_STATUSES from @relayforge/ack-core. */
export type WorkItemStatus = 'OPEN' | 'IN_PROGRESS' | 'WAITING' | 'DONE' | 'CANCELLED';
/** Mirrors WORK_ITEM_PRIORITIES from @relayforge/ack-core. */
export type WorkItemPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export interface WorkItem {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: WorkItemStatus;
  priority: WorkItemPriority;
  assigneePrincipalId: string | null;
  createdByPrincipalId: string;
  domainRef: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface Execution {
  id: string;
  projectId: string;
  workItemId: string;
  assigneePrincipalId: string;
  status: string;
  fencingToken: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attempt: number;
  result: Record<string, unknown> | null;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CollabSession {
  id: string;
  projectId: string;
  workItemId: string | null;
  title: string;
  status: string;
  createdByPrincipalId: string;
  context: Record<string, unknown> | null;
  createdAt: string;
  closedAt: string | null;
}

export interface SessionParticipant {
  id: string;
  sessionId: string;
  principalId: string;
  role: string;
  joinedAt: string;
  leftAt: string | null;
  principal?: Principal;
}

/* ---------- Channels & Announcements ---------- */

export interface Channel {
  id: string;
  projectId: string;
  type: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  createdAt: string;
}

export interface AnnouncementAudience {
  messageId: string;
  scope: string;
  audienceSnapshot: unknown;
  recipientCount?: number;
  createdAt?: string;
}

/* ---------- Access Control ---------- */

export interface AclEntry {
  id: string;
  projectId: string;
  resourceType: string;
  resourceId: string;
  principalId: string;
  permissionKey: string;
  effect: string;
  createdAt: string;
  principal?: Principal;
}

export interface Team {
  id: string;
  projectId: string;
  slug: string;
  name: string;
  description: string | null;
  status: string;
  createdAt: string;
}

export interface TeamMember {
  id: string;
  teamId: string;
  principalId: string;
  role: string;
  createdAt: string;
  principal?: Principal;
}

/* ---------- Workflows ---------- */

export interface WorkflowDefinition {
  key: string;
  version: string;
  name?: string;
  description?: string;
  steps?: unknown[];
}

export interface WorkflowInstance {
  id: string;
  projectId: string;
  definitionKey: string;
  definitionVersion: string;
  workItemId: string | null;
  title: string | null;
  status: string;
  context: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

/* ---------- Health ---------- */

export interface HealthReport {
  status: 'ok' | 'degraded' | 'error' | 'unavailable';
  service?: string;
  version?: string;
  timestamp?: string;
  requestId?: string;
  uptimeSeconds?: number;
  detail?: string;
  checks?: Record<string, { status: string; latencyMs: number; detail?: string }>;
  thresholds?: { maxOutboxBacklog: number; maxInboxAgeSeconds: number };
  worker?: WorkerQueues;
  [key: string]: unknown;
}

export interface WorkerQueues {
  outbox: Record<string, unknown>;
  delivery: Record<string, unknown>;
  inbox: Record<string, unknown>;
  leases: { active: number; overdue: number };
  lastSuccessAt: string | null;
}

export interface DependencyHealth extends HealthReport {
  dependencies?: Record<
    string,
    { ok: boolean; status?: string; latencyMs?: number; detail?: string; versioning?: string }
  >;
}

export interface WorkerHealthReport {
  status: 'ok' | 'degraded' | 'unavailable';
  service?: string;
  version?: string;
  timestamp?: string;
  requestId?: string;
  detail?: string;
  worker?: WorkerQueues;
  thresholds?: { maxOutboxBacklog: number; maxInboxAgeSeconds: number };
}

export type WorkerHealth = WorkerHealthReport;
