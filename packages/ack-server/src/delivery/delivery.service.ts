import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { AUDIT_ACTIONS, OUTBOX_DEFAULTS, PERMISSIONS } from '@relayforge/ack-core';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { filterAuthorizedRecipients } from '../common/collaborators';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toDelivery } from '../common/serializers';
import { runWithTraceContext, type SpanLinkContext } from '../common/trace-context';
import {
  recordDeliveryAttempt,
  recordDeliveryDeadLetter,
  recordDeliveryRetry,
  recordOutboxEvent,
} from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { parseTraceparent } from '../observability/traceparent';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { deliveryRetryDelaySeconds, truncateError } from './backoff';
import { DELIVERY_SINK, type DeliverySink } from './delivery-sink';

export type DeliveryView = ReturnType<typeof toDelivery>;

export interface DeliveryList {
  items: DeliveryView[];
  total: number;
}

export interface ClaimedItem {
  id: string;
  leaseToken: string;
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
  traceparent?: string;
}

interface ClaimedOutboxItem extends ClaimedItem {
  eventType: string;
  projectId: string;
  payload: unknown;
}

interface DispatchTrace {
  traceId?: string;
  parent?: SpanLinkContext;
  messageId?: string;
}

type FailureOutcome = 'retry' | 'dead_letter' | 'ignored';

const DEFAULT_MAX_ROUNDS = 50;
const FANOUT_CHUNK_SIZE = 100;

