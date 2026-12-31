import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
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

describe.skipIf(!testDatabaseUrl)('P1-4 ops dead-letter queue replay', () => {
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
  });

  const opsPath = () => `/api/v1/projects/${tenant.projectId}/ops/dead-letters`;
  const replayPath = () => `${opsPath()}/replay`;

  async function sendAndDeadLetterEvent(): Promise<{ messageId: string; eventId: string }> {
    const sent = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Message whose dispatch will dead-letter' } })
      .expect(201);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: sent.body.id },
    });
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'DEAD_LETTER',
        attempts: 5,
        lastError: 'simulated outbox failure',
        lockedAt: new Date(),
        lockedBy: 'crashed-worker',
        leaseToken: randomUUID(),
      },
    });
    return { messageId: sent.body.id as string, eventId: event.id };
  }

  async function deadLetterDeliveryFor(messageId: string): Promise<{
    deliveryId: string;
    recipientPrincipalId: string;
  }> {
    const row = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
    // Pretend delivery failed and never produced an inbox entry.
    await prisma.inboxEntry.deleteMany({ where: { deliveryId: row.id } });
    await prisma.delivery.update({
      where: { id: row.id },
      data: {
        status: 'DEAD_LETTER',
        attemptCount: 5,
        lastError: 'simulated sink failure',
        deadLetteredAt: new Date(),
        deliveredAt: null,
        lockedAt: new Date(),
        lockedBy: 'crashed-worker',
        leaseToken: randomUUID(),
      },
    });
    return { deliveryId: row.id, recipientPrincipalId: row.recipientPrincipalId };
  }

  it('requires the human-only ack.ops.manage permission and rejects non-admins with audit', async () => {
    const agentGet = await api(app)
      .get(opsPath())
      .set('x-request-id', 'ops-denied-agent-get')
      .set(bearer(tenant.agent.token));
    expect(agentGet.status).toBe(403);
    expect(agentGet.body.error.code).toBe('FORBIDDEN');
    const agentAudit = await prisma.auditEvent.findFirstOrThrow({
      where: { requestId: 'ops-denied-agent-get', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(agentAudit.metadata).toMatchObject({
      permission: 'ack.ops.manage',
      reason: 'HUMAN_REQUIRED',
    });

    const memberGet = await api(app)
      .get(opsPath())
      .set('x-request-id', 'ops-denied-member-get')
      .set(bearer(tenant.member.token));
    expect(memberGet.status).toBe(403);
    const memberAudit = await prisma.auditEvent.findFirstOrThrow({
      where: { requestId: 'ops-denied-member-get', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(memberAudit.metadata).toMatchObject({
      permission: 'ack.ops.manage',
      reason: 'ROLE_PERMISSION_MISSING',
    });

    const viewerReplay = await api(app)
      .post(replayPath())
      .set(bearer(tenant.viewer.token))
      .send({ outboxEventIds: [randomUUID()] });
    expect(viewerReplay.status).toBe(403);

    const adminList = await api(app).get(opsPath()).set(bearer(tenant.admin.token)).expect(200);
    expect(adminList.body).toMatchObject({
      projectId: tenant.projectId,
      limit: 50,
      counts: { outboxEvents: 0, deliveries: 0 },
      outboxEvents: [],
      deliveries: [],
    });
  });

  it('replays a dead-lettered outbox event, then a dead-lettered delivery, with audit and recovery', async () => {
    const { messageId, eventId } = await sendAndDeadLetterEvent();
    const listed = await api(app)
      .get(`${opsPath()}?limit=10`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(listed.body.counts).toEqual({ outboxEvents: 1, deliveries: 0 });
    expect(listed.body.outboxEvents).toHaveLength(1);
    expect(listed.body.outboxEvents[0]).toMatchObject({
      id: eventId,
      attempts: 5,
      lastError: 'simulated outbox failure',
    });

    const replay = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .send({ outboxEventIds: [eventId] })
      .expect(200);
    expect(replay.body).toEqual({
      projectId: tenant.projectId,
      replayedOutboxEvents: 1,
      replayedDeliveries: 0,
      skipped: [],
    });
    const resetEvent = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(resetEvent).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      lastError: null,
      lockedAt: null,
      lockedBy: null,
      leaseToken: null,
      processedAt: null,
    });
    const outboxAudit = await prisma.auditEvent.findFirstOrThrow({
      where: {
        action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED,
        resourceType: 'outbox_event',
        resourceId: eventId,
      },
    });
    expect(outboxAudit).toMatchObject({
      actorPrincipalId: tenant.admin.principalId,
      actorKind: 'HUMAN',
      outcome: 'SUCCESS',
      projectId: tenant.projectId,
    });
    expect(outboxAudit.metadata).toMatchObject({
      kind: 'outbox_event',
      previousAttempts: 5,
      previousLastError: 'simulated outbox failure',
    });

    // The worker now completes the replayed event and fan-out.
    await delivery.runOnce({ workerId: 'ops-replay-worker' });
    const processedEvent = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(processedEvent.status).toBe('DONE');
    const delivered = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.attemptCount).toBe(1);

    // Now simulate a dead-lettered delivery and replay it back through the sink.
    const { deliveryId, recipientPrincipalId } = await deadLetterDeliveryFor(messageId);
    const listAfter = await api(app).get(opsPath()).set(bearer(tenant.admin.token)).expect(200);
    expect(listAfter.body.counts).toEqual({ outboxEvents: 0, deliveries: 1 });
    expect(listAfter.body.deliveries[0]).toMatchObject({
      id: deliveryId,
      attemptCount: 5,
      lastError: 'simulated sink failure',
    });

    const replayDelivery = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .send({ deliveryIds: [deliveryId] })
      .expect(200);
    expect(replayDelivery.body).toEqual({
      projectId: tenant.projectId,
      replayedOutboxEvents: 0,
      replayedDeliveries: 1,
      skipped: [],
    });
    const resetDelivery = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(resetDelivery).toMatchObject({
      status: 'PENDING',
      attemptCount: 0,
      lastError: null,
      deadLetteredAt: null,
      lockedAt: null,
      lockedBy: null,
      leaseToken: null,
    });
    const deliveryAudit = await prisma.auditEvent.findFirstOrThrow({
      where: {
        action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED,
        resourceType: 'delivery',
        resourceId: deliveryId,
      },
    });
    expect(deliveryAudit.metadata).toMatchObject({
      kind: 'delivery',
      previousAttempts: 5,
      previousLastError: 'simulated sink failure',
    });

    await delivery.runOnce({ workerId: 'ops-replay-worker' });
    const redelivered = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(redelivered).toMatchObject({
      status: 'DELIVERED',
      attemptCount: 1,
      lastError: null,
      deadLetteredAt: null,
    });
    const inboxEntry = await prisma.inboxEntry.findUniqueOrThrow({
      where: { deliveryId },
    });
    expect(inboxEntry).toMatchObject({
      messageId,
      recipientPrincipalId,
      status: 'PENDING',
    });
  });

  it('honours Idempotency-Key replay/conflict and skips rows that are no longer dead letters', async () => {
    const { eventId } = await sendAndDeadLetterEvent();
    const key = 'ops-replay-key-1';
    const first = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .set('idempotency-key', key)
      .send({ outboxEventIds: [eventId] })
      .expect(200);
    expect(first.body.replayedOutboxEvents).toBe(1);
    const repeated = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .set('idempotency-key', key)
      .send({ outboxEventIds: [eventId] })
      .expect(200);
    expect(repeated.body).toEqual(first.body);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED, resourceId: eventId },
      }),
    ).toBe(1);
    expect(
      await prisma.idempotencyRecord.count({
        where: { key, principalId: tenant.admin.principalId },
      }),
    ).toBe(1);

    const conflict = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .set('idempotency-key', key)
      .send({ outboxEventIds: [eventId], deliveryIds: [randomUUID()] });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');

    // Without a key the same replayed event is no longer DEAD_LETTER: skip, no audit.
    const again = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .send({ outboxEventIds: [eventId] })
      .expect(200);
    expect(again.body).toMatchObject({
      replayedOutboxEvents: 0,
      replayedDeliveries: 0,
      skipped: [{ kind: 'OUTBOX', id: eventId, reason: 'NOT_DEAD_LETTER' }],
    });
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED, resourceId: eventId },
      }),
    ).toBe(1);
  });

  it('validates selectors and never touches dead letters from another project', async () => {
    const empty = await api(app).post(replayPath()).set(bearer(tenant.admin.token)).send({});
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('VALIDATION_ERROR');

    const invalidId = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .send({ outboxEventIds: ['not-a-uuid'] });
    expect(invalidId.status).toBe(400);

    const badLimit = await api(app).get(`${opsPath()}?limit=0`).set(bearer(tenant.admin.token));
    expect(badLimit.status).toBe(400);

    // A dead letter in the secondary project must be invisible and untouchable
    // through the primary project scope (IDOR-safe NOT_FOUND skip).
    const foreignEvent = await prisma.outboxEvent.create({
      data: {
        projectId: tenant.secondaryProjectId,
        eventType: 'message.dispatch',
        aggregateType: 'message',
        aggregateId: randomUUID(),
        payload: {},
        status: 'DEAD_LETTER',
        attempts: 5,
        lastError: 'secondary project dead letter',
      },
    });
    const replayForeign = await api(app)
      .post(replayPath())
      .set(bearer(tenant.admin.token))
      .send({ outboxEventIds: [foreignEvent.id, randomUUID()] })
      .expect(200);
    expect(replayForeign.body).toMatchObject({
      replayedOutboxEvents: 0,
      replayedDeliveries: 0,
    });
    expect(replayForeign.body.skipped).toEqual(
      expect.arrayContaining([{ kind: 'OUTBOX', id: foreignEvent.id, reason: 'NOT_FOUND' }]),
    );
    const untouched = await prisma.outboxEvent.findUniqueOrThrow({
      where: { id: foreignEvent.id },
    });
    expect(untouched.status).toBe('DEAD_LETTER');
    expect(untouched.attempts).toBe(5);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED, resourceId: foreignEvent.id },
      }),
    ).toBe(0);
  });

  it('fences concurrent replays so a dead letter is reset and audited exactly once', async () => {
    const { eventId } = await sendAndDeadLetterEvent();
    const [first, second] = await Promise.all([
      api(app)
        .post(replayPath())
        .set(bearer(tenant.admin.token))
        .send({ outboxEventIds: [eventId] }),
      api(app)
        .post(replayPath())
        .set(bearer(tenant.admin.token))
        .send({ outboxEventIds: [eventId] }),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const replayedTotal =
      (first.body.replayedOutboxEvents as number) + (second.body.replayedOutboxEvents as number);
    const skippedTotal =
      (first.body.skipped as unknown[]).length + (second.body.skipped as unknown[]).length;
    expect(replayedTotal).toBe(1);
    expect(skippedTotal).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED, resourceId: eventId },
      }),
    ).toBe(1);
  });
});
