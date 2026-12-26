import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Organization, OrganizationMembership, Principal } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { SLUG_PATTERN } from '../common/patterns';
import {
  toOrganizationMember,
  toPublicPrincipal,
  type PublicPrincipal,
} from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AddOrganizationMemberDto,
  CreateOrganizationDto,
  UpdateOrganizationDto,
  UpdateOrganizationMemberDto,
} from './dto/organization.dto';

export type OrganizationMemberView = ReturnType<typeof toOrganizationMember>;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  private serializeMember(
    membership: OrganizationMembership,
    principal: Principal,
  ): OrganizationMemberView {
    return toOrganizationMember({ ...membership, principal });
  }

  async create(
    actor: AuthenticatedPrincipal,
    dto: CreateOrganizationDto,
    ctx: RequestContext,
  ): Promise<Organization> {
    if (actor.kind !== 'HUMAN') {
      await this.policy.deny(actor, {
        permission: PERMISSIONS.ORG_CREATE,
        reason: 'HUMAN_REQUIRED',
        requestId: ctx.requestId,
      });
    }
    const slug = dto.slug.trim().toLowerCase();
    const name = dto.name.trim();
    if (!SLUG_PATTERN.test(slug)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Invalid organization slug',
      );
    }
    if (name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name is required');
    }
    const existing = await this.prisma.organization.findUnique({ where: { slug } });
    if (existing) {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Organization slug already exists');
    }
    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.create({ data: { slug, name } });
      await tx.organizationMembership.create({
        data: {
          organizationId: organization.id,
          principalId: actor.principalId,
          roleKey: SYSTEM_ROLES.ORG_ADMIN,
        },
      });
      await this.audit.record({
        client: tx,
        organizationId: organization.id,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.ORGANIZATION_CREATED,
        resourceType: 'organization',
        resourceId: organization.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { slug },
      });
      return organization;
    });
  }

  async listMine(actor: AuthenticatedPrincipal): Promise<Organization[]> {
    const memberships = await this.prisma.organizationMembership.findMany({
      where: {
        principalId: actor.principalId,
        status: 'ACTIVE',
        organization: { status: 'ACTIVE' },
      },
      include: { organization: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((membership) => membership.organization);
  }

  async get(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
  ): Promise<Organization> {
    const scope = await this.policy.requireOrganization(
      actor,
      organizationId,
      PERMISSIONS.ORG_READ,
      ctx,
    );
    return scope.organization;
  }

  async update(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: UpdateOrganizationDto,
    ctx: RequestContext,
  ): Promise<Organization> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.ORG_UPDATE, ctx);
    if (dto.name === undefined) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'No updatable fields provided',
      );
    }
    const name = dto.name.trim();
    if (name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name cannot be empty');
    }
    const updated = await this.prisma.organization.update({
      where: { id: organizationId },
      data: { name },
    });
    await this.audit.record({
      organizationId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ORGANIZATION_UPDATED,
      resourceType: 'organization',
      resourceId: organizationId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return updated;
  }

  async disable(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
  ): Promise<Organization> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.ORG_DISABLE, ctx);
    const updated = await this.prisma.organization.update({
      where: { id: organizationId },
      data: { status: 'DISABLED', disabledAt: new Date() },
    });
    await this.audit.record({
      organizationId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ORGANIZATION_DISABLED,
      resourceType: 'organization',
      resourceId: organizationId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return updated;
  }

  async listMembers(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
  ): Promise<OrganizationMemberView[]> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.MEMBERSHIP_READ, ctx);
    const memberships = await this.prisma.organizationMembership.findMany({
      where: { organizationId },
      include: { principal: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((membership) => this.serializeMember(membership, membership.principal));
  }

  async listPrincipals(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
  ): Promise<PublicPrincipal[]> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.PRINCIPAL_READ, ctx);
    const memberships = await this.prisma.organizationMembership.findMany({
      where: { organizationId, status: 'ACTIVE', principal: { status: 'ACTIVE' } },
      include: { principal: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((membership) => toPublicPrincipal(membership.principal));
  }

  async addMember(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: AddOrganizationMemberDto,
    ctx: RequestContext,
  ): Promise<OrganizationMemberView> {
    await this.policy.requireOrganization(
      actor,
      organizationId,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      ctx,
    );
    const principal = await this.prisma.principal.findUnique({
      where: { id: dto.principalId },
    });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    if (principal.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Principal is disabled');
    }
    const existing = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_principalId: {
          organizationId,
          principalId: dto.principalId,
        },
      },
    });
    if (existing && existing.status === 'ACTIVE') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal is already an active organization member',
      );
    }
    if (await this.policy.belongsToAnotherOrganization(dto.principalId, organizationId)) {
      return await this.policy.resourceNotFound(actor, {
        organizationId,
        resourceType: 'principal',
        resourceId: dto.principalId,
        permission: PERMISSIONS.MEMBERSHIP_MANAGE,
        requestId: ctx.requestId,
      });
    }
    const membership = await this.prisma.organizationMembership.upsert({
      where: {
        organizationId_principalId: {
          organizationId,
          principalId: dto.principalId,
        },
      },
      create: {
        organizationId,
        principalId: dto.principalId,
        roleKey: dto.roleKey,
      },
      update: { roleKey: dto.roleKey, status: 'ACTIVE', revokedAt: null },
    });
    await this.audit.record({
      organizationId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ORGANIZATION_MEMBERSHIP_GRANTED,
      resourceType: 'principal',
      resourceId: dto.principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { roleKey: dto.roleKey },
    });
    return this.serializeMember(membership, principal);
  }

  private async guardLastAdmin(organizationId: string, targetRoleKey: string): Promise<void> {
    if (targetRoleKey !== SYSTEM_ROLES.ORG_ADMIN) return;
    const adminCount = await this.prisma.organizationMembership.count({
      where: {
        organizationId,
        roleKey: SYSTEM_ROLES.ORG_ADMIN,
        status: 'ACTIVE',
        // Disabled principals cannot exercise admin rights, so they must not
        // count towards keeping the organization administrable.
        principal: { status: 'ACTIVE' },
      },
    });
    if (adminCount <= 1) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Cannot remove or demote the last active organization admin',
      );
    }
  }

  async updateMember(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    principalId: string,
    dto: UpdateOrganizationMemberDto,
    ctx: RequestContext,
  ): Promise<OrganizationMemberView> {
    await this.policy.requireOrganization(
      actor,
      organizationId,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      ctx,
    );
    const membership = await this.prisma.organizationMembership.findUnique({
      where: { organizationId_principalId: { organizationId, principalId } },
      include: { principal: true },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Organization member not found');
    }
    if (membership.roleKey !== dto.roleKey) {
      await this.guardLastAdmin(organizationId, membership.roleKey);
    }
    const updated = await this.prisma.organizationMembership.update({
      where: { id: membership.id },
      data: { roleKey: dto.roleKey },
      include: { principal: true },
    });
    await this.audit.record({
      organizationId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ORGANIZATION_MEMBERSHIP_UPDATED,
      resourceType: 'principal',
      resourceId: principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { previousRoleKey: membership.roleKey, roleKey: dto.roleKey },
    });
    return this.serializeMember(updated, updated.principal);
  }

  async removeMember(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    principalId: string,
    ctx: RequestContext,
  ): Promise<OrganizationMemberView> {
    await this.policy.requireOrganization(
      actor,
      organizationId,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      ctx,
    );
    const membership = await this.prisma.organizationMembership.findUnique({
      where: { organizationId_principalId: { organizationId, principalId } },
      include: { principal: true },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Organization member not found');
    }
    await this.guardLastAdmin(organizationId, membership.roleKey);
    // Revoking the organization membership must also revoke every project-scoped
    // grant derived from it, otherwise re-adding the principal later would
    // silently resurrect old project memberships, team seats and ACL entries.
    const { updated, revokedProjectMemberships } = await this.prisma.$transaction(async (tx) => {
      const revokedMembership = await tx.organizationMembership.update({
        where: { id: membership.id },
        data: { status: 'REVOKED', revokedAt: new Date() },
        include: { principal: true },
      });
      const projects = await tx.project.findMany({
        where: { organizationId },
        select: { id: true },
      });
      const projectIds = projects.map((project) => project.id);
      let revokedCount = 0;
      if (projectIds.length > 0) {
        const revokedProjects = await tx.projectMembership.updateMany({
          where: { principalId, status: 'ACTIVE', projectId: { in: projectIds } },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
        revokedCount = revokedProjects.count;
        await tx.teamMembership.deleteMany({
          where: { principalId, projectId: { in: projectIds } },
        });
        await tx.resourceAcl.deleteMany({
          where: { principalId, projectId: { in: projectIds } },
        });
      }
      return { updated: revokedMembership, revokedProjectMemberships: revokedCount };
    });
    await this.audit.record({
      organizationId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ORGANIZATION_MEMBERSHIP_REVOKED,
      resourceType: 'principal',
      resourceId: principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { revokedProjectMemberships },
    });
    return this.serializeMember(updated, updated.principal);
  }
}
