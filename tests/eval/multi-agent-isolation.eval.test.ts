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
import { seedTwoTenants, type TwoTenantFixture } from '../security/fixtures';
import {
  addProjectMember,
  createEvalAgent,
  createRoom,
  drainWorker,
  sendMessage,
  type EvalAgent,
  establishCleanDeliveryBaseline,
} from './support';

/**
 * Eval pack: multi-agent-isolation — agents only see the projects, rooms and
 * inbox entries they are entitled to, even inside the same organization.
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — multi-agent-isolation', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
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
    tenants = await seedTwoTenants(app, prisma);
    await establishCleanDeliveryBaseline(prisma, delivery);
  });

  async function inboxFor(agent: EvalAgent) {
    return api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(agent.token))
      .expect(200);
  }

  it('[multi-agent-isolation] a foreign-tenant agent cannot reach resources or inbox entries', async () => {
    const a = tenants.a;
    const b = tenants.b;
    const roomId = await createRoom(app, a.admin.token, a.projectId, 'Tenant A private room', [
      a.agent.principalId,
    ]);
    await sendMessage(app, a.projectId, roomId, a.admin.token, {
      intent: 'REQUEST',
      payload: { text: 'Tenant A only instruction' },
    }).expect(201);
    await drainWorker(delivery);
    const aInbox = await inboxFor(a.agent);
    expect(aInbox.body.total).toBe(1);
    const aEntryId = aInbox.body.items[0].id as string;

    // Project-scoped routes reject the foreign tenant at the project boundary
    // (403); resource-scoped foreign ids (inbox entries) are IDOR-safe 404s.
    const bProjectChannels = await api(app)
      .get(`/api/v1/projects/${a.projectId}/channels`)
      .set(bearer(b.agent.token));
    expect(bProjectChannels.status).toBe(403);
    expect(bProjectChannels.body.error?.code).toBe('FORBIDDEN');
    const bReadTimeline = await api(app)
      .get(`/api/v1/projects/${a.projectId}/conversations/${roomId}/messages`)
      .set(bearer(b.agent.token));
    expect(bReadTimeline.status).toBe(403);
    const bSend = await sendMessage(app, a.projectId, roomId, b.agent.token, {
      intent: 'NOTIFY',
      payload: { text: 'Cross-tenant injection' },
    });
    expect(bSend.status).toBe(403);
    const bAckForeignEntry = await api(app)
      .post(`/api/v1/agents/me/inbox/${aEntryId}/acknowledge`)
      .set(bearer(b.agent.token));
    expect(bAckForeignEntry.status).toBe(404);

    // Neither the inbox entry nor the audit trail leaks across tenants.
    const bInbox = await inboxFor(b.agent);
    expect(bInbox.body.total).toBe(0);
    const aInboxAfter = await inboxFor(a.agent);
    expect(aInboxAfter.body.total).toBe(1);
    expect(aInboxAfter.body.items[0].status).toBe('PENDING');
    const outOfScope = await prisma.auditEvent.findMany({
      where: {
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
        actorPrincipalId: b.agent.principalId,
      },
    });
    // Every project-scoped cross-tenant attempt is audited as an organization
    // membership denial against the targeted project; nothing is written into
    // the attacker's own organization.
    expect(outOfScope.length).toBeGreaterThanOrEqual(3);
    expect(
      outOfScope.every(
        (event) =>
          event.organizationId === a.organizationId &&
          event.projectId === a.projectId &&
          event.outcome === 'DENIED' &&
          (event.metadata as { reason?: string } | null)?.reason ===
            'ORGANIZATION_MEMBERSHIP_MISSING',
      ),
    ).toBe(true);
    const ownOrgAudit = await prisma.auditEvent.count({
      where: {
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
        actorPrincipalId: b.agent.principalId,
        organizationId: b.organizationId,
      },
    });
    expect(ownOrgAudit).toBe(0);
  });

  it('[multi-agent-isolation] sibling agents in one project keep separate rooms and inboxes', async () => {
    const a = tenants.a;
    const sibling = await createEvalAgent(
      app,
      a.admin.token,
      a.organizationId,
      'eval-sibling-agent',
    );
    await addProjectMember(app, a.admin.token, a.projectId, sibling.principalId);
    const roomId = await createRoom(app, a.admin.token, a.projectId, 'Agent A only room', [
      a.agent.principalId,
    ]);
    const first = await sendMessage(app, a.projectId, roomId, a.admin.token, {
      intent: 'REQUEST',
      payload: { text: 'Task for agent A only' },
    }).expect(201);
    await drainWorker(delivery);

    const agentAInbox = await inboxFor(a.agent);
    expect(agentAInbox.body.total).toBe(1);
    const entryId = agentAInbox.body.items[0].id as string;
    expect((await inboxFor(sibling)).body.total).toBe(0);

    // The sibling is neither a room participant nor the inbox owner.
    await api(app)
      .get(`/api/v1/projects/${a.projectId}/conversations/${roomId}/messages`)
      .set(bearer(sibling.token))
      .expect(403);
    const siblingSend = await sendMessage(app, a.projectId, roomId, sibling.token, {
      intent: 'NOTIFY',
      payload: { text: 'Sibling intrudes' },
    });
    expect(siblingSend.status).toBe(403);
    await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(sibling.token))
      .expect(404);
    await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(sibling.token))
      .expect(404);
    const entryAfter = await api(app)
      .get(`/api/v1/agents/me/inbox?status=PENDING&limit=10`)
      .set(bearer(a.agent.token))
      .expect(200);
    expect(entryAfter.body.items[0]).toMatchObject({ id: entryId, status: 'PENDING' });

    // Late join: the sibling only receives messages sent after joining.
    await api(app)
      .post(`/api/v1/projects/${a.projectId}/conversations/${roomId}/members`)
      .set(bearer(a.admin.token))
      .send({ principalId: sibling.principalId })
      .expect(201);
    const second = await sendMessage(app, a.projectId, roomId, a.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Now both agents are in the room' },
    }).expect(201);
    await drainWorker(delivery, 'eval-worker-2');
    const siblingInbox = await inboxFor(sibling);
    expect(siblingInbox.body.total).toBe(1);
    expect(siblingInbox.body.items[0].messageId).toBe(second.body.id);
    expect(siblingInbox.body.items[0].messageId).not.toBe(first.body.id);

    const denied = await prisma.auditEvent.count({
      where: {
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
        actorPrincipalId: sibling.principalId,
      },
    });
    expect(denied).toBeGreaterThanOrEqual(2);
  });
});
