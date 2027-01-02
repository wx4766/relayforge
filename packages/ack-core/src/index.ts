/**
 * ACK Core (Agent Collaboration Kernel) — generic collaboration primitives.
 *
 * Hard boundary (docs/architecture/02 §17, docs/architecture/05 §3.3):
 * this package must never reference domain concepts such as defects, patches,
 * repositories, commits, pull requests, test reports or code reviews.
 * Those belong to a Domain Pack (e.g. RelayForge Engineering Pack).
 */

export const ACK_CORE_PACKAGE = '@relayforge/ack-core';
export const ACK_CORE_VERSION = '0.1.0';

/** Generic capability layers provided by ACK Core. */
export const ACK_CORE_LAYERS = [
  'identity',
  'organization',
  'project',
  'membership',
  'policy',
  'conversation',
  'channel',
  'messaging',
  'delivery',
  'work-item',
  'execution',
  'collaboration-session',
  'artifact',
  'workflow',
  'decision',
  'audit',
  'observability',
] as const;

export type AckCoreLayer = (typeof ACK_CORE_LAYERS)[number];

/** Generic message intents owned by ACK Core (docs/architecture/02 §7.1). */
export const ACK_MESSAGE_INTENTS = [
  'REQUEST',
  'RESPONSE',
  'NOTIFY',
  'HANDOFF',
  'CLARIFICATION',
  'APPROVAL_REQUEST',
  'DECISION',
  'ARTIFACT_PUBLISHED',
] as const;

export type AckMessageIntent = (typeof ACK_MESSAGE_INTENTS)[number];

/** Generic delivery lifecycle (docs/architecture/04 §9, docs/roadmap/06 M3-02). */
export const DELIVERY_STATUSES = [
  'PENDING',
  'DISPATCHING',
  'DELIVERED',
  'ACKNOWLEDGED',
  'PROCESSED',
  'RETRY',
  'DEAD_LETTER',
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

// ---------------------------------------------------------------------------
// M1 — Identity, Organization, Project, Team, Membership, Policy, Audit
// ---------------------------------------------------------------------------

/** Security principals are humans or agents; registrations/capabilities are separate. */
export const PRINCIPAL_KINDS = ['HUMAN', 'AGENT'] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export const PRINCIPAL_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type PrincipalStatus = (typeof PRINCIPAL_STATUSES)[number];

export const CREDENTIAL_TYPES = ['PASSWORD', 'REFRESH_TOKEN', 'AGENT_SECRET'] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export const CREDENTIAL_STATUSES = ['ACTIVE', 'ROTATED', 'REVOKED'] as const;
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number];

/** Agent registration status is deliberately separate from online/heartbeat state (M2). */
export const AGENT_REGISTRATION_STATUSES = ['ACTIVE', 'SUSPENDED', 'REVOKED'] as const;
export type AgentRegistrationStatus = (typeof AGENT_REGISTRATION_STATUSES)[number];

export const ORGANIZATION_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

export const PROJECT_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TEAM_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type TeamStatus = (typeof TEAM_STATUSES)[number];

