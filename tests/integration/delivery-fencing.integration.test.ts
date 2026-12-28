import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface Claimed {
  id: string;
  leaseToken: string;
}

interface DeliveryInternals {
  claimOutboxEvents(batchSize: number, workerId: string): Promise<Claimed[]>;
  processOutboxEvent(id: string, leaseToken: string, workerId: string): Promise<void>;
  failOutboxEvent(id: string, error: unknown, leaseToken: string, workerId: string): Promise<void>;
  claimDeliveries(batchSize: number, workerId: string): Promise<Claimed[]>;
  attemptDelivery(id: string, leaseToken: string, workerId: string): Promise<void>;
  failDelivery(id: string, error: unknown, leaseToken: string, workerId: string): Promise<void>;
}

const EXPIRED_LOCK = () => new Date(Date.now() - 10 * 60 * 1000);

describe.skipIf(!testDatabaseUrl)('P1 RF-006 delivery/outbox lease token fencing', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;
  let internals: DeliveryInternals;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
    internals = delivery as unknown as DeliveryInternals;
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function newMessageWithOutbox(): Promise<{
    messageId: string;
    eventId: string;
    roomId: string;
  }> {
    const room = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Fencing room',
        memberPrincipalIds: [tenant.member.principalId],
      })
      .expect(201);
    const roomId = room.body.id as string;
    // Drain fixture backlog so the queue only holds our message.
    await delivery.runOnce({ workerId: 'drain-fixture' });
    const sent = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations/${roomId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'lease token fencing' } })
      .expect(201);
    const messageId = sent.body.id as string;
    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: messageId } });
    return { messageId, eventId: event.id, roomId };
  }

  it('rejects completion and failure from a stale claim even when workerId is reused', async () => {
    const { eventId } = await newMessageWithOutbox();

    // First claim by instance "shared-worker".
    const firstClaim = await internals.claimOutboxEvents(10, 'shared-worker');
    const first = firstClaim.find((item) => item.id === eventId);
    expect(first?.leaseToken).toBeTruthy();

    // Lease expires; a second claim with the SAME workerId label reclaims it.
    await prisma.outboxEvent.update({
      where: { id: eventId },
      data: { lockedAt: EXPIRED_LOCK() },
    });
    const secondClaim = await internals.claimOutboxEvents(10, 'shared-worker');
    const second = secondClaim.find((item) => item.id === eventId);
    expect(second?.leaseToken).toBeTruthy();
    expect(second!.leaseToken).not.toBe(first!.leaseToken);

    const claimedRow = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(claimedRow.leaseToken).toBe(second!.leaseToken);
    expect(claimedRow.lockedBy).toBe('shared-worker');

    // The old claim (same workerId, stale token) can neither complete nor fail.
    await internals.processOutboxEvent(eventId, first!.leaseToken, 'shared-worker');
    expect(await prisma.delivery.count({ where: { outboxEventId: eventId } })).toBe(0);
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status).toBe(
      'PROCESSING',
    );
    await internals.failOutboxEvent(
      eventId,
      new Error('stale worker failure'),
      first!.leaseToken,
      'shared-worker',
    );
    const afterStaleFailure = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    expect(afterStaleFailure.status).toBe('PROCESSING');
    expect(afterStaleFailure.attempts).toBe(0);
    expect(afterStaleFailure.leaseToken).toBe(second!.leaseToken);

    // The current claim completes and fans out deliveries once.
    await internals.processOutboxEvent(eventId, second!.leaseToken, 'shared-worker');
    const done = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(done.status).toBe('DONE');
    expect(done.leaseToken).toBeNull();
    const deliveries = await prisma.delivery.findMany({ where: { outboxEventId: eventId } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.status).toBe('PENDING');

    // Delivery fencing mirrors the outbox: claim -> expiry -> reclaim with new token.
    const deliveryId = deliveries[0]!.id;
    const firstDeliveryClaim = await internals.claimDeliveries(10, 'shared-worker');
    const dFirst = firstDeliveryClaim.find((item) => item.id === deliveryId);
    expect(dFirst?.leaseToken).toBeTruthy();
    await prisma.delivery.update({
      where: { id: deliveryId },
      data: { lockedAt: EXPIRED_LOCK() },
    });
    const secondDeliveryClaim = await internals.claimDeliveries(10, 'shared-worker');
    const dSecond = secondDeliveryClaim.find((item) => item.id === deliveryId);
    expect(dSecond?.leaseToken).toBeTruthy();
    expect(dSecond!.leaseToken).not.toBe(dFirst!.leaseToken);

    await internals.attemptDelivery(deliveryId, dFirst!.leaseToken, 'shared-worker');
    expect(await prisma.inboxEntry.count({ where: { deliveryId } })).toBe(0);
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).status).toBe(
      'DISPATCHING',
    );
    await internals.failDelivery(
      deliveryId,
      new Error('stale delivery failure'),
      dFirst!.leaseToken,
      'shared-worker',
    );
    const afterStaleDeliveryFailure = await prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
    });
    expect(afterStaleDeliveryFailure.status).toBe('DISPATCHING');
    expect(afterStaleDeliveryFailure.attemptCount).toBe(0);
    expect(afterStaleDeliveryFailure.lastError).toBeNull();

    await internals.attemptDelivery(deliveryId, dSecond!.leaseToken, 'shared-worker');
    const delivered = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.leaseToken).toBeNull();
    expect(delivered.attemptCount).toBe(1);
    expect(await prisma.inboxEntry.count({ where: { deliveryId } })).toBe(1);
  });

  it('refuses completion from an expired lease that has not been reclaimed and lets runOnce recover', async () => {
    const { eventId } = await newMessageWithOutbox();
    const claim = await internals.claimOutboxEvents(10, 'worker-a');
    const mine = claim.find((item) => item.id === eventId)!;
    await prisma.outboxEvent.update({
      where: { id: eventId },
      data: { lockedAt: EXPIRED_LOCK() },
    });
    // Lease expired but nobody reclaimed yet: the slow claim must not complete.
    await internals.processOutboxEvent(eventId, mine.leaseToken, 'worker-a');
    expect(await prisma.delivery.count({ where: { outboxEventId: eventId } })).toBe(0);
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status).toBe(
      'PROCESSING',
    );

    // runOnce with the same worker label reclaims via a fresh token and drains.
    const summary = await delivery.runOnce({ workerId: 'worker-a' });
    expect(summary.eventsProcessed).toBe(1);
    expect(summary.deliveriesProcessed).toBe(1);
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status).toBe(
      'DONE',
    );
    expect(await prisma.inboxEntry.count()).toBeGreaterThanOrEqual(1);
  });
});
