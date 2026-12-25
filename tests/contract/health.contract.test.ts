import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../applications/relayforge-engineering/backend/src/app.module';
import { configureApp } from '../../applications/relayforge-engineering/backend/src/app.setup';

interface OpenApiDoc {
  paths: Record<
    string,
    {
      get: {
        responses: Record<
          string,
          { content?: Record<string, { schema: Record<string, unknown> }> }
        >;
      };
    }
  >;
  components: { schemas: Record<string, Record<string, unknown>> };
}

function loadHealthValidator(): OpenApiResponseValidator {
  const specPath = fileURLToPath(
    new URL('../../packages/ack-api/openapi/openapi.yaml', import.meta.url),
  );
  const doc = load(readFileSync(specPath, 'utf8')) as OpenApiDoc;
  const rawSchema =
    doc.paths['/health']?.get.responses['200']?.content?.['application/json']?.schema;
  if (!rawSchema) throw new Error('OpenAPI document is missing /health 200 schema');
  const ref = rawSchema.$ref;
  let schema = rawSchema;
  if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
    const target = doc.components.schemas[ref.replace('#/components/schemas/', '')];
    if (!target) throw new Error(`Unknown schema ref: ${ref}`);
    schema = target;
  }
  return new OpenApiResponseValidator({
    responses: {
      '200': {
        description: 'Service is healthy',
        content: { 'application/json': { schema } },
      },
    },
  });
}

describe('GET /api/v1/health — OpenAPI contract', () => {
  let app: INestApplication;
  const validator = loadHealthValidator();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('response body matches the OpenAPI HealthResponse schema', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    const errors = validator.validateResponse(200, response.body as Record<string, unknown>);
    expect(errors).toBeUndefined();
  });

  it('returns the documented health envelope', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'relayforge-engineering-backend',
      version: '0.1.0',
    });
    expect(typeof response.body.timestamp).toBe('string');
    expect(Number.isNaN(Date.parse(response.body.timestamp))).toBe(false);
  });

  it('assigns a request-id header and echoes it in the body', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    const headerValue = response.headers['x-request-id'];
    expect(typeof headerValue).toBe('string');
    expect(response.body.requestId).toBe(headerValue);
  });

  it('preserves a well-formed caller-supplied x-request-id', async () => {
    const supplied = 'trace-abc-12345';
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('x-request-id', supplied)
      .expect(200);
    expect(response.headers['x-request-id']).toBe(supplied);
    expect(response.body.requestId).toBe(supplied);
  });

  it('replaces an unsafe caller-supplied x-request-id', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('x-request-id', 'bad id with spaces')
      .expect(200);
    expect(response.headers['x-request-id']).not.toBe('bad id with spaces');
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });
});
