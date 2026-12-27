import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { ARTIFACT_DEFAULTS, AUDIT_ACTIONS } from '@relayforge/ack-core';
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

describe.skipIf(!testDatabaseUrl)('M5 Evidence (artifact metadata, upload, download, ACL)', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const artifactsPath = () => `${projectPath()}/artifacts`;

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

  function defaultBytes(label = 'sample'): Buffer {
    return Buffer.from(`evidence:${label}`, 'utf8');
  }

  async function createPending(
    token: string,
    overrides: Record<string, unknown> = {},
  ): Promise<{ response: Response; bytes: Buffer; key: string | null }> {
    const bytes = (overrides.__bytes as Buffer | undefined) ?? defaultBytes();
    const { __bytes: _ignored, ...rest } = overrides;
    const body = {
      name: 'evidence.txt',
      contentType: 'text/plain',
      sizeBytes: bytes.length,
      sha256: sha256(bytes),
      ...rest,
    };
    const response = await api(app).post(artifactsPath()).set(bearer(token)).send(body);
    const key =
      response.status === 201
        ? ArtifactsService.storageKeyFor(tenant.projectId, response.body.artifact.id as string)
        : null;
    return { response, bytes, key };
  }

  async function createAvailable(
    token: string,
    overrides: Record<string, unknown> = {},
    uploadBytes?: Buffer,
  ): Promise<string> {
    const pending = await createPending(token, overrides);
    expect(pending.response.status).toBe(201);
    storage.putObject(pending.key!, uploadBytes ?? pending.bytes, 'text/plain');
    const artifactId = pending.response.body.artifact.id as string;
    const finalized = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(token));
    expect(finalized.status).toBe(200);
    return artifactId;
  }

  it('creates an upload ticket with a server-generated key and validates metadata', async () => {
    const bytes = defaultBytes('story');
    const created = await createPending(tenant.member.token, {
      name: 'Evidence 日志.txt',
      artifactType: 'relayforge.engineering.log',
      contentType: 'TEXT/PLAIN',
      __bytes: bytes,
    });
    expect(created.response.status).toBe(201);
    const body = created.response.body;
    expect(body.artifact).toMatchObject({
      projectId: tenant.projectId,
      name: 'Evidence 日志.txt',
      artifactType: 'relayforge.engineering.log',
      contentType: 'text/plain',
      sizeBytes: bytes.length,
      sha256: sha256(bytes),
      version: 1,
      supersedesArtifactId: null,
      status: 'PENDING_UPLOAD',
      sourcePrincipalId: tenant.member.principalId,
      workItemId: null,
      executionId: null,
      availableAt: null,
    });
    expect(body.artifact).not.toHaveProperty('storageKey');
    expect(body.upload.method).toBe('PUT');
    expect(body.upload.headers).toEqual({ 'Content-Type': 'text/plain' });
    expect(body.upload.url).toContain(
      `/projects/${tenant.projectId}/artifacts/${body.artifact.id}`,
    );
    const ttlMs = new Date(body.upload.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(ARTIFACT_DEFAULTS.uploadUrlTtlSeconds * 1000 - 5000);
    expect(ttlMs).toBeLessThanOrEqual(ARTIFACT_DEFAULTS.uploadUrlTtlSeconds * 1000);

    const stored = await prisma.artifact.findUniqueOrThrow({ where: { id: body.artifact.id } });
    expect(stored.storageKey).toBe(`projects/${tenant.projectId}/artifacts/${body.artifact.id}`);
    expect(stored.status).toBe('PENDING_UPLOAD');
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: body.artifact.id, action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_REQUESTED },
      }),
    ).toBe(1);

    // Project viewers cannot create; agents can (artifact operations are agent-capable).
    expect((await createPending(tenant.viewer.token)).response.status).toBe(403);
    expect((await createPending(tenant.agent.token, { name: 'agent.txt' })).response.status).toBe(
      201,
    );

    // Callers can never pick the object key or spoof provenance fields.
    expect(
      (await createPending(tenant.member.token, { storageKey: 'projects/other/artifacts/x' }))
        .response.status,
    ).toBe(400);
    expect(
      (await createPending(tenant.member.token, { sourcePrincipalId: tenant.admin.principalId }))
        .response.status,
    ).toBe(400);

    // Metadata validation.
    for (const invalid of [
      { sha256: 'A'.repeat(64) },
      { sha256: 'a'.repeat(63) },
      { sizeBytes: 0 },
      { sizeBytes: ARTIFACT_DEFAULTS.maxBytes + 1 },
      { contentType: 'not a mime' },
      { name: 'bad\u0000name.txt' },
      { artifactType: 'Bad Type' },
    ]) {
      const response = await createPending(tenant.member.token, invalid);
      expect(response.response.status, JSON.stringify(invalid)).toBe(400);
    }
  });

  it('verifies size and sha256 at finalize, becomes available and issues download URLs', async () => {
    const pending = await createPending(tenant.member.token, { name: 'run.log' });
    const artifactId = pending.response.body.artifact.id as string;

    // Pending artifacts have no download URL yet.
    const early = await api(app)
      .post(`${artifactsPath()}/${artifactId}/download-url`)
      .set(bearer(tenant.member.token));
    expect(early.status).toBe(409);

    // Finalize before the object exists fails without changing state.
    const missing = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.member.token));
    expect(missing.status).toBe(409);
    expect(missing.body.error.details).toMatchObject({ reason: 'OBJECT_NOT_FOUND' });
    expect((await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } })).status).toBe(
      'PENDING_UPLOAD',
    );

    // Another agent with ARTIFACT_CREATE may not finalize someone else's upload.
    const foreign = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.agent.token))
      .set('x-request-id', 'artifact-foreign-finalize');
    expect(foreign.status).toBe(403);
    const denied = await prisma.auditEvent.findFirst({
      where: { requestId: 'artifact-foreign-finalize', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(denied?.metadata).toMatchObject({
      permission: 'ack.artifact.create',
      reason: 'ARTIFACT_OWNER_REQUIRED',
    });

    storage.putObject(pending.key!, pending.bytes, 'text/plain');
    const finalized = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(finalized.body).toMatchObject({
      id: artifactId,
      status: 'AVAILABLE',
      sizeBytes: pending.bytes.length,
      sha256: sha256(pending.bytes),
    });
    expect(finalized.body.availableAt).toEqual(expect.any(String));
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: artifactId, action: AUDIT_ACTIONS.ARTIFACT_AVAILABLE },
      }),
    ).toBe(1);

    // Finalize is idempotent once AVAILABLE and does not duplicate the audit event.
    await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: artifactId, action: AUDIT_ACTIONS.ARTIFACT_AVAILABLE },
      }),
    ).toBe(1);

    // A project viewer may read metadata and obtain a short-lived download URL.
    const ticket = await api(app)
      .post(`${artifactsPath()}/${artifactId}/download-url`)
      .set(bearer(tenant.viewer.token))
      .set('x-request-id', 'artifact-download-1')
      .expect(200);
    expect(ticket.body.method).toBe('GET');
    expect(ticket.body.url).toContain(`/projects/${tenant.projectId}/artifacts/${artifactId}`);
    const downloadTtl = new Date(ticket.body.expiresAt).getTime() - Date.now();
    expect(downloadTtl).toBeGreaterThan(ARTIFACT_DEFAULTS.downloadUrlTtlSeconds * 1000 - 5000);
    expect(downloadTtl).toBeLessThanOrEqual(ARTIFACT_DEFAULTS.downloadUrlTtlSeconds * 1000);
    expect(
      await prisma.auditEvent.count({
        where: {
          requestId: 'artifact-download-1',
          action: AUDIT_ACTIONS.ARTIFACT_DOWNLOAD_URL_ISSUED,
        },
      }),
    ).toBe(1);

    // A same-tenant outsider (no project membership) is denied.
    const outsider = await api(app)
      .get(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.outsider.token));
    expect(outsider.status).toBe(403);
    const outsiderDownload = await api(app)
      .post(`${artifactsPath()}/${artifactId}/download-url`)
      .set(bearer(tenant.outsider.token));
    expect(outsiderDownload.status).toBe(403);

    // Metadata and list responses never expose the storage key.
    const meta = await api(app)
      .get(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(meta.body).toMatchObject({ id: artifactId, status: 'AVAILABLE' });
    expect(meta.body).not.toHaveProperty('storageKey');
    const listed = await api(app)
      .get(`${artifactsPath()}?status=AVAILABLE`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((listed.body as { id: string }[]).map((item) => item.id)).toContain(artifactId);
  });

  it('rejects hash or size mismatches, removes the object and marks the artifact REJECTED', async () => {
    // (a) Same length, different bytes => HASH_MISMATCH.
    const hashCase = await createPending(tenant.member.token, { name: 'tampered.bin' });
    const hashId = hashCase.response.body.artifact.id as string;
    const tampered = Buffer.from(hashCase.bytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(tampered.length).toBe(hashCase.bytes.length);
    storage.putObject(hashCase.key!, tampered, 'text/plain');
    const hashResponse = await api(app)
      .post(`${artifactsPath()}/${hashId}/finalize`)
      .set(bearer(tenant.member.token));
    expect(hashResponse.status).toBe(409);
    expect(hashResponse.body.error.details).toMatchObject({
      reason: 'HASH_MISMATCH',
      expectedSha256: sha256(hashCase.bytes),
      actualSha256: sha256(tampered),
    });
    expect((await prisma.artifact.findUniqueOrThrow({ where: { id: hashId } })).status).toBe(
      'REJECTED',
    );
    expect(storage.getObject(hashCase.key!)).toBeUndefined();
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: hashId,
          action: AUDIT_ACTIONS.ARTIFACT_FINALIZE_REJECTED,
          outcome: 'FAILURE',
        },
      }),
    ).toBe(1);
    // Rejected artifacts are terminal: no finalize retry and no download URL.
    await api(app)
      .post(`${artifactsPath()}/${hashId}/finalize`)
      .set(bearer(tenant.member.token))
      .expect(409);
    await api(app)
      .post(`${artifactsPath()}/${hashId}/download-url`)
      .set(bearer(tenant.member.token))
      .expect(409);
    const rejectedMeta = await api(app)
      .get(`${artifactsPath()}/${hashId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(rejectedMeta.body.status).toBe('REJECTED');

    // (b) Fewer bytes than declared => SIZE_MISMATCH.
    const sizeCase = await createPending(tenant.member.token, { name: 'truncated.bin' });
    const sizeId = sizeCase.response.body.artifact.id as string;
    storage.putObject(sizeCase.key!, sizeCase.bytes.subarray(0, sizeCase.bytes.length - 1));
    const sizeResponse = await api(app)
      .post(`${artifactsPath()}/${sizeId}/finalize`)
      .set(bearer(tenant.member.token));
    expect(sizeResponse.status).toBe(409);
    expect(sizeResponse.body.error.details).toMatchObject({
      reason: 'SIZE_MISMATCH',
      expectedSizeBytes: sizeCase.bytes.length,
      actualSizeBytes: sizeCase.bytes.length - 1,
    });
    expect((await prisma.artifact.findUniqueOrThrow({ where: { id: sizeId } })).status).toBe(
      'REJECTED',
    );
    expect(storage.getObject(sizeCase.key!)).toBeUndefined();

    // Rejected artifacts can never be referenced from messages.
    const message = await api(app)
      .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({ intent: 'NOTIFY', payload: { text: 'bad ref' }, artifactRefs: [hashId] });
    expect(message.status).toBe(400);
  });

  it('applies resource ACLs to artifact reads, lists and download URLs', async () => {
    const artifactId = await createAvailable(tenant.member.token, { name: 'restricted.txt' });
    const aclUrl = `${projectPath()}/acl`;
    const grant = (principalId: string, effect: 'ALLOW' | 'DENY') =>
      api(app).put(aclUrl).set(bearer(tenant.admin.token)).send({
        resourceType: 'artifact',
        resourceId: artifactId,
        principalId,
        permission: 'ack.artifact.read',
        effect,
      });
    await grant(tenant.admin.principalId, 'ALLOW').expect(200);
    await grant(tenant.member.principalId, 'ALLOW').expect(200);
    await grant(tenant.viewer.principalId, 'DENY').expect(200);

    const viewerGet = await api(app)
      .get(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.viewer.token));
    expect(viewerGet.status).toBe(403);
    const viewerDownload = await api(app)
      .post(`${artifactsPath()}/${artifactId}/download-url`)
      .set(bearer(tenant.viewer.token));
    expect(viewerDownload.status).toBe(403);
    const viewerList = await api(app)
      .get(`${artifactsPath()}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect((viewerList.body as { id: string }[]).map((item) => item.id)).not.toContain(artifactId);

    await api(app)
      .get(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    await api(app)
      .post(`${artifactsPath()}/${artifactId}/download-url`)
      .set(bearer(tenant.member.token))
      .expect(200);
    const memberList = await api(app)
      .get(`${artifactsPath()}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect((memberList.body as { id: string }[]).map((item) => item.id)).toContain(artifactId);

    // ACL entries must target artifacts inside the same project.
    const unknownAcl = await api(app).put(aclUrl).set(bearer(tenant.admin.token)).send({
      resourceType: 'artifact',
      resourceId: randomUUID(),
      principalId: tenant.viewer.principalId,
      permission: 'ack.artifact.read',
      effect: 'DENY',
    });
    expect(unknownAcl.status).toBe(400);
  });

  it('records provenance, validates linked work items and builds artifact versions', async () => {
    const execution = await prisma.execution.findUniqueOrThrow({
      where: { id: tenant.executionId },
    });
    const linkedWorkItemId = execution.workItemId;
    const base = await createPending(tenant.member.token, {
      name: 'v1.txt',
      workItemId: linkedWorkItemId,
      executionId: tenant.executionId,
    });
    expect(base.response.status).toBe(201);
    expect(base.response.body.artifact).toMatchObject({
      workItemId: linkedWorkItemId,
      executionId: tenant.executionId,
      version: 1,
      sourcePrincipalId: tenant.member.principalId,
    });
    const baseId = base.response.body.artifact.id as string;
    storage.putObject(base.key!, base.bytes, 'text/plain');
    await api(app)
      .post(`${artifactsPath()}/${baseId}/finalize`)
      .set(bearer(tenant.member.token))
      .expect(200);

    // Supplying only executionId derives the work item from the execution.
    const derived = await createPending(tenant.member.token, {
      name: 'derived.txt',
      executionId: tenant.executionId,
    });
    expect(derived.response.status).toBe(201);
    expect(derived.response.body.artifact.workItemId).toBe(linkedWorkItemId);

    // A work item outside the project is reported as not found (scope-safe).
    const foreignWorkItem = await createPending(tenant.member.token, {
      name: 'foreign.txt',
      workItemId: randomUUID(),
    });
    expect(foreignWorkItem.response.status).toBe(404);

    // A mismatched execution/work item pair is a validation error.
    const otherItem = await api(app)
      .post(`${projectPath()}/work-items`)
      .set(bearer(tenant.admin.token))
      .send({ title: 'Other item' })
      .expect(201);
    const mismatched = await createPending(tenant.member.token, {
      name: 'mismatch.txt',
      workItemId: otherItem.body.id as string,
      executionId: tenant.executionId,
    });
    expect(mismatched.response.status).toBe(400);

    // Superseding an existing artifact increments the version lineage.
    const v2 = await createPending(tenant.member.token, {
      name: 'v2.txt',
      supersedesArtifactId: baseId,
    });
    expect(v2.response.status).toBe(201);
    expect(v2.response.body.artifact).toMatchObject({
      version: 2,
      supersedesArtifactId: baseId,
    });

    // Retention must be in the future; valid retention is stored.
    expect(
      (
        await createPending(tenant.member.token, {
          retentionUntil: new Date(Date.now() - 60_000).toISOString(),
        })
      ).response.status,
    ).toBe(400);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const retained = await createPending(tenant.member.token, {
      name: 'retained.txt',
      retentionUntil: future,
    });
    expect(retained.response.status).toBe(201);
    expect(retained.response.body.artifact.retentionUntil).toBe(future);
  });

  it('soft-deletes artifacts, enforces retention windows and hides deleted records', async () => {
    const artifactId = await createAvailable(tenant.admin.token, { name: 'disposable.txt' });
    const memberDelete = await api(app)
      .delete(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.member.token));
    expect(memberDelete.status).toBe(403);

    await api(app)
      .delete(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'artifact-delete-1')
      .expect(204);
    const stored = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    expect(stored.status).toBe('DELETED');
    expect(stored.deletedAt).not.toBeNull();
    expect(storage.getObject(stored.storageKey)).toBeUndefined();
    expect(
      await prisma.auditEvent.count({
        where: { requestId: 'artifact-delete-1', action: AUDIT_ACTIONS.ARTIFACT_DELETED },
      }),
    ).toBe(1);

    // Deleting again is an idempotent no-op (no second audit event).
    await api(app)
      .delete(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: artifactId, action: AUDIT_ACTIONS.ARTIFACT_DELETED },
      }),
    ).toBe(1);

    expect(
      (await api(app).get(`${artifactsPath()}/${artifactId}`).set(bearer(tenant.admin.token)))
        .status,
    ).toBe(404);
    expect(
      (
        await api(app)
          .post(`${artifactsPath()}/${artifactId}/download-url`)
          .set(bearer(tenant.admin.token))
      ).status,
    ).toBe(404);
    const listed = await api(app)
      .get(`${artifactsPath()}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect((listed.body as { id: string }[]).map((item) => item.id)).not.toContain(artifactId);

    // A future retention window blocks deletion until it passes.
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const retainedId = await createAvailable(tenant.admin.token, {
      name: 'retained.txt',
      retentionUntil: future,
    });
    const blocked = await api(app)
      .delete(`${artifactsPath()}/${retainedId}`)
      .set(bearer(tenant.admin.token));
    expect(blocked.status).toBe(409);
    expect((await prisma.artifact.findUniqueOrThrow({ where: { id: retainedId } })).status).toBe(
      'AVAILABLE',
    );
    await prisma.artifact.update({
      where: { id: retainedId },
      data: { retentionUntil: new Date(Date.now() - 1000) },
    });
    await api(app)
      .delete(`${artifactsPath()}/${retainedId}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
  });

  it('requires message artifactRefs to resolve to readable, available artifacts in the project', async () => {
    const availableId = await createAvailable(tenant.admin.token, { name: 'msg-evidence.txt' });
    const pending = await createPending(tenant.admin.token, { name: 'pending.txt' });
    const pendingId = pending.response.body.artifact.id as string;
    const send = (artifactRefs: string[]) =>
      api(app)
        .post(`${projectPath()}/conversations/${tenant.conversationId}/messages`)
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text: 'with evidence' }, artifactRefs });

    const messageCountBefore = await prisma.message.count();
    const outboxBefore = await prisma.outboxEvent.count();

    const sent = await send([availableId]);
    expect(sent.status).toBe(201);
    expect(sent.body.artifactRefs).toEqual([availableId]);
    expect(
      await prisma.messageArtifact.count({
        where: { messageId: sent.body.id as string, artifactId: availableId },
      }),
    ).toBe(1);

    for (const invalid of [pendingId, randomUUID()]) {
      const response = await send([invalid]);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
      expect(response.body.error.details.artifactIds).toEqual([invalid]);
    }
    // Failed references leave no message/outbox/artifact-link side effects.
    expect(await prisma.message.count()).toBe(messageCountBefore + 1);
    expect(await prisma.outboxEvent.count()).toBe(outboxBefore + 1);
    expect(await prisma.messageArtifact.count({ where: { artifactId: availableId } })).toBe(1);

    // A resource ACL denial on the artifact also blocks message references.
    await api(app)
      .put(`${projectPath()}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'artifact',
        resourceId: availableId,
        principalId: tenant.admin.principalId,
        permission: 'ack.artifact.read',
        effect: 'DENY',
      })
      .expect(200);
    const denied = await send([availableId]);
    expect(denied.status).toBe(400);
    expect(await prisma.message.count()).toBe(messageCountBefore + 1);

    // An AVAILABLE artifact from another project cannot be referenced either
    // (M1-04 indirect cross-project reference through Artifact/Message).
    const foreignBytes = defaultBytes('foreign');
    const foreignCreated = await api(app)
      .post(`/api/v1/projects/${tenant.secondaryProjectId}/artifacts`)
      .set(bearer(tenant.admin.token))
      .send({
        name: 'foreign.txt',
        contentType: 'text/plain',
        sizeBytes: foreignBytes.length,
        sha256: sha256(foreignBytes),
      })
      .expect(201);
    const foreignId = foreignCreated.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.storageKeyFor(tenant.secondaryProjectId, foreignId),
      foreignBytes,
      'text/plain',
    );
    await api(app)
      .post(`/api/v1/projects/${tenant.secondaryProjectId}/artifacts/${foreignId}/finalize`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const crossProjectRef = await send([foreignId]);
    expect(crossProjectRef.status).toBe(400);
    expect(crossProjectRef.body.error.details.artifactIds).toEqual([foreignId]);
    expect(await prisma.message.count()).toBe(messageCountBefore + 1);
  });

  it('honors Idempotency-Key on artifact upload request creation', async () => {
    const bytes = defaultBytes('idem');
    const key = `artifact-${randomUUID()}`;
    const body = {
      name: 'idem.txt',
      contentType: 'text/plain',
      sizeBytes: bytes.length,
      sha256: sha256(bytes),
    };
    const send = () =>
      api(app)
        .post(artifactsPath())
        .set(bearer(tenant.member.token))
        .set('Idempotency-Key', key)
        .send(body);
    const first = await send();
    const second = await send();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.artifact.id).toBe(first.body.artifact.id);
    expect(second.body.upload.url).toBe(first.body.upload.url);
    expect(await prisma.artifact.count({ where: { name: 'idem.txt' } })).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: first.body.artifact.id,
          action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_REQUESTED,
        },
      }),
    ).toBe(1);

    const conflict = await api(app)
      .post(artifactsPath())
      .set(bearer(tenant.member.token))
      .set('Idempotency-Key', key)
      .send({ ...body, name: 'different.txt' });
    expect(conflict.status).toBe(409);
    expect(await prisma.artifact.count({ where: { name: 'idem.txt' } })).toBe(1);
  });
});
