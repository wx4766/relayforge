import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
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

describe.skipIf(!testDatabaseUrl)('P1 RF-008 idempotency for side-effect writes', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const workItemsPath = () => `${projectPath()}/work-items`;
  const decisionsPath = () => `${projectPath()}/decisions`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('replays WorkItem PATCH and rejects key reuse with a different body', async () => {
    const created = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Idempotent item' })
      .expect(201);
    const id = created.body.id as string;
    const key = `work-item-${randomUUID()}`;
    const patch = (body: Record<string, unknown>) =>
      api(app)
        .patch(`${workItemsPath()}/${id}`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', key)
        .send(body);
    const body = { status: 'IN_PROGRESS', title: 'Updated once' };
    const first = await patch(body);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: 'IN_PROGRESS', title: 'Updated once' });
    const replay = await patch(body);
    expect(replay.status).toBe(200);
    expect(replay.body.updatedAt).toBe(first.body.updatedAt);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: id, action: AUDIT_ACTIONS.WORK_ITEM_STATUS_CHANGED },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: id, action: AUDIT_ACTIONS.WORK_ITEM_UPDATED },
      }),
    ).toBe(1);
    const conflict = await patch({ status: 'IN_PROGRESS', title: 'Different body' });
    expect(conflict.status).toBe(409);
    expect((await prisma.workItem.findUniqueOrThrow({ where: { id } })).title).toBe('Updated once');
  });

  it('replays Decision approval without a second state transition or audit', async () => {
    const created = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Decision target' })
      .expect(201);
    const requested = await api(app).post(decisionsPath()).set(bearer(tenant.member.token)).send({
      resourceType: 'work_item',
      resourceId: created.body.id,
      action: 'ack.work_item.complete',
      workItemId: created.body.id,
      title: 'Approve item',
    });
    expect(requested.status).toBe(201);
    const decisionId = requested.body.id as string;
    const key = `decision-${randomUUID()}`;
    const approve = () =>
      api(app)
        .post(`${decisionsPath()}/${decisionId}/approve`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', key)
        .send({ note: 'Looks good' });
    const first = await approve();
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('APPROVED');
    // Replay with the same key returns the original resolution instead of 409.
    const replay = await approve();
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      id: decisionId,
      status: 'APPROVED',
      resolutionNote: 'Looks good',
    });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: decisionId, action: AUDIT_ACTIONS.DECISION_APPROVED },
      }),
    ).toBe(1);
    // Same key, different payload -> conflict.
    const conflict = await api(app)
      .post(`${decisionsPath()}/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', key)
      .send({ note: 'Different note' });
    expect(conflict.status).toBe(409);
  });

  it('replays execution complete/cancel with the same key and still rejects bare retries', async () => {
    const item = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Execution item' })
      .expect(201);
    const itemId = item.body.id as string;
    const started = await api(app)
      .post(`${workItemsPath()}/${itemId}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 600 });
    expect(started.status).toBe(201);
    const executionId = started.body.id as string;
    const fencingToken = started.body.lease.fencingToken as number;
    const key = `complete-${randomUUID()}`;
    const complete = (withKey: boolean) => {
      const request = api(app)
        .post(`${projectPath()}/executions/${executionId}/complete`)
        .set(bearer(tenant.agent.token))
        .send({ fencingToken, result: { ok: true } });
      if (withKey) request.set('Idempotency-Key', key);
      return request;
    };
    const first = await complete(true);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('SUCCEEDED');
    const replay = await complete(true);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ id: executionId, status: 'SUCCEEDED' });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: executionId, action: AUDIT_ACTIONS.EXECUTION_COMPLETED },
      }),
    ).toBe(1);
    // Control group: a retry without the key is still a lease conflict.
    const bareRetry = await complete(false);
    expect(bareRetry.status).toBe(409);

    // Cancel has the same semantics on a fresh execution.
    const item2 = await api(app)
      .post(workItemsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Cancel item' })
      .expect(201);
    const started2 = await api(app)
      .post(`${workItemsPath()}/${item2.body.id}/executions`)
      .set(bearer(tenant.agent.token))
      .send({ leaseTtlSeconds: 600 });
    expect(started2.status).toBe(201);
    const execution2Id = started2.body.id as string;
    const cancelKey = `cancel-${randomUUID()}`;
    const cancel = () =>
      api(app)
        .post(`${projectPath()}/executions/${execution2Id}/cancel`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', cancelKey)
        .send({});
    const cancelled = await cancel();
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    const cancelReplay = await cancel();
    expect(cancelReplay.status).toBe(200);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: execution2Id, action: AUDIT_ACTIONS.EXECUTION_CANCELLED },
      }),
    ).toBe(1);
  });

  it('replays artifact download-url issuance without issuing a second audit', async () => {
    const bytes = Buffer.from('idempotent artifact', 'utf8');
    const created = await api(app)
      .post(`${projectPath()}/artifacts`)
      .set(bearer(tenant.member.token))
      .send({
        name: 'idem.txt',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
      .expect(201);
    const artifactId = created.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
      bytes,
      'text/plain',
    );
    await api(app)
      .post(`${projectPath()}/artifacts/${artifactId}/finalize`)
      .set(bearer(tenant.member.token))
      .expect(200);
    const key = `download-${randomUUID()}`;
    const ticket = () =>
      api(app)
        .post(`${projectPath()}/artifacts/${artifactId}/download-url`)
        .set(bearer(tenant.member.token))
        .set('Idempotency-Key', key)
        .send({});
    const first = await ticket();
    expect(first.status).toBe(200);
    const replay = await ticket();
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: artifactId,
          action: AUDIT_ACTIONS.ARTIFACT_DOWNLOAD_URL_ISSUED,
        },
      }),
    ).toBe(1);
  });
  it('replays session participant/close and workflow event/cancel commands', async () => {
    // Session: add participant, replay, then remove and close with keys.
    const addKey = `session-add-${randomUUID()}`;
    const add = () =>
      api(app)
        .post(`${projectPath()}/sessions/${tenant.sessionId}/participants`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', addKey)
        .send({ principalId: tenant.viewer.principalId });
    const added = await add();
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ principalId: tenant.viewer.principalId, status: 'ACTIVE' });
    const addReplay = await add();
    expect(addReplay.status).toBe(201);
    expect(addReplay.body.id).toBe(added.body.id);
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: tenant.sessionId,
          action: AUDIT_ACTIONS.SESSION_PARTICIPANT_ADDED,
        },
      }),
    ).toBe(1);
    const addConflict = await api(app)
      .post(`${projectPath()}/sessions/${tenant.sessionId}/participants`)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', addKey)
      .send({ principalId: tenant.member.principalId });
    expect(addConflict.status).toBe(409);

    const removeKey = `session-remove-${randomUUID()}`;
    const remove = () =>
      api(app)
        .delete(
          `${projectPath()}/sessions/${tenant.sessionId}/participants/${tenant.viewer.principalId}`,
        )
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', removeKey);
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(204);
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: tenant.sessionId,
          action: AUDIT_ACTIONS.SESSION_PARTICIPANT_REMOVED,
        },
      }),
    ).toBe(1);

    const closeKey = `session-close-${randomUUID()}`;
    const close = () =>
      api(app)
        .post(`${projectPath()}/sessions/${tenant.sessionId}/close`)
        .set(bearer(tenant.admin.token))
        .set('Idempotency-Key', closeKey)
        .send({});
    const closed = await close();
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('CLOSED');
    const closeReplay = await close();
    expect(closeReplay.status).toBe(200);
    expect(closeReplay.body.closedAt).toBe(closed.body.closedAt);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: tenant.sessionId, action: AUDIT_ACTIONS.SESSION_CLOSED },
      }),
    ).toBe(1);

    // Workflow: fixture event-gate instance completes on a keyed event; replay is idempotent.
    const eventKey = `workflow-event-${randomUUID()}`;
    const sendEvent = (withKey: boolean) => {
      const request = api(app)
        .post(`${projectPath()}/workflow-instances/${tenant.workflowInstanceId}/events`)
        .set(bearer(tenant.admin.token))
        .send({ eventName: 'ack.workflow.resume', payload: { ok: true } });
      if (withKey) request.set('Idempotency-Key', eventKey);
      return request;
    };
    const signalled = await sendEvent(true);
    expect(signalled.status).toBe(200);
    expect(signalled.body.status).toBe('COMPLETED');
    const eventReplay = await sendEvent(true);
    expect(eventReplay.status).toBe(200);
    expect(eventReplay.body.version).toBe(signalled.body.version);
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: tenant.workflowInstanceId,
          action: AUDIT_ACTIONS.WORKFLOW_EVENT_RECEIVED,
        },
      }),
    ).toBe(1);
    expect((await sendEvent(false)).status).toBe(409);

    // Workflow cancel replay on a fresh event-gate instance.
    const created = await api(app)
      .post(`${projectPath()}/workflow-instances`)
      .set(bearer(tenant.admin.token))
      .send({
        definitionKey: 'ack.workflow.event-gate',
        workItemId: tenant.workItemId,
        title: 'Cancel workflow',
      });
    expect(created.status).toBe(201);
    const workflowId = created.body.id as string;
    const cancelKey = `workflow-cancel-${randomUUID()}`;
    const cancel = (withKey: boolean) => {
      const request = api(app)
        .post(`${projectPath()}/workflow-instances/${workflowId}/cancel`)
        .set(bearer(tenant.admin.token))
        .send({ reason: 'No longer needed' });
      if (withKey) request.set('Idempotency-Key', cancelKey);
      return request;
    };
    const cancelled = await cancel(true);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    const cancelReplay = await cancel(true);
    expect(cancelReplay.status).toBe(200);
    expect(cancelReplay.body.version).toBe(cancelled.body.version);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: workflowId, action: AUDIT_ACTIONS.WORKFLOW_CANCELLED },
      }),
    ).toBe(1);
    expect((await cancel(false)).status).toBe(409);
  });
});
