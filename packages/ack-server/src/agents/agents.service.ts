import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AGENT_ONLINE_WINDOW_MULTIPLIER,
  AUDIT_ACTIONS,
  CapabilityValidationError,
  PERMISSIONS,
  normalizeCapabilityDeclaration,
  selectAgentsForCapability,
  type AgentCapabilityCandidate,
  type CapabilitySelectionRequirement,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { AgentRegistration, AgentRegistrationStatus, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { CredentialService } from '../auth/credential.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toAgentRegistration, type AgentCapability } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { SelectAgentCapabilityDto, UpdateAgentRegistrationDto } from './dto/agent.dto';

export interface AgentCapabilitySelectionResult {
  selected: AgentRegistrationView;
  criteria: CapabilitySelectionRequirement & { requireOnline: boolean };
  eligiblePrincipalIds: string[];
  excluded: { principalId: string; reason: string }[];
  reason: string;
}

export type AgentRegistrationView = ReturnType<typeof toAgentRegistration>;

export interface HeartbeatAck {
  receivedAt: string;
  online: true;
  status: 'ACTIVE';
  lastHeartbeatAt: string;
  onlineWindowSeconds: number;
}

/**
 * Agent Registry (M2-01). Registration metadata, capabilities, version and
 * heartbeat presence live on `agent_registrations` and stay separate from the
 * Principal identity. `status` (ACTIVE / SUSPENDED / REVOKED) is lifecycle;
 * `presence.online` is computed from the latest heartbeat and never stored.
 */
@Injectable()
export class AgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly credentials: CredentialService,
    private readonly audit: AuditService,
  ) {}

  private async requireRegistration(principalId: string): Promise<AgentRegistration> {
    const registration = await this.prisma.agentRegistration.findUnique({
      where: { principalId },
    });
    if (!registration) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Agent registration not found');
    }
    return registration;
  }

  /**
   * Applies a lifecycle transition only when the registration is still in one
   * of the allowed source states. Using a conditional UPDATE prevents a
   * concurrent suspend/resume from overwriting a terminal REVOKED state.
   */
  private async transitionOrConflict(
    tx: Prisma.TransactionClient,
    registrationId: string,
    from: AgentRegistrationStatus[],
    data: Prisma.AgentRegistrationUpdateManyMutationInput,
    conflictMessage: (current: AgentRegistrationStatus | null) => string,
  ): Promise<AgentRegistration> {
    const result = await tx.agentRegistration.updateMany({
      where: { id: registrationId, status: { in: from } },
      data,
    });
    if (result.count !== 1) {
      const current = await tx.agentRegistration.findUnique({ where: { id: registrationId } });
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        conflictMessage(current?.status ?? null),
      );
    }
    return tx.agentRegistration.findUniqueOrThrow({ where: { id: registrationId } });
  }

  async getMe(actor: AuthenticatedPrincipal, ctx: RequestContext): Promise<AgentRegistrationView> {
    await this.policy.requireAgentActor(actor, ctx);
    const registration = await this.requireRegistration(actor.principalId);
    return toAgentRegistration(registration);
  }

  async updateMe(
    actor: AuthenticatedPrincipal,
    dto: UpdateAgentRegistrationDto,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView> {
    await this.policy.requireAgentActor(actor, ctx);
    const registration = await this.requireRegistration(actor.principalId);

    const data: Prisma.AgentRegistrationUpdateInput = {};
    if (dto.runtimeType !== undefined) data.runtimeType = dto.runtimeType;
    if (dto.runtimeVersion !== undefined) data.runtimeVersion = dto.runtimeVersion;
    if (dto.version !== undefined) data.version = dto.version;
    if (dto.heartbeatIntervalSeconds !== undefined) {
      data.heartbeatIntervalSeconds = dto.heartbeatIntervalSeconds;
    }
    if (dto.capabilities !== undefined) {
      const seen = new Set<string>();
      const capabilities: AgentCapability[] = [];
      for (const capability of dto.capabilities) {
        if (seen.has(capability.key)) {
          throw apiError(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            `Duplicate capability key: ${capability.key}`,
          );
        }
        seen.add(capability.key);
        try {
          // Registry stores declarations only; no capability is inferred or granted.
          capabilities.push(normalizeCapabilityDeclaration(capability));
        } catch (error) {
          if (error instanceof CapabilityValidationError) {
            throw apiError(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              'Invalid capability declaration',
              {
                key: capability.key,
                issues: error.issues,
              },
            );
          }
          throw error;
        }
      }
      data.capabilities = capabilities as unknown as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const registrationAfterUpdate =
        Object.keys(data).length === 0
          ? registration
          : await tx.agentRegistration.update({
              where: { id: registration.id },
              data,
            });
      if (Object.keys(data).length > 0) {
        await this.audit.record({
          client: tx,
          organizationId: registration.organizationId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.AGENT_REGISTRATION_UPDATED,
          resourceType: 'agent_registration',
          resourceId: registration.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { fields: Object.keys(data) },
        });
      }
      return registrationAfterUpdate;
    });
    return toAgentRegistration(updated);
  }

  async heartbeat(actor: AuthenticatedPrincipal, ctx: RequestContext): Promise<HeartbeatAck> {
    await this.policy.requireAgentActor(actor, ctx);
    const registration = await this.requireRegistration(actor.principalId);
    const now = new Date();
    await this.prisma.agentRegistration.update({
      where: { id: registration.id },
      data: { lastHeartbeatAt: now },
    });
    return {
      receivedAt: now.toISOString(),
      online: true,
      status: 'ACTIVE',
      lastHeartbeatAt: now.toISOString(),
      onlineWindowSeconds: registration.heartbeatIntervalSeconds * AGENT_ONLINE_WINDOW_MULTIPLIER,
    };
  }

  async listProjectAgents(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.AGENT_READ, ctx);
    const memberships = await this.prisma.projectMembership.findMany({
      where: {
        projectId,
        status: 'ACTIVE',
        principal: { kind: 'AGENT', status: 'ACTIVE' },
      },
      include: { principal: { include: { agentRegistration: true } } },
      orderBy: [{ createdAt: 'asc' }, { principalId: 'asc' }],
    });
    const now = Date.now();
    return memberships
      .map((membership) => membership.principal.agentRegistration)
      .filter((registration): registration is AgentRegistration => registration !== null)
      .map((registration) => toAgentRegistration(registration, now));
  }

  async getProjectAgent(
    actor: AuthenticatedPrincipal,
    projectId: string,
    agentId: string,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.AGENT_READ, ctx);
    const membership = await this.prisma.projectMembership.findFirst({
      where: {
        projectId,
        principalId: agentId,
        status: 'ACTIVE',
        principal: { kind: 'AGENT', status: 'ACTIVE' },
      },
      include: { principal: { include: { agentRegistration: true } } },
    });
    const registration = membership?.principal.agentRegistration ?? null;
    if (!membership || !registration) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'agent_registration',
        resourceId: agentId,
        permission: PERMISSIONS.AGENT_READ,
        requestId: ctx.requestId,
      });
    }
    return toAgentRegistration(registration);
  }

  /**
   * F3 / T-13: human-only, deterministic capability-based Agent selection.
   * RBAC/ACL authorization is performed by PolicyService before selection;
   * declared capabilities never expand permissions and never route semantically.
   */
  async selectAgentForCapability(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: SelectAgentCapabilityDto,
    ctx: RequestContext,
  ): Promise<AgentCapabilitySelectionResult> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.AGENT_READ, ctx);
    if (actor.kind !== 'HUMAN') {
      await this.policy.deny(actor, {
        permission: PERMISSIONS.AGENT_READ,
        reason: 'HUMAN_REQUIRED',
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'agent_registration',
        requestId: ctx.requestId,
      });
    }
    const criteria: CapabilitySelectionRequirement & { requireOnline: boolean } = {
      projectId,
      capabilityKey: dto.capabilityKey,
      ...(dto.capabilityVersion !== undefined ? { capabilityVersion: dto.capabilityVersion } : {}),
      ...(dto.runtimeType !== undefined ? { runtimeType: dto.runtimeType } : {}),
      requireOnline: dto.requireOnline ?? true,
    };
    const views = await this.listProjectAgents(actor, projectId, ctx);
    const candidates: AgentCapabilityCandidate[] = views.map((view) => ({
      principalId: view.principalId,
      projectId,
      status: view.status,
      online: view.presence.online,
      runtimeType: view.runtimeType,
      capabilities: view.capabilities,
    }));
    const { eligible, excluded } = selectAgentsForCapability(candidates, criteria);
    const selected = eligible.find(
      (candidate) => candidate.principalId === dto.selectedPrincipalId,
    );
    if (!selected) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Selected agent is not eligible for the declared capability',
        {
          capabilityKey: dto.capabilityKey,
          selectedPrincipalId: dto.selectedPrincipalId,
          excluded,
        },
      );
    }
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.AGENT_CAPABILITY_SELECTED,
      resourceType: 'agent_registration',
      resourceId: dto.selectedPrincipalId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: {
        capabilityKey: dto.capabilityKey,
        ...(dto.capabilityVersion !== undefined
          ? { capabilityVersion: dto.capabilityVersion }
          : {}),
        ...(dto.runtimeType !== undefined ? { runtimeType: dto.runtimeType } : {}),
        requireOnline: criteria.requireOnline,
        reason: dto.reason,
        eligibleCount: eligible.length,
        excludedReasons: excluded.map((entry) => entry.reason),
      },
    });
    return {
      selected: views.find(
        (view) => view.principalId === selected.principalId,
      ) as AgentRegistrationView,
      criteria,
      eligiblePrincipalIds: eligible.map((candidate) => candidate.principalId),
      excluded,
      reason: dto.reason,
    };
  }

  async suspend(
    actor: AuthenticatedPrincipal,
    agentId: string,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView> {
    const target = await this.policy.authorizeAgentManage(actor, agentId, ctx);
    if (target.registration.status === 'REVOKED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Revoked agent registrations cannot be suspended',
      );
    }
    if (target.registration.status === 'SUSPENDED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Agent registration is already suspended',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const registration = await this.transitionOrConflict(
        tx,
        target.registration.id,
        ['ACTIVE'],
        { status: 'SUSPENDED', suspendedAt: new Date() },
        (current) =>
          current === 'REVOKED'
            ? 'Revoked agent registrations cannot be suspended'
            : current === 'SUSPENDED'
              ? 'Agent registration is already suspended'
              : 'Agent registration state changed; retry the operation',
      );
      await this.credentials.bumpTokenVersion(tx, agentId);
      await this.audit.record({
        client: tx,
        organizationId: target.organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.AGENT_SUSPENDED,
        resourceType: 'agent_registration',
        resourceId: registration.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId: agentId },
      });
      return registration;
    });
    return toAgentRegistration(updated);
  }

  async resume(
    actor: AuthenticatedPrincipal,
    agentId: string,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView> {
    const target = await this.policy.authorizeAgentManage(actor, agentId, ctx);
    if (target.registration.status === 'REVOKED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Revoked agent registrations cannot be resumed',
      );
    }
    if (target.registration.status !== 'SUSPENDED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Agent registration is not suspended',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const registration = await this.transitionOrConflict(
        tx,
        target.registration.id,
        ['SUSPENDED'],
        { status: 'ACTIVE', suspendedAt: null },
        (current) =>
          current === 'REVOKED'
            ? 'Revoked agent registrations cannot be resumed'
            : current === 'ACTIVE'
              ? 'Agent registration is not suspended'
              : 'Agent registration state changed; retry the operation',
      );
      await this.audit.record({
        client: tx,
        organizationId: target.organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.AGENT_RESUMED,
        resourceType: 'agent_registration',
        resourceId: registration.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId: agentId },
      });
      return registration;
    });
    return toAgentRegistration(updated);
  }

  async revoke(
    actor: AuthenticatedPrincipal,
    agentId: string,
    ctx: RequestContext,
  ): Promise<AgentRegistrationView> {
    const target = await this.policy.authorizeAgentManage(actor, agentId, ctx);
    if (target.registration.status === 'REVOKED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Agent registration is already revoked',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const registration = await this.transitionOrConflict(
        tx,
        target.registration.id,
        ['ACTIVE', 'SUSPENDED'],
        { status: 'REVOKED', revokedAt: new Date() },
        (current) =>
          current === 'REVOKED'
            ? 'Agent registration is already revoked'
            : 'Agent registration state changed; retry the operation',
      );
      // Revoke every credential and invalidate outstanding tokens immediately.
      await this.credentials.revokeCredentials(tx, agentId, { reason: 'agent_revoked' });
      await this.credentials.bumpTokenVersion(tx, agentId);
      await this.audit.record({
        client: tx,
        organizationId: target.organizationId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.AGENT_REVOKED,
        resourceType: 'agent_registration',
        resourceId: registration.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId: agentId },
      });
      return registration;
    });
    return toAgentRegistration(updated);
  }
}
