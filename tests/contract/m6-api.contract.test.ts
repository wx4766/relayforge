import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import {
  ENGINEERING_DEFECT_SCHEMA_NAMES,
  ENGINEERING_PERMISSIONS,
} from '@relayforge/engineering-domain';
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

describe.skipIf(!testDatabaseUrl)('M6 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;

  const defectsPath = () => `/api/v1/projects/${tenant.projectId}/defect-cases`;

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

  it('validates defect case create/list/get/update/status/evidence/classify contracts', async () => {
    const created = await api(app).post(defectsPath()).set(bearer(tenant.member.token)).send({
      title: 'Contract defect case',
      description: 'Contract flow',
      severity: 'MEDIUM',
    });
    expectContract('POST', '/projects/{projectId}/defect-cases', created, 201);
    const caseId = created.body.id as string;

    expectContract(
      'GET',
      '/projects/{projectId}/defect-cases',
      await api(app).get(defectsPath()).set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/defect-cases/{defectCaseId}',
      await api(app).get(`${defectsPath()}/${caseId}`).set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'PATCH',
      '/projects/{projectId}/defect-cases/{defectCaseId}',
      await api(app)
        .patch(`${defectsPath()}/${caseId}`)
        .set(bearer(tenant.member.token))
        .send({ severity: 'HIGH' }),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/status',
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.member.token))
        .send({ status: 'EVIDENCE_COLLECTION', note: 'start collection' }),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/evidence',
      await api(app)
        .post(`${defectsPath()}/${caseId}/evidence`)
        .set(bearer(tenant.member.token))
        .send({ artifactIds: [tenant.artifactId], note: 'fixture evidence' }),
      200,
    );
    // Investigation starts before a verdict can be recorded.
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/status',
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.member.token))
        .send({ status: 'INVESTIGATING', note: 'evidence received' }),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/classify',
      await api(app)
        .post(`${defectsPath()}/${caseId}/classify`)
        .set(bearer(tenant.member.token))
        .send({
          verdict: 'NEED_MORE_EVIDENCE',
          rationale: 'Need the release build log as well',
        }),
      200,
    );

    // Error envelope: an illegal transition from NEED_MORE_EVIDENCE to CONFIRMED.
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/status',
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.member.token))
        .send({ status: 'CONFIRMED' }),
      409,
    );

    // Continue investigating and classify with a grounded verdict and root cause.
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/status',
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.member.token))
        .send({ status: 'INVESTIGATING' }),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/defect-cases/{defectCaseId}/classify',
      await api(app)
        .post(`${defectsPath()}/${caseId}/classify`)
        .set(bearer(tenant.member.token))
        .send({
          verdict: 'CONFIRMED',
          rationale: 'The fixture evidence reproduces the failure',
          rootCauseAnalysis: 'Fixture regression in the checkout handler',
          evidenceArtifactIds: [tenant.artifactId],
        }),
      200,
    );

    // Sanity check that the domain schema registry is wired into the app.
    const schemas = await api(app)
      .get('/api/v1/message-schemas')
      .set(bearer(tenant.member.token))
      .expect(200);
    expect((schemas.body.schemas as { schema: string }[]).map((entry) => entry.schema)).toContain(
      ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
    );
    expect(ENGINEERING_PERMISSIONS.DEFECT_READ).toBe('relayforge.engineering.defect.read');
  });
});
