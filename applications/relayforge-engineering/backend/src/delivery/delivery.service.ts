import { Inject, Injectable, Logger } from '@nestjs/common';
import { AUDIT_ACTIONS, OUTBOX_DEFAULTS, PERMISSIONS } from '@relayforge/ack-core';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { filterAuthorizedRecipients } from '../common/collaborators';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toDelivery } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { deliveryRetryDelaySeconds, truncateError } from './backoff';
import { DELIVERY_SINK, type DeliverySink } from './delivery-sink';

export type DeliveryView = ReturnType<typeof toDelivery>;

export interface DeliveryList {
  items: DeliveryView[];
  total: number;
}

export interface DispatchSummary {
  eventsClaimed: number;
  eventsProcessed: number;
  eventsFailed: number;
  deliveriesProcessed: number;
  deliveriesFailed: number;
}

interface MessageDispatchPayload {
  messageId: string;
  recipientPrincipalIds: string[];
  traceId?: string;
}

const DEFAULT_MAX_ROUNDS = 50;
const FANOUT_CHUNK_SIZE = 100;

function parseDispatchPayload(payload: unknown): MessageDispatchPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Outbox payload must be a JSON object');
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.messageId !== 'string' || record.messageId.length === 0) {
    throw new Error('Outbox payload is missing messageId');
  }
  if (
    !Array.isArray(record.recipientPrincipalIds) ||
    record.recipientPrincipalIds.some((id) => typeof id !== 'string')
  ) {
    throw new Error('Outbox payload recipientPrincipalIds must be a string array');
  }
  return {
    messageId: record.messageId,
    recipientPrincipalIds: record.recipientPrincipalIds as string[],
    ...(typeof record.traceId === 'string' && record.traceId.length > 0
      ? { traceId: record.traceId }
      : {}),
  };
}

