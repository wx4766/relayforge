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
  claimDeliveries(batchSize: number, workerId: string): Promise<Claimed[]>;
  attemptDelivery(id: string, leaseToken: string, workerId: string): Promise<void>;
}

describe.skipIf(!testDatabaseUrl)(
  'P0-02 multi-worker fencing, redelivery and fan-out consistency',
  () => {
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
      await delivery.runOnce({ workerId: 'drain-fixture' });
    });

    afterAll(async () => {
      await app.close();
      await prisma.$disconnect();
    });

    async function publishGroupMessage(text: string): Promise<string> {
      const sent = await api(app)
        .post(
          `/api/v1/projects/${tenant.projectId}/conversations/${tenant.conversationId}/messages`,
        )
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text } })
        .expect(201);
      return sent.body.id as string;
    }

    it('lets concurrent workers claim each outbox event and delivery exactly once', async () => {
      const messageIds = await Promise.all(
        Array.from({ length: 12 }, (_, index) => publishGroupMessage(`race-${index}`)),
      );
      const expectedEvents = await prisma.outboxEvent.findMany({
        where: { aggregateId: { in: messageIds } },
        select: { id: true },
      });
      expect(expectedEvents).toHaveLength(12);

      // Two workers claim the same snapshot concurrently. FOR UPDATE SKIP LOCKED
      // must partition the rows so no event appears in both claim sets.
      const [wA, wB] = await Promise.all([
        internals.claimOutboxEvents(50, 'worker-a'),
        internals.claimOutboxEvents(50, 'worker-b'),
      ]);
      const claimedIds = [...wA, ...wB].map((item) => item.id);
      expect(new Set(claimedIds).size).toBe(claimedIds.length);
      expect(claimedIds.sort()).toEqual(expectedEvents.map((event) => event.id).sort());

      await Promise.all([
        ...wA.map((item) => internals.processOutboxEvent(item.id, item.leaseToken, 'worker-a')),
        ...wB.map((item) => internals.processOutboxEvent(item.id, item.leaseToken, 'worker-b')),
      ]);
      expect(
        await prisma.outboxEvent.count({
          where: { id: { in: expectedEvents.map((event) => event.id) }, status: 'DONE' },
        }),
      ).toBe(12);

      const deliveries = await prisma.delivery.findMany({
        where: { messageId: { in: messageIds } },
        select: { id: true },
      });
      expect(deliveries).toHaveLength(12);

      const [dA, dB] = await Promise.all([
        internals.claimDeliveries(50, 'worker-a'),
        internals.claimDeliveries(50, 'worker-b'),
      ]);
      const claimedDeliveries = [...dA, ...dB].map((item) => item.id);
      expect(new Set(claimedDeliveries).size).toBe(claimedDeliveries.length);
      expect(claimedDeliveries.sort()).toEqual(deliveries.map((row) => row.id).sort());

      await Promise.all([
        ...dA.map((item) => internals.attemptDelivery(item.id, item.leaseToken, 'worker-a')),
        ...dB.map((item) => internals.attemptDelivery(item.id, item.leaseToken, 'worker-b')),
      ]);
      expect(
        await prisma.delivery.count({
          where: { id: { in: deliveries.map((row) => row.id) }, status: 'DELIVERED' },
        }),
      ).toBe(12);
      expect(await prisma.inboxEntry.count({ where: { messageId: { in: messageIds } } })).toBe(12);
    });

    it('keeps side effects idempotent when a completed event and delivery are redelivered', async () => {
      const messageId = await publishGroupMessage('redelivery');
      const summary = await delivery.runOnce({ workerId: 'worker-a' });
      expect(summary.eventsProcessed).toBe(1);
      expect(summary.deliveriesProcessed).toBe(1);

      const event = await prisma.outboxEvent.findFirstOrThrow({
        where: { aggregateId: messageId },
      });
      const firstDelivery = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
      expect(firstDelivery.attemptCount).toBe(1);
      await prisma.inboxEntry.update({
        where: { deliveryId: firstDelivery.id },
        data: { status: 'ACKNOWLEDGED' },
      });

      // Force the same event and delivery back into the due queue.
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'PENDING', processedAt: null, availableAt: new Date(Date.now() - 1000) },
      });
      await prisma.delivery.update({
        where: { id: firstDelivery.id },
        data: { status: 'PENDING', deliveredAt: null, availableAt: new Date(Date.now() - 1000) },
      });

      // Multiple workers racing on a redelivered queue must not duplicate rows or
      // reset an already-acknowledged inbox entry.
      const summaries = await Promise.all([
        delivery.runOnce({ workerId: 'worker-a' }),
        delivery.runOnce({ workerId: 'worker-b' }),
        delivery.runOnce({ workerId: 'worker-c' }),
      ]);
      expect(summaries.reduce((sum, item) => sum + item.deliveriesProcessed, 0)).toBe(1);
      expect(await prisma.delivery.count({ where: { messageId } })).toBe(1);
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);
      const inbox = await prisma.inboxEntry.findFirstOrThrow({ where: { messageId } });
      expect(inbox.status).toBe('ACKNOWLEDGED');
      const after = await prisma.delivery.findUniqueOrThrow({ where: { id: firstDelivery.id } });
      expect(after.status).toBe('DELIVERED');
      expect(after.attemptCount).toBe(2);
    });

    it('honours the audience snapshot while member state changes mid-dispatch', async () => {
      const channel = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/channels`)
        .set(bearer(tenant.admin.token))
        .send({ type: 'ANNOUNCEMENT', slug: 'dispatch-audience', name: 'Dispatch audience' })
        .expect(201);
      const channelId = channel.body.id as string;

      const published = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/channels/${channelId}/announcements`)
        .set(bearer(tenant.admin.token))
        .send({ payload: { text: 'audience freeze' }, audience: { scope: 'PROJECT_MEMBERS' } })
        .expect(201);
      const messageId = published.body.message.id as string;
      const snapshot = await prisma.audienceSnapshot.findUniqueOrThrow({
        where: { messageId },
        include: { members: true },
      });
      const snapshotIds = snapshot.members.map((member) => member.principalId);
      expect(snapshotIds).toContain(tenant.member.principalId);
      expect(snapshotIds).toContain(tenant.viewer.principalId);
      expect(snapshotIds).toContain(tenant.agent.principalId);
      expect(snapshotIds).toContain(tenant.admin.principalId);

      // Between publish and dispatch, one snapshot member loses project access.
      await prisma.projectMembership.updateMany({
        where: { projectId: tenant.projectId, principalId: tenant.member.principalId },
        data: { status: 'REVOKED' },
      });
      const summary = await delivery.runOnce({ workerId: 'worker-a' });
      expect(summary.eventsProcessed).toBeGreaterThanOrEqual(1);

      const recipients = (
        await prisma.delivery.findMany({
          where: { messageId },
          select: { recipientPrincipalId: true },
        })
      )
        .map((row) => row.recipientPrincipalId)
        .sort();
      expect(recipients).toEqual([tenant.viewer.principalId, tenant.agent.principalId].sort());
      expect(recipients).not.toContain(tenant.member.principalId);
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(2);
      expect(
        await prisma.audienceSnapshotMember.count({ where: { snapshotId: snapshot.id } }),
      ).toBe(4);

      // Restoring access and redelivering the event backfills the missing
      // recipient without duplicating the other two deliveries.
      await prisma.projectMembership.updateMany({
        where: { projectId: tenant.projectId, principalId: tenant.member.principalId },
        data: { status: 'ACTIVE' },
      });
      const event = await prisma.outboxEvent.findFirstOrThrow({
        where: { aggregateId: messageId },
      });
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'PENDING', processedAt: null, availableAt: new Date(Date.now() - 1000) },
      });
      await delivery.runOnce({ workerId: 'worker-b' });
      const finalRecipients = (
        await prisma.delivery.findMany({
          where: { messageId },
          select: { recipientPrincipalId: true },
        })
      )
        .map((row) => row.recipientPrincipalId)
        .sort();
      expect(finalRecipients).toEqual(
        [tenant.member.principalId, tenant.viewer.principalId, tenant.agent.principalId].sort(),
      );
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(3);
    });

    it('does not double-deliver a dead-letter replayed under worker contention', async () => {
      const messageId = await publishGroupMessage('dlq-replay-race');
      await delivery.runOnce({ workerId: 'worker-a' });
      const target = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
      const replayKey = `replay-${messageId}`;

      await prisma.delivery.update({
        where: { id: target.id },
        data: { status: 'DEAD_LETTER', deadLetteredAt: new Date(), deliveredAt: null },
      });
      await prisma.inboxEntry.deleteMany({ where: { deliveryId: target.id } });

      const replay = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/ops/dead-letters/replay`)
        .set(bearer(tenant.admin.token))
        .set('idempotency-key', replayKey)
        .send({ deliveryIds: [target.id] })
        .expect(200);
      expect(replay.body.replayedDeliveries).toBe(1);

      await Promise.all([
        delivery.runOnce({ workerId: 'worker-a' }),
        delivery.runOnce({ workerId: 'worker-b' }),
      ]);
      expect(await prisma.delivery.count({ where: { messageId } })).toBe(1);
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);
      expect((await prisma.delivery.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
        'DELIVERED',
      );
    });
  },
);
