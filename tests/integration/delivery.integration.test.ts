import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import {
  DELIVERY_SINK,
  PrismaDeliverySink,
} from '../../applications/relayforge-engineering/backend/src/delivery/delivery-sink';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M3 Reliable delivery', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;

  const projectsPath = () => '/api/v1/projects';
  const conversationsPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/conversations`;
  const channelsPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/channels`;
  const announcementsPath = (channelId: string = tenant.channelId) =>
    `${channelsPath()}/${channelId}/announcements`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  function sendConversationMessage(
    conversationId: string,
    token: string,
    text: string,
    headers: Record<string, string> = {},
  ) {
    const request = api(app)
      .post(`${conversationsPath()}/${conversationId}/messages`)
      .set(bearer(token));
    for (const [key, value] of Object.entries(headers)) request.set(key, value);
    return request.send({ intent: 'NOTIFY', payload: { text } });
  }

  async function drain(service: DeliveryService = delivery) {
    return service.runOnce({ workerId: 'test-worker' });
  }

  it('writes the outbox event in the message transaction and fans out only after dispatch', async () => {
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Delivery lab',
        memberPrincipalIds: [tenant.member.principalId],
      })
      .expect(201);
    const roomId = room.body.id as string;
    // Fixture messages already queued two outbox events; clear them first so counts are local.
    await drain();
    const before = await prisma.outboxEvent.count();

    const sent = await sendConversationMessage(roomId, tenant.admin.token, 'Reliable hello').expect(
      201,
    );
    const messageId = sent.body.id as string;

    // Same transaction: message + outbox event exist; delivery/inbox do not exist yet.
    const event = await prisma.outboxEvent.findFirst({
      where: { aggregateId: messageId },
    });
    expect(event).not.toBeNull();
    expect(event).toMatchObject({ status: 'PENDING', eventType: 'message.dispatch' });
    expect(await prisma.outboxEvent.count()).toBe(before + 1);
    expect(await prisma.delivery.count({ where: { messageId } })).toBe(0);
    expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(0);

    const summary = await drain();
    expect(summary.eventsProcessed).toBeGreaterThanOrEqual(1);
    expect(summary.deliveriesProcessed).toBeGreaterThanOrEqual(1);

    // Recipients exclude the sender; only the other active member gets delivery + inbox.
    const deliveries = await prisma.delivery.findMany({ where: { messageId } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      recipientPrincipalId: tenant.member.principalId,
      status: 'DELIVERED',
      attemptCount: 1,
      lockedBy: null,
      lockedAt: null,
    });
    const inbox = await prisma.inboxEntry.findMany({ where: { messageId } });
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      recipientPrincipalId: tenant.member.principalId,
      status: 'PENDING',
    });
    expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event!.id } })).toMatchObject({
      status: 'DONE',
      attempts: 0,
    });
    expect(
      await prisma.outboxEvent.findFirst({ where: { aggregateId: messageId, status: 'DONE' } }),
    ).not.toBeNull();

    // Delivery state is visible through the read endpoint with recipient projection.
    const listed = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${messageId}/deliveries`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(listed.body.total).toBe(1);
    expect(listed.body.items[0]).toMatchObject({
      recipientPrincipalId: tenant.member.principalId,
      status: 'DELIVERED',
      recipient: { id: tenant.member.principalId },
    });
  });

  it('fans out announcements from the frozen audience snapshot and re-checks access at dispatch', async () => {
    await drain(); // clear fixture outbox events
    const published = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Frozen audience notice' }, audience: { scope: 'PROJECT_MEMBERS' } })
      .expect(201);
    const messageId = published.body.message.id as string;
    const snapshotId = published.body.audience.id as string;
    expect(published.body.audience.memberCount).toBe(4); // admin, member, viewer, agent

    // Revoke the viewer's project membership before the dispatcher runs.
    await api(app)
      .delete(`${projectsPath()}/${tenant.projectId}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);

    await drain();
    const deliveries = await prisma.delivery.findMany({
      where: { messageId },
      orderBy: { recipientPrincipalId: 'asc' },
    });
    const recipients = deliveries.map((item) => item.recipientPrincipalId);
    expect(recipients).toContain(tenant.member.principalId);
    expect(recipients).toContain(tenant.agent.principalId);
    expect(recipients).not.toContain(tenant.viewer.principalId); // revoked before dispatch
    expect(recipients).not.toContain(tenant.admin.principalId); // sender excluded
    expect(recipients).not.toContain(tenant.outsider.principalId);
    expect(await prisma.delivery.count({ where: { messageId } })).toBe(recipients.length);
    expect(deliveries.every((item) => item.status === 'DELIVERED')).toBe(true);

    // The frozen snapshot itself is unchanged: it records who was authorized at publish time.
    const snapshot = await prisma.audienceSnapshot.findUniqueOrThrow({
      where: { id: snapshotId },
      include: { members: true },
    });
    expect(snapshot.memberCount).toBe(4);
    expect(snapshot.members.map((member) => member.principalId)).toContain(
      tenant.viewer.principalId,
    );
  });

  it('exposes inbox polling, receipt transitions and cross-agent isolation', async () => {
    // Fixture announcement was published by the admin to PROJECT_MEMBERS; drain it.
    await drain();
    const agentInbox = await api(app)
      .get('/api/v1/agents/me/inbox')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(agentInbox.body.total).toBeGreaterThanOrEqual(1);
    const entry = (agentInbox.body.items as { messageId: string }[]).find(
      (item) => item.messageId === tenant.channelMessageId,
    );
    expect(entry).toBeDefined();
    const entryId = (entry as { id: string }).id;
    expect(entry).toMatchObject({ status: 'PENDING' });

    // Humans cannot poll the agent inbox.
    const human = await api(app).get('/api/v1/agents/me/inbox').set(bearer(tenant.admin.token));
    expect(human.status).toBe(403);
    expect(human.body.error.code).toBe('FORBIDDEN');

    // Another agent cannot see or acknowledge someone else's entry.
    const otherCreate = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: 'Control Agent', agentName: 'control-agent' })
      .expect(201);
    const otherAuth = await api(app)
      .post('/api/v1/agent/auth')
      .send({
        credentialId: otherCreate.body.credential.credentialId,
        secret: otherCreate.body.credential.secret,
      })
      .expect(200);
    const otherToken = otherAuth.body.accessToken as string;
    const otherInbox = await api(app)
      .get('/api/v1/agents/me/inbox')
      .set(bearer(otherToken))
      .expect(200);
    expect(otherInbox.body.total).toBe(0);
    const stolenAck = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(otherToken));
    expect(stolenAck.status).toBe(404);

    // Process before acknowledge is a conflict; no state change or receipt audit.
    const earlyProcess = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'inbox-early-process');
    expect(earlyProcess.status).toBe(409);
    expect(earlyProcess.body.error.code).toBe('CONFLICT');
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'inbox-early-process', action: AUDIT_ACTIONS.DELIVERY_PROCESSED },
      }),
    ).toBe(0);

    // Acknowledge is idempotent and records a single receipt audit.
    const ack = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'inbox-ack-1')
      .expect(200);
    expect(ack.body.status).toBe('ACKNOWLEDGED');
    await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'inbox-ack-2')
      .expect(200);
    expect(
      await prisma.auditEvent.count({
        where: {
          action: AUDIT_ACTIONS.DELIVERY_ACKNOWLEDGED,
          resourceId: entryId,
        },
      }),
    ).toBe(1);
    const ackedDelivery = await prisma.delivery.findFirstOrThrow({
      where: { messageId: tenant.channelMessageId, recipientPrincipalId: tenant.agent.principalId },
    });
    expect(ackedDelivery.status).toBe('ACKNOWLEDGED');

    // Process completes the receipt chain on both inbox entry and delivery.
    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'inbox-process-1')
      .expect(200);
    expect(processed.body.status).toBe('PROCESSED');
    const inboxRow = await prisma.inboxEntry.findUniqueOrThrow({ where: { id: entryId } });
    const deliveryRow = await prisma.delivery.findUniqueOrThrow({
      where: { id: inboxRow.deliveryId },
    });
    expect(deliveryRow).toMatchObject({
      status: 'PROCESSED',
      recipientPrincipalId: tenant.agent.principalId,
      messageId: tenant.channelMessageId,
    });
    expect(deliveryRow.acknowledgedAt).not.toBeNull();
    expect(deliveryRow.processedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.DELIVERY_PROCESSED, resourceId: entryId },
      }),
    ).toBe(1);

    // Repeating process is idempotent (no duplicate audit).
    await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.DELIVERY_PROCESSED, resourceId: entryId },
      }),
    ).toBe(1);

    const filtered = await api(app)
      .get('/api/v1/agents/me/inbox?status=PROCESSED')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(filtered.body.items.map((item: { id: string }) => item.id)).toContain(entryId);
    const pending = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(pending.body.items.map((item: { id: string }) => item.id)).not.toContain(entryId);
    await api(app)
      .get('/api/v1/agents/me/inbox?status=INVALID')
      .set(bearer(tenant.agent.token))
      .expect(400);

    // The message delivery view reflects receipt progress.
    const view = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${tenant.channelMessageId}/deliveries`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const agentDelivery = (
      view.body.items as { recipientPrincipalId: string; status: string }[]
    ).find((item) => item.recipientPrincipalId === tenant.agent.principalId);
    expect(agentDelivery?.status).toBe('PROCESSED');

    // Inbox entries must disappear when the agent loses access to the target
    // conversation, even though the delivery already happened.
    const accessRoom = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Access-scoped inbox',
        memberPrincipalIds: [tenant.agent.principalId],
      })
      .expect(201);
    const accessMessage = await sendConversationMessage(
      accessRoom.body.id as string,
      tenant.admin.token,
      'Visible until removed',
    ).expect(201);
    await drain();
    const beforeRemoval = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING')
      .set(bearer(tenant.agent.token))
      .expect(200);
    const deliveredEntry = (beforeRemoval.body.items as { id: string; messageId: string }[]).find(
      (item) => item.messageId === accessMessage.body.id,
    );
    expect(deliveredEntry).toBeDefined();
    await api(app)
      .delete(`${conversationsPath()}/${accessRoom.body.id}/members/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    const afterRemoval = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(
      (afterRemoval.body.items as { messageId: string }[]).map((item) => item.messageId),
    ).not.toContain(accessMessage.body.id);
    const deniedAck = await api(app)
      .post(`/api/v1/agents/me/inbox/${deliveredEntry!.id}/acknowledge`)
      .set(bearer(tenant.agent.token));
    expect(deniedAck.status).toBe(403);
    expect(deniedAck.body.error.code).toBe('FORBIDDEN');
  });

  it('retries failed deliveries with backoff, dead-letters exhausted ones and recovers on retry', async () => {
    await drain();
    // Create one fresh conversation message for the member.
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'GROUP', title: 'Retry lab', memberPrincipalIds: [tenant.member.principalId] })
      .expect(201);
    const roomId = room.body.id as string;
    const sent = await sendConversationMessage(roomId, tenant.admin.token, 'Retry me').expect(201);
    const messageId = sent.body.id as string;

    let fail = true;
    const defaultSink = new PrismaDeliverySink();
    const failingApp = await createTestApp([
      {
        provide: DELIVERY_SINK,
        useValue: {
          deliver: async (
            tx: Parameters<PrismaDeliverySink['deliver']>[0],
            item: Parameters<PrismaDeliverySink['deliver']>[1],
          ) => {
            if (fail) throw new Error('simulated transport failure');
            await defaultSink.deliver(tx, item);
          },
        },
      },
    ]);
    const failingDelivery = failingApp.get(DeliveryService);
    try {
      const first = await failingDelivery.runOnce({ workerId: 'failing-worker' });
      expect(first.eventsProcessed).toBe(1);
      expect(first.deliveriesFailed).toBe(1);

      let row = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
      expect(row).toMatchObject({ status: 'RETRY', attemptCount: 1 });
      expect(row.lastError).toContain('simulated transport failure');
      expect(row.availableAt.getTime()).toBeGreaterThan(Date.now());
      const retryAudit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.DELIVERY_RETRY_SCHEDULED, resourceId: row.id },
      });
      expect(retryAudit).not.toBeNull();
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(0);

      // Force the next failure to exhaust attempts -> DEAD_LETTER.
      await prisma.delivery.update({
        where: { id: row.id },
        data: { maxAttempts: 1, availableAt: new Date(Date.now() - 1000) },
      });
      await failingDelivery.runOnce({ workerId: 'failing-worker' });
      row = await prisma.delivery.findUniqueOrThrow({ where: { id: row.id } });
      expect(row).toMatchObject({ status: 'DEAD_LETTER', attemptCount: 2 });
      expect(row.deadLetteredAt).not.toBeNull();
      expect(
        await prisma.auditEvent.count({
          where: { action: AUDIT_ACTIONS.DELIVERY_DEAD_LETTERED, resourceId: row.id },
        }),
      ).toBe(1);

      // A fresh message recovers after transport comes back.
      const sent2 = await sendConversationMessage(roomId, tenant.admin.token, 'Eventually').expect(
        201,
      );
      const message2 = sent2.body.id as string;
      await failingDelivery.runOnce({ workerId: 'failing-worker' });
      const failed2 = await prisma.delivery.findFirstOrThrow({ where: { messageId: message2 } });
      expect(failed2.status).toBe('RETRY');
      fail = false;
      await prisma.delivery.update({
        where: { id: failed2.id },
        data: { availableAt: new Date(Date.now() - 1000) },
      });
      const recovered = await failingDelivery.runOnce({ workerId: 'failing-worker' });
      expect(recovered.deliveriesProcessed).toBe(1);
      const delivered = await prisma.delivery.findUniqueOrThrow({ where: { id: failed2.id } });
      expect(delivered).toMatchObject({ status: 'DELIVERED', attemptCount: 2 });
      expect(await prisma.inboxEntry.count({ where: { messageId: message2 } })).toBe(1);
    } finally {
      await failingApp.close();
    }
  });

  it('reclaims stale dispatcher leases and keeps fan-out idempotent when an event is replayed', async () => {
    // Drain fixture events first, then create one new message.
    await drain();
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Recovery lab',
        memberPrincipalIds: [tenant.member.principalId],
      })
      .expect(201);
    const sent = await sendConversationMessage(
      room.body.id as string,
      tenant.admin.token,
      'Crash',
    ).expect(201);
    const messageId = sent.body.id as string;
    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: messageId } });

    // Simulate a worker that claimed the event and crashed before finishing.
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'PROCESSING',
        lockedAt: new Date(Date.now() - 120_000),
        lockedBy: 'dead-worker',
      },
    });
    const recovered = await drain();
    expect(recovered.eventsProcessed).toBe(1);
    expect(await prisma.delivery.count({ where: { messageId } })).toBe(1);
    expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);
    expect((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe(
      'DONE',
    );

    // Replaying the same event must not create duplicate deliveries/inbox entries.
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'PENDING',
        lockedAt: null,
        lockedBy: null,
        availableAt: new Date(Date.now() - 1000),
      },
    });
    await drain();
    expect(await prisma.delivery.count({ where: { messageId } })).toBe(1);
    expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);

    // A duplicate outbox row for the same message is also harmless.
    await prisma.outboxEvent.create({
      data: {
        projectId: tenant.projectId,
        eventType: 'message.dispatch',
        aggregateType: 'message',
        aggregateId: messageId,
        payload: { messageId, recipientPrincipalIds: [tenant.member.principalId] },
      },
    });
    await drain();
    expect(await prisma.delivery.count({ where: { messageId } })).toBe(1);
    expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);
  });

  it('fences a stale worker lease so a late failure cannot overwrite a completed delivery', async () => {
    await drain();
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Lease fencing lab',
        memberPrincipalIds: [tenant.member.principalId],
      })
      .expect(201);
    const sent = await sendConversationMessage(
      room.body.id as string,
      tenant.admin.token,
      'Fenced',
    ).expect(201);
    const messageId = sent.body.id as string;

    let enteredResolve: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve: (() => void) | undefined;
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    let calls = 0;
    const defaultSink = new PrismaDeliverySink();
    const gatedApp = await createTestApp([
      {
        provide: DELIVERY_SINK,
        useValue: {
          deliver: async (
            tx: Parameters<PrismaDeliverySink['deliver']>[0],
            item: Parameters<PrismaDeliverySink['deliver']>[1],
          ) => {
            calls += 1;
            if (calls === 1) {
              enteredResolve?.();
              await release;
              // Simulate the stale worker waking up after losing its lease.
              await defaultSink.deliver(tx, item);
              return;
            }
            await defaultSink.deliver(tx, item);
          },
        },
      },
    ]);
    const gatedDelivery = gatedApp.get(DeliveryService);
    try {
      const slowWorker = gatedDelivery.runOnce({ workerId: 'lease-w1' });
      await entered;
      const claimed = await prisma.delivery.findFirstOrThrow({ where: { messageId } });
      expect(claimed).toMatchObject({ status: 'DISPATCHING', lockedBy: 'lease-w1' });

      // Expire worker 1's lease, then let worker 2 reclaim and finish the delivery.
      await prisma.delivery.update({
        where: { id: claimed.id },
        data: { lockedAt: new Date(Date.now() - 120_000) },
      });
      const fastSummary = await gatedDelivery.runOnce({ workerId: 'lease-w2' });
      expect(fastSummary.deliveriesProcessed).toBe(1);

      releaseResolve?.();
      const slowSummary = await slowWorker;
      // Worker 1's completion is rejected by the fencing guard.
      expect(slowSummary.deliveriesFailed).toBe(1);

      const finalRow = await prisma.delivery.findUniqueOrThrow({ where: { id: claimed.id } });
      expect(finalRow).toMatchObject({
        status: 'DELIVERED',
        attemptCount: 1,
        lockedBy: null,
        lockedAt: null,
      });
      expect(await prisma.inboxEntry.count({ where: { messageId } })).toBe(1);
      expect(
        await prisma.auditEvent.count({
          where: {
            resourceId: claimed.id,
            action: {
              in: [AUDIT_ACTIONS.DELIVERY_RETRY_SCHEDULED, AUDIT_ACTIONS.DELIVERY_DEAD_LETTERED],
            },
          },
        }),
      ).toBe(0);
    } finally {
      releaseResolve?.();
      await gatedApp.close();
    }
  });

  it('enforces Idempotency-Key on message and announcement writes', async () => {
    await drain();
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Idempotency lab',
        memberPrincipalIds: [tenant.member.principalId],
      })
      .expect(201);
    const roomId = room.body.id as string;
    const key = `idem-${randomUUID()}`;

    const first = await sendConversationMessage(roomId, tenant.admin.token, 'Only once', {
      'Idempotency-Key': key,
    }).expect(201);
    const second = await sendConversationMessage(roomId, tenant.admin.token, 'Only once', {
      'Idempotency-Key': key,
    }).expect(201);
    expect(second.body.id).toBe(first.body.id);
    expect(
      await prisma.message.count({
        where: { conversationId: roomId, senderPrincipalId: tenant.admin.principalId },
      }),
    ).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: first.body.id } })).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.MESSAGE_SENT, resourceId: first.body.id },
      }),
    ).toBe(1);
    expect(
      await prisma.idempotencyRecord.count({
        where: { key, principalId: tenant.admin.principalId },
      }),
    ).toBe(1);

    // Same key with a different body is rejected, not silently replayed.
    const conflict = await sendConversationMessage(roomId, tenant.admin.token, 'Different body', {
      'Idempotency-Key': key,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CONFLICT');
    expect(await prisma.message.count({ where: { conversationId: roomId } })).toBe(1);

    // Malformed keys fail validation.
    for (const badKey of ['bad key!', 'x'.repeat(129), '   ']) {
      const invalid = await sendConversationMessage(roomId, tenant.admin.token, 'Bad key', {
        'Idempotency-Key': badKey,
      });
      expect(invalid.status, badKey).toBe(400);
      expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    }

    // Announcements also honour Idempotency-Key and do not duplicate snapshots.
    const annKey = `ann-idem-${randomUUID()}`;
    const annBody = {
      payload: { text: 'One announcement only' },
      audience: { scope: 'PROJECT_MEMBERS' as const },
    };
    const ann1 = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', annKey)
      .send(annBody)
      .expect(201);
    const ann2 = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', annKey)
      .send(annBody)
      .expect(201);
    expect(ann2.body.message.id).toBe(ann1.body.message.id);
    expect(ann2.body.audience.id).toBe(ann1.body.audience.id);
    expect(
      await prisma.message.count({
        where: { channelId: tenant.channelId, senderPrincipalId: tenant.admin.principalId },
      }),
    ).toBe(2); // fixture announcement + this one
    expect(await prisma.outboxEvent.count({ where: { aggregateId: ann1.body.message.id } })).toBe(
      1,
    );

    // Replaying an announcement with the same key must not re-resolve a team
    // that changed after the original publish (TEAM audience snapshot).
    const teamKey = `ann-team-${randomUUID()}`;
    const teamBody = {
      payload: { text: 'Team-scoped announcement' },
      audience: { scope: 'TEAM' as const, teamId: tenant.teamId },
    };
    const teamAnnouncement = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', teamKey)
      .send(teamBody)
      .expect(201);
    await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/teams/${tenant.teamId}/disable`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const teamReplay = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', teamKey)
      .send(teamBody)
      .expect(201);
    expect(teamReplay.body.message.id).toBe(teamAnnouncement.body.message.id);
    expect(teamReplay.body.audience.id).toBe(teamAnnouncement.body.audience.id);
    expect(await prisma.message.count({ where: { id: teamAnnouncement.body.message.id } })).toBe(1);

    // Expired idempotency keys are treated as unused and can be reused safely.
    const expiringKey = `idem-expire-${randomUUID()}`;
    const firstLifetime = await sendConversationMessage(roomId, tenant.admin.token, 'First life', {
      'Idempotency-Key': expiringKey,
    }).expect(201);
    await prisma.idempotencyRecord.updateMany({
      where: { key: expiringKey },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const secondLifetime = await sendConversationMessage(
      roomId,
      tenant.admin.token,
      'Second life',
      { 'Idempotency-Key': expiringKey },
    ).expect(201);
    expect(secondLifetime.body.id).not.toBe(firstLifetime.body.id);
    expect(await prisma.message.count({ where: { conversationId: roomId } })).toBe(3);

    // Concurrent requests with the same key converge on one message and one record.
    const concurrentKey = `idem-race-${randomUUID()}`;
    const [raceA, raceB] = await Promise.all([
      sendConversationMessage(roomId, tenant.admin.token, 'Concurrent once', {
        'Idempotency-Key': concurrentKey,
      }),
      sendConversationMessage(roomId, tenant.admin.token, 'Concurrent once', {
        'Idempotency-Key': concurrentKey,
      }),
    ]);
    expect(raceA.status).toBe(201);
    expect(raceB.status).toBe(201);
    expect(raceA.body.id).toBe(raceB.body.id);
    expect(await prisma.message.count({ where: { conversationId: roomId } })).toBe(4);
    expect(await prisma.idempotencyRecord.count({ where: { key: concurrentKey } })).toBe(1);
  });
});