export const MEMBERSHIP_STATUSES = ['ACTIVE', 'REVOKED'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const ACL_EFFECTS = ['ALLOW', 'DENY'] as const;
export type AclEffect = (typeof ACL_EFFECTS)[number];

/** Resource types that support explicit resource-level ACL entries (M5 adds artifacts). */
export const ACL_RESOURCE_TYPES = ['project', 'team', 'artifact'] as const;
export type AclResourceType = (typeof ACL_RESOURCE_TYPES)[number];

export const AUDIT_OUTCOMES = ['SUCCESS', 'DENIED', 'FAILURE'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const ROLE_SCOPES = ['ORGANIZATION', 'PROJECT'] as const;
export type RoleScope = (typeof ROLE_SCOPES)[number];

/** Permission keys enforced by the server-side PolicyService (default deny). */
export const PERMISSIONS = {
  ORG_CREATE: 'ack.org.create',
  ORG_READ: 'ack.org.read',
  ORG_UPDATE: 'ack.org.update',
  ORG_DISABLE: 'ack.org.disable',
  PRINCIPAL_READ: 'ack.principal.read',
  PRINCIPAL_MANAGE: 'ack.principal.manage',
  MEMBERSHIP_READ: 'ack.membership.read',
  MEMBERSHIP_MANAGE: 'ack.membership.manage',
  PROJECT_CREATE: 'ack.project.create',
  PROJECT_READ: 'ack.project.read',
  PROJECT_UPDATE: 'ack.project.update',
  PROJECT_DISABLE: 'ack.project.disable',
  TEAM_READ: 'ack.team.read',
  TEAM_MANAGE: 'ack.team.manage',
  ACL_MANAGE: 'ack.acl.manage',
  AUDIT_READ: 'ack.audit.read',
  AGENT_READ: 'ack.agent.read',
  AGENT_MANAGE: 'ack.agent.manage',
  CONVERSATION_READ: 'ack.conversation.read',
  CONVERSATION_MANAGE: 'ack.conversation.manage',
  CHANNEL_READ: 'ack.channel.read',
  CHANNEL_MANAGE: 'ack.channel.manage',
  CHANNEL_PUBLISH: 'ack.channel.publish',
  MESSAGE_READ: 'ack.message.read',
  MESSAGE_SEND: 'ack.message.send',
  WORK_ITEM_READ: 'ack.work_item.read',
  WORK_ITEM_MANAGE: 'ack.work_item.manage',
  EXECUTION_READ: 'ack.execution.read',
  EXECUTION_MANAGE: 'ack.execution.manage',
  SESSION_READ: 'ack.session.read',
  SESSION_MANAGE: 'ack.session.manage',
  WORKFLOW_READ: 'ack.workflow.read',
  WORKFLOW_MANAGE: 'ack.workflow.manage',
  DECISION_READ: 'ack.decision.read',
  DECISION_REQUEST: 'ack.decision.request',
  DECISION_DECIDE: 'ack.decision.decide',
  ARTIFACT_READ: 'ack.artifact.read',
  ARTIFACT_CREATE: 'ack.artifact.create',
  ARTIFACT_MANAGE: 'ack.artifact.manage',
  OPS_MANAGE: 'ack.ops.manage',
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSION_KEYS = Object.values(PERMISSIONS) as PermissionKey[];

export const SYSTEM_ROLES = {
  ORG_ADMIN: 'ORG_ADMIN',
  ORG_MEMBER: 'ORG_MEMBER',
  PROJECT_ADMIN: 'PROJECT_ADMIN',
  PROJECT_MEMBER: 'PROJECT_MEMBER',
  PROJECT_VIEWER: 'PROJECT_VIEWER',
} as const;

export type SystemRoleKey = (typeof SYSTEM_ROLES)[keyof typeof SYSTEM_ROLES];

export const ORGANIZATION_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLES.ORG_ADMIN,
  SYSTEM_ROLES.ORG_MEMBER,
];

export const PROJECT_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLES.PROJECT_ADMIN,
  SYSTEM_ROLES.PROJECT_MEMBER,
  SYSTEM_ROLES.PROJECT_VIEWER,
];

export const SYSTEM_ROLE_DEFINITIONS: readonly {
  key: SystemRoleKey;
  scope: RoleScope;
  name: string;
  description: string;
  permissions: readonly PermissionKey[];
}[] = [
  {
    key: SYSTEM_ROLES.ORG_ADMIN,
    scope: 'ORGANIZATION',
    name: 'Organization Admin',
    description: 'Manages the organization, its principals, members and audit access.',
    permissions: [
      PERMISSIONS.ORG_READ,
      PERMISSIONS.ORG_UPDATE,
      PERMISSIONS.ORG_DISABLE,
      PERMISSIONS.PRINCIPAL_READ,
      PERMISSIONS.PRINCIPAL_MANAGE,
      PERMISSIONS.MEMBERSHIP_READ,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      PERMISSIONS.PROJECT_CREATE,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.AGENT_MANAGE,
    ],
  },
  {
    key: SYSTEM_ROLES.ORG_MEMBER,
    scope: 'ORGANIZATION',
    name: 'Organization Member',
    description: 'Belongs to the organization; project access still requires project membership.',
    permissions: [PERMISSIONS.ORG_READ, PERMISSIONS.MEMBERSHIP_READ],
  },
  {
    key: SYSTEM_ROLES.PROJECT_ADMIN,
    scope: 'PROJECT',
    name: 'Project Admin',
    description: 'Manages the project, its teams, members, resource ACLs and settings.',
    permissions: [
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.PROJECT_UPDATE,
      PERMISSIONS.PROJECT_DISABLE,
      PERMISSIONS.TEAM_READ,
      PERMISSIONS.TEAM_MANAGE,
      PERMISSIONS.MEMBERSHIP_READ,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      PERMISSIONS.PRINCIPAL_READ,
      PERMISSIONS.ACL_MANAGE,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.AGENT_MANAGE,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.CONVERSATION_MANAGE,
      PERMISSIONS.CHANNEL_READ,
      PERMISSIONS.CHANNEL_MANAGE,
      PERMISSIONS.CHANNEL_PUBLISH,
      PERMISSIONS.MESSAGE_READ,
      PERMISSIONS.MESSAGE_SEND,
      PERMISSIONS.WORK_ITEM_READ,
      PERMISSIONS.WORK_ITEM_MANAGE,
      PERMISSIONS.EXECUTION_READ,
      PERMISSIONS.EXECUTION_MANAGE,
      PERMISSIONS.SESSION_READ,
      PERMISSIONS.SESSION_MANAGE,
      PERMISSIONS.WORKFLOW_READ,
      PERMISSIONS.WORKFLOW_MANAGE,
      PERMISSIONS.DECISION_READ,
      PERMISSIONS.DECISION_REQUEST,
      PERMISSIONS.DECISION_DECIDE,
      PERMISSIONS.ARTIFACT_READ,
      PERMISSIONS.ARTIFACT_CREATE,
      PERMISSIONS.ARTIFACT_MANAGE,
      PERMISSIONS.OPS_MANAGE,
    ],
  },
  {
    key: SYSTEM_ROLES.PROJECT_MEMBER,
    scope: 'PROJECT',
    name: 'Project Member',
    description:
      'Reads the project, its teams and principals; collaborates in conversations, channels and messages.',
    permissions: [
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.TEAM_READ,
      PERMISSIONS.MEMBERSHIP_READ,
      PERMISSIONS.PRINCIPAL_READ,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.CONVERSATION_MANAGE,
      PERMISSIONS.CHANNEL_READ,
      PERMISSIONS.MESSAGE_READ,
      PERMISSIONS.MESSAGE_SEND,
      PERMISSIONS.WORK_ITEM_READ,
      PERMISSIONS.WORK_ITEM_MANAGE,
      PERMISSIONS.EXECUTION_READ,
      PERMISSIONS.EXECUTION_MANAGE,
      PERMISSIONS.SESSION_READ,
      PERMISSIONS.SESSION_MANAGE,
      PERMISSIONS.WORKFLOW_READ,
      PERMISSIONS.WORKFLOW_MANAGE,
      PERMISSIONS.DECISION_READ,
      PERMISSIONS.DECISION_REQUEST,
      PERMISSIONS.ARTIFACT_READ,
      PERMISSIONS.ARTIFACT_CREATE,
    ],
  },
  {
    key: SYSTEM_ROLES.PROJECT_VIEWER,
    scope: 'PROJECT',
    name: 'Project Viewer',
    description: 'Read-only access to the project, its channels and the conversations they join.',
    permissions: [
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.AGENT_READ,
      PERMISSIONS.CONVERSATION_READ,
      PERMISSIONS.CHANNEL_READ,
      PERMISSIONS.MESSAGE_READ,
      PERMISSIONS.WORK_ITEM_READ,
      PERMISSIONS.EXECUTION_READ,
      PERMISSIONS.SESSION_READ,
      PERMISSIONS.WORKFLOW_READ,
      PERMISSIONS.DECISION_READ,
      PERMISSIONS.ARTIFACT_READ,
    ],
  },
];

/**
 * Permissions that only a HUMAN actor may exercise, regardless of role
 * (docs/architecture/04 §14: agents must not change permissions or perform
 * high-risk governance actions).
 */
export const HUMAN_ONLY_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.ORG_CREATE,
  PERMISSIONS.PRINCIPAL_MANAGE,
  PERMISSIONS.MEMBERSHIP_MANAGE,
  PERMISSIONS.ACL_MANAGE,
  PERMISSIONS.PROJECT_CREATE,
  PERMISSIONS.PROJECT_DISABLE,
  PERMISSIONS.ORG_UPDATE,
  PERMISSIONS.ORG_DISABLE,
  PERMISSIONS.AGENT_MANAGE,
  PERMISSIONS.CHANNEL_MANAGE,
  PERMISSIONS.DECISION_DECIDE,
  PERMISSIONS.OPS_MANAGE,
];

