import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loginHuman, TEST_PASSWORD } from '../support/http';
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
const mainEntry = path.join(backendRoot, 'dist/main.js');

interface BackendHandle {
  child: ChildProcess;
  baseUrl: string;
  output: () => string;
  stop: (
    signal?: NodeJS.Signals,
  ) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

async function waitFor<T>(
  label: string,
  check: () => Promise<T | false | null>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function spawnBackend(port: number): Promise<BackendHandle> {
  let output = '';
  const child = spawn(process.execPath, [mainEntry], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: testDatabaseUrl,
      PORT: String(port),
      AUTH_JWT_SECRET: 'relayforge-test-only-jwt-secret-0123456789abcdef',
      ARTIFACT_STORAGE_DRIVER: 'memory',
      OTEL_ENABLED: 'false',
      FRONTEND_DIST_DIR: '',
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
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  await waitFor(`backend health on ${baseUrl} (output: ${output.slice(-800)})`, async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`backend exited early: ${output.slice(-1500)}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.status === 200) return true;
      return false;
    } catch {
      return false;
    }
  });
  return {
    child,
    baseUrl,
    output: () => output,
    async stop(signal: NodeJS.Signals = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      return Promise.race([
        exited,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`backend did not exit after ${signal}: ${output}`)),
            10_000,
          ),
        ),
      ]);
    },
  };
}

describe.skipIf(!testDatabaseUrl)('Reliability: backend process crash and restart', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  const children: BackendHandle[] = [];

  beforeAll(async () => {
    // Boot the real compiled entrypoint (Nest DI needs tsc's decorator metadata).
    execFileSync(tscBin, ['-p', 'tsconfig.json'], { cwd: backendRoot, stdio: 'pipe' });
    app = await createTestApp();
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    for (const handle of children) {
      if (handle.child.exitCode === null && handle.child.signalCode === null) {
        handle.child.kill('SIGKILL');
      }
    }
    await app.close();
    await prisma.$disconnect();
  });

  it('keeps committed state consistent across SIGKILL and serves writes after restart', async () => {
    const adminEmail = tenant.admin.email;
    const first = await spawnBackend(await freePort());
    children.push(first);
    const live = await fetch(`${first.baseUrl}/health/live`).then((r) => r.json());
    expect(live).toMatchObject({ status: 'ok' });
    const login = await fetch(`${first.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: TEST_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const { accessToken } = (await login.json()) as { accessToken: string };
    const createdBefore = await fetch(`${first.baseUrl}/projects/${tenant.projectId}/work-items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ title: 'Persisted before SIGKILL', priority: 'HIGH' }),
    });
    expect(createdBefore.status).toBe(201);
    const itemBefore = (await createdBefore.json()) as { id: string; title: string };
    const workerHealthBefore = await fetch(`${first.baseUrl}/health/worker`).then((r) => r.json());
    expect(workerHealthBefore.status).toBe('ok');

    // Hard crash: no graceful shutdown hooks run.
    const killed = await first.stop('SIGKILL');
    expect(killed.signal).toBe('SIGKILL');

    const second = await spawnBackend(await freePort());
    children.push(second);
    // The JWT from before the crash is still valid (stateless verification) and the
    // committed row is readable after restart.
    const readBack = await fetch(
      `${second.baseUrl}/projects/${tenant.projectId}/work-items/${itemBefore.id}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(readBack.status).toBe(200);
    expect(await readBack.json()).toMatchObject({ id: itemBefore.id, title: itemBefore.title });

    const loginAfter = await fetch(`${second.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: TEST_PASSWORD }),
    });
    expect(loginAfter.status).toBe(200);
    const { accessToken: tokenAfter } = (await loginAfter.json()) as { accessToken: string };
    const createdAfter = await fetch(`${second.baseUrl}/projects/${tenant.projectId}/work-items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenAfter}` },
      body: JSON.stringify({ title: 'Written after restart' }),
    });
    expect(createdAfter.status).toBe(201);
    const list = await fetch(`${second.baseUrl}/projects/${tenant.projectId}/work-items`, {
      headers: { authorization: `Bearer ${tokenAfter}` },
    }).then((r) => r.json());
    expect((list as { id: string }[]).map((item) => item.id)).toEqual(
      expect.arrayContaining([itemBefore.id]),
    );
    expect(
      await prisma.workItem.count({
        where: {
          projectId: tenant.projectId,
          title: { in: [itemBefore.title, 'Written after restart'] },
        },
      }),
    ).toBe(2);

    // SIGTERM triggers the Nest shutdown hooks (closing the server and DB) and
    // exits promptly without needing SIGKILL.
    const stopped = await second.stop('SIGTERM');
    expect(stopped.signal === 'SIGTERM' || stopped.code === 0).toBe(true);
    const loginAgain = await loginHuman(app, adminEmail);
    expect(loginAgain.accessToken).toBeTruthy();
  });
});
