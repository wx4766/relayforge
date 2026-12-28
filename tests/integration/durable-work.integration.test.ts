import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { ExecutionsService } from '../../applications/relayforge-engineering/backend/src/work/executions.service';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M4 Durable work (work items, executions, sessions)', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let executions: ExecutionsService;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const workItemsPath = () => `${projectPath()}/work-items`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    executions = app.get(ExecutionsService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function createWorkItem(body: Record<string, unknown>, token = tenant.admin.token) {
    return api(app).post(workItemsPath()).set(bearer(token)).send(body);
  }

  async function createControlAgent(suffix = 'control') {
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: `Agent ${suffix}`, agentName: `agent-${suffix}` });
    expect(created.status).toBe(201);
    const principalId = created.body.principal.id as string;
    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);
    const exchanged = await api(app)
      .post('/api/v1/agent/auth')
      .send({
        credentialId: created.body.credential.credentialId,
        secret: created.body.credential.secret,
      })
      .expect(200);
    return { principalId, token: exchanged.body.accessToken as string };
  }

  it('creates, updates, filters and audits work item lifecycle', async () => {
    const created = await createWorkItem(
      {
        title: 'Investigate failing check',
        description: 'First suspected problem',
        priority: 'HIGH',
        assigneePrincipalId: tenant.member.principalId,
        domainRef: { type: 'external.issue', id: 'ext-42' },
      },
      tenant.agent.token,
    );
    expect(created.status).toBe(201);
    const workItemId = created.body.id as string;
    expect(created.body).toMatchObject({
      projectId: tenant.projectId,
      title: 'Investigate failing check',
      description: 'First suspected problem',
      status: 'OPEN',
      priority: 'HIGH',
      assigneePrincipalId: tenant.member.principalId,
      domainRef: { type: 'external.issue', id: 'ext-42' },
      createdByPrincipalId: tenant.agent.principalId,
      closedAt: null,
    });

    const filtered = await api(app)
      .get(
        `${workItemsPath()}?status=OPEN&priority=HIGH&assigneePrincipalId=${tenant.member.principalId}`,
      )
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((filtered.body as { id: string }[]).map((item) => item.id)).toContain(workItemId);

    // Viewers are read-only; unknown or non-project assignees are rejected.
    const viewerCreate = await createWorkItem({ title: 'Denied' }, tenant.viewer.token);
    expect(viewerCreate.status).toBe(403);
    expect(viewerCreate.body.error.code).toBe('FORBIDDEN');
    const outsiderAssignee = await createWorkItem({
      title: 'Bad assignee',
      assigneePrincipalId: tenant.outsider.principalId,
    });
    expect(outsiderAssignee.status).toBe(409);
    const unknownAssignee = await createWorkItem({
      title: 'Unknown assignee',
      assigneePrincipalId: randomUUID(),
    });
    expect(unknownAssignee.status).toBe(404);

    const updated = await api(app)
      .patch(`${workItemsPath()}/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'work-item-update')
      .send({ title: 'Renamed task', priority: 'URGENT' })
      .expect(200);
    expect(updated.body).toMatchObject({ title: 'Renamed task', priority: 'URGENT' });
    const updateAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'work-item-update', action: AUDIT_ACTIONS.WORK_ITEM_UPDATED },
    });
    expect(updateAudit?.metadata).toMatchObject({ fields: ['title', 'priority'] });

    const inProgress = await api(app)
      .patch(`${workItemsPath()}/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'IN_PROGRESS' })
      .expect(200);
    expect(inProgress.body.status).toBe('IN_PROGRESS');
    const done = await api(app)
      .patch(`${workItemsPath()}/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'DONE' })
      .expect(200);
    expect(done.body.status).toBe('DONE');
    expect(done.body.closedAt).not.toBeNull();
    const reopen = await api(app)
      .patch(`${workItemsPath()}/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'OPEN' });
    expect(reopen.status).toBe(409);
    expect(reopen.body.error.code).toBe('CONFLICT');

    // Empty PATCH is a no-op.
    const beforeNoop = await prisma.auditEvent.count({
      where: { resourceId: workItemId, action: AUDIT_ACTIONS.WORK_ITEM_UPDATED },
    });
    await api(app)
      .patch(`${workItemsPath()}/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: workItemId, action: AUDIT_ACTIONS.WORK_ITEM_UPDATED },
      }),
    ).toBe(beforeNoop);

    const history = await api(app)
      .get(`${workItemsPath()}/${workItemId}/history`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const actions = (history.body as { action: string }[]).map((event) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        AUDIT_ACTIONS.WORK_ITEM_CREATED,
        AUDIT_ACTIONS.WORK_ITEM_UPDATED,
        AUDIT_ACTIONS.WORK_ITEM_STATUS_CHANGED,
      ]),
    );
    const statusEvents = (
      history.body as { action: string; metadata?: { from?: string; to?: string } }[]
    ).filter((event) => event.action === AUDIT_ACTIONS.WORK_ITEM_STATUS_CHANGED);
    expect(statusEvents.map((event) => [event.metadata?.from, event.metadata?.to])).toEqual([
      ['OPEN', 'IN_PROGRESS'],
      ['IN_PROGRESS', 'DONE'],
    ]);

    // Human actor is rejected for execution start with the execution permission recorded.
    const humanStart = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'human-execution-start')
      .send({});
    expect(humanStart.status).toBe(403);
    const humanAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'human-execution-start', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(humanAudit?.metadata).toMatchObject({
      permission: 'ack.execution.manage',
      reason: 'AGENT_REQUIRED',
    });
  });

  it('enforces single active lease, fencing tokens, renewal, retry, expiry and cancellation', async () => {
    const created = await createWorkItem({ title: 'Executable work' });
    const workItemId = created.body.id as string;
    const control = await createControlAgent('exec-control');

    // First execution by the fixture agent.
    const first = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 60 })
      .expect(201);
    expect(first.body).toMatchObject({
      workItemId,
      agentPrincipalId: tenant.agent.principalId,
      attemptNumber: 1,
      status: 'RUNNING',
      endedAt: null,
      lease: {
        fencingToken: 1,
        status: 'ACTIVE',
        agentPrincipalId: tenant.agent.principalId,
      },
    });
    const executionOne = first.body.id as string;
    expect(
      (
        await api(app)
          .get(`${workItemsPath()}/${workItemId}`)
          .set(bearer(tenant.admin.token))
          .expect(200)
      ).body.status,
    ).toBe('IN_PROGRESS');

    // At most one active lease per work item.
    const concurrent = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(control.token))
      .send({});
    expect(concurrent.status).toBe(409);
    expect(concurrent.body.error.code).toBe('CONFLICT');

    // Fencing token mismatch is rejected; valid renewal extends the lease.
    const badRenew = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/lease/renew`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 99 });
    expect(badRenew.status).toBe(409);
    const renewed = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/lease/renew`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'lease-renew-1')
      .send({ fencingToken: 1, leaseTtlSeconds: 120 })
      .expect(200);
    expect(renewed.body.lease.lastRenewedAt).not.toBeNull();
    expect(new Date(renewed.body.lease.expiresAt).getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'lease-renew-1', action: AUDIT_ACTIONS.EXECUTION_LEASE_RENEWED },
      }),
    ).toBe(1);

    // Only the owning agent may mutate its execution lease.
    const foreignRenew = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/lease/renew`)
      .set(bearer(control.token))
      .set('x-request-id', 'foreign-renew')
      .send({ fencingToken: 1 });
    expect(foreignRenew.status).toBe(403);
    const foreignAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'foreign-renew', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(foreignAudit?.metadata).toMatchObject({
      permission: 'ack.execution.manage',
      reason: 'EXECUTION_OWNER_REQUIRED',
    });
    const humanRenew = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/lease/renew`)
      .set(bearer(tenant.admin.token))
      .send({ fencingToken: 1 });
    expect(humanRenew.status).toBe(403);

    const badComplete = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/complete`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 2, result: { ok: false } });
    expect(badComplete.status).toBe(409);
    const completed = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/complete`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'exec-complete-1')
      .send({ fencingToken: 1, result: { verdict: 'reproduced' } })
      .expect(200);
    expect(completed.body).toMatchObject({
      status: 'SUCCEEDED',
      result: { verdict: 'reproduced' },
      lease: { status: 'RELEASED' },
    });
    expect(completed.body.endedAt).not.toBeNull();
    const repeatComplete = await api(app)
      .post(`${projectPath()}/executions/${executionOne}/complete`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1 });
    expect(repeatComplete.status).toBe(409);

    // Second execution by another agent; let its lease expire lazily on renew.
    const second = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(control.token))
      .send({ leaseTtlSeconds: 30 })
      .expect(201);
    expect(second.body).toMatchObject({ attemptNumber: 2, lease: { fencingToken: 2 } });
    const executionTwo = second.body.id as string;
    await prisma.lease.update({
      where: { executionId: executionTwo },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expiredRenew = await api(app)
      .post(`${projectPath()}/executions/${executionTwo}/lease/renew`)
      .set(bearer(control.token))
      .send({ fencingToken: 2 });
    expect(expiredRenew.status).toBe(409);
    expect(
      (await prisma.lease.findUniqueOrThrow({ where: { executionId: executionTwo } })).status,
    ).toBe('EXPIRED');
    expect((await prisma.execution.findUniqueOrThrow({ where: { id: executionTwo } })).status).toBe(
      'EXPIRED',
    );
    const staleComplete = await api(app)
      .post(`${projectPath()}/executions/${executionTwo}/complete`)
      .set(bearer(control.token))
      .send({ fencingToken: 2, result: { late: true } });
    expect(staleComplete.status).toBe(409);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: executionTwo, action: AUDIT_ACTIONS.EXECUTION_LEASE_EXPIRED },
      }),
    ).toBe(1);

    // Retry after failure; then cancel; then start again with a higher token.
    const third = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({})
      .expect(201);
    expect(third.body).toMatchObject({ attemptNumber: 3, lease: { fencingToken: 3 } });
    const failed = await api(app)
      .post(`${projectPath()}/executions/${third.body.id}/fail`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 3, error: 'reproduction failed' })
      .expect(200);
    expect(failed.body).toMatchObject({
      status: 'FAILED',
      error: 'reproduction failed',
      lease: { status: 'RELEASED' },
    });

    const fourth = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({})
      .expect(201);
    expect(fourth.body).toMatchObject({ attemptNumber: 4, lease: { fencingToken: 4 } });
    // A non-owning agent cannot cancel another agent's execution; a human project admin can.
    const foreignCancel = await api(app)
      .post(`${projectPath()}/executions/${fourth.body.id}/cancel`)
      .set(bearer(control.token))
      .set('x-request-id', 'foreign-cancel')
      .send({});
    expect(foreignCancel.status).toBe(403);
    const foreignCancelAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'foreign-cancel', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(foreignCancelAudit?.metadata).toMatchObject({
      permission: 'ack.execution.manage',
      reason: 'EXECUTION_OWNER_REQUIRED',
    });
    const cancelled = await api(app)
      .post(`${projectPath()}/executions/${fourth.body.id}/cancel`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'exec-cancel-1')
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: 'CANCELLED',
      lease: { status: 'RELEASED' },
    });
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'exec-cancel-1', action: AUDIT_ACTIONS.EXECUTION_CANCELLED },
      }),
    ).toBe(1);
    const cancelAgain = await api(app)
      .post(`${projectPath()}/executions/${fourth.body.id}/cancel`)
      .set(bearer(tenant.admin.token));
    expect(cancelAgain.status).toBe(409);

    const fifth = await api(app)
      .post(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 5 })
      .expect(201);
    expect(fifth.body).toMatchObject({ attemptNumber: 5, lease: { fencingToken: 5 } });

    // Worker sweep expires overdue leases without any request context.
    await prisma.lease.update({
      where: { executionId: fifth.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await executions.expireDueLeases()).toBeGreaterThanOrEqual(1);
    expect(
      (await prisma.execution.findUniqueOrThrow({ where: { id: fifth.body.id } })).status,
    ).toBe('EXPIRED');

    const history = await api(app)
      .get(`${workItemsPath()}/${workItemId}/executions`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((history.body as { attemptNumber: number }[]).map((item) => item.attemptNumber)).toEqual(
      [1, 2, 3, 4, 5],
    );
    const single = await api(app)
      .get(`${projectPath()}/executions/${executionOne}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(single.body.id).toBe(executionOne);
    const outsiderRead = await api(app)
      .get(`${projectPath()}/executions/${executionOne}`)
      .set(bearer(tenant.outsider.token));
    expect(outsiderRead.status).toBe(403);
  });

  it('enforces session participant ACL, facilitator controls, conversation sync and close semantics', async () => {
    // Fixture session: admin facilitator + member participant.
    await api(app)
      .get(`${projectPath()}/sessions/${tenant.sessionId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    const viewerDenied = await api(app)
      .get(`${projectPath()}/sessions/${tenant.sessionId}`)
      .set(bearer(tenant.viewer.token))
      .set('x-request-id', 'session-viewer-denied');
    expect(viewerDenied.status).toBe(403);
    const viewerAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'session-viewer-denied', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(viewerAudit?.metadata).toMatchObject({
      permission: 'ack.session.read',
      reason: 'SESSION_MEMBERSHIP_MISSING',
    });

    const createSession = await api(app)
      .post(`${workItemsPath()}/${tenant.workItemId}/sessions`)
      .set(bearer(tenant.admin.token))
      .send({
        title: 'Minimal triage session',
        context: { objective: 'triage' },
        participantPrincipalIds: [tenant.member.principalId],
      });
    expect(createSession.status).toBe(201);
    const sessionId = createSession.body.id as string;
    const conversationId = createSession.body.conversationId as string;
    expect(createSession.body).toMatchObject({
      workItemId: tenant.workItemId,
      title: 'Minimal triage session',
      context: { objective: 'triage' },
      status: 'OPEN',
      createdByPrincipalId: tenant.admin.principalId,
      closedAt: null,
    });
    const createdAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: sessionId, action: AUDIT_ACTIONS.SESSION_CREATED },
    });
    expect(createdAudit?.metadata).toMatchObject({ participantCount: 2 });

    const participants = await api(app)
      .get(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(
      (participants.body as { principalId: string; role: string }[]).map((row) => [
        row.principalId,
        row.role,
      ]),
    ).toEqual([
      [tenant.admin.principalId, 'FACILITATOR'],
      [tenant.member.principalId, 'PARTICIPANT'],
    ]);

    // Agent is a project member but not a session participant: independently denied.
    const agentDenied = await api(app)
      .get(`${projectPath()}/sessions/${sessionId}`)
      .set(bearer(tenant.agent.token));
    expect(agentDenied.status).toBe(403);

    // Only the facilitator can add participants.
    const memberAdd = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.member.token))
      .send({ principalId: tenant.agent.principalId });
    expect(memberAdd.status).toBe(403);
    const memberAddAudit = await prisma.auditEvent.findFirst({
      where: { actorPrincipalId: tenant.member.principalId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      orderBy: { createdAt: 'desc' },
    });
    expect(memberAddAudit?.metadata).toMatchObject({ reason: 'SESSION_FACILITATOR_REQUIRED' });

    const added = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId })
      .expect(201);
    expect(added.body).toMatchObject({
      principalId: tenant.agent.principalId,
      role: 'PARTICIPANT',
      status: 'ACTIVE',
      principal: { id: tenant.agent.principalId },
    });
    const duplicateAdd = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId });
    expect(duplicateAdd.status).toBe(409);
    await api(app)
      .get(`${projectPath()}/sessions/${sessionId}`)
      .set(bearer(tenant.agent.token))
      .expect(200);

    // Session conversation membership cannot be changed through the generic conversation API.
    const directAdd = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId });
    expect(directAdd.status).toBe(409);
    const directRemove = await api(app)
      .delete(
        `${projectPath()}/conversations/${conversationId}/members/${tenant.member.principalId}`,
      )
      .set(bearer(tenant.admin.token));
    expect(directRemove.status).toBe(409);

    // Send a message, remove the agent, re-add it: the conversation history before re-join is hidden.
    const message = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'REQUEST', payload: { text: 'Session kickoff' } })
      .expect(201);
    expect(message.body.conversationId).toBe(conversationId);
    const removed = await api(app)
      .delete(`${projectPath()}/sessions/${sessionId}/participants/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    expect(removed.text).toBe('');
    const afterRemoval = await api(app)
      .get(`${projectPath()}/sessions/${sessionId}`)
      .set(bearer(tenant.agent.token));
    expect(afterRemoval.status).toBe(403);
    const sendAfterRemoval = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.agent.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Should fail' } });
    expect(sendAfterRemoval.status).toBe(403);

    await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId })
      .expect(201);
    const agentTimeline = await api(app)
      .get(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect((agentTimeline.body.items as { id: string }[]).map((item) => item.id)).not.toContain(
      message.body.id,
    );
    const adminTimeline = await api(app)
      .get(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((adminTimeline.body.items as { id: string }[]).map((item) => item.id)).toContain(
      message.body.id,
    );

    // Removing the facilitator is rejected.
    const removeFacilitator = await api(app)
      .delete(`${projectPath()}/sessions/${sessionId}/participants/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token));
    expect(removeFacilitator.status).toBe(409);

    // Only the facilitator can close; closed sessions reject membership changes and new messages.
    const memberClose = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/close`)
      .set(bearer(tenant.member.token));
    expect(memberClose.status).toBe(403);
    const closed = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/close`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'session-close')
      .expect(200);
    expect(closed.body.status).toBe('CLOSED');
    expect(closed.body.closedAt).not.toBeNull();
    await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/close`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: sessionId, action: AUDIT_ACTIONS.SESSION_CLOSED },
      }),
    ).toBe(1);
    const addAfterClose = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'session-add-after-close')
      .send({ principalId: tenant.viewer.principalId });
    expect(addAfterClose.status).toBe(403);
    const closedAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'session-add-after-close', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(closedAudit?.metadata).toMatchObject({ reason: 'SESSION_CLOSED' });

    const sendClosed = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Closed' } });
    expect(sendClosed.status).toBe(409);
    expect(sendClosed.body.error.message).toContain('Collaboration session is closed');

    // Listing sessions under a work item is filtered to active participations.
    const adminList = await api(app)
      .get(`${workItemsPath()}/${tenant.workItemId}/sessions`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((adminList.body as { id: string }[]).map((session) => session.id)).toEqual(
      expect.arrayContaining([tenant.sessionId, sessionId]),
    );
    const viewerList = await api(app)
      .get(`${workItemsPath()}/${tenant.workItemId}/sessions`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(viewerList.body).toEqual([]);
    const outsiderCreate = await api(app)
      .post(`${workItemsPath()}/${tenant.workItemId}/sessions`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Bad outsider', participantPrincipalIds: [tenant.outsider.principalId] });
    expect(outsiderCreate.status).toBe(409);
  });

  it('serializes concurrent lease starts and work item transitions with a single winner', async () => {
    const control = await createControlAgent('race-control');
    const racedItem = await createWorkItem({ title: 'Lease race item' });
    expect(racedItem.status).toBe(201);
    const racedId = racedItem.body.id as string;

    // Ten agents race for the same work item: the row lock plus partial unique
    // index must allow exactly one ACTIVE lease and reject the other nine.
    const starts = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        api(app)
          .post(`${workItemsPath()}/${racedId}/executions`)
          .set(bearer(index % 2 === 0 ? tenant.agent.token : control.token))
          .send({ leaseTtlSeconds: 60 }),
      ),
    );
    expect(starts.filter((response) => response.status === 201)).toHaveLength(1);
    expect(starts.filter((response) => response.status === 409)).toHaveLength(9);
    expect(await prisma.execution.count({ where: { workItemId: racedId } })).toBe(1);
    expect(await prisma.lease.count({ where: { workItemId: racedId, status: 'ACTIVE' } })).toBe(1);

    // Ten concurrent PATCHes race to move the item from OPEN to IN_PROGRESS.
    // The first request that observes OPEN wins the conditional update; a
    // request that read OPEN before the winner committed loses with 409, while
    // a request that reads after the commit sees IN_PROGRESS already set and
    // returns an idempotent 200 no-op. The timing-independent invariant is that
    // exactly one real status transition (and audit event) happens.
    const transitionItem = await createWorkItem({ title: 'Transition race item' });
    expect(transitionItem.status).toBe(201);
    const transitionId = transitionItem.body.id as string;
    const transitions = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        api(app)
          .patch(`${workItemsPath()}/${transitionId}`)
          .set(bearer(tenant.admin.token))
          .set('x-request-id', `race-transition-${index}`)
          .send({ status: 'IN_PROGRESS' }),
      ),
    );
    expect(
      transitions.every((response) => response.status === 200 || response.status === 409),
    ).toBe(true);
    const winners = transitions.filter((response) => response.status === 200);
    expect(winners.length).toBeGreaterThanOrEqual(1);
    for (const winner of winners) {
      expect(winner.body.status).toBe('IN_PROGRESS');
    }
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: transitionId, action: AUDIT_ACTIONS.WORK_ITEM_STATUS_CHANGED },
      }),
    ).toBe(1);
    const stored = await prisma.workItem.findUniqueOrThrow({ where: { id: transitionId } });
    expect(stored.status).toBe('IN_PROGRESS');
  });

  it('honors Idempotency-Key across durable-work creation writes', async () => {
    const workItemKey = `wi-${randomUUID()}`;
    const workItemBody = { title: 'Idempotent work item', priority: 'NORMAL' as const };
    const first = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', workItemKey)
      .send(workItemBody);
    const replay = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', workItemKey)
      .send(workItemBody);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(await prisma.workItem.count({ where: { title: 'Idempotent work item' } })).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: first.body.id, action: AUDIT_ACTIONS.WORK_ITEM_CREATED },
      }),
    ).toBe(1);
    const workItemId = first.body.id as string;
    const conflict = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', workItemKey)
      .send({ title: 'Different title' });
    expect(conflict.status).toBe(409);

    // Duplicate execution start with the same key replays instead of 409.
    const executionKey = `exec-${randomUUID()}`;
    const start = () =>
      api(app)
        .post(`${workItemsPath()}/${workItemId}/executions`)
        .set(bearer(tenant.agent.token))
        .set('Idempotency-Key', executionKey)
        .send({ leaseTtlSeconds: 60 });
    const firstStart = await start();
    const secondStart = await start();
    expect(firstStart.status).toBe(201);
    expect(secondStart.status).toBe(201);
    expect(secondStart.body.id).toBe(firstStart.body.id);
    expect(await prisma.execution.count({ where: { workItemId } })).toBe(1);
    expect(await prisma.lease.count({ where: { workItemId } })).toBe(1);

    // Session creation (dedicated conversation created only once).
    const sessionKey = `session-${randomUUID()}`;
    const sessionBody = {
      title: 'Idempotent session',
      participantPrincipalIds: [tenant.member.principalId],
    };
    const createSession = () =>
      api(app)
        .post(`${workItemsPath()}/${workItemId}/sessions`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', sessionKey)
        .send(sessionBody);
    const firstSession = await createSession();
    const secondSession = await createSession();
    expect(firstSession.status).toBe(201);
    expect(secondSession.status).toBe(201);
    expect(secondSession.body.id).toBe(firstSession.body.id);
    expect(
      await prisma.collaborationSession.count({
        where: { workItemId, title: 'Idempotent session' },
      }),
    ).toBe(1);
    expect(
      await prisma.conversation.count({
        where: { projectId: tenant.projectId, title: 'Idempotent session' },
      }),
    ).toBe(1);

    // Workflow creation.
    const workflowKey = `wf-${randomUUID()}`;
    const workflowBody = {
      definitionKey: 'ack.workflow.event-gate',
      workItemId,
      title: 'Idempotent workflow',
    };
    const createWorkflow = () =>
      api(app)
        .post(`${projectPath()}/workflow-instances`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', workflowKey)
        .send(workflowBody);
    const firstWorkflow = await createWorkflow();
    const secondWorkflow = await createWorkflow();
    expect(firstWorkflow.status).toBe(201);
    expect(secondWorkflow.status).toBe(201);
    expect(secondWorkflow.body.id).toBe(firstWorkflow.body.id);
    expect(await prisma.workflowInstance.count({ where: { workItemId } })).toBe(1);

    // Decision creation.
    const decisionKey = `decision-${randomUUID()}`;
    const decisionBody = {
      resourceType: 'work_item',
      resourceId: workItemId,
      action: 'ack.work_item.complete',
      workItemId,
      title: 'Idempotent decision',
    };
    const createDecision = () =>
      api(app)
        .post(`${projectPath()}/decisions`)
        .set(bearer(tenant.member.token))
        .set('Idempotency-Key', decisionKey)
        .send(decisionBody);
    const firstDecision = await createDecision();
    const secondDecision = await createDecision();
    expect(firstDecision.status).toBe(201);
    expect(secondDecision.status).toBe(201);
    expect(secondDecision.body.id).toBe(firstDecision.body.id);
    expect(await prisma.decision.count({ where: { workItemId } })).toBe(1);
  });
});
