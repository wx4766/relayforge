import { randomUUID } from 'node:crypto';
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
import { createRoom, drainWorker, establishCleanDeliveryBaseline, sendMessage } from './support';

/**
 * Eval pack: reliability — retries, duplicate protection and recovery from a
 * crashed worker lease must not duplicate or lose agent work.
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — reliability', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    await establishCleanDeliveryBaseline(prisma, delivery);
  });

  it('[reliability] duplicate sends and repeated worker passes stay exactly-once for the agent inbox', async () => {
    const projectId = tenant.projectId;
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval reliability room', [
      tenant.agent.principalId,
    ]);
    const body = { intent: 'REQUEST', payload: { text: 'Please confirm the rollout status' } };
    const first = await sendMessage(
      app,
      projectId,
      roomId,
      tenant.admin.token,
      body,
      'eval-reliability-key-1',
    ).expect(201);
    const replay = await sendMessage(
      app,
      projectId,
      roomId,
      tenant.admin.token,
      body,
      'eval-reliability-key-1',
    ).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(
      await prisma.message.count({
        where: { conversationId: roomId, senderPrincipalId: tenant.admin.principalId },
      }),
    ).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: first.body.id } })).toBe(1);

    await drainWorker(delivery, 'eval-worker-a');
    await drainWorker(delivery, 'eval-worker-b');
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(inbox.body.total).toBe(1);
    expect(inbox.body.items[0].messageId).toBe(first.body.id);
    expect(await prisma.inboxEntry.count({ where: { messageId: first.body.id } })).toBe(1);
    expect(await prisma.delivery.count({ where: { messageId: first.body.id } })).toBe(1);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: first.body.id },
    });
    expect(event.status).toBe('DONE');
    // A clean first-pass delivery succeeds without consuming retry attempts.
    expect(event.attempts).toBe(0);
  });

  it('[reliability] reclaims an expired worker lease and still delivers the message without dead letters', async () => {
    const projectId = tenant.projectId;
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval lease recovery', [
      tenant.agent.principalId,
    ]);
    const sent = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Delivered even if the first worker crashed mid-lease' },
    }).expect(201);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: sent.body.id },
    });
    expect(event.status).toBe('PENDING');

    // Simulate a worker that claimed the event and then died mid-processing.
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'PROCESSING',
        lockedAt: new Date(Date.now() - 120_000),
        lockedBy: 'crashed-worker',
        leaseToken: randomUUID(),
      },
    });
    const before = await prisma.inboxEntry.count({ where: { messageId: sent.body.id } });
    expect(before).toBe(0);

    await drainWorker(delivery, 'recovery-worker');
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(inbox.body.total).toBe(1);
    expect(inbox.body.items[0].messageId).toBe(sent.body.id);
    const recovered = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(recovered.status).toBe('DONE');
    // Completion releases the lease so no worker identity lingers on a DONE row.
    expect(recovered.lockedBy).toBeNull();
    expect(recovered.leaseToken).toBeNull();
    expect(
      await prisma.delivery.count({
        where: { messageId: sent.body.id, status: 'DEAD_LETTER' },
      }),
    ).toBe(0);
  });
});
