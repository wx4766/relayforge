import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { DecisionsService } from '../../applications/relayforge-engineering/backend/src/work/decisions.service';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M4 Workflow and Decision', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let decisions: DecisionsService;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const decisionsPath = () => `${projectPath()}/decisions`;
  const workflowsPath = () => `${projectPath()}/workflow-instances`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    decisions = app.get(DecisionsService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function createWorkItem(title: string) {
    const created = await api(app)
      .post(`${projectPath()}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title });
    expect(created.status).toBe(201);
    return created.body.id as string;
  }

  async function createApproverAdmin() {
    const email = `approver-${randomUUID().slice(0, 8)}@example.test`;
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'HUMAN',
        displayName: 'Independent Approver',
        email,
        password: TEST_PASSWORD,
      });
    expect(created.status).toBe(201);
    const principalId = created.body.principal.id as string;
    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId, roleKey: 'PROJECT_ADMIN' })
      .expect(201);
    const login = await loginHuman(app, email);
    return { principalId, token: login.accessToken };
  }

  it('requests, approves, rejects and expires decisions with separation of duties', async () => {
    const requested = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'decision-request-1')
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        workItemId: tenant.workItemId,
        title: 'Approve classification',
        reason: 'Evidence looks sufficient',
      });
    expect(requested.status).toBe(201);
    const decisionId = requested.body.id as string;
    expect(requested.body).toMatchObject({
      projectId: tenant.projectId,
      workflowInstanceId: null,
      workItemId: tenant.workItemId,
      decisionType: 'ack.decision.generic',
      title: 'Approve classification',
      resourceType: 'work_item',
      resourceId: tenant.workItemId,
      action: 'ack.work_item.complete',
      requestedByPrincipalId: tenant.agent.principalId,
      reason: 'Evidence looks sufficient',
      status: 'PENDING',
      resolvedByPrincipalId: null,
      resolvedAt: null,
      expiresAt: null,
    });
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'decision-request-1', action: AUDIT_ACTIONS.DECISION_REQUESTED },
      }),
    ).toBe(1);

    const filtered = await api(app)
      .get(
        `${decisionsPath()}?status=PENDING&workItemId=${tenant.workItemId}&resourceType=work_item`,
      )
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((filtered.body as { id: string }[]).map((item) => item.id)).toContain(decisionId);
    await api(app)
      .get(`${decisionsPath()}/${decisionId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const outsider = await api(app)
      .get(`${decisionsPath()}/${decisionId}`)
      .set(bearer(tenant.outsider.token));
    expect(outsider.status).toBe(403);

    // Agents can never decide, even a decision they requested themselves.
    const agentApprove = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'decision-agent-approve')
      .send({});
    expect(agentApprove.status).toBe(403);
    expect(agentApprove.body.error.code).toBe('FORBIDDEN');
    const agentAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'decision-agent-approve', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(agentAudit?.metadata).toMatchObject({
      permission: 'ack.decision.decide',
      reason: 'HUMAN_REQUIRED',
    });

    // A project member without decision.decide cannot decide either.
    const memberApprove = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(memberApprove.status).toBe(403);

    const approved = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'decision-approve-1')
      .send({ note: 'Approved after review' })
      .expect(200);
    expect(approved.body).toMatchObject({
      status: 'APPROVED',
      resolutionNote: 'Approved after review',
      resolvedByPrincipalId: tenant.admin.principalId,
    });
    expect(approved.body.resolvedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'decision-approve-1', action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
    const repeat = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(repeat.status).toBe(409);

    // Rejection path.
    const memberDecision = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.member.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        workItemId: tenant.workItemId,
      })
      .expect(201);
    const rejected = await api(app)
      .post(`${decisionsPath()}/${memberDecision.body.id}/reject`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'decision-reject-1')
      .send({ note: 'Evidence incomplete' })
      .expect(200);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      resolutionNote: 'Evidence incomplete',
    });
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'decision-reject-1', action: AUDIT_ACTIONS.DECISION_REJECTED },
      }),
    ).toBe(1);

    // Self-approval is forbidden; a second human admin can approve instead.
    const selfRequested = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
      })
      .expect(201);
    const selfApproval = await api(app)
      .post(`${decisionsPath()}/${selfRequested.body.id}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'decision-self-approve')
      .send({});
    expect(selfApproval.status).toBe(403);
    const selfAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'decision-self-approve', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(selfAudit?.metadata).toMatchObject({
      permission: 'ack.decision.decide',
      reason: 'SELF_APPROVAL_FORBIDDEN',
    });
    const approver = await createApproverAdmin();
    const independent = await api(app)
      .post(`${decisionsPath()}/${selfRequested.body.id}/approve`)
      .set(bearer(approver.token))
      .send({ note: 'Independent approval' })
      .expect(200);
    expect(independent.body.resolvedByPrincipalId).toBe(approver.principalId);

    // Expiry via the worker sweep.
    const expiring = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        expiresInSeconds: 60,
      })
      .expect(201);
    await prisma.decision.update({
      where: { id: expiring.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await decisions.expireDueDecisions()).toBeGreaterThanOrEqual(1);
    const expiredRow = await prisma.decision.findUniqueOrThrow({
      where: { id: expiring.body.id },
    });
    expect(expiredRow.status).toBe('EXPIRED');
    expect(expiredRow.resolvedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: expiring.body.id, action: AUDIT_ACTIONS.DECISION_EXPIRED },
      }),
    ).toBe(1);
    const afterExpiry = await api(app)
      .post(`${decisionsPath()}/${expiring.body.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(afterExpiry.status).toBe(409);

    // Lazy expiry on resolution attempt also commits EXPIRED.
    const lazyExpiring = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        expiresInSeconds: 60,
      })
      .expect(201);
    await prisma.decision.update({
      where: { id: lazyExpiring.body.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lazyApprove = await api(app)
      .post(`${decisionsPath()}/${lazyExpiring.body.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(lazyApprove.status).toBe(409);
    expect(lazyApprove.body.error.message).toContain('expired');
    expect(
      (await prisma.decision.findUniqueOrThrow({ where: { id: lazyExpiring.body.id } })).status,
    ).toBe('EXPIRED');

    // Validation: unknown work item is out of scope; invalid identifiers are 400.
    const unknownWorkItem = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .send({
        resourceType: 'work_item',
        resourceId: randomUUID(),
        action: 'ack.work_item.complete',
        workItemId: randomUUID(),
      });
    expect(unknownWorkItem.status).toBe(404);
    const invalidResourceType = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .send({ resourceType: 'X', resourceId: 'abc', action: 'ack.work_item.complete' });
    expect(invalidResourceType.status).toBe(400);
    const blankResourceId = await api(app)
      .post(decisionsPath())
      .set(bearer(tenant.agent.token))
      .send({ resourceType: 'work_item', resourceId: '   ', action: 'ack.work_item.complete' });
    expect(blankResourceId.status).toBe(400);
  });

  it('persists workflow state, signals events and resolves approval gates with lease release', async () => {
    const definitions = await api(app)
      .get(`${projectPath()}/workflow-definitions`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(definitions.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'ack.workflow.approval-gate',
          version: '1.0',
          stepType: 'REQUEST_DECISION',
        }),
        expect.objectContaining({
          key: 'ack.workflow.event-gate',
          version: '1.0',
          stepType: 'WAIT_FOR_EVENT',
        }),
      ]),
    );

    // Event gate: wait, reject wrong events, complete on the awaited event.
    const eventWorkflow = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'workflow-event-create')
      .send({ definitionKey: 'ack.workflow.event-gate', workItemId: tenant.workItemId })
      .expect(201);
    expect(eventWorkflow.body).toMatchObject({
      workItemId: tenant.workItemId,
      definitionKey: 'ack.workflow.event-gate',
      definitionVersion: '1.0',
      status: 'WAITING_EVENT',
      waitingEventName: 'ack.workflow.resume',
      waitingDecisionId: null,
      version: 1,
      completedAt: null,
    });
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'workflow-event-create', action: AUDIT_ACTIONS.WORKFLOW_CREATED },
      }),
    ).toBe(1);
    const eventWorkflowId = eventWorkflow.body.id as string;
    const wrongEvent = await api(app)
      .post(`${workflowsPath()}/${eventWorkflowId}/events`)
      .set(bearer(tenant.admin.token))
      .send({ eventName: 'ack.workflow.something-else' });
    expect(wrongEvent.status).toBe(409);
    const signalled = await api(app)
      .post(`${workflowsPath()}/${eventWorkflowId}/events`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'workflow-event-signal')
      .send({ eventName: 'ack.workflow.resume', payload: { ok: true } })
      .expect(200);
    expect(signalled.body).toMatchObject({
      status: 'COMPLETED',
      version: 2,
      state: { event: { name: 'ack.workflow.resume', payload: { ok: true } } },
    });
    expect(signalled.body.completedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'workflow-event-signal',
          action: AUDIT_ACTIONS.WORKFLOW_EVENT_RECEIVED,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'workflow-event-signal',
          action: AUDIT_ACTIONS.WORKFLOW_COMPLETED,
        },
      }),
    ).toBe(1);
    const signalAgain = await api(app)
      .post(`${workflowsPath()}/${eventWorkflowId}/events`)
      .set(bearer(tenant.admin.token))
      .send({ eventName: 'ack.workflow.resume' });
    expect(signalAgain.status).toBe(409);

    const unknownDefinition = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.admin.token))
      .send({ definitionKey: 'ack.workflow.unknown' });
    expect(unknownDefinition.status).toBe(400);

    // Approval gate: an execution lease held by the creator is released on the wait state.
    const approvalItemId = await createWorkItem('Approval target');
    const execution = await api(app)
      .post(`${projectPath()}/work-items/${approvalItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 300 })
      .expect(201);
    const executionId = execution.body.id as string;
    const approvalWorkflow = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'workflow-approval-create')
      .send({
        definitionKey: 'ack.workflow.approval-gate',
        workItemId: approvalItemId,
        title: 'Merge approval',
        context: { change: 'abc123' },
        expiresInSeconds: 3600,
      })
      .expect(201);
    expect(approvalWorkflow.body).toMatchObject({
      workItemId: approvalItemId,
      status: 'WAITING_DECISION',
      state: { change: 'abc123' },
      waitingEventName: null,
      version: 1,
    });
    expect(approvalWorkflow.body.waitingDecisionId).toBeTruthy();
    const workflowId = approvalWorkflow.body.id as string;
    const decisionId = approvalWorkflow.body.waitingDecisionId as string;
    const decision = await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } });
    expect(decision).toMatchObject({
      workflowInstanceId: workflowId,
      workItemId: approvalItemId,
      decisionType: 'ack.decision.approval',
      title: 'Merge approval',
      resourceType: 'work_item',
      resourceId: approvalItemId,
      action: 'ack.workflow.complete',
      requestedByPrincipalId: tenant.agent.principalId,
      status: 'PENDING',
    });
    expect(decision.expiresAt).not.toBeNull();

    // Waiting for a human must not hold the lease: released, execution WAITING, no active lease.
    const leaseAfterWait = await prisma.lease.findUniqueOrThrow({
      where: { executionId },
    });
    expect(leaseAfterWait).toMatchObject({ status: 'RELEASED' });
    expect((await prisma.execution.findUniqueOrThrow({ where: { id: executionId } })).status).toBe(
      'WAITING',
    );
    expect(
      await prisma.lease.count({ where: { workItemId: approvalItemId, status: 'ACTIVE' } }),
    ).toBe(0);
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'workflow-approval-create',
          action: AUDIT_ACTIONS.EXECUTION_WAITING,
        },
      }),
    ).toBe(1);
    // Another attempt can start while the human decision is pending.
    const retryExecution = await api(app)
      .post(`${projectPath()}/work-items/${approvalItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 300 })
      .expect(201);
    expect(retryExecution.body).toMatchObject({
      attemptNumber: 2,
      lease: { fencingToken: 2, status: 'ACTIVE' },
    });

    const approved = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'workflow-approval-approved')
      .send({ note: 'LGTM' })
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');
    const workflowAfterApproval = await prisma.workflowInstance.findUniqueOrThrow({
      where: { id: workflowId },
    });
    expect(workflowAfterApproval).toMatchObject({ status: 'COMPLETED', version: 2 });
    expect(workflowAfterApproval.completedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'workflow-approval-approved',
          action: AUDIT_ACTIONS.WORKFLOW_COMPLETED,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'workflow-approval-approved',
          action: AUDIT_ACTIONS.DECISION_APPROVED,
        },
      }),
    ).toBe(1);

    // Rejection drives the linked workflow to FAILED.
    const rejectItemId = await createWorkItem('Rejection target');
    const rejectWorkflow = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.agent.token))
      .send({ definitionKey: 'ack.workflow.approval-gate', workItemId: rejectItemId })
      .expect(201);
    const rejected = await api(app)
      .post(`${decisionsPath()}/${rejectWorkflow.body.waitingDecisionId}/reject`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'Not ready' })
      .expect(200);
    expect(rejected.body.status).toBe('REJECTED');
    expect(
      (await prisma.workflowInstance.findUniqueOrThrow({ where: { id: rejectWorkflow.body.id } }))
        .status,
    ).toBe('FAILED');

    // Decision expiry drives the linked workflow to FAILED and records both audits.
    const expireItemId = await createWorkItem('Expiry target');
    const expireWorkflow = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.agent.token))
      .send({
        definitionKey: 'ack.workflow.approval-gate',
        workItemId: expireItemId,
        expiresInSeconds: 60,
      })
      .expect(201);
    const expireDecisionId = expireWorkflow.body.waitingDecisionId as string;
    await prisma.decision.update({
      where: { id: expireDecisionId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await decisions.expireDueDecisions()).toBeGreaterThanOrEqual(1);
    expect(
      (await prisma.decision.findUniqueOrThrow({ where: { id: expireDecisionId } })).status,
    ).toBe('EXPIRED');
    expect(
      (await prisma.workflowInstance.findUniqueOrThrow({ where: { id: expireWorkflow.body.id } }))
        .status,
    ).toBe('FAILED');
    const expiredWorkflowAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: expireWorkflow.body.id,
        action: AUDIT_ACTIONS.WORKFLOW_FAILED,
      },
    });
    expect(expiredWorkflowAudit?.metadata).toMatchObject({ decisionOutcome: 'EXPIRED' });

    // Cancelling a waiting workflow also cancels its pending decision.
    const cancelItemId = await createWorkItem('Cancel target');
    const cancelWorkflow = await api(app)
      .post(workflowsPath())
      .set(bearer(tenant.agent.token))
      .send({ definitionKey: 'ack.workflow.approval-gate', workItemId: cancelItemId })
      .expect(201);
    const cancelDecisionId = cancelWorkflow.body.waitingDecisionId as string;
    const cancelled = await api(app)
      .post(`${workflowsPath()}/${cancelWorkflow.body.id}/cancel`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'workflow-cancel-1')
      .send({ reason: 'Scope changed' })
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.completedAt).not.toBeNull();
    expect(
      (await prisma.decision.findUniqueOrThrow({ where: { id: cancelDecisionId } })).status,
    ).toBe('CANCELLED');
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'workflow-cancel-1', action: AUDIT_ACTIONS.WORKFLOW_CANCELLED },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'workflow-cancel-1', action: AUDIT_ACTIONS.DECISION_CANCELLED },
      }),
    ).toBe(1);
    const cancelAgain = await api(app)
      .post(`${workflowsPath()}/${cancelWorkflow.body.id}/cancel`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(cancelAgain.status).toBe(409);

    // Listing and reading respect project scope and filters.
    const listed = await api(app)
      .get(`${workflowsPath()}?workItemId=${approvalItemId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((listed.body as { id: string }[]).map((item) => item.id)).toEqual([workflowId]);
    await api(app)
      .get(`${workflowsPath()}/${workflowId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const outsider = await api(app)
      .get(`${workflowsPath()}/${workflowId}`)
      .set(bearer(tenant.outsider.token));
    expect(outsider.status).toBe(403);
  });

  it('resolves a decision exactly once under ten concurrent approvals', async () => {
    const itemId = await createWorkItem('Decision race');
    const requested = await api(app).post(decisionsPath()).set(bearer(tenant.agent.token)).send({
      resourceType: 'work_item',
      resourceId: itemId,
      action: 'ack.work_item.complete',
      workItemId: itemId,
      title: 'Race approval',
      reason: 'Concurrent approvals',
    });
    expect(requested.status).toBe(201);
    const decisionId = requested.body.id as string;

    const approvals = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        api(app)
          .post(`${decisionsPath()}/${decisionId}/approve`)
          .set(bearer(tenant.admin.token))
          .set('x-request-id', `race-decision-${index}`)
          .send({ note: `approval-${index}` }),
      ),
    );
    expect(approvals.filter((response) => response.status === 200)).toHaveLength(1);
    expect(approvals.filter((response) => response.status === 409)).toHaveLength(9);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: decisionId, action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
    const stored = await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } });
    expect(stored.status).toBe('APPROVED');
  });
});
