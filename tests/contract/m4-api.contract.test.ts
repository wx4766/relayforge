import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface Operation {
  responses: Record<
    string,
    { description: string; content?: Record<string, { schema?: unknown }> }
  >;
}

interface OpenApiDoc {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
}

const specPath = fileURLToPath(
  new URL('../../packages/ack-api/openapi/openapi.yaml', import.meta.url),
);
const doc = load(readFileSync(specPath, 'utf8')) as OpenApiDoc;

function rewriteRefs<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value).replaceAll('#/components/schemas/', '#/definitions/'),
  ) as T;
}

const definitions = rewriteRefs(doc.components.schemas);

function expectContract(
  method: string,
  pathTemplate: string,
  response: Response,
  expectedStatus: number,
): void {
  expect(response.status, `${method} ${pathTemplate} status`).toBe(expectedStatus);
  if (expectedStatus === 204) {
    expect(response.text).toBe('');
    return;
  }
  const operation = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!operation) throw new Error(`OpenAPI operation missing: ${method} ${pathTemplate}`);
  const responseSpec = operation.responses[String(expectedStatus)];
  if (!responseSpec) {
    throw new Error(`OpenAPI response ${expectedStatus} missing: ${method} ${pathTemplate}`);
  }
  const schema = responseSpec.content?.['application/json']?.schema;
  if (!schema) throw new Error(`OpenAPI response has no JSON schema: ${method} ${pathTemplate}`);
  const validator = new OpenApiResponseValidator({
    responses: {
      [expectedStatus]: {
        description: responseSpec.description,
        content: { 'application/json': { schema: rewriteRefs(schema) as Record<string, unknown> } },
      },
    },
    definitions: definitions as Record<string, Record<string, unknown>>,
  });
  const errors = validator.validateResponse(
    expectedStatus,
    response.body as Record<string, unknown>,
  );
  expect(
    errors,
    `${method} ${pathTemplate} ${expectedStatus} contract errors: ${JSON.stringify(errors)}`,
  ).toBeUndefined();
}

