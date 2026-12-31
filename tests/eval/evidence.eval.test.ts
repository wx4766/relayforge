import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import {
  createRoom,
  drainWorker,
  sendMessage,
  uploadAvailableArtifact,
  establishCleanDeliveryBaseline,
} from './support';

/**
 * Eval pack: evidence — are evidence requests answered with traceable,
 * provenance-bearing artifacts that actually ground the recorded verdict?
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — evidence', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;
  let storage: InMemoryObjectStorage;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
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

  async function createInvestigatingDefect(): Promise<{
    defectCaseId: string;
    workItemId: string;
  }> {
    const defectsPath = `/api/v1/projects/${tenant.projectId}/defect-cases`;
    const created = await api(app)
      .post(defectsPath)
      .set(bearer(tenant.admin.token))
      .send({
        title: 'Checkout fails with release build',
        description: '500 returned when submitting the order',
        severity: 'HIGH',
      })
      .expect(201);
    const defectCaseId = created.body.id as string;
    const workItemId = created.body.workItemId as string;
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'EVIDENCE_COLLECTION' })
      .expect(200);
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING' })
      .expect(200);
    return { defectCaseId, workItemId };
  }

  it('[evidence] answers an evidence request with an artifact that traces through to the verdict', async () => {
    const projectId = tenant.projectId;
    const defectsPath = `/api/v1/projects/${projectId}/defect-cases`;
    const { defectCaseId, workItemId } = await createInvestigatingDefect();
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval evidence room', [
      tenant.agent.principalId,
    ]);

    await sendMessage(
      app,
      projectId,
      roomId,
      tenant.admin.token,
      {
        intent: 'REQUEST',
        schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
        schemaVersion: '1.0',
        payload: {
          defectCaseId,
          requestedEvidence: ['application_log', 'environment_info'],
          reason: 'The report has no release-build stack trace',
        },
      },
      'eval-evidence-request',
    ).expect(201);
    await drainWorker(delivery);
    const requestInbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(requestInbox.body.total).toBe(1);
    const requestEntry = requestInbox.body.items[0];
    await api(app)
      .post(`/api/v1/agents/me/inbox/${requestEntry.id}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    await api(app)
      .post(`/api/v1/agents/me/inbox/${requestEntry.id}/process`)
      .set(bearer(tenant.agent.token))
      .expect(200);

    const artifact = await uploadAvailableArtifact(app, storage, projectId, tenant.agent.token, {
      name: 'checkout-stack.log',
      content: 'TypeError: cannot read properties of undefined (reading "order") at order.ts:42',
      artifactType: 'relayforge.engineering.log',
      workItemId,
    });
    expect(artifact).toMatchObject({
      status: 'AVAILABLE',
      sourcePrincipalId: tenant.agent.principalId,
      workItemId,
    });

    const submitted = await sendMessage(
      app,
      projectId,
      roomId,
      tenant.agent.token,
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
      'eval-evidence-submitted',
    ).expect(201);
    expect(submitted.body).toMatchObject({
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
      payload: { defectCaseId },
      artifactRefs: [artifact.id],
    });

    const attached = await api(app)
      .post(`${defectsPath}/${defectCaseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [artifact.id], note: 'Submitted by the triage agent' })
      .expect(200);
    expect(attached.body.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ artifactId: artifact.id, note: 'Submitted by the triage agent' }),
      ]),
    );

    const classified = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'The stack trace reproduces the checkout failure on the release build',
        rootCauseAnalysis: 'Checkout handler dereferences an undefined order context',
        evidenceArtifactIds: [artifact.id],
      })
      .expect(200);
    expect(classified.body).toMatchObject({
      status: 'CONFIRMED',
      workItemId,
      classification: {
        verdict: 'CONFIRMED',
        rootCauseAnalysis: 'Checkout handler dereferences an undefined order context',
        evidenceArtifactIds: [artifact.id],
        classifiedByPrincipalId: tenant.admin.principalId,
      },
    });

    // Provenance: every link from agent upload → message reference → verdict holds.
    const stored = await prisma.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
    expect(stored).toMatchObject({
      sourcePrincipalId: tenant.agent.principalId,
      workItemId,
      status: 'AVAILABLE',
    });
    const messages = await prisma.message.findMany({
      where: { conversationId: roomId },
      orderBy: { createdAt: 'asc' },
      include: { artifacts: true },
    });
    const evidenceMessage = messages.find(
      (message) => message.schema === ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
    );
    expect(evidenceMessage?.artifacts.map((ref) => ref.artifactId)).toEqual([artifact.id]);
    const audits = await prisma.auditEvent.findMany({
      where: { resourceId: defectCaseId },
      select: { action: true },
    });
    expect(audits.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        ENGINEERING_AUDIT_ACTIONS.DEFECT_EVIDENCE_ADDED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED,
      ]),
    );
    const detail = await api(app)
      .get(`${defectsPath}/${defectCaseId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(detail.body.evidence).toHaveLength(1);
    expect(detail.body.evidence[0].artifact).toMatchObject({
      id: artifact.id,
      name: 'checkout-stack.log',
      status: 'AVAILABLE',
    });
  });

  it('[evidence] rejects ungrounded verdicts and schema-invalid evidence submissions', async () => {
    const projectId = tenant.projectId;
    const defectsPath = `/api/v1/projects/${projectId}/defect-cases`;
    const { defectCaseId, workItemId } = await createInvestigatingDefect();
    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval evidence gate', [
      tenant.agent.principalId,
    ]);

    const ungrounded = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Looks broken to me',
        rootCauseAnalysis: 'Unknown',
      });
    expect(ungrounded.status).toBe(400);
    expect(ungrounded.body.error.code).toBe('VALIDATION_ERROR');

    const unrelated = await uploadAvailableArtifact(app, storage, projectId, tenant.admin.token, {
      name: 'unrelated.log',
      content: 'This artifact was never attached to the defect case',
      workItemId,
    });
    const notInEvidenceSet = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Grounded on an artifact outside the evidence set',
        rootCauseAnalysis: 'Unknown',
        evidenceArtifactIds: [unrelated.id],
      });
    expect(notInEvidenceSet.status).toBe(400);
    expect(notInEvidenceSet.body.error.code).toBe('VALIDATION_ERROR');

    const missingSummary = await sendMessage(app, projectId, roomId, tenant.agent.token, {
      intent: 'RESPONSE',
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
      schemaVersion: '1.0',
      payload: { defectCaseId },
    });
    expect(missingSummary.status).toBe(400);
    expect(missingSummary.body.error.code).toBe('VALIDATION_ERROR');

    const missingReason = await sendMessage(app, projectId, roomId, tenant.admin.token, {
      intent: 'REQUEST',
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
      schemaVersion: '1.0',
      payload: { defectCaseId, requestedEvidence: ['application_log'] },
    });
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.error.code).toBe('VALIDATION_ERROR');

    // A rejected submission never turns into inbox work for the recipient.
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(inbox.body.total).toBe(0);
    const detail = await api(app)
      .get(`${defectsPath}/${defectCaseId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(detail.body.status).toBe('INVESTIGATING');
    expect(detail.body.classification).toBeNull();
    expect(detail.body.evidence).toEqual([]);
  });
});
