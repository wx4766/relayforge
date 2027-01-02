import { HttpStatus, Injectable } from '@nestjs/common';
import type { Attributes } from '@opentelemetry/api';
import { Prisma } from '@prisma/client';
import {
  AUDIT_ACTIONS,
  EXECUTION_LEASE_DEFAULTS,
  OUTBOX_DEFAULTS,
  PERMISSIONS,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toExecution } from '../common/serializers';
import {
  recordExecutionCompletion,
  recordLeaseExpiration,
  recordStaleCompletion,
} from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PolicyService, type OrganizationScope, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CompleteExecutionDto,
  FailExecutionDto,
  RenewLeaseDto,
  StartExecutionDto,
} from './dto/execution.dto';

export type ExecutionView = ReturnType<typeof toExecution>;

const TERMINAL_EXECUTION_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED']);

/**
 * Durable Execution / Lease (M4-02, ADR-0012).
 *
 * One execution attempt owns exactly one lease. A partial unique index plus a
 * `FOR UPDATE` lock on the work item establishes at most one ACTIVE lease per
 * work item; fencing tokens increase monotonically per work item and every
 * lease mutation is guarded by `(status = ACTIVE, fencing_token)`.
 */
@Injectable()
export class ExecutionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async traced<T extends { id: string; workItemId: string; status: string }>(
    name: string,
    projectId: string,
    extra: Attributes,
    fn: () => Promise<T>,
  ): Promise<T> {
    return withSpan(
      name,
      { attributes: { 'relayforge.project_id': projectId, ...extra } },
      async (span) => {
        const view = await fn();
        span.setAttribute('relayforge.execution_id', view.id);
        span.setAttribute('relayforge.work_item_id', view.workItemId);
        span.setAttribute('relayforge.outcome', view.status);
        return view;
      },
    );
  }

  private async denyAgentRequired(
    actor: AuthenticatedPrincipal,
    scope: OrganizationScope | ProjectScope,
    projectId: string,
    ctx: RequestContext,
  ): Promise<never> {
    return this.policy.deny(actor, {
      permission: PERMISSIONS.EXECUTION_MANAGE,
      reason: 'AGENT_REQUIRED',
      organizationId: scope.organization.id,
      projectId,
      requestId: ctx.requestId,
    });
  }

  private async requireExecutionOwner(
    actor: AuthenticatedPrincipal,
    execution: { id: string; projectId: string; agentPrincipalId: string },
    scope: ProjectScope,
    ctx: RequestContext,
  ): Promise<void> {
    if (actor.kind !== 'AGENT' || actor.registrationId === null) {
      await this.denyAgentRequired(actor, scope, execution.projectId, ctx);
      return;
    }
    if (execution.agentPrincipalId !== actor.principalId) {
      await this.policy.deny(actor, {
        permission: PERMISSIONS.EXECUTION_MANAGE,
        reason: 'EXECUTION_OWNER_REQUIRED',
        organizationId: scope.organization.id,
        projectId: execution.projectId,
        resourceType: 'execution',
        resourceId: execution.id,
        requestId: ctx.requestId,
      });
    }
  }

  private async expireOverdueForWorkItemTx(
    tx: Prisma.TransactionClient,
    input: {
      workItemId: string;
      projectId: string;
      organizationId: string;
      now: Date;
      requestId: string;
    },
  ): Promise<void> {
    const overdue = await tx.lease.findMany({
      where: {
        workItemId: input.workItemId,
        status: 'ACTIVE',
        expiresAt: { lte: input.now },
      },
      orderBy: { expiresAt: 'asc' },
    });
    for (const lease of overdue) {
      const updated = await tx.lease.updateMany({
        where: { id: lease.id, status: 'ACTIVE', expiresAt: { lte: input.now } },
        data: { status: 'EXPIRED' },
      });
      if (updated.count !== 1) continue;
      recordLeaseExpiration();
      recordExecutionCompletion('expired');
      await tx.execution.updateMany({
        where: { id: lease.executionId, status: 'RUNNING' },
        data: { status: 'EXPIRED', endedAt: input.now },
      });
      await this.audit.record({
        client: tx,
        organizationId: input.organizationId,
        projectId: input.projectId,
        action: AUDIT_ACTIONS.EXECUTION_LEASE_EXPIRED,
        resourceType: 'execution',
        resourceId: lease.executionId,
        outcome: 'SUCCESS',
        requestId: input.requestId,
        metadata: {
          leaseId: lease.id,
          workItemId: input.workItemId,
          fencingToken: lease.fencingToken,
        },
      });
    }
  }

  async expireLeaseById(leaseId: string, now: Date = new Date()): Promise<boolean> {
    return withSpan(
      'lease.expire',
      { attributes: { 'relayforge.lease_id': leaseId } },
      async (span) => {
        const expired = await this.prisma.$transaction(async (tx) => {
          const lease = await tx.lease.findUnique({
            where: { id: leaseId },
            include: { project: { select: { organizationId: true } } },
          });
          if (!lease || lease.status !== 'ACTIVE' || lease.expiresAt.getTime() > now.getTime()) {
            return false;
          }
          const updated = await tx.lease.updateMany({
            where: { id: lease.id, status: 'ACTIVE', expiresAt: { lte: now } },
            data: { status: 'EXPIRED' },
          });
          if (updated.count !== 1) return false;
          span.setAttribute('relayforge.project_id', lease.projectId);
          span.setAttribute('relayforge.work_item_id', lease.workItemId);
          await tx.execution.updateMany({
            where: { id: lease.executionId, status: 'RUNNING' },
            data: { status: 'EXPIRED', endedAt: now },
          });
          await this.audit.record({
            client: tx,
            organizationId: lease.project.organizationId,
            projectId: lease.projectId,
            action: AUDIT_ACTIONS.EXECUTION_LEASE_EXPIRED,
            resourceType: 'execution',
            resourceId: lease.executionId,
            outcome: 'SUCCESS',
            metadata: {
              leaseId: lease.id,
              workItemId: lease.workItemId,
              fencingToken: lease.fencingToken,
            },
          });
          return true;
        });
        if (expired) {
          recordLeaseExpiration();
          recordExecutionCompletion('expired');
          span.setAttribute('relayforge.outcome', 'expired');
        } else {
          span.setAttribute('relayforge.outcome', 'skipped');
        }
        return expired;
      },
    );
  }

  /** Sweeps overdue ACTIVE leases; called by the worker and safely repeatable. */
  async expireDueLeases(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.lease.findMany({
      where: { status: 'ACTIVE', expiresAt: { lte: now } },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: OUTBOX_DEFAULTS.batchSize * 4,
    });
    let expired = 0;
    for (const lease of due) {
      if (await this.expireLeaseById(lease.id, now)) expired += 1;
    }
    return expired;
  }

  async start(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    dto: StartExecutionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ExecutionView> {
    const { scope, workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.EXECUTION_MANAGE,
      ctx,
    );
    if (actor.kind !== 'AGENT' || actor.registrationId === null) {
      return this.denyAgentRequired(actor, scope, projectId, ctx);
    }
    if (workItem.status === 'DONE' || workItem.status === 'CANCELLED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Work item is closed and cannot start a new execution',
      );
    }
    const ttlSeconds = dto.leaseTtlSeconds ?? EXECUTION_LEASE_DEFAULTS.ttlSeconds;
    const now = new Date();
    return this.traced(
      'execution.start',
      projectId,
      { 'relayforge.work_item_id': workItemId },
      () =>
        this.idempotency.execute<ExecutionView>({
          actor,
          scope: 'POST /projects/:projectId/work-items/:workItemId/executions',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, workItemId, dto }),
          responseStatus: 201,
          handler: async (tx) => {
            // Serialize lease acquisition per work item before inspecting active leases.
            await tx.$queryRaw`SELECT "id" FROM "work_items" WHERE "id" = ${workItemId}::uuid FOR UPDATE`;
            const locked = await tx.workItem.findUniqueOrThrow({ where: { id: workItemId } });
            if (locked.status === 'DONE' || locked.status === 'CANCELLED') {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Work item is closed and cannot start a new execution',
              );
            }
            await this.expireOverdueForWorkItemTx(tx, {
              workItemId,
              projectId,
              organizationId: scope.organization.id,
              now,
              requestId: ctx.requestId,
            });
            const activeLease = await tx.lease.findFirst({
              where: { workItemId, status: 'ACTIVE' },
              select: { id: true, executionId: true },
            });
            if (activeLease) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Work item already has an active execution lease',
              );
            }
            const [attemptAggregate, fencingAggregate] = await Promise.all([
              tx.execution.aggregate({ _max: { attemptNumber: true }, where: { workItemId } }),
              tx.lease.aggregate({ _max: { fencingToken: true }, where: { workItemId } }),
            ]);
            const attemptNumber = (attemptAggregate._max.attemptNumber ?? 0) + 1;
            const fencingToken = (fencingAggregate._max.fencingToken ?? 0) + 1;
            const execution = await tx.execution.create({
              data: {
                projectId,
                workItemId,
                agentPrincipalId: actor.principalId,
                attemptNumber,
                status: 'RUNNING',
              },
            });
            const lease = await tx.lease.create({
              data: {
                projectId,
                workItemId,
                executionId: execution.id,
                agentPrincipalId: actor.principalId,
                fencingToken,
                status: 'ACTIVE',
                expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
              },
            });
            if (locked.status === 'OPEN') {
              await tx.workItem.update({
                where: { id: workItemId },
                data: { status: 'IN_PROGRESS' },
              });
            }
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.EXECUTION_STARTED,
              resourceType: 'execution',
              resourceId: execution.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: {
                workItemId,
                attemptNumber,
                fencingToken,
                leaseExpiresAt: lease.expiresAt.toISOString(),
              },
            });
            const view = toExecution(execution, lease);
            return { result: view, response: view };
          },
        }),
    );
  }

  private async requireActiveLease(
    actor: AuthenticatedPrincipal,
    execution: Prisma.ExecutionGetPayload<{ include: { lease: true } }>,
    scope: ProjectScope,
    fencingToken: number,
    ctx: RequestContext,
  ): Promise<NonNullable<typeof execution.lease>> {
    await this.requireExecutionOwner(actor, execution, scope, ctx);
    const lease = execution.lease;
    if (!lease) {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Execution has no lease');
    }
    if (lease.fencingToken !== fencingToken) {
      // Never disclose the current token; the caller must reclaim through a new execution.
      recordStaleCompletion();
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Lease fencing token is stale');
    }
    if (execution.status !== 'RUNNING' || lease.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Execution lease is not active');
    }
    if (lease.expiresAt.getTime() <= Date.now()) {
      await this.expireLeaseById(lease.id);
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Execution lease has expired');
    }
    return lease;
  }

  async renewLease(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    dto: RenewLeaseDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ExecutionView> {
    const { scope, execution } = await this.policy.requireExecution(
      actor,
      projectId,
      executionId,
      PERMISSIONS.EXECUTION_MANAGE,
      ctx,
    );
    return this.traced(
      'execution.renew',
      projectId,
      { 'relayforge.execution_id': executionId },
      () =>
        this.idempotency.execute<ExecutionView>({
          actor,
          scope: 'POST /projects/:projectId/executions/:executionId/lease/renew',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, executionId, dto }),
          responseStatus: 200,
          handler: async (tx) => {
            const lease = await this.requireActiveLease(
              actor,
              execution,
              scope,
              dto.fencingToken,
              ctx,
            );
            const ttlSeconds = dto.leaseTtlSeconds ?? EXECUTION_LEASE_DEFAULTS.ttlSeconds;
            const now = new Date();
            const updatedLease = await tx.lease.updateMany({
              where: {
                id: lease.id,
                status: 'ACTIVE',
                fencingToken: dto.fencingToken,
                expiresAt: { gt: now },
              },
              data: {
                expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
                lastRenewedAt: now,
              },
            });
            if (updatedLease.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution lease is not active',
              );
            }
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.EXECUTION_LEASE_RENEWED,
              resourceType: 'execution',
              resourceId: execution.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: { leaseId: lease.id, fencingToken: lease.fencingToken, ttlSeconds },
            });
            const freshLease = await tx.lease.findUniqueOrThrow({ where: { id: lease.id } });
            const freshExecution = await tx.execution.findUniqueOrThrow({
              where: { id: execution.id },
            });
            const view = toExecution(freshExecution, freshLease);
            return { result: view, response: view };
          },
        }),
    );
  }

  async complete(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    dto: CompleteExecutionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ExecutionView> {
    const { scope, execution } = await this.policy.requireExecution(
      actor,
      projectId,
      executionId,
      PERMISSIONS.EXECUTION_MANAGE,
      ctx,
    );
    return this.traced(
      'execution.complete',
      projectId,
      { 'relayforge.execution_id': executionId },
      () =>
        this.idempotency.execute<ExecutionView>({
          actor,
          scope: 'POST /projects/:projectId/executions/:executionId/complete',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, executionId, dto }),
          responseStatus: 200,
          handler: async (tx) => {
            const lease = await this.requireActiveLease(
              actor,
              execution,
              scope,
              dto.fencingToken,
              ctx,
            );
            const now = new Date();
            const released = await tx.lease.updateMany({
              where: {
                id: lease.id,
                status: 'ACTIVE',
                fencingToken: dto.fencingToken,
                expiresAt: { gt: now },
              },
              data: { status: 'RELEASED' },
            });
            if (released.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution lease is not active',
              );
            }
            const finished = await tx.execution.updateMany({
              where: { id: execution.id, status: 'RUNNING', agentPrincipalId: actor.principalId },
              data: {
                status: 'SUCCEEDED',
                endedAt: now,
                ...(dto.result ? { result: dto.result as Prisma.InputJsonValue } : {}),
              },
            });
            if (finished.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution is no longer running',
              );
            }
            recordExecutionCompletion('succeeded');
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.EXECUTION_COMPLETED,
              resourceType: 'execution',
              resourceId: execution.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: { workItemId: execution.workItemId, fencingToken: lease.fencingToken },
            });
            const freshExecution = await tx.execution.findUniqueOrThrow({
              where: { id: execution.id },
            });
            const freshLease = await tx.lease.findUniqueOrThrow({ where: { id: lease.id } });
            const view = toExecution(freshExecution, freshLease);
            return { result: view, response: view };
          },
        }),
    );
  }

  async fail(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    dto: FailExecutionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ExecutionView> {
    const { scope, execution } = await this.policy.requireExecution(
      actor,
      projectId,
      executionId,
      PERMISSIONS.EXECUTION_MANAGE,
      ctx,
    );
    return this.traced(
      'execution.fail',
      projectId,
      { 'relayforge.execution_id': executionId },
      () =>
        this.idempotency.execute<ExecutionView>({
          actor,
          scope: 'POST /projects/:projectId/executions/:executionId/fail',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, executionId, dto }),
          responseStatus: 200,
          handler: async (tx) => {
            const lease = await this.requireActiveLease(
              actor,
              execution,
              scope,
              dto.fencingToken,
              ctx,
            );
            const now = new Date();
            const error = dto.error ?? 'Execution failed';
            const released = await tx.lease.updateMany({
              where: {
                id: lease.id,
                status: 'ACTIVE',
                fencingToken: dto.fencingToken,
                expiresAt: { gt: now },
              },
              data: { status: 'RELEASED' },
            });
            if (released.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution lease is not active',
              );
            }
            recordExecutionCompletion('failed');
            const finished = await tx.execution.updateMany({
              where: { id: execution.id, status: 'RUNNING', agentPrincipalId: actor.principalId },
              data: { status: 'FAILED', endedAt: now, error },
            });
            if (finished.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution is no longer running',
              );
            }
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.EXECUTION_FAILED,
              resourceType: 'execution',
              resourceId: execution.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: {
                workItemId: execution.workItemId,
                fencingToken: lease.fencingToken,
                error: error.slice(0, 500),
              },
            });
            const freshExecution = await tx.execution.findUniqueOrThrow({
              where: { id: execution.id },
            });
            const freshLease = await tx.lease.findUniqueOrThrow({ where: { id: lease.id } });
            const view = toExecution(freshExecution, freshLease);
            return { result: view, response: view };
          },
        }),
    );
  }

  async cancel(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ExecutionView> {
    const { scope, execution } = await this.policy.requireExecution(
      actor,
      projectId,
      executionId,
      PERMISSIONS.EXECUTION_MANAGE,
      ctx,
    );
    // Only the owning agent or a human project administrator may cancel an execution.
    if (actor.principalId !== execution.agentPrincipalId) {
      const isHumanProjectAdmin =
        actor.kind === 'HUMAN' && scope.projectRoleKey === 'PROJECT_ADMIN';
      if (!isHumanProjectAdmin) {
        await this.policy.deny(actor, {
          permission: PERMISSIONS.EXECUTION_MANAGE,
          reason: 'EXECUTION_OWNER_REQUIRED',
          organizationId: scope.organization.id,
          projectId,
          resourceType: 'execution',
          resourceId: execution.id,
          requestId: ctx.requestId,
        });
      }
    }
    return this.traced(
      'execution.cancel',
      projectId,
      { 'relayforge.execution_id': executionId },
      () =>
        this.idempotency.execute<ExecutionView>({
          actor,
          scope: 'POST /projects/:projectId/executions/:executionId/cancel',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, executionId }),
          responseStatus: 200,
          handler: async (tx) => {
            const current = await tx.execution.findUniqueOrThrow({ where: { id: execution.id } });
            if (TERMINAL_EXECUTION_STATUSES.has(current.status)) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution is already finished',
              );
            }
            const now = new Date();
            const updated = await tx.execution.updateMany({
              where: { id: execution.id, status: { in: ['RUNNING', 'WAITING'] } },
              data: { status: 'CANCELLED', endedAt: now },
            });
            if (updated.count !== 1) {
              throw apiError(
                HttpStatus.CONFLICT,
                ERROR_CODES.CONFLICT,
                'Execution state changed concurrently',
              );
            }
            recordExecutionCompletion('cancelled');
            await tx.lease.updateMany({
              where: { executionId: execution.id, status: 'ACTIVE' },
              data: { status: 'RELEASED' },
            });
            await this.audit.record({
              client: tx,
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: AUDIT_ACTIONS.EXECUTION_CANCELLED,
              resourceType: 'execution',
              resourceId: execution.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: { workItemId: execution.workItemId, previousStatus: current.status },
            });
            const freshExecution = await tx.execution.findUniqueOrThrow({
              where: { id: execution.id },
            });
            const freshLease = await tx.lease.findUnique({ where: { executionId: execution.id } });
            const view = toExecution(freshExecution, freshLease);
            return { result: view, response: view };
          },
        }),
    );
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    executionId: string,
    ctx: RequestContext,
  ): Promise<ExecutionView> {
    const { execution } = await this.policy.requireExecution(
      actor,
      projectId,
      executionId,
      PERMISSIONS.EXECUTION_READ,
      ctx,
    );
    return toExecution(execution, execution.lease);
  }

  async listForWorkItem(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    ctx: RequestContext,
  ): Promise<ExecutionView[]> {
    const { workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.EXECUTION_READ,
      ctx,
    );
    const rows = await this.prisma.execution.findMany({
      where: { projectId, workItemId: workItem.id },
      include: { lease: true },
      orderBy: [{ attemptNumber: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => toExecution(row, row.lease));
  }
}