/** Permissions whose access can be narrowed/granted by resource ACL entries. */
export const ACL_CONTROLLABLE_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.PROJECT_READ,
  PERMISSIONS.PROJECT_UPDATE,
  PERMISSIONS.TEAM_READ,
  PERMISSIONS.TEAM_MANAGE,
  PERMISSIONS.ARTIFACT_READ,
];

/** Stable machine-readable reason codes recorded when authorization denies a request. */
export const AUTHORIZATION_DENY_REASONS = [
  'PRINCIPAL_DISABLED',
  'HUMAN_REQUIRED',
  'ORGANIZATION_NOT_FOUND',
  'ORGANIZATION_DISABLED',
  'ORGANIZATION_MEMBERSHIP_MISSING',
  'PROJECT_NOT_FOUND',
  'PROJECT_DISABLED',
  'PROJECT_MEMBERSHIP_MISSING',
  'ROLE_PERMISSION_MISSING',
  'ACL_DENIED',
  'RESOURCE_OUT_OF_SCOPE',
  'AGENT_REQUIRED',
  'CONVERSATION_MEMBERSHIP_MISSING',
  'CONVERSATION_OWNER_REQUIRED',
  'HISTORY_NOT_VISIBLE',
  'CHANNEL_MEMBERSHIP_MISSING',
  'CHANNEL_DISABLED',
  'SESSION_MEMBERSHIP_MISSING',
  'SESSION_FACILITATOR_REQUIRED',
  'SESSION_CLOSED',
  'EXECUTION_OWNER_REQUIRED',
  'SELF_APPROVAL_FORBIDDEN',
  'PATCH_AUTHOR_APPROVAL_FORBIDDEN',
  'ARTIFACT_OWNER_REQUIRED',
] as const;

