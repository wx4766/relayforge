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
import {
  addProjectMember,
  createEvalAgent,
  createRoom,
  drainWorker,
  establishCleanDeliveryBaseline,
  sendMessage,
} from './support';

/**
 * Eval pack: handoff — is the context and responsibility handoff complete,
 * attributable and acknowledged by the receiving agent?
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — handoff', () => {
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

  it('[handoff] carries work-item context to the receiving agent and closes the loop in a thread', async () => {
    const projectId = tenant.projectId;
    const receiver = await createEvalAgent(
      app,
      tenant.admin.token,
      tenant.organizationId,
      'eval-receiving-agent',
    );
    await addProjectMember(app, tenant.admin.token, projectId, receiver.principalId);
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval handoff room', [
      tenant.agent.principalId,
      receiver.principalId,
    ]);

    const handoff = await sendMessage(
      app,
      projectId,
      roomId,
      tenant.agent.token,
      {
        intent: 'HANDOFF',
        payload: {
          text: 'Taking over the investigation',
          workItemId: tenant.workItemId,
          summary: 'Logs collected; checkout handler dereferences undefined order context',
          nextStep: 'Reproduce with a missing order fixture and prepare the patch proposal',
        },
      },
      'eval-handoff-1',
    ).expect(201);
    expect(handoff.body).toMatchObject({
      intent: 'HANDOFF',
      senderPrincipalId: tenant.agent.principalId,
      conversationId: roomId,
    });

    await drainWorker(delivery);
    const receiverInbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(receiver.token))
      .expect(200);
    expect(receiverInbox.body.total).toBe(1);
    const handedEntry = receiverInbox.body.items[0];
    expect(handedEntry.message).toMatchObject({
      id: handoff.body.id,
      intent: 'HANDOFF',
      senderPrincipalId: tenant.agent.principalId,
    });
    expect(handedEntry.message.payload).toMatchObject({
      workItemId: tenant.workItemId,
      summary: expect.stringContaining('checkout handler'),
      nextStep: expect.stringContaining('patch proposal'),
    });

    // The sender never receives its own handoff; the human observer does.
    const senderInbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(senderInbox.body.total).toBe(0);
    const adminInboxEntries = await prisma.inboxEntry.findMany({
      where: { messageId: handoff.body.id },
      select: { recipientPrincipalId: true },
    });
    expect(adminInboxEntries.map((entry) => entry.recipientPrincipalId).sort()).toEqual(
      [tenant.admin.principalId, receiver.principalId].sort(),
    );

    // The receiver acknowledges and accepts responsibility.
    await api(app)
      .post(`/api/v1/agents/me/inbox/${handedEntry.id}/acknowledge`)
      .set(bearer(receiver.token))
      .expect(200);
    const accepted = await api(app)
      .post(`/api/v1/agents/me/inbox/${handedEntry.id}/process`)
      .set(bearer(receiver.token))
      .expect(200);
    expect(accepted.body.status).toBe('PROCESSED');

    const reply = await api(app)
      .post(`/api/v1/projects/${projectId}/messages/${handoff.body.id}/replies`)
      .set(bearer(receiver.token))
      .send({
        intent: 'RESPONSE',
        payload: { text: 'Handoff accepted; I own the reproduction and patch proposal' },
      })
      .expect(201);
    expect(reply.body).toMatchObject({
      senderPrincipalId: receiver.principalId,
      conversationId: roomId,
    });
    expect(reply.body.threadId).toEqual(expect.any(String));

    await drainWorker(delivery, 'eval-worker-2');
    const senderInboxAfterReply = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(senderInboxAfterReply.body.total).toBe(1);
    const replyEntry = senderInboxAfterReply.body.items[0];
    expect(replyEntry.messageId).toBe(reply.body.id);
    expect(replyEntry.message).toMatchObject({
      intent: 'RESPONSE',
      senderPrincipalId: receiver.principalId,
      threadId: reply.body.threadId,
      payload: { text: expect.stringContaining('Handoff accepted') },
    });

    const replies = await api(app)
      .get(`/api/v1/projects/${projectId}/messages/${handoff.body.id}/replies`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(replies.body.total).toBe(1);
    expect(replies.body.items[0].id).toBe(reply.body.id);

    const replyAudit = await prisma.auditEvent.findFirst({
      where: { action: AUDIT_ACTIONS.MESSAGE_SENT, resourceId: reply.body.id },
    });
    expect(replyAudit?.metadata).toMatchObject({
      threadRootMessageId: handoff.body.id,
      threadId: reply.body.threadId,
    });
  });

  it('[handoff] blocks a non-participant agent from reading or hijacking the handoff thread', async () => {
    const projectId = tenant.projectId;
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval handoff boundary', [
      tenant.agent.principalId,
    ]);
    const handoff = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'HANDOFF',
      payload: { text: 'Assigned to the project agent', workItemId: tenant.workItemId },
    }).expect(201);
    await drainWorker(delivery);

    const interloper = await createEvalAgent(
      app,
      tenant.admin.token,
      tenant.organizationId,
      'eval-interloper-agent',
    );
    await addProjectMember(app, tenant.admin.token, projectId, interloper.principalId);

    // Not a participant: cannot read the room timeline, post a message or reply.
    await api(app)
      .get(`/api/v1/projects/${projectId}/conversations/${roomId}/messages`)
      .set(bearer(interloper.token))
      .expect(403);
    const injection = await sendMessage(app, projectId, roomId, interloper.token, {
      intent: 'HANDOFF',
      payload: { text: 'I am taking this over' },
    });
    expect(injection.status).toBe(403);
    expect(injection.body.error.code).toBe('FORBIDDEN');
    const replyAttempt = await api(app)
      .post(`/api/v1/projects/${projectId}/messages/${handoff.body.id}/replies`)
      .set(bearer(interloper.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Hijacked reply' } })
      .expect(403);
    expect(replyAttempt.body.error.code).toBe('FORBIDDEN');

    // The interloper's inbox stays empty and the denied attempt is audited.
    const interloperInbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(interloper.token))
      .expect(200);
    expect(interloperInbox.body.total).toBe(0);
    const denied = await prisma.auditEvent.count({
      where: {
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
        actorPrincipalId: interloper.principalId,
        resourceId: roomId,
      },
    });
    expect(denied).toBeGreaterThanOrEqual(1);
  });
});
