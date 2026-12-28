import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('P2.5 usability and trace propagation', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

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

  it('propagates x-trace-id into audit metadata and outbox payloads', async () => {
    const traceId = 'trace-p25-0001';
    const requestId = 'req-p25-0001';
    const created = await api(app)
      .post(`${projectPath()}/defect-cases`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', requestId)
      .set('x-trace-id', traceId)
      .send({ title: 'Traceable defect', description: 'Observed on Safari' });
    expect(created.status).toBe(201);
    expect(created.headers['x-request-id']).toBe(requestId);
    expect(created.headers['x-trace-id']).toBe(traceId);
    const audit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: created.body.id as string,
        action: 'relayforge.engineering.defect.created',
      },
    });
    expect(audit?.requestId).toBe(requestId);
    expect(audit?.metadata).toMatchObject({ traceId });

    const traceMessage = 'trace-p25-msg-01';
    const message = await api(app)
      .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('x-trace-id', traceMessage)
      .send({ intent: 'NOTIFY', payload: { text: 'trace me' } });
    expect(message.status).toBe(201);
    const outbox = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: message.body.id as string },
    });
    expect(outbox.payload).toMatchObject({ traceId: traceMessage });

    // A malformed incoming trace id is ignored; request id becomes the trace id.
    const fallback = await api(app)
      .get('/api/v1/principals/me')
      .set(bearer(tenant.admin.token))
      .set('x-trace-id', 'short');
    expect(fallback.status).toBe(200);
    expect(fallback.headers['x-trace-id']).toBe(fallback.headers['x-request-id']);
  });

  it('clears defect and linked work item descriptions with explicit null', async () => {
    const created = await api(app)
      .post(`${projectPath()}/defect-cases`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Editable description', description: 'Initial text' })
      .expect(201);
    const defectId = created.body.id as string;
    const workItemId = created.body.workItemId as string;

    const cleared = await api(app)
      .patch(`${projectPath()}/defect-cases/${defectId}`)
      .set(bearer(tenant.admin.token))
      .set('x-trace-id', 'trace-p25-clear')
      .send({ description: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.description).toBeNull();
    const workItem = await prisma.workItem.findUniqueOrThrow({ where: { id: workItemId } });
    expect(workItem.description).toBeNull();
    const clearAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: defectId, action: 'relayforge.engineering.defect.case_updated' },
    });
    expect(clearAudit?.metadata).toMatchObject({
      fields: ['description'],
      workItemSynced: true,
      traceId: 'trace-p25-clear',
    });

    // Omitting description keeps the current value; blank strings are still rejected.
    const titled = await api(app)
      .patch(`${projectPath()}/defect-cases/${defectId}`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Renamed' })
      .expect(200);
    expect(titled.body.description).toBeNull();
    const blank = await api(app)
      .patch(`${projectPath()}/defect-cases/${defectId}`)
      .set(bearer(tenant.admin.token))
      .send({ description: '   ' });
    expect(blank.status).toBe(400);
  });
});
