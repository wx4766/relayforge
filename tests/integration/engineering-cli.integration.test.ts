import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

const execFileAsync = promisify(execFile);
const CLI = path.resolve('examples/connector-cli/relayforge-agent.mjs');
const HEAD = 'a'.repeat(40);
const REPO = 'wx4766/relayforge';

interface CliAgent {
  credentialId: string;
  secret: string;
  principalId: string;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe.skipIf(!testDatabaseUrl)(
  'P1/RF-011 Engineering CLI end-to-end (two independent agents)',
  () => {
    let app: INestApplication;
    let prisma: TestDatabase;
    let tenant: TenantFixture;
    let storage: InMemoryObjectStorage;
    let server: Server;
    let baseUrl: string;
    let verifier: CliAgent;
    let workDir: string;
    let previousOrigin: string | undefined;

    beforeAll(async () => {
      server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const pathname = (req.url ?? '').split('?')[0] ?? '';
          const prefix = '/relayforge-artifacts/';
          if (req.method === 'PUT' && pathname.startsWith(prefix)) {
            const key = pathname.slice(prefix.length);
            storage.putObject(
              key,
              Buffer.concat(chunks),
              typeof req.headers['content-type'] === 'string'
                ? req.headers['content-type']
                : undefined,
            );
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{}');
            return;
          }
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Not Found' }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const bridgePort = (server.address() as AddressInfo).port;
      previousOrigin = process.env.RELAYFORGE_IN_MEMORY_STORAGE_ORIGIN;
      process.env.RELAYFORGE_IN_MEMORY_STORAGE_ORIGIN = `http://127.0.0.1:${bridgePort}`;
      app = await createTestApp();
      storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
      prisma = createTestPrisma();
      await resetDatabase(prisma);
      tenant = await seedTenantFixture(app, prisma, 'a');
      await app.listen(0, '127.0.0.1');
      const port = (app.getHttpServer().address() as AddressInfo).port;
      baseUrl = `http://127.0.0.1:${port}/api/v1`;
      workDir = await mkdtemp(path.join(tmpdir(), 'rf-cli-'));

      // Second independent agent: the verifier. Different principal, different credentials.
      const created = await api(app)
        .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
        .set(bearer(tenant.admin.token))
        .send({ kind: 'AGENT', displayName: 'Verifier Agent', agentName: 'agent-verifier' })
        .expect(201);
      const principalId = created.body.principal.id as string;
      await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/members`)
        .set(bearer(tenant.admin.token))
        .send({ principalId, roleKey: 'PROJECT_MEMBER' })
        .expect(201);
      verifier = {
        credentialId: created.body.credential.credentialId as string,
        secret: created.body.credential.secret as string,
        principalId,
      };
    });

    afterAll(async () => {
      if (previousOrigin === undefined) delete process.env.RELAYFORGE_IN_MEMORY_STORAGE_ORIGIN;
      else process.env.RELAYFORGE_IN_MEMORY_STORAGE_ORIGIN = previousOrigin;
      await rm(workDir, { recursive: true, force: true });
      await app.close();
      await prisma.$disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    function cliEnv(actor: CliAgent): NodeJS.ProcessEnv {
      return {
        ...process.env,
        RELAYFORGE_BASE_URL: baseUrl,
        RELAYFORGE_CREDENTIAL_ID: actor.credentialId,
        RELAYFORGE_AGENT_SECRET: actor.secret,
      };
    }

    async function runCli<T>(actor: CliAgent, args: string[]): Promise<T> {
      const { stdout } = await execFileAsync(process.execPath, [CLI, ...args], {
        timeout: 30_000,
        env: cliEnv(actor),
      });
      return JSON.parse(stdout) as T;
    }

    async function runCliFailure(actor: CliAgent, args: string[]): Promise<string> {
      try {
        await execFileAsync(process.execPath, [CLI, ...args], {
          timeout: 30_000,
          env: cliEnv(actor),
        });
      } catch (error) {
        const failure = error as { stderr?: string; stdout?: string };
        return `${failure.stderr ?? ''}${failure.stdout ?? ''}`;
      }
      throw new Error('Expected CLI command to fail');
    }

    async function confirmedDefect(): Promise<string> {
      const created = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/defect-cases`)
        .set(bearer(tenant.admin.token))
        .send({ title: 'CLI checkout crash', severity: 'HIGH' })
        .expect(201);
      const caseId = created.body.id as string;
      for (const status of ['EVIDENCE_COLLECTION', 'INVESTIGATING']) {
        await api(app)
          .post(`/api/v1/projects/${tenant.projectId}/defect-cases/${caseId}/status`)
          .set(bearer(tenant.admin.token))
          .send({ status })
          .expect(200);
      }
      const bytes = Buffer.from('stack trace evidence from CLI flow', 'utf8');
      const artifact = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/artifacts`)
        .set(bearer(tenant.admin.token))
        .send({
          name: 'cli-stack.log',
          contentType: 'text/plain',
          sizeBytes: bytes.length,
          sha256: sha256(bytes),
        })
        .expect(201);
      const artifactId = artifact.body.artifact.id as string;
      storage.putObject(
        ArtifactsService.stagingKeyFor(tenant.projectId, artifactId),
        bytes,
        'text/plain',
      );
      await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/artifacts/${artifactId}/finalize`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/defect-cases/${caseId}/evidence`)
        .set(bearer(tenant.admin.token))
        .send({ artifactIds: [artifactId] })
        .expect(200);
      await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/defect-cases/${caseId}/classify`)
        .set(bearer(tenant.admin.token))
        .send({
          verdict: 'CONFIRMED',
          rationale: 'Reproduced with stack trace',
          rootCauseAnalysis: 'Null guard missing',
          evidenceArtifactIds: [artifactId],
        })
        .expect(200);
      return caseId;
    }

    it('drives defect fix, independent verification, merge request and work execution via CLI', async () => {
      const developer: CliAgent = {
        credentialId: tenant.agent.credentialId,
        secret: tenant.agent.secret,
        principalId: tenant.agent.principalId,
      };
      const defectId = await confirmedDefect();
      const patchBytes = Buffer.from('diff --git a/checkout.ts b/checkout.ts\n+guard();\n', 'utf8');
      const patchFile = path.join(workDir, 'fix.patch');
      await writeFile(patchFile, patchBytes);

      const patch = await runCli<{
        id: string;
        status: string;
        patchArtifactSha256: string;
        patchArtifactId: string;
      }>(developer, [
        'patch',
        'create',
        '--project',
        tenant.projectId,
        '--defect',
        defectId,
        '--patch-file',
        patchFile,
        '--repo',
        REPO,
        '--pr',
        '7',
        '--branch',
        'main',
        '--base',
        'd'.repeat(40),
        '--head',
        HEAD,
        '--summary',
        'Restore null guard in checkout',
        '--risk-notes',
        'Low risk',
      ]);
      expect(patch.status).toBe('PROPOSED');
      expect(patch.patchArtifactSha256).toBe(sha256(patchBytes));
      const patchId = patch.id;

      const patchDetail = await runCli<{ id: string; verifications: unknown[] }>(verifier, [
        'patch',
        'get',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
      ]);
      expect(patchDetail.id).toBe(patchId);

      // Verifier starts the run; the author cannot complete the verifier's run.
      const run = await runCli<{ id: string; status: string }>(verifier, [
        'verification',
        'start',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
        '--note',
        'Run regression suite',
      ]);
      expect(run.status).toBe('PENDING');
      const report = {
        schema: 'relayforge.engineering.test-report',
        schemaVersion: '1.1',
        patchHeadSha: HEAD,
        verificationRunId: run.id,
        suite: 'cli-e2e',
        status: 'passed',
        tests: { total: 5, passed: 5, failed: 0, skipped: 0 },
        environment: { os: 'linux', runtime: 'node 22' },
      };
      const reportFile = path.join(workDir, 'report.json');
      await writeFile(reportFile, JSON.stringify(report));
      const authorAttempt = await runCliFailure(developer, [
        'verification',
        'submit',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
        '--verification',
        run.id,
        '--report',
        reportFile,
        '--status',
        'PASSED',
        '--summary',
        'Author tries to verify own patch',
      ]);
      expect(authorAttempt).toMatch(/403|author/i);
      const completed = await runCli<{
        id: string;
        status: string;
        headSha: string;
        reportArtifactId: string;
        reportSha256: string;
      }>(verifier, [
        'verification',
        'submit',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
        '--verification',
        run.id,
        '--report',
        reportFile,
        '--status',
        'PASSED',
        '--summary',
        'All 5 regression tests passed',
        '--environment',
        '{"runner":"verifier-agent"}',
      ]);
      expect(completed).toMatchObject({
        id: run.id,
        status: 'PASSED',
        headSha: HEAD,
        reportSha256: sha256(Buffer.from(JSON.stringify(report), 'utf8')),
      });
      expect(completed.reportArtifactId).toBeTruthy();

      const authorization = await runCli<{
        decision: { id: string; status: string };
        snapshotHash: string;
      }>(verifier, [
        'merge',
        'request',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
        '--reason',
        'Independently verified',
      ]);
      expect(authorization.decision.status).toBe('PENDING');
      expect(authorization.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
      const approved = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/decisions/${authorization.decision.id}/approve`)
        .set(bearer(tenant.admin.token))
        .send({ note: 'Reviewed verification' });
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe('APPROVED');
      const synced = await runCli<{
        decisionStatus: string;
        applied: string;
        github: { enabled: boolean };
      }>(verifier, [
        'merge',
        'sync',
        '--project',
        tenant.projectId,
        '--patch',
        patchId,
        '--decision',
        authorization.decision.id,
      ]);
      expect(synced.decisionStatus).toBe('APPROVED');
      expect(synced.github.enabled).toBe(false);

      // Work execution lifecycle through CLI (idempotent work commands use random keys).
      const item = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/work-items`)
        .set(bearer(tenant.admin.token))
        .send({ title: 'CLI work item' })
        .expect(201);
      const execution = await runCli<{
        id: string;
        status: string;
        lease: { fencingToken: number };
      }>(developer, [
        'work',
        'start',
        '--project',
        tenant.projectId,
        '--work-item',
        item.body.id as string,
        '--ttl',
        '300',
      ]);
      expect(execution.status).toBe('RUNNING');
      const renewed = await runCli<{ lease: { fencingToken: number } }>(developer, [
        'work',
        'renew',
        '--project',
        tenant.projectId,
        '--execution',
        execution.id,
        '--token',
        String(execution.lease.fencingToken),
        '--ttl',
        '300',
      ]);
      expect(renewed.lease.fencingToken).toBe(execution.lease.fencingToken);
      const finished = await runCli<{ status: string }>(developer, [
        'work',
        'complete',
        '--project',
        tenant.projectId,
        '--execution',
        execution.id,
        '--token',
        String(execution.lease.fencingToken),
        '--result',
        '{"ok":true}',
      ]);
      expect(finished.status).toBe('SUCCEEDED');
    });
  },
);
