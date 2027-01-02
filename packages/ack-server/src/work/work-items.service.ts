import { HttpStatus, Injectable } from '@nestjs/common';
import type { Attributes } from '@opentelemetry/api';
import { Prisma, type WorkItem } from '@prisma/client';
import {
  AUDIT_ACTIONS,
  MAX_CONTEXT_BYTES,
  PERMISSIONS,
  type WorkItemStatus,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toWorkItem } from '../common/serializers';
import { recordWorkItemClosure } from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateWorkItemDto,
  ListWorkItemsQueryDto,
  UpdateWorkItemDto,
} from './dto/work-item.dto';
import { assertJsonBudget } from './validation';

export type WorkItemView = ReturnType<typeof toWorkItem>;

const ALLOWED_TRANSITIONS: Record<WorkItemStatus, WorkItemStatus[]> = {
  OPEN: ['IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED'],
  IN_PROGRESS: ['OPEN', 'WAITING', 'DONE', 'CANCELLED'],
  WAITING: ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'],
  DONE: [],
  CANCELLED: [],
};

const TERMINAL_STATUSES = new Set<WorkItemStatus>(['DONE', 'CANCELLED']);

/**
 * Generic WorkItem management (M4-01). Work items never carry domain-specific
 * fields; domain objects are referenced only through the opaque `domainRef`
 * JSON value (docs/architecture/05 §15).
 */