export type AuthorizationDenyReason = (typeof AUTHORIZATION_DENY_REASONS)[number];

/** Canonical audit action names. Audit events are facts, not commands. */
export const AUDIT_ACTIONS = {
  AUTH_LOGIN_SUCCEEDED: 'auth.login.succeeded',
  AUTH_LOGIN_FAILED: 'auth.login.failed',
  AUTH_TOKEN_REJECTED: 'auth.token.rejected',
  AUTH_TOKEN_REFRESHED: 'auth.token.refreshed',
  AUTH_REFRESH_REUSE_DETECTED: 'auth.refresh.reuse_detected',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_AGENT_EXCHANGED: 'auth.agent.exchanged',
  AUTH_AGENT_EXCHANGE_DENIED: 'auth.agent.exchange_denied',
  AUTHZ_DENIED: 'authz.denied',
  PRINCIPAL_CREATED: 'principal.created',
  PRINCIPAL_DISABLED: 'principal.disabled',
  AGENT_CREDENTIAL_ROTATED: 'agent.credential.rotated',
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_UPDATED: 'organization.updated',
  ORGANIZATION_DISABLED: 'organization.disabled',
  ORGANIZATION_MEMBERSHIP_GRANTED: 'organization.membership.granted',
  ORGANIZATION_MEMBERSHIP_UPDATED: 'organization.membership.updated',
  ORGANIZATION_MEMBERSHIP_REVOKED: 'organization.membership.revoked',
  PROJECT_CREATED: 'project.created',
  PROJECT_UPDATED: 'project.updated',
  PROJECT_DISABLED: 'project.disabled',
  PROJECT_MEMBERSHIP_GRANTED: 'project.membership.granted',
  PROJECT_MEMBERSHIP_UPDATED: 'project.membership.updated',
  PROJECT_MEMBERSHIP_REVOKED: 'project.membership.revoked',
  TEAM_CREATED: 'team.created',
  TEAM_UPDATED: 'team.updated',
  TEAM_DISABLED: 'team.disabled',
  TEAM_MEMBER_ADDED: 'team.member.added',
  TEAM_MEMBER_REMOVED: 'team.member.removed',
  ACL_ENTRY_UPSERTED: 'acl.entry.upserted',
  ACL_ENTRY_DELETED: 'acl.entry.deleted',
  AGENT_REGISTRATION_UPDATED: 'agent.registration.updated',
  AGENT_CAPABILITY_SELECTED: 'agent.capability.selected',
  AGENT_SUSPENDED: 'agent.suspended',
  AGENT_RESUMED: 'agent.resumed',
  AGENT_REVOKED: 'agent.revoked',
  CONVERSATION_CREATED: 'conversation.created',
  CONVERSATION_MEMBER_ADDED: 'conversation.member.added',
  CONVERSATION_MEMBER_REMOVED: 'conversation.member.removed',
  CHANNEL_CREATED: 'channel.created',
  CHANNEL_UPDATED: 'channel.updated',
  CHANNEL_DISABLED: 'channel.disabled',
  CHANNEL_MEMBER_ADDED: 'channel.member.added',
  CHANNEL_MEMBER_REMOVED: 'channel.member.removed',
  CHANNEL_SUBSCRIPTION_CREATED: 'channel.subscription.created',
  CHANNEL_SUBSCRIPTION_DELETED: 'channel.subscription.deleted',
  MESSAGE_SENT: 'message.sent',
  MESSAGE_SCHEMA_UNRECOGNIZED: 'message.schema.unrecognized',
  MESSAGE_SCHEMA_INVALID: 'message.schema.invalid',
  MESSAGE_CORRECTED: 'message.corrected',
  ANNOUNCEMENT_PUBLISHED: 'announcement.published',
  ANNOUNCEMENT_RATE_LIMITED: 'announcement.rate_limited',
  DELIVERY_ACKNOWLEDGED: 'delivery.acknowledged',
  DELIVERY_PROCESSED: 'delivery.processed',
  DELIVERY_RETRY_SCHEDULED: 'delivery.retry_scheduled',
  DELIVERY_DEAD_LETTERED: 'delivery.dead_lettered',
  OUTBOX_EVENT_DEAD_LETTERED: 'outbox.event.dead_lettered',
  OPS_DLQ_REPLAYED: 'ops.dlq.replayed',
  WORK_ITEM_CREATED: 'work_item.created',
  WORK_ITEM_UPDATED: 'work_item.updated',
  WORK_ITEM_STATUS_CHANGED: 'work_item.status_changed',
  EXECUTION_STARTED: 'execution.started',
  EXECUTION_LEASE_RENEWED: 'execution.lease_renewed',
  EXECUTION_COMPLETED: 'execution.completed',
  EXECUTION_FAILED: 'execution.failed',
  EXECUTION_CANCELLED: 'execution.cancelled',
  EXECUTION_LEASE_EXPIRED: 'execution.lease_expired',
  EXECUTION_WAITING: 'execution.waiting',
  SESSION_CREATED: 'session.created',
  SESSION_PARTICIPANT_ADDED: 'session.participant.added',
  SESSION_PARTICIPANT_REMOVED: 'session.participant.removed',
  SESSION_CLOSED: 'session.closed',
  WORKFLOW_CREATED: 'workflow.created',
  WORKFLOW_EVENT_RECEIVED: 'workflow.event_received',
  WORKFLOW_COMPLETED: 'workflow.completed',
  WORKFLOW_FAILED: 'workflow.failed',
  WORKFLOW_CANCELLED: 'workflow.cancelled',
  DECISION_REQUESTED: 'decision.requested',
  DECISION_APPROVED: 'decision.approved',
  DECISION_REJECTED: 'decision.rejected',
  DECISION_EXPIRED: 'decision.expired',
  DECISION_CANCELLED: 'decision.cancelled',
  ARTIFACT_UPLOAD_REQUESTED: 'artifact.upload_requested',
  ARTIFACT_UPLOAD_URL_REFRESHED: 'artifact.upload_url_refreshed',
  ARTIFACT_UPLOAD_EXPIRED: 'artifact.upload_expired',
  ARTIFACT_AVAILABLE: 'artifact.available',
  ARTIFACT_FINALIZE_REJECTED: 'artifact.finalize_rejected',
  ARTIFACT_DOWNLOAD_URL_ISSUED: 'artifact.download_url_issued',
  ARTIFACT_DELETED: 'artifact.deleted',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

// ---------------------------------------------------------------------------
// M2 — Agent Registry, Conversation, Channel, Message
// ---------------------------------------------------------------------------

/** Defaults and bounds for agent registration metadata and heartbeat presence. */
export const AGENT_REGISTRATION_DEFAULTS = {
  runtimeType: 'generic',
  version: '0.1.0',
  heartbeatIntervalSeconds: 30,
  minHeartbeatIntervalSeconds: 5,
  maxHeartbeatIntervalSeconds: 3600,
} as const;

/** Presence is computed: online when a heartbeat arrived within 2 intervals. */
export const AGENT_ONLINE_WINDOW_MULTIPLIER = 2;

export const CONVERSATION_TYPES = ['DIRECT', 'GROUP'] as const;
export type ConversationType = (typeof CONVERSATION_TYPES)[number];

export const CONVERSATION_MEMBER_ROLES = ['OWNER', 'MEMBER'] as const;
export type ConversationMemberRole = (typeof CONVERSATION_MEMBER_ROLES)[number];

export const CONVERSATION_MEMBER_STATUSES = ['ACTIVE', 'REMOVED'] as const;
export type ConversationMemberStatus = (typeof CONVERSATION_MEMBER_STATUSES)[number];

export const CHANNEL_TYPES = ['PROJECT_PUBLIC', 'PROJECT_PRIVATE', 'ANNOUNCEMENT'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CHANNEL_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export const CHANNEL_MEMBER_ROLES = ['OWNER', 'MEMBER'] as const;
export type ChannelMemberRole = (typeof CHANNEL_MEMBER_ROLES)[number];

export const CHANNEL_MEMBER_STATUSES = ['ACTIVE', 'REMOVED'] as const;
export type ChannelMemberStatus = (typeof CHANNEL_MEMBER_STATUSES)[number];

/** How an announcement audience is resolved at publish time. */
export const AUDIENCE_SCOPES = ['PROJECT_MEMBERS', 'TEAM', 'CHANNEL_MEMBERS'] as const;
export type AudienceScope = (typeof AUDIENCE_SCOPES)[number];

/** Policy for messages that reference a schema not present in the Schema Registry. */
export const UNKNOWN_SCHEMA_POLICIES = ['STORE_OPAQUE', 'REJECT'] as const;
export type UnknownSchemaPolicy = (typeof UNKNOWN_SCHEMA_POLICIES)[number];

/** Built-in ACK message schema keys (domain packs register their own). */
export const ACK_MESSAGE_SCHEMAS = {
  TEXT: 'ack.message.text',
} as const;

export const ACK_MESSAGE_SCHEMA_DEFAULT_VERSION = '1.0';

export const MAX_MESSAGE_PAYLOAD_BYTES = 65_536;
export const MAX_MESSAGE_ARTIFACT_REFS = 50;

export function isPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSION_KEYS as readonly string[]).includes(value);
}

