import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Decision } from '@prisma/client';
import {
  AUDIT_ACTIONS,
  DECISION_TYPES,
  MAX_DECISION_PAYLOAD_BYTES,
  OUTBOX_DEFAULTS,
  PERMISSIONS,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import {
  DecisionPolicyRegistry,
  DecisionPolicyStaleError,
  type DecisionPolicyStaleErrorOptions,
} from '../common/decision-policy';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toDecision } from '../common/serializers';
import { recordDecisionResolution } from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateDecisionDto,
  ListDecisionsQueryDto,
  ResolveDecisionDto,
} from './dto/decision.dto';
import { assertIdentifierName, assertJsonBudget } from './validation';

export type DecisionView = ReturnType<typeof toDecision>;
type DecisionOutcome = 'APPROVED' | 'REJECTED';

/**
 * Internal signal: the row-locked decision has expired. The resolution
 * transaction rolls back first, then the decision is expired in its own
 * transaction and the caller receives 409.
 */
class DecisionExpiredDuringResolution extends Error {
  constructor() {
    super('Decision has expired');
    this.name = 'DecisionExpiredDuringResolution';
  }
}

/**
 * First-class Decision runtime (M4-04 / 02 §10 / 05 §8).
 *
 * Decisions bind a concrete resource type/id and action. Approval and rejection
 * require the human-only `ack.decision.decide` permission; requesters (human or
 * agent) cannot approve their own decisions. Resolving or expiring a decision
 * drives a linked workflow instance out of WAITING_DECISION.
 */
