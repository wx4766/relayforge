import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { api } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface OpenApiDoc {
  paths: Record<
    string,
    Record<
      string,
      {
        responses: Record<
          string,
          { content?: Record<string, { schema: Record<string, unknown> }> }
        >;
      }
    >
  >;
  components: { schemas: Record<string, Record<string, unknown>> };
}

const spec = load(
  readFileSync(path.resolve(__dirname, '../../packages/ack-api/openapi/openapi.yaml'), 'utf8'),
) as OpenApiDoc;

function deref(schema: Record<string, unknown>): Record<string, unknown> {
  const ref = schema.$ref;
  if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
    const target = spec.components.schemas[ref.replace('#/components/schemas/', '')];
    if (!target) throw new Error(`Unknown schema ref ${ref}`);
    return deref(target);
  }
  const clone: Record<string, unknown> = { ...schema };
  if (schema.properties && typeof schema.properties === 'object') {
    clone.properties = Object.fromEntries(
      Object.entries(schema.properties as Record<string, Record<string, unknown>>).map(
        ([key, value]) => [key, deref(value)],
      ),
    );
  }
  if (schema.items && typeof schema.items === 'object') {
    clone.items = deref(schema.items as Record<string, unknown>);
  }
  return clone;
}

function validatorFor(pathKey: string, method: string, status: string) {
  const operation = spec.paths[pathKey]?.[method];
  const raw = operation?.responses[status]?.content?.['application/json']?.schema;
  if (!raw)
    throw new Error(`Missing OpenAPI schema for ${method.toUpperCase()} ${pathKey} ${status}`);
  return new OpenApiResponseValidator({
    responses: {
      [status]: {
        description: 'Health response',
        content: { 'application/json': { schema: deref(raw) } },
      },
    },
  });
}

describe.skipIf(!testDatabaseUrl)('Phase 4 health probes', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('serves liveness, readiness and dependency probes with OpenAPI-conformant bodies', async () => {
    const live = await api(app).get('/api/v1/health/live');
    expect(live.status).toBe(200);
    expect(live.headers['x-powered-by']).toBeUndefined();
    expect(
      validatorFor('/health/live', 'get', '200').validateResponse(
        200,
        live.body as Record<string, unknown>,
      ),
    ).toBeUndefined();
    expect(live.body).toMatchObject({
      status: 'ok',
      service: 'relayforge-engineering-backend',
      version: '0.1.0',
    });
    expect(live.body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(live.body.requestId).toBe(live.headers['x-request-id']);

    const ready = await api(app).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(
      validatorFor('/health/ready', 'get', '200').validateResponse(
        200,
        ready.body as Record<string, unknown>,
      ),
    ).toBeUndefined();
    expect(ready.body).toMatchObject({
      status: 'ok',
      checks: {
        database: { status: 'ok' },
        migrations: { status: 'ok' },
      },
    });
    expect(typeof ready.body.checks.database.latencyMs).toBe('number');

    const deps = await api(app).get('/api/v1/health/dependencies');
    expect(deps.status).toBe(200);
    expect(
      validatorFor('/health/dependencies', 'get', '200').validateResponse(
        200,
        deps.body as Record<string, unknown>,
      ),
    ).toBeUndefined();
    expect(deps.body).toMatchObject({
      status: 'ok',
      dependencies: {
        database: { status: 'ok' },
        objectStorage: { status: 'ok', versioning: 'in-memory' },
        github: { status: 'disabled' },
      },
    });
  });

  it('reports worker backlog, inbox state, last success and degraded DLQ health', async () => {
    const initial = await api(app).get('/api/v1/health/worker');
    expect(initial.status).toBe(200);
    expect(
      validatorFor('/health/worker', 'get', '200').validateResponse(
        200,
        initial.body as Record<string, unknown>,
      ),
    ).toBeUndefined();
    const pendingOutbox = await prisma.outboxEvent.count({ where: { status: 'PENDING' } });
    expect(pendingOutbox).toBeGreaterThan(0);
    expect(initial.body).toMatchObject({
      status: 'ok',
      thresholds: { maxOutboxBacklog: 100, maxInboxAgeSeconds: 300 },
      worker: {
        outbox: { pending: pendingOutbox, deadLetter: 0 },
        delivery: { deadLetter: 0 },
        inbox: { pending: 0 },
      },
    });
    expect(initial.body.worker.lastSuccessAt).toBeNull();
    expect(initial.body.worker.outbox.oldestOpenAgeSeconds).toBeGreaterThanOrEqual(0);

    const delivery = app.get(DeliveryService);
    const summary = await delivery.runOnce({ workerId: 'health-worker' });
    expect(summary.eventsProcessed).toBeGreaterThanOrEqual(1);

    const afterDispatch = await api(app).get('/api/v1/health/worker');
    expect(afterDispatch.status).toBe(200);
    const pendingInbox = await prisma.inboxEntry.count({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
    });
    expect(afterDispatch.body.worker).toMatchObject({
      outbox: { pending: 0, deadLetter: 0 },
      inbox: { pending: pendingInbox },
    });
    expect(pendingInbox).toBeGreaterThan(0);
    expect(afterDispatch.body.worker.lastSuccessAt).toEqual(expect.any(String));
    expect(afterDispatch.body.worker.delivery.lastDeliveredAt).toEqual(expect.any(String));

    // A dead-lettered outbox event turns worker health to degraded.
    const processed = await prisma.outboxEvent.findFirstOrThrow({ where: { status: 'DONE' } });
    await prisma.outboxEvent.update({
      where: { id: processed.id },
      data: { status: 'DEAD_LETTER' },
    });
    const degraded = await api(app).get('/api/v1/health/worker');
    expect(degraded.status).toBe(200);
    expect(
      validatorFor('/health/worker', 'get', '200').validateResponse(
        200,
        degraded.body as Record<string, unknown>,
      ),
    ).toBeUndefined();
    expect(degraded.body.status).toBe('degraded');
    expect(degraded.body.worker.outbox.deadLetter).toBe(1);

    // Tenant fixture data exists for sanity (public endpoints need no bearer token).
    expect(tenant.projectId).toBeTruthy();
  });
});
