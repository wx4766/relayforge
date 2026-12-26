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

/** Resource types that support explicit resource-level ACL entries in M1. */
export const ACL_RESOURCE_TYPES = ['project', 'team'] as const;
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
    ],
  },
  {
    key: SYSTEM_ROLES.PROJECT_MEMBER,
    scope: 'PROJECT',
    name: 'Project Member',
    description: 'Reads the project, its teams, members and principals.',
    permissions: [
      PERMISSIONS.PROJECT_READ,
      PERMISSIONS.TEAM_READ,
      PERMISSIONS.MEMBERSHIP_READ,
      PERMISSIONS.PRINCIPAL_READ,
    ],
  },
  {
    key: SYSTEM_ROLES.PROJECT_VIEWER,
    scope: 'PROJECT',
    name: 'Project Viewer',
    description: 'Read-only access to the project itself.',
    permissions: [PERMISSIONS.PROJECT_READ],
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
];

/** Permissions whose access can be narrowed/granted by resource ACL entries in M1. */
export const ACL_CONTROLLABLE_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.PROJECT_READ,
  PERMISSIONS.PROJECT_UPDATE,
  PERMISSIONS.TEAM_READ,
  PERMISSIONS.TEAM_MANAGE,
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
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export function isPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSION_KEYS as readonly string[]).includes(value);
}
