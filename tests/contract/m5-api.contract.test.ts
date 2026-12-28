import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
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

describe.skipIf(!testDatabaseUrl)('M5 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;

  const artifactsPath = () => `/api/v1/projects/${tenant.projectId}/artifacts`;

  beforeAll(async () => {
    app = await createTestApp();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates artifact metadata, upload ticket, finalize, download and delete contracts', async () => {
    const bytes = Buffer.from('contract artifact', 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const created = await api(app)
      .post(artifactsPath())
      .set(bearer(tenant.member.token))
      .send({ name: 'contract.txt', contentType: 'text/plain', sizeBytes: bytes.length, sha256 });
    expectContract('POST', '/projects/{projectId}/artifacts', created, 201);
    const artifactId = created.body.artifact.id as string;

    expectContract(
      'GET',
      '/projects/{projectId}/artifacts',
      await api(app).get(artifactsPath()).set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/artifacts/{artifactId}',
      await api(app).get(`${artifactsPath()}/${artifactId}`).set(bearer(tenant.member.token)),
      200,
    );

    storage.putObject(
      ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
      bytes,
      'text/plain',
    );
    expectContract(
      'POST',
      '/projects/{projectId}/artifacts/{artifactId}/finalize',
      await api(app)
        .post(`${artifactsPath()}/${artifactId}/finalize`)
        .set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/artifacts/{artifactId}/download-url',
      await api(app)
        .post(`${artifactsPath()}/${artifactId}/download-url`)
        .set(bearer(tenant.member.token)),
      200,
    );

    // Error envelope: a pending artifact has no download URL.
    const pending = await api(app)
      .post(artifactsPath())
      .set(bearer(tenant.member.token))
      .send({
        name: 'pending.txt',
        contentType: 'text/plain',
        sizeBytes: 1,
        sha256: createHash('sha256').update('x').digest('hex'),
      });
    expectContract(
      'POST',
      '/projects/{projectId}/artifacts/{artifactId}/download-url',
      await api(app)
        .post(`${artifactsPath()}/${pending.body.artifact.id}/download-url`)
        .set(bearer(tenant.member.token)),
      409,
    );

    expectContract(
      'DELETE',
      '/projects/{projectId}/artifacts/{artifactId}',
      await api(app).delete(`${artifactsPath()}/${artifactId}`).set(bearer(tenant.admin.token)),
      204,
    );
  });
});
