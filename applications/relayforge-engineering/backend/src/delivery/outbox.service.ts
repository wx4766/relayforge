import { Injectable } from '@nestjs/common';
import { type Prisma } from '@prisma/client';
import { OUTBOX_DEFAULTS } from '@relayforge/ack-core';
import { currentTraceId } from '../common/trace-context';
import { currentTraceparent } from '../observability/tracing';

export interface EnqueueMessageDispatchInput {
  projectId: string;
  messageId: string;
  /** Recipients frozen at send time; the dispatcher re-validates them at fan-out. */
  recipientPrincipalIds: string[];
  /** ADR-0013 trace id captured at enqueue time (defaults to the async trace context). */
  traceId?: string;
}

/** Transactional outbox writer (ADR-0005). Must be called with the business transaction client. */
@Injectable()
export class OutboxService {
  async enqueueMessageDispatch(
    tx: Prisma.TransactionClient,
    input: EnqueueMessageDispatchInput,
  ): Promise<void> {
    const recipientPrincipalIds = [...new Set(input.recipientPrincipalIds)].sort();
    const traceId = input.traceId ?? currentTraceId();
    // W3C context captured at enqueue time lets the worker's dispatch span join
    // the API request trace (RF-014). Absent when no tracing SDK is running.
    const traceparent = currentTraceparent();
    await tx.outboxEvent.create({
      data: {
        projectId: input.projectId,
        eventType: 'message.dispatch',
        aggregateType: 'message',
        aggregateId: input.messageId,
        payload: {
          messageId: input.messageId,
          recipientPrincipalIds,
          ...(traceId ? { traceId } : {}),
          ...(traceparent ? { traceparent } : {}),
        } as Prisma.InputJsonValue,
        maxAttempts: OUTBOX_DEFAULTS.maxAttempts,
      },
    });
  }
}
