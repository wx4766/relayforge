import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { UUID_PATTERN } from '../common/patterns';
import { toAclEntry } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ListAclQueryDto, UpsertAclDto } from './dto/acl.dto';

export type AclEntryView = ReturnType<typeof toAclEntry>;

@Injectable()
export class AclService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListAclQueryDto,
    ctx: RequestContext,
  ): Promise<AclEntryView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.ACL_MANAGE, ctx);
    const entries = await this.prisma.resourceAcl.findMany({
      where: {
        projectId,
        ...(query.resourceType ? { resourceType: query.resourceType } : {}),
        ...(query.resourceId ? { resourceId: query.resourceId } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });
    return entries.map(toAclEntry);
  }

  private async assertResourceBelongsToProject(
    actor: AuthenticatedPrincipal,
    scope: { organization: { id: string }; project: { id: string } },
    dto: UpsertAclDto,
    ctx: RequestContext,
  ): Promise<void> {
    if (dto.resourceType === 'project') {
      if (dto.resourceId === scope.project.id) return;
    } else if (dto.resourceType === 'team') {
      if (UUID_PATTERN.test(dto.resourceId)) {
        const team = await this.prisma.team.findFirst({
          where: { id: dto.resourceId, projectId: scope.project.id },
          select: { id: true },
        });
        if (team) return;
      }
    } else if (dto.resourceType === 'artifact') {
      if (UUID_PATTERN.test(dto.resourceId)) {
        const artifact = await this.prisma.artifact.findFirst({
          where: { id: dto.resourceId, projectId: scope.project.id, status: { not: 'DELETED' } },
          select: { id: true },
        });
        if (artifact) return;
      }
    }
    await this.policy.recordOutOfScope(actor, {
      organizationId: scope.organization.id,
      projectId: scope.project.id,
      resourceType: dto.resourceType,
      resourceId: dto.resourceId,
      permission: PERMISSIONS.ACL_MANAGE,
      requestId: ctx.requestId,
    });
    throw apiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'Resource does not belong to the requested project',
    );
  }

  async upsert(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: UpsertAclDto,
    ctx: RequestContext,
  ): Promise<AclEntryView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.ACL_MANAGE, ctx);
    await this.assertResourceBelongsToProject(actor, scope, dto, ctx);

    const principal = await this.prisma.principal.findUnique({
      where: { id: dto.principalId },
    });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    if (principal.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Principal is disabled');
    }
    const membership = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId, principalId: dto.principalId } },
    });
    if (!membership || membership.status !== 'ACTIVE') {
      if (await this.policy.belongsToAnotherOrganization(dto.principalId, scope.organization.id)) {
        return await this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId,
          resourceType: 'principal',
          resourceId: dto.principalId,
          permission: PERMISSIONS.ACL_MANAGE,
          requestId: ctx.requestId,
        });
      }
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal must be an active member of the project',
      );
    }

    // Atomic upsert on the natural key so concurrent identical grants cannot
    // race into a unique-constraint conflict.
    const entry = await this.prisma.resourceAcl.upsert({
      where: {
        projectId_resourceType_resourceId_principalId_permissionKey: {
          projectId,
          resourceType: dto.resourceType,
          resourceId: dto.resourceId,
          principalId: dto.principalId,
          permissionKey: dto.permission,
        },
      },
      create: {
        projectId,
        resourceType: dto.resourceType,
        resourceId: dto.resourceId,
        principalId: dto.principalId,
        permissionKey: dto.permission,
        effect: dto.effect,
        createdByPrincipalId: actor.principalId,
      },
      update: { effect: dto.effect },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ACL_ENTRY_UPSERTED,
      resourceType: dto.resourceType,
      resourceId: dto.resourceId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: {
        entryId: entry.id,
        principalId: dto.principalId,
        permission: dto.permission,
        effect: dto.effect,
      },
    });
    return toAclEntry(entry);
  }

  async remove(
    actor: AuthenticatedPrincipal,
    projectId: string,
    aclId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.ACL_MANAGE, ctx);
    const entry = await this.prisma.resourceAcl.findUnique({ where: { id: aclId } });
    if (!entry || entry.projectId !== projectId) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'acl_entry',
        resourceId: aclId,
        permission: PERMISSIONS.ACL_MANAGE,
        requestId: ctx.requestId,
      });
    }
    await this.prisma.resourceAcl.delete({ where: { id: entry.id } });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ACL_ENTRY_DELETED,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: {
        entryId: entry.id,
        principalId: entry.principalId,
        permission: entry.permissionKey,
      },
    });
  }
}
