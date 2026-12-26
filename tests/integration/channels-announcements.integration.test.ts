import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture, type TwoTenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M2-03 Channels and announcements', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
  let tenant: TenantFixture;

  const channelsPath = (projectId: string = tenant.projectId) =>
    `/api/v1/projects/${projectId}/channels`;
  const channelPath = (channelId: string, projectId: string = tenant.projectId) =>
    `${channelsPath(projectId)}/${channelId}`;
  const messagesPath = (channelId: string, projectId: string = tenant.projectId) =>
    `${channelPath(channelId, projectId)}/messages`;
  const announcementsPath = (channelId: string, projectId: string = tenant.projectId) =>
    `${channelPath(channelId, projectId)}/announcements`;
  const projectMessagesPath = (projectId: string = tenant.projectId) =>
    `/api/v1/projects/${projectId}/messages`;

  const state: Record<string, string> = {};

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    const a = await seedTenantFixture(app, prisma, 'a');
    const b = await seedTenantFixture(app, prisma, 'b');
    tenants = { a, b };
    tenant = a;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  function createChannel(
    type: 'PROJECT_PUBLIC' | 'PROJECT_PRIVATE' | 'ANNOUNCEMENT',
    slug: string,
    name: string,
    token: string = tenant.admin.token,
    projectId: string = tenant.projectId,
  ) {
    return api(app).post(channelsPath(projectId)).set(bearer(token)).send({ type, slug, name });
  }

  it('creates channels and enforces type-based visibility and management authority', async () => {
    const publicChannel = await createChannel(
      'PROJECT_PUBLIC',
      'public-room',
      'Public Room',
    ).expect(201);
    expect(publicChannel.body).toMatchObject({
      projectId: tenant.projectId,
      type: 'PROJECT_PUBLIC',
      slug: 'public-room',
      name: 'Public Room',
      status: 'ACTIVE',
      createdByPrincipalId: tenant.admin.principalId,
      disabledAt: null,
    });
    const publicId = publicChannel.body.id as string;
    state.publicChannelId = publicId;

    const privateChannel = await createChannel(
      'PROJECT_PRIVATE',
      'private-room',
      'Private Room',
    ).expect(201);
    state.privateChannelId = privateChannel.body.id as string;

    const news = await createChannel('ANNOUNCEMENT', 'news', 'News').expect(201);
    state.newsChannelId = news.body.id as string;

    const createdAudit = await prisma.auditEvent.findFirst({
      where: { action: AUDIT_ACTIONS.CHANNEL_CREATED, resourceId: publicId },
    });
    expect(createdAudit?.metadata).toMatchObject({
      type: 'PROJECT_PUBLIC',
      slug: 'public-room',
    });

    // Creator is seeded as channel OWNER.
    const members = await api(app)
      .get(`${channelPath(publicId)}/members`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(members.body).toHaveLength(1);
    expect(members.body[0]).toMatchObject({
      principalId: tenant.admin.principalId,
      role: 'OWNER',
      status: 'ACTIVE',
    });

    // Slug is project-scoped and validated.
    const duplicateSlug = await createChannel('PROJECT_PUBLIC', 'public-room', 'Again');
    expect(duplicateSlug.status).toBe(409);
    expect(duplicateSlug.body.error.code).toBe('CONFLICT');
    await createChannel(
      'PROJECT_PUBLIC',
      'public-room',
      'Other project',
      tenant.admin.token,
      tenant.secondaryProjectId,
    ).expect(201);
    const invalidSlug = await api(app)
      .post(channelsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'PROJECT_PUBLIC', slug: 'Bad Slug!', name: 'Bad' });
    expect(invalidSlug.status).toBe(400);

    // Only humans with ack.channel.manage may create channels.
    const memberCreate = await createChannel(
      'PROJECT_PUBLIC',
      'member-room',
      'Member Room',
      tenant.member.token,
    );
    expect(memberCreate.status).toBe(403);
    const agentCreate = await createChannel(
      'PROJECT_PUBLIC',
      'agent-room',
      'Agent Room',
      tenant.agent.token,
    );
    expect(agentCreate.status).toBe(403);

    // Listing hides PROJECT_PRIVATE channels from non-members.
    const viewerList = await api(app)
      .get(channelsPath())
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const viewerIds = (viewerList.body as { id: string }[]).map((row) => row.id);
    expect(viewerIds).toEqual(
      expect.arrayContaining([tenant.channelId, publicId, state.newsChannelId]),
    );
    expect(viewerIds).not.toContain(state.privateChannelId);

    const adminList = await api(app)
      .get(channelsPath())
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((adminList.body as { id: string }[]).map((row) => row.id)).toContain(
      state.privateChannelId,
    );

    // Direct access to a PRIVATE channel requires active membership.
    const deniedPrivate = await api(app)
      .get(channelPath(state.privateChannelId))
      .set('x-request-id', 'channel-private-viewer')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(deniedPrivate.body.error.code).toBe('FORBIDDEN');
    const privateAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-private-viewer', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(privateAudit?.metadata).toMatchObject({
      permission: 'ack.channel.read',
      reason: 'CHANNEL_MEMBERSHIP_MISSING',
    });
    expect(privateAudit?.resourceType).toBe('channel');

    await api(app)
      .get(messagesPath(state.privateChannelId))
      .set(bearer(tenant.viewer.token))
      .expect(403);
    const memberSendDenied = await api(app)
      .post(messagesPath(state.privateChannelId))
      .set('x-request-id', 'channel-private-send')
      .set(bearer(tenant.member.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Cannot send yet' } })
      .expect(403);
    expect(memberSendDenied.body.error.code).toBe('FORBIDDEN');
    const sendAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-private-send', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(sendAudit?.metadata).toMatchObject({
      permission: 'ack.message.send',
      reason: 'CHANNEL_MEMBERSHIP_MISSING',
    });

    // Managers administer channels without being members: the admin removes
    // themselves and can still manage, but reading content still requires
    // channel membership (management is not a content read grant).
    await api(app)
      .delete(`${channelPath(state.privateChannelId)}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    await api(app)
      .get(channelPath(state.privateChannelId))
      .set(bearer(tenant.admin.token))
      .expect(403);
    await api(app)
      .patch(channelPath(state.privateChannelId))
      .set(bearer(tenant.admin.token))
      .send({ description: 'Managed remotely' })
      .expect(200);

    const added = await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set('x-request-id', 'channel-add-member')
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    expect(added.body).toMatchObject({
      principalId: tenant.member.principalId,
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    const addAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-add-member', action: AUDIT_ACTIONS.CHANNEL_MEMBER_ADDED },
    });
    expect(addAudit?.metadata).toMatchObject({
      principalId: tenant.member.principalId,
      reactivated: false,
    });

    await api(app)
      .get(channelPath(state.privateChannelId))
      .set(bearer(tenant.member.token))
      .expect(200);
    await api(app)
      .get(messagesPath(state.privateChannelId))
      .set(bearer(tenant.member.token))
      .expect(200);

    const duplicateAdd = await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId });
    expect(duplicateAdd.status).toBe(409);
    const outsiderAdd = await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.outsider.principalId });
    expect(outsiderAdd.status).toBe(409);
    const otherTenantAdd = await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenants.b.member.principalId });
    expect(otherTenantAdd.status).toBe(404);
    const unknownAdd = await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: randomUUID() });
    expect(unknownAdd.status).toBe(404);

    // Removal revokes access immediately.
    await api(app)
      .delete(`${channelPath(state.privateChannelId)}/members/${tenant.member.principalId}`)
      .set('x-request-id', 'channel-remove-member')
      .set(bearer(tenant.admin.token))
      .expect(204);
    const removeAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-remove-member', action: AUDIT_ACTIONS.CHANNEL_MEMBER_REMOVED },
    });
    expect(removeAudit?.metadata).toMatchObject({ principalId: tenant.member.principalId });
    await api(app)
      .get(channelPath(state.privateChannelId))
      .set(bearer(tenant.member.token))
      .expect(403);
    const removeAgain = await api(app)
      .delete(`${channelPath(state.privateChannelId)}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token));
    expect(removeAgain.status).toBe(404);

    // Re-adding marks the membership as reactivated.
    await api(app)
      .post(`${channelPath(state.privateChannelId)}/members`)
      .set('x-request-id', 'channel-readd-member')
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    const readdAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-readd-member', action: AUDIT_ACTIONS.CHANNEL_MEMBER_ADDED },
    });
    expect(readdAudit?.metadata).toMatchObject({
      principalId: tenant.member.principalId,
      reactivated: true,
    });
  });

  it('stores subscriptions idempotently and cleans them up on channel member removal', async () => {
    const publicId = state.publicChannelId;
    const privateId = state.privateChannelId;

    const first = await api(app)
      .put(`${channelPath(publicId)}/subscriptions/me`)
      .set('x-request-id', 'sub-create')
      .set(bearer(tenant.member.token))
      .expect(200);
    const second = await api(app)
      .put(`${channelPath(publicId)}/subscriptions/me`)
      .set('x-request-id', 'sub-create-again')
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body).toMatchObject({
      channelId: publicId,
      principalId: tenant.member.principalId,
    });
    const createdAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'sub-create', action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_CREATED },
    });
    expect(createdAudit).not.toBeNull();
    expect(
      await prisma.auditEvent.findFirst({
        where: {
          requestId: 'sub-create-again',
          action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_CREATED,
        },
      }),
    ).toBeNull();

    await api(app)
      .put(`${channelPath(publicId)}/subscriptions/me`)
      .set(bearer(tenant.viewer.token))
      .expect(200);

    const subscriptions = await api(app)
      .get(`${channelPath(publicId)}/subscriptions`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(
      (subscriptions.body as { principalId: string }[]).map((row) => row.principalId).sort(),
    ).toEqual([tenant.member.principalId, tenant.viewer.principalId].sort());

    await api(app)
      .delete(`${channelPath(publicId)}/subscriptions/me`)
      .set('x-request-id', 'sub-delete')
      .set(bearer(tenant.member.token))
      .expect(204);
    await api(app)
      .delete(`${channelPath(publicId)}/subscriptions/me`)
      .set('x-request-id', 'sub-delete-again')
      .set(bearer(tenant.member.token))
      .expect(204);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_DELETED },
      }),
    ).toBe(1);

    // Concurrent first-time subscriptions are idempotent: both callers get the
    // same row and only one creation audit event is written.
    const [raceA, raceB] = await Promise.all([
      api(app)
        .put(`${channelPath(publicId)}/subscriptions/me`)
        .set('x-request-id', 'sub-race-a')
        .set(bearer(tenant.agent.token)),
      api(app)
        .put(`${channelPath(publicId)}/subscriptions/me`)
        .set('x-request-id', 'sub-race-b')
        .set(bearer(tenant.agent.token)),
    ]);
    expect(raceA.status).toBe(200);
    expect(raceB.status).toBe(200);
    expect(raceA.body.id).toBe(raceB.body.id);
    expect(
      await prisma.auditEvent.count({
        where: {
          action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_CREATED,
          actorPrincipalId: tenant.agent.principalId,
          resourceId: publicId,
        },
      }),
    ).toBe(1);

    // Subscribing to a PRIVATE channel still requires channel membership.
    const privateSubscribe = await api(app)
      .put(`${channelPath(privateId)}/subscriptions/me`)
      .set(bearer(tenant.viewer.token));
    expect(privateSubscribe.status).toBe(403);

    // Removing a channel member deletes their subscriptions to that channel.
    await api(app)
      .put(`${channelPath(privateId)}/subscriptions/me`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(
      await prisma.subscription.count({
        where: { channelId: privateId, principalId: tenant.member.principalId },
      }),
    ).toBe(1);
    await api(app)
      .delete(`${channelPath(privateId)}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    expect(
      await prisma.subscription.count({
        where: { channelId: privateId, principalId: tenant.member.principalId },
      }),
    ).toBe(0);
    expect(await prisma.subscription.count({ where: { channelId: privateId } })).toBe(0);

    // Organization member without project membership cannot subscribe.
    const outsiderSubscribe = await api(app)
      .put(`${channelPath(publicId)}/subscriptions/me`)
      .set(bearer(tenant.outsider.token));
    expect(outsiderSubscribe.status).toBe(403);
  });

  it('sends and reads channel messages under channel visibility rules', async () => {
    const publicId = state.publicChannelId;

    const adminMessage = await api(app)
      .post(messagesPath(publicId))
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Hello public' } })
      .expect(201);
    expect(adminMessage.body).toMatchObject({
      projectId: tenant.projectId,
      channelId: publicId,
      conversationId: null,
      senderPrincipalId: tenant.admin.principalId,
      intent: 'NOTIFY',
      schema: 'ack.message.text',
      schemaVersion: '1.0',
      schemaRegistered: true,
      payload: { text: 'Hello public' },
    });

    await api(app)
      .post(messagesPath(publicId))
      .set(bearer(tenant.member.token))
      .send({ intent: 'UPDATE', payload: { text: 'Member update' } })
      .expect(400);

    const memberMessage = await api(app)
      .post(messagesPath(publicId))
      .set(bearer(tenant.member.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Member update' } })
      .expect(201);
    const agentMessage = await api(app)
      .post(messagesPath(publicId))
      .set(bearer(tenant.agent.token))
      .send({ intent: 'ARTIFACT_PUBLISHED', payload: { text: 'Agent report' } })
      .expect(201);
    expect(agentMessage.body.senderPrincipalId).toBe(tenant.agent.principalId);

    const listed = await api(app)
      .get(messagesPath(publicId))
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(listed.body.total).toBe(3);
    expect(listed.body.items.map((item: { id: string }) => item.id)).toEqual([
      adminMessage.body.id,
      memberMessage.body.id,
      agentMessage.body.id,
    ]);

    // VIEWER can read but cannot send; outsiders cannot read at all.
    const viewerSend = await api(app)
      .post(messagesPath(publicId))
      .set(bearer(tenant.viewer.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Viewer cannot send' } });
    expect(viewerSend.status).toBe(403);
    const outsiderRead = await api(app)
      .get(messagesPath(publicId))
      .set(bearer(tenant.outsider.token));
    expect(outsiderRead.status).toBe(403);

    // Channel management is human-only.
    const agentAddMember = await api(app)
      .post(`${channelPath(publicId)}/members`)
      .set(bearer(tenant.agent.token))
      .send({ principalId: tenant.viewer.principalId });
    expect(agentAddMember.status).toBe(403);
  });

  it('publishes announcements with frozen audience snapshots per audience scope', async () => {
    const newsId = state.newsChannelId;

    // Regular messages and replies are not allowed in ANNOUNCEMENT channels.
    const regularSend = await api(app)
      .post(messagesPath(newsId))
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Should fail' } });
    expect(regularSend.status).toBe(409);
    expect(regularSend.body.error.code).toBe('CONFLICT');

    const replyToAnnouncement = await api(app)
      .post(`${projectMessagesPath()}/${tenant.channelMessageId}/replies`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Reply to announcement' } });
    expect(replyToAnnouncement.status).toBe(409);

    // Announcements only go to ANNOUNCEMENT channels.
    const onPublic = await api(app)
      .post(announcementsPath(state.publicChannelId))
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Wrong channel' },
        audience: { scope: 'PROJECT_MEMBERS' },
      });
    expect(onPublic.status).toBe(409);

    // Only humans with ack.channel.publish may publish.
    for (const actor of [tenant.member, tenant.viewer, tenant.agent]) {
      const denied = await api(app)
        .post(announcementsPath(newsId))
        .set(bearer(actor.token))
        .send({
          payload: { text: 'Not allowed' },
          audience: { scope: 'PROJECT_MEMBERS' },
        });
      expect(denied.status).toBe(403);
    }

    const invalidScope = await api(app)
      .post(announcementsPath(newsId))
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Bad scope' }, audience: { scope: 'EVERYONE' } });
    expect(invalidScope.status).toBe(400);

    // Missing or null audiences fail validation instead of crashing the handler.
    for (const body of [
      { payload: { text: 'No audience' } },
      { payload: { text: 'Null audience' }, audience: null },
      { payload: { text: 'Null team' }, audience: { scope: 'PROJECT_MEMBERS', teamId: null } },
    ]) {
      const response = await api(app)
        .post(announcementsPath(newsId))
        .set(bearer(tenant.admin.token))
        .send(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }

    // PROJECT_MEMBERS: every active project member.
    const published = await api(app)
      .post(announcementsPath(newsId))
      .set('x-request-id', 'announce-project')
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Ship notice' },
        audience: { scope: 'PROJECT_MEMBERS' },
      })
      .expect(201);
    expect(published.body.message).toMatchObject({
      projectId: tenant.projectId,
      channelId: newsId,
      conversationId: null,
      senderPrincipalId: tenant.admin.principalId,
      intent: 'NOTIFY',
      schema: 'ack.message.text',
      schemaVersion: '1.0',
      schemaRegistered: true,
      payload: { text: 'Ship notice' },
    });
    expect(published.body.audience).toMatchObject({
      channelId: newsId,
      messageId: published.body.message.id,
      scope: 'PROJECT_MEMBERS',
      teamId: null,
      memberCount: 4,
    });
    const publishAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'announce-project', action: AUDIT_ACTIONS.ANNOUNCEMENT_PUBLISHED },
    });
    expect(publishAudit?.metadata).toMatchObject({
      audienceScope: 'PROJECT_MEMBERS',
      teamId: null,
      memberCount: 4,
    });

    const projectAudience = await api(app)
      .get(`${announcementsPath(newsId)}/${published.body.message.id}/audience`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(projectAudience.body.memberCount).toBe(4);
    expect((projectAudience.body.members as { id: string }[]).map((row) => row.id).sort()).toEqual(
      [
        tenant.admin.principalId,
        tenant.member.principalId,
        tenant.viewer.principalId,
        tenant.agent.principalId,
      ].sort(),
    );

    // TEAM: only active project members of the team.
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);

    const teamPublished = await api(app)
      .post(announcementsPath(newsId))
      .set('x-request-id', 'announce-team')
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
    state.teamAnnouncementId = teamPublished.body.message.id as string;
    const teamAudience = await api(app)
      .get(`${announcementsPath(newsId)}/${state.teamAnnouncementId}/audience`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect((teamAudience.body.members as { id: string }[]).map((row) => row.id).sort()).toEqual(
      [tenant.member.principalId, tenant.viewer.principalId].sort(),
    );
    const teamAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'announce-team', action: AUDIT_ACTIONS.ANNOUNCEMENT_PUBLISHED },
    });
    expect(teamAudit?.metadata).toMatchObject({
      audienceScope: 'TEAM',
      teamId: tenant.teamId,
      memberCount: 2,
    });

    // TEAM audience validation.
    const teamMissing = await api(app)
      .post(announcementsPath(newsId))
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'No team id' },
        audience: { scope: 'TEAM' },
      });
    expect(teamMissing.status).toBe(400);
    const teamOtherProject = await api(app)
      .post(announcementsPath(newsId))
      .set('x-request-id', 'announce-team-cross')
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Wrong project team' },
        audience: { scope: 'TEAM', teamId: tenant.secondaryTeamId },
      });
    expect(teamOtherProject.status).toBe(404);
    expect(teamOtherProject.body.error.code).toBe('NOT_FOUND');

    // CHANNEL_MEMBERS: active channel members, frozen at publish time.
    await api(app)
      .post(`${channelPath(newsId)}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    const channelMembersFirst = await api(app)
      .post(announcementsPath(newsId))
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Channel member notice 1' },
        audience: { scope: 'CHANNEL_MEMBERS' },
      })
      .expect(201);
    expect(channelMembersFirst.body.audience).toMatchObject({
      scope: 'CHANNEL_MEMBERS',
      teamId: null,
      memberCount: 2,
    });
    await api(app)
      .delete(`${channelPath(newsId)}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    const channelMembersSecond = await api(app)
      .post(announcementsPath(newsId))
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Channel member notice 2' },
        audience: { scope: 'CHANNEL_MEMBERS' },
      })
      .expect(201);
    expect(channelMembersSecond.body.audience).toMatchObject({
      scope: 'CHANNEL_MEMBERS',
      memberCount: 1,
    });

    // The earlier snapshot stays frozen even though channel membership changed.
    const frozenOne = await api(app)
      .get(`${announcementsPath(newsId)}/${channelMembersFirst.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(frozenOne.body.memberCount).toBe(2);
    expect((frozenOne.body.members as { id: string }[]).map((row) => row.id).sort()).toEqual(
      [tenant.admin.principalId, tenant.member.principalId].sort(),
    );
    const snapshotTwo = await api(app)
      .get(`${announcementsPath(newsId)}/${channelMembersSecond.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((snapshotTwo.body.members as { id: string }[]).map((row) => row.id)).toEqual([
      tenant.admin.principalId,
    ]);
  });

  it('publishes corrections as new messages and re-resolves the original audience', async () => {
    const newsId = state.newsChannelId;
    const originalId = state.teamAnnouncementId;

    // Team membership shrinks before correction; the original snapshot must not.
    await api(app)
      .delete(
        `/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members/${tenant.viewer.principalId}`,
      )
      .set(bearer(tenant.admin.token))
      .expect(204);

    const corrected = await api(app)
      .post(`${announcementsPath(newsId)}/${originalId}/corrections`)
      .set('x-request-id', 'announce-correct')
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Corrected team notice' } })
      .expect(201);
    expect(corrected.body.message.id).not.toBe(originalId);
    expect(corrected.body.message).toMatchObject({
      channelId: newsId,
      senderPrincipalId: tenant.admin.principalId,
      intent: 'NOTIFY',
      payload: { text: 'Corrected team notice' },
      correctsMessageId: originalId,
    });
    expect(corrected.body.audience).toMatchObject({
      scope: 'TEAM',
      teamId: tenant.teamId,
      memberCount: 1,
    });
    const correctedAudience = await api(app)
      .get(`${announcementsPath(newsId)}/${corrected.body.message.id}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((correctedAudience.body.members as { id: string }[]).map((row) => row.id)).toEqual([
      tenant.member.principalId,
    ]);
    const correctAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'announce-correct', action: AUDIT_ACTIONS.MESSAGE_CORRECTED },
    });
    expect(correctAudit?.metadata).toMatchObject({
      originalMessageId: originalId,
      audienceScope: 'TEAM',
      teamId: tenant.teamId,
      memberCount: 1,
    });

    // Append-only: original message and its snapshot are unchanged.
    const originalMessage = await api(app)
      .get(`${projectMessagesPath()}/${originalId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(originalMessage.body).toMatchObject({
      id: originalId,
      payload: { text: 'Core team notice' },
      correctsMessageId: null,
    });
    const originalAudience = await api(app)
      .get(`${announcementsPath(newsId)}/${originalId}/audience`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(originalAudience.body.memberCount).toBe(2);
    expect((originalAudience.body.members as { id: string }[]).map((row) => row.id).sort()).toEqual(
      [tenant.member.principalId, tenant.viewer.principalId].sort(),
    );

    // Corrections require an ANNOUNCEMENT channel and a real announcement.
    const correctionOnPublic = await api(app)
      .post(`${announcementsPath(state.publicChannelId)}/${originalId}/corrections`)
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Wrong channel correction' } });
    expect(correctionOnPublic.status).toBe(409);

    const correctionUnknown = await api(app)
      .post(`${announcementsPath(newsId)}/${randomUUID()}/corrections`)
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Nobody home' } });
    expect(correctionUnknown.status).toBe(404);

    const correctionCrossChannel = await api(app)
      .post(`${announcementsPath(newsId)}/${tenant.channelMessageId}/corrections`)
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Message from another channel' } });
    expect(correctionCrossChannel.status).toBe(404);

    const invalidCorrection = await api(app)
      .post(`${announcementsPath(newsId)}/${originalId}/corrections`)
      .set('x-request-id', 'announce-correct-invalid')
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: '   ' } });
    expect(invalidCorrection.status).toBe(400);
    const invalidAudit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'announce-correct-invalid',
        action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID,
      },
    });
    expect(invalidAudit).not.toBeNull();

    const correctionByMember = await api(app)
      .post(`${announcementsPath(newsId)}/${originalId}/corrections`)
      .set(bearer(tenant.member.token))
      .send({ payload: { text: 'Member correction' } });
    expect(correctionByMember.status).toBe(403);

    // Audience lookup for a non-announcement message yields 404.
    const regular = await api(app)
      .post(messagesPath(state.publicChannelId))
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Regular message' } })
      .expect(201);
    const missingAudience = await api(app)
      .get(`${announcementsPath(state.publicChannelId)}/${regular.body.id}/audience`)
      .set(bearer(tenant.admin.token));
    expect(missingAudience.status).toBe(404);
  });

  it('updates and disables channels, blocking all subsequent access', async () => {
    const archive = await createChannel('PROJECT_PUBLIC', 'archive', 'Archive').expect(201);
    const archiveId = archive.body.id as string;
    await api(app)
      .post(messagesPath(archiveId))
      .set(bearer(tenant.member.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Archived message' } })
      .expect(201);

    const memberUpdate = await api(app)
      .patch(channelPath(archiveId))
      .set(bearer(tenant.member.token))
      .send({ name: 'Hijacked' });
    expect(memberUpdate.status).toBe(403);

    const nullName = await api(app)
      .patch(channelPath(archiveId))
      .set(bearer(tenant.admin.token))
      .send({ name: null });
    expect(nullName.status).toBe(400);
    expect(nullName.body.error.code).toBe('VALIDATION_ERROR');

    // An empty PATCH is a no-op and does not write an audit event.
    const emptyUpdate = await api(app)
      .patch(channelPath(archiveId))
      .set('x-request-id', 'channel-empty-update')
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    expect(emptyUpdate.body.name).toBe('Archive');
    const emptyUpdateAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-empty-update', action: AUDIT_ACTIONS.CHANNEL_UPDATED },
    });
    expect(emptyUpdateAudit).toBeNull();

    const updated = await api(app)
      .patch(channelPath(archiveId))
      .set('x-request-id', 'channel-update')
      .set(bearer(tenant.admin.token))
      .send({ name: 'Renamed Archive', description: 'Read-only history' })
      .expect(200);
    expect(updated.body).toMatchObject({
      name: 'Renamed Archive',
      description: 'Read-only history',
    });
    const updateAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-update', action: AUDIT_ACTIONS.CHANNEL_UPDATED },
    });
    expect(updateAudit?.metadata).toMatchObject({ fields: ['name', 'description'] });

    const memberDisable = await api(app)
      .post(`${channelPath(archiveId)}/disable`)
      .set(bearer(tenant.member.token));
    expect(memberDisable.status).toBe(403);

    const disabled = await api(app)
      .post(`${channelPath(archiveId)}/disable`)
      .set('x-request-id', 'channel-disable')
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(disabled.body.status).toBe('DISABLED');
    expect(disabled.body.disabledAt).not.toBeNull();
    const disableAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-disable', action: AUDIT_ACTIONS.CHANNEL_DISABLED },
    });
    expect(disableAudit).not.toBeNull();

    // Disabled channels are closed to every caller, including managers.
    const disableAgain = await api(app)
      .post(`${channelPath(archiveId)}/disable`)
      .set(bearer(tenant.admin.token));
    expect(disableAgain.status).toBe(403);

    const denied = await api(app)
      .get(channelPath(archiveId))
      .set('x-request-id', 'channel-disabled-read')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');
    const disabledAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'channel-disabled-read', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(disabledAudit?.metadata).toMatchObject({
      permission: 'ack.channel.read',
      reason: 'CHANNEL_DISABLED',
    });

    await api(app).get(messagesPath(archiveId)).set(bearer(tenant.member.token)).expect(403);
    await api(app)
      .post(messagesPath(archiveId))
      .set(bearer(tenant.member.token))
      .send({ intent: 'NOTIFY', payload: { text: 'After disable' } })
      .expect(403);
    await api(app)
      .patch(channelPath(archiveId))
      .set(bearer(tenant.admin.token))
      .send({ name: 'Still disabled' })
      .expect(403);
    await api(app)
      .put(`${channelPath(archiveId)}/subscriptions/me`)
      .set(bearer(tenant.member.token))
      .expect(403);

    // Disabled channels disappear from listings.
    const memberList = await api(app)
      .get(channelsPath())
      .set(bearer(tenant.member.token))
      .expect(200);
    expect((memberList.body as { id: string }[]).map((row) => row.id)).not.toContain(archiveId);

    // Cross-project, cross-tenant and unknown channel ids.
    const wrongProject = await api(app)
      .get(channelPath(state.publicChannelId, tenant.secondaryProjectId))
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(wrongProject.body.error.code).toBe('NOT_FOUND');
    const crossTenant = await api(app)
      .get(channelPath(tenant.channelId))
      .set(bearer(tenants.b.admin.token));
    expect(crossTenant.status).toBe(403);
    const unknown = await api(app)
      .get(channelPath(randomUUID()))
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });
});
