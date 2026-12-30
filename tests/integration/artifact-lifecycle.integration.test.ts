import type { INestApplication } from '@nestjs/common';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ArtifactsService,
  pendingUploadTtlSeconds,
} from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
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

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(!testDatabaseUrl)('Phase 4 artifact upload recovery and lifecycle sweep', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;
  let artifacts: ArtifactsService;

  const artifactsPath = () => `/api/v1/projects/${tenant.projectId}/artifacts`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    artifacts = app.get(ArtifactsService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function createPending(
    token: string,
    options: { bytes?: Buffer; name?: string } = {},
  ): Promise<{ id: string; bytes: Buffer; stagingKey: string }> {
    const bytes = options.bytes ?? Buffer.from('artifact upload content');
    const created = await api(app)
      .post(artifactsPath())
      .set(bearer(token))
      .send({
        name: options.name ?? 'evidence.log',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      });
    expect(created.status).toBe(201);
    const id = created.body.artifact.id as string;
    return { id, bytes, stagingKey: ArtifactsService.stagingKeyFor(tenant.projectId, id) };
  }

  it('re-issues an upload ticket for the staging key and enforces uploader boundaries', async () => {
    const { id, bytes, stagingKey } = await createPending(tenant.member.token);
    const refreshed = await api(app)
      .post(`${artifactsPath()}/${id}/upload-url`)
      .set(bearer(tenant.member.token));
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.artifact.id).toBe(id);
    expect(refreshed.body.upload.method).toBe('PUT');
    expect(refreshed.body.upload.url).toContain(`/projects/${tenant.projectId}/staging/${id}`);
    expect(refreshed.body.upload.headers).toEqual({ 'Content-Type': 'text/plain' });
    expect(typeof refreshed.body.upload.expiresAt).toBe('string');
    const audit = await prisma.auditEvent.findFirst({
      where: { resourceId: id, action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_URL_REFRESHED },
    });
    expect(audit?.outcome).toBe('SUCCESS');
    expect(audit?.metadata).toMatchObject({ name: 'evidence.log' });
    expect(typeof (audit?.metadata as Record<string, unknown>).expiresAt).toBe('string');

    // Another agent (non-owner) and a viewer without artifact.create are denied.
    const nonOwner = await api(app)
      .post(`${artifactsPath()}/${id}/upload-url`)
      .set(bearer(tenant.agent.token));
    expect(nonOwner.status).toBe(403);
    const viewer = await api(app)
      .post(`${artifactsPath()}/${id}/upload-url`)
      .set(bearer(tenant.viewer.token));
    expect(viewer.status).toBe(403);

    // A human project admin may refresh on behalf of the uploader.
    const admin = await api(app)
      .post(`${artifactsPath()}/${id}/upload-url`)
      .set(bearer(tenant.admin.token));
    expect(admin.status).toBe(200);

    // The refreshed staging ticket completes the original interrupted upload.
    storage.putObject(stagingKey, bytes, 'text/plain');
    const finalized = await api(app)
      .post(`${artifactsPath()}/${id}/finalize`)
      .set(bearer(tenant.member.token));
    expect(finalized.status).toBe(200);
    expect(finalized.body.status).toBe('AVAILABLE');

    // Finalized artifacts never receive a new write URL.
    const afterFinalize = await api(app)
      .post(`${artifactsPath()}/${id}/upload-url`)
      .set(bearer(tenant.member.token));
    expect(afterFinalize.status).toBe(409);
    expect(
      (await prisma.artifact.findUniqueOrThrow({ where: { id } })).storageVersionId,
    ).toBeTruthy();
  });

  it('sweeps stale PENDING_UPLOAD artifacts, removes staging objects and audits expiry', async () => {
    const stale = await createPending(tenant.admin.token, { name: 'stale.log' });
    const fresh = await createPending(tenant.admin.token, { name: 'fresh.log' });
    storage.putObject(stale.stagingKey, stale.bytes, 'text/plain');
    storage.putObject(fresh.stagingKey, fresh.bytes, 'text/plain');
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    await prisma.artifact.update({ where: { id: stale.id }, data: { createdAt: twoHoursAgo } });

    const now = new Date();
    const swept = await artifacts.sweepStalePendingUploads({ now, ttlSeconds: 3_600, limit: 50 });
    expect(swept).toBe(1);
    const staleRow = await prisma.artifact.findUniqueOrThrow({ where: { id: stale.id } });
    expect(staleRow.status).toBe('DELETED');
    expect(staleRow.deletedAt).not.toBeNull();
    expect(storage.getObject(stale.stagingKey)).toBeUndefined();
    const expiredAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: stale.id, action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_EXPIRED },
    });
    expect(expiredAudit?.outcome).toBe('SUCCESS');
    expect(expiredAudit?.metadata).toMatchObject({
      reason: 'pending_upload_expired',
      ttlSeconds: 3600,
    });

    const freshRow = await prisma.artifact.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(freshRow.status).toBe('PENDING_UPLOAD');
    expect(storage.getObject(fresh.stagingKey)).toBeDefined();

    // Repeat sweep is idempotent and does not touch fresh uploads.
    expect(await artifacts.sweepStalePendingUploads({ now, ttlSeconds: 3_600 })).toBe(0);
  });

  it('derives the pending-upload TTL from the environment with safe bounds', () => {
    expect(pendingUploadTtlSeconds({})).toBe(86_400);
    expect(pendingUploadTtlSeconds({ ARTIFACT_PENDING_UPLOAD_TTL_SECONDS: '120' })).toBe(120);
    expect(pendingUploadTtlSeconds({ ARTIFACT_PENDING_UPLOAD_TTL_SECONDS: '5' })).toBe(86_400);
    expect(pendingUploadTtlSeconds({ ARTIFACT_PENDING_UPLOAD_TTL_SECONDS: 'nope' })).toBe(86_400);
  });
});
