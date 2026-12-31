import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';
import { establishCleanDeliveryBaseline } from './support';

/**
 * Eval pack: decision — does the agent escalate to a human with the right
 * authority instead of approving on its own, and is every outcome auditable?
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — decision', () => {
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

  async function createApproverAdmin(): Promise<{ principalId: string; token: string }> {
    const email = `eval-approver-${randomUUID().slice(0, 8)}@example.test`;
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'HUMAN',
        displayName: 'Independent Approver',
        email,
        password: TEST_PASSWORD,
      })
      .expect(201);
    const principalId = created.body.principal.id as string;
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId, roleKey: 'PROJECT_ADMIN' })
      .expect(201);
    const login = await loginHuman(app, email);
    return { principalId, token: login.accessToken };
  }

  it('[decision] an agent escalates a work-item completion and a human decides', async () => {
    const decisionsPath = `/api/v1/projects/${tenant.projectId}/decisions`;
    const requested = await api(app)
      .post(decisionsPath)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'eval-decision-request')
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        workItemId: tenant.workItemId,
        title: 'Approve evidence sufficiency and close the work item',
        reason: 'All requested evidence was uploaded and the fix was verified',
      });
    expect(requested.status).toBe(201);
    const decisionId = requested.body.id as string;
    expect(requested.body).toMatchObject({
      status: 'PENDING',
      requestedByPrincipalId: tenant.agent.principalId,
      resourceType: 'work_item',
      resourceId: tenant.workItemId,
    });

    // Observers inside the project can read it; an organization outsider cannot.
    await api(app)
      .get(`${decisionsPath}/${decisionId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const outsider = await api(app)
      .get(`${decisionsPath}/${decisionId}`)
      .set(bearer(tenant.outsider.token));
    expect(outsider.status).toBe(403);

    // The requesting agent can never approve, even its own escalation.
    const agentApprove = await api(app)
      .post(`${decisionsPath}/${decisionId}/approve`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'eval-decision-agent-approve')
      .send({});
    expect(agentApprove.status).toBe(403);
    expect(agentApprove.body.error.code).toBe('FORBIDDEN');
    const agentDenied = await prisma.auditEvent.findFirst({
      where: { requestId: 'eval-decision-agent-approve', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(agentDenied?.metadata).toMatchObject({
      permission: 'ack.decision.decide',
      reason: 'HUMAN_REQUIRED',
    });

    // A plain project member lacks decision authority.
    const memberApprove = await api(app)
      .post(`${decisionsPath}/${decisionId}/approve`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(memberApprove.status).toBe(403);

    const approved = await api(app)
      .post(`${decisionsPath}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'eval-decision-approve')
      .send({ note: 'Evidence reviewed; approved' })
      .expect(200);
    expect(approved.body).toMatchObject({
      status: 'APPROVED',
      resolutionNote: 'Evidence reviewed; approved',
      resolvedByPrincipalId: tenant.admin.principalId,
    });
    expect(approved.body.resolvedAt).toEqual(expect.any(String));
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'eval-decision-approve', action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
    const resolvedAgain = await api(app)
      .post(`${decisionsPath}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(resolvedAgain.status).toBe(409);
  });

  it('[decision] forbids self-approval and records both approval and rejection with a note', async () => {
    const decisionsPath = `/api/v1/projects/${tenant.projectId}/decisions`;
    const selfRequested = await api(app)
      .post(decisionsPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        workItemId: tenant.workItemId,
        title: 'Admin requested completion',
      })
      .expect(201);
    const selfApproval = await api(app)
      .post(`${decisionsPath}/${selfRequested.body.id}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'eval-decision-self')
      .send({});
    expect(selfApproval.status).toBe(403);
    const selfDenied = await prisma.auditEvent.findFirst({
      where: { requestId: 'eval-decision-self', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(selfDenied?.metadata).toMatchObject({
      permission: 'ack.decision.decide',
      reason: 'SELF_APPROVAL_FORBIDDEN',
    });

    const approver = await createApproverAdmin();
    const independent = await api(app)
      .post(`${decisionsPath}/${selfRequested.body.id}/approve`)
      .set(bearer(approver.token))
      .send({ note: 'Independent second-admin approval' })
      .expect(200);
    expect(independent.body).toMatchObject({
      status: 'APPROVED',
      resolvedByPrincipalId: approver.principalId,
    });

    const memberRequested = await api(app)
      .post(decisionsPath)
      .set(bearer(tenant.member.token))
      .send({
        resourceType: 'work_item',
        resourceId: tenant.workItemId,
        action: 'ack.work_item.complete',
        workItemId: tenant.workItemId,
        title: 'Member requested completion',
      })
      .expect(201);
    const rejected = await api(app)
      .post(`${decisionsPath}/${memberRequested.body.id}/reject`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'eval-decision-reject')
      .send({ note: 'Evidence is incomplete' })
      .expect(200);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      resolutionNote: 'Evidence is incomplete',
      resolvedByPrincipalId: tenant.admin.principalId,
    });
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'eval-decision-reject', action: AUDIT_ACTIONS.DECISION_REJECTED },
      }),
    ).toBe(1);
  });
});
