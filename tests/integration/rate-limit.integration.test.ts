import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { RateLimitService } from '../../applications/relayforge-engineering/backend/src/common/rate-limit.service';
import { api } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';
import { TEST_PASSWORD } from '../support/http';

describe.skipIf(!testDatabaseUrl)('P1 RF-010 distributed rate limiting (PostgreSQL)', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  const previousEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of ['AUTH_LOGIN_IP_MAX_FAILURES', 'TRUST_PROXY']) {
      previousEnv[key] = process.env[key];
    }
    process.env.AUTH_LOGIN_IP_MAX_FAILURES = '8';
    delete process.env.TRUST_PROXY;
    appA = await createTestApp();
    appB = await createTestApp();
    prisma = createTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(appA, prisma, 'a');
    // Successful fixture logins reset account counters; clear IP/announcement/agent buckets too.
    await prisma.rateLimitBucket.deleteMany({});
  });

  afterAll(async () => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete process.env.ANNOUNCEMENT_RATE_LIMIT_MAX;
    delete process.env.AGENT_AUTH_RATE_LIMIT_MAX;
    await appA.close();
    await appB.close();
    await prisma.$disconnect();
  });

  function login(app: INestApplication, email: string, password: string) {
    return api(app).post('/api/v1/auth/login').send({ email, password });
  }

  it('shares failed-login lockouts across API instances', async () => {
    // Five wrong passwords on instance A lock the account in the shared store.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await login(appA, tenant.member.email, 'wrong-password');
      expect(failed.status).toBe(401);
    }
    // Instance B has no local memory of those failures but still rejects.
    const locked = await login(appB, tenant.member.email, TEST_PASSWORD);
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('TOO_MANY_REQUESTS');
    const audit = await prisma.auditEvent.findFirst({
      where: { action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED, outcome: 'FAILURE' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ reason: 'RATE_LIMITED' });
    // The raw email is never stored as a bucket key.
    const buckets = await prisma.rateLimitBucket.findMany();
    expect(buckets.length).toBeGreaterThan(0);
    expect(buckets.every((bucket) => !bucket.key.includes(tenant.member.email))).toBe(true);
  });

  it('locks an abusive client IP across different accounts', async () => {
    const accounts = [
      tenant.admin.email,
      tenant.member.email,
      tenant.viewer.email,
      tenant.outsider.email,
    ];
    for (const email of accounts) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const failed = await login(appA, email, 'wrong-password');
        expect(failed.status).toBe(401);
      }
    }
    // 8 failed logins from this IP reach AUTH_LOGIN_IP_MAX_FAILURES; even a valid
    // credential for a different account is now rejected.
    const locked = await login(appB, tenant.viewer.email, TEST_PASSWORD);
    expect(locked.status).toBe(429);
  });

  it('returns the same generic 429 for unknown accounts without leaking existence', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await login(appA, 'nobody@relayforge.local', 'wrong-password');
      expect(failed.status).toBe(401);
    }
    const unknownLocked = await login(appA, 'nobody@relayforge.local', 'whatever');
    expect(unknownLocked.status).toBe(429);
    expect(unknownLocked.body.error.message).toBe('Too many login attempts, try again later');
    const audits = await prisma.auditEvent.findMany({
      where: { action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED, outcome: 'FAILURE' },
    });
    expect(
      audits.some((event) => (event.metadata as Record<string, unknown>).reason === 'RATE_LIMITED'),
    ).toBe(true);
    for (const event of audits) {
      expect(JSON.stringify(event.metadata)).not.toContain('nobody@relayforge.local');
    }
  });

  it('rate limits announcements per actor and channel and audits the denial', async () => {
    process.env.ANNOUNCEMENT_RATE_LIMIT_MAX = '3';
    try {
      const publish = () =>
        api(appA)
          .post(`/api/v1/projects/${tenant.projectId}/channels/${tenant.channelId}/announcements`)
          .set('authorization', `Bearer ${tenant.admin.token}`)
          .send({
            payload: { text: 'Rate limited announcement' },
            audience: { scope: 'PROJECT_MEMBERS' },
          });
      for (let index = 0; index < 3; index += 1) {
        const published = await publish();
        expect(published.status).toBe(201);
      }
      const limited = await publish();
      expect(limited.status).toBe(429);
      expect(limited.body.error.details).toMatchObject({ retryAfterSeconds: expect.any(Number) });
      const audit = await prisma.auditEvent.findFirst({
        where: {
          action: AUDIT_ACTIONS.ANNOUNCEMENT_RATE_LIMITED,
          resourceId: tenant.channelId,
        },
      });
      expect(audit?.outcome).toBe('DENIED');
      expect(audit?.metadata).toMatchObject({ limit: 3, windowSeconds: 60 });
    } finally {
      delete process.env.ANNOUNCEMENT_RATE_LIMIT_MAX;
    }
  });

  it('rate limits agent credential exchange per credential and IP and sweeps expired buckets', async () => {
    process.env.AGENT_AUTH_RATE_LIMIT_MAX = '2';
    try {
      const auth = () =>
        api(appA).post('/api/v1/agent/auth').send({
          credentialId: tenant.agent.credentialId,
          secret: tenant.agent.secret,
        });
      expect((await auth()).status).toBe(200);
      expect((await auth()).status).toBe(200);
      const limited = await auth();
      expect(limited.status).toBe(429);
      expect(limited.body.error.details).toMatchObject({ retryAfterSeconds: expect.any(Number) });
      const audit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED, outcome: 'FAILURE' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit?.metadata).toMatchObject({ reason: 'RATE_LIMITED' });
    } finally {
      delete process.env.AGENT_AUTH_RATE_LIMIT_MAX;
    }

    const rateLimit = appA.get(RateLimitService);
    await prisma.rateLimitBucket.create({
      data: {
        key: 'expired-bucket',
        windowStartedAt: new Date(Date.now() - 120_000),
        count: 5,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const swept = await rateLimit.sweepExpired();
    expect(swept).toBeGreaterThanOrEqual(1);
    expect(await prisma.rateLimitBucket.count({ where: { key: 'expired-bucket' } })).toBe(0);
  });

  it('allows at most `limit` concurrent consumes across atomic upserts', async () => {
    const rateLimit = appA.get(RateLimitService);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => rateLimit.consume('concurrency:probe', 5, 60)),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(5);
    expect(results.map((result) => result.count).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });
});
