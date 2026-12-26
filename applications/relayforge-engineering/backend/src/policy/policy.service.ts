import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ACL_CONTROLLABLE_PERMISSIONS,
  AUDIT_ACTIONS,
  HUMAN_ONLY_PERMISSIONS,
  type AuthorizationDenyReason,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type {
  Organization,
  OrganizationMembership,
  Project,
  ProjectMembership,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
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

const HUMAN_ONLY = new Set<string>(HUMAN_ONLY_PERMISSIONS);
const ACL_CONTROLLABLE = new Set<string>(ACL_CONTROLLABLE_PERMISSIONS);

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

  async roleHasPermission(roleKey: string, permission: string): Promise<boolean> {
    const map = await this.loadRolePermissions();
    return map.get(roleKey)?.has(permission) ?? false;
  }

  /** Records an authorization denial and throws the corresponding HTTP error. */
  async deny(actor: AuthenticatedPrincipal, input: DenyInput): Promise<never> {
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
    return actor.kind === 'AGENT' && HUMAN_ONLY.has(permission);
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
    return ACL_CONTROLLABLE.has(permission);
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
}
