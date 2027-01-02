import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Principal } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { SLUG_PATTERN } from '../common/patterns';
import { toProject, toProjectMember } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AddProjectMemberDto,
  CreateProjectDto,
  UpdateProjectDto,
  UpdateProjectMemberDto,
} from './dto/project.dto';

export type ProjectView = ReturnType<typeof toProject>;
export type ProjectMemberView = ReturnType<typeof toProjectMember>;

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: CreateProjectDto,
    ctx: RequestContext,
  ): Promise<ProjectView> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.PROJECT_CREATE, ctx);
    const slug = dto.slug.trim().toLowerCase();
    const name = dto.name.trim();
    if (!SLUG_PATTERN.test(slug)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid project slug');
    }
    if (name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name is required');
    }
    const existing = await this.prisma.project.findUnique({
      where: { organizationId_slug: { organizationId, slug } },
    });
    if (existing) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'A project with this slug already exists in the organization',
      );
    }
    const project = await this.prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          organizationId,
          slug,
          name,
          description: dto.description ?? null,
        },
      });
      await tx.projectMembership.create({
        data: {
          projectId: created.id,
          principalId: actor.principalId,
          roleKey: SYSTEM_ROLES.PROJECT_ADMIN,
        },
      });
      await this.audit.record({
        client: tx,
        organizationId,
        projectId: created.id,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.PROJECT_CREATED,
        resourceType: 'project',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { slug },
      });
      return created;
    });
    return toProject(project);
  }

  async listByOrganization(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
  ): Promise<ProjectView[]> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.ORG_READ, ctx);
    const projects = await this.prisma.project.findMany({
      where: {
        organizationId,
        memberships: { some: { principalId: actor.principalId, status: 'ACTIVE' } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return projects.map(toProject);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<ProjectView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.PROJECT_READ,
      ctx,
      {
        resource: { type: 'project', id: projectId },
      },
    );
    return toProject(scope.project);
  }

  async update(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: UpdateProjectDto,
    ctx: RequestContext,
  ): Promise<ProjectView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.PROJECT_UPDATE,
      ctx,
      { resource: { type: 'project', id: projectId } },
    );
    if (dto.name === undefined && dto.description === undefined) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'No updatable fields provided',
      );
    }
    const name = dto.name === undefined ? undefined : dto.name.trim();
    if (name !== undefined && name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name cannot be empty');
    }
    const updated = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.PROJECT_UPDATED,
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return toProject(updated);
  }

  async disable(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<ProjectView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.PROJECT_DISABLE,
      ctx,
    );
    const updated = await this.prisma.project.update({
      where: { id: projectId },
      data: { status: 'DISABLED', disabledAt: new Date() },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.PROJECT_DISABLED,
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return toProject(updated);
  }

  async listMembers(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<ProjectMemberView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.MEMBERSHIP_READ, ctx);
    const memberships = await this.prisma.projectMembership.findMany({
      where: { projectId },
      include: { principal: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map(toProjectMember);
  }

  async addMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: AddProjectMemberDto,
    ctx: RequestContext,
  ): Promise<ProjectMemberView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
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
    const orgMembership = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_principalId: {
          organizationId: scope.organization.id,
          principalId: dto.principalId,
        },
      },
    });
    if (!orgMembership || orgMembership.status !== 'ACTIVE') {
      if (await this.policy.belongsToAnotherOrganization(dto.principalId, scope.organization.id)) {
        return await this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId,
          resourceType: 'principal',
          resourceId: dto.principalId,
          permission: PERMISSIONS.MEMBERSHIP_MANAGE,
          requestId: ctx.requestId,
        });
      }
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal must be an active member of the organization',
      );
    }
    const existing = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId, principalId: dto.principalId } },
    });
    if (existing && existing.status === 'ACTIVE') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal is already an active project member',
      );
    }
    const membership = await this.prisma.projectMembership.upsert({
      where: { projectId_principalId: { projectId, principalId: dto.principalId } },
      create: { projectId, principalId: dto.principalId, roleKey: dto.roleKey },
      update: { roleKey: dto.roleKey, status: 'ACTIVE', revokedAt: null },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.PROJECT_MEMBERSHIP_GRANTED,
      resourceType: 'principal',
      resourceId: dto.principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { roleKey: dto.roleKey },
    });
    return toProjectMember({ ...membership, principal });
  }

  private async guardLastProjectAdmin(projectId: string): Promise<void> {
    const adminCount = await this.prisma.projectMembership.count({
      where: {
        projectId,
        roleKey: SYSTEM_ROLES.PROJECT_ADMIN,
        status: 'ACTIVE',
        // A disabled principal cannot administer the project; do not let such
        // a stale membership satisfy the last-admin guard.
        principal: { status: 'ACTIVE' },
      },
    });
    if (adminCount <= 1) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Cannot remove or demote the last active project admin',
      );
    }
  }

  async updateMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    principalId: string,
    dto: UpdateProjectMemberDto,
    ctx: RequestContext,
  ): Promise<ProjectMemberView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      ctx,
    );
    const membership = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId, principalId } },
      include: { principal: true },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Project member not found');
    }
    if (membership.roleKey !== dto.roleKey) {
      if (membership.roleKey === SYSTEM_ROLES.PROJECT_ADMIN) {
        await this.guardLastProjectAdmin(projectId);
      }
    }
    const updated = await this.prisma.projectMembership.update({
      where: { id: membership.id },
      data: { roleKey: dto.roleKey },
      include: { principal: true },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.PROJECT_MEMBERSHIP_UPDATED,
      resourceType: 'principal',
      resourceId: principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { previousRoleKey: membership.roleKey, roleKey: dto.roleKey },
    });
    return toProjectMember(updated);
  }

  async removeMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    principalId: string,
    ctx: RequestContext,
  ): Promise<ProjectMemberView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.MEMBERSHIP_MANAGE,
      ctx,
    );
    const membership = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId, principalId } },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Project member not found');
    }
    if (membership.roleKey === SYSTEM_ROLES.PROJECT_ADMIN) {
      await this.guardLastProjectAdmin(projectId);
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.projectMembership.update({
        where: { id: membership.id },
        data: { status: 'REVOKED', revokedAt: new Date() },
        include: { principal: true },
      });
      await tx.teamMembership.deleteMany({ where: { projectId, principalId } });
      // Revoke project-scoped resource grants so a later re-addition does not
      // resurrect ACL entries the admin never intended to restore.
      await tx.resourceAcl.deleteMany({ where: { projectId, principalId } });
      return revoked;
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.PROJECT_MEMBERSHIP_REVOKED,
      resourceType: 'principal',
      resourceId: principalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return toProjectMember(updated);
  }
}

export type { Principal };
