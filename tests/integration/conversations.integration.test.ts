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

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe.skipIf(!testDatabaseUrl)('M2-02 Conversations', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
  let tenant: TenantFixture;

  const projectsPath = () => '/api/v1/projects';
  const conversationsPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/conversations`;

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

  function createGroup(
    title: string,
    memberPrincipalIds: string[],
    token: string = tenant.admin.token,
    projectId: string = tenant.projectId,
  ) {
    return api(app)
      .post(conversationsPath(projectId))
      .set(bearer(token))
      .send({ type: 'GROUP', title, memberPrincipalIds });
  }

  function sendMessage(conversationId: string, token: string, text: string, requestId?: string) {
    const request = api(app)
      .post(`${conversationsPath()}/${conversationId}/messages`)
      .set(bearer(token));
    if (requestId) request.set('x-request-id', requestId);
    return request.send({ intent: 'NOTIFY', payload: { text } });
  }

  it('creates GROUP and DIRECT conversations with strict membership validation', async () => {
    const group = await createGroup('Design sync', [
      tenant.member.principalId,
      tenant.viewer.principalId,
    ]).expect(201);
    expect(group.body).toMatchObject({
      projectId: tenant.projectId,
      type: 'GROUP',
      title: 'Design sync',
      createdByPrincipalId: tenant.admin.principalId,
    });

    const members = await api(app)
      .get(`${conversationsPath()}/${group.body.id}/members`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(members.body).toHaveLength(3);
    const byPrincipal = new Map(
      (members.body as { principalId: string; role: string; status: string }[]).map((row) => [
        row.principalId,
        row,
      ]),
    );
    expect(byPrincipal.get(tenant.admin.principalId)).toMatchObject({
      role: 'OWNER',
      status: 'ACTIVE',
    });
    expect(byPrincipal.get(tenant.member.principalId)).toMatchObject({
      role: 'MEMBER',
      status: 'ACTIVE',
    });
    expect(byPrincipal.get(tenant.viewer.principalId)).toMatchObject({
      role: 'MEMBER',
      status: 'ACTIVE',
    });

    const createdAudit = await prisma.auditEvent.findFirst({
      where: { action: AUDIT_ACTIONS.CONVERSATION_CREATED, resourceId: group.body.id },
    });
    expect(createdAudit?.metadata).toMatchObject({ type: 'GROUP' });

    // Duplicate / self membership and type-specific rules are rejected.
    const duplicate = await createGroup('Dup', [
      tenant.member.principalId,
      tenant.member.principalId,
    ]);
    expect(duplicate.status).toBe(400);
    expect(duplicate.body.error.code).toBe('VALIDATION_ERROR');

    const selfIncluded = await createGroup('Self', [tenant.admin.principalId]);
    expect(selfIncluded.status).toBe(400);

    const directWithTwo = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'DIRECT',
        memberPrincipalIds: [tenant.member.principalId, tenant.viewer.principalId],
      });
    expect(directWithTwo.status).toBe(400);

    const groupWithoutTitle = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'GROUP', memberPrincipalIds: [tenant.member.principalId] });
    expect(groupWithoutTitle.status).toBe(400);

    const unknownPrincipal = await createGroup('Unknown', [randomUUID()]);
    expect(unknownPrincipal.status).toBe(404);
    expect(unknownPrincipal.body.error.code).toBe('NOT_FOUND');

    const otherTenantPrincipal = await createGroup('Cross tenant', [tenants.b.member.principalId]);
    expect(otherTenantPrincipal.status).toBe(404);

    const outsider = await createGroup('Outsider', [tenant.outsider.principalId]);
    expect(outsider.status).toBe(409);
    expect(outsider.body.error.code).toBe('CONFLICT');

    // DIRECT: exactly one other member, no title, one per unordered pair.
    const direct = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.member.token))
      .send({
        type: 'DIRECT',
        title: 'Ignored title',
        memberPrincipalIds: [tenant.admin.principalId],
      })
      .expect(201);
    expect(direct.body).toMatchObject({
      type: 'DIRECT',
      title: null,
      createdByPrincipalId: tenant.member.principalId,
    });
    const directMembers = await api(app)
      .get(`${conversationsPath()}/${direct.body.id}/members`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((directMembers.body as { role: string }[]).every((row) => row.role === 'MEMBER')).toBe(
      true,
    );

    const duplicateDirect = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'DIRECT', memberPrincipalIds: [tenant.member.principalId] });
    expect(duplicateDirect.status).toBe(409);
    expect(duplicateDirect.body.error.code).toBe('CONFLICT');

    const adminViewerDirect = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'DIRECT', memberPrincipalIds: [tenant.viewer.principalId] })
      .expect(201);

    // Viewer cannot create conversations (no ack.conversation.manage).
    const viewerCreate = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.viewer.token))
      .send({ type: 'GROUP', title: 'Nope', memberPrincipalIds: [tenant.member.principalId] });
    expect(viewerCreate.status).toBe(403);

    // Stash ids for later tests via the database-backed API only.
    expect(group.body.id).toBeTruthy();
    expect(adminViewerDirect.body.id).toBeTruthy();
    latestIds.group = group.body.id;
    latestIds.memberAdminDirect = direct.body.id;
    latestIds.adminViewerDirect = adminViewerDirect.body.id;
  });

  const latestIds: Record<string, string> = {};

  it('lists only conversations where the caller has an active membership', async () => {
    const memberList = await api(app)
      .get(conversationsPath())
      .set(bearer(tenant.member.token))
      .expect(200);
    const memberIds = (memberList.body as { id: string }[]).map((row) => row.id);
    expect(memberIds).toContain(latestIds.group);
    expect(memberIds).toContain(latestIds.memberAdminDirect);
    expect(memberIds).not.toContain(latestIds.adminViewerDirect);
    // The fixture GROUP conversation was created by the admin with the member.
    expect(memberIds).toContain(tenant.conversationId);

    const viewerList = await api(app)
      .get(conversationsPath())
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const viewerIds = (viewerList.body as { id: string }[]).map((row) => row.id);
    expect(viewerIds).toContain(latestIds.group);
    expect(viewerIds).toContain(latestIds.adminViewerDirect);
    expect(viewerIds).not.toContain(latestIds.memberAdminDirect);

    const adminList = await api(app)
      .get(conversationsPath())
      .set(bearer(tenant.admin.token))
      .expect(200);
    const adminIds = (adminList.body as { id: string }[]).map((row) => row.id);
    expect(adminIds).toEqual(
      expect.arrayContaining([
        tenant.conversationId,
        latestIds.group,
        latestIds.memberAdminDirect,
        latestIds.adminViewerDirect,
      ]),
    );

    // Organization member without project membership is rejected.
    const outsiderList = await api(app).get(conversationsPath()).set(bearer(tenant.outsider.token));
    expect(outsiderList.status).toBe(403);
  });

  it('enforces active conversation membership on reads, message lists and sends', async () => {
    const deniedRead = await api(app)
      .get(`${conversationsPath()}/${tenant.conversationId}`)
      .set('x-request-id', 'conv-nonmember-read')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(deniedRead.body.error.code).toBe('FORBIDDEN');
    const readAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-nonmember-read', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(readAudit?.metadata).toMatchObject({
      permission: 'ack.conversation.read',
      reason: 'CONVERSATION_MEMBERSHIP_MISSING',
    });

    await api(app)
      .get(`${conversationsPath()}/${tenant.conversationId}/members`)
      .set(bearer(tenant.viewer.token))
      .expect(403);
    await api(app)
      .get(`${conversationsPath()}/${tenant.conversationId}/messages`)
      .set(bearer(tenant.viewer.token))
      .expect(403);
    await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${tenant.conversationMessageId}`)
      .set(bearer(tenant.viewer.token))
      .expect(403);

    // A member with message.send is still refused on a conversation they are not in.
    const deniedSend = await sendMessage(
      latestIds.adminViewerDirect,
      tenant.member.token,
      'Not allowed',
      'conv-nonmember-send',
    );
    expect(deniedSend.status).toBe(403);
    const sendAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-nonmember-send', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(sendAudit?.metadata).toMatchObject({
      permission: 'ack.message.send',
      reason: 'CONVERSATION_MEMBERSHIP_MISSING',
    });

    // Cross-project scoping: another project in the same org sees 404 for the id.
    const wrongProject = await api(app)
      .get(`${conversationsPath(tenant.secondaryProjectId)}/${tenant.conversationId}`)
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(wrongProject.body.error.code).toBe('NOT_FOUND');

    // Another tenant is rejected at project scope.
    const crossTenant = await api(app)
      .get(`${conversationsPath()}/${tenants.b.conversationId}`)
      .set(bearer(tenants.b.admin.token));
    expect(crossTenant.status).toBe(403);

    const unknownId = await api(app)
      .get(`${conversationsPath()}/${randomUUID()}`)
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(unknownId.body.error.code).toBe('NOT_FOUND');
  });

  it('hides messages created before a member joined and resets visibility on re-join', async () => {
    const room = await createGroup('History room', [tenant.member.principalId]).expect(201);
    const roomId = room.body.id as string;
    const roomPath = `${conversationsPath()}/${roomId}`;

    const first = await sendMessage(roomId, tenant.admin.token, 'Before viewer joined').expect(201);
    const firstMessageId = first.body.id as string;

    await tick();
    const addedViewer = await api(app)
      .post(`${roomPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);
    expect(addedViewer.body).toMatchObject({ status: 'ACTIVE', role: 'MEMBER' });
    const firstJoinedAt = addedViewer.body.joinedAt as string;

    // Viewer cannot see the pre-join message in lists, detail or replies.
    const hiddenList = await api(app)
      .get(`${roomPath}/messages`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(hiddenList.body.total).toBe(0);
    expect(hiddenList.body.items).toEqual([]);

    const hiddenDetail = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${firstMessageId}`)
      .set('x-request-id', 'conv-history-detail')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(hiddenDetail.body.error.code).toBe('FORBIDDEN');
    const detailAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-history-detail', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(detailAudit?.metadata).toMatchObject({
      permission: 'ack.message.read',
      reason: 'HISTORY_NOT_VISIBLE',
    });

    await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${firstMessageId}/replies`)
      .set(bearer(tenant.viewer.token))
      .expect(403);

    await tick();
    const second = await sendMessage(roomId, tenant.admin.token, 'After viewer joined').expect(201);
    const secondMessageId = second.body.id as string;

    const visibleList = await api(app)
      .get(`${roomPath}/messages`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(visibleList.body.total).toBe(1);
    expect(visibleList.body.items.map((item: { id: string }) => item.id)).toEqual([
      secondMessageId,
    ]);
    await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/messages/${secondMessageId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);

    // An agent with message.send that joins later is also blocked from old history.
    await tick();
    const addedAgent = await api(app)
      .post(`${roomPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId })
      .expect(201);
    expect(addedAgent.body.joinedAt >= firstJoinedAt).toBe(true);

    const agentHistoryReply = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/messages/${firstMessageId}/replies`)
      .set('x-request-id', 'conv-history-reply')
      .set(bearer(tenant.agent.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Replying to old history' } });
    expect(agentHistoryReply.status).toBe(403);
    const replyAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-history-reply', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(replyAudit?.metadata).toMatchObject({
      permission: 'ack.message.send',
      reason: 'HISTORY_NOT_VISIBLE',
    });

    const agentList = await api(app)
      .get(`${roomPath}/messages`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(agentList.body.total).toBe(0);

    // Removal cuts access immediately.
    await api(app)
      .delete(`${roomPath}/members/${tenant.member.principalId}`)
      .set('x-request-id', 'conv-remove-member')
      .set(bearer(tenant.admin.token))
      .expect(204);
    await api(app).get(roomPath).set(bearer(tenant.member.token)).expect(403);
    const removedSend = await sendMessage(roomId, tenant.member.token, 'After removal');
    expect(removedSend.status).toBe(403);
    const removeAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-remove-member', action: AUDIT_ACTIONS.CONVERSATION_MEMBER_REMOVED },
    });
    expect(removeAudit?.metadata).toMatchObject({ principalId: tenant.member.principalId });

    // Re-adding resets joinedAt: everything sent before the re-join is hidden again.
    await tick();
    const readded = await api(app)
      .post(`${roomPath}/members`)
      .set('x-request-id', 'conv-readd-member')
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    expect(new Date(readded.body.joinedAt).getTime()).toBeGreaterThan(
      new Date(second.body.createdAt).getTime(),
    );
    const readdAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-readd-member', action: AUDIT_ACTIONS.CONVERSATION_MEMBER_ADDED },
    });
    expect(readdAudit?.metadata).toMatchObject({
      principalId: tenant.member.principalId,
      reactivated: true,
    });

    const resetList = await api(app)
      .get(`${roomPath}/messages`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(resetList.body.total).toBe(0);

    await tick();
    const third = await sendMessage(roomId, tenant.admin.token, 'After re-join').expect(201);
    const afterRejoin = await api(app)
      .get(`${roomPath}/messages`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(afterRejoin.body.total).toBe(1);
    expect(afterRejoin.body.items[0].id).toBe(third.body.id);
  });

  it('lets only the owner manage GROUP membership and keeps DIRECT immutable', async () => {
    const group = await createGroup('Owner rules', [tenant.member.principalId]).expect(201);
    const groupId = group.body.id as string;
    const groupPath = `${conversationsPath()}/${groupId}`;

    const memberAdd = await api(app)
      .post(`${groupPath}/members`)
      .set('x-request-id', 'conv-owner-add')
      .set(bearer(tenant.member.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(403);
    expect(memberAdd.body.error.code).toBe('FORBIDDEN');
    const addAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'conv-owner-add', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(addAudit?.metadata).toMatchObject({
      permission: 'ack.conversation.manage',
      reason: 'CONVERSATION_OWNER_REQUIRED',
    });

    await api(app)
      .delete(`${groupPath}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.member.token))
      .expect(403);
    await api(app)
      .delete(`${groupPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.member.token))
      .expect(403);

    await api(app)
      .post(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);
    const duplicateAdd = await api(app)
      .post(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId });
    expect(duplicateAdd.status).toBe(409);

    const outsiderAdd = await api(app)
      .post(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.outsider.principalId });
    expect(outsiderAdd.status).toBe(409);
    const otherTenantAdd = await api(app)
      .post(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenants.b.member.principalId });
    expect(otherTenantAdd.status).toBe(404);
    const unknownAdd = await api(app)
      .post(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: randomUUID() });
    expect(unknownAdd.status).toBe(404);

    const selfRemove = await api(app)
      .delete(`${groupPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token));
    expect(selfRemove.status).toBe(409);

    await api(app)
      .delete(`${groupPath}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    const afterRemove = await api(app)
      .get(`${groupPath}/members`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((afterRemove.body as { principalId: string }[]).map((row) => row.principalId)).toEqual(
      expect.arrayContaining([tenant.admin.principalId, tenant.member.principalId]),
    );
    expect(
      (afterRemove.body as { principalId: string }[]).map((row) => row.principalId),
    ).not.toContain(tenant.viewer.principalId);

    const secondRemove = await api(app)
      .delete(`${groupPath}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.admin.token));
    expect(secondRemove.status).toBe(404);

    // DIRECT membership is fixed: no additions, no removals.
    const direct = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.member.token))
      .send({ type: 'DIRECT', memberPrincipalIds: [tenant.viewer.principalId] })
      .expect(201);
    const directPath = `${conversationsPath()}/${direct.body.id}`;
    const directAdd = await api(app)
      .post(`${directPath}/members`)
      .set(bearer(tenant.member.token))
      .send({ principalId: tenant.admin.principalId });
    expect(directAdd.status).toBe(409);
    expect(directAdd.body.error.code).toBe('CONFLICT');
    const directRemove = await api(app)
      .delete(`${directPath}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.member.token));
    expect(directRemove.status).toBe(409);
    expect(directRemove.body.error.code).toBe('CONFLICT');
  });
});