/** Extracts tracing correlation from an outbox payload without trusting its shape. */
function dispatchTraceFromPayload(payload: unknown): DispatchTrace {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {};
  const record = payload as Record<string, unknown>;
  const traceId =
    typeof record.traceId === 'string' && record.traceId.length > 0 ? record.traceId : undefined;
  const parent =
    typeof record.traceparent === 'string' ? parseTraceparent(record.traceparent) : undefined;
  const messageId =
    typeof record.messageId === 'string' && record.messageId.length > 0
      ? record.messageId
      : undefined;
  return {
    ...(traceId ? { traceId } : {}),
    ...(parent ? { parent } : {}),
    ...(messageId ? { messageId } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves the outbox/delivery lease duration from WORKER_LEASE_SECONDS.
 * Invalid or out-of-range values fall back to OUTBOX_DEFAULTS.leaseSeconds so
 * a misconfigured deployment can neither stall recovery for minutes nor cause
 * constant lease churn. */
export function resolveWorkerLeaseSeconds(
  raw: string | undefined,
  fallback: number = OUTBOX_DEFAULTS.leaseSeconds,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 5 || parsed > 300) return fallback;
  return parsed;
}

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
    ...(typeof record.traceparent === 'string' && record.traceparent.length > 0
      ? { traceparent: record.traceparent }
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

    const claimedEvents = await this.claimOutboxEvents(eventBatchSize, workerId);
    summary.eventsClaimed = claimedEvents.length;
    for (const claimed of claimedEvents) {
      const dispatch = dispatchTraceFromPayload(claimed.payload);
      await runWithTraceContext({ traceId: dispatch.traceId ?? '', requestId: workerId }, () =>
        withSpan(
          'message.dispatch',
          {
            kind: SpanKind.CONSUMER,
            ...(dispatch.parent ? { parent: dispatch.parent } : {}),
            attributes: {
              'messaging.system': 'relayforge',
              'messaging.operation.type': 'process',
              'messaging.message.id': dispatch.messageId ?? claimed.id,
              'relayforge.outbox_event_id': claimed.id,
              'relayforge.event_type': claimed.eventType,
              'relayforge.project_id': claimed.projectId,
            },
          },
          async (span) => {
            try {
              await this.processOutboxEvent(claimed.id, claimed.leaseToken, workerId);
              summary.eventsProcessed += 1;
              recordOutboxEvent(claimed.eventType, 'processed');
              span.setAttribute('relayforge.outcome', 'processed');
            } catch (error) {
              summary.eventsFailed += 1;
              if (span.isRecording()) {
                span.recordException(error instanceof Error ? error : String(error));
                span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage(error) });
              }
              const outcome = await this.failOutboxEvent(
                claimed.id,
                error,
                claimed.leaseToken,
                workerId,
              );
              recordOutboxEvent(
                claimed.eventType,
                outcome === 'dead_letter' ? 'dead_letter' : 'failed',
              );
              span.setAttribute('relayforge.outcome', outcome);
            }
          },
        ),
      );
    }

    const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
    for (let round = 0; round < maxRounds; round += 1) {
      const claimedDeliveries = await this.claimDeliveries(deliveryBatchSize, workerId);
      if (claimedDeliveries.length === 0) break;
      for (const claimed of claimedDeliveries) {
        try {
          await this.attemptDelivery(claimed.id, claimed.leaseToken, workerId);
          summary.deliveriesProcessed += 1;
        } catch (error) {
          summary.deliveriesFailed += 1;
          recordDeliveryAttempt('failure');
          await this.failDelivery(claimed.id, error, claimed.leaseToken, workerId);
        }
      }
      if (claimedDeliveries.length < deliveryBatchSize) break;
    }
    return summary;
  }

  private leaseCutoff(): Date {
    const leaseSeconds = resolveWorkerLeaseSeconds(process.env.WORKER_LEASE_SECONDS);
    return new Date(Date.now() - leaseSeconds * 1000);
  }

  private async claimOutboxEvents(
    batchSize: number,
    workerId: string,
  ): Promise<ClaimedOutboxItem[]> {
    const staleBefore = this.leaseCutoff();
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; eventType: string; projectId: string; payload: unknown }[]
      >`
        SELECT "id"::text AS id, "event_type" AS "eventType", "project_id"::text AS "projectId",
               "payload"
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
      const claimed: ClaimedOutboxItem[] = [];
      for (const row of rows) {
        // Every claim gets a fresh random lease token. Even if the same
        // workerId value is reused by another process, an old claim can never
        // complete or fail the new lease.
        const leaseToken = randomUUID();
        await tx.outboxEvent.updateMany({
          where: { id: row.id },
          data: { status: 'PROCESSING', lockedAt: now, lockedBy: workerId, leaseToken },
        });
        claimed.push({
          id: row.id,
          leaseToken,
          eventType: row.eventType,
          projectId: row.projectId,
          payload: row.payload,
        });
      }
      return claimed;
    });
  }

  private async processOutboxEvent(
    eventId: string,
    leaseToken: string,
    workerId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const event = await tx.outboxEvent.findUnique({ where: { id: eventId } });
      if (!event) return;
      // Fencing: only the claim holding the current, unexpired lease token may
      // finish this event. `lockedBy` is never trusted for fencing.
      if (
        event.status !== 'PROCESSING' ||
        event.leaseToken !== leaseToken ||
        !event.lockedAt ||
        event.lockedAt.getTime() < this.leaseCutoff().getTime()
      ) {
        return;
      }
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
      const updated = await tx.outboxEvent.updateMany({
        where: {
          id: event.id,
          status: 'PROCESSING',
          leaseToken,
          lockedAt: { gte: this.leaseCutoff() },
        },
        data: {
          status: 'DONE',
          processedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          leaseToken: null,
          lastError: null,
        },
      });
      if (updated.count !== 1) {
        // Lease was reclaimed while processing: roll back the fan-out so the
        // new lease owner performs it exactly with its own token.
        throw new Error('Outbox lease lost before completion');
      }
      void workerId;
    });
  }

  private async failOutboxEvent(
    eventId: string,
    error: unknown,
    leaseToken: string,
    workerId: string,
  ): Promise<FailureOutcome> {
    const message = truncateError(error);
    try {
      return await this.prisma.$transaction(async (tx): Promise<FailureOutcome> => {
        const event = await tx.outboxEvent.findUnique({ where: { id: eventId } });
        if (!event) return 'ignored';
        // A slow worker that lost its lease (token mismatch, expired lease or
        // different status) must never overwrite the state of a newer claim.
        if (
          event.status !== 'PROCESSING' ||
          event.leaseToken !== leaseToken ||
          !event.lockedAt ||
          event.lockedAt.getTime() < this.leaseCutoff().getTime()
        ) {
          return 'ignored';
        }
        const guard = {
          id: eventId,
          status: 'PROCESSING' as const,
          leaseToken,
          lockedAt: { gte: this.leaseCutoff() },
        };
        const attempts = event.attempts + 1;
        if (attempts >= event.maxAttempts) {
          const updated = await tx.outboxEvent.updateMany({
            where: guard,
            data: {
              attempts,
              status: 'DEAD_LETTER',
              lastError: message,
              lockedAt: null,
              lockedBy: null,
              leaseToken: null,
            },
          });
          if (updated.count !== 1) return 'ignored';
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
              workerId,
            },
          });
          return 'dead_letter';
        }
        const delay = deliveryRetryDelaySeconds(attempts);
        const updated = await tx.outboxEvent.updateMany({
          where: guard,
          data: {
            attempts,
            status: 'RETRY',
            availableAt: new Date(Date.now() + delay * 1000),
            lastError: message,
            lockedAt: null,
            lockedBy: null,
            leaseToken: null,
          },
        });
        return updated.count === 1 ? 'retry' : 'ignored';
      });
    } catch (failureError) {
      this.logger.error(
        `Failed to record outbox failure for ${eventId}`,
        failureError instanceof Error ? failureError.stack : String(failureError),
      );
      return 'ignored';
    }
  }

  private async claimDeliveries(batchSize: number, workerId: string): Promise<ClaimedItem[]> {
    const staleBefore = this.leaseCutoff();
    const now = new Date();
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
      const claimed: ClaimedItem[] = [];
      for (const row of rows) {
        const leaseToken = randomUUID();
        await tx.delivery.updateMany({
          where: { id: row.id },
          data: { status: 'DISPATCHING', lockedAt: now, lockedBy: workerId, leaseToken },
        });
        claimed.push({ id: row.id, leaseToken });
      }
      return claimed;
    });
  }

  private async attemptDelivery(
    deliveryId: string,
    leaseToken: string,
    workerId: string,
  ): Promise<void> {
    const delivered = await this.prisma.$transaction(async (tx): Promise<boolean> => {
      const delivery = await tx.delivery.findUnique({
        where: { id: deliveryId },
        include: { outboxEvent: { select: { payload: true } } },
      });
      if (
        !delivery ||
        delivery.status !== 'DISPATCHING' ||
        delivery.leaseToken !== leaseToken ||
        !delivery.lockedAt ||
        delivery.lockedAt.getTime() < this.leaseCutoff().getTime()
      ) {
        return false;
      }
      const dispatch = dispatchTraceFromPayload(delivery.outboxEvent?.payload);
      return runWithTraceContext(
        { traceId: dispatch.traceId ?? dispatch.parent?.traceId ?? '', requestId: workerId },
        () =>
          withSpan(
            'delivery.attempt',
            {
              kind: SpanKind.CONSUMER,
              ...(dispatch.parent ? { parent: dispatch.parent } : {}),
              attributes: {
                'messaging.system': 'relayforge',
                'messaging.operation.type': 'deliver',
                'messaging.message.id': delivery.messageId,
                'relayforge.delivery_id': delivery.id,
                'relayforge.project_id': delivery.projectId,
                'relayforge.recipient_principal_id': delivery.recipientPrincipalId,
                'relayforge.attempt_number': delivery.attemptCount + 1,
              },
            },
            async (span) => {
              await this.sink.deliver(tx, delivery);
              const updated = await tx.delivery.updateMany({
                where: {
                  id: delivery.id,
                  status: 'DISPATCHING',
                  leaseToken,
                  lockedAt: { gte: this.leaseCutoff() },
                },
                data: {
                  status: 'DELIVERED',
                  attemptCount: { increment: 1 },
                  deliveredAt: new Date(),
                  lockedAt: null,
                  lockedBy: null,
                  leaseToken: null,
                  lastError: null,
                },
              });
              if (updated.count !== 1) {
                // Lease was reclaimed while the transport was running: roll back the
                // inbox write so the new lease owner performs the delivery cleanly.
                throw new Error('Delivery lease lost before completion');
              }
              span.setAttribute('relayforge.outcome', 'success');
              return true;
            },
          ),
      );
    });
    if (delivered) recordDeliveryAttempt('success');
  }

  private async failDelivery(
    deliveryId: string,
    error: unknown,
    leaseToken: string,
    workerId: string,
  ): Promise<FailureOutcome> {
    const message = truncateError(error);
    try {
      const outcome = await this.prisma.$transaction(async (tx): Promise<FailureOutcome> => {
        const delivery = await tx.delivery.findUnique({
          where: { id: deliveryId },
          include: { project: { select: { organizationId: true } } },
        });
        if (!delivery) return 'ignored';
        // Fencing: ignore late failures from any claim that no longer owns the
        // unexpired lease token (even if it reuses the same workerId).
        if (
          delivery.status !== 'DISPATCHING' ||
          delivery.leaseToken !== leaseToken ||
          !delivery.lockedAt ||
          delivery.lockedAt.getTime() < this.leaseCutoff().getTime()
        ) {
          return 'ignored';
        }
        const guard = {
          id: delivery.id,
          status: 'DISPATCHING' as const,
          leaseToken,
          lockedAt: { gte: this.leaseCutoff() },
        };
        const attempts = delivery.attemptCount + 1;
        if (attempts >= delivery.maxAttempts) {
          const updated = await tx.delivery.updateMany({
            where: guard,
            data: {
              attemptCount: attempts,
              status: 'DEAD_LETTER',
              lastError: message,
              lockedAt: null,
              lockedBy: null,
              leaseToken: null,
              deadLetteredAt: new Date(),
            },
          });
          if (updated.count !== 1) return 'ignored';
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
              workerId,
            },
          });
          return 'dead_letter';
        }
        const delay = deliveryRetryDelaySeconds(attempts);
        const updated = await tx.delivery.updateMany({
          where: guard,
          data: {
            attemptCount: attempts,
            status: 'RETRY',
            availableAt: new Date(Date.now() + delay * 1000),
            lastError: message,
            lockedAt: null,
            lockedBy: null,
            leaseToken: null,
          },
        });
        if (updated.count !== 1) return 'ignored';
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
            workerId,
          },
        });
        return 'retry';
      });
      if (outcome === 'dead_letter') recordDeliveryDeadLetter();
      if (outcome === 'retry') recordDeliveryRetry();
      return outcome;
    } catch (failureError) {
      this.logger.error(
        `Failed to record delivery failure for ${deliveryId}`,
        failureError instanceof Error ? failureError.stack : String(failureError),
      );
      return 'ignored';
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
