import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AUDIT_ACTIONS, MAX_CONTEXT_BYTES, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toWorkflowInstance } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CancelWorkflowDto,
  CreateWorkflowInstanceDto,
  ListWorkflowsQueryDto,
  WorkflowEventDto,
} from './dto/workflow.dto';
import { assertJsonBudget } from './validation';
import { WorkflowRegistry, type WorkflowDefinitionSummary } from './workflow-registry.service';

export type WorkflowInstanceView = ReturnType<typeof toWorkflowInstance>;

const TERMINAL_WORKFLOW_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);

/**
 * Persisted workflow state machine (M4-04, ADR-0012).
 *
 * Waiting points live only in `workflow_instances` state; a waiting workflow
 * never creates or holds an execution lease. Entering a wait state also
 * releases the creator's own active lease on the linked WorkItem (and marks
 * the execution WAITING) so human waits cannot block retries.
 */
@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly registry: WorkflowRegistry,
    private readonly idempotency: IdempotencyService,
  ) {}

  definitions(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<WorkflowDefinitionSummary[]> {
    return this.policy
      .requireProject(actor, projectId, PERMISSIONS.WORKFLOW_READ, ctx)
      .then(() => this.registry.list());
  }

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateWorkflowInstanceDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<WorkflowInstanceView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.WORKFLOW_MANAGE,
      ctx,
    );
    const version = dto.definitionVersion ?? '1.0';
    const definition = this.registry.resolve(dto.definitionKey, version);
    if (!definition) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `Unknown workflow definition: ${dto.definitionKey}@${version}`,
      );
    }
    assertJsonBudget(dto.context, MAX_CONTEXT_BYTES, 'context');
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
          permission: PERMISSIONS.WORKFLOW_MANAGE,
          requestId: ctx.requestId,
        });
      }
    }
    const now = new Date();
    return this.idempotency.execute<WorkflowInstanceView>({
      actor,
      scope: 'POST /projects/:projectId/workflow-instances',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        const created = await tx.workflowInstance.create({
          data: {
            projectId,
            workItemId: dto.workItemId ?? null,
            definitionKey: definition.key,
            definitionVersion: definition.version,
            status: 'RUNNING',
            ...(dto.context ? { state: dto.context as Prisma.InputJsonValue } : {}),
            createdByPrincipalId: actor.principalId,
          },
        });
        let current = created;
        const step = definition.initialStep;
        let decisionRequestedAudit: {
          decisionId: string;
          decisionType: string;
          resourceType: string;
          resourceId: string;
          action: string;
          expiresAt: string | null;
        } | null = null;

        if (step.type === 'REQUEST_DECISION') {
          const expiresAt = dto.expiresInSeconds
            ? new Date(now.getTime() + dto.expiresInSeconds * 1000)
            : null;
          const decision = await tx.decision.create({
            data: {
              projectId,
              workflowInstanceId: created.id,
              workItemId: created.workItemId,
              decisionType: step.decisionType,
              title: dto.title ?? null,
              resourceType: created.workItemId ? 'work_item' : 'workflow_instance',
              resourceId: created.workItemId ?? created.id,
              action: step.action,
              requestedByPrincipalId: actor.principalId,
              expiresAt,
            },
          });
          current = await tx.workflowInstance.update({
            where: { id: created.id },
            data: {
              status: 'WAITING_DECISION',
              waitingDecisionId: decision.id,
              version: { increment: 1 },
            },
          });
          decisionRequestedAudit = {
            decisionId: decision.id,
            decisionType: step.decisionType,
            resourceType: decision.resourceType,
            resourceId: decision.resourceId,
            action: step.action,
            expiresAt: expiresAt?.toISOString() ?? null,
          };
        } else if (step.type === 'WAIT_FOR_EVENT') {
          current = await tx.workflowInstance.update({
            where: { id: created.id },
            data: {
              status: 'WAITING_EVENT',
              waitingEventName: step.eventName,
              version: { increment: 1 },
            },
          });
        } else {
          current = await tx.workflowInstance.update({
            where: { id: created.id },
            data: { status: 'COMPLETED', completedAt: now, version: { increment: 1 } },
          });
        }

        if (decisionRequestedAudit) {
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.DECISION_REQUESTED,
            resourceType: 'decision',
            resourceId: decisionRequestedAudit.decisionId,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: {
              workflowInstanceId: created.id,
              decisionType: decisionRequestedAudit.decisionType,
              resourceType: decisionRequestedAudit.resourceType,
              resourceId: decisionRequestedAudit.resourceId,
              action: decisionRequestedAudit.action,
              expiresAt: decisionRequestedAudit.expiresAt,
            },
          });
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.WORKFLOW_CREATED,
          resourceType: 'workflow_instance',
          resourceId: created.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            definitionKey: definition.key,
            definitionVersion: definition.version,
            status: current.status,
            workItemId: current.workItemId,
            waitingDecisionId: current.waitingDecisionId,
            waitingEventName: current.waitingEventName,
          },
        });
        if (current.status === 'COMPLETED') {
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.WORKFLOW_COMPLETED,
            resourceType: 'workflow_instance',
            resourceId: created.id,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: { definitionKey: definition.key },
          });
        }

        // Human waits must not hold an execution lease: release the creator's
        // own active lease on the linked work item when entering a wait state.
        if (
          (current.status === 'WAITING_DECISION' || current.status === 'WAITING_EVENT') &&
          current.workItemId
        ) {
          const lease = await tx.lease.findFirst({
            where: {
              workItemId: current.workItemId,
              status: 'ACTIVE',
              agentPrincipalId: actor.principalId,
            },
          });
          if (lease) {
            const released = await tx.lease.updateMany({
              where: { id: lease.id, status: 'ACTIVE' },
              data: { status: 'RELEASED' },
            });
            if (released.count === 1) {
              await tx.execution.updateMany({
                where: { id: lease.executionId, status: 'RUNNING' },
                data: { status: 'WAITING' },
              });
              await this.audit.record({
                client: tx,
                organizationId: scope.organization.id,
                projectId,
                actorPrincipalId: actor.principalId,
                actorKind: actor.kind,
                action: AUDIT_ACTIONS.EXECUTION_WAITING,
                resourceType: 'execution',
                resourceId: lease.executionId,
                outcome: 'SUCCESS',
                requestId: ctx.requestId,
                metadata: {
                  leaseId: lease.id,
                  workItemId: current.workItemId,
                  workflowInstanceId: created.id,
                },
              });
            }
          }
        }
        const view = toWorkflowInstance(current);
        return { result: view, response: view };
      },
    });
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListWorkflowsQueryDto,
    ctx: RequestContext,
  ): Promise<WorkflowInstanceView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.WORKFLOW_READ, ctx);
    const where: Prisma.WorkflowInstanceWhereInput = {
      projectId,
      ...(query.workItemId ? { workItemId: query.workItemId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const rows = await this.prisma.workflowInstance.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toWorkflowInstance);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workflowInstanceId: string,
    ctx: RequestContext,
  ): Promise<WorkflowInstanceView> {
    const { workflowInstance } = await this.policy.requireWorkflowInstance(
      actor,
      projectId,
      workflowInstanceId,
      PERMISSIONS.WORKFLOW_READ,
      ctx,
    );
    return toWorkflowInstance(workflowInstance);
  }

  async signalEvent(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workflowInstanceId: string,
    dto: WorkflowEventDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<WorkflowInstanceView> {
    const { scope, workflowInstance } = await this.policy.requireWorkflowInstance(
      actor,
      projectId,
      workflowInstanceId,
      PERMISSIONS.WORKFLOW_MANAGE,
      ctx,
    );
    assertJsonBudget(dto.payload, MAX_CONTEXT_BYTES, 'payload');
    return this.idempotency.execute<WorkflowInstanceView>({
      actor,
      scope: 'POST /projects/:projectId/workflow-instances/:workflowInstanceId/events',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, workflowInstanceId, dto }),
      responseStatus: 200,
      handler: async (tx) => {
        const current = await tx.workflowInstance.findUniqueOrThrow({
          where: { id: workflowInstance.id },
        });
        if (current.status !== 'WAITING_EVENT') {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Workflow instance is not waiting for an event',
          );
        }
        if (current.waitingEventName !== dto.eventName) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Event does not match the awaited event',
          );
        }
        const baseState =
          current.state && typeof current.state === 'object' && !Array.isArray(current.state)
            ? (current.state as Record<string, unknown>)
            : {};
        const nextState: Record<string, unknown> = {
          ...baseState,
          event: { name: dto.eventName, payload: dto.payload ?? null },
        };
        assertJsonBudget(nextState, MAX_CONTEXT_BYTES, 'state');
        const now = new Date();
        const transitioned = await tx.workflowInstance.updateMany({
          where: {
            id: current.id,
            status: 'WAITING_EVENT',
            waitingEventName: dto.eventName,
          },
          data: {
            status: 'COMPLETED',
            completedAt: now,
            state: nextState as Prisma.InputJsonValue,
            version: { increment: 1 },
          },
        });
        if (transitioned.count !== 1) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Workflow instance state changed concurrently',
          );
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.WORKFLOW_EVENT_RECEIVED,
          resourceType: 'workflow_instance',
          resourceId: current.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { eventName: dto.eventName },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.WORKFLOW_COMPLETED,
          resourceType: 'workflow_instance',
          resourceId: current.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { eventName: dto.eventName },
        });
        const view = toWorkflowInstance(
          await tx.workflowInstance.findUniqueOrThrow({ where: { id: current.id } }),
        );
        return { result: view, response: view };
      },
    });
  }

  async cancel(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workflowInstanceId: string,
    dto: CancelWorkflowDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<WorkflowInstanceView> {
    const { scope, workflowInstance } = await this.policy.requireWorkflowInstance(
      actor,
      projectId,
      workflowInstanceId,
      PERMISSIONS.WORKFLOW_MANAGE,
      ctx,
    );
    return this.idempotency.execute<WorkflowInstanceView>({
      actor,
      scope: 'POST /projects/:projectId/workflow-instances/:workflowInstanceId/cancel',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, workflowInstanceId, dto }),
      responseStatus: 200,
      handler: async (tx) => {
        const current = await tx.workflowInstance.findUniqueOrThrow({
          where: { id: workflowInstance.id },
        });
        if (TERMINAL_WORKFLOW_STATUSES.has(current.status)) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Workflow instance is already finished',
          );
        }
        const now = new Date();
        // Lock order decision -> workflow matches decision resolution to avoid deadlocks.
        let decisionCancelledCount = 0;
        if (current.waitingDecisionId) {
          const decisionCancelled = await tx.decision.updateMany({
            where: { id: current.waitingDecisionId, status: 'PENDING' },
            data: {
              status: 'CANCELLED',
              resolutionNote: dto.reason ?? null,
              resolvedAt: now,
            },
          });
          decisionCancelledCount = decisionCancelled.count;
        }
        const cancelled = await tx.workflowInstance.updateMany({
          where: {
            id: current.id,
            status: { in: ['RUNNING', 'WAITING_EVENT', 'WAITING_DECISION'] },
          },
          data: { status: 'CANCELLED', completedAt: now, version: { increment: 1 } },
        });
        if (cancelled.count !== 1) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Workflow instance state changed concurrently',
          );
        }
        if (decisionCancelledCount === 1) {
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.DECISION_CANCELLED,
            resourceType: 'decision',
            resourceId: current.waitingDecisionId as string,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: { workflowInstanceId: current.id },
          });
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.WORKFLOW_CANCELLED,
          resourceType: 'workflow_instance',
          resourceId: current.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { reason: dto.reason ?? null },
        });
        const view = toWorkflowInstance(
          await tx.workflowInstance.findUniqueOrThrow({ where: { id: current.id } }),
        );
        return { result: view, response: view };
      },
    });
  }
}
