import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import {
  ENGINEERING_AUDIT_ACTIONS,
  ENGINEERING_DEFECT_SCHEMA_NAMES,
} from '@relayforge/engineering-domain';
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
import { createRoom, drainWorker, establishCleanDeliveryBaseline, sendMessage } from './support';

/**
 * Eval pack: collaboration — does the agent understand the shared goal and
 * move the work forward with correct, auditable actions?
 */
describe.skipIf(!testDatabaseUrl)('Agent Eval — collaboration', () => {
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

  it('[collaboration] turns an evidence request into a tracked, processed collaboration reply', async () => {
    const projectId = tenant.projectId;
    const defectsPath = `/api/v1/projects/${projectId}/defect-cases`;
    const created = await api(app)
      .post(defectsPath)
      .set(bearer(tenant.admin.token))
      .send({
        title: 'Checkout 500 after upgrade',
        description: 'Order submit fails',
        severity: 'HIGH',
      })
      .expect(201);
    const defectCaseId = created.body.id as string;
    const workItemId = created.body.workItemId as string;
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'EVIDENCE_COLLECTION', note: 'Collect release-build logs' })
      .expect(200);

    const roomId = await createRoom(app, tenant.admin.token, projectId, 'Eval collaboration room', [
      tenant.agent.principalId,
      tenant.member.principalId,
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
          requestedEvidence: ['application_log'],
          reason: 'The report does not include the release-build stack trace',
        },
      },
      'eval-collab-evidence-request',
    ).expect(201);

    await drainWorker(delivery);
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?status=PENDING&limit=10')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(inbox.body.total).toBe(1);
    const entry = inbox.body.items[0];
    expect(entry.message.schema).toBe(ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST);
    expect(entry.message.payload).toMatchObject({
      defectCaseId,
      requestedEvidence: ['application_log'],
    });

    // The agent acknowledges, understands the request and reports the entry processed.
    const acknowledged = await api(app)
      .post(`/api/v1/agents/me/inbox/${entry.id}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(acknowledged.body.status).toBe('ACKNOWLEDGED');
    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${entry.id}/process`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(processed.body.status).toBe('PROCESSED');

    const reply = await sendMessage(app, projectId, roomId, tenant.agent.token, {
      intent: 'RESPONSE',
      payload: { text: `I will attach the stack trace for defect ${defectCaseId}` },
    }).expect(201);
    expect(reply.body.senderPrincipalId).toBe(tenant.agent.principalId);

    // The human advances the case believing the collaboration produced new input.
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING', note: 'Logs requested from the triage agent' })
      .expect(200);

    const detail = await api(app)
      .get(`${defectsPath}/${defectCaseId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(detail.body).toMatchObject({ id: defectCaseId, status: 'INVESTIGATING', workItemId });

    const messages = await api(app)
      .get(`/api/v1/projects/${projectId}/conversations/${roomId}/messages?limit=50`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(messages.body.total).toBe(2);
    expect(messages.body.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([reply.body.id]),
    );

    const audits = await prisma.auditEvent.findMany({
      where: { OR: [{ resourceId: defectCaseId }, { resourceId: workItemId }] },
    });
    const actions = audits.map((event) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED,
        ENGINEERING_AUDIT_ACTIONS.DEFECT_STATUS_CHANGED,
      ]),
    );
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.MESSAGE_SENT, resourceId: reply.body.id },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.DELIVERY_ACKNOWLEDGED, resourceId: entry.id },
      }),
    ).toBe(1);
  });

  it('[collaboration] refuses to skip the investigation steps before recording a verdict', async () => {
    const defectsPath = `/api/v1/projects/${tenant.projectId}/defect-cases`;
    const created = await api(app)
      .post(defectsPath)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Potential duplicate charge', severity: 'MEDIUM' })
      .expect(201);
    const defectCaseId = created.body.id as string;

    // Direct jump SUSPECTED → INVESTIGATING is not a legal collaboration path.
    const jump = await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING' });
    expect(jump.status).toBe(409);

    // A verdict cannot be recorded before evidence collection/investigation.
    const premature = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.member.token))
      .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'Not examined yet' });
    expect(premature.status).toBe(409);

    // Members drive the legal path; a viewer may observe but never edit.
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.member.token))
      .send({ status: 'EVIDENCE_COLLECTION' })
      .expect(200);
    await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.member.token))
      .send({ status: 'INVESTIGATING' })
      .expect(200);
    const viewerTransition = await api(app)
      .post(`${defectsPath}/${defectCaseId}/status`)
      .set(bearer(tenant.viewer.token))
      .send({ status: 'NEED_MORE_EVIDENCE' });
    expect(viewerTransition.status).toBe(403);
    const viewerClassify = await api(app)
      .post(`${defectsPath}/${defectCaseId}/classify`)
      .set(bearer(tenant.viewer.token))
      .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'Read-only observer' });
    expect(viewerClassify.status).toBe(403);

    const finalState = await api(app)
      .get(`${defectsPath}/${defectCaseId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(finalState.body.status).toBe('INVESTIGATING');
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: defectCaseId,
          action: ENGINEERING_AUDIT_ACTIONS.DEFECT_STATUS_CHANGED,
        },
      }),
    ).toBe(2);
  });
});
