import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { IT_INCIDENT_MESSAGE_SCHEMAS } from '../../domain-packs/it-incident/schemas/messages';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { MessageSchemaRegistry } from '../../applications/relayforge-engineering/backend/src/messaging/schema-registry.service';
import { ExecutionsService } from '../../applications/relayforge-engineering/backend/src/work/executions.service';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';
import {
  createEvalAgent,
  createRoom,
  drainWorker,
  establishCleanDeliveryBaseline,
  sendMessage,
  sha256Hex,
  uploadAvailableArtifact,
} from './support';

/**
 * RF-018 Domain Pack Eval — IT Incident Pack.
 *
 * Proves ACK Core generality on a second, non-software-engineering domain:
 * every scenario runs against the real Nest API, PostgreSQL and DeliveryService
 * using only ACK primitives (work items, conversations, schema registry,
 * outbox/delivery, artifacts, execution leases, workflow/decision, policy and
 * audit). No ACK Core, backend or migration file is changed.
 */
describe.skipIf(!testDatabaseUrl)('Domain Pack Eval — IT Incident (RF-018)', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;
  let executions: ExecutionsService;
  let storage: InMemoryObjectStorage;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
    executions = app.get(ExecutionsService);
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    // Domain Pack extension point: register versioned payload validators at
    // process start, exactly as the Engineering Pack does.
    const registry = app.get(MessageSchemaRegistry);
    for (const definition of IT_INCIDENT_MESSAGE_SCHEMAS) {
      if (!registry.has(definition.schema, definition.version)) {
        registry.register(definition);
      }
    }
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

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

  async function openIncident(input: {
    incidentId: string;
    severity: 'SEV1' | 'SEV2' | 'SEV3';
    service: string;
  }): Promise<{ workItemId: string; conversationId: string }> {
    const created = await api(app)
      .post(`${projectPath()}/work-items`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', `incident-open-${input.incidentId}`)
      .send({
        title: `${input.severity} ${input.service} incident`,
        priority: input.severity === 'SEV1' ? 'URGENT' : 'HIGH',
        domainRef: {
          pack: 'relayforge-it-incident',
          incidentId: input.incidentId,
          severity: input.severity,
          service: input.service,
        },
      })
      .expect(201);
    const conversationId = await createRoom(
      app,
      tenant.admin.token,
      tenant.projectId,
      `War room ${input.incidentId}`,
      [tenant.agent.principalId, tenant.member.principalId],
    );
    return { workItemId: created.body.id as string, conversationId };
  }

  it('[it-incident] detects and triages a SEV1 incident with closed domain schemas and exactly-once oncall delivery', async () => {
    const incident = {
      incidentId: 'INC-2027-001',
      severity: 'SEV1' as const,
      service: 'payments-db',
    };
    const { workItemId, conversationId } = await openIncident(incident);

    const workItem = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(workItem.body).toMatchObject({ priority: 'URGENT', status: 'OPEN' });
    expect(workItem.body.domainRef).toMatchObject(incident);

    const detected = await sendMessage(app, tenant.projectId, conversationId, tenant.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.incident.detected',
      schemaVersion: '1.0',
      payload: {
        incidentId: incident.incidentId,
        severity: incident.severity,
        service: incident.service,
        symptom: 'Connection pool exhausted; p99 latency above 15s',
      },
    }).expect(201);
    expect(detected.body).toMatchObject({ schemaRegistered: true });

    // Closed schema validation rejects malformed incident payloads and records audit.
    const invalid = await sendMessage(app, tenant.projectId, conversationId, tenant.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.incident.detected',
      schemaVersion: '1.0',
      payload: { incidentId: incident.incidentId, severity: 'BOGUS', service: incident.service },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID },
      }),
    ).toBe(1);

    // Unknown domain schema is stored opaquely (default STORE_OPAQUE) and flagged.
    const opaque = await sendMessage(app, tenant.projectId, conversationId, tenant.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.unmapped.vendor-alert',
      schemaVersion: '1.0',
      payload: { raw: 'vendor alert text' },
    }).expect(201);
    expect(opaque.body.schemaRegistered).toBe(false);
    expect(
      await prisma.auditEvent.count({
        where: {
          action: AUDIT_ACTIONS.MESSAGE_SCHEMA_UNRECOGNIZED,
          resourceId: opaque.body.id,
        },
      }),
    ).toBe(1);

    await drainWorker(delivery, 'it-incident-oncall-worker');
    await drainWorker(delivery, 'it-incident-oncall-worker');
    const inbox = await api(app)
      .get('/api/v1/agents/me/inbox?limit=100')
      .set(bearer(tenant.agent.token))
      .expect(200);
    const incidentDeliveries = (inbox.body.items as { messageId: string }[]).filter(
      (entry) => entry.messageId === detected.body.id,
    );
    expect(incidentDeliveries).toHaveLength(1);
    const oncallEntry = (inbox.body.items as { id: string; messageId: string }[]).find(
      (entry) => entry.messageId === detected.body.id,
    );
    expect(oncallEntry).toBeDefined();
    expect(
      await prisma.delivery.count({
        where: {
          messageId: detected.body.id,
          recipientPrincipalId: tenant.agent.principalId,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: `incident-open-${incident.incidentId}`,
          action: AUDIT_ACTIONS.WORK_ITEM_CREATED,
        },
      }),
    ).toBe(1);

    // The oncall agent acknowledges and processes the incident alert.
    await api(app)
      .post(`/api/v1/agents/me/inbox/${oncallEntry!.id}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .send({})
      .expect(200);
    await api(app)
      .post(`/api/v1/agents/me/inbox/${oncallEntry!.id}/process`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'incident-alert-processed')
      .send({})
      .expect(200);
    const processed = await prisma.auditEvent.findFirstOrThrow({
      where: { requestId: 'incident-alert-processed', action: AUDIT_ACTIONS.DELIVERY_PROCESSED },
    });
    expect(processed.metadata).toMatchObject({ messageId: detected.body.id });
  });

  it('[it-incident] attaches immutable diagnostic evidence and references it in a domain message', async () => {
    const { workItemId, conversationId } = await openIncident({
      incidentId: 'INC-2027-002',
      severity: 'SEV2',
      service: 'auth-gateway',
    });
    const logContent = '2027-01-01T09:12:00Z ERROR pool timeout service=auth-gateway\n';
    const metricContent = 'auth_gateway_5xx_rate 0.42\nauth_gateway_p99_ms 12400\n';
    const log = await uploadAvailableArtifact(app, storage, tenant.projectId, tenant.agent.token, {
      name: 'auth-gateway-error.log',
      content: logContent,
      artifactType: 'relayforge.it-incident.log',
      workItemId,
    });
    const metric = await uploadAvailableArtifact(
      app,
      storage,
      tenant.projectId,
      tenant.agent.token,
      {
        name: 'auth-gateway-metrics.txt',
        content: metricContent,
        artifactType: 'relayforge.it-incident.metric-snapshot',
        workItemId,
      },
    );
    expect(log).toMatchObject({ status: 'AVAILABLE', artifactType: 'relayforge.it-incident.log' });
    expect(metric).toMatchObject({
      status: 'AVAILABLE',
      artifactType: 'relayforge.it-incident.metric-snapshot',
    });

    // Finalized artifacts have no client-writable upload URL (T-01 immutability).
    const secondUploadUrl = await api(app)
      .post(`${projectPath()}/artifacts/${log.id}/upload-url`)
      .set(bearer(tenant.agent.token))
      .send({});
    expect(secondUploadUrl.status).toBe(409);

    for (const [artifactId, bytes] of [
      [log.id, logContent],
      [metric.id, metricContent],
    ] as const) {
      const row = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
      expect(row.sha256).toBe(sha256Hex(Buffer.from(bytes, 'utf8')));
      expect(storage.getObject(row.storageKey)?.toString('utf8')).toBe(bytes);
      const download = await api(app)
        .post(`${projectPath()}/artifacts/${artifactId}/download-url`)
        .set(bearer(tenant.viewer.token))
        .send({})
        .expect(200);
      expect(download.body.url).toContain(row.storageKey);
      expect(
        await prisma.auditEvent.count({
          where: { action: AUDIT_ACTIONS.ARTIFACT_DOWNLOAD_URL_ISSUED, resourceId: artifactId },
        }),
      ).toBeGreaterThanOrEqual(1);
    }

    const submitted = await sendMessage(app, tenant.projectId, conversationId, tenant.agent.token, {
      intent: 'ARTIFACT_PUBLISHED',
      schema: 'relayforge.it-incident.diagnostic.submitted',
      schemaVersion: '1.0',
      payload: {
        incidentId: 'INC-2027-002',
        diagnosticType: 'log',
        summary: 'Connection pool exhaustion confirmed by logs and 5xx metric spike',
        artifactIds: [log.id, metric.id],
      },
      artifactRefs: [log.id, metric.id],
    }).expect(201);
    expect(submitted.body.artifactRefs).toEqual([log.id, metric.id]);
    expect(submitted.body.schemaRegistered).toBe(true);

    await drainWorker(delivery, 'it-incident-diagnostic-worker');
    expect(
      await prisma.inboxEntry.count({ where: { messageId: submitted.body.id } }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('[it-incident] fences a stale mitigation worker lease and completes recovery with a new token', async () => {
    const { workItemId, conversationId } = await openIncident({
      incidentId: 'INC-2027-003',
      severity: 'SEV1',
      service: 'billing-worker',
    });
    const backup = await createEvalAgent(
      app,
      tenant.admin.token,
      tenant.organizationId,
      'backup-oncall',
    );
    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: backup.principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);

    const proposed = await sendMessage(app, tenant.projectId, conversationId, tenant.agent.token, {
      intent: 'REQUEST',
      schema: 'relayforge.it-incident.mitigation.proposed',
      schemaVersion: '1.0',
      payload: {
        incidentId: 'INC-2027-003',
        action: 'Scale billing-worker replicas 4 -> 12 and drain poisoned queue',
        rollbackPlan: 'Restore replica count to 4 and replay parked DLQ messages',
        risk: 'HIGH',
        workItemId,
      },
    }).expect(201);
    expect(proposed.body.schemaRegistered).toBe(true);

    const first = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 60 })
      .expect(201);
    expect(first.body).toMatchObject({ status: 'RUNNING', lease: { fencingToken: 1 } });
    const staleExecutionId = first.body.id as string;

    const concurrent = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(backup.token))
      .send({});
    expect(concurrent.status).toBe(409);

    await prisma.lease.update({
      where: { executionId: staleExecutionId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await executions.expireDueLeases()).toBeGreaterThanOrEqual(1);

    const takeover = await api(app)
      .post(`${projectPath()}/work-items/${workItemId}/executions`)
      .set(bearer(backup.token))
      .send({ leaseTtlSeconds: 60 })
      .expect(201);
    expect(takeover.body).toMatchObject({ status: 'RUNNING', lease: { fencingToken: 2 } });

    // After lease expiry and takeover, the stale worker's old fencing token is rejected.
    const staleComplete = await api(app)
      .post(`${projectPath()}/executions/${staleExecutionId}/complete`)
      .set(bearer(tenant.agent.token))
      .send({ fencingToken: 1 });
    expect(staleComplete.status).toBe(409);
    const completed = await api(app)
      .post(`${projectPath()}/executions/${takeover.body.id}/complete`)
      .set(bearer(backup.token))
      .send({
        fencingToken: 2,
        result: { summary: 'Mitigation applied, queue drained and error rate back to baseline' },
      })
      .expect(200);
    expect(completed.body.status).toBe('SUCCEEDED');
    const closed = await api(app)
      .patch(`${projectPath()}/work-items/${workItemId}`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'DONE' })
      .expect(200);
    expect(closed.body.status).toBe('DONE');
    expect(
      await prisma.auditEvent.count({ where: { action: AUDIT_ACTIONS.EXECUTION_LEASE_EXPIRED } }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.auditEvent.count({ where: { action: AUDIT_ACTIONS.EXECUTION_COMPLETED } }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('[it-incident] requires an independent human approval gate before recording resolution', async () => {
    const { workItemId, conversationId } = await openIncident({
      incidentId: 'INC-2027-004',
      severity: 'SEV2',
      service: 'search-index',
    });
    const workflow = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'incident-approval-gate')
      .send({ definitionKey: 'ack.workflow.approval-gate', workItemId })
      .expect(201);
    expect(workflow.body.status).toBe('WAITING_DECISION');
    const decisionId = workflow.body.waitingDecisionId as string;
    expect(decisionId).toBeTruthy();

    const agentApprove = await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'incident-agent-approve')
      .send({});
    expect(agentApprove.status).toBe(403);
    expect(
      await prisma.auditEvent.findFirstOrThrow({
        where: { requestId: 'incident-agent-approve', action: AUDIT_ACTIONS.AUTHZ_DENIED },
      }),
    ).toMatchObject({ metadata: { permission: 'ack.decision.decide', reason: 'HUMAN_REQUIRED' } });

    // Independent human PROJECT_ADMIN approves the production change.
    const email = `incident-approver-${randomUUID().slice(0, 8)}@example.test`;
    const approverCreate = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'HUMAN', displayName: 'Incident Commander', email, password: TEST_PASSWORD })
      .expect(201);
    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: approverCreate.body.principal.id, roleKey: 'PROJECT_ADMIN' })
      .expect(201);
    const approver = await loginHuman(app, email);

    const approved = await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(approver.accessToken))
      .set('x-request-id', 'incident-human-approve')
      .send({ note: 'Rollback plan reviewed; proceed with index rebuild' })
      .expect(200);
    expect(approved.body.status).toBe('APPROVED');
    expect(
      (
        await api(app)
          .get(`${projectPath()}/workflow-instances/${workflow.body.id}`)
          .set(bearer(tenant.viewer.token))
          .expect(200)
      ).body.status,
    ).toBe('COMPLETED');
    const duplicate = await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(approver.accessToken))
      .send({});
    expect(duplicate.status).toBe(409);

    const resolution = await sendMessage(
      app,
      tenant.projectId,
      conversationId,
      tenant.admin.token,
      {
        intent: 'DECISION',
        schema: 'relayforge.it-incident.resolution.approved',
        schemaVersion: '1.0',
        payload: {
          incidentId: 'INC-2027-004',
          approvedBy: 'Incident Commander',
          decisionId,
          resolution: 'Rebuilt search index shards and restored query latency',
        },
      },
    ).expect(201);
    expect(resolution.body.schemaRegistered).toBe(true);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'incident-approval-gate', action: AUDIT_ACTIONS.WORKFLOW_CREATED },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'incident-human-approve', action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
  });

  it('[it-incident] contains cross-team access and recovers a dead-lettered incident notification', async () => {
    const { workItemId, conversationId } = await openIncident({
      incidentId: 'INC-2027-005',
      severity: 'SEV3',
      service: 'cdn-edge',
    });
    const alert = await sendMessage(app, tenant.projectId, conversationId, tenant.admin.token, {
      intent: 'NOTIFY',
      schema: 'relayforge.it-incident.incident.detected',
      schemaVersion: '1.0',
      payload: {
        incidentId: 'INC-2027-005',
        severity: 'SEV3',
        service: 'cdn-edge',
        symptom: 'Elevated cache miss ratio in region east',
      },
    }).expect(201);

    const outsider = await api(app)
      .get(`${projectPath()}/work-items/${workItemId}`)
      .set('x-request-id', 'incident-outsider-read')
      .set(bearer(tenant.outsider.token));
    expect(outsider.status).toBe(403);
    expect(
      await prisma.auditEvent.findFirstOrThrow({
        where: { requestId: 'incident-outsider-read', action: AUDIT_ACTIONS.AUTHZ_DENIED },
      }),
    ).toMatchObject({
      projectId: tenant.projectId,
      metadata: { reason: 'PROJECT_MEMBERSHIP_MISSING' },
    });
    const otherProject = await api(app)
      .get(`/api/v1/projects/${tenant.secondaryProjectId}/work-items/${workItemId}`)
      .set(bearer(tenant.admin.token));
    expect(otherProject.status).toBe(404);

    const opsPath = `${projectPath()}/ops/dead-letters`;
    const agentOps = await api(app).get(opsPath).set(bearer(tenant.agent.token));
    expect(agentOps.status).toBe(403);
    expect(agentOps.body.error.code).toBe('FORBIDDEN');

    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: alert.body.id },
    });
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: {
        status: 'DEAD_LETTER',
        attempts: 5,
        lastError: 'simulated oncall pager outage',
        lockedAt: new Date(),
        lockedBy: 'crashed-pager-worker',
        leaseToken: randomUUID(),
      },
    });
    const listed = await api(app).get(opsPath).set(bearer(tenant.admin.token)).expect(200);
    expect((listed.body.outboxEvents as { id: string }[]).map((item) => item.id)).toContain(
      event.id,
    );

    const replayed = await api(app)
      .post(`${opsPath}/replay`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'incident-dlq-replay')
      .send({ outboxEventIds: [event.id] })
      .expect(200);
    expect(replayed.body.replayedOutboxEvents).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'incident-dlq-replay', action: AUDIT_ACTIONS.OPS_DLQ_REPLAYED },
      }),
    ).toBe(1);
    await drainWorker(delivery, 'it-incident-recovery-worker');
    expect(
      await prisma.inboxEntry.count({ where: { messageId: alert.body.id } }),
    ).toBeGreaterThanOrEqual(1);
  });
});
