import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import {
  ENGINEERING_AUDIT_ACTIONS,
  ENGINEERING_DEFECT_SCHEMA_NAMES,
  ENGINEERING_PERMISSIONS,
} from '@relayforge/engineering-domain';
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

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe.skipIf(!testDatabaseUrl)('M6 DefectCase domain pack', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const defectsPath = () => `${projectPath()}/defect-cases`;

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

  async function createCase(token = tenant.admin.token, overrides: Record<string, unknown> = {}) {
    return api(app)
      .post(defectsPath())
      .set(bearer(token))
      .send({ title: 'Login fails on Safari', severity: 'HIGH', ...overrides });
  }

  async function createAvailableArtifact(
    token: string,
    name: string,
    projectId: string = tenant.projectId,
  ): Promise<string> {
    const bytes = Buffer.from(`evidence:${name}`, 'utf8');
    const created = await api(app)
      .post(`/api/v1/projects/${projectId}/artifacts`)
      .set(bearer(token))
      .send({
        name,
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      })
      .expect(201);
    const artifactId = created.body.artifact.id as string;
    storage.putObject(ArtifactsService.storageKeyFor(projectId, artifactId), bytes, 'text/plain');
    await api(app)
      .post(`/api/v1/projects/${projectId}/artifacts/${artifactId}/finalize`)
      .set(bearer(token))
      .expect(200);
    return artifactId;
  }

  async function moveTo(status: string, caseId?: string) {
    const id = caseId ?? (await createCase()).body.id;
    // Walk the allowed path SUSPECTED -> EVIDENCE_COLLECTION -> INVESTIGATING.
    if (status === 'EVIDENCE_COLLECTION' || status === 'INVESTIGATING') {
      await api(app)
        .post(`${defectsPath()}/${id}/status`)
        .set(bearer(tenant.admin.token))
        .send({ status: 'EVIDENCE_COLLECTION' })
        .expect(200);
    }
    if (status === 'INVESTIGATING') {
      await api(app)
        .post(`${defectsPath()}/${id}/status`)
        .set(bearer(tenant.admin.token))
        .send({ status: 'INVESTIGATING' })
        .expect(200);
    }
    return id as string;
  }

  it('creates suspected defect cases linked to an ACK work item and honors permissions', async () => {
    const key = `defect-${randomUUID()}`;
    const body = { title: 'Login fails on Safari', description: 'Repro steps', severity: 'HIGH' };
    const created = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.member.token))
      .set('Idempotency-Key', key)
      .send(body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      projectId: tenant.projectId,
      title: 'Login fails on Safari',
      description: 'Repro steps',
      severity: 'HIGH',
      status: 'SUSPECTED',
      createdByPrincipalId: tenant.member.principalId,
      classification: null,
      evidence: [],
    });
    const caseId = created.body.id as string;
    expect(created.body.workItemId).toEqual(expect.any(String));

    const workItem = await prisma.workItem.findUniqueOrThrow({
      where: { id: created.body.workItemId as string },
    });
    expect(workItem).toMatchObject({
      projectId: tenant.projectId,
      title: 'Login fails on Safari',
      status: 'OPEN',
      priority: 'NORMAL',
      createdByPrincipalId: tenant.member.principalId,
      domainRef: { type: 'relayforge.engineering.defect-case', id: caseId },
    });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED },
      }),
    ).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: workItem.id, action: AUDIT_ACTIONS.WORK_ITEM_CREATED },
      }),
    ).toBe(1);

    // Idempotent replay returns the same case without creating a second work item.
    const replay = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.member.token))
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(caseId);
    expect(await prisma.defectCase.count({ where: { id: caseId } })).toBe(1);
    expect(await prisma.workItem.count({ where: { title: 'Login fails on Safari' } })).toBe(1);
    const conflict = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.member.token))
      .set('Idempotency-Key', key)
      .send({ ...body, title: 'Different title' });
    expect(conflict.status).toBe(409);

    // Viewer read-only; outsider denied; agent allowed to create.
    const listed = await api(app).get(defectsPath()).set(bearer(tenant.viewer.token)).expect(200);
    expect((listed.body as { id: string }[]).map((item) => item.id)).toContain(caseId);
    const filtered = await api(app)
      .get(`${defectsPath()}?status=SUSPECTED&severity=HIGH`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((filtered.body as { id: string }[]).map((item) => item.id)).toContain(caseId);
    await api(app).get(`${defectsPath()}/${caseId}`).set(bearer(tenant.viewer.token)).expect(200);
    expect((await createCase(tenant.viewer.token)).status).toBe(403);
    expect(
      (await api(app).get(`${defectsPath()}/${caseId}`).set(bearer(tenant.outsider.token))).status,
    ).toBe(403);
    expect((await createCase(tenant.agent.token, { title: 'Agent-suspected defect' })).status).toBe(
      201,
    );

    // Validation.
    for (const invalid of [
      { title: '   ' },
      { title: 'x', severity: 'URGENT' },
      { title: 'x', extra: true },
    ]) {
      expect((await createCase(tenant.admin.token, invalid)).status, JSON.stringify(invalid)).toBe(
        400,
      );
    }
  });

  it('enforces the investigation state machine, updates and audit trail', async () => {
    const created = await createCase();
    expect(created.status).toBe(201);
    const caseId = created.body.id as string;

    // Direct jump over EVIDENCE_COLLECTION is rejected.
    const invalidJump = await api(app)
      .post(`${defectsPath()}/${caseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING' });
    expect(invalidJump.status).toBe(409);

    const path: { status: string; note?: string }[] = [
      { status: 'EVIDENCE_COLLECTION', note: 'start collecting logs' },
      { status: 'INVESTIGATING' },
      { status: 'NEED_MORE_EVIDENCE', note: 'need runtime info' },
      { status: 'EVIDENCE_COLLECTION' },
      { status: 'INVESTIGATING' },
    ];
    for (const step of path) {
      const response = await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.admin.token))
        .send(step);
      expect(response.status, JSON.stringify(step)).toBe(200);
      expect(response.body.status).toBe(step.status);
    }
    // Classification statuses cannot be reached through the plain transition endpoint.
    const classifyViaStatus = await api(app)
      .post(`${defectsPath()}/${caseId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'CONFIRMED' });
    expect(classifyViaStatus.status).toBe(409);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_STATUS_CHANGED },
      }),
    ).toBe(5);

    // Descriptive update + audit; empty patch is rejected.
    const updated = await api(app)
      .patch(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.member.token))
      .send({ title: 'Login fails on Safari 17', severity: 'CRITICAL' })
      .expect(200);
    expect(updated.body).toMatchObject({
      title: 'Login fails on Safari 17',
      severity: 'CRITICAL',
      status: 'INVESTIGATING',
    });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_UPDATED },
      }),
    ).toBe(1);
    const emptyPatch = await api(app)
      .patch(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(emptyPatch.status).toBe(400);
    const viewerPatch = await api(app)
      .patch(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.viewer.token))
      .send({ title: 'viewer edit' });
    expect(viewerPatch.status).toBe(403);
    const viewerTransition = await api(app)
      .post(`${defectsPath()}/${caseId}/status`)
      .set(bearer(tenant.viewer.token))
      .send({ status: 'NEED_MORE_EVIDENCE' });
    expect(viewerTransition.status).toBe(403);
  });

  it('attaches only available, readable artifacts to the evidence set', async () => {
    const created = await createCase();
    const caseId = created.body.id as string;
    const first = await createAvailableArtifact(tenant.admin.token, 'server.log');
    const second = await createAvailableArtifact(tenant.admin.token, 'screenshot.png');
    const pending = (await createCase()).body.id as string; // unrelated; keeps ids unique
    expect(pending).not.toBe(caseId);

    const pendingArtifact = await api(app)
      .post(`${projectPath()}/artifacts`)
      .set(bearer(tenant.admin.token))
      .send({
        name: 'not-uploaded.txt',
        contentType: 'text/plain',
        sizeBytes: 4,
        sha256: sha256(Buffer.from('data')),
      })
      .expect(201);

    const attached = await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [first, first, second], note: 'captured during triage' })
      .expect(200);
    expect(attached.body.evidence).toHaveLength(2);
    expect(
      (attached.body.evidence as { artifactId: string }[]).map((item) => item.artifactId).sort(),
    ).toEqual([first, second].sort());
    expect(attached.body.evidence[0]).toMatchObject({
      submittedByPrincipalId: tenant.admin.principalId,
      note: 'captured during triage',
      artifact: {
        id: expect.any(String),
        contentType: 'text/plain',
        status: 'AVAILABLE',
      },
    });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_EVIDENCE_ADDED },
      }),
    ).toBe(1);

    // Re-adding the same artifacts is a no-op (no duplicate rows, no new audit).
    const repeated = await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [first] })
      .expect(200);
    expect(repeated.body.evidence).toHaveLength(2);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_EVIDENCE_ADDED },
      }),
    ).toBe(1);

    // Missing / pending / foreign-project artifacts are rejected as validation errors.
    const foreignArtifact = await createAvailableArtifact(
      tenant.admin.token,
      'foreign.log',
      tenant.secondaryProjectId,
    );
    for (const invalidId of [
      pendingArtifact.body.artifact.id as string,
      foreignArtifact,
      randomUUID(),
    ]) {
      const response = await api(app)
        .post(`${defectsPath()}/${caseId}/evidence`)
        .set(bearer(tenant.admin.token))
        .send({ artifactIds: [invalidId] });
      expect(response.status, invalidId).toBe(400);
      expect(response.body.error.details.artifactIds).toEqual([invalidId]);
    }
    expect(await prisma.defectCaseEvidence.count({ where: { defectCaseId: caseId } })).toBe(2);
    const viewerAttach = await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.viewer.token))
      .send({ artifactIds: [first] });
    expect(viewerAttach.status).toBe(403);
  });

  it('classifies with rationale and evidence; rejects ungrounded verdicts and stale state', async () => {
    const created = await createCase();
    const caseId = created.body.id as string;

    // SUSPECTED cannot be classified directly.
    const tooEarly = await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'No evidence yet' });
    expect(tooEarly.status).toBe(409);

    // EVIDENCE_COLLECTION also cannot jump to a verdict; investigation comes first.
    const collectingId = await moveTo('EVIDENCE_COLLECTION');
    const tooEarlyCollecting = await api(app)
      .post(`${defectsPath()}/${collectingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'Still collecting evidence' });
    expect(tooEarlyCollecting.status).toBe(409);

    const investigatingId = await moveTo('INVESTIGATING', caseId);
    const firstArtifact = await createAvailableArtifact(tenant.admin.token, 'first.log');
    const secondArtifact = await createAvailableArtifact(tenant.admin.token, 'second.log');
    await api(app)
      .post(`${defectsPath()}/${investigatingId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [firstArtifact] })
      .expect(200);

    // A definitive verdict must cite at least one evidence artifact.
    const ungrounded = await api(app)
      .post(`${defectsPath()}/${investigatingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'CONFIRMED', rationale: 'Looks broken' });
    expect(ungrounded.status).toBe(400);

    // Evidence ids must belong to the case evidence set.
    const outsideEvidence = await api(app)
      .post(`${defectsPath()}/${investigatingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'NOT_A_DEFECT',
        rationale: 'Second artifact proves it',
        evidenceArtifactIds: [secondArtifact],
      });
    expect(outsideEvidence.status).toBe(400);
    expect(outsideEvidence.body.error.details.artifactIds).toEqual([secondArtifact]);

    // Evidence can remain insufficient: NEED_MORE_EVIDENCE needs rationale only.
    const needMore = await api(app)
      .post(`${defectsPath()}/${investigatingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'Need the browser console log' })
      .expect(200);
    expect(needMore.body).toMatchObject({
      status: 'NEED_MORE_EVIDENCE',
      classification: {
        verdict: 'NEED_MORE_EVIDENCE',
        rationale: 'Need the browser console log',
        evidenceArtifactIds: [],
        classifiedByPrincipalId: tenant.admin.principalId,
      },
    });
    expect(needMore.body.classification.classifiedAt).toEqual(expect.any(String));

    // Continue investigation, add supporting evidence, then confirm with references.
    await api(app)
      .post(`${defectsPath()}/${investigatingId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'EVIDENCE_COLLECTION' })
      .expect(200);
    await api(app)
      .post(`${defectsPath()}/${investigatingId}/status`)
      .set(bearer(tenant.admin.token))
      .send({ status: 'INVESTIGATING' })
      .expect(200);
    await api(app)
      .post(`${defectsPath()}/${investigatingId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [secondArtifact] })
      .expect(200);
    const blankRootCause = await api(app)
      .post(`${defectsPath()}/${investigatingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Both artifacts reproduce the failure',
        rootCauseAnalysis: '   ',
        evidenceArtifactIds: [firstArtifact],
      });
    expect(blankRootCause.status).toBe(400);

    const rootCause = 'Release build dropped the null guard in the checkout submit handler';
    const confirmed = await api(app)
      .post(`${defectsPath()}/${investigatingId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Both artifacts reproduce the failure on the release build',
        rootCauseAnalysis: rootCause,
        evidenceArtifactIds: [firstArtifact, secondArtifact],
      })
      .expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'CONFIRMED',
      classification: {
        verdict: 'CONFIRMED',
        rationale: 'Both artifacts reproduce the failure on the release build',
        rootCauseAnalysis: rootCause,
        evidenceArtifactIds: [firstArtifact, secondArtifact],
        classifiedByPrincipalId: tenant.admin.principalId,
      },
    });
    const classifiedAudits = await prisma.auditEvent.findMany({
      where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED },
    });
    expect(
      classifiedAudits.some(
        (event) =>
          (event.metadata as { rootCauseAnalysis?: string } | null)?.rootCauseAnalysis ===
          rootCause,
      ),
    ).toBe(true);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED },
      }),
    ).toBe(2);

    // Terminal classification cannot be changed again; viewer cannot classify.
    expect(
      (
        await api(app)
          .post(`${defectsPath()}/${investigatingId}/classify`)
          .set(bearer(tenant.admin.token))
          .send({ verdict: 'NOT_A_DEFECT', rationale: 'changed mind' })
      ).status,
    ).toBe(409);
    expect(
      (
        await api(app)
          .post(`${defectsPath()}/${investigatingId}/status`)
          .set(bearer(tenant.admin.token))
          .send({ status: 'INVESTIGATING' })
      ).status,
    ).toBe(409);
    expect(
      (
        await api(app)
          .post(`${defectsPath()}/${investigatingId}/classify`)
          .set(bearer(tenant.viewer.token))
          .send({ verdict: 'NEED_MORE_EVIDENCE', rationale: 'viewer' })
      ).status,
    ).toBe(403);

    // Two concurrent terminal classifications: the first commits CONFIRMED,
    // and the second either loses the conditional update or reads the terminal
    // case; exactly one succeeds and the other is a conflict at any timing.
    const raceCaseId = await moveTo('INVESTIGATING');
    const raceArtifact = await createAvailableArtifact(tenant.admin.token, 'race.log');
    await api(app)
      .post(`${defectsPath()}/${raceCaseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [raceArtifact] })
      .expect(200);
    const race = await Promise.all([
      api(app)
        .post(`${defectsPath()}/${raceCaseId}/classify`)
        .set(bearer(tenant.admin.token))
        .send({
          verdict: 'CONFIRMED',
          rationale: 'Race winner A',
          evidenceArtifactIds: [raceArtifact],
        }),
      api(app)
        .post(`${defectsPath()}/${raceCaseId}/classify`)
        .set(bearer(tenant.admin.token))
        .send({
          verdict: 'CONFIRMED',
          rationale: 'Race winner B',
          evidenceArtifactIds: [raceArtifact],
        }),
    ]);
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: raceCaseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED },
      }),
    ).toBe(1);
  });

  it('registers domain message schemas and validates them through the message pipeline', async () => {
    const schemas = await api(app)
      .get('/api/v1/message-schemas')
      .set(bearer(tenant.member.token))
      .expect(200);
    const listed = (schemas.body.schemas as { schema: string; version: string }[]).map(
      (entry) => `${entry.schema}@${entry.version}`,
    );
    for (const name of Object.values(ENGINEERING_DEFECT_SCHEMA_NAMES)) {
      expect(listed).toContain(`${name}@1.0`);
    }

    const send = (body: Record<string, unknown>) =>
      api(app)
        .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
        .set(bearer(tenant.admin.token))
        .send(body);

    const evidenceRequest = await send({
      intent: 'REQUEST',
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
      schemaVersion: '1.0',
      payload: {
        defectCaseId: tenant.defectCaseId,
        requestedEvidence: ['application_log', 'environment_info'],
        reason: 'Current evidence does not establish the failure condition',
      },
    });
    expect(evidenceRequest.status).toBe(201);
    expect(evidenceRequest.body).toMatchObject({
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
      schemaVersion: '1.0',
      schemaRegistered: true,
    });

    // Invalid domain payload is rejected and audited; no message is persisted.
    const messageCountBefore = await prisma.message.count();
    const invalid = await api(app)
      .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'invalid-defect-schema')
      .send({
        intent: 'REQUEST',
        schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
        schemaVersion: '1.0',
        payload: {
          defectCaseId: tenant.defectCaseId,
          requestedEvidence: [],
        },
      });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'invalid-defect-schema', action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID },
      }),
    ).toBe(1);
    expect(await prisma.message.count()).toBe(messageCountBefore);

    // Evidence submission can reference real artifacts through the standard envelope.
    const artifactId = await createAvailableArtifact(tenant.admin.token, 'submitted.log');
    const evidenceSubmitted = await send({
      intent: 'RESPONSE',
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
      schemaVersion: '1.0',
      payload: {
        defectCaseId: tenant.defectCaseId,
        summary: 'Collected the release-build application log',
      },
      artifactRefs: [artifactId],
    });
    expect(evidenceSubmitted.status).toBe(201);
    expect(evidenceSubmitted.body.artifactRefs).toEqual([artifactId]);

    const blankChallenge = await send({
      intent: 'REQUEST',
      schema: ENGINEERING_DEFECT_SCHEMA_NAMES.CHALLENGE,
      schemaVersion: '1.0',
      payload: { defectCaseId: tenant.defectCaseId, question: '  ' },
    });
    expect(blankChallenge.status).toBe(400);
  });

  it('re-validates cited evidence availability and readability when classifying', async () => {
    const caseId = await moveTo('INVESTIGATING');
    const readable = await createAvailableArtifact(tenant.admin.token, 'readable.log');
    const deleted = await createAvailableArtifact(tenant.admin.token, 'deleted.log');
    const denied = await createAvailableArtifact(tenant.admin.token, 'denied.log');
    await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [readable, deleted, denied] })
      .expect(200);

    // Soft-deleted artifact can no longer ground a verdict.
    await api(app)
      .delete(`${projectPath()}/artifacts/${deleted}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    const withDeleted = await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'CONFIRMED', rationale: 'Log proves it', evidenceArtifactIds: [deleted] });
    expect(withDeleted.status).toBe(400);
    expect(withDeleted.body.error.details.artifactIds).toEqual([deleted]);

    // ACL denial for the classifier also blocks using the artifact as evidence.
    await api(app)
      .put(`${projectPath()}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'artifact',
        resourceId: denied,
        principalId: tenant.admin.principalId,
        permission: 'ack.artifact.read',
        effect: 'DENY',
      })
      .expect(200);
    const withDenied = await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'CONFIRMED', rationale: 'Log proves it', evidenceArtifactIds: [denied] });
    expect(withDenied.status).toBe(400);
    expect(withDenied.body.error.details.artifactIds).toEqual([denied]);

    // A still-readable, still-available artifact works (positive control).
    const ok = await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({ verdict: 'CONFIRMED', rationale: 'Log proves it', evidenceArtifactIds: [readable] });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CONFIRMED');
  });

  it('masks artifact metadata on the evidence timeline for readers denied by artifact ACL', async () => {
    const created = await createCase();
    const caseId = created.body.id as string;
    const artifactId = await createAvailableArtifact(tenant.admin.token, 'restricted.log');
    await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [artifactId] })
      .expect(200);
    // Once any ACL entry exists for the artifact the resource is restricted,
    // so admin/member need explicit ALLOW while the viewer is explicitly denied.
    const grant = (principalId: string, effect: 'ALLOW' | 'DENY') =>
      api(app)
        .put(`${projectPath()}/acl`)
        .set(bearer(tenant.admin.token))
        .send({
          resourceType: 'artifact',
          resourceId: artifactId,
          principalId,
          permission: 'ack.artifact.read',
          effect,
        })
        .expect(200);
    await grant(tenant.admin.principalId, 'ALLOW');
    await grant(tenant.member.principalId, 'ALLOW');
    await grant(tenant.viewer.principalId, 'DENY');

    const viewerDetail = await api(app)
      .get(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(viewerDetail.body.evidence).toHaveLength(1);
    expect(viewerDetail.body.evidence[0]).toMatchObject({ artifactId, artifact: null });

    const memberDetail = await api(app)
      .get(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(memberDetail.body.evidence[0].artifact).toMatchObject({
      id: artifactId,
      name: 'restricted.log',
      status: 'AVAILABLE',
    });
  });

  it('keeps the linked work item description in sync with defect case updates', async () => {
    const created = await createCase();
    const caseId = created.body.id as string;
    const workItemId = created.body.workItemId as string;
    const updated = await api(app)
      .patch(`${defectsPath()}/${caseId}`)
      .set(bearer(tenant.member.token))
      .send({ title: 'Login fails on Safari 18', description: 'Updated reproduction steps' })
      .expect(200);
    expect(updated.body).toMatchObject({
      title: 'Login fails on Safari 18',
      description: 'Updated reproduction steps',
    });
    const workItem = await prisma.workItem.findUniqueOrThrow({ where: { id: workItemId } });
    expect(workItem).toMatchObject({
      title: 'Login fails on Safari 18',
      description: 'Updated reproduction steps',
    });
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { resourceId: caseId, action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_UPDATED },
    });
    expect(audit.metadata).toMatchObject({ workItemSynced: true });
  });

  it('exposes the domain permission keys used by manifest and seeds', () => {
    expect(Object.values(ENGINEERING_PERMISSIONS).sort()).toEqual([
      'relayforge.engineering.defect.classify',
      'relayforge.engineering.defect.create',
      'relayforge.engineering.defect.manage',
      'relayforge.engineering.defect.read',
    ]);
  });
});