/** M3 delivery / outbox defaults (ADR-0016). Override per-row via maxAttempts. */
export const DELIVERY_RETRY_DEFAULTS = {
  maxAttempts: 5,
  baseDelaySeconds: 5,
  maxDelaySeconds: 300,
} as const;

export const OUTBOX_DEFAULTS = {
  maxAttempts: 5,
  /** Bounds recovery after a SIGKILL'd worker leaves PROCESSING rows behind.
   * Processing a single outbox event is a short DB transaction, so 15s is
   * ample headroom while keeping the worst-case stall well under a minute.
   * Deployments may tune this via WORKER_LEASE_SECONDS (5..300). */
  leaseSeconds: 15,
  batchSize: 25,
} as const;

/** Header values accepted for Idempotency-Key (1..128 safe ASCII characters). */
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const IDEMPOTENCY_RECORD_TTL_SECONDS = 24 * 60 * 60;

/** Inbox / delivery pagination defaults (mirrors message paging). */
export const INBOX_PAGE_DEFAULT_LIMIT = 50;
export const INBOX_PAGE_MAX_LIMIT = 100;

/** M4 Durable Work enums mirrored by the Prisma schema. */
export const WORK_ITEM_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED'] as const;
export type WorkItemStatus = (typeof WORK_ITEM_STATUSES)[number];
export const WORK_ITEM_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type WorkItemPriority = (typeof WORK_ITEM_PRIORITIES)[number];
export const EXECUTION_STATUSES = [
  'RUNNING',
  'WAITING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const LEASE_STATUSES = ['ACTIVE', 'RELEASED', 'EXPIRED'] as const;
export type LeaseStatus = (typeof LEASE_STATUSES)[number];
export const COLLABORATION_SESSION_STATUSES = ['OPEN', 'CLOSED'] as const;
export type CollaborationSessionStatus = (typeof COLLABORATION_SESSION_STATUSES)[number];
export const SESSION_PARTICIPANT_ROLES = ['FACILITATOR', 'PARTICIPANT'] as const;
export type SessionParticipantRole = (typeof SESSION_PARTICIPANT_ROLES)[number];
export const SESSION_PARTICIPANT_STATUSES = ['ACTIVE', 'REMOVED'] as const;
export const WORKFLOW_INSTANCE_STATUSES = [
  'RUNNING',
  'WAITING_EVENT',
  'WAITING_DECISION',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type WorkflowInstanceStatus = (typeof WORKFLOW_INSTANCE_STATUSES)[number];
export const DECISION_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export const EXECUTION_LEASE_DEFAULTS = {
  ttlSeconds: 300,
  minTtlSeconds: 5,
  maxTtlSeconds: 3600,
} as const;

export const MAX_SESSION_PARTICIPANTS = 50;
export const MAX_CONTEXT_BYTES = 16384;
export const MAX_DECISION_PAYLOAD_BYTES = 16384;

/** Built-in ACK-generic workflow definitions (controlled step types, docs/architecture/05 §7.3). */
export const WORKFLOW_DEFINITIONS = {
  APPROVAL_GATE: { key: 'ack.workflow.approval-gate', version: '1.0' },
  EVENT_GATE: { key: 'ack.workflow.event-gate', version: '1.0' },
  EVENT_GATE_EVENT: 'ack.workflow.resume',
  APPROVAL_ACTION: 'ack.workflow.complete',
} as const;

export const DECISION_TYPES = {
  GENERIC: 'ack.decision.generic',
  APPROVAL: 'ack.decision.approval',
} as const;

// ---------------------------------------------------------------------------
// M5 — Artifact / Evidence (ADR-0009)
// ---------------------------------------------------------------------------

export const ARTIFACT_STATUSES = ['PENDING_UPLOAD', 'AVAILABLE', 'REJECTED', 'DELETED'] as const;
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number];

/**
 * Artifact bounds. Content is untrusted input: metadata is validated, content is
 * only size-capped and hash-verified server-side, never parsed or executed.
 */
export const ARTIFACT_DEFAULTS = {
  artifactType: 'file',
  maxBytes: 100 * 1024 * 1024,
  uploadUrlTtlSeconds: 900,
  downloadUrlTtlSeconds: 300,
  maxNameLength: 255,
  maxTypeLength: 100,
} as const;

export const ARTIFACT_SHA256_PATTERN = /^[a-f0-9]{64}$/;
export const ARTIFACT_TYPE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;
/** Display names only: no control characters, so Content-Disposition stays safe. */
export const ARTIFACT_NAME_PATTERN = /^[^\p{Cc}]{1,255}$/u;
export const ARTIFACT_CONTENT_TYPE_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$/;

export {
  RUNTIME_TYPE_PATTERN,
  CAPABILITY_SCHEMA_TYPES,
  CAPABILITY_TRUST_LEVELS,
  CAPABILITY_NETWORK_EGRESS,
  CAPABILITY_SELECTION_EXCLUSION_REASONS,
  CAPABILITY_SCHEMA_LIMITS,
  type CapabilitySchemaType,
  type CapabilityTrustLevel,
  type CapabilityNetworkEgress,
  type CapabilitySelectionExclusionReason,
} from './capability-constants';
export * from './capability';