/**
 * Outbox dispatcher and delivery state machine (M3-01 / M3-02 / M3-04).
 *
 * Both queues are claimed with SELECT ... FOR UPDATE SKIP LOCKED so multiple
 * workers can cooperate without double-processing. Every state transition is
 * guarded and all side effects of processing one event or delivery happen in a
 * single transaction; a crashed worker leaves either the old state or the new
 * one, never a half-written fan-out.
 */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    @Inject(DELIVERY_SINK) private readonly sink: DeliverySink,
  ) {}

  /**
   * Processes due outbox events and due deliveries once. Runs both stages until
   * no due work remains in the current snapshot (bounded by maxRounds).
   */
  async runOnce(
    options: {
      eventBatchSize?: number;
      deliveryBatchSize?: number;
      workerId?: string;
      maxRounds?: number;
    } = {},
  ): Promise<DispatchSummary> {
    const workerId = options.workerId ?? `worker-${process.pid}`;
    const eventBatchSize = options.eventBatchSize ?? OUTBOX_DEFAULTS.batchSize;
    const deliveryBatchSize = options.deliveryBatchSize ?? OUTBOX_DEFAULTS.batchSize;
    const summary: DispatchSummary = {
      eventsClaimed: 0,
      eventsProcessed: 0,
      eventsFailed: 0,
      deliveriesProcessed: 0,
      deliveriesFailed: 0,
    };

    const eventIds = await this.claimOutboxEvents(eventBatchSize, workerId);
    summary.eventsClaimed = eventIds.length;
    for (const id of eventIds) {
      try {
        await this.processOutboxEvent(id, workerId);
        summary.eventsProcessed += 1;
      } catch (error) {
        summary.eventsFailed += 1;
        await this.failOutboxEvent(id, error, workerId);
      }
    }

    const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
    for (let round = 0; round < maxRounds; round += 1) {
      const deliveryIds = await this.claimDeliveries(deliveryBatchSize, workerId);
      if (deliveryIds.length === 0) break;
      for (const id of deliveryIds) {
        try {
          await this.attemptDelivery(id, workerId);
          summary.deliveriesProcessed += 1;
        } catch (error) {
          summary.deliveriesFailed += 1;
          await this.failDelivery(id, error, workerId);
        }
      }
      if (deliveryIds.length < deliveryBatchSize) break;
    }
    return summary;
  }

  private async claimOutboxEvents(batchSize: number, workerId: string): Promise<string[]> {
    const staleBefore = new Date(Date.now() - OUTBOX_DEFAULTS.leaseSeconds * 1000);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS id
        FROM "outbox_events"
        WHERE (
          ("status"::text IN ('PENDING', 'RETRY') AND "available_at" <= NOW())
          OR (
            "status"::text = 'PROCESSING'
            AND ("locked_at" IS NULL OR "locked_at" < ${staleBefore})
          )
        )
        ORDER BY "created_at" ASC, "id" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `;
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return [];
      await tx.outboxEvent.updateMany({
        where: { id: { in: ids } },
        data: { status: 'PROCESSING', lockedAt: new Date(), lockedBy: workerId },
      });
      return ids;
    });
  }

  private async processOutboxEvent(eventId: string, workerId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const event = await tx.outboxEvent.findUnique({ where: { id: eventId } });
      if (!event) return;
      // Fencing: only the worker holding the current lease may finish this event.
      if (event.status !== 'PROCESSING' || event.lockedBy !== workerId) return;
      if (event.eventType !== 'message.dispatch') {
        throw new Error(`Unsupported outbox event type: ${event.eventType}`);
      }
      const payload = parseDispatchPayload(event.payload);
      const message = await tx.message.findUnique({ where: { id: payload.messageId } });
      if (!message || message.projectId !== event.projectId) {
        throw new Error('Outbox event references a message that does not exist in its project');
      }
      const recipients = await filterAuthorizedRecipients(
        tx,
        message,
        payload.recipientPrincipalIds,
      );
      for (let offset = 0; offset < recipients.length; offset += FANOUT_CHUNK_SIZE) {
        const chunk = recipients.slice(offset, offset + FANOUT_CHUNK_SIZE);
        await tx.delivery.createMany({
          data: chunk.map((recipientPrincipalId) => ({
            projectId: event.projectId,
            messageId: message.id,
            recipientPrincipalId,
            outboxEventId: event.id,
          })),
          skipDuplicates: true,
        });
      }
      await tx.outboxEvent.updateMany({
        where: { id: event.id, status: 'PROCESSING', lockedBy: workerId },
        data: {
          status: 'DONE',
          processedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
    });
  }

  private async failOutboxEvent(eventId: string, error: unknown, workerId: string): Promise<void> {
    const message = truncateError(error);
    try {
      await this.prisma.$transaction(async (tx) => {
        const event = await tx.outboxEvent.findUnique({ where: { id: eventId } });
        if (!event) return;
        // A slow worker that lost its lease must never overwrite the state of
        // the worker that reclaimed the event.
        if (event.status !== 'PROCESSING' || event.lockedBy !== workerId) return;
        const attempts = event.attempts + 1;
        if (attempts >= event.maxAttempts) {
          const updated = await tx.outboxEvent.updateMany({
            where: { id: eventId, status: 'PROCESSING', lockedBy: workerId },
            data: {
              attempts,
              status: 'DEAD_LETTER',
              lastError: message,
              lockedAt: null,
              lockedBy: null,
            },
          });
          if (updated.count !== 1) return;
          const project = await tx.project.findUnique({
            where: { id: event.projectId },
            select: { organizationId: true },
          });
          await this.audit.record({
            client: tx,
            organizationId: project?.organizationId ?? null,
            projectId: event.projectId,
            action: AUDIT_ACTIONS.OUTBOX_EVENT_DEAD_LETTERED,
            resourceType: 'outbox_event',
            resourceId: event.id,
            outcome: 'FAILURE',
            metadata: {
              eventType: event.eventType,
              attempts,
              error: message,
            },
          });
        } else {
          const delay = deliveryRetryDelaySeconds(attempts);
          await tx.outboxEvent.updateMany({
            where: { id: eventId, status: 'PROCESSING', lockedBy: workerId },
            data: {
              attempts,
              status: 'RETRY',
              availableAt: new Date(Date.now() + delay * 1000),
              lastError: message,
              lockedAt: null,
              lockedBy: null,
            },
          });
        }
      });
    } catch (failureError) {
      this.logger.error(
        `Failed to record outbox failure for ${eventId}`,
        failureError instanceof Error ? failureError.stack : String(failureError),
      );
    }
  }

  private async claimDeliveries(batchSize: number, workerId: string): Promise<string[]> {
    const staleBefore = new Date(Date.now() - OUTBOX_DEFAULTS.leaseSeconds * 1000);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id"::text AS id
        FROM "deliveries"
        WHERE (
          ("status"::text IN ('PENDING', 'RETRY') AND "available_at" <= NOW())
          OR (
            "status"::text = 'DISPATCHING'
            AND ("locked_at" IS NULL OR "locked_at" < ${staleBefore})
          )
        )
        ORDER BY "created_at" ASC, "id" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `;
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return [];
      await tx.delivery.updateMany({
        where: { id: { in: ids } },
        data: { status: 'DISPATCHING', lockedAt: new Date(), lockedBy: workerId },
      });
      return ids;
    });
  }

  private async attemptDelivery(deliveryId: string, workerId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const delivery = await tx.delivery.findUnique({ where: { id: deliveryId } });
      if (!delivery || delivery.status !== 'DISPATCHING' || delivery.lockedBy !== workerId) {
        return;
      }
      await this.sink.deliver(tx, delivery);
      const updated = await tx.delivery.updateMany({
        where: { id: delivery.id, status: 'DISPATCHING', lockedBy: workerId },
        data: {
          status: 'DELIVERED',
          attemptCount: { increment: 1 },
          deliveredAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
      if (updated.count !== 1) {
        // Lease was reclaimed while the transport was running: roll back the
        // inbox write so the new lease owner performs the delivery cleanly.
        throw new Error('Delivery lease lost before completion');
      }
    });
  }

  private async failDelivery(deliveryId: string, error: unknown, workerId: string): Promise<void> {
    const message = truncateError(error);
    try {
      await this.prisma.$transaction(async (tx) => {
        const delivery = await tx.delivery.findUnique({
          where: { id: deliveryId },
          include: { project: { select: { organizationId: true } } },
        });
        if (!delivery) return;
        // Fencing: ignore late failures from a worker whose lease was reclaimed.
        if (delivery.status !== 'DISPATCHING' || delivery.lockedBy !== workerId) return;
        const attempts = delivery.attemptCount + 1;
        if (attempts >= delivery.maxAttempts) {
          const updated = await tx.delivery.updateMany({
            where: { id: delivery.id, status: 'DISPATCHING', lockedBy: workerId },
            data: {
              attemptCount: attempts,
              status: 'DEAD_LETTER',
              lastError: message,
              lockedAt: null,
              lockedBy: null,
              deadLetteredAt: new Date(),
            },
          });
          if (updated.count !== 1) return;
          await this.audit.record({
            client: tx,
            organizationId: delivery.project.organizationId,
            projectId: delivery.projectId,
            action: AUDIT_ACTIONS.DELIVERY_DEAD_LETTERED,
            resourceType: 'delivery',
            resourceId: delivery.id,
            outcome: 'FAILURE',
            metadata: {
              messageId: delivery.messageId,
              recipientPrincipalId: delivery.recipientPrincipalId,
              attemptCount: attempts,
              error: message,
            },
          });
        } else {
          const delay = deliveryRetryDelaySeconds(attempts);
          const updated = await tx.delivery.updateMany({
            where: { id: delivery.id, status: 'DISPATCHING', lockedBy: workerId },
            data: {
              attemptCount: attempts,
              status: 'RETRY',
              availableAt: new Date(Date.now() + delay * 1000),
              lastError: message,
              lockedAt: null,
              lockedBy: null,
            },
          });
          if (updated.count !== 1) return;
          await this.audit.record({
            client: tx,
            organizationId: delivery.project.organizationId,
            projectId: delivery.projectId,
            action: AUDIT_ACTIONS.DELIVERY_RETRY_SCHEDULED,
            resourceType: 'delivery',
            resourceId: delivery.id,
            outcome: 'FAILURE',
            metadata: {
              messageId: delivery.messageId,
              recipientPrincipalId: delivery.recipientPrincipalId,
              attemptCount: attempts,
              retryDelaySeconds: delay,
              error: message,
            },
          });
        }
      });
    } catch (failureError) {
      this.logger.error(
        `Failed to record delivery failure for ${deliveryId}`,
        failureError instanceof Error ? failureError.stack : String(failureError),
      );
    }
  }

  async listMessageDeliveries(
    actor: AuthenticatedPrincipal,
    projectId: string,
    messageId: string,
    ctx: RequestContext,
  ): Promise<DeliveryList> {
    await this.policy.requireMessageAccess(
      actor,
      projectId,
      messageId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    const rows = await this.prisma.delivery.findMany({
      where: { projectId, messageId },
      include: { recipient: true },
      orderBy: { recipientPrincipalId: 'asc' },
    });
    return {
      items: rows.map((row) => toDelivery(row, row.recipient)),
      total: rows.length,
    };
  }
}
