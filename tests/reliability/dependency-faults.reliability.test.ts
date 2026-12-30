import type { INestApplication } from '@nestjs/common';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  PATCH_ARTIFACT_TYPE,
  TEST_REPORT_ARTIFACT_TYPE,
  TEST_REPORT_SCHEMA,
  TEST_REPORT_SCHEMA_VERSION,
} from '@relayforge/engineering-domain';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import type {
  ObjectDigest,
  ObjectHead,
  ObjectStorage,
  ObjectStorageHealth,
  PresignedDownload,
  PresignedUpload,
} from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { GITHUB_CONFIG } from '../../applications/relayforge-engineering/backend/src/patches/github/github.config';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

const REPO = 'acme/demo';
const HEAD_A = 'a'.repeat(40);

class FaultyStorage implements ObjectStorage {
  readonly inner = new InMemoryObjectStorage();
  readonly fail = new Set<string>();

  private guard(method: string): void {
    if (this.fail.has(method)) throw new Error(`injected ${method} failure`);
  }

  async createUploadUrl(input: {
    key: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<PresignedUpload> {
    this.guard('createUploadUrl');
    return this.inner.createUploadUrl(input);
  }

  async createDownloadUrl(input: {
    key: string;
    fileName: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<PresignedDownload> {
    this.guard('createDownloadUrl');
    return this.inner.createDownloadUrl(input);
  }

  async copyObject(
    sourceKey: string,
    destinationKey: string,
  ): Promise<{ versionId: string | null }> {
    this.guard('copyObject');
    return this.inner.copyObject(sourceKey, destinationKey);
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    this.guard('headObject');
    return this.inner.headObject(key);
  }

  async digestObject(key: string): Promise<ObjectDigest | null> {
    this.guard('digestObject');
    return this.inner.digestObject(key);
  }

  async getObjectBuffer(key: string, maxBytes: number): Promise<Buffer | null> {
    this.guard('getObjectBuffer');
    return this.inner.getObjectBuffer(key, maxBytes);
  }

  async deleteObject(key: string): Promise<void> {
    this.guard('deleteObject');
    return this.inner.deleteObject(key);
  }

  async checkHealth(): Promise<ObjectStorageHealth> {
    this.guard('checkHealth');
    return this.inner.checkHealth();
  }
}

interface RecordedGitHubRequest {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(!testDatabaseUrl)('Reliability: dependency faults fail closed and recover', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  const storage = new FaultyStorage();
  const githubRequests: RecordedGitHubRequest[] = [];
  let githubMode: 'ok' | 'pr_unavailable' | 'status_failure' = 'ok';
  let githubStub: Server;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const artifactsPath = () => `${projectPath()}/artifacts`;
  const defectsPath = () => `${projectPath()}/defect-cases`;
  const patchesPath = () => `${projectPath()}/patch-proposals`;

  beforeAll(async () => {
    githubStub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        } catch {
          parsed = null;
        }
        githubRequests.push({ method: req.method ?? '', url: req.url ?? '', body: parsed });
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET' && req.url === `/repos/${REPO}/pulls/7`) {
          if (githubMode === 'pr_unavailable') {
            res.writeHead(503);
            res.end(JSON.stringify({ message: 'Service Unavailable' }));
            return;
          }
          res.writeHead(200);
          res.end(
            JSON.stringify({
              number: 7,
              state: 'open',
              merged: false,
              draft: false,
              merge_commit_sha: null,
              head: { sha: HEAD_A },
              base: { ref: 'main', sha: 'd'.repeat(40) },
            }),
          );
          return;
        }
        if (
          req.method === 'POST' &&
          /^\/repos\/acme\/demo\/statuses\/[0-9a-f]{7,64}$/.test(req.url ?? '')
        ) {
          if (githubMode === 'status_failure') {
            res.writeHead(503);
            res.end(JSON.stringify({ message: 'Service Unavailable' }));
            return;
          }
          res.writeHead(201);
          res.end(JSON.stringify({ id: 1, state: parsed?.state ?? 'pending' }));
          return;
        }
        res.writeHead(404);
        res.end(JSON.stringify({ message: 'Not Found' }));
      });
    });
    await new Promise<void>((resolve) => githubStub.listen(0, '127.0.0.1', resolve));
    const address = githubStub.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    app = await createTestApp([
      { provide: OBJECT_STORAGE, useValue: storage },
      {
        provide: GITHUB_CONFIG,
        useValue: {
          token: 'test-github-token',
          apiBaseUrl: `http://127.0.0.1:${port}`,
          webhookSecret: 'test-webhook-secret',
          allowedRepositories: [REPO],
          statusContext: 'relayforge/merge-authorization',
          consoleBaseUrl: null,
          timeoutMs: 3000,
        },
      },
    ]);
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    storage.fail.clear();
    githubRequests.length = 0;
    githubMode = 'ok';
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    await new Promise<void>((resolve) => githubStub.close(() => resolve()));
  });

  it('keeps artifact state pending through S3 outages and never reports false success', async () => {
    const bytes = Buffer.from('fault injection artifact');
    // (a) Storage outage while issuing an upload ticket: request fails, no row is created.
    storage.fail.add('createUploadUrl');
    const failedCreate = await api(app)
      .post(artifactsPath())
      .set(bearer(tenant.admin.token))
      .send({
        name: 'outage.log',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      });
    expect(failedCreate.status).toBe(500);
    expect(await prisma.artifact.count({ where: { name: 'outage.log' } })).toBe(0);
    storage.fail.delete('createUploadUrl');

    const created = await api(app)
      .post(artifactsPath())
      .set(bearer(tenant.admin.token))
      .send({
        name: 'outage.log',
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      });
    expect(created.status).toBe(201);
    const artifactId = created.body.artifact.id as string;
    const stagingKey = ArtifactsService.stagingKeyFor(tenant.projectId, artifactId);
    storage.inner.putObject(stagingKey, bytes, 'text/plain');

    // (b) Server-side promotion copy fails: 502, still PENDING_UPLOAD, no AVAILABLE audit,
    // no final object; a later retry after S3 recovery succeeds exactly once.
    storage.fail.add('copyObject');
    const failedFinalize = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.admin.token));
    expect(failedFinalize.status).toBe(502);
    let artifact = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    expect(artifact.status).toBe('PENDING_UPLOAD');
    expect(artifact.storageVersionId).toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: artifactId, action: AUDIT_ACTIONS.ARTIFACT_AVAILABLE },
      }),
    ).toBe(0);
    expect(
      storage.inner.getObject(ArtifactsService.storageKeyFor(tenant.projectId, artifactId)),
    ).toBeUndefined();

    storage.fail.delete('copyObject');
    const recovered = await api(app)
      .post(`${artifactsPath()}/${artifactId}/finalize`)
      .set(bearer(tenant.admin.token));
    expect(recovered.status).toBe(200);
    expect(recovered.body.status).toBe('AVAILABLE');
    artifact = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    expect(artifact.status).toBe('AVAILABLE');
    expect(artifact.storageVersionId).toBeTruthy();
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: artifactId, action: AUDIT_ACTIONS.ARTIFACT_AVAILABLE },
      }),
    ).toBe(1);

    // (c) Storage outage during delete: metadata delete still succeeds (orphan object is a
    // cleanup task, not a failed request); download URLs are no longer issuable.
    storage.fail.add('deleteObject');
    const removed = await api(app)
      .delete(`${artifactsPath()}/${artifactId}`)
      .set(bearer(tenant.admin.token));
    expect(removed.status).toBe(204);
    artifact = await prisma.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    expect(artifact.status).toBe('DELETED');

    // (d) Object storage outage is visible in dependency diagnostics but does not gate readiness.
    storage.fail.add('checkHealth');
    const deps = await api(app).get('/api/v1/health/dependencies');
    expect(deps.status).toBe(200);
    expect(deps.body.status).toBe('degraded');
    expect(deps.body.dependencies.objectStorage).toMatchObject({
      status: 'error',
      detail: 'injected checkHealth failure',
    });
    const ready = await api(app).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ok');
    storage.fail.clear();
    const recoveredDeps = await api(app).get('/api/v1/health/dependencies');
    expect(recoveredDeps.body.dependencies.objectStorage.status).toBe('ok');
  });

  async function uploadArtifact(
    token: string,
    name: string,
    artifactType: string,
    contentType: string,
    bytes: Buffer,
  ): Promise<string> {
    const created = await api(app)
      .post(artifactsPath())
      .set(bearer(token))
      .send({
        name,
        artifactType,
        contentType,
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      });
    expect(created.status).toBe(201);
    const artifactId = created.body.artifact.id as string;
    storage.inner.putObject(
      ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
      bytes,
      contentType,
    );
    await api(app).post(`${artifactsPath()}/${artifactId}/finalize`).set(bearer(token)).expect(200);
    return artifactId;
  }

  async function confirmedDefect(): Promise<string> {
    const created = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Fault-injection defect', severity: 'HIGH' })
      .expect(201);
    const caseId = created.body.id as string;
    for (const status of ['EVIDENCE_COLLECTION', 'INVESTIGATING']) {
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.admin.token))
        .send({ status })
        .expect(200);
    }
    const log = await uploadArtifact(
      tenant.admin.token,
      'stack.log',
      'relayforge.engineering.log',
      'text/plain',
      Buffer.from('stack trace'),
    );
    await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [log] })
      .expect(200);
    await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Reproduced',
        rootCauseAnalysis: 'Missing guard',
        evidenceArtifactIds: [log],
      })
      .expect(200);
    return caseId;
  }

  it('fails closed when GitHub PR state is unavailable and never publishes a false success status', async () => {
    const caseId = await confirmedDefect();
    const patchArtifact = await uploadArtifact(
      tenant.agent.token,
      'fix.patch',
      PATCH_ARTIFACT_TYPE,
      'text/x-diff',
      Buffer.from('diff --git a/a.ts b/a.ts\n+guard();\n'),
    );
    const patch = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .send({
        defectCaseId: caseId,
        patchArtifactId: patchArtifact,
        repository: REPO,
        pullRequestNumber: 7,
        targetBranch: 'main',
        baseCommit: 'd'.repeat(40),
        headSha: HEAD_A,
        summary: 'Restore null guard',
      });
    expect(patch.status).toBe(201);
    const patchId = patch.body.id as string;

    const started = await api(app)
      .post(`${patchesPath()}/${patchId}/verifications`)
      .set(bearer(tenant.member.token))
      .send({ note: 'Run suite' });
    expect(started.status).toBe(201);
    const verificationId = started.body.id as string;
    const reportBytes = Buffer.from(
      JSON.stringify({
        schema: TEST_REPORT_SCHEMA,
        schemaVersion: TEST_REPORT_SCHEMA_VERSION,
        patchHeadSha: HEAD_A,
        verificationRunId: verificationId,
        suite: 'unit',
        status: 'passed',
        tests: { total: 5, passed: 5, failed: 0, skipped: 0 },
        environment: { os: 'linux', runtime: 'node 22' },
      }),
    );
    const reportId = await uploadArtifact(
      tenant.member.token,
      'report.json',
      TEST_REPORT_ARTIFACT_TYPE,
      'application/json',
      reportBytes,
    );
    const completed = await api(app)
      .post(`${patchesPath()}/${patchId}/verifications/${verificationId}/complete`)
      .set(bearer(tenant.member.token))
      .send({ status: 'PASSED', reportArtifactId: reportId, summary: 'All passed' });
    expect(completed.status).toBe(200);

    const authRequested = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Ready to merge' });
    expect(authRequested.status).toBe(201);
    const decisionId = authRequested.body.decision.id as string;
    const approved = await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'Approved' });
    expect(approved.status).toBe(200);

    // GitHub outage: sync must fail closed with 502, audit the block and publish NO status.
    githubMode = 'pr_unavailable';
    const blocked = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token));
    expect(blocked.status).toBe(502);
    expect(githubRequests.some((request) => request.method === 'POST')).toBe(false);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNC_BLOCKED },
      }),
    ).toBe(1);
    expect(await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } })).toMatchObject({
      status: 'APPROVED',
    });

    // GitHub status endpoint outage after PR read recovers: sync errors and does NOT record
    // a successful sync audit; retry succeeds once the endpoint recovers.
    githubMode = 'status_failure';
    const statusFailed = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token));
    expect(statusFailed.status).toBe(502);
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNCED },
      }),
    ).toBe(0);

    githubMode = 'ok';
    const synced = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token));
    expect(synced.status).toBe(200);
    expect(synced.body.applied).toBe('success');
    const statusPosts = githubRequests.filter((request) => request.method === 'POST');
    expect(statusPosts).toHaveLength(2);
    expect(statusPosts.every((request) => request.url.includes(HEAD_A))).toBe(true);
    expect(statusPosts.every((request) => !request.url.includes('GET'))).toBe(true);
    // Only the final successful sync published state=success; the failed attempt used the
    // same payload shape but got 503 (no server-side success). Verify the last attempt body.
    expect(statusPosts[statusPosts.length - 1]?.body).toMatchObject({
      state: 'success',
      context: 'relayforge/merge-authorization',
    });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNCED },
      }),
    ).toBe(1);
  });
});
