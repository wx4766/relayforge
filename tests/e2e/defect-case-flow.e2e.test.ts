import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AckConnector, type FetchLike, type FetchResponseLike } from '@relayforge/ack-sdk';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import {
  ENGINEERING_AUDIT_ACTIONS,
  ENGINEERING_DEFECT_SCHEMA_NAMES,
} from '@relayforge/engineering-domain';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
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

/**
 * M6 E2E golden path (Q-01 first scenario). Everything travels through the real
 * HTTP API, the real worker dispatcher and a real Agent Connector SDK client:
 * suspected defect → evidence request message → worker delivery → agent inbox
 * receipt → agent uploads an Artifact via presigned flow → agent submits
 * evidence → human attaches evidence and classifies CONFIRMED → audit trail.
 */
describe.skipIf(!testDatabaseUrl)('M6 E2E: suspected defect to classified defect', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;
  let delivery: DeliveryService;
  let baseUrl: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    delivery = app.get(DeliveryService);
    await app.listen(0, '127.0.0.1');
    const port = (app.getHttpServer().address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('completes the collaboration flow across human, worker and agent connector', async () => {
    const projectId = tenant.projectId;
    const defectsPath = `/api/v1/projects/${projectId}/defect-cases`;

    // 1. Human creates the suspected defect (linked work item + audit).
    const created = await api(app)
      .post(defectsPath)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', 'e2e-defect-create')
      .send({
        title: 'Checkout fails after upgrade',
        description: '500 returned when submitting the order',
        severity: 'HIGH',
      })
      .expect(201);
    const defectCaseId = created.body.id as string;
    const workItemId = created.body.workItemId as string;
    expect(created.body.status).toBe('SUSPECTED');
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'EVIDENCE_COLLECTION', note: 'Start collecting evidence' })
      .expect(200);

    // 2. Human opens a minimal collaboration room with the agent.
    const room = await api(app)
      .post(`/api/v1/projects/${projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Defect triage room',
        memberPrincipalIds: [tenant.agent.principalId],
      })
      .expect(201);
    const conversationId = room.body.id as string;

    // 3. Human asks the agent for evidence using the registered domain message schema.
    await api(app)
      .post(`/api/v1/projects/${projectId}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', 'e2e-evidence-request')
      .send({
        intent: 'REQUEST',
        schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
        schemaVersion: '1.0',
        payload: {
          defectCaseId,
          requestedEvidence: ['application_log', 'environment_info'],
          reason: 'The report does not include the release-build stack trace',
        },
      })
      .expect(201);

    // 4. Worker drains the outbox and delivers into the agent's durable inbox.
    await delivery.runOnce({ workerId: 'e2e-worker' });
    const inbox = await prisma.inboxEntry.findMany({
      where: {
        projectId,
        recipientPrincipalId: tenant.agent.principalId,
        status: 'PENDING',
      },
    });
    expect(inbox.length).toBeGreaterThanOrEqual(1);

    // 5. Agent polls over real HTTP with the Connector SDK and acknowledges/processes.
    const realFetch = globalThis.fetch.bind(globalThis);
    const bridgingFetch: FetchLike = async (url, init) => {
      if (url.startsWith('http://memory-storage.invalid/relayforge-artifacts/')) {
        const key = url
          .slice('http://memory-storage.invalid/relayforge-artifacts/'.length)
          .split('?')[0] as string;
        storage.putObject(key, Buffer.from(init.body as Uint8Array), init.headers['Content-Type']);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () => '',
        };
      }
      return (await realFetch(url, init as RequestInit)) as unknown as FetchResponseLike;
    };
    const connector = new AckConnector({
      baseUrl,
      credentialId: tenant.agent.credentialId,
      secret: tenant.agent.secret,
      fetchImpl: bridgingFetch,
    });
    const entries = await connector.pollOnce({
      status: 'PENDING',
      limit: 100,
      autoAcknowledge: true,
      autoProcess: true,
    });
    const requestEntry = entries.find(
      (entry) =>
        entry.message.schema === ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST &&
        (entry.message.payload as { defectCaseId?: string }).defectCaseId === defectCaseId,
    );
    expect(requestEntry, 'agent received the domain evidence request').toBeDefined();
    expect(requestEntry?.status).toBe('PROCESSED');

    // 6. Agent uploads evidence via presigned flow (create → PUT → finalize).
    const bytes = new TextEncoder().encode('TypeError: checkout submit failed at order.ts:42');
    const artifact = await connector.uploadArtifact({
      projectId,
      name: 'checkout-stack.log',
      contentType: 'text/plain',
      artifactType: 'relayforge.engineering.log',
      bytes,
      workItemId,
    });
    expect(artifact.status).toBe('AVAILABLE');
    expect(artifact.sourcePrincipalId).toBe(tenant.agent.principalId);
    expect(artifact.workItemId).toBe(workItemId);

    // 7. Agent replies with a schema-validated evidence submission referencing the artifact.
    const submitted = await connector.sendMessage(
      { projectId, conversationId },
      {
        intent: 'RESPONSE',
        schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
        schemaVersion: '1.0',
        payload: {
          defectCaseId,
          summary: 'Collected the release-build stack trace and environment info',
        },
        artifactRefs: [artifact.id],
      },
      { idempotencyKey: 'e2e-evidence-submitted' },
    );
    expect(submitted.artifactRefs).toEqual([artifact.id]);
    expect(submitted.schema).toBe(ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED);

    // 8. Human attaches the evidence, investigates and records a grounded verdict.
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [artifact.id], note: 'Submitted by the test agent' })
      .expect(200);
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING', note: 'Evidence received' })
      .expect(200);
    await delivery.runOnce({ workerId: 'e2e-worker-2' });
    const classified = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'The stack trace reproduces the checkout failure on the release build',
        rootCauseAnalysis: 'Checkout handler dereferences an optional order context',
        evidenceArtifactIds: [artifact.id],
      })
      .expect(200);
    expect(classified.body).toMatchObject({
      status: 'CONFIRMED',
      workItemId,
      classification: {
        verdict: 'CONFIRMED',
        rootCauseAnalysis: 'Checkout handler dereferences an optional order context',
        evidenceArtifactIds: [artifact.id],
        classifiedByPrincipalId: tenant.admin.principalId,
      },
    });

    // 9. The audit trail reconstructs who did what, in order, across domain and ACK.
    const audits = await prisma.auditEvent.findMany({
      where: { OR: [{ resourceId: defectCaseId }, { resourceId: workItemId }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(audits.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        AUDIT_ACTIONS.WORK_ITEM_CREATED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_STATUS_CHANGED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_EVIDENCE_ADDED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED,
      ]),
    );
    const detail = await api(app)
      .get(`${defectsPath}/${defectCaseId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(detail.body.evidence).toHaveLength(1);
    expect(detail.body.evidence[0]).toMatchObject({
      artifactId: artifact.id,
      artifact: { name: 'checkout-stack.log', status: 'AVAILABLE' },
    });
  });
});
