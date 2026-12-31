import { Injectable, HttpStatus } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ListDeadLettersQueryDto, ReplayDeadLettersDto } from './dto/ops.dto';

const DEFAULT_DEAD_LETTER_LIMIT = 50;

export interface DeadLetterOutboxView {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  availableAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeadLetterDeliveryView {
  id: string;
  messageId: string;
  recipientPrincipalId: string;
  outboxEventId: string | null;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  availableAt: Date;
  createdAt: Date;
  deadLetteredAt: Date | null;
  updatedAt: Date;
}

export interface DeadLetterListView {
  projectId: string;
  limit: number;
  counts: { outboxEvents: number; deliveries: number };
  outboxEvents: DeadLetterOutboxView[];
  deliveries: DeadLetterDeliveryView[];
}

export interface ReplaySkippedItem {
  kind: 'OUTBOX' | 'DELIVERY';
  id: string;
  reason: 'NOT_FOUND' | 'NOT_DEAD_LETTER';
}

export interface ReplayDeadLettersResult {
  projectId: string;
  replayedOutboxEvents: number;
  replayedDeliveries: number;
  skipped: ReplaySkippedItem[];
}

function uniqueIds(ids: string[] | undefined): string[] {
  return [...new Set(ids ?? [])];
}

/**
 * Operational dead-letter queue surface (P1-4).
 *
 * Dead-lettered outbox events and deliveries are terminal until an operator
 * explicitly replays them. Replay is human-only (`ack.ops.manage`), scoped to
 * one project, idempotent through `Idempotency-Key`, guarded by a
 * `status = 'DEAD_LETTER'` update fence (concurrent replays cannot double
 * reset) and audited per replayed row.
 */
@Injectable()
export class OpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async listDeadLetters(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListDeadLettersQueryDto,
    ctx: RequestContext,
  ): Promise<DeadLetterListView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.OPS_MANAGE, ctx);
    const limit = query.limit ?? DEFAULT_DEAD_LETTER_LIMIT;
    const [outboxCount, deliveryCount, outboxRows, deliveryRows] = await Promise.all([
      this.prisma.outboxEvent.count({
        where: { projectId: scope.project.id, status: 'DEAD_LETTER' },
      }),
      this.prisma.delivery.count({
        where: { projectId: scope.project.id, status: 'DEAD_LETTER' },
      }),
      this.prisma.outboxEvent.findMany({
        where: { projectId: scope.project.id, status: 'DEAD_LETTER' },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: limit,
        select: {
          id: true,
          eventType: true,
          aggregateType: true,
          aggregateId: true,
          attempts: true,
          maxAttempts: true,
          lastError: true,
          availableAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.delivery.findMany({
        where: { projectId: scope.project.id, status: 'DEAD_LETTER' },
        orderBy: [{ deadLetteredAt: 'asc' }, { id: 'asc' }],
        take: limit,
        select: {
          id: true,
          messageId: true,
          recipientPrincipalId: true,
          outboxEventId: true,
          attemptCount: true,
          maxAttempts: true,
          lastError: true,
          availableAt: true,
          createdAt: true,
          deadLetteredAt: true,
          updatedAt: true,
        },
      }),
    ]);
    return {
      projectId: scope.project.id,
      limit,
      counts: { outboxEvents: outboxCount, deliveries: deliveryCount },
      outboxEvents: outboxRows,
      deliveries: deliveryRows,
    };
  }

  async replayDeadLetters(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: ReplayDeadLettersDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ReplayDeadLettersResult> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.OPS_MANAGE, ctx);
    const outboxIds = uniqueIds(dto.outboxEventIds);
    const deliveryIds = uniqueIds(dto.deliveryIds);
    if (outboxIds.length === 0 && deliveryIds.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'At least one outboxEventIds or deliveryIds entry is required',
      );
    }
    const key = this.idempotency.normalizeKey(rawKey);
    const requestHash = this.idempotency.hashRequest({
      projectId: scope.project.id,
      outboxEventIds: outboxIds,
      deliveryIds,
    });
    return this.idempotency.execute<ReplayDeadLettersResult>({
      actor,
      scope: `POST /api/v1/projects/${scope.project.id}/ops/dead-letters/replay`,
      key,
      requestHash,
      responseStatus: HttpStatus.OK,
      handler: async (tx) => {
        const now = new Date();
        const skipped: ReplaySkippedItem[] = [];
        let replayedOutboxEvents = 0;
        let replayedDeliveries = 0;

        for (const id of outboxIds) {
          const event = await tx.outboxEvent.findFirst({
            where: { id, projectId: scope.project.id },
            select: { id: true, status: true, eventType: true, attempts: true, lastError: true },
          });
          if (!event) {
            skipped.push({ kind: 'OUTBOX', id, reason: 'NOT_FOUND' });
            continue;
          }
          if (event.status !== 'DEAD_LETTER') {
            skipped.push({ kind: 'OUTBOX', id, reason: 'NOT_DEAD_LETTER' });
            continue;
          }
          const updated = await tx.outboxEvent.updateMany({
            where: { id, projectId: scope.project.id, status: 'DEAD_LETTER' },
            data: {
              status: 'PENDING',
              attempts: 0,
              availableAt: now,
              lockedAt: null,
              lockedBy: null,
              leaseToken: null,
              lastError: null,
              processedAt: null,
            },
          });
          if (updated.count !== 1) {
            skipped.push({ kind: 'OUTBOX', id, reason: 'NOT_DEAD_LETTER' });
            continue;
          }
          replayedOutboxEvents += 1;
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId: scope.project.id,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED,
            resourceType: 'outbox_event',
            resourceId: event.id,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: {
              kind: 'outbox_event',
              eventType: event.eventType,
              previousAttempts: event.attempts,
              previousLastError: event.lastError,
            },
          });
        }

        for (const id of deliveryIds) {
          const delivery = await tx.delivery.findFirst({
            where: { id, projectId: scope.project.id },
            select: {
              id: true,
              status: true,
              messageId: true,
              recipientPrincipalId: true,
              attemptCount: true,
              lastError: true,
            },
          });
          if (!delivery) {
            skipped.push({ kind: 'DELIVERY', id, reason: 'NOT_FOUND' });
            continue;
          }
          if (delivery.status !== 'DEAD_LETTER') {
            skipped.push({ kind: 'DELIVERY', id, reason: 'NOT_DEAD_LETTER' });
            continue;
          }
          const updated = await tx.delivery.updateMany({
            where: { id, projectId: scope.project.id, status: 'DEAD_LETTER' },
            data: {
              status: 'PENDING',
              attemptCount: 0,
              availableAt: now,
              lockedAt: null,
              lockedBy: null,
              leaseToken: null,
              lastError: null,
              deadLetteredAt: null,
            },
          });
          if (updated.count !== 1) {
            skipped.push({ kind: 'DELIVERY', id, reason: 'NOT_DEAD_LETTER' });
            continue;
          }
          replayedDeliveries += 1;
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId: scope.project.id,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED,
            resourceType: 'delivery',
            resourceId: delivery.id,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: {
              kind: 'delivery',
              messageId: delivery.messageId,
              recipientPrincipalId: delivery.recipientPrincipalId,
              previousAttempts: delivery.attemptCount,
              previousLastError: delivery.lastError,
            },
          });
        }

        const result: ReplayDeadLettersResult = {
          projectId: scope.project.id,
          replayedOutboxEvents,
          replayedDeliveries,
          skipped,
        };
        return { result, response: result };
      },
    });
  }
}
