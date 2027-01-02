import type { INestApplication } from '@nestjs/common';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'supertest';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  ENGINEERING_PATCH_PERMISSIONS,
  ENGINEERING_PATCH_SCHEMA_NAMES,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  PATCH_ARTIFACT_TYPE,
  RUNNER_ATTESTATION_SCHEMA,
  RUNNER_ATTESTATION_VERSION,
  TEST_REPORT_ARTIFACT_TYPE,
  TEST_REPORT_SCHEMA,
  TEST_REPORT_SCHEMA_VERSION,
  stableCanonicalJson,
} from '@relayforge/engineering-domain';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { GITHUB_CONFIG } from '../../applications/relayforge-engineering/backend/src/patches/github/github.config';
import { MergeAuthorizationService } from '../../applications/relayforge-engineering/backend/src/patches/merge-authorization.service';
import { PolicyService } from '../../applications/relayforge-engineering/backend/src/policy/policy.service';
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
  let prReadFailure = false;
  let pullRequest: {
    number: number;
    state: 'open' | 'closed';
    merged: boolean;
    merge_commit_sha: string | null;
    head: { sha: string };
    base: { ref: string; sha?: string };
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
          if (prReadFailure) {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ message: 'Service Unavailable' }));
            return;
          }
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
    prReadFailure = false;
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
      ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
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
      verificationId?: string;
      status?: 'passed' | 'failed';
      failedTests?: number;
      skippedTests?: number;
      passedTests?: number;
      suite?: string;
      name?: string;
    } = {},
  ): Promise<{ id: string; sha256: string }> {
    const headSha = options.headSha ?? HEAD_A;
    const failed = options.failedTests ?? (options.status === 'failed' ? 1 : 0);
    const skipped = options.skippedTests ?? 0;
    const total = 5;
    const passed = options.passedTests ?? total - failed - skipped;
    const report = {
      schema: TEST_REPORT_SCHEMA,
      schemaVersion: TEST_REPORT_SCHEMA_VERSION,
      patchHeadSha: headSha,
      verificationRunId: options.verificationId ?? randomUUID(),
      suite: options.suite ?? 'unit+integration',
      status: options.status ?? 'passed',
      tests: { total, passed, failed, skipped },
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
    const report = await reportArtifact({ headSha, verificationId });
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

    const wrongHeadReport = await reportArtifact({ headSha: HEAD_C, verificationId });
    const wrongHead = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: wrongHeadReport.id,
      summary: 'Wrong commit report',
    });
    expect(wrongHead.status).toBe(400);
    expect(wrongHead.body.error.details.issues.join('; ')).toContain('patchHeadSha');

    const failedReport = await reportArtifact({
      status: 'failed',
      failedTests: 1,
      verificationId,
    });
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

    // P0-D: zero passed, skipped tests and a report bound to another run are rejected.
    const allSkippedReport = await createArtifact(tenant.member.token, {
      name: 'all-skipped.json',
      artifactType: TEST_REPORT_ARTIFACT_TYPE,
      contentType: 'application/json',
      bytes: Buffer.from(
        JSON.stringify({
          schema: TEST_REPORT_SCHEMA,
          schemaVersion: TEST_REPORT_SCHEMA_VERSION,
          patchHeadSha: HEAD_A,
          verificationRunId: verificationId,
          suite: 'critical',
          status: 'passed',
          tests: { total: 1, passed: 0, failed: 0, skipped: 1 },
          environment: { os: 'linux', runtime: 'node 22' },
        }),
      ),
    });
    const allSkipped = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: allSkippedReport.id,
      summary: 'Skipped everything',
    });
    expect(allSkipped.status).toBe(400);
    expect(allSkipped.body.error.details.issues.join('; ')).toContain('at least one passed');

    const skippedPassedReport = await reportArtifact({ verificationId, skippedTests: 1 });
    const skippedPassed = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: skippedPassedReport.id,
      summary: 'Skipped one',
    });
    expect(skippedPassed.status).toBe(400);
    expect(skippedPassed.body.error.details.issues.join('; ')).toContain('skipped');

    const foreignRunReport = await reportArtifact({ verificationId: randomUUID() });
    const foreignRun = await completeVerification(patchId, verificationId, {
      status: 'PASSED',
      reportArtifactId: foreignRunReport.id,
      summary: 'Report from another run',
    });
    expect(foreignRun.status).toBe(400);
    expect(foreignRun.body.error.details.issues.join('; ')).toContain('verificationRunId');

    const passingReport = await reportArtifact({ verificationId });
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
    const failedReport2 = await reportArtifact({
      status: 'failed',
      failedTests: 2,
      verificationId: failedVerificationId,
    });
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
    // The earlier approval was bound to HEAD_A and expired when the head moved
    // to HEAD_B, so merging HEAD_B without re-approval is an unauthorized merge.
    expect(mergedPatch.status).toBe('MERGED_UNAUTHORIZED');
    expect(mergedPatch.mergedAt).not.toBeNull();
    const mergedAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patchId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
      },
    });
    expect(mergedAudit?.metadata).toMatchObject({
      mergeCommitSha: 'e'.repeat(40),
      headSha: HEAD_B,
      reason: 'no approved merge authorization',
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

  it('fails closed on out-of-order webhook deliveries without reviving stale approvals (C2)', async () => {
    const defectCaseId = await confirmedCase();
    const patch = await createPatch(defectCaseId);
    const patchId = patch.body.id as string;
    await passedVerification(patchId, HEAD_A);
    const authorization = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({})
      .expect(201);
    const decisionId = authorization.body.decision.id as string;

    const postWebhook = (payload: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      return api(app)
        .post('/api/v1/integrations/github/webhook')
        .set('content-type', 'application/json')
        .set('x-github-event', 'pull_request')
        .set('x-github-delivery', `delivery-${randomUUID()}`)
        .set(
          'x-hub-signature-256',
          `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`,
        )
        .send(raw.toString('utf8'));
    };
    const prPayload = (
      action: string,
      headSha: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      action,
      number: 7,
      repository: { full_name: REPO },
      pull_request: {
        number: 7,
        state: 'open',
        merged: false,
        merge_commit_sha: null,
        head: { sha: headSha },
        base: { ref: 'main' },
        ...overrides,
      },
    });

    // Newer head arrives first and invalidates the HEAD_A approval.
    const newer = await postWebhook(prPayload('synchronize', HEAD_B));
    expect(newer.status).toBe(202);
    expect(newer.body).toMatchObject({ status: 'processed', patches: 1 });
    expect((await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } })).status).toBe(
      'EXPIRED',
    );

    // A delayed older synchronize event must not revive the stale approval and
    // must not produce a state where an unauthorized merge is ratified.
    const stale = await postWebhook(prPayload('synchronize', HEAD_A));
    expect(stale.status).toBe(202);
    expect((await prisma.decision.findUniqueOrThrow({ where: { id: decisionId } })).status).toBe(
      'EXPIRED',
    );
    expect(await prisma.decision.count({ where: { id: decisionId, status: 'APPROVED' } })).toBe(0);

    const merged = await postWebhook(
      prPayload('closed', HEAD_B, {
        state: 'closed',
        merged: true,
        merge_commit_sha: 'e'.repeat(40),
      }),
    );
    expect(merged.status).toBe(202);
    const finalPatch = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchId } });
    expect(finalPatch.status).not.toBe('MERGED');
    expect(['MERGED_UNAUTHORIZED', 'WITHDRAWN']).toContain(finalPatch.status);
  });

  it('invalidates approvals when the PR base branch changes, fails closed on GitHub errors and audits base changes', async () => {
    const defectCaseId = await confirmedCase();
    const patch = await createPatch(defectCaseId);
    const patchId = patch.body.id as string;
    await passedVerification(patchId);
    const request = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Ready' });
    expect(request.status).toBe(201);
    const decisionId = request.body.decision.id as string;
    await api(app)
      .post(`${projectPath()}/decisions/${decisionId}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    const firstSync = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(firstSync.body).toMatchObject({ applied: 'success', decisionStatus: 'APPROVED' });

    // GitHub API outage: fail closed, no new status published, approval kept for retry.
    prReadFailure = true;
    const postsBefore = githubRequests.filter((entry) => entry.method === 'POST').length;
    const failedSync = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(failedSync.status).toBe(502);
    expect(githubRequests.filter((entry) => entry.method === 'POST').length).toBe(postsBefore);
    const blockedAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: patchId, action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNC_BLOCKED },
    });
    expect(blockedAudit?.outcome).toBe('FAILURE');
    prReadFailure = false;

    // Head SHA unchanged, base branch changed -> approval invalidated, target branch not rewritten.
    pullRequest = {
      ...pullRequest!,
      base: { ref: 'release/next', sha: 'f'.repeat(40) },
    };
    const baseChangedSync = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(baseChangedSync.status).toBe(200);
    expect(baseChangedSync.body).toMatchObject({
      decisionStatus: 'EXPIRED',
      fresh: false,
      applied: 'failure',
    });
    const failureStatus = githubRequests
      .filter(
        (entry) => entry.method === 'POST' && entry.url === `/repos/${REPO}/statuses/${HEAD_A}`,
      )
      .at(-1);
    expect(failureStatus?.body?.state).toBe('failure');
    const patchAfter = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchId } });
    expect(patchAfter.targetBranch).toBe('main');
    expect(patchAfter.status).toBe('PROPOSED');
    const baseAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patchId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_BASE_BRANCH_CHANGED,
      },
    });
    expect(baseAudit?.metadata).toMatchObject({
      targetBranch: 'main',
      baseRef: 'release/next',
      source: 'github_sync',
    });

    // Changing the base back does not resurrect the expired approval or publish success.
    pullRequest = { ...pullRequest!, base: { ref: 'main', sha: 'f'.repeat(40) } };
    const successBefore = githubRequests.filter(
      (entry) => entry.method === 'POST' && entry.body?.state === 'success',
    ).length;
    const restored = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations/${decisionId}/sync`)
      .set(bearer(tenant.member.token))
      .send({});
    expect(restored.body.decisionStatus).toBe('EXPIRED');
    expect(restored.body.applied).toBe('none');
    expect(
      githubRequests.filter((entry) => entry.method === 'POST' && entry.body?.state === 'success')
        .length,
    ).toBe(successBefore);

    // Creating a fresh authorization against a changed base is rejected as stale.
    const freshVerification = await passedVerification(patchId);
    expect(freshVerification.verificationId).toBeTruthy();
    pullRequest = { ...pullRequest!, base: { ref: 'release/next', sha: 'f'.repeat(40) } };
    const staleCreate = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Should be stale' });
    expect(staleCreate.status).toBe(409);
    expect(staleCreate.body.error.details).toMatchObject({
      expectedBaseRef: 'main',
      currentBaseRef: 'release/next',
    });
    pullRequest = { ...pullRequest!, base: { ref: 'main', sha: 'f'.repeat(40) } };
  });

  it('separates authorized merges from unauthorized external merges in webhook handling', async () => {
    const postWebhook = (
      payload: Record<string, unknown>,
      options: { delivery?: string; event?: string } = {},
    ) => {
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      const signature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`;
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
        head: { sha: HEAD_A },
        base: { ref: 'main', sha: 'f'.repeat(40) },
        ...overrides,
      },
    });
    const mergedPayload = (overrides: Record<string, unknown> = {}) =>
      prPayload('closed', {
        state: 'closed',
        merged: true,
        merge_commit_sha: 'e'.repeat(40),
        ...overrides,
      });

    // 1. No approval at all -> MERGED_UNAUTHORIZED with security audit, never PATCH_MERGED.
    const defect1 = await confirmedCase();
    const patch1 = await createPatch(defect1);
    const patch1Id = patch1.body.id as string;
    const unauthorized = await postWebhook(mergedPayload());
    expect(unauthorized.status).toBe(202);
    const patch1After = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch1Id } });
    expect(patch1After.status).toBe('MERGED_UNAUTHORIZED');
    expect(patch1After.mergedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patch1Id, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED },
      }),
    ).toBe(0);
    const unauthAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patch1Id,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
      },
    });
    expect(unauthAudit?.outcome).toBe('FAILURE');
    expect(unauthAudit?.metadata).toMatchObject({
      reason: 'no approved merge authorization',
      mergeCommitSha: 'e'.repeat(40),
      headSha: HEAD_A,
    });
    const securityAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patch1Id,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.EXTERNAL_MERGE_DETECTED,
      },
    });
    expect(securityAudit?.outcome).toBe('FAILURE');

    // 2. Approved but head SHA mismatch (PR merged a newer commit) -> unauthorized.
    const defect2 = await confirmedCase();
    const patch2 = await createPatch(defect2);
    const patch2Id = patch2.body.id as string;
    await passedVerification(patch2Id);
    const request2 = await api(app)
      .post(`${patchesPath()}/${patch2Id}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${request2.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    // Head changes via synchronize webhook -> decision expired and patch head updated.
    const syncEvent = await postWebhook(prPayload('synchronize', { head: { sha: HEAD_B } }));
    expect(syncEvent.status).toBe(202);
    const expired = await prisma.decision.findUniqueOrThrow({
      where: { id: request2.body.decision.id },
    });
    expect(expired.status).toBe('EXPIRED');
    await postWebhook(mergedPayload({ head: { sha: HEAD_B } }));
    const patch2After = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch2Id } });
    expect(patch2After.status).toBe('MERGED_UNAUTHORIZED');
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patch2Id, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED },
      }),
    ).toBe(0);

    // 3. Approved but base branch mismatch -> unauthorized with base mismatch reason.
    const defect3 = await confirmedCase();
    const patch3 = await createPatch(defect3);
    const patch3Id = patch3.body.id as string;
    await passedVerification(patch3Id);
    const request3 = await api(app)
      .post(`${patchesPath()}/${patch3Id}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${request3.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    await postWebhook(mergedPayload({ base: { ref: 'release', sha: 'f'.repeat(40) } }));
    const patch3After = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch3Id } });
    expect(patch3After.status).toBe('MERGED_UNAUTHORIZED');
    const baseMismatchAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patch3Id,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
      },
    });
    expect(baseMismatchAudit?.metadata).toMatchObject({
      reason: 'snapshot target branch does not match the merge base branch',
    });

    // 4. Authorized merge: fresh approval + matching snapshot -> MERGED with link to decision.
    const defect4 = await confirmedCase();
    const patch4 = await createPatch(defect4);
    const patch4Id = patch4.body.id as string;
    await passedVerification(patch4Id);
    const request4 = await api(app)
      .post(`${patchesPath()}/${patch4Id}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${request4.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    const authorizedDelivery = `delivery-${randomUUID()}`;
    const authorizedMerge = await postWebhook(mergedPayload(), { delivery: authorizedDelivery });
    expect(authorizedMerge.status).toBe(202);
    const patch4After = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch4Id } });
    expect(patch4After.status).toBe('MERGED');
    const authorizedAudit = await prisma.auditEvent.findFirst({
      where: { resourceId: patch4Id, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED },
    });
    expect(authorizedAudit?.metadata).toMatchObject({
      mergeCommitSha: 'e'.repeat(40),
      headSha: HEAD_A,
      baseRef: 'main',
      approvedDecisionId: request4.body.decision.id,
      source: 'github_webhook',
    });
    expect(
      await prisma.auditEvent.count({
        where: {
          resourceId: patch4Id,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
        },
      }),
    ).toBe(0);

    // 5. Replay of the same delivery is a no-op; stale synchronize after close does not revert.
    const replay = await postWebhook(mergedPayload(), { delivery: authorizedDelivery });
    expect(replay.body).toMatchObject({ status: 'duplicate' });
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: patch4Id, action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED },
      }),
    ).toBe(1);
    const lateSync = await postWebhook(prPayload('synchronize', { head: { sha: HEAD_B } }));
    expect(lateSync.status).toBe(202);
    expect(lateSync.body).toMatchObject({ status: 'processed', patches: 0 });
    const stillMerged = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch4Id } });
    expect(stillMerged.status).toBe('MERGED');
    expect(stillMerged.headSha).toBe(HEAD_A);

    // 6. Expired approval at merge time -> unauthorized.
    const defect5 = await confirmedCase();
    const patch5 = await createPatch(defect5);
    const patch5Id = patch5.body.id as string;
    await passedVerification(patch5Id);
    const request5 = await api(app)
      .post(`${patchesPath()}/${patch5Id}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${request5.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    await prisma.decision.update({
      where: { id: request5.body.decision.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await postWebhook(mergedPayload());
    const patch5After = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patch5Id } });
    expect(patch5After.status).toBe('MERGED_UNAUTHORIZED');
    const expiredAudit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patch5Id,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
      },
    });
    expect(expiredAudit?.metadata).toMatchObject({
      reason: 'authorization expired before the merge',
    });

    // 7. Multiple candidate patches on one PR: the merged commit's patch is kept,
    //    stale candidates are withdrawn by the external merge.
    const defect6 = await confirmedCase();
    const patchA = await createPatch(defect6, { headSha: HEAD_A });
    const patchAId = patchA.body.id as string;
    await passedVerification(patchAId);
    const requestA = await api(app)
      .post(`${patchesPath()}/${patchAId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({});
    await api(app)
      .post(`${projectPath()}/decisions/${requestA.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({})
      .expect(200);
    const patchB = await createPatch(defect6, { headSha: HEAD_B });
    const patchBId = patchB.body.id as string;
    const multiMerge = await postWebhook(mergedPayload({ head: { sha: HEAD_B } }));
    expect(multiMerge.status).toBe(202);
    const patchAAfter = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchAId } });
    const patchBAfter = await prisma.patchProposal.findUniqueOrThrow({ where: { id: patchBId } });
    expect(patchAAfter.status).toBe('WITHDRAWN');
    expect(patchBAfter.status).toBe('MERGED_UNAUTHORIZED');
  });

  it('enforces merge approval dual permission, patch-author exclusion and snapshot freshness', async () => {
    const policy = app.get(PolicyService);

    // (a) A patch author cannot approve a merge authorization for their own patch,
    // even with ack.decision.decide and relayforge.engineering.merge.approve.
    const defectA = await confirmedCase();
    const patchA = await createPatch(defectA, { token: tenant.admin.token });
    const patchAId = patchA.body.id as string;
    await passedVerification(patchAId);
    const requestA = await api(app)
      .post(`${patchesPath()}/${patchAId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Author-authored patch' });
    expect(requestA.status).toBe(201);
    const authorApprove = await api(app)
      .post(`${projectPath()}/decisions/${requestA.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .set('x-request-id', 'merge-author-probe')
      .send({});
    expect(authorApprove.status).toBe(403);
    const authorDenied = await prisma.auditEvent.findFirst({
      where: { requestId: 'merge-author-probe', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(authorDenied?.metadata).toMatchObject({
      permission: 'relayforge.engineering.merge.approve',
      reason: 'PATCH_AUTHOR_APPROVAL_FORBIDDEN',
    });
    expect(
      (await prisma.decision.findUniqueOrThrow({ where: { id: requestA.body.decision.id } }))
        .status,
    ).toBe('PENDING');

    // (b) Without the domain merge.approve grant, ack.decision.decide alone is insufficient.
    const defectB = await confirmedCase();
    const patchB = await createPatch(defectB);
    const patchBId = patchB.body.id as string;
    await passedVerification(patchBId);
    const requestB = await api(app)
      .post(`${patchesPath()}/${patchBId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Permission probe' });
    expect(requestB.status).toBe(201);
    await prisma.rolePermission.delete({
      where: {
        roleKey_permissionKey: {
          roleKey: 'PROJECT_ADMIN',
          permissionKey: 'relayforge.engineering.merge.approve',
        },
      },
    });
    policy.invalidateRoleCache();
    try {
      const noDomainPermission = await api(app)
        .post(`${projectPath()}/decisions/${requestB.body.decision.id}/approve`)
        .set(bearer(tenant.admin.token))
        .set('x-request-id', 'merge-perm-probe')
        .send({});
      expect(noDomainPermission.status).toBe(403);
      const permDenied = await prisma.auditEvent.findFirst({
        where: { requestId: 'merge-perm-probe', action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect(permDenied?.metadata).toMatchObject({
        permission: 'relayforge.engineering.merge.approve',
        reason: 'ROLE_PERMISSION_MISSING',
      });
    } finally {
      await prisma.rolePermission.create({
        data: {
          roleKey: 'PROJECT_ADMIN',
          permissionKey: 'relayforge.engineering.merge.approve',
        },
      });
      policy.invalidateRoleCache();
    }

    // (c) Snapshot becomes stale before approval (a newer FAILED verification):
    // approval is refused, the pending decision expires and must be re-requested.
    const defectC = await confirmedCase();
    const patchC = await createPatch(defectC);
    const patchCId = patchC.body.id as string;
    await passedVerification(patchCId);
    const requestC = await api(app)
      .post(`${patchesPath()}/${patchCId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Freshness probe' });
    expect(requestC.status).toBe(201);
    const freshRun = await startVerification(patchCId);
    const failedReport = await reportArtifact({
      status: 'failed',
      failedTests: 1,
      verificationId: freshRun,
    });
    const failedComplete = await completeVerification(patchCId, freshRun, {
      status: 'FAILED',
      reportArtifactId: failedReport.id,
      summary: 'Regression found',
    });
    expect(failedComplete.status).toBe(200);
    const staleApprove = await api(app)
      .post(`${projectPath()}/decisions/${requestC.body.decision.id}/approve`)
      .set(bearer(tenant.admin.token))
      .send({});
    expect(staleApprove.status).toBe(409);
    const expiredDecision = await prisma.decision.findUniqueOrThrow({
      where: { id: requestC.body.decision.id },
    });
    expect(expiredDecision.status).toBe('EXPIRED');
    const invalidated = await prisma.auditEvent.findFirst({
      where: {
        resourceId: patchCId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
      },
    });
    expect(invalidated?.metadata).toMatchObject({
      reason: 'snapshot_changed_before_approval',
    });
  });

  it('evaluates the merge approval policy under the patch row lock (RF-017 #1)', async () => {
    const defect = await confirmedCase();
    const patch = await createPatch(defect);
    const patchId = patch.body.id as string;
    await passedVerification(patchId);
    const request = await api(app)
      .post(`${patchesPath()}/${patchId}/merge-authorizations`)
      .set(bearer(tenant.member.token))
      .send({ reason: 'Row lock probe' });
    expect(request.status).toBe(201);

    const mergeAuthorization = app.get(MergeAuthorizationService);
    const original = mergeAuthorization.computeCurrentSnapshot.bind(mergeAuthorization);
    let releaseGate: (() => void) | undefined;
    let markEntered: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const spy = vi
      .spyOn(mergeAuthorization, 'computeCurrentSnapshot')
      .mockImplementation(async (patchRow, client) => {
        markEntered?.();
        await gate;
        return original(patchRow, client);
      });

    try {
      // Start the request immediately: supertest only issues it when then() is called.
      const approvalPromise = new Promise<Response>((resolve, reject) => {
        void api(app)
          .post(`${projectPath()}/decisions/${request.body.decision.id}/approve`)
          .set(bearer(tenant.admin.token))
          .send({})
          .then(resolve, reject);
      });
      await entered;
      // Approval is inside the domain policy transaction: the patch row is
      // locked, so another connection cannot acquire it concurrently.
      let lockBlocked = false;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "patch_proposals" WHERE "id" = ${patchId}::uuid FOR UPDATE NOWAIT`;
        });
      } catch {
        lockBlocked = true;
      }
      expect(lockBlocked).toBe(true);
      releaseGate?.();
      const approval = await approvalPromise;
      expect(approval.status).toBe(200);
      expect(approval.body.status).toBe('APPROVED');
    } finally {
      releaseGate?.();
      spy.mockRestore();
    }
  });

  it('verifies trusted-runner attestations and enforces the attestation policy', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const previousRunners = process.env.VERIFICATION_TRUSTED_RUNNERS;
    const previousRequired = process.env.VERIFICATION_REQUIRE_ATTESTATION;
    process.env.VERIFICATION_TRUSTED_RUNNERS = JSON.stringify({ 'ci-runner': publicKeyBase64 });
    delete process.env.VERIFICATION_REQUIRE_ATTESTATION;
    const attestationFor = (input: {
      verificationId: string;
      reportSha256: string;
      issuer?: string;
      overrides?: Record<string, unknown>;
    }) => {
      const statement = {
        schema: RUNNER_ATTESTATION_SCHEMA,
        version: RUNNER_ATTESTATION_VERSION,
        issuer: input.issuer ?? 'ci-runner',
        repository: REPO,
        workflow: '.github/workflows/verify.yml',
        runId: 'gh-run-42',
        headSha: HEAD_A,
        verificationRunId: input.verificationId,
        reportSha256: input.reportSha256,
        issuedAt: new Date().toISOString(),
        ...(input.overrides ?? {}),
      };
      const signature = sign(
        null,
        Buffer.from(stableCanonicalJson(statement), 'utf8'),
        privateKey as KeyObject,
      ).toString('base64');
      return { ...statement, signature };
    };
    try {
      const defect = await confirmedCase();
      const patch = await createPatch(defect);
      const patchId = patch.body.id as string;
      const verificationId = await startVerification(patchId);
      const report = await reportArtifact({ verificationId });
      const good = attestationFor({ verificationId, reportSha256: report.sha256 });

      const badSignature = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Tampered signature',
        attestation: { ...good, signature: Buffer.alloc(64, 1).toString('base64') },
      });
      expect(badSignature.status).toBe(400);
      expect(badSignature.body.error.details.issues.join('; ')).toContain('signature');

      const untrustedIssuer = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Rogue issuer',
        attestation: attestationFor({
          verificationId,
          reportSha256: report.sha256,
          issuer: 'rogue-runner',
        }),
      });
      expect(untrustedIssuer.status).toBe(400);
      expect(untrustedIssuer.body.error.details.issues.join('; ')).toContain(
        'not a trusted runner',
      );

      const wrongReport = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Wrong report digest',
        attestation: attestationFor({ verificationId, reportSha256: 'f'.repeat(64) }),
      });
      expect(wrongReport.status).toBe(400);
      expect(wrongReport.body.error.details.issues.join('; ')).toContain('reportSha256');

      const wrongRun = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Wrong run id',
        attestation: attestationFor({ verificationId: randomUUID(), reportSha256: report.sha256 }),
      });
      expect(wrongRun.status).toBe(400);
      expect(wrongRun.body.error.details.issues.join('; ')).toContain('verificationRunId');

      const stale = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Stale attestation',
        attestation: attestationFor({
          verificationId,
          reportSha256: report.sha256,
          overrides: { issuedAt: new Date(Date.now() - 2 * 86400 * 1000).toISOString() },
        }),
      });
      expect(stale.status).toBe(400);
      expect(stale.body.error.details.issues.join('; ')).toContain('older than');
      expect(
        await prisma.auditEvent.count({
          where: {
            resourceId: verificationId,
            action: ENGINEERING_PATCH_AUDIT_ACTIONS.VERIFICATION_ATTESTATION_REJECTED,
            outcome: 'FAILURE',
          },
        }),
      ).toBe(5);

      const completed = await completeVerification(patchId, verificationId, {
        status: 'PASSED',
        reportArtifactId: report.id,
        summary: 'Attested green',
        attestation: good,
      });
      expect(completed.status).toBe(200);
      expect(completed.body.attestation).toMatchObject({
        issuer: 'ci-runner',
        workflow: '.github/workflows/verify.yml',
        runId: 'gh-run-42',
        headSha: HEAD_A,
        reportSha256: report.sha256,
      });
      expect(completed.body.attestation.verifiedAt).toEqual(expect.any(String));
      const storedRun = await prisma.verificationRun.findUniqueOrThrow({
        where: { id: verificationId },
      });
      expect(storedRun.attestationIssuer).toBe('ci-runner');
      expect(storedRun.attestationVerifiedAt).not.toBeNull();
      const completedAudit = await prisma.auditEvent.findFirst({
        where: {
          resourceId: verificationId,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.VERIFICATION_COMPLETED,
        },
      });
      expect(completedAudit?.metadata).toMatchObject({
        attestationVerified: true,
        attestationIssuer: 'ci-runner',
        attestationRunId: 'gh-run-42',
      });

      // Policy: require attestation for PASSED/FAILED results.
      process.env.VERIFICATION_REQUIRE_ATTESTATION = 'true';
      const defect2 = await confirmedCase();
      const patch2 = await createPatch(defect2);
      const patch2Id = patch2.body.id as string;
      const run2 = await startVerification(patch2Id);
      const report2 = await reportArtifact({ verificationId: run2 });
      const missing = await completeVerification(patch2Id, run2, {
        status: 'PASSED',
        reportArtifactId: report2.id,
        summary: 'No attestation under required policy',
      });
      expect(missing.status).toBe(400);
      expect(missing.body.error.message).toContain('attestation is required');
      const attested2 = await completeVerification(patch2Id, run2, {
        status: 'PASSED',
        reportArtifactId: report2.id,
        summary: 'Attested under required policy',
        attestation: attestationFor({ verificationId: run2, reportSha256: report2.sha256 }),
      });
      expect(attested2.status).toBe(200);
      const mergeRequest = await api(app)
        .post(`${patchesPath()}/${patch2Id}/merge-authorizations`)
        .set(bearer(tenant.member.token))
        .send({ reason: 'Attested verification' });
      expect(mergeRequest.status).toBe(201);

      // An unattested PASSED run recorded before the policy cannot authorize a merge.
      delete process.env.VERIFICATION_REQUIRE_ATTESTATION;
      const defect3 = await confirmedCase();
      const patch3 = await createPatch(defect3);
      const patch3Id = patch3.body.id as string;
      await passedVerification(patch3Id);
      process.env.VERIFICATION_REQUIRE_ATTESTATION = 'true';
      const blocked = await api(app)
        .post(`${patchesPath()}/${patch3Id}/merge-authorizations`)
        .set(bearer(tenant.member.token))
        .send({ reason: 'Unattested run' });
      expect(blocked.status).toBe(409);
    } finally {
      if (previousRunners === undefined) delete process.env.VERIFICATION_TRUSTED_RUNNERS;
      else process.env.VERIFICATION_TRUSTED_RUNNERS = previousRunners;
      if (previousRequired === undefined) delete process.env.VERIFICATION_REQUIRE_ATTESTATION;
      else process.env.VERIFICATION_REQUIRE_ATTESTATION = previousRequired;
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
