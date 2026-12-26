import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { apiError } from '../common/api-error';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { EMAIL_PATTERN } from '../common/patterns';
import { toPublicPrincipal, type PublicPrincipal } from '../common/serializers';
import { CredentialService } from '../auth/credential.service';
import { assertPasswordPolicy } from '../auth/password-policy';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CreatePrincipalDto } from './dto/principal.dto';

export interface OneTimeCredential {
  credentialId: string;
  secret: string;
}

export interface CreatePrincipalResponse {
  principal: PublicPrincipal;
  credential?: OneTimeCredential;
}

@Injectable()
export class PrincipalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly credentials: CredentialService,
    private readonly audit: AuditService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: CreatePrincipalDto,
    ctx: RequestContext,
  ): Promise<CreatePrincipalResponse> {
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.PRINCIPAL_MANAGE, ctx);
    const displayName = dto.displayName.trim();
    if (displayName.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'displayName is required',
      );
    }

    if (dto.kind === 'HUMAN') {
      return this.createHuman(actor, organizationId, dto, displayName, ctx);
    }
    return this.createAgent(actor, organizationId, dto, displayName, ctx);
  }

  private async createHuman(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: CreatePrincipalDto,
    displayName: string,
    ctx: RequestContext,
  ): Promise<CreatePrincipalResponse> {
    const email = dto.email?.trim().toLowerCase();
    if (!email || !EMAIL_PATTERN.test(email)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'A valid email is required for HUMAN principals',
      );
    }
    if (!dto.password) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'A password is required for HUMAN principals',
      );
    }
    assertPasswordPolicy(dto.password);

    const existing = await this.prisma.principal.findUnique({ where: { email } });
    if (existing) {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Email already registered');
    }

    const principal = await this.prisma.$transaction(async (tx) => {
      const created = await tx.principal.create({
        data: { kind: 'HUMAN', displayName, email },
      });
      await this.credentials.createPasswordCredential(tx, created.id, dto.password ?? '');
      await tx.organizationMembership.create({
        data: {
          organizationId,
          principalId: created.id,
          roleKey: SYSTEM_ROLES.ORG_MEMBER,
        },
      });
      await this.audit.record({
        client: tx,
        organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.PRINCIPAL_CREATED,
        resourceType: 'principal',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { kind: 'HUMAN' },
      });
      return created;
    });
    return { principal: toPublicPrincipal(principal) };
  }

  private async createAgent(
    actor: AuthenticatedPrincipal,
    organizationId: string,
    dto: CreatePrincipalDto,
    displayName: string,
    ctx: RequestContext,
  ): Promise<CreatePrincipalResponse> {
    const agentName = (dto.agentName ?? displayName).trim();
    if (agentName.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'agentName is required for AGENT principals',
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.principal.create({
        data: { kind: 'AGENT', displayName },
      });
      await tx.agentRegistration.create({
        data: {
          principalId: created.id,
          organizationId,
          name: agentName,
          ...(dto.runtimeType !== undefined ? { runtimeType: dto.runtimeType } : {}),
          ...(dto.version !== undefined ? { version: dto.version } : {}),
        },
      });
      const credential = await this.credentials.issueAgentSecret(tx, created.id);
      await tx.organizationMembership.create({
        data: {
          organizationId,
          principalId: created.id,
          roleKey: SYSTEM_ROLES.ORG_MEMBER,
        },
      });
      await this.audit.record({
        client: tx,
        organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.PRINCIPAL_CREATED,
        resourceType: 'principal',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { kind: 'AGENT', agentName },
      });
      return { principal: created, credential };
    });

    return {
      principal: toPublicPrincipal(result.principal),
      credential: result.credential,
    };
  }

  async getMe(actor: AuthenticatedPrincipal): Promise<PublicPrincipal> {
    const principal = await this.prisma.principal.findUnique({
      where: { id: actor.principalId },
    });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    return toPublicPrincipal(principal);
  }

  async get(
    actor: AuthenticatedPrincipal,
    principalId: string,
    ctx: RequestContext,
  ): Promise<PublicPrincipal> {
    await this.policy.authorizePrincipalRead(actor, principalId, ctx);
    const principal = await this.prisma.principal.findUnique({ where: { id: principalId } });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    return toPublicPrincipal(principal);
  }

  /**
   * Finds an organization where the actor holds `ack.principal.manage` and the
   * target principal has an active membership. Agents are always rejected.
   */
  private async requireSharedAdminOrganization(
    actor: AuthenticatedPrincipal,
    target: { id: string; organizationMemberships: { organizationId: string; status: string }[] },
    ctx: RequestContext,
  ): Promise<string> {
    const targetActiveOrgs = new Set(
      target.organizationMemberships
        .filter((membership) => membership.status === 'ACTIVE')
        .map((membership) => membership.organizationId),
    );
    const actorMemberships = await this.prisma.organizationMembership.findMany({
      where: { principalId: actor.principalId, status: 'ACTIVE' },
      include: { organization: true },
    });
    const sharedMemberships = actorMemberships.filter(
      (membership) =>
        membership.organization.status === 'ACTIVE' &&
        targetActiveOrgs.has(membership.organizationId),
    );
    if (sharedMemberships.length === 0) {
      const actorOrgId =
        actorMemberships.find((membership) => membership.organization.status === 'ACTIVE')
          ?.organizationId ?? null;
      return await this.policy.deny(actor, {
        permission: PERMISSIONS.PRINCIPAL_MANAGE,
        reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
        organizationId: actorOrgId,
        resourceType: 'principal',
        resourceId: target.id,
        requestId: ctx.requestId,
      });
    }
    if (actor.kind === 'AGENT') {
      return await this.policy.deny(actor, {
        permission: PERMISSIONS.PRINCIPAL_MANAGE,
        reason: 'HUMAN_REQUIRED',
        organizationId: sharedMemberships[0]?.organizationId ?? null,
        resourceType: 'principal',
        resourceId: target.id,
        requestId: ctx.requestId,
      });
    }
    for (const membership of sharedMemberships) {
      if (await this.policy.roleHasPermission(membership.roleKey, PERMISSIONS.PRINCIPAL_MANAGE)) {
        return membership.organizationId;
      }
    }
    return await this.policy.deny(actor, {
      permission: PERMISSIONS.PRINCIPAL_MANAGE,
      reason: 'ROLE_PERMISSION_MISSING',
      organizationId: sharedMemberships[0]?.organizationId ?? null,
      resourceType: 'principal',
      resourceId: target.id,
      requestId: ctx.requestId,
    });
  }

  private async findTarget(principalId: string) {
    const target = await this.prisma.principal.findUnique({
      where: { id: principalId },
      include: { organizationMemberships: true },
    });
    if (!target) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    return target;
  }

  async rotateAgentCredential(
    actor: AuthenticatedPrincipal,
    principalId: string,
    ctx: RequestContext,
  ): Promise<OneTimeCredential> {
    const target = await this.findTarget(principalId);
    const organizationId = await this.requireSharedAdminOrganization(actor, target, ctx);
    if (target.kind !== 'AGENT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Credential rotation is only supported for AGENT principals',
      );
    }
    if (target.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Principal is disabled');
    }
    const registration = await this.prisma.agentRegistration.findUnique({
      where: { principalId },
    });
    if (!registration || registration.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Agent registration is not active');
    }

    const credential = await this.prisma.$transaction(async (tx) => {
      await this.credentials.revokeCredentials(tx, principalId, {
        types: ['AGENT_SECRET'],
        reason: 'rotated',
      });
      await this.credentials.bumpTokenVersion(tx, principalId);
      const issued = await this.credentials.issueAgentSecret(tx, principalId);
      await this.audit.record({
        client: tx,
        organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.AGENT_CREDENTIAL_ROTATED,
        resourceType: 'principal',
        resourceId: principalId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
      });
      return issued;
    });
    return credential;
  }

  async disable(
    actor: AuthenticatedPrincipal,
    principalId: string,
    ctx: RequestContext,
  ): Promise<PublicPrincipal> {
    if (actor.principalId === principalId) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'A principal cannot disable itself',
      );
    }
    const target = await this.findTarget(principalId);
    const organizationId = await this.requireSharedAdminOrganization(actor, target, ctx);

    // Protect each organization and active project from losing its last
    // effective (active, non-disabled) administrator.
    const adminMemberships = target.organizationMemberships.filter(
      (membership) =>
        membership.status === 'ACTIVE' && membership.roleKey === SYSTEM_ROLES.ORG_ADMIN,
    );
    for (const membership of adminMemberships) {
      const adminCount = await this.prisma.organizationMembership.count({
        where: {
          organizationId: membership.organizationId,
          roleKey: SYSTEM_ROLES.ORG_ADMIN,
          status: 'ACTIVE',
          principal: { status: 'ACTIVE' },
        },
      });
      if (adminCount <= 1) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Cannot disable the last active organization admin',
        );
      }
    }
    const projectAdminMemberships = await this.prisma.projectMembership.findMany({
      where: {
        principalId,
        status: 'ACTIVE',
        roleKey: SYSTEM_ROLES.PROJECT_ADMIN,
        project: { status: 'ACTIVE' },
      },
      select: { projectId: true },
    });
    for (const membership of projectAdminMemberships) {
      const adminCount = await this.prisma.projectMembership.count({
        where: {
          projectId: membership.projectId,
          roleKey: SYSTEM_ROLES.PROJECT_ADMIN,
          status: 'ACTIVE',
          principal: { status: 'ACTIVE' },
        },
      });
      if (adminCount <= 1) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Cannot disable the last active project admin',
        );
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const principal = await tx.principal.update({
        where: { id: principalId },
        data: { status: 'DISABLED', disabledAt: new Date() },
      });
      await this.credentials.revokeCredentials(tx, principalId, { reason: 'principal_disabled' });
      await this.credentials.bumpTokenVersion(tx, principalId);
      if (principal.kind === 'AGENT') {
        await tx.agentRegistration.updateMany({
          where: { principalId },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
      }
      // A disabled principal must not keep dormant memberships, team seats or
      // ACL grants around; revoke them atomically with the identity.
      await tx.organizationMembership.updateMany({
        where: { principalId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.projectMembership.updateMany({
        where: { principalId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.teamMembership.deleteMany({ where: { principalId } });
      await tx.resourceAcl.deleteMany({ where: { principalId } });
      await this.audit.record({
        client: tx,
        organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.PRINCIPAL_DISABLED,
        resourceType: 'principal',
        resourceId: principalId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { kind: principal.kind },
      });
      return principal;
    });
    return toPublicPrincipal(updated);
  }
}
