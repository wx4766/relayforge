import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deriveAgentLifecycleState,
  isRegistrationOnline,
} from '../../applications/relayforge-engineering/backend/src/agents/agent-lifecycle';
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

describe.skipIf(!testDatabaseUrl)('P1-04 / P0-03 agent lifecycle contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let executions: ExecutionsService;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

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

  async function createAgentWithSession(name: string) {
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'AGENT',
        displayName: `Lifecycle ${name}`,
        agentName: `lifecycle-${name}`,
        runtimeType: 'node',
        version: '0.1.0',
      })
      .expect(201);
    const principalId = created.body.principal.id as string;
    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);
    const exchange = async () => {
      const response = await api(app)
        .post('/api/v1/agent/auth')
        .send({
          credentialId: created.body.credential.credentialId,
          secret: created.body.credential.secret,
        })
        .expect(200);
      return response.body.accessToken as string;
    };
    return { principalId, credentialId: created.body.credential.credentialId as string, exchange };
  }

  async function currentState(principalId: string) {
    const principal = await prisma.principal.findUniqueOrThrow({ where: { id: principalId } });
    const registration = await prisma.agentRegistration.findUniqueOrThrow({
      where: { principalId },
    });
    const activeLease = await prisma.lease.findFirst({
      where: { agentPrincipalId: principalId, status: 'ACTIVE', expiresAt: { gt: new Date() } },
    });
    return {
      view: deriveAgentLifecycleState({
        principalStatus: principal.status,
        registrationStatus: registration.status,
        heartbeatIntervalSeconds: registration.heartbeatIntervalSeconds,
        lastHeartbeatAt: registration.lastHeartbeatAt,
        hasActiveLease: activeLease !== null,
      }),
      online: isRegistrationOnline({
        registrationStatus: registration.status,
        heartbeatIntervalSeconds: registration.heartbeatIntervalSeconds,
        lastHeartbeatAt: registration.lastHeartbeatAt,
      }),
    };
  }

  async function createWorkItem(title: string) {
    const created = await api(app)
      .post(`${projectPath()}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title, description: 'agent lifecycle contract' })
      .expect(201);
    return created.body.id as string;
  }

  it('derives READY/BUSY/OFFLINE/SUSPENDED from persisted rows across a new agent session', async () => {
    const agent = await createAgentWithSession('derive');
    let token = await agent.exchange();
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    expect(await currentState(agent.principalId)).toEqual({ view: 'READY', online: true });

    const workItemId = await createWorkItem('Lifecycle lease');
    const started = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(token))
      .send({ leaseTtlSeconds: 300 })
      .expect(201);
    expect(started.body.lease).toMatchObject({ status: 'ACTIVE', fencingToken: 1 });
    expect(await currentState(agent.principalId)).toEqual({ view: 'BUSY', online: true });

    // Heartbeat expiry makes the agent OFFLINE but never silently drops its lease.
    await prisma.agentRegistration.update({
      where: { principalId: agent.principalId },
      data: { lastHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    expect(await currentState(agent.principalId)).toEqual({ view: 'OFFLINE', online: false });
    expect(await prisma.lease.count({ where: { workItemId, status: 'ACTIVE' } })).toBe(1);

    // A brand-new session (simulating process restart) resumes persisted state.
    token = await agent.exchange();
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    expect(await currentState(agent.principalId)).toEqual({ view: 'BUSY', online: true });

    await api(app)
      .post(`/api/v1/agents/${agent.principalId}/suspend`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(await currentState(agent.principalId)).toEqual({ view: 'SUSPENDED', online: false });
    const denied = await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token));
    expect(denied.status).toBe(401);

    await api(app)
      .post(`/api/v1/agents/${agent.principalId}/resume`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    await api(app)
      .post('/api/v1/agents/me/heartbeat')
      .set(bearer(await agent.exchange()))
      .expect(200);
    expect(await currentState(agent.principalId)).toEqual({ view: 'BUSY', online: true });
  });

  it('keeps one active lease per work item and refuses renewal of an expired lease', async () => {
    const agent = await createAgentWithSession('fencing');
    const token = await agent.exchange();
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    const workItemId = await createWorkItem('Fencing lease');

    const first = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(token))
      .send({ leaseTtlSeconds: 60 })
      .expect(201);
    const secondStart = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 60 });
    expect(secondStart.status).toBe(409);

    await prisma.lease.update({
      where: { executionId: first.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await executions.expireDueLeases();
    expect(expired).toBeGreaterThanOrEqual(1);

    const staleRenew = await api(app)
      .post(`${projectPath()}/executions/${first.body.id}/lease/renew`)
      .set(bearer(token))
      .send({ fencingToken: 1, leaseTtlSeconds: 60 });
    expect(staleRenew.status).toBe(409);
    const staleComplete = await api(app)
      .post(`${projectPath()}/executions/${first.body.id}/complete`)
      .set(bearer(token))
      .send({ fencingToken: 1 });
    expect(staleComplete.status).toBe(409);

    const reassigned = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 60 })
      .expect(201);
    expect(reassigned.body.attemptNumber).toBe(2);
    expect(reassigned.body.lease.fencingToken).toBeGreaterThan(1);
  });

  it('releases the lease while awaiting a decision and preserves the decision across a new session', async () => {
    const agent = await createAgentWithSession('approval');
    let token = await agent.exchange();
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    const workItemId = await createWorkItem('Approval crash target');
    const execution = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(token))
      .send({ leaseTtlSeconds: 300 })
      .expect(201);

    const workflow = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(token))
      .send({
        definitionKey: 'ack.workflow.approval-gate',
        workItemId,
        title: 'Approve recovery',
        expiresInSeconds: 3600,
      })
      .expect(201);
    const decisionId = workflow.body.waitingDecisionId as string;
    expect(decisionId).toBeTruthy();
    expect(
      await prisma.lease.findUniqueOrThrow({ where: { executionId: execution.body.id } }),
    ).toMatchObject({ status: 'RELEASED' });
    expect(
      (await prisma.execution.findUniqueOrThrow({ where: { id: execution.body.id } })).status,
    ).toBe('WAITING');

    // Simulate process restart while the human decision is still pending.
    token = await agent.exchange();
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    expect(await prisma.decision.count({ where: { workItemId } })).toBe(1);
    expect((await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } })).status).toBe(
      'PENDING',
    );

    // The restarted agent cannot resolve its own approval (separation of duties).
    const selfApprove = await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(token))
      .send({ note: 'self' });
    expect(selfApprove.status).toBe(403);

    await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'approved after restart' })
      .expect(200);
    expect(
      (await prisma.workflowInstance.findUniqueOrThrow({ where: { id: workflow.body.id } })).status,
    ).toBe('COMPLETED');
    expect(await prisma.decision.count({ where: { workItemId } })).toBe(1);
  });
});
