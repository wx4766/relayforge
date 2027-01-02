import { Injectable } from '@nestjs/common';
import type { Delivery, Prisma } from '@prisma/client';

/**
 * Transport boundary between "delivery is due" and "the recipient's durable
 * inbox entry exists". The default sink writes the InboxEntry atomically with
 * the delivery state transition; tests can inject a failing sink to exercise
 * retry, backoff and dead-letter behaviour.
 */
export interface DeliverySink {
  deliver(tx: Prisma.TransactionClient, delivery: Delivery): Promise<void>;
}

export const DELIVERY_SINK = Symbol('DELIVERY_SINK');

@Injectable()
export class PrismaDeliverySink implements DeliverySink {
  async deliver(tx: Prisma.TransactionClient, delivery: Delivery): Promise<void> {
    await tx.inboxEntry.upsert({
      where: { deliveryId: delivery.id },
      create: {
        projectId: delivery.projectId,
        deliveryId: delivery.id,
        messageId: delivery.messageId,
        recipientPrincipalId: delivery.recipientPrincipalId,
      },
      update: {},
    });
  }
}
