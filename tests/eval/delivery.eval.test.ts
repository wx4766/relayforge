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
import { createRoom, drainWorker, establishCleanDeliveryBaseline, sendMessage } from './support';

/**
 * Eval pack: delivery — recipients, acknowledgements, idempotency and frozen
 * fan-out audiences behave as the delivery contract promises.
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — delivery', () => {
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

  it('[delivery] fans out to active recipients, excludes the sender and tracks ack/process exactly', async () => {
    const projectId = tenant.projectId;
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval delivery room', [
      tenant.member.principalId,
      tenant.agent.principalId,
    ]);
    const sent = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'REQUEST',
      payload: { text: 'Deliver to the member and the agent only' },
    }).expect(201);
    await drainWorker(delivery);

    const entries = await prisma.inboxEntry.findMany({ where: { messageId: sent.body.id } });
    expect(entries.map((entry) => entry.recipientPrincipalId).sort()).toEqual(
      [tenant.member.principalId, tenant.agent.principalId].sort(),
    );
    const deliveries = await prisma.delivery.findMany({ where: { messageId: sent.body.id } });
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((row) => row.status === 'DELIVERED')).toBe(true);

    // Humans do not use the agent inbox surface.
    await api(app).get('/api/v1/agents/me/inbox').set(bearer(tenant.member.token)).expect(403);

    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(inbox.body.total).toBe(1);
    const entryId = inbox.body.items[0].id as string;

    // Processing before acknowledgement violates the receipt state machine.
    const premature = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token));
    expect(premature.status).toBe(409);
    expect(premature.body.error.code).toBe('CONFLICT');

    const acknowledged = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(acknowledged.body.status).toBe('ACKNOWLEDGED');
    const ackAgain = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(ackAgain.body.status).toBe('ACKNOWLEDGED');

    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(processed.body.status).toBe('PROCESSED');
    const processAgain = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(processAgain.body.status).toBe('PROCESSED');
    const ackAfterProcess = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(ackAfterProcess.body.status).toBe('PROCESSED');

    const storedDelivery = await prisma.delivery.findFirstOrThrow({
      where: { messageId: sent.body.id, recipientPrincipalId: tenant.agent.principalId },
    });
    expect(storedDelivery.status).toBe('PROCESSED');
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.DELIVERY_ACKNOWLEDGED, resourceId: entryId },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.DELIVERY_PROCESSED, resourceId: entryId },
      }),
    ).toBe(1);
  });

  it('[delivery] freezes recipients at send time so late joiners never receive older messages', async () => {
    const projectId = tenant.projectId;
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval frozen audience', [
      tenant.agent.principalId,
    ]);
    const first = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Sent before the viewer joined' },
    }).expect(201);
    await api(app)
      .post(`/api/v1/projects/${projectId}/conversations/${roomId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);
    const second = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Sent after the viewer joined' },
    }).expect(201);
    await drainWorker(delivery);

    expect(
      (await prisma.inboxEntry.findMany({ where: { messageId: first.body.id } })).map(
        (entry) => entry.recipientPrincipalId,
      ),
    ).toEqual([tenant.agent.principalId]);
    expect(
      (await prisma.inboxEntry.findMany({ where: { messageId: second.body.id } }))
        .map((entry) => entry.recipientPrincipalId)
        .sort(),
    ).toEqual([tenant.agent.principalId, tenant.viewer.principalId].sort());
    expect(await prisma.delivery.count({ where: { messageId: first.body.id } })).toBe(1);
    expect(await prisma.delivery.count({ where: { messageId: second.body.id } })).toBe(2);

    // The agent sees both, ordered oldest first; the viewer only sees the second.
    const agentInbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(agentInbox.body.total).toBe(2);
    const viewerEntries = await prisma.inboxEntry.findMany({
      where: { recipientPrincipalId: tenant.viewer.principalId },
    });
    expect(viewerEntries).toHaveLength(1);
    expect(viewerEntries[0].messageId).toBe(second.body.id);
  });
});
