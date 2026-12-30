import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

const backendRoot = path.resolve(__dirname, '../../applications/relayforge-engineering/backend');
const tscBin = path.join(backendRoot, 'node_modules/.bin/tsc');
const workerEntry = path.join(backendRoot, 'dist/worker.js');

interface WorkerHandle {
  child: ChildProcess;
  output: () => string;
  waitForStart: (timeoutMs?: number) => Promise<void>;
  stop: (timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

async function waitFor<T>(
  label: string,
  check: () => Promise<T | false | null | undefined>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function spawnWorker(workerId: string): WorkerHandle {
  let output = '';
  const child = spawn(process.execPath, [workerEntry], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
      TEST_DATABASE_URL: testDatabaseUrl,
      AUTH_JWT_SECRET: 'relayforge-test-only-jwt-secret-0123456789abcdef',
      WORKER_POLL_INTERVAL_MS: '100',
      WORKER_ID: workerId,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  return {
    child,
    output: () => output,
    async waitForStart(timeoutMs = 20_000): Promise<void> {
      await waitFor(
        `worker ${workerId} startup (output: ${output.slice(-500)})`,
        async () => {
          if (output.includes('Delivery worker started')) return true;
          if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(
              `worker ${workerId} exited before startup (code=${child.exitCode}, signal=${child.signalCode}): ${output}`,
            );
          }
          return false;
        },
        timeoutMs,
      );
    },
    async stop(
      timeoutMs = 10_000,
    ): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
      const result = await Promise.race([
        exited,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      if (result === null) {
        child.kill('SIGKILL');
        throw new Error(`worker ${workerId} did not exit after SIGTERM: ${output}`);
      }
      return result;
    },
  };
}

/**
 * Process-level worker tests (test-hardening). Unlike delivery.integration tests
 * that call `DeliveryService.runOnce` in-process, these boot the real
 * `src/worker.ts` entrypoint in child processes to verify wiring, polling loop,
 * graceful shutdown and multi-worker lease contention against PostgreSQL.
 */
describe.skipIf(!testDatabaseUrl)('Worker processes (outbox dispatcher)', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  const workers: WorkerHandle[] = [];

  beforeAll(async () => {
    // Boot the real compiled entrypoint (docs/decisions/ADR-0001: Nest DI needs
    // tsc's emitDecoratorMetadata; tsx/esbuild cannot resolve provider tokens).
    // tsc + Nest bootstrap can exceed the default 10s hook timeout under heavy
    // parallel test load, so allow a generous startup window here.
    execFileSync(tscBin, ['-p', 'tsconfig.json'], { cwd: backendRoot, stdio: 'pipe' });
    app = await createTestApp();
    prisma = createTestPrisma();
  }, 60_000);

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterEach(async () => {
    while (workers.length > 0) {
      const worker = workers.pop();
      if (worker && worker.child.exitCode === null && worker.child.signalCode === null) {
        worker.child.kill('SIGKILL');
        await new Promise<void>((resolve) => {
          worker.child.once('exit', () => resolve());
          setTimeout(resolve, 2000);
        });
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  function startWorker(workerId: string): WorkerHandle {
    const worker = spawnWorker(workerId);
    workers.push(worker);
    return worker;
  }

  it('drains the outbox and deliveries in a real process, then stops gracefully on SIGTERM', async () => {
    const worker = startWorker('proc-worker-1');
    await worker.waitForStart();

    await waitFor('all outbox events done and deliveries delivered', async () => {
      const [pendingOutbox, pendingDeliveries, delivered] = await Promise.all([
        prisma.outboxEvent.count({ where: { status: { not: 'DONE' } } }),
        prisma.delivery.count({ where: { status: { not: 'DELIVERED' } } }),
        prisma.delivery.count({ where: { status: 'DELIVERED' } }),
      ]);
      return pendingOutbox === 0 && pendingDeliveries === 0 && delivered > 0;
    });

    const [deliveryCount, inboxCount] = await Promise.all([
      prisma.delivery.count(),
      prisma.inboxEntry.count(),
    ]);
    expect(deliveryCount).toBeGreaterThan(0);
    expect(inboxCount).toBe(deliveryCount);
    const processed = await prisma.outboxEvent.count({
      where: { status: 'DONE', processedAt: { not: null } },
    });
    expect(processed).toBe(await prisma.outboxEvent.count());

    const exit = await worker.stop();
    expect(exit.code).toBe(0);
    expect(worker.output()).toContain('Delivery worker stopped');
  }, 45_000);

  it('two worker processes drain one queue concurrently without duplicate deliveries', async () => {
    const room = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Worker race room',
        memberPrincipalIds: [tenant.member.principalId, tenant.viewer.principalId],
      })
      .expect(201);
    const roomId = room.body.id as string;

    const first = startWorker('proc-worker-a');
    const second = startWorker('proc-worker-b');
    await Promise.all([first.waitForStart(), second.waitForStart()]);

    // Fan out more work while both workers are polling the same queue.
    const sends = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        api(app)
          .post(`/api/v1/projects/${tenant.projectId}/conversations/${roomId}/messages`)
          .set(bearer(tenant.admin.token))
          .send({ intent: 'NOTIFY', payload: { text: `Race message ${index}` } }),
      ),
    );
    for (const response of sends) expect(response.status).toBe(201);

    await waitFor('both workers drained the queue', async () => {
      const [pendingOutbox, pendingDeliveries, inFlight] = await Promise.all([
        prisma.outboxEvent.count({ where: { status: { not: 'DONE' } } }),
        prisma.delivery.count({ where: { status: { not: 'DELIVERED' } } }),
        prisma.delivery.count({ where: { status: { in: ['PENDING', 'DISPATCHING', 'RETRY'] } } }),
      ]);
      return pendingOutbox === 0 && pendingDeliveries === 0 && inFlight === 0;
    });

    const [deliveryCount, inboxCount, retried, duplicatePairs] = await Promise.all([
      prisma.delivery.count(),
      prisma.inboxEntry.count(),
      prisma.delivery.count({ where: { attemptCount: { gt: 1 } } }),
      prisma.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM (
          SELECT message_id, recipient_principal_id, COUNT(*) AS n
          FROM inbox_entries
          GROUP BY message_id, recipient_principal_id
          HAVING COUNT(*) > 1
        ) duplicates`,
    ]);
    // Fixture messages (2) + 12 race messages × 2 recipients = 26 deliveries;
    // each recipient gets exactly one inbox row and no delivery is retried.
    expect(deliveryCount).toBeGreaterThanOrEqual(24);
    expect(inboxCount).toBe(deliveryCount);
    expect(retried).toBe(0);
    expect(duplicatePairs[0]?.count).toBe(0);
    const stuck = await prisma.delivery.count({
      where: { OR: [{ lockedBy: { not: null } }, { lockedAt: { not: null } }] },
    });
    expect(stuck).toBe(0);

    const [exitA, exitB] = await Promise.all([first.stop(), second.stop()]);
    expect(exitA.code).toBe(0);
    expect(exitB.code).toBe(0);
  }, 60_000);
});