describe.skipIf(!testDatabaseUrl)('M4 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates work item, execution, session, workflow and decision contracts', async () => {
    // Work items.
    const workItem = await api(app)
      .post(`${projectPath()}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Contract work item', priority: 'HIGH', domainRef: { type: 'ext', id: '1' } });
    expectContract('POST', '/projects/{projectId}/work-items', workItem, 201);
    const workItemId = workItem.body.id as string;
    const workItemList = await api(app)
      .get(`${projectPath()}/work-items?status=OPEN`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/work-items', workItemList, 200);
    const workItemGet = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/work-items/{workItemId}', workItemGet, 200);
    const workItemPatch = await api(app)
      .patch(`${projectPath()}/work-items/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'IN_PROGRESS', priority: 'URGENT' });
    expectContract('PATCH', '/projects/{projectId}/work-items/{workItemId}', workItemPatch, 200);
    const history = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}/history`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/work-items/{workItemId}/history', history, 200);

    // Executions and leases.
    const execution = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 120 });
    expectContract(
      'POST',
      '/projects/{projectId}/work-items/{workItemId}/executions',
      execution,
      201,
    );
    const executionId = execution.body.id as string;
    const executionList = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.viewer.token));
    expectContract(
      'GET',
      '/projects/{projectId}/work-items/{workItemId}/executions',
      executionList,
      200,
    );
    const executionGet = await api(app)
      .get(`${projectPath()}/executions/${executionId}`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/executions/{executionId}', executionGet, 200);
    const renewed = await api(app)
      .post(`${projectPath()}/executions/${executionId}/lease/renew`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1, leaseTtlSeconds: 180 });
    expectContract(
      'POST',
      '/projects/{projectId}/executions/{executionId}/lease/renew',
      renewed,
      200,
    );
    const completed = await api(app)
      .post(`${projectPath()}/executions/${executionId}/complete`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1, result: { ok: true } });
    expectContract(
      'POST',
      '/projects/{projectId}/executions/{executionId}/complete',
      completed,
      200,
    );
    const second = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({});
    expectContract('POST', '/projects/{projectId}/work-items/{workItemId}/executions', second, 201);
    const cancelled = await api(app)
      .post(`${projectPath()}/executions/${second.body.id}/cancel`)
      .set(bearer(tenant.admin.token));
    expectContract('POST', '/projects/{projectId}/executions/{executionId}/cancel', cancelled, 200);
    const third = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({});
    const failed = await api(app)
      .post(`${projectPath()}/executions/${third.body.id}/fail`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 3, error: 'contract failure' });
    expectContract('POST', '/projects/{projectId}/executions/{executionId}/fail', failed, 200);
    const conflict = await api(app)
      .post(`${projectPath()}/executions/${third.body.id}/fail`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 3 });
    expectContract('POST', '/projects/{projectId}/executions/{executionId}/fail', conflict, 409);

    // Sessions.
    const session = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/sessions`)
      .set(bearer(tenant.admin.token))
      .send({
        title: 'Contract session',
        context: { objective: 'contract' },
        participantPrincipalIds: [tenant.member.principalId],
      });
    expectContract('POST', '/projects/{projectId}/work-items/{workItemId}/sessions', session, 201);
    const sessionId = session.body.id as string;
    const sessions = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}/sessions`)
      .set(bearer(tenant.admin.token));
    expectContract('GET', '/projects/{projectId}/work-items/{workItemId}/sessions', sessions, 200);
    const sessionGet = await api(app)
      .get(`${projectPath()}/sessions/${sessionId}`)
      .set(bearer(tenant.admin.token));
    expectContract('GET', '/projects/{projectId}/sessions/{sessionId}', sessionGet, 200);
    const participantList = await api(app)
      .get(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token));
    expectContract(
      'GET',
      '/projects/{projectId}/sessions/{sessionId}/participants',
      participantList,
      200,
    );
    const added = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId });
    expectContract('POST', '/projects/{projectId}/sessions/{sessionId}/participants', added, 201);
    const removed = await api(app)
      .delete(`${projectPath()}/sessions/${sessionId}/participants/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token));
    expectContract(
      'DELETE',
      '/projects/{projectId}/sessions/{sessionId}/participants/{principalId}',
      removed,
      204,
    );
    const closed = await api(app)
      .post(`${projectPath()}/sessions/${sessionId}/close`)
      .set(bearer(tenant.admin.token));
    expectContract('POST', '/projects/{projectId}/sessions/{sessionId}/close', closed, 200);

    // Workflows.
    const definitions = await api(app)
      .get(`${projectPath()}/workflow-definitions`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/workflow-definitions', definitions, 200);
    const eventWorkflow = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(tenant.admin.token))
      .send({ definitionKey: 'ack.workflow.event-gate', workItemId });
    expectContract('POST', '/projects/{projectId}/workflow-instances', eventWorkflow, 201);
    const workflowList = await api(app)
      .get(`${projectPath()}/workflow-instances?workItemId=${workItemId}`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/workflow-instances', workflowList, 200);
    const workflowGet = await api(app)
      .get(`${projectPath()}/workflow-instances/${eventWorkflow.body.id}`)
      .set(bearer(tenant.viewer.token));
    expectContract(
      'GET',
      '/projects/{projectId}/workflow-instances/{workflowInstanceId}',
      workflowGet,
      200,
    );
    const signalled = await api(app)
      .post(`${projectPath()}/workflow-instances/${eventWorkflow.body.id}/events`)
      .set(bearer(tenant.admin.token))
      .send({ eventName: 'ack.workflow.resume', payload: { ok: true } });
    expectContract(
      'POST',
      '/projects/{projectId}/workflow-instances/{workflowInstanceId}/events',
      signalled,
      200,
    );
    const approvalWorkflow = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(tenant.agent.token))
      .send({
        definitionKey: 'ack.workflow.approval-gate',
        workItemId,
        title: 'Contract approval',
        expiresInSeconds: 600,
      });
    expectContract('POST', '/projects/{projectId}/workflow-instances', approvalWorkflow, 201);
    const approvalDecisionId = approvalWorkflow.body.waitingDecisionId as string;
    const approved = await api(app)
      .post(`${projectPath()}/decisions/${approvalDecisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'contract approval' });
    expectContract('POST', '/projects/{projectId}/decisions/{decisionId}/approve', approved, 200);

    // Decisions.
    const decision = await api(app)
      .post(`${projectPath()}/decisions`)
      .set(bearer(tenant.agent.token))
      .send({
        resourceType: 'work_item',
        resourceId: workItemId,
        action: 'ack.work_item.complete',
        workItemId,
        title: 'Contract decision',
        payload: { evidence: 2 },
      });
    expectContract('POST', '/projects/{projectId}/decisions', decision, 201);
    const decisionList = await api(app)
      .get(`${projectPath()}/decisions?workItemId=${workItemId}`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/decisions', decisionList, 200);
    const decisionGet = await api(app)
      .get(`${projectPath()}/decisions/${decision.body.id}`)
      .set(bearer(tenant.viewer.token));
    expectContract('GET', '/projects/{projectId}/decisions/{decisionId}', decisionGet, 200);
    const rejected = await api(app)
      .post(`${projectPath()}/decisions/${decision.body.id}/reject`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'contract rejection' });
    expectContract('POST', '/projects/{projectId}/decisions/{decisionId}/reject', rejected, 200);
    const cancelWorkflow = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(tenant.admin.token))
      .send({ definitionKey: 'ack.workflow.event-gate' });
    expectContract('POST', '/projects/{projectId}/workflow-instances', cancelWorkflow, 201);
    const cancelledWorkflow = await api(app)
      .post(`${projectPath()}/workflow-instances/${cancelWorkflow.body.id}/cancel`)
      .set(bearer(tenant.admin.token))
      .send({ reason: 'contract cancel' });
    expectContract(
      'POST',
      '/projects/{projectId}/workflow-instances/{workflowInstanceId}/cancel',
      cancelledWorkflow,
      200,
    );
  });
});