@Injectable()
export class WorkItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async traced<T extends { id: string; status: string }>(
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
        span.setAttribute('relayforge.work_item_id', view.id);
        span.setAttribute('relayforge.outcome', view.status);
        return view;
      },
    );
  }

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateWorkItemDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<WorkItemView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.WORK_ITEM_MANAGE,
      ctx,
    );
    assertJsonBudget(dto.domainRef, MAX_CONTEXT_BYTES, 'domainRef');
    if (dto.assigneePrincipalId) {
      await this.policy.requireActiveProjectMember(
        actor,
        scope,
        dto.assigneePrincipalId,
        PERMISSIONS.WORK_ITEM_MANAGE,
        'principal',
        ctx,
      );
    }
    return this.traced('work_item.create', projectId, {}, () =>
      this.idempotency.execute<WorkItemView>({
        actor,
        scope: 'POST /projects/:projectId/work-items',
        key: this.idempotency.normalizeKey(rawKey),
        requestHash: this.idempotency.hashRequest({ projectId, dto }),
        responseStatus: 201,
        handler: async (tx) => {
          const created = await tx.workItem.create({
            data: {
              projectId,
              title: dto.title,
              description: dto.description ?? null,
              priority: dto.priority ?? 'NORMAL',
              assigneePrincipalId: dto.assigneePrincipalId ?? null,
              ...(dto.domainRef ? { domainRef: dto.domainRef as Prisma.InputJsonValue } : {}),
              createdByPrincipalId: actor.principalId,
            },
          });
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.WORK_ITEM_CREATED,
            resourceType: 'work_item',
            resourceId: created.id,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: {
              priority: created.priority,
              assigneePrincipalId: created.assigneePrincipalId,
            },
          });
          const view = toWorkItem(created);
          return { result: view, response: view };
        },
      }),
    );
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListWorkItemsQueryDto,
    ctx: RequestContext,
  ): Promise<WorkItemView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.WORK_ITEM_READ, ctx);
    const where: Prisma.WorkItemWhereInput = {
      projectId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.assigneePrincipalId ? { assigneePrincipalId: query.assigneePrincipalId } : {}),
    };
    const items = await this.prisma.workItem.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return items.map(toWorkItem);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    ctx: RequestContext,
  ): Promise<WorkItemView> {
    const { workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.WORK_ITEM_READ,
      ctx,
    );
    return toWorkItem(workItem);
  }

  async update(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    dto: UpdateWorkItemDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<WorkItemView> {
    const { scope, workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.WORK_ITEM_MANAGE,
      ctx,
    );
    assertJsonBudget(dto.domainRef, MAX_CONTEXT_BYTES, 'domainRef');
    if (dto.assigneePrincipalId) {
      await this.policy.requireActiveProjectMember(
        actor,
        scope,
        dto.assigneePrincipalId,
        PERMISSIONS.WORK_ITEM_MANAGE,
        'principal',
        ctx,
      );
    }
    return this.traced(
      'work_item.update',
      projectId,
      { 'relayforge.work_item_id': workItemId },
      () =>
        this.idempotency.execute<WorkItemView>({
          actor,
          scope: 'PATCH /projects/:projectId/work-items/:workItemId',
          key: this.idempotency.normalizeKey(rawKey),
          requestHash: this.idempotency.hashRequest({ projectId, workItemId, dto }),
          responseStatus: 200,
          handler: async (tx) => {
            // Re-read inside the transaction so a replayed key short-circuits
            // before any state validation or side effect (ADR-0010/0016).
            const current = await tx.workItem.findUniqueOrThrow({ where: { id: workItem.id } });
            const hasFieldChanges =
              dto.title !== undefined ||
              dto.description !== undefined ||
              dto.priority !== undefined ||
              dto.assigneePrincipalId !== undefined ||
              dto.domainRef !== undefined;
            const statusChanged = dto.status !== undefined && dto.status !== current.status;
            if (!hasFieldChanges && !statusChanged) {
              const view = toWorkItem(current);
              return { result: view, response: view };
            }
            if (statusChanged) {
              if (TERMINAL_STATUSES.has(current.status)) {
                throw apiError(
                  HttpStatus.CONFLICT,
                  ERROR_CODES.CONFLICT,
                  'Work item is closed and cannot change status',
                );
              }
              if (!ALLOWED_TRANSITIONS[current.status].includes(dto.status as WorkItemStatus)) {
                throw apiError(
                  HttpStatus.CONFLICT,
                  ERROR_CODES.CONFLICT,
                  `Work item cannot transition from ${current.status} to ${dto.status}`,
                );
              }
            }
            const changedFields: string[] = [];
            if (dto.title !== undefined) changedFields.push('title');
            if (dto.description !== undefined) changedFields.push('description');
            if (dto.priority !== undefined) changedFields.push('priority');
            if (dto.assigneePrincipalId !== undefined) changedFields.push('assigneePrincipalId');
            if (dto.domainRef !== undefined) changedFields.push('domainRef');
            const fieldData: Prisma.WorkItemUpdateManyMutationInput = {
              ...(dto.title !== undefined ? { title: dto.title } : {}),
              ...(dto.description !== undefined ? { description: dto.description } : {}),
              ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
              ...(dto.assigneePrincipalId !== undefined
                ? { assigneePrincipalId: dto.assigneePrincipalId }
                : {}),
              ...(dto.domainRef !== undefined
                ? { domainRef: dto.domainRef as Prisma.InputJsonValue }
                : {}),
            };
            let next: WorkItem;
            if (statusChanged) {
              // Conditional transition prevents concurrent transitions from a stale read.
              const transitioned = await tx.workItem.updateMany({
                where: { id: current.id, status: current.status },
                data: {
                  ...fieldData,
                  status: dto.status as WorkItemStatus,
                  closedAt: TERMINAL_STATUSES.has(dto.status as WorkItemStatus) ? new Date() : null,
                },
              });
              if (transitioned.count !== 1) {
                throw apiError(
                  HttpStatus.CONFLICT,
                  ERROR_CODES.CONFLICT,
                  'Work item state changed concurrently',
                );
              }
              next = await tx.workItem.findUniqueOrThrow({ where: { id: current.id } });
            } else {
              next = await tx.workItem.update({
                where: { id: current.id },
                data: { ...fieldData },
              });
            }
            if (changedFields.length > 0) {
              await this.audit.record({
                client: tx,
                organizationId: scope.organization.id,
                projectId,
                actorPrincipalId: actor.principalId,
                actorKind: actor.kind,
                action: AUDIT_ACTIONS.WORK_ITEM_UPDATED,
                resourceType: 'work_item',
                resourceId: next.id,
                outcome: 'SUCCESS',
                requestId: ctx.requestId,
                metadata: { fields: changedFields },
              });
            }
            if (statusChanged) {
              await this.audit.record({
                client: tx,
                organizationId: scope.organization.id,
                projectId,
                actorPrincipalId: actor.principalId,
                actorKind: actor.kind,
                action: AUDIT_ACTIONS.WORK_ITEM_STATUS_CHANGED,
                resourceType: 'work_item',
                resourceId: next.id,
                outcome: 'SUCCESS',
                requestId: ctx.requestId,
                metadata: { from: current.status, to: next.status },
              });
              // OBS-02: completion rate = DONE / (DONE + CANCELLED) over a window.
              if (next.status === 'DONE') recordWorkItemClosure('done');
              else if (next.status === 'CANCELLED') recordWorkItemClosure('cancelled');
            }
            const view = toWorkItem(next);
            return { result: view, response: view };
          },
        }),
    );
  }

  async history(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    ctx: RequestContext,
  ): Promise<Awaited<ReturnType<PrismaService['auditEvent']['findMany']>>> {
    const { workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.WORK_ITEM_READ,
      ctx,
    );
    return this.prisma.auditEvent.findMany({
      where: { projectId, resourceType: 'work_item', resourceId: workItem.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}

export type { WorkItem };
