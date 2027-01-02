import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { DeliveryService, MessageSchemaRegistry, OBJECT_STORAGE } from '@relayforge/ack-server';
import type { InMemoryObjectStorage, PrismaService } from '@relayforge/ack-server';
import { IT_INCIDENT_MESSAGE_SCHEMAS, IT_INCIDENT_PACK_ID } from '@relayforge/it-incident-pack';
import { ItIncidentPackRegistrar } from '../src/it-incident/it-incident.module';
import {
  api,
  bearer,
  createHostTestApp,
  drainWorker,
  newPrisma,
  resetAckDatabase,
  seedHostFixture,
  sendMessage,
  testDatabaseUrl,
  uploadAvailableArtifact,
  type HostFixture,
} from './support';

/**
 * ADR-0022 E3 — the minimal independent host boots `AckServerModule` + the IT
 * Incident Domain Pack and completes the full ACK core loop without importing
 * the Engineering Backend. Uses only ACK Core tables for fixture resets.
 */
describe.skipIf(!testDatabaseUrl)('Minimal ACK Host E2E (ADR-0022 E3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let delivery: DeliveryService;
  let storage: InMemoryObjectStorage;
  let registry: MessageSchemaRegistry;
  let fixture: HostFixture;
  const previousEnv = {
    driver: process.env.ARTIFACT_STORAGE_DRIVER,
    service: process.env.ACK_SERVICE_NAME,
  };

  beforeAll(async () => {
    process.env.ARTIFACT_STORAGE_DRIVER = 'memory';
    process.env.ACK_SERVICE_NAME = 'ack-host-minimal';
    app = await createHostTestApp();
    prisma = newPrisma();
    delivery = app.get(DeliveryService);
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    registry = app.get(MessageSchemaRegistry);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    if (previousEnv.driver === undefined) delete process.env.ARTIFACT_STORAGE_DRIVER;
    else process.env.ARTIFACT_STORAGE_DRIVER = previousEnv.driver;
    if (previousEnv.service === undefined) delete process.env.ACK_SERVICE_NAME;
    else process.env.ACK_SERVICE_NAME = previousEnv.service;
  });

  beforeEach(async () => {
    await resetAckDatabase(prisma);
    fixture = await seedHostFixture(app, prisma);
  });

  it('boots with its own health identity and registers the IT Incident Domain Pack schemas', async () => {
    const health = await api(app).get('/api/v1/health').expect(200);
    expect(health.body).toMatchObject({
      status: 'ok',
      service: 'ack-host-minimal',
      version: '0.1.0',
    });
    const ready = await api(app).get('/api/v1/health/ready').expect(200);
    expect(ready.body.checks.database.status).toBe('ok');
    expect(ready.body.checks.migrations.status).toBe('ok');
    const dependencies = await api(app).get('/api/v1/health/dependencies').expect(200);
    expect(dependencies.body.dependencies.database.status).toBe('ok');
    expect(dependencies.body.dependencies.objectStorage.status).toBe('ok');
    expect(dependencies.body.dependencies.github.status).toBe('disabled');

    const registrar = app.get(ItIncidentPackRegistrar);
    expect(registrar.registration()).toEqual({
      registered: IT_INCIDENT_MESSAGE_SCHEMAS.length,
      skipped: 0,
    });
    expect(registrar.domainPermissions).toEqual([]);
    const listed = registry.list().map((item) => `${item.schema}@${item.version}`);
    for (const definition of IT_INCIDENT_MESSAGE_SCHEMAS) {
      expect(listed).toContain(`${definition.schema}@${definition.version}`);
    }
    expect(IT_INCIDENT_PACK_ID).toBe('relayforge-it-incident');
  });

  it('runs Principal/Project/Agent, DIRECT and GROUP conversations with exactly-once Agent delivery', async () => {
    const projectPath = `/api/v1/projects/${fixture.projectId}`;
    const direct = await api(app)
      .post(`${projectPath}/conversations`)
      .set(bearer(fixture.admin.token))
      .send({ type: 'DIRECT', memberPrincipalIds: [fixture.agent.principalId] })
      .expect(201);
    expect(direct.body).toMatchObject({ type: 'DIRECT', title: null });

    const directMessage = await sendMessage(
      app,
      fixture.projectId,
      direct.body.id as string,
      fixture.admin.token,
      { intent: 'REQUEST', payload: { text: 'Oncall agent, acknowledge the paging test' } },
    ).expect(201);

    const group = await api(app)
      .post(`${projectPath}/conversations`)
      .set(bearer(fixture.admin.token))
      .send({
        type: 'GROUP',
        title: 'Payments war room',
        memberPrincipalIds: [fixture.agent.principalId, fixture.member.principalId],
      })
      .expect(201);
    const groupMessage = await sendMessage(
      app,
      fixture.projectId,
      group.body.id as string,
      fixture.admin.token,
      { intent: 'NOTIFY', payload: { text: 'War room opened for the SEV1 incident' } },
    ).expect(201);

    await drainWorker(delivery);
    await drainWorker(delivery);

    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?limit=100')
      .set(bearer(fixture.agent.token))
      .expect(200);
    type InboxItem = { id: string; messageId: string; status: string };
    const items = inbox.body.items as InboxItem[];
    const directEntries = items.filter((item) => item.messageId === directMessage.body.id);
    expect(directEntries).toHaveLength(1);
    expect(items.filter((item) => item.messageId === groupMessage.body.id)).toHaveLength(1);
    expect(await prisma.inboxEntry.count({ where: { messageId: directMessage.body.id } })).toBe(1);

    const groupMessages = await api(app)
      .get(`${projectPath}/conversations/${group.body.id as string}/messages?limit=20`)
      .set(bearer(fixture.member.token))
      .expect(200);
    expect((groupMessages.body.items as { id: string }[]).map((item) => item.id)).toContain(
      groupMessage.body.id,
    );

    await api(app)
      .post(`/api/v1/agents/me/inbox/${directEntries[0].id}/acknowledge`)
      .set(bearer(fixture.agent.token))
      .send({})
      .expect(200);
    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${directEntries[0].id}/process`)
      .set(bearer(fixture.agent.token))
      .send({})
      .expect(200);
    expect(processed.body.status).toBe('PROCESSED');

    // Re-draining must not create a second Inbox entry (idempotent delivery).
    await drainWorker(delivery);
    expect(await prisma.inboxEntry.count({ where: { messageId: directMessage.body.id } })).toBe(1);
  });

  it('completes the WorkItem + Artifact + Decision loop without expanding permissions', async () => {
    const projectPath = `/api/v1/projects/${fixture.projectId}`;
    const workItem = await api(app)
      .post(`${projectPath}/work-items`)
      .set(bearer(fixture.admin.token))
      .send({ title: 'Restore checkout latency', priority: 'HIGH' })
      .expect(201);
    const workItemId = workItem.body.id as string;
    expect(workItem.body).toMatchObject({ status: 'OPEN', priority: 'HIGH' });

    const artifact = await uploadAvailableArtifact(
      app,
      storage,
      fixture.projectId,
      fixture.agent.token,
      {
        name: 'checkout-latency.log',
        content: 'p99 latency 12.4s; pool exhausted\n',
        artifactType: 'relayforge.it-incident.log',
        workItemId,
      },
    );
    expect(artifact).toMatchObject({
      status: 'AVAILABLE',
      artifactType: 'relayforge.it-incident.log',
    });
    const artifactRow = await prisma.artifact.findUniqueOrThrow({
      where: { id: artifact.id },
    });
    const download = await api(app)
      .post(`${projectPath}/artifacts/${artifact.id}/download-url`)
      .set(bearer(fixture.member.token))
      .send({})
      .expect(200);
    expect(download.body.url).toContain(artifactRow.storageKey);
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.ARTIFACT_DOWNLOAD_URL_ISSUED, resourceId: artifact.id },
      }),
    ).toBeGreaterThanOrEqual(1);

    const decision = await api(app)
      .post(`${projectPath}/decisions`)
      .set(bearer(fixture.agent.token))
      .send({
        resourceType: 'work_item',
        resourceId: workItemId,
        action: 'ack.work_item.complete',
        workItemId,
        title: 'Approve incident closure',
        reason: 'Error rate returned to baseline after mitigation',
      })
      .expect(201);
    expect(decision.body).toMatchObject({
      status: 'PENDING',
      requestedByPrincipalId: fixture.agent.principalId,
    });

    // Agents can never approve, even decisions they requested.
    const agentApprove = await api(app)
      .post(`${projectPath}/decisions/${decision.body.id as string}/approve`)
      .set(bearer(fixture.agent.token))
      .set('x-request-id', 'host-agent-approve')
      .send({});
    expect(agentApprove.status).toBe(403);
    expect(agentApprove.body.error.code).toBe('FORBIDDEN');
    const deniedAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'host-agent-approve', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(deniedAudit?.metadata).toMatchObject({
      permission: 'ack.decision.decide',
      reason: 'HUMAN_REQUIRED',
    });

    // A plain project member lacks decision authority; an org outsider cannot read the item.
    await api(app)
      .post(`${projectPath}/decisions/${decision.body.id as string}/approve`)
      .set(bearer(fixture.member.token))
      .send({})
      .expect(403);
    const outsiderRead = await api(app)
      .get(`${projectPath}/work-items/${workItemId}`)
      .set(bearer(fixture.outsider.token));
    expect(outsiderRead.status).toBe(403);
    await api(app).get(`${projectPath}/work-items/${workItemId}`).expect(401);

    const approved = await api(app)
      .post(`${projectPath}/decisions/${decision.body.id as string}/approve`)
      .set(bearer(fixture.admin.token))
      .send({ note: 'Evidence reviewed; closure approved' })
      .expect(200);
    expect(approved.body).toMatchObject({
      status: 'APPROVED',
      resolutionNote: 'Evidence reviewed; closure approved',
    });
    await api(app)
      .post(`${projectPath}/decisions/${decision.body.id as string}/approve`)
      .set(bearer(fixture.admin.token))
      .send({})
      .expect(409);
  });

  it('runs the IT Incident Pack end-to-end: closed schemas, oncall delivery and human approval gate', async () => {
    const projectPath = `/api/v1/projects/${fixture.projectId}`;
    const incidentId = 'INC-HOST-2027-001';
    const workItem = await api(app)
      .post(`${projectPath}/work-items`)
      .set(bearer(fixture.admin.token))
      .set('x-request-id', 'host-incident-open')
      .send({
        title: 'SEV1 payments-db incident',
        priority: 'URGENT',
        domainRef: {
          pack: IT_INCIDENT_PACK_ID,
          incidentId,
          severity: 'SEV1',
          service: 'payments-db',
        },
      })
      .expect(201);
    expect(workItem.body.domainRef).toMatchObject({
      pack: IT_INCIDENT_PACK_ID,
      incidentId,
      severity: 'SEV1',
    });

    const room = await api(app)
      .post(`${projectPath}/conversations`)
      .set(bearer(fixture.admin.token))
      .send({
        type: 'GROUP',
        title: `War room ${incidentId}`,
        memberPrincipalIds: [fixture.agent.principalId, fixture.member.principalId],
      })
      .expect(201);
    const roomId = room.body.id as string;

    const detected = await sendMessage(app, fixture.projectId, roomId, fixture.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.incident.detected',
      schemaVersion: '1.0',
      payload: {
        incidentId,
        severity: 'SEV1',
        service: 'payments-db',
        symptom: 'Connection pool exhausted; p99 latency above 15s',
      },
    }).expect(201);
    expect(detected.body).toMatchObject({ schemaRegistered: true });

    const invalid = await sendMessage(app, fixture.projectId, roomId, fixture.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.incident.detected',
      schemaVersion: '1.0',
      payload: { incidentId, severity: 'BOGUS', service: 'payments-db' },
    }).expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      await prisma.auditEvent.count({ where: { action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID } }),
    ).toBe(1);

    const opaque = await sendMessage(app, fixture.projectId, roomId, fixture.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.unmapped.vendor-alert',
      schemaVersion: '1.0',
      payload: { raw: 'vendor alert text' },
    }).expect(201);
    expect(opaque.body.schemaRegistered).toBe(false);

    await drainWorker(delivery);
    await drainWorker(delivery);
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?limit=100')
      .set(bearer(fixture.agent.token))
      .expect(200);
    const entry = (inbox.body.items as { id: string; messageId: string }[]).find(
      (item) => item.messageId === detected.body.id,
    );
    expect(entry).toBeDefined();
    expect(
      await prisma.inboxEntry.count({
        where: { messageId: detected.body.id, recipientPrincipalId: fixture.agent.principalId },
      }),
    ).toBe(1);
    await api(app)
      .post(`/api/v1/agents/me/inbox/${entry!.id}/acknowledge`)
      .set(bearer(fixture.agent.token))
      .send({})
      .expect(200);
    const processed = await api(app)
      .post(`/api/v1/agents/me/inbox/${entry!.id}/process`)
      .set(bearer(fixture.agent.token))
      .send({})
      .expect(200);
    expect(processed.body.status).toBe('PROCESSED');

    const workflow = await api(app)
      .post(`${projectPath}/workflow-instances`)
      .set(bearer(fixture.agent.token))
      .set('x-request-id', 'host-incident-gate')
      .send({ definitionKey: 'ack.workflow.approval-gate', workItemId: workItem.body.id })
      .expect(201);
    expect(workflow.body.status).toBe('WAITING_DECISION');
    const decisionId = workflow.body.waitingDecisionId as string;
    expect(decisionId).toBeTruthy();

    const agentApprove = await api(app)
      .post(`${projectPath}/decisions/${decisionId}/approve`)
      .set(bearer(fixture.agent.token))
      .send({});
    expect(agentApprove.status).toBe(403);

    const approved = await api(app)
      .post(`${projectPath}/decisions/${decisionId}/approve`)
      .set(bearer(fixture.admin.token))
      .set('x-request-id', 'host-incident-approve')
      .send({ note: 'Mitigation and rollback plan approved' })
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');
    const completed = await api(app)
      .get(`${projectPath}/workflow-instances/${workflow.body.id as string}`)
      .set(bearer(fixture.member.token))
      .expect(200);
    expect(completed.body.status).toBe('COMPLETED');

    const resolution = await sendMessage(app, fixture.projectId, roomId, fixture.admin.token, {
      intent: 'DECISION',
      schema: 'relayforge.it-incident.resolution.approved',
      schemaVersion: '1.0',
      payload: {
        incidentId,
        approvedBy: 'Host Admin',
        decisionId,
        resolution: 'Connection pool resized and poisoned queue drained',
      },
    }).expect(201);
    expect(resolution.body.schemaRegistered).toBe(true);

    const closed = await api(app)
      .patch(`${projectPath}/work-items/${workItem.body.id as string}`)
      .set(bearer(fixture.admin.token))
      .send({ status: 'DONE' })
      .expect(200);
    expect(closed.body.status).toBe('DONE');
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'host-incident-open', action: AUDIT_ACTIONS.WORK_ITEM_CREATED },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'host-incident-approve', action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
  });
});
