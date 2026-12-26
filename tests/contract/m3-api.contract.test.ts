import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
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

describe.skipIf(!testDatabaseUrl)('M3 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    delivery = app.get(DeliveryService);
    await delivery.runOnce({ workerId: 'contract-worker' });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates message delivery listings and inbox receipt contracts', async () => {
    const sent = await api(app)
      .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', 'contract-m3-msg-1')
      .send({ intent: 'NOTIFY', payload: { text: 'Contract delivery message' } });
    expectContract(
      'POST',
      '/projects/{projectId}/conversations/{conversationId}/messages',
      sent,
      201,
    );
    await delivery.runOnce({ workerId: 'contract-worker' });

    const deliveries = await api(app)
      .get(`${projectPath()}/messages/${sent.body.id}/deliveries`)
      .set(bearer(tenant.admin.token));
    expectContract('GET', '/projects/{projectId}/messages/{messageId}/deliveries', deliveries, 200);
    expect(deliveries.body.total).toBe(1);

    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING')
      .set(bearer(tenant.agent.token));
    expectContract('GET', '/agents/me/inbox', inbox, 200);
    const entry = (inbox.body.items as { id: string; messageId: string }[]).find(
      (item) => item.messageId === tenant.channelMessageId,
    );
    expect(entry).toBeDefined();
    const entryId = (entry as { id: string }).id;

    // Process before acknowledge exercises the 409 error envelope contract.
    const tooEarly = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token));
    expectContract('POST', '/agents/me/inbox/{entryId}/process', tooEarly, 409);

    const acked = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/acknowledge`)
      .set(bearer(tenant.agent.token));
    expectContract('POST', '/agents/me/inbox/{entryId}/acknowledge', acked, 200);
    expect(acked.body.status).toBe('ACKNOWLEDGED');

    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${entryId}/process`)
      .set(bearer(tenant.agent.token));
    expectContract('POST', '/agents/me/inbox/{entryId}/process', processed, 200);
    expect(processed.body.status).toBe('PROCESSED');

    const missing = await api(app)
      .post('/api/v1/agents/me/inbox/00000000-0000-4000-8000-000000000000/acknowledge')
      .set(bearer(tenant.agent.token));
    expectContract('POST', '/agents/me/inbox/{entryId}/acknowledge', missing, 404);
  });
});
