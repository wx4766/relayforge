import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ACL_CONTROLLABLE_PERMISSIONS,
  AUDIT_ACTIONS,
  HUMAN_ONLY_PERMISSIONS,
  PERMISSIONS,
  type AuthorizationDenyReason,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import {
  evaluateRolePermission,
  isAclControllablePermission,
  isHumanOnlyPermission,
} from '@relayforge/ack-runtime';
import type {
  AgentRegistration,
  Artifact,
  Channel,
  ChannelMember,
  CollaborationSession,
  Conversation,
  ConversationMember,
  Decision,
  Execution,
  Lease,
  Message,
  Organization,
  OrganizationMembership,
  Principal,
  Project,
  ProjectMembership,
  SessionParticipant,
  WorkflowInstance,
  WorkItem,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { recordPolicyDeny } from '../observability/metrics';
import { evaluateAcl } from './acl';

export interface OrganizationScope {
  organization: Organization;
  membership: OrganizationMembership;
  roleKey: string;
}

export interface ProjectScope extends OrganizationScope {
  project: Project;
  projectMembership: ProjectMembership;
  projectRoleKey: string;
}

export interface ResourceRef {
  type: string;
  id: string;
}

export interface DenyInput {
  permission: string;
  reason: AuthorizationDenyReason;
  requestId?: string;
  organizationId?: string | null;
  projectId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  status?: HttpStatus.FORBIDDEN | HttpStatus.NOT_FOUND | HttpStatus.BAD_REQUEST;
  message?: string;
}

export interface OutOfScopeInput {
  organizationId?: string | null;
  projectId?: string | null;
  resourceType: string;
  resourceId: string;
  permission: string;
  requestId?: string;
}

const HUMAN_ONLY: readonly string[] = HUMAN_ONLY_PERMISSIONS;
const ACL_CONTROLLABLE: readonly string[] = ACL_CONTROLLABLE_PERMISSIONS;

/**
 * Central server-side policy decision point (ADR-0008).
 *
 * Every protected operation goes through one of these methods; controllers and
 * services never invent their own authorization `if` statements. Denials are
 * recorded as audit events with a stable machine-readable reason code.
 */
@Injectable()
export class PolicyService {
  private rolePermissions: Map<string, Set<string>> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async loadRolePermissions(): Promise<Map<string, Set<string>>> {
    if (!this.rolePermissions) {
      const roles = await this.prisma.role.findMany({ include: { permissions: true } });
      const map = new Map<string, Set<string>>();
      for (const role of roles) {
        map.set(role.key, new Set(role.permissions.map((rp) => rp.permissionKey)));
      }
      this.rolePermissions = map;
    }
    return this.rolePermissions;
  }

  /** Drops cached role grants so permission changes take effect immediately. */
  invalidateRoleCache(): void {
    this.rolePermissions = null;
  }

  async roleHasPermission(roleKey: string, permission: string): Promise<boolean> {
    const map = await this.loadRolePermissions();
    return evaluateRolePermission(map.get(roleKey), permission);
  }

  /** Records an authorization denial and throws the corresponding HTTP error. */
  async deny(actor: AuthenticatedPrincipal, input: DenyInput): Promise<never> {
    recordPolicyDeny(input.permission, input.reason);
    await this.audit.record({
      organizationId: input.organizationId ?? null,
      projectId: input.projectId ?? null,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.AUTHZ_DENIED,
      resourceType: input.resourceType ?? null,
      resourceId: input.resourceId ?? null,
      outcome: 'DENIED',
      requestId: input.requestId ?? null,
      metadata: { permission: input.permission, reason: input.reason },
    });
    if (input.status === HttpStatus.NOT_FOUND) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Resource not found');
    }
    if (input.status === HttpStatus.BAD_REQUEST) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        input.message ?? 'Invalid resource reference',
      );
    }
    throw apiError(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, input.message ?? 'Access denied');
  }

  /** Records an out-of-scope resource reference without throwing. */
  async recordOutOfScope(actor: AuthenticatedPrincipal, input: OutOfScopeInput): Promise<void> {
    recordPolicyDeny(input.permission, 'RESOURCE_OUT_OF_SCOPE');
    await this.audit.record({
      organizationId: input.organizationId ?? null,
      projectId: input.projectId ?? null,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.AUTHZ_DENIED,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      outcome: 'DENIED',
      requestId: input.requestId ?? null,
      metadata: { permission: input.permission, reason: 'RESOURCE_OUT_OF_SCOPE' },
    });
  }

  /** Records an out-of-scope reference and throws 404 (IDOR-safe). */
  async resourceNotFound(actor: AuthenticatedPrincipal, input: OutOfScopeInput): Promise<never> {
    await this.recordOutOfScope(actor, input);
    throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Resource not found');
  }

  private assertHumanAllowed(actor: AuthenticatedPrincipal, permission: string): boolean {
    return actor.kind === 'AGENT' && isHumanOnlyPermission(permission, HUMAN_ONLY);
  }

  async requireOrganization(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<OrganizationScope> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
    });
    if (!organization) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Organization not found');
    }
    if (this.assertHumanAllowed(actor, permission)) {
      return await this.deny(actor, {
        permission,
        reason: 'HUMAN_REQUIRED',
        organizationId,
        requestId: ctx.requestId,
      });
    }
    const membership = await this.prisma.organizationMembership.findUnique({
      where: { organizationId_principalId: { organizationId, principalId: actor.principalId } },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
        organizationId,
        requestId: ctx.requestId,
      });
    }
    if (organization.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'ORGANIZATION_DISABLED',
        organizationId,
        requestId: ctx.requestId,
      });
    }
    if (!(await this.roleHasPermission(membership.roleKey, permission))) {
      return await this.deny(actor, {
        permission,
        reason: 'ROLE_PERMISSION_MISSING',
        organizationId,
        requestId: ctx.requestId,
      });
    }
    return { organization, membership, roleKey: membership.roleKey };
  }

  async requireProject(
    actor: AuthenticatedPrincipal,
    projectId: string,
    permission: string,
    ctx: RequestContext,
    options?: { resource?: ResourceRef },
  ): Promise<ProjectScope> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { organization: true },
    });
    if (!project) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Project not found');
    }
    const organization = project.organization;
    const base = { organizationId: organization.id, projectId: project.id };

    if (this.assertHumanAllowed(actor, permission)) {
      return await this.deny(actor, {
        permission,
        reason: 'HUMAN_REQUIRED',
        ...base,
        requestId: ctx.requestId,
      });
    }

    const orgMembership = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_principalId: {
          organizationId: organization.id,
          principalId: actor.principalId,
        },
      },
    });
    if (!orgMembership || orgMembership.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
        ...base,
        requestId: ctx.requestId,
      });
    }
    if (organization.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'ORGANIZATION_DISABLED',
        ...base,
        requestId: ctx.requestId,
      });
    }

    const projectMembership = await this.prisma.projectMembership.findUnique({
      where: {
        projectId_principalId: { projectId: project.id, principalId: actor.principalId },
      },
    });
    if (!projectMembership || projectMembership.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'PROJECT_MEMBERSHIP_MISSING',
        ...base,
        requestId: ctx.requestId,
      });
    }
    if (project.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'PROJECT_DISABLED',
        ...base,
        requestId: ctx.requestId,
      });
    }
    if (!(await this.roleHasPermission(projectMembership.roleKey, permission))) {
      return await this.deny(actor, {
        permission,
        reason: 'ROLE_PERMISSION_MISSING',
        ...base,
        requestId: ctx.requestId,
      });
    }

    const resource = options?.resource;
    if (resource && this.isAclControllable(permission)) {
      const entries = await this.prisma.resourceAcl.findMany({
        where: {
          projectId: project.id,
          resourceType: resource.type,
          resourceId: resource.id,
          permissionKey: permission,
        },
        select: { principalId: true, permissionKey: true, effect: true },
      });
      const decision = evaluateAcl(entries, actor.principalId, permission);
      if (!decision.allowed) {
        return await this.deny(actor, {
          permission,
          reason: 'ACL_DENIED',
          ...base,
          resourceType: resource.type,
          resourceId: resource.id,
          requestId: ctx.requestId,
        });
      }
    }

    return {
      organization,
      membership: orgMembership,
      roleKey: orgMembership.roleKey,
      project,
      projectMembership,
      projectRoleKey: projectMembership.roleKey,
    };
  }

  /**
   * True when the principal currently belongs to an organization other than
   * `organizationId`. Reference-taking endpoints use this to treat foreign
   * principals exactly like unknown ones (404 + audit) instead of leaking
   * their existence across tenants.
   */
  async belongsToAnotherOrganization(
    principalId: string,
    organizationId: string,
  ): Promise<boolean> {
    const foreign = await this.prisma.organizationMembership.findFirst({
      where: { principalId, status: 'ACTIVE', organizationId: { not: organizationId } },
      select: { id: true },
    });
    return foreign !== null;
  }

  private isAclControllable(permission: string): boolean {
    return isAclControllablePermission(permission, ACL_CONTROLLABLE);
  }

  /**
   * Batch ACL filter for collection endpoints: given candidate resource ids of
   * one type inside a project, returns the subset the principal may access for
   * `permission` after applying the same `evaluateAcl` semantics as single
   * resource checks (restricted when any entry exists, explicit ALLOW needed,
   * DENY wins, unrestricted when no entries exist).
   */
  async filterAllowedResources(
    projectId: string,
    resourceType: string,
    resourceIds: readonly string[],
    permission: string,
    principalId: string,
  ): Promise<Set<string>> {
    if (resourceIds.length === 0) return new Set();
    if (!this.isAclControllable(permission)) return new Set(resourceIds);
    const entries = await this.prisma.resourceAcl.findMany({
      where: {
        projectId,
        resourceType,
        resourceId: { in: [...resourceIds] },
        permissionKey: permission,
      },
      select: { resourceId: true, principalId: true, permissionKey: true, effect: true },
    });
    const byResource = new Map<
      string,
      { principalId: string; permissionKey: string; effect: 'ALLOW' | 'DENY' }[]
    >();
    for (const entry of entries) {
      const bucket = byResource.get(entry.resourceId) ?? [];
      bucket.push(entry);
      byResource.set(entry.resourceId, bucket);
    }
    const allowed = new Set<string>();
    for (const resourceId of resourceIds) {
      const decision = evaluateAcl(byResource.get(resourceId) ?? [], principalId, permission);
      if (decision.allowed) allowed.add(resourceId);
    }
    return allowed;
  }

  /**
   * Authorizes reading a principal profile: self is always allowed; otherwise
   * the actor must hold `ack.principal.read` in an organization where the target
   * has an active membership.
   */
  async authorizePrincipalRead(
    actor: AuthenticatedPrincipal,
    targetPrincipalId: string,
    ctx: RequestContext,
  ): Promise<void> {
    if (actor.principalId === targetPrincipalId) return;
    const target = await this.prisma.principal.findUnique({ where: { id: targetPrincipalId } });
    if (!target) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    const actorMemberships = await this.prisma.organizationMembership.findMany({
      where: { principalId: actor.principalId, status: 'ACTIVE' },
      include: { organization: true },
    });
    for (const membership of actorMemberships) {
      if (membership.organization.status !== 'ACTIVE') continue;
      if (!(await this.roleHasPermission(membership.roleKey, 'ack.principal.read'))) continue;
      const targetMembership = await this.prisma.organizationMembership.findUnique({
        where: {
          organizationId_principalId: {
            organizationId: membership.organizationId,
            principalId: targetPrincipalId,
          },
        },
      });
      if (targetMembership && targetMembership.status === 'ACTIVE') return;
    }
    return await this.deny(actor, {
      permission: 'ack.principal.read',
      reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
      resourceType: 'principal',
      resourceId: targetPrincipalId,
      requestId: ctx.requestId,
    });
  }

  /** Requires the actor to be an AGENT principal (self-service registry endpoints). */
  async requireAgentActor(actor: AuthenticatedPrincipal, ctx: RequestContext): Promise<void> {
    if (actor.kind !== 'AGENT' || actor.registrationId === null) {
      return await this.deny(actor, {
        permission: PERMISSIONS.AGENT_READ,
        reason: 'AGENT_REQUIRED',
        resourceType: 'agent_registration',
        requestId: ctx.requestId,
      });
    }
  }

  /**
   * Authorizes managing an agent registration (suspend / resume / revoke).
   * The actor must be a human holding `ack.agent.manage` in an active
   * organization that is shared with the target agent. Reason codes follow the
   * M1 principal-management ordering: no shared org -> ORGANIZATION_MEMBERSHIP_MISSING,
   * agent actor -> HUMAN_REQUIRED, shared org without the role grant -> ROLE_PERMISSION_MISSING.
   */
  async authorizeAgentManage(
    actor: AuthenticatedPrincipal,
    agentId: string,
    ctx: RequestContext,
  ): Promise<{ organizationId: string; principal: Principal; registration: AgentRegistration }> {
    const principal = await this.prisma.principal.findUnique({
      where: { id: agentId },
      include: { agentRegistration: true },
    });
    if (!principal || principal.kind !== 'AGENT' || !principal.agentRegistration) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Agent not found');
    }
    const registration = principal.agentRegistration;
    // Only ACTIVE target memberships establish shared ownership; a revoked
    // membership row from a former organization must never let that
    // organization's admins manage this agent.
    const targetOrgMemberships = await this.prisma.organizationMembership.findMany({
      where: { principalId: agentId, status: 'ACTIVE' },
      orderBy: { organizationId: 'asc' },
      select: { organizationId: true },
    });
    const targetOrgIds = new Set<string>([
      registration.organizationId,
      ...targetOrgMemberships.map((membership) => membership.organizationId),
    ]);
    const actorMemberships = await this.prisma.organizationMembership.findMany({
      where: { principalId: actor.principalId, status: 'ACTIVE' },
      include: { organization: true },
      orderBy: { organizationId: 'asc' },
    });
    const activeMemberships = actorMemberships.filter(
      (membership) => membership.organization.status === 'ACTIVE',
    );
    const sharedMemberships = activeMemberships.filter((membership) =>
      targetOrgIds.has(membership.organizationId),
    );
    const auditBase = {
      permission: PERMISSIONS.AGENT_MANAGE,
      resourceType: 'agent_registration',
      resourceId: agentId,
      requestId: ctx.requestId,
    };
    const firstShared = sharedMemberships[0];
    if (!firstShared) {
      return await this.deny(actor, {
        ...auditBase,
        reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
        organizationId: activeMemberships[0]?.organizationId ?? null,
      });
    }
    if (actor.kind === 'AGENT') {
      return await this.deny(actor, {
        ...auditBase,
        reason: 'HUMAN_REQUIRED',
        organizationId: firstShared.organizationId,
      });
    }
    // The actor may share several organizations with the agent; grant access
    // if any shared active organization actually carries ack.agent.manage.
    for (const membership of sharedMemberships) {
      if (await this.roleHasPermission(membership.roleKey, PERMISSIONS.AGENT_MANAGE)) {
        return { organizationId: membership.organizationId, principal, registration };
      }
    }
    return await this.deny(actor, {
      ...auditBase,
      reason: 'ROLE_PERMISSION_MISSING',
      organizationId: firstShared.organizationId,
    });
  }

  /**
   * Authorizes access to a conversation inside a project. Project-scope RBAC
   * is checked first (requireProject), then the conversation must belong to
   * that project (404 + audit otherwise) and the caller must hold an ACTIVE
   * conversation membership (or ownership when required).
   */
  async requireConversation(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    permission: string,
    ctx: RequestContext,
    options: { requireMember?: boolean; requireOwner?: boolean } = {},
  ): Promise<{
    scope: ProjectScope;
    conversation: Conversation;
    membership: ConversationMember | null;
  }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, projectId: scope.project.id },
    });
    const auditBase = {
      permission,
      organizationId: scope.organization.id,
      projectId: scope.project.id,
      resourceType: 'conversation',
      resourceId: conversationId,
      requestId: ctx.requestId,
    };
    if (!conversation) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'conversation',
        resourceId: conversationId,
        permission,
        requestId: ctx.requestId,
      });
    }
    const membership =
      (await this.prisma.conversationMember.findUnique({
        where: {
          conversationId_principalId: { conversationId, principalId: actor.principalId },
        },
      })) ?? null;
    const activeMembership = membership && membership.status === 'ACTIVE' ? membership : null;
    const requireMember = options.requireMember ?? true;
    if (requireMember && !activeMembership) {
      return await this.deny(actor, {
        ...auditBase,
        reason: 'CONVERSATION_MEMBERSHIP_MISSING',
      });
    }
    // DIRECT conversations have no owner; membership is fixed by the pair, so let
    // the conversation service answer with a precise CONFLICT instead of a 403.
    if (
      options.requireOwner &&
      activeMembership &&
      activeMembership.role !== 'OWNER' &&
      conversation.type !== 'DIRECT'
    ) {
      return await this.deny(actor, {
        ...auditBase,
        reason: 'CONVERSATION_OWNER_REQUIRED',
      });
    }
    return { scope, conversation, membership: activeMembership };
  }

  async requireWorkItem(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; workItem: WorkItem }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const workItem = await this.prisma.workItem.findFirst({
      where: { id: workItemId, projectId: scope.project.id },
    });
    if (!workItem) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'work_item',
        resourceId: workItemId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, workItem };
  }

  async requireExecution(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; execution: Execution & { lease: Lease | null } }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const execution = await this.prisma.execution.findFirst({
      where: { id: executionId, projectId: scope.project.id },
      include: { lease: true },
    });
    if (!execution) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'execution',
        resourceId: executionId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, execution };
  }

  async requireDecision(
    actor: AuthenticatedPrincipal,
    projectId: string,
    decisionId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; decision: Decision }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const decision = await this.prisma.decision.findFirst({
      where: { id: decisionId, projectId: scope.project.id },
    });
    if (!decision) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'decision',
        resourceId: decisionId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, decision };
  }

  async requireWorkflowInstance(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workflowInstanceId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; workflowInstance: WorkflowInstance }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const workflowInstance = await this.prisma.workflowInstance.findFirst({
      where: { id: workflowInstanceId, projectId: scope.project.id },
    });
    if (!workflowInstance) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'workflow_instance',
        resourceId: workflowInstanceId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, workflowInstance };
  }

  /**
   * Artifact metadata access (M5-01): project-scoped, with resource ACL
   * narrowing on `ack.artifact.read`. Deleted artifacts remain resolvable so
   * callers can apply their own not-found semantics.
   */
  async requireArtifact(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; artifact: Artifact }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx, {
      resource: { type: 'artifact', id: artifactId },
    });
    const artifact = await this.prisma.artifact.findFirst({
      where: { id: artifactId, projectId: scope.project.id },
    });
    if (!artifact) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'artifact',
        resourceId: artifactId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, artifact };
  }

  /**
   * Independent Collaboration Session ACL (M4-03): the caller must be an ACTIVE
   * session participant regardless of project role. Mutations additionally
   * require the session to be OPEN and (where specified) a FACILITATOR.
   */
  async requireSession(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    permission: string,
    ctx: RequestContext,
    options: { requireOpen?: boolean; requireFacilitator?: boolean } = {},
  ): Promise<{
    scope: ProjectScope;
    session: CollaborationSession;
    participant: SessionParticipant;
  }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const session = await this.prisma.collaborationSession.findFirst({
      where: { id: sessionId, projectId: scope.project.id },
    });
    if (!session) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'collaboration_session',
        resourceId: sessionId,
        permission,
        requestId: ctx.requestId,
      });
    }
    const membership = await this.prisma.sessionParticipant.findUnique({
      where: { sessionId_principalId: { sessionId, principalId: actor.principalId } },
    });
    const active = membership && membership.status === 'ACTIVE' ? membership : null;
    const auditBase = {
      permission,
      organizationId: scope.organization.id,
      projectId: scope.project.id,
      resourceType: 'collaboration_session',
      resourceId: sessionId,
      requestId: ctx.requestId,
    };
    if (!active) {
      return await this.deny(actor, { ...auditBase, reason: 'SESSION_MEMBERSHIP_MISSING' });
    }
    if (options.requireOpen && session.status !== 'OPEN') {
      return await this.deny(actor, { ...auditBase, reason: 'SESSION_CLOSED' });
    }
    if (options.requireFacilitator && active.role !== 'FACILITATOR') {
      return await this.deny(actor, { ...auditBase, reason: 'SESSION_FACILITATOR_REQUIRED' });
    }
    return { scope, session, participant: active };
  }

  /**
   * Authorizes access to a channel inside a project. PROJECT_PUBLIC and
   * ANNOUNCEMENT channels are visible to every project member holding the
   * permission; PROJECT_PRIVATE channels additionally require an ACTIVE
   * channel membership. Channel administrators (ack.channel.manage) do not
   * need to be channel members to administer the channel.
   */
  async requireChannel(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; channel: Channel; membership: ChannelMember | null }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const channel = await this.prisma.channel.findFirst({
      where: { id: channelId, projectId: scope.project.id },
    });
    if (!channel) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'channel',
        resourceId: channelId,
        permission,
        requestId: ctx.requestId,
      });
    }
    if (channel.status !== 'ACTIVE') {
      return await this.deny(actor, {
        permission,
        reason: 'CHANNEL_DISABLED',
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'channel',
        resourceId: channelId,
        requestId: ctx.requestId,
      });
    }
    const membership = await this.prisma.channelMember.findUnique({
      where: { channelId_principalId: { channelId, principalId: actor.principalId } },
    });
    const activeMembership = membership && membership.status === 'ACTIVE' ? membership : null;
    if (
      channel.type === 'PROJECT_PRIVATE' &&
      permission !== PERMISSIONS.CHANNEL_MANAGE &&
      !activeMembership
    ) {
      return await this.deny(actor, {
        permission,
        reason: 'CHANNEL_MEMBERSHIP_MISSING',
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'channel',
        resourceId: channelId,
        requestId: ctx.requestId,
      });
    }
    return { scope, channel, membership: activeMembership };
  }

  /**
   * Authorizes access to a single message by resolving the owning conversation
   * or channel, including the conversation history rule: a member only sees
   * messages created at or after their current membership `joinedAt`.
   */
  async requireMessageAccess(
    actor: AuthenticatedPrincipal,
    projectId: string,
    messageId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{
    message: Message;
    conversationMembership: ConversationMember | null;
    channel: Channel | null;
    organizationId: string;
  }> {
    const scope = await this.requireProject(actor, projectId, permission, ctx);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, projectId: scope.project.id },
    });
    if (!message) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'message',
        resourceId: messageId,
        permission,
        requestId: ctx.requestId,
      });
    }
    if (message.conversationId) {
      const access = await this.requireConversation(
        actor,
        projectId,
        message.conversationId,
        permission,
        ctx,
        { requireMember: true },
      );
      const membership = access.membership as ConversationMember;
      if (message.createdAt.getTime() < membership.joinedAt.getTime()) {
        return await this.deny(actor, {
          permission,
          reason: 'HISTORY_NOT_VISIBLE',
          organizationId: scope.organization.id,
          projectId: scope.project.id,
          resourceType: 'message',
          resourceId: messageId,
          requestId: ctx.requestId,
        });
      }
      return {
        message,
        conversationMembership: membership,
        channel: null,
        organizationId: scope.organization.id,
      };
    }
    const access = await this.requireChannel(
      actor,
      projectId,
      message.channelId as string,
      permission,
      ctx,
    );
    return {
      message,
      conversationMembership: null,
      channel: access.channel,
      organizationId: scope.organization.id,
    };
  }

  /**
   * Validates that `principalId` is an ACTIVE principal with an ACTIVE
   * membership in the project. Unknown ids are 404; principals that belong to
   * another tenant are indistinguishable from unknown ones (404 + audit);
   * same-tenant non-members or disabled principals yield the business 409.
   */
  async requireActiveProjectMember(
    actor: AuthenticatedPrincipal,
    scope: ProjectScope,
    principalId: string,
    permission: string,
    resourceType: string,
    ctx: RequestContext,
  ): Promise<Principal> {
    const principal = await this.prisma.principal.findUnique({
      where: { id: principalId },
      include: { agentRegistration: true },
    });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    const membership = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId: scope.project.id, principalId } },
    });
    const registrationActive =
      principal.kind !== 'AGENT' || principal.agentRegistration?.status === 'ACTIVE';
    if (
      membership &&
      membership.status === 'ACTIVE' &&
      principal.status === 'ACTIVE' &&
      registrationActive
    ) {
      return principal;
    }
    if (await this.belongsToAnotherOrganization(principalId, scope.organization.id)) {
      return await this.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType,
        resourceId: principalId,
        permission,
        requestId: ctx.requestId,
      });
    }
    throw apiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.CONFLICT,
      'Principal must be an active member of the project',
    );
  }
}
