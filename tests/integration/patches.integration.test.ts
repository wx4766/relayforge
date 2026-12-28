import type { INestApplication } from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  ENGINEERING_PATCH_PERMISSIONS,
  ENGINEERING_PATCH_SCHEMA_NAMES,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  PATCH_ARTIFACT_TYPE,
  TEST_REPORT_ARTIFACT_TYPE,
  TEST_REPORT_SCHEMA,
  TEST_REPORT_SCHEMA_VERSION,
} from '@relayforge/engineering-domain';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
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

const REPO = 'wx4766/relayforge';
const WEBHOOK_SECRET = 'whsec-test-relayforge-m7';
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

interface CapturedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  body: Record<string, unknown> | null;
}

describe.skipIf(!testDatabaseUrl)('M7 patch, verification and merge authorization', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;
  let server: Server;
  let githubRequests: CapturedRequest[] = [];
  let pullRequest: {
    number: number;
    state: 'open' | 'closed';
    merged: boolean;
    merge_commit_sha: string | null;
    head: { sha: string };
    base: { ref: string };
  } | null = null;

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;
  const defectsPath = () => `${projectPath()}/defect-cases`;
  const patchesPath = () => `${projectPath()}/patch-proposals`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsedBody: Record<string, unknown> | null = null;
        try {
          parsedBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        } catch {
          parsedBody = null;
        }
        githubRequests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          authorization: req.headers.authorization,
          body: parsedBody,
        });
        const prMatch = /^\/repos\/wx4766\/relayforge\/pulls\/7$/.exec(req.url ?? '');
        if (req.method === 'GET' && prMatch) {
          if (!pullRequest) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Not Found' }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(pullRequest));
          return;
        }
        if (
          req.method === 'POST' &&
          /^\/repos\/wx4766\/relayforge\/statuses\/[0-9a-f]{7,64}$/.test(req.url ?? '')
        ) {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 1, state: parsedBody?.state ?? 'pending' }));
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not Found' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    app = await createTestApp([
      {
        provide: GITHUB_CONFIG,
        useValue: {
          token: 'test-github-token',
          apiBaseUrl: `http://127.0.0.1:${port}`,
          webhookSecret: WEBHOOK_SECRET,
          allowedRepositories: [REPO],
          statusContext: 'relayforge/merge-authorization',
          consoleBaseUrl: 'http://console.test',
          timeoutMs: 3000,
        },
      },
    ]);
    prisma = createTestPrisma();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    githubRequests = [];
    pullRequest = {
      number: 7,
      state: 'open',
      merged: false,
      merge_commit_sha: null,
      head: { sha: HEAD_A },
      base: { ref: 'main' },
    };
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function createArtifact(
    token: string,
    options: {
      name: string;
      artifactType: string;
      contentType: string;
      bytes: Buffer;
    },
  ): Promise<{ id: string; sha256: string }> {
    const digest = sha256(options.bytes);
    const created = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts`)
      .set(bearer(token))
      .send({
        name: options.name,
        artifactType: options.artifactType,
        contentType: options.contentType,
        sizeBytes: options.bytes.length,
        sha256: digest,
      })
      .expect(201);
    const artifactId = created.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.storageKeyFor(tenant.projectId, artifactId),
      options.bytes,
      options.contentType,
    );
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/artifacts/${artifactId}/finalize`)
      .set(bearer(token))
      .expect(200);
    return { id: artifactId, sha256: digest };
  }

  async function confirmedCase(): Promise<string> {
    const created = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Checkout crashes on submit', severity: 'HIGH' })
      .expect(201);
    const caseId = created.body.id as string;
    for (const status of ['EVIDENCE_COLLECTION', 'INVESTIGATING']) {
      await api(app)
        .post(`${defectsPath()}/${caseId}/status`)
        .set(bearer(tenant.admin.token))
        .send({ status })
        .expect(200);
    }
    const log = await createArtifact(tenant.admin.token, {
      name: 'stack.log',
      artifactType: 'relayforge.engineering.log',
      contentType: 'text/plain',
      bytes: Buffer.from('TypeError: cannot read null'),
    });
    await api(app)
      .post(`${defectsPath()}/${caseId}/evidence`)
      .set(bearer(tenant.admin.token))
      .send({ artifactIds: [log.id] })
      .expect(200);
    await api(app)
      .post(`${defectsPath()}/${caseId}/classify`)
      .set(bearer(tenant.admin.token))
      .send({
        verdict: 'CONFIRMED',
        rationale: 'Stack trace reproduced',
        rootCauseAnalysis: 'Null guard removed',
        evidenceArtifactIds: [log.id],
      })
      .expect(200);
    return caseId;
  }

  async function patchArtifact(name = 'fix.patch'): Promise<{ id: string; sha256: string }> {
    return createArtifact(tenant.agent.token, {
      name,
      artifactType: PATCH_ARTIFACT_TYPE,
      contentType: 'text/x-diff',
      bytes: Buffer.from('diff --git a/a.ts b/a.ts\n+guard();\n'),
    });
  }

  async function reportArtifact(
    options: {
      token?: string;
      headSha?: string;
      status?: 'passed' | 'failed';
      failedTests?: number;
      name?: string;
    } = {},
  ): Promise<{ id: string; sha256: string }> {
    const headSha = options.headSha ?? HEAD_A;
    const failed = options.failedTests ?? (options.status === 'failed' ? 1 : 0);
    const total = 5;
    const passed = total - failed;
    const report = {
      schema: TEST_REPORT_SCHEMA,
      schemaVersion: TEST_REPORT_SCHEMA_VERSION,
      patchHeadSha: headSha,
      status: options.status ?? 'passed',
      tests: { total, passed, failed, skipped: 0 },
      environment: { os: 'linux', runtime: 'node 22' },
    };
    return createArtifact(options.token ?? tenant.member.token, {
      name: options.name ?? 'test-report.json',
      artifactType: TEST_REPORT_ARTIFACT_TYPE,
      contentType: 'application/json',
      bytes: Buffer.from(JSON.stringify(report)),
    });
  }

  async function createPatch(
    defectCaseId: string,
    options: {
      headSha?: string;
      token?: string;
      artifactId?: string;
      pullRequestNumber?: number;
      supersedesPatchId?: string;
    } = {},
  ) {
    const artifact = options.artifactId ? { id: options.artifactId } : await patchArtifact();
    return api(app)
      .post(patchesPath())
      .set(bearer(options.token ?? tenant.agent.token))
      .send({
        defectCaseId,
        patchArtifactId: artifact.id,
        repository: REPO,
        ...(options.pullRequestNumber !== undefined
          ? { pullRequestNumber: options.pullRequestNumber }
          : { pullRequestNumber: 7 }),
        targetBranch: 'main',
        baseCommit: 'd'.repeat(40),
        headSha: options.headSha ?? HEAD_A,
        summary: 'Restore null guard in checkout submit handler',
        riskNotes: 'Low risk; localized guard',
        ...(options.supersedesPatchId ? { supersedesPatchId: options.supersedesPatchId } : {}),
      });
  }

  async function startVerification(patchId: string, token = tenant.member.token) {
    const run = await api(app)
      .post(`${patchesPath()}/${patchId}/verifications`)
      .set(bearer(token))
      .send({ note: 'Run regression suite' });
    expect(run.status).toBe(201);
    return run.body.id as string;
  }

  async function completeVerification(
    patchId: string,
    verificationId: string,
    body: Record<string, unknown>,
    token = tenant.member.token,
  ) {
    return api(app)
      .post(`${patchesPath()}/${patchId}/verifications/${verificationId}/complete`)
      .set(bearer(token))
      .send(body);
  }

  async function passedVerification(patchId: string, headSha = HEAD_A) {
    const verificationId = await startVerification(patchId);
    const report = await reportArtifact({ headSha });
    const completed = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: report.id,
      summary: 'All 5 regression tests passed',
    });
    expect(completed.status).toBe(200);
    return { verificationId, reportId: report.id };
  }

  it('creates patch proposals only for confirmed defects with readable patch artifacts', async () => {
    const unconfirmed = await api(app)
      .post(defectsPath())
      .set(bearer(tenant.admin.token))
      .send({ title: 'Still suspected' })
      .expect(201);
    const artifact = await patchArtifact();
    const early = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .send({
        defectCaseId: unconfirmed.body.id,
        patchArtifactId: artifact.id,
        repository: REPO,
        pullRequestNumber: 7,
        targetBranch: 'main',
        baseCommit: 'd'.repeat(40),
        headSha: HEAD_A,
        summary: 'Premature patch',
      });
    expect(early.status).toBe(409);

    const defectCaseId = await confirmedCase();
    const key = `patch-${randomUUID()}`;
    const body = {
      defectCaseId,
      patchArtifactId: artifact.id,
      repository: REPO,
      pullRequestNumber: 7,
      targetBranch: 'main',
      baseCommit: 'd'.repeat(40),
      headSha: HEAD_A,
      summary: 'Restore null guard',
      riskNotes: 'Localized change',
    };
    const created = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .set('Idempotency-Key', key)
      .send(body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      projectId: tenant.projectId,
      defectCaseId,
      authorPrincipalId: tenant.agent.principalId,
      repository: REPO,
      pullRequestNumber: 7,
      targetBranch: 'main',
      headSha: HEAD_A,
      patchArtifactId: artifact.id,
      patchArtifactSha256: artifact.sha256,
      status: 'PROPOSED',
      supersedesPatchId: null,
      verifications: [],
      mergeAuthorizations: [],
    });
    const patchId = created.body.id as string;
    const replay = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(patchId);
    const conflict = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .set('Idempotency-Key', key)
      .send({ ...body, summary: 'Different body' });
    expect(conflict.status).toBe(409);

    const wrongType = await createArtifact(tenant.agent.token, {
      name: 'not-a-patch.txt',
      artifactType: 'relayforge.engineering.log',
      contentType: 'text/plain',
      bytes: Buffer.from('log'),
    });
    const wrongTypeResponse = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .send({ ...body, patchArtifactId: wrongType.id });
    expect(wrongTypeResponse.status).toBe(400);
    expect(wrongTypeResponse.body.error.details.patchArtifactId).toBe(wrongType.id);

    const viewerAttempt = await createPatch(defectCaseId, { token: tenant.viewer.token });
    expect(viewerAttempt.status).toBe(403);
    const invalidRepo = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .send({ ...body, repository: 'not a repo' });
    expect(invalidRepo.status).toBe(400);

    const listed = await api(app)
      .get(`${patchesPath()}?defectCaseId=${defectCaseId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0].id).toBe(patchId);

    const audit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patchId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_PROPOSED,
      },
    });
    expect(audit?.metadata).toMatchObject({ headSha: HEAD_A, pullRequestNumber: 7 });
  });

  it('requires independent verification backed by a server-validated structured report', async () => {
    const defectCaseId = await confirmedCase();
    const patch = await createPatch(defectCaseId);
    expect(patch.status).toBe(201);
    const patchId = patch.body.id as string;

    // Author and read-only viewers cannot verify; patch authors are blocked.
    const authorVerify = await api(app)
      .post(`${patchesPath()}/${patchId}/verifications`)
      .set(bearer(tenant.agent.token))
      .send({});
    expect(authorVerify.status).toBe(403);
    const viewerVerify = await api(app)
      .post(`${patchesPath()}/${patchId}/verifications`)
      .set(bearer(tenant.viewer.token))
      .send({});
    expect(viewerVerify.status).toBe(403);

    const verificationId = await startVerification(patchId);
    const missingReport = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      summary: 'Trust me, it passed',
    });
    expect(missingReport.status).toBe(400);

    const wrongHeadReport = await reportArtifact({ headSha: HEAD_C });
    const wrongHead = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: wrongHeadReport.id,
      summary: 'Wrong commit report',
    });
    expect(wrongHead.status).toBe(400);
    expect(wrongHead.body.error.details.issues.join('; ')).toContain('patchHeadSha');

    const failedReport = await reportArtifact({ status: 'failed', failedTests: 1 });
    const mismatchedStatus = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: failedReport.id,
      summary: 'Claims passed with failed report',
    });
    expect(mismatchedStatus.status).toBe(400);

    const logArtifact = await createArtifact(tenant.admin.token, {
      name: 'report.log',
      artifactType: 'relayforge.engineering.log',
      contentType: 'text/plain',
      bytes: Buffer.from('not json'),
    });
    const wrongArtifactType = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: logArtifact.id,
      summary: 'Wrong artifact type',
    });
    expect(wrongArtifactType.status).toBe(400);

    const passingReport = await reportArtifact();
    const otherMember = await completeVerification(
      patchId,
      verificationId,
      { status: 'PASSED', reportArtifactId: passingReport.id, summary: 'Attempted hijack' },
      tenant.admin.token,
    );
    expect(otherMember.status).toBe(403);

    const completed = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: passingReport.id,
      summary: 'Regression suite green',
      environment: { runner: 'test-agent-2', branch: 'main' },
    });
    expect(completed.status).toBe(200);
    expect(completed.body).toMatchObject({
      id: verificationId,
      status: 'PASSED',
      headSha: HEAD_A,
      reportArtifactId: passingReport.id,
      reportSha256: passingReport.sha256,
      summary: 'Regression suite green',
      environment: { os: 'linux', runtime: 'node 22', runner: 'test-agent-2', branch: 'main' },
    });
    const secondComplete = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: passingReport.id,
      summary: 'Duplicate completion',
    });
    expect(secondComplete.status).toBe(409);

    // A later FAILED verification supersedes the earlier PASSED one and blocks merge.
    const failedVerificationId = await startVerification(patchId);
    const failedReport2 = await reportArtifact({ status: 'failed', failedTests: 2 });
    const failedComplete = await completeVerification(patchId, failedVerificationId, {
      status: 'FAILED',
      reportArtifactId: failedReport2.id,
      summary: '2 regression tests failed',
    });
    expect(failedComplete.status).toBe(200);
    const blockedMerge = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Should be blocked' });
    expect(blockedMerge.status).toBe(409);

    // Fix verified again -> merge authorization can be requested.
    await passedVerification(patchId);
    const unblocked = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Verification green again' });
    expect(unblocked.status).toBe(201);

    const detail = await api(app)
      .get(`${patchesPath()}/${patchId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(detail.body.verifications).toHaveLength(3);
    expect(detail.body.verifications[0]).toMatchObject({ status: 'PASSED', headSha: HEAD_A });
  });

  it('binds merge authorization to an exact snapshot, enforces self-approval ban and invalidates on new commits', async () => {
    const defectCaseId = await confirmedCase();
    const patch = await createPatch(defectCaseId);
    const patchId = patch.body.id as string;
    const { verificationId, reportId } = await passedVerification(patchId);

    const requested = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Ready to merge', expiresInSeconds: 3600 });
    expect(requested.status).toBe(201);
    const decision = requested.body.decision;
    expect(decision).toMatchObject({
      projectId: tenant.projectId,
      decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
      resourceType: 'patch_proposal',
      resourceId: patchId,
      action: MERGE_EXECUTE_ACTION,
      requestedByPrincipalId: tenant.member.principalId,
      status: 'PENDING',
    });
    expect(requested.body.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(requested.body.snapshot).toMatchObject({
      version: 1,
      projectId: tenant.projectId,
      defectCaseId,
      patchProposalId: patchId,
      authorPrincipalId: tenant.agent.principalId,
      repository: REPO,
      pullRequestNumber: 7,
      targetBranch: 'main',
      headSha: HEAD_A,
      patchArtifactId: patch.body.patchArtifactId,
      verification: {
        id: verificationId,
        verifierPrincipalId: tenant.member.principalId,
        reportArtifactId: reportId,
      },
    });
    // The GitHub PR head was verified before creating the request.
    expect(
      githubRequests.some(
        (request) =>
          request.method === 'GET' &&
          request.url === `/repos/${REPO}/pulls/7` &&
          request.authorization === 'Bearer test-github-token',
      ),
    ).toBe(true);

    const duplicatePending = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Second request' });
    expect(duplicatePending.status).toBe(409);

    const viewerRequest = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.viewer.token))
      .send({});
    expect(viewerRequest.status).toBe(403);

    // Sync before approval does not publish a success status.
    const syncPending = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decision.id}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(syncPending.status).toBe(200);
    expect(syncPending.body).toMatchObject({
      decisionStatus: 'PENDING',
      applied: 'none',
      fresh: true,
    });
    expect(githubRequests.some((request) => request.method === 'POST')).toBe(false);

    // Requester cannot approve own request; another human can.
    const selfApprove = await api(app)
      .post(`${projectPath()}/decisions/${decision.id}/approve`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(selfApprove.status).toBe(403);
    const approved = await api(app)
      .post(`${projectPath()}/decisions/${decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({ note: 'Reviewed snapshot' });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('APPROVED');

    const synced = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decision.id}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(synced.status).toBe(200);
    expect(synced.body).toMatchObject({
      decisionStatus: 'APPROVED',
      fresh: true,
      applied: 'success',
      github: { enabled: true, status: 'success' },
    });
    const successStatus = githubRequests.find(
      (request) => request.method === 'POST' && request.url === `/repos/${REPO}/statuses/${HEAD_A}`,
    );
    expect(successStatus?.body).toMatchObject({
      state: 'success',
      context: 'relayforge/merge-authorization',
    });
    expect(String(successStatus?.body?.description)).toContain('Merge authorized');

    // A new PR commit invalidates the approved snapshot and publishes failure on the old SHA.
    pullRequest = {
      ...pullRequest!,
      head: { sha: HEAD_B },
    };
    const afterPush = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decision.id}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(afterPush.status).toBe(200);
    expect(afterPush.body).toMatchObject({
      decisionStatus: 'EXPIRED',
      fresh: false,
      applied: 'failure',
    });
    expect(afterPush.body.storedSnapshotHash).not.toBe(afterPush.body.currentSnapshotHash);
    const failureStatus = githubRequests
      .filter((request) => request.method === 'POST')
      .find((request) => request.body?.state === 'failure');
    expect(failureStatus?.url).toBe(`/repos/${REPO}/statuses/${HEAD_A}`);

    const updatedPatch = await api(app)
      .get(`${patchesPath()}/${patchId}`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(updatedPatch.body.headSha).toBe(HEAD_B);
    const oldVerificationRedo = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(oldVerificationRedo.status).toBe(409);

    // Re-verify the new head, then a fresh authorization can succeed.
    await passedVerification(patchId, HEAD_B);
    const secondRequest = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Verified new head' });
    expect(secondRequest.status).toBe(201);
    expect(secondRequest.body.snapshot.headSha).toBe(HEAD_B);
    await api(app)
      .post(`${projectPath()}/decisions/${secondRequest.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    const secondSync = await api(app)
      .post(
        `${patchesPath()}/${patchId}/merge-authorizations/${secondRequest.body.decision.id}/sync`,
      )
      .set(bearer(tenant.member.token))
      .send({});
    expect(secondSync.status).toBe(200);
    expect(secondSync.body.applied).toBe('success');
    expect(
      githubRequests.some(
        (request) =>
          request.method === 'POST' &&
          request.url === `/repos/${REPO}/statuses/${HEAD_B}` &&
          request.body?.state === 'success',
      ),
    ).toBe(true);

    const invalidatedAudit = await prisma.auditEvent.count({
      where: {
        resourceId: patchId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
      },
    });
    expect(invalidatedAudit).toBe(1);
  });

  it('supersedes old patches, expires old authorizations and revokes the old status', async () => {
    const defectCaseId = await confirmedCase();
    const first = await createPatch(defectCaseId);
    const firstId = first.body.id as string;
    await passedVerification(firstId);
    const request = await api(app)
      .post(`${patchesPath()}/${firstId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${request.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);

    const newArtifact = await patchArtifact('fix-v2.patch');
    pullRequest = { ...pullRequest!, head: { sha: HEAD_B } };
    const second = await api(app)
      .post(patchesPath())
      .set(bearer(tenant.agent.token))
      .send({
        defectCaseId,
        patchArtifactId: newArtifact.id,
        repository: REPO,
        pullRequestNumber: 7,
        targetBranch: 'main',
        baseCommit: 'd'.repeat(40),
        headSha: HEAD_B,
        summary: 'Improved patch',
        supersedesPatchId: firstId,
      });
    expect(second.status).toBe(201);
    expect(second.body.supersedesPatchId).toBe(firstId);

    const oldPatch = await prisma.patchProposal.findUniqueOrThrow({ where: { id: firstId } });
    expect(oldPatch.status).toBe('SUPERSEDED');
    const oldDecision = await prisma.decision.findUniqueOrThrow({
      where: { id: request.body.decision.id },
    });
    expect(oldDecision.status).toBe('EXPIRED');
    const revoked = githubRequests.find(
      (entry) =>
        entry.method === 'POST' &&
        entry.url === `/repos/${REPO}/statuses/${HEAD_A}` &&
        entry.body?.state === 'failure',
    );
    expect(revoked).toBeDefined();
    const audit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: firstId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_SUPERSEDED,
      },
    });
    expect(audit?.metadata).toMatchObject({
      supersededByPatchId: second.body.id,
      invalidatedMergeAuthorizations: 1,
    });
  });

  it('accepts signed GitHub webhooks, dedupes deliveries and tracks head/merge/close events', async () => {
    const defectCaseId = await confirmedCase();
    const patch = await createPatch(defectCaseId);
    const patchId = patch.body.id as string;
    await passedVerification(patchId);
    const viaWebhook = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    const postWebhook = (
      payload: Record<string, unknown>,
      options: {
        event?: string;
        delivery?: string;
        signature?: string;
      } = {},
    ) => {
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      const signature =
        options.signature ??
        `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`;
      return api(app)
        .post('/api/v1/integrations/github/webhook')
        .set('content-type', 'application/json')
        .set('x-github-event', options.event ?? 'pull_request')
        .set('x-github-delivery', options.delivery ?? `delivery-${randomUUID()}`)
        .set('x-hub-signature-256', signature)
        .send(raw.toString('utf8'));
    };
    const prPayload = (action: string, overrides: Record<string, unknown> = {}) => ({
      action,
      number: 7,
      repository: { full_name: REPO },
      pull_request: {
        number: 7,
        state: 'open',
        merged: false,
        merge_commit_sha: null,
        head: { sha: HEAD_B },
        base: { ref: 'main' },
        ...overrides,
      },
    });

    const ping = await postWebhook({ zen: 'Keep it logically awesome.' }, { event: 'ping' });
    expect(ping.status).toBe(202);
    expect(ping.body).toMatchObject({ status: 'pong' });

    const badSignature = await postWebhook(prPayload('synchronize'), {
      signature: `sha256=${'0'.repeat(64)}`,
    });
    expect(badSignature.status).toBe(401);

    const deliveryId = `delivery-${randomUUID()}`;
    const synchronize = await postWebhook(prPayload('synchronize'), { delivery: deliveryId });
    expect(synchronize.status).toBe(202);
    expect(synchronize.body).toMatchObject({ status: 'processed', patches: 1 });
    const replay = await postWebhook(prPayload('synchronize'), { delivery: deliveryId });
    expect(replay.status).toBe(202);
    expect(replay.body).toMatchObject({ status: 'duplicate' });

    const updated = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchId } });
    expect(updated.headSha).toBe(HEAD_B);
    const expiredDecision = await prisma.decision.findUniqueOrThrow({
      where: { id: viaWebhook.body.decision.id },
    });
    expect(expiredDecision.status).toBe('EXPIRED');
    const headAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_HEAD_UPDATED },
    });
    expect(headAudit?.metadata).toMatchObject({
      previousHeadSha: HEAD_A,
      headSha: HEAD_B,
      source: 'github_webhook',
    });

    const merged = await postWebhook(
      prPayload('closed', {
        state: 'closed',
        merged: true,
        merge_commit_sha: 'e'.repeat(40),
        head: { sha: HEAD_B },
      }),
    );
    expect(merged.status).toBe(202);
    const mergedPatch = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchId } });
    expect(mergedPatch.status).toBe('MERGED');
    expect(mergedPatch.mergedAt).not.toBeNull();
    const mergedAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED },
    });
    expect(mergedAudit?.metadata).toMatchObject({
      mergeCommitSha: 'e'.repeat(40),
      headSha: HEAD_B,
    });

    // Closed without merge -> WITHDRAWN on a separate patch.
    const secondPatch = await createPatch(defectCaseId, { headSha: HEAD_B });
    const secondId = secondPatch.body.id as string;
    const closed = await postWebhook(
      prPayload('closed', { state: 'closed', merged: false, head: { sha: HEAD_B } }),
    );
    expect(closed.status).toBe(202);
    const withdrawn = await prisma.patchProposal.findUniqueOrThrow({ where: { id: secondId } });
    expect(withdrawn.status).toBe('WITHDRAWN');

    const messageSchemas = await api(app)
      .get('/api/v1/message-schemas')
      .set(bearer(tenant.member.token))
      .expect(200);
    const listed = (messageSchemas.body.schemas as { schema: string; version: string }[]).map(
      (entry) => `${entry.schema}@${entry.version}`,
    );
    for (const schema of Object.values(ENGINEERING_PATCH_SCHEMA_NAMES)) {
      expect(listed).toContain(`${schema}@1.0`);
    }
  });

  it('exposes the domain permissions used by migrations and role grants', async () => {
    const expected = Object.values(ENGINEERING_PATCH_PERMISSIONS).sort();
    const rows = await prisma.permission.findMany({
      where: { key: { startsWith: 'relayforge.engineering.' } },
      select: { key: true },
    });
    const keys = new Set(rows.map((row) => row.key));
    for (const permission of expected) expect(keys.has(permission)).toBe(true);
  });
});
