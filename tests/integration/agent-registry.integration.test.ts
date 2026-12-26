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

describe.skipIf(!testDatabaseUrl)('M2-01 Agent Registry', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
  let tenant: TenantFixture;

  const projectsPath = () => '/api/v1/projects';
  const agentPath = (agentId: string) => `/api/v1/agents/${agentId}`;

  async function agentExchange(credentialId: string, secret: string) {
    return api(app).post('/api/v1/agent/auth').send({ credentialId, secret });
  }

  async function createAgent(
    name: string,
    extra: Record<string, unknown> = {},
  ): Promise<{ principalId: string; credentialId: string; secret: string }> {
    const response = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: name, agentName: name, ...extra })
      .expect(201);
    return {
      principalId: response.body.principal.id,
      credentialId: response.body.credential.credentialId,
      secret: response.body.credential.secret,
    };
  }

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

  it('lists project agents with registration metadata and separates status from presence', async () => {
    const list = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(list.body).toHaveLength(1);
    const registration = list.body[0];
    expect(registration.principalId).toBe(tenant.agent.principalId);
    expect(registration.name).toBe('agent-a');
    expect(registration.status).toBe('ACTIVE');
    expect(registration.runtimeType).toBe('generic');
    expect(registration.version).toBe('0.1.0');
    expect(registration.capabilities).toEqual([]);
    // ACTIVE is a lifecycle state; without a heartbeat the agent is offline.
    expect(registration.presence).toMatchObject({
      online: false,
      lastHeartbeatAt: null,
      onlineWindowSeconds: 60,
    });

    const detail = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents/${tenant.agent.principalId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(detail.body.principalId).toBe(tenant.agent.principalId);

    await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents`)
      .set(bearer(tenant.outsider.token))
      .expect(403);

    // A human principal id is not an agent registration: 404 with an audit event.
    const humanLookup = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents/${tenant.admin.principalId}`)
      .set('x-request-id', 'agent-human-lookup')
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(humanLookup.body.error.code).toBe('NOT_FOUND');
    const humanLookupAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-human-lookup', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(humanLookupAudit?.metadata).toMatchObject({
      reason: 'RESOURCE_OUT_OF_SCOPE',
      permission: 'ack.agent.read',
    });
  });

  it('creates agents with optional runtime metadata', async () => {
    const created = await createAgent('runtime-agent', {
      runtimeType: 'local-cli',
      version: '2.3.4',
    });
    const exchanged = await agentExchange(created.credentialId, created.secret);
    expect(exchanged.status).toBe(200);
    const registration = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(exchanged.body.accessToken))
      .expect(200);
    expect(registration.body).toMatchObject({
      principalId: created.principalId,
      runtimeType: 'local-cli',
      version: '2.3.4',
      status: 'ACTIVE',
    });

    const invalidRuntime = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'AGENT',
        displayName: 'Bad Runtime',
        agentName: 'bad-runtime',
        runtimeType: 'Bad Runtime!',
      });
    expect(invalidRuntime.status).toBe(400);
    expect(invalidRuntime.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lets an agent read and update its own registration but refuses humans', async () => {
    const me = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(me.body.principalId).toBe(tenant.agent.principalId);

    const humanCall = await api(app)
      .get('/api/v1/agents/me/registration')
      .set('x-request-id', 'agent-human-self')
      .set(bearer(tenant.admin.token))
      .expect(403);
    expect(humanCall.body.error.code).toBe('FORBIDDEN');
    const humanAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-human-self', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(humanAudit?.metadata).toMatchObject({ reason: 'AGENT_REQUIRED' });

    const updated = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set('x-request-id', 'agent-self-update')
      .set(bearer(tenant.agent.token))
      .send({
        runtimeType: 'generic-runtime',
        runtimeVersion: '1.2.0',
        version: '1.4.0',
        capabilities: [
          { key: 'code.review', description: 'Reviews changes', version: '1' },
          { key: 'evidence.collect' },
        ],
        heartbeatIntervalSeconds: 45,
      })
      .expect(200);
    expect(updated.body).toMatchObject({
      runtimeType: 'generic-runtime',
      runtimeVersion: '1.2.0',
      version: '1.4.0',
      heartbeatIntervalSeconds: 45,
      capabilities: [
        { key: 'code.review', description: 'Reviews changes', version: '1' },
        { key: 'evidence.collect' },
      ],
    });
    expect(updated.body.presence.onlineWindowSeconds).toBe(90);

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-self-update', action: AUDIT_ACTIONS.AGENT_REGISTRATION_UPDATED },
    });
    expect(audit?.resourceId).toBe(me.body.id);

    const duplicateCapabilities = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ capabilities: [{ key: 'code.review' }, { key: 'code.review' }] });
    expect(duplicateCapabilities.status).toBe(400);
    expect(duplicateCapabilities.body.error.code).toBe('VALIDATION_ERROR');

    const invalidInterval = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ heartbeatIntervalSeconds: 1 });
    expect(invalidInterval.status).toBe(400);

    const unknownField = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ status: 'REVOKED' });
    expect(unknownField.status).toBe(400);
  });

  it('records heartbeats and computes online presence without changing lifecycle status', async () => {
    const heartbeat = await api(app)
      .post('/api/v1/agents/me/heartbeat')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(heartbeat.body).toMatchObject({ online: true, status: 'ACTIVE' });
    expect(heartbeat.body.onlineWindowSeconds).toBe(90);

    const afterBeat = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(afterBeat.body.status).toBe('ACTIVE');
    expect(afterBeat.body.presence.online).toBe(true);
    expect(afterBeat.body.presence.lastHeartbeatAt).toBe(heartbeat.body.lastHeartbeatAt);

    // A stale heartbeat flips presence offline while status stays ACTIVE.
    await prisma.agentRegistration.update({
      where: { principalId: tenant.agent.principalId },
      data: { lastHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    const stale = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(stale.body.status).toBe('ACTIVE');
    expect(stale.body.presence.online).toBe(false);

    // Refresh so later tests start online; human callers are refused.
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(tenant.agent.token)).expect(200);
    const humanHeartbeat = await api(app)
      .post('/api/v1/agents/me/heartbeat')
      .set(bearer(tenant.admin.token))
      .expect(403);
    expect(humanHeartbeat.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects explicit null values for optional registration fields', async () => {
    const before = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .expect(200);
    for (const body of [
      { runtimeType: null },
      { runtimeVersion: null },
      { version: null },
      { capabilities: null },
      { heartbeatIntervalSeconds: null },
    ]) {
      const response = await api(app)
        .patch('/api/v1/agents/me/registration')
        .set(bearer(tenant.agent.token))
        .send(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
    const unchanged = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(unchanged.body).toMatchObject({
      runtimeType: before.body.runtimeType,
      version: before.body.version,
      heartbeatIntervalSeconds: before.body.heartbeatIntervalSeconds,
      capabilities: before.body.capabilities,
    });
  });

  it('suspends, resumes and revokes agents with immediate effect on auth and heartbeats', async () => {
    const agent = tenant.agent;
    const created = await createAgent('control-agent');
    // Registry reads are project-scoped, so the agent must be an active project member.
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: created.principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);
    const exchanged = await agentExchange(created.credentialId, created.secret);
    expect(exchanged.status).toBe(200);
    const controlToken = exchanged.body.accessToken as string;

    // Member lacks ack.agent.manage -> ROLE_PERMISSION_MISSING.
    const memberAttempt = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set('x-request-id', 'agent-suspend-member')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberAttempt.body.error.code).toBe('FORBIDDEN');
    const memberAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-suspend-member', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(memberAudit?.metadata).toMatchObject({
      permission: 'ack.agent.manage',
      reason: 'ROLE_PERMISSION_MISSING',
    });

    // Agents may never manage registrations, even in their own organization.
    const agentAttempt = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set('x-request-id', 'agent-suspend-agent')
      .set(bearer(controlToken))
      .expect(403);
    expect(agentAttempt.body.error.code).toBe('FORBIDDEN');
    const agentAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-suspend-agent', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(agentAudit?.metadata).toMatchObject({ reason: 'HUMAN_REQUIRED' });

    const suspended = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set('x-request-id', 'agent-suspend-admin')
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(suspended.body.status).toBe('SUSPENDED');
    expect(suspended.body.suspendedAt).not.toBeNull();
    expect(suspended.body.presence.online).toBe(false);

    const suspendAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'agent-suspend-admin', action: AUDIT_ACTIONS.AGENT_SUSPENDED },
    });
    expect(suspendAudit?.organizationId).toBe(tenant.organizationId);

    // Existing tokens and credential exchange are rejected while suspended.
    await api(app).get('/api/v1/agents/me/registration').set(bearer(controlToken)).expect(401);
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(controlToken)).expect(401);
    const suspendedExchange = await agentExchange(created.credentialId, created.secret);
    expect(suspendedExchange.status).toBe(401);
    expect(suspendedExchange.body.error.code).toBe('UNAUTHORIZED');

    const secondSuspend = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set(bearer(tenant.admin.token));
    expect(secondSuspend.status).toBe(409);

    const resumed = await api(app)
      .post(`${agentPath(created.principalId)}/resume`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(resumed.body.status).toBe('ACTIVE');
    expect(resumed.body.suspendedAt).toBeNull();

    // Old pre-suspend token stays invalid; a fresh exchange with the same secret works.
    await api(app).get('/api/v1/agents/me/registration').set(bearer(controlToken)).expect(401);
    const freshExchange = await agentExchange(created.credentialId, created.secret);
    expect(freshExchange.status).toBe(200);
    const freshToken = freshExchange.body.accessToken as string;
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(freshToken)).expect(200);

    // Revoke is terminal: credentials die, tokens die, resume/suspend/revoke conflict.
    await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const revoked = await api(app)
      .post(`${agentPath(created.principalId)}/revoke`)
      .set('x-request-id', 'agent-revoke-admin')
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(revoked.body.status).toBe('REVOKED');
    expect(revoked.body.revokedAt).not.toBeNull();

    const resumeRevoked = await api(app)
      .post(`${agentPath(created.principalId)}/resume`)
      .set(bearer(tenant.admin.token));
    expect(resumeRevoked.status).toBe(409);
    const suspendRevoked = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set(bearer(tenant.admin.token));
    expect(suspendRevoked.status).toBe(409);
    const revokeAgain = await api(app)
      .post(`${agentPath(created.principalId)}/revoke`)
      .set(bearer(tenant.admin.token));
    expect(revokeAgain.status).toBe(409);

    // A revoked agent can neither replay tokens nor exchange its credential.
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(freshToken)).expect(401);
    const revokedExchange = await agentExchange(created.credentialId, created.secret);
    expect(revokedExchange.status).toBe(401);
    const revokedCredential = await prisma.credential.findUnique({
      where: { id: created.credentialId },
    });
    expect(revokedCredential?.status).toBe('REVOKED');

    // Registry still exposes the revoked registration for audit visibility.
    const afterRevoke = await api(app)
      .get(`${projectsPath()}/${tenant.projectId}/agents/${created.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(afterRevoke.body.status).toBe('REVOKED');

    // The fixture agent was not touched by these operations.
    const untouched = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(agent.token))
      .expect(200);
    expect(untouched.body.status).toBe('ACTIVE');
  });

  it('rejects unknown agent ids and malformed ids on admin endpoints', async () => {
    const unknown = await api(app)
      .post(`${agentPath(randomUUID())}/suspend`)
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');

    const malformed = await api(app)
      .post('/api/v1/agents/not-a-uuid/suspend')
      .set(bearer(tenant.admin.token))
      .expect(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('does not treat a revoked foreign organization membership as shared ownership', async () => {
    const created = await createAgent('foreign-membership-agent');
    // Simulate a historical (already revoked) membership in another tenant.
    await prisma.organizationMembership.create({
      data: {
        organizationId: tenants.b.organizationId,
        principalId: created.principalId,
        roleKey: 'ORG_MEMBER',
        status: 'REVOKED',
        revokedAt: new Date(),
      },
    });

    const attempt = await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set('x-request-id', 'agent-foreign-revoked-membership')
      .set(bearer(tenants.b.admin.token));
    expect(attempt.status).toBe(403);
    expect(attempt.body.error.code).toBe('FORBIDDEN');

    const audit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'agent-foreign-revoked-membership',
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
      },
    });
    expect(audit?.metadata).toMatchObject({
      permission: 'ack.agent.manage',
      reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
    });
    const row = await prisma.agentRegistration.findUniqueOrThrow({
      where: { principalId: created.principalId },
    });
    expect(row.status).toBe('ACTIVE');
  });

  it('keeps revoke terminal when suspend and revoke race', async () => {
    for (let index = 0; index < 3; index += 1) {
      const created = await createAgent(`race-agent-${index}`);
      const [suspendResponse, revokeResponse] = await Promise.all([
        api(app)
          .post(`${agentPath(created.principalId)}/suspend`)
          .set(bearer(tenant.admin.token)),
        api(app)
          .post(`${agentPath(created.principalId)}/revoke`)
          .set(bearer(tenant.admin.token)),
      ]);
      expect(revokeResponse.status).toBe(200);
      expect([200, 409]).toContain(suspendResponse.status);

      const row = await prisma.agentRegistration.findUniqueOrThrow({
        where: { principalId: created.principalId },
      });
      expect(row.status).toBe('REVOKED');
      expect(row.revokedAt).not.toBeNull();

      const resume = await api(app)
        .post(`${agentPath(created.principalId)}/resume`)
        .set(bearer(tenant.admin.token));
      expect(resume.status).toBe(409);

      const credentials = await prisma.credential.findMany({
        where: { principalId: created.principalId },
      });
      expect(credentials.length).toBeGreaterThan(0);
      expect(credentials.every((credential) => credential.status === 'REVOKED')).toBe(true);
    }
  });

  it('keeps suspended and revoked agents out of collaboration membership and audiences', async () => {
    const created = await createAgent('audience-agent');
    await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: created.principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);

    // While ACTIVE the agent is a full collaborator and audience member.
    await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Active agent room',
        memberPrincipalIds: [created.principalId],
      })
      .expect(201);
    const before = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements`)
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Audience before suspend' },
        audience: { scope: 'PROJECT_MEMBERS' },
      })
      .expect(201);
    const audienceBefore = await api(app)
      .get(
        `${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements/${before.body.message.id}/audience`,
      )
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((audienceBefore.body.members as { id: string }[]).map((member) => member.id)).toContain(
      created.principalId,
    );

    await api(app)
      .post(`${agentPath(created.principalId)}/suspend`)
      .set(bearer(tenant.admin.token))
      .expect(200);

    const conversationAttempt = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Suspended agent room',
        memberPrincipalIds: [created.principalId],
      });
    expect(conversationAttempt.status).toBe(409);
    expect(conversationAttempt.body.error.code).toBe('CONFLICT');

    const channel = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/channels`)
      .set(bearer(tenant.admin.token))
      .send({ type: 'PROJECT_PUBLIC', slug: 'audience-test', name: 'Audience Test' })
      .expect(201);
    const channelMemberAttempt = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/channels/${channel.body.id}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: created.principalId });
    expect(channelMemberAttempt.status).toBe(409);

    const suspendedAnnouncement = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements`)
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Audience after suspend' },
        audience: { scope: 'PROJECT_MEMBERS' },
      })
      .expect(201);
    const afterSuspend = await api(app)
      .get(
        `${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements/${suspendedAnnouncement.body.message.id}/audience`,
      )
      .set(bearer(tenant.admin.token))
      .expect(200);
    const suspendedIds = (afterSuspend.body.members as { id: string }[]).map((member) => member.id);
    expect(suspendedIds).not.toContain(created.principalId);
    expect(afterSuspend.body.memberCount).toBe(suspendedIds.length);

    // Revoked (terminal) agents are excluded the same way.
    await api(app)
      .post(`${agentPath(created.principalId)}/revoke`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const revokedAttempt = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Revoked agent room',
        memberPrincipalIds: [created.principalId],
      });
    expect(revokedAttempt.status).toBe(409);
    const afterRevoke = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements`)
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Audience after revoke' },
        audience: { scope: 'PROJECT_MEMBERS' },
      })
      .expect(201);
    const revokedAudience = await api(app)
      .get(
        `${projectsPath()}/${tenant.projectId}/channels/${tenant.channelId}/announcements/${afterRevoke.body.message.id}/audience`,
      )
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      (revokedAudience.body.members as { id: string }[]).map((member) => member.id),
    ).not.toContain(created.principalId);
  });
});