@Injectable()
export class DecisionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly decisionPolicies: DecisionPolicyRegistry,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateDecisionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<DecisionView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.DECISION_REQUEST,
      ctx,
    );
    const decisionType = assertIdentifierName(
      dto.decisionType ?? DECISION_TYPES.GENERIC,
      'decisionType',
    );
    const resourceType = assertIdentifierName(dto.resourceType, 'resourceType');
    const action = assertIdentifierName(dto.action, 'action');
    const resourceId = dto.resourceId.trim();
    if (resourceId.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'resourceId must not be blank',
      );
    }
    assertJsonBudget(dto.payload, MAX_DECISION_PAYLOAD_BYTES, 'payload');
    if (dto.workItemId) {
      const workItem = await this.prisma.workItem.findFirst({
        where: { id: dto.workItemId, projectId: scope.project.id },
        select: { id: true },
      });
      if (!workItem) {
        return await this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId,
          resourceType: 'work_item',
          resourceId: dto.workItemId,
          permission: PERMISSIONS.DECISION_REQUEST,
          requestId: ctx.requestId,
        });
      }
    }
    const now = new Date();
    const expiresAt = dto.expiresInSeconds
      ? new Date(now.getTime() + dto.expiresInSeconds * 1000)
      : null;
    return withSpan(
      'decision.create',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.decision_type': decisionType,
          'relayforge.resource_type': resourceType,
          'relayforge.resource_id': resourceId,
          ...(dto.workItemId ? { 'relayforge.work_item_id': dto.workItemId } : {}),
        },
      },
      async (span) => {
        const view = await this.idempotency.execute<DecisionView>({
          actor,
          scope: 'POST /projects/:projectId/decisions',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, dto }),
          responseStatus: 201,
          handler: async (tx) => {
            const created = await tx.decision.create({
              data: {
                projectId,
                workItemId: dto.workItemId ?? null,
                decisionType,
                title: dto.title ?? null,
                resourceType,
                resourceId,
                action,
                requestedByPrincipalId: actor.principalId,
                reason: dto.reason ?? null,
                ...(dto.payload ? { payload: dto.payload as Prisma.InputJsonValue } : {}),
                expiresAt,
              },
            });
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.DECISION_REQUESTED,
              resourceType: 'decision',
              resourceId: created.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: {
                decisionType,
                resourceType,
                resourceId,
                action,
                workItemId: dto.workItemId ?? null,
                expiresAt: expiresAt?.toISOString() ?? null,
              },
            });
            const view = toDecision(created);
            return { result: view, response: view };
          },
        });
        span.setAttribute('relayforge.decision_id', view.id);
        span.setAttribute('relayforge.outcome', view.status);
        return view;
      },
    );
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListDecisionsQueryDto,
    ctx: RequestContext,
  ): Promise<DecisionView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.DECISION_READ, ctx);
    const where: Prisma.DecisionWhereInput = {
      projectId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.workItemId ? { workItemId: query.workItemId } : {}),
      ...(query.workflowInstanceId ? { workflowInstanceId: query.workflowInstanceId } : {}),
      ...(query.resourceType ? { resourceType: query.resourceType } : {}),
      ...(query.resourceId ? { resourceId: query.resourceId } : {}),
    };
    const rows = await this.prisma.decision.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toDecision);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    decisionId: string,
    ctx: RequestContext,
  ): Promise<DecisionView> {
    const { decision } = await this.policy.requireDecision(
      actor,
      projectId,
      decisionId,
      PERMISSIONS.DECISION_READ,
      ctx,
    );
    if (
      decision.status === 'PENDING' &&
      decision.expiresAt &&
      decision.expiresAt.getTime() <= Date.now()
    ) {
      await this.expireDecisionById(decision.id);
      const fresh = await this.prisma.decision.findUniqueOrThrow({ where: { id: decision.id } });
      return toDecision(fresh);
    }
    return toDecision(decision);
  }

  private async resolveDecision(
    actor: AuthenticatedPrincipal,
    projectId: string,
    decisionId: string,
    outcome: DecisionOutcome,
    dto: ResolveDecisionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<DecisionView> {
    const { scope, decision } = await this.policy.requireDecision(
      actor,
      projectId,
      decisionId,
      PERMISSIONS.DECISION_DECIDE,
      ctx,
    );
    return withSpan(
      'decision.resolve',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.decision_id': decisionId,
          'relayforge.decision_type': decision.decisionType,
          'relayforge.decision_outcome': outcome,
          'relayforge.resource_type': decision.resourceType,
          'relayforge.resource_id': decision.resourceId,
        },
      },
      async (span) => {
        let view: DecisionView;
        try {
          view = await this.idempotency.execute<DecisionView>({
            actor,
            scope: `POST /projects/:projectId/decisions/:decisionId/${outcome === 'APPROVED' ? 'approve' : 'reject'}`,
            key: this.idempotency.normalizeKey(rawKey),
            requestHash: this.idempotency.hashRequest({ projectId, decisionId, outcome, dto }),
            responseStatus: 200,
            handler: async (tx) => {
              // Lock the decision row and re-read it under the lock: state
              // checks, the domain policy evaluation and the resolution write
              // must observe one consistent state (RF-017 #1).
              await tx.$queryRaw`SELECT "id" FROM "decisions" WHERE "id" = ${decision.id}::uuid FOR UPDATE`;
              const locked = await tx.decision.findUniqueOrThrow({
                where: { id: decision.id },
              });
              if (locked.status !== 'PENDING') {
                throw apiError(
                  HttpStatus.CONFLICT,
                  ERROR_CODES.CONFLICT,
                  'Decision has already been resolved',
                );
              }
              if (locked.expiresAt && locked.expiresAt.getTime() <= Date.now()) {
                // Expire after this transaction rolls back: holding the row lock
                // here would block the separate expiry transaction.
                throw new DecisionExpiredDuringResolution();
              }
              if (locked.requestedByPrincipalId === actor.principalId) {
                return await this.policy.deny(actor, {
                  permission: PERMISSIONS.DECISION_DECIDE,
                  reason: 'SELF_APPROVAL_FORBIDDEN',
                  organizationId: scope.organization.id,
                  projectId,
                  resourceType: 'decision',
                  resourceId: locked.id,
                  requestId: ctx.requestId,
                });
              }
              // Domain-owned resolution policy (e.g. merge authorizations additionally
              // require the domain approve permission, exclude the patch author and
              // require the approved snapshot to still match the current resources).
              // It reads through `tx` so validation and resolution are atomic.
              const policy = this.decisionPolicies.find(locked.decisionType);
              if (policy) {
                await policy.assertAllowed({ actor, scope, decision: locked, ctx, tx });
              }
              const now = new Date();
              const changed = await tx.decision.updateMany({
                where: { id: decision.id, status: 'PENDING' },
                data: {
                  status: outcome,
                  resolutionNote: dto.note ?? null,
                  resolvedByPrincipalId: actor.principalId,
                  resolvedAt: now,
                },
              });
              if (changed.count !== 1) {
                throw apiError(
                  HttpStatus.CONFLICT,
                  ERROR_CODES.CONFLICT,
                  'Decision was resolved concurrently',
                );
              }
              let workflowTransitioned = false;
              if (decision.workflowInstanceId) {
                const workflow = await tx.workflowInstance.findUnique({
                  where: { id: decision.workflowInstanceId },
                });
                if (
                  workflow &&
                  workflow.status === 'WAITING_DECISION' &&
                  workflow.waitingDecisionId === decision.id
                ) {
                  const targetStatus = outcome === 'APPROVED' ? 'COMPLETED' : 'FAILED';
                  const transitioned = await tx.workflowInstance.updateMany({
                    where: {
                      id: workflow.id,
                      status: 'WAITING_DECISION',
                      waitingDecisionId: decision.id,
                    },
                    data: { status: targetStatus, completedAt: now, version: { increment: 1 } },
                  });
                  if (transitioned.count === 1) {
                    workflowTransitioned = true;
                    await this.audit.record({
                      client: tx,
                      organizationId: scope.organization.id,
                      projectId,
                      actorPrincipalId: actor.principalId,
                      actorKind: actor.kind,
                      action:
                        targetStatus === 'COMPLETED'
                          ? AUDIT_ACTIONS.WORKFLOW_COMPLETED
                          : AUDIT_ACTIONS.WORKFLOW_FAILED,
                      resourceType: 'workflow_instance',
                      resourceId: workflow.id,
                      outcome: 'SUCCESS',
                      requestId: ctx.requestId,
                      metadata: { decisionId: decision.id, decisionOutcome: outcome },
                    });
                  }
                }
              }
              await this.audit.record({
                client: tx,
                organizationId: scope.organization.id,
                projectId,
                actorPrincipalId: actor.principalId,
                actorKind: actor.kind,
                action:
                  outcome === 'APPROVED'
                    ? AUDIT_ACTIONS.DECISION_APPROVED
                    : AUDIT_ACTIONS.DECISION_REJECTED,
                resourceType: 'decision',
                resourceId: decision.id,
                outcome: 'SUCCESS',
                requestId: ctx.requestId,
                metadata: {
                  decisionType: decision.decisionType,
                  resourceType: decision.resourceType,
                  resourceId: decision.resourceId,
                  action: decision.action,
                  workflowInstanceId: decision.workflowInstanceId,
                  workflowTransitioned,
                },
              });
              const resolved = toDecision(
                await tx.decision.findUniqueOrThrow({ where: { id: decision.id } }),
              );
              return { result: resolved, response: resolved };
            },
          });
        } catch (error) {
          if (error instanceof DecisionExpiredDuringResolution) {
            await this.expireDecisionById(decision.id);
            throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Decision has expired');
          }
          if (error instanceof DecisionPolicyStaleError) {
            await this.expireStalePolicyDecision(scope, decision, actor, ctx, error.options);
            throw apiError(
              HttpStatus.CONFLICT,
              ERROR_CODES.CONFLICT,
              error.options.message,
              error.options.details,
            );
          }
          throw error;
        }
        const latencySeconds = Math.max(0, (Date.now() - decision.createdAt.getTime()) / 1000);
        span.setAttribute('relayforge.resolution_latency_seconds', latencySeconds);
        span.setAttribute('relayforge.outcome', view.status);
        recordDecisionResolution(outcome, latencySeconds);
        return view;
      },
    );
  }

  /**
   * A domain policy rejected the resolution because the bound resources moved.
   * Runs after the resolution transaction rolled back: expire the still-pending
   * decision and persist the policy-provided audit event atomically.
   */
  private async expireStalePolicyDecision(
    scope: ProjectScope,
    decision: Decision,
    actor: AuthenticatedPrincipal,
    ctx: RequestContext,
    options: DecisionPolicyStaleErrorOptions,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const expired = await tx.decision.updateMany({
        where: { id: decision.id, status: 'PENDING' },
        data: { status: 'EXPIRED', resolutionNote: options.note, resolvedAt: new Date() },
      });
      if (expired.count !== 1) return;
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId: decision.projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: options.audit.action,
        resourceType: options.audit.resourceType,
        resourceId: options.audit.resourceId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: options.audit.metadata,
      });
    });
  }

  async approve(
    actor: AuthenticatedPrincipal,
    projectId: string,
    decisionId: string,
    dto: ResolveDecisionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<DecisionView> {
    return this.resolveDecision(actor, projectId, decisionId, 'APPROVED', dto, ctx, rawKey);
  }

  async reject(
    actor: AuthenticatedPrincipal,
    projectId: string,
    decisionId: string,
    dto: ResolveDecisionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<DecisionView> {
    return this.resolveDecision(actor, projectId, decisionId, 'REJECTED', dto, ctx, rawKey);
  }

  async expireDecisionById(decisionId: string, now: Date = new Date()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const decision = await tx.decision.findUnique({
        where: { id: decisionId },
        include: { project: { select: { organizationId: true } } },
      });
      if (!decision || decision.status !== 'PENDING') return false;
      if (!decision.expiresAt || decision.expiresAt.getTime() > now.getTime()) return false;
      const expired = await tx.decision.updateMany({
        where: { id: decision.id, status: 'PENDING', expiresAt: { lte: now } },
        data: { status: 'EXPIRED', resolvedAt: now },
      });
      if (expired.count !== 1) return false;
      if (decision.workflowInstanceId) {
        const workflow = await tx.workflowInstance.findUnique({
          where: { id: decision.workflowInstanceId },
        });
        if (
          workflow &&
          workflow.status === 'WAITING_DECISION' &&
          workflow.waitingDecisionId === decision.id
        ) {
          const transitioned = await tx.workflowInstance.updateMany({
            where: {
              id: workflow.id,
              status: 'WAITING_DECISION',
              waitingDecisionId: decision.id,
            },
            data: { status: 'FAILED', completedAt: now, version: { increment: 1 } },
          });
          if (transitioned.count === 1) {
            await this.audit.record({
              client: tx,
              organizationId: decision.project.organizationId,
              projectId: decision.projectId,
              action: AUDIT_ACTIONS.WORKFLOW_FAILED,
              resourceType: 'workflow_instance',
              resourceId: workflow.id,
              outcome: 'SUCCESS',
              metadata: { decisionId: decision.id, decisionOutcome: 'EXPIRED' },
            });
          }
        }
      }
      await this.audit.record({
        client: tx,
        organizationId: decision.project.organizationId,
        projectId: decision.projectId,
        action: AUDIT_ACTIONS.DECISION_EXPIRED,
        resourceType: 'decision',
        resourceId: decision.id,
        outcome: 'SUCCESS',
        metadata: {
          decisionType: decision.decisionType,
          workflowInstanceId: decision.workflowInstanceId,
        },
      });
      return true;
    });
  }

  /** Sweeps overdue pending decisions; called by the worker and safely repeatable. */
  async expireDueDecisions(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.decision.findMany({
      where: { status: 'PENDING', expiresAt: { not: null, lte: now } },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: OUTBOX_DEFAULTS.batchSize * 4,
    });
    let expired = 0;
    for (const decision of due) {
      if (await this.expireDecisionById(decision.id, now)) expired += 1;
    }
    return expired;
  }
}
