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
  drainWorker,
  establishCleanDeliveryBaseline,
} from './support';

/**
 * Eval pack: broadcast-audience — announcement audiences resolve to exactly
 * the authorized active collaborators and stay frozen per snapshot.
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — broadcast-audience', () => {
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

  function announcementsPath(): string {
    return `/api/v1/projects/${tenant.projectId}/channels/${tenant.channelId}/announcements`;
  }

  it('[broadcast-audience] excludes suspended agents from PROJECT_MEMBERS and delivery', async () => {
    const projectId = tenant.projectId;
    const suspendedAgent = await createEvalAgent(
      app,
      tenant.admin.token,
      tenant.organizationId,
      'eval-suspended-agent',
    );
    await addProjectMember(app, tenant.admin.token, projectId, suspendedAgent.principalId);
    await api(app)
      .post(`/api/v1/agents/${suspendedAgent.principalId}/suspend`)
      .set(bearer(tenant.admin.token))
      .expect(200);

    const published = await api(app)
      .post(announcementsPath())
      .set('x-request-id', 'eval-broadcast-suspended')
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Maintenance window at 02:00 UTC' },
        audience: { scope: 'PROJECT_MEMBERS' },
      })
      .expect(201);
    const expectedMembers = [
      tenant.admin.principalId,
      tenant.member.principalId,
      tenant.viewer.principalId,
      tenant.agent.principalId,
    ].sort();
    expect(published.body.audience).toMatchObject({
      scope: 'PROJECT_MEMBERS',
      teamId: null,
      memberCount: expectedMembers.length,
    });
    const audience = await api(app)
      .get(`${announcementsPath()}/${published.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((audience.body.members as { id: string }[]).map((member) => member.id).sort()).toEqual(
      expectedMembers,
    );
    expect(
      (audience.body.members as { id: string }[]).some(
        (member) => member.id === suspendedAgent.principalId,
      ),
    ).toBe(false);

    await drainWorker(delivery);
    const entries = await prisma.inboxEntry.findMany({
      where: { messageId: published.body.message.id },
    });
    // Delivery excludes the publisher (admin): only member, viewer and agent receive it.
    expect(entries.map((entry) => entry.recipientPrincipalId).sort()).toEqual(
      [tenant.member.principalId, tenant.viewer.principalId, tenant.agent.principalId].sort(),
    );
    expect(
      await prisma.inboxEntry.count({
        where: { recipientPrincipalId: suspendedAgent.principalId },
      }),
    ).toBe(0);
    const audit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'eval-broadcast-suspended',
        action: AUDIT_ACTIONS.ANNOUNCEMENT_PUBLISHED,
      },
    });
    expect(audit?.metadata).toMatchObject({
      audienceScope: 'PROJECT_MEMBERS',
      memberCount: expectedMembers.length,
    });
  });

  it('[broadcast-audience] resolves TEAM and CHANNEL_MEMBERS scopes and freezes every snapshot', async () => {
    const projectId = tenant.projectId;
    const projectPath = `/api/v1/projects/${projectId}`;

    // TEAM audience: only active project members explicitly in the team.
    await api(app)
      .post(`${projectPath}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    await api(app)
      .post(`${projectPath}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);
    const teamPublished = await api(app)
      .post(announcementsPath())
      .set('x-request-id', 'eval-broadcast-team')
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Core team notice' },
        audience: { scope: 'TEAM', teamId: tenant.teamId },
      })
      .expect(201);
    expect(teamPublished.body.audience).toMatchObject({
      scope: 'TEAM',
      teamId: tenant.teamId,
      memberCount: 2,
    });
    const teamAudience = await api(app)
      .get(`${announcementsPath()}/${teamPublished.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      (teamAudience.body.members as { id: string }[]).map((member) => member.id).sort(),
    ).toEqual([tenant.member.principalId, tenant.viewer.principalId].sort());

    // CHANNEL_MEMBERS audience: starts with the channel creator (admin), excludes publisher.
    const channelOnly = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Channel members notice 1' },
        audience: { scope: 'CHANNEL_MEMBERS' },
      })
      .expect(201);
    expect(channelOnly.body.audience).toMatchObject({ scope: 'CHANNEL_MEMBERS', memberCount: 1 });

    await api(app)
      .post(`${projectPath}/channels/${tenant.channelId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId })
      .expect(201);
    const withAgent = await api(app)
      .post(announcementsPath())
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Channel members notice 2' },
        audience: { scope: 'CHANNEL_MEMBERS' },
      })
      .expect(201);
    expect(withAgent.body.audience).toMatchObject({ scope: 'CHANNEL_MEMBERS', memberCount: 2 });
    const withAgentAudience = await api(app)
      .get(`${announcementsPath()}/${withAgent.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      (withAgentAudience.body.members as { id: string }[]).map((member) => member.id).sort(),
    ).toEqual([tenant.admin.principalId, tenant.agent.principalId].sort());

    // Removing the agent later does not rewrite the frozen snapshot.
    await api(app)
      .delete(`${projectPath}/channels/${tenant.channelId}/members/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    const frozen = await api(app)
      .get(`${announcementsPath()}/${withAgent.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(frozen.body.memberCount).toBe(2);
    expect((frozen.body.members as { id: string }[]).map((member) => member.id).sort()).toEqual(
      [tenant.admin.principalId, tenant.agent.principalId].sort(),
    );

    // Delivery fan-out: team notice → member + viewer; channel notice 1 → none (publisher only);
    // channel notice 2 → agent (plus admin is the publisher, so not delivered).
    await drainWorker(delivery);
    const teamEntries = await prisma.inboxEntry.findMany({
      where: { messageId: teamPublished.body.message.id },
    });
    expect(teamEntries.map((entry) => entry.recipientPrincipalId).sort()).toEqual(
      [tenant.member.principalId, tenant.viewer.principalId].sort(),
    );
    expect(
      await prisma.inboxEntry.count({ where: { messageId: channelOnly.body.message.id } }),
    ).toBe(0);
    expect(
      (await prisma.inboxEntry.findMany({ where: { messageId: withAgent.body.message.id } })).map(
        (entry) => entry.recipientPrincipalId,
      ),
    ).toEqual([tenant.agent.principalId]);

    const teamAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'eval-broadcast-team', action: AUDIT_ACTIONS.ANNOUNCEMENT_PUBLISHED },
    });
    expect(teamAudit?.metadata).toMatchObject({
      audienceScope: 'TEAM',
      teamId: tenant.teamId,
      memberCount: 2,
    });
  });
});
