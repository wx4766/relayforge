import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapInitialAdmin } from '../../applications/relayforge-engineering/backend/src/bootstrap/bootstrap';
import { TokenService } from '../../applications/relayforge-engineering/backend/src/auth/token.service';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';

const ADMIN_EMAIL = 'admin-auth@example.test';

describe.skipIf(!testDatabaseUrl)('M1-01 identity & authentication', () => {
  let app: INestApplication;
  let prisma: TestDatabase;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await bootstrapInitialAdmin(prisma, {
      email: ADMIN_EMAIL,
      password: TEST_PASSWORD,
      organizationName: 'Auth Org',
      organizationSlug: 'org-auth',
    });
  });

  async function createHuman(email: string, displayName: string): Promise<string> {
    const admin = await loginHuman(app, ADMIN_EMAIL);
    const orgs = await api(app)
      .get('/api/v1/organizations')
      .set(bearer(admin.accessToken))
      .expect(200);
    const response = await api(app)
      .post(`/api/v1/organizations/${orgs.body[0].id}/principals`)
      .set(bearer(admin.accessToken))
      .send({ kind: 'HUMAN', displayName, email, password: TEST_PASSWORD })
      .expect(201);
    return response.body.principal.id as string;
  }

  it('logs in, issues a token pair and identifies the principal', async () => {
    const response = await api(app)
      .post('/api/v1/auth/login')
      .send({ email: ADMIN_EMAIL.toUpperCase(), password: TEST_PASSWORD })
      .expect(200);
    expect(response.body.tokenType).toBe('Bearer');
    expect(response.body.accessToken.split('.')).toHaveLength(3);
    expect(response.body.refreshToken.length).toBeGreaterThanOrEqual(32);
    expect(response.body.expiresIn).toBeGreaterThan(0);
    expect(response.body.refreshTokenExpiresIn).toBeGreaterThan(0);
    expect(response.body.principal).toMatchObject({
      kind: 'HUMAN',
      email: ADMIN_EMAIL,
      status: 'ACTIVE',
    });
    expect(JSON.stringify(response.body)).not.toContain(TEST_PASSWORD);
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');

    const me = await api(app)
      .get('/api/v1/principals/me')
      .set(bearer(response.body.accessToken))
      .expect(200);
    expect(me.body.id).toBe(response.body.principal.id);
    expect(me.body.tokenVersion).toBeUndefined();
  });

  it('stores only argon2id password hashes and SHA-256 token hashes', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    const credentials = await prisma.credential.findMany();
    const passwordCredential = credentials.find((credential) => credential.type === 'PASSWORD');
    const refreshCredential = credentials.find((credential) => credential.type === 'REFRESH_TOKEN');
    expect(passwordCredential?.secretHash.startsWith('$argon2id$')).toBe(true);
    expect(passwordCredential?.secretHash).not.toContain(TEST_PASSWORD);
    expect(refreshCredential?.secretHash).not.toBe(login.refreshToken);
    expect(refreshCredential?.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(refreshCredential?.secretHash).not.toContain(login.accessToken);
  });

  it('rejects invalid credentials with the unified error envelope and audits the failure', async () => {
    const response = await api(app)
      .post('/api/v1/auth/login')
      .set('x-request-id', 'login-failure-0001')
      .send({ email: ADMIN_EMAIL, password: 'Wrong-Password-12345' })
      .expect(401);
    expect(response.body.error).toMatchObject({
      code: 'UNAUTHORIZED',
      requestId: 'login-failure-0001',
    });
    expect(response.body.error.message).toBeTruthy();

    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: 'login-failure-0001', action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED },
    });
    expect(audit?.outcome).toBe('FAILURE');
    expect((audit?.metadata as { reason?: string }).reason).toBe('INVALID_CREDENTIALS');
  });

  it('rejects unknown accounts without disclosing whether the email exists', async () => {
    const response = await api(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.test', password: 'Wrong-Password-12345' })
      .expect(401);
    expect(response.body.error.message).toBe('Invalid email or password');
  });

  it('rotates refresh tokens and detects reuse by revoking the whole session family', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    const refreshed = await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.refreshToken })
      .expect(200);
    expect(refreshed.body.refreshToken).not.toBe(login.refreshToken);
    expect(refreshed.body.accessToken).not.toBe(login.accessToken);

    // Old refresh token replayed → 401 and reuse detection revokes all refresh tokens.
    const reuse = await api(app)
      .post('/api/v1/auth/refresh')
      .set('x-request-id', 'refresh-reuse-0001')
      .send({ refreshToken: login.refreshToken })
      .expect(401);
    expect(reuse.body.error.code).toBe('UNAUTHORIZED');

    const reuseAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'refresh-reuse-0001', action: AUDIT_ACTIONS.AUTH_REFRESH_REUSE_DETECTED },
    });
    expect(reuseAudit?.outcome).toBe('DENIED');

    // The legitimately rotated token is now invalid too, and access tokens were invalidated.
    await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(401);
    await api(app).get('/api/v1/principals/me').set(bearer(refreshed.body.accessToken)).expect(401);
  });

  it('rejects concurrent replay of one refresh token and revokes the session family', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    const attempts = await Promise.all(
      Array.from({ length: 10 }, () =>
        api(app).post('/api/v1/auth/refresh').send({ refreshToken: login.refreshToken }),
      ),
    );
    const winners = attempts.filter((response) => response.status === 200);
    expect(winners).toHaveLength(1);
    expect(attempts.filter((response) => response.status === 401)).toHaveLength(9);
    const success = winners[0]!;

    // The loser is treated as reuse: the winner token is revoked as well.
    await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: success.body.refreshToken })
      .expect(401);
    await api(app).get('/api/v1/principals/me').set(bearer(success.body.accessToken)).expect(401);

    const reuseAudit = await prisma.auditEvent.findFirst({
      where: {
        action: AUDIT_ACTIONS.AUTH_REFRESH_REUSE_DETECTED,
        actorPrincipalId: login.principalId,
      },
    });
    expect(reuseAudit?.outcome).toBe('DENIED');
    const activeRefreshTokens = await prisma.credential.count({
      where: { principalId: login.principalId, type: 'REFRESH_TOKEN', status: 'ACTIVE' },
    });
    expect(activeRefreshTokens).toBe(0);
  });

  it('revokes refresh tokens from every session of the principal on logout', async () => {
    const first = await loginHuman(app, ADMIN_EMAIL);
    const second = await loginHuman(app, ADMIN_EMAIL);
    await api(app)
      .post('/api/v1/auth/logout')
      .set(bearer(first.accessToken))
      .send({ refreshToken: first.refreshToken })
      .expect(204);

    await api(app).get('/api/v1/principals/me').set(bearer(second.accessToken)).expect(401);
    await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: second.refreshToken })
      .expect(401);
    const activeRefreshTokens = await prisma.credential.count({
      where: { principalId: first.principalId, type: 'REFRESH_TOKEN', status: 'ACTIVE' },
    });
    expect(activeRefreshTokens).toBe(0);
  });

  it('rejects expired, tampered and malformed access tokens', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    const [header, payload, signature] = login.accessToken.split('.');
    const tampered = `${header}.${payload}.${signature?.slice(0, -2)}xx`;
    await api(app).get('/api/v1/principals/me').set(bearer(tampered)).expect(401);
    await api(app).get('/api/v1/principals/me').set(bearer('not-a-jwt')).expect(401);
    await api(app).get('/api/v1/principals/me').set({ Authorization: 'Basic abc' }).expect(401);

    const tokens = app.get(TokenService);
    const principal = await prisma.principal.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
    const shortLived = await tokens.signAccessToken(
      {
        principalId: principal.id,
        kind: 'HUMAN',
        tokenVersion: principal.tokenVersion,
        registrationId: null,
      },
      { ttlSeconds: 1 },
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const expired = await api(app)
      .get('/api/v1/principals/me')
      .set('x-request-id', 'expired-token-0001')
      .set(bearer(shortLived.token))
      .expect(401);
    expect(expired.body.error.code).toBe('UNAUTHORIZED');
    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: 'expired-token-0001', action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
    });
    expect((audit?.metadata as { reason?: string }).reason).toBe('TOKEN_EXPIRED');
  });

  it('invalidates the access token immediately on logout and revokes the refresh token', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    await api(app)
      .post('/api/v1/auth/logout')
      .set(bearer(login.accessToken))
      .send({ refreshToken: login.refreshToken })
      .expect(204);
    const rejected = await api(app)
      .get('/api/v1/principals/me')
      .set('x-request-id', 'after-logout-0001')
      .set(bearer(login.accessToken))
      .expect(401);
    expect(rejected.body.error.code).toBe('UNAUTHORIZED');
    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: 'after-logout-0001', action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
    });
    expect((audit?.metadata as { reason?: string }).reason).toBe('TOKEN_REVOKED');
    await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.refreshToken })
      .expect(401);
  });

  it('rejects expired refresh tokens', async () => {
    const login = await loginHuman(app, ADMIN_EMAIL);
    await prisma.credential.updateMany({
      where: { type: 'REFRESH_TOKEN' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.refreshToken })
      .expect(401);
    const credential = await prisma.credential.findFirstOrThrow({
      where: { type: 'REFRESH_TOKEN' },
    });
    expect(credential.status).toBe('REVOKED');
    expect(credential.revokedReason).toBe('expired');
  });

  it('disables a principal and invalidates existing tokens and future logins', async () => {
    const memberEmail = 'member-auth@example.test';
    const memberId = await createHuman(memberEmail, 'Member Auth');
    const memberLogin = await loginHuman(app, memberEmail);
    const adminLogin = await loginHuman(app, ADMIN_EMAIL);

    await api(app)
      .post(`/api/v1/principals/${memberId}/disable`)
      .set(bearer(adminLogin.accessToken))
      .set('x-request-id', 'disable-member-0001')
      .expect(200);
    await api(app)
      .get('/api/v1/principals/me')
      .set('x-request-id', 'disabled-token-0001')
      .set(bearer(memberLogin.accessToken))
      .expect(401);
    await api(app)
      .post('/api/v1/auth/login')
      .send({ email: memberEmail, password: TEST_PASSWORD })
      .expect(401);

    const disabledAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'disable-member-0001', action: AUDIT_ACTIONS.PRINCIPAL_DISABLED },
    });
    expect(disabledAudit?.resourceId).toBe(memberId);
    const tokenAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'disabled-token-0001', action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
    });
    expect((tokenAudit?.metadata as { reason?: string }).reason).toBe('PRINCIPAL_DISABLED');
  });

  it('throttles repeated failed logins with 429', async () => {
    const email = 'throttle@example.test';
    await createHuman(email, 'Throttle User');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await api(app)
        .post('/api/v1/auth/login')
        .send({ email, password: 'Wrong-Password-12345' })
        .expect(401);
    }
    const locked = await api(app)
      .post('/api/v1/auth/login')
      .set('x-request-id', 'throttle-locked-0001')
      .send({ email, password: TEST_PASSWORD })
      .expect(429);
    expect(locked.body.error.code).toBe('TOO_MANY_REQUESTS');
    const audit = await prisma.auditEvent.findFirst({
      where: { requestId: 'throttle-locked-0001', action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED },
    });
    expect((audit?.metadata as { reason?: string }).reason).toBe('RATE_LIMITED');
  });

  it('validates login payloads with structured details and rejects unknown fields', async () => {
    const badEmail = await api(app)
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: TEST_PASSWORD })
      .expect(400);
    expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(badEmail.body.error.details.issues)).toBe(true);

    const extraField = await api(app)
      .post('/api/v1/auth/login')
      .send({ email: ADMIN_EMAIL, password: TEST_PASSWORD, isAdmin: true })
      .expect(400);
    expect(extraField.body.error.code).toBe('VALIDATION_ERROR');
  });

  describe('agent identity', () => {
    let adminToken: string;
    let organizationId: string;

    beforeEach(async () => {
      adminToken = (await loginHuman(app, ADMIN_EMAIL)).accessToken;
      const orgs = await api(app).get('/api/v1/organizations').set(bearer(adminToken)).expect(200);
      organizationId = orgs.body[0].id;
    });

    async function createAgent(name: string) {
      const response = await api(app)
        .post(`/api/v1/organizations/${organizationId}/principals`)
        .set(bearer(adminToken))
        .send({ kind: 'AGENT', displayName: name, agentName: `${name}-runtime` })
        .expect(201);
      return response.body as {
        principal: { id: string; kind: string };
        credential: { credentialId: string; secret: string };
      };
    }

    it('creates an agent with a one-time secret stored only as a hash and exchanges it for a token', async () => {
      const created = await createAgent('Agent One');
      expect(created.principal.kind).toBe('AGENT');
      expect(created.credential.secret.length).toBeGreaterThanOrEqual(32);
      expect(created.credential.credentialId).toBeTruthy();

      const stored = await prisma.credential.findUniqueOrThrow({
        where: { id: created.credential.credentialId },
      });
      expect(stored.type).toBe('AGENT_SECRET');
      expect(stored.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.secretHash).not.toBe(created.credential.secret);

      const agentToken = await api(app)
        .post('/api/v1/agent/auth')
        .send(created.credential)
        .expect(200);
      expect(agentToken.body.principal).toMatchObject({ id: created.principal.id, kind: 'AGENT' });
      expect(agentToken.body.refreshToken).toBeUndefined();

      const me = await api(app)
        .get('/api/v1/principals/me')
        .set(bearer(agentToken.body.accessToken))
        .expect(200);
      expect(me.body).toMatchObject({ id: created.principal.id, kind: 'AGENT' });

      // The registration is persisted separately from the principal.
      const registration = await prisma.agentRegistration.findUniqueOrThrow({
        where: { principalId: created.principal.id },
      });
      expect(registration.organizationId).toBe(organizationId);
      expect(registration.status).toBe('ACTIVE');
    });

    it('rejects wrong agent secrets, unknown credential ids and audits the attempt', async () => {
      const created = await createAgent('Agent Two');
      await api(app)
        .post('/api/v1/agent/auth')
        .set('x-request-id', 'agent-bad-secret-0001')
        .send({ credentialId: created.credential.credentialId, secret: 'x'.repeat(43) })
        .expect(401);
      const audit = await prisma.auditEvent.findFirst({
        where: {
          requestId: 'agent-bad-secret-0001',
          action: AUDIT_ACTIONS.AUTH_AGENT_EXCHANGE_DENIED,
        },
      });
      expect(audit?.outcome).toBe('FAILURE');
      await api(app)
        .post('/api/v1/agent/auth')
        .send({ credentialId: '00000000-0000-4000-8000-000000000000', secret: 'x'.repeat(43) })
        .expect(401);
    });

    it('rotates an agent credential, revoking the previous secret and existing access token', async () => {
      const created = await createAgent('Agent Three');
      const firstToken = await api(app)
        .post('/api/v1/agent/auth')
        .send(created.credential)
        .expect(200);

      const rotated = await api(app)
        .post(`/api/v1/principals/${created.principal.id}/credential-rotations`)
        .set(bearer(adminToken))
        .expect(201);
      expect(rotated.body.secret).not.toBe(created.credential.secret);
      expect(rotated.body.credentialId).not.toBe(created.credential.credentialId);

      // Old access token is invalidated by the token version bump.
      await api(app)
        .get('/api/v1/principals/me')
        .set(bearer(firstToken.body.accessToken))
        .expect(401);
      // Old secret no longer authenticates.
      await api(app).post('/api/v1/agent/auth').send(created.credential).expect(401);
      // New secret works.
      await api(app).post('/api/v1/agent/auth').send(rotated.body).expect(200);
    });

    it('rejects agent tokens after the agent is disabled and blocks credential exchange', async () => {
      const created = await createAgent('Agent Four');
      const token = await api(app).post('/api/v1/agent/auth').send(created.credential).expect(200);
      await api(app)
        .post(`/api/v1/principals/${created.principal.id}/disable`)
        .set(bearer(adminToken))
        .expect(200);

      const replay = await api(app)
        .get('/api/v1/principals/me')
        .set('x-request-id', 'agent-replay-0001')
        .set(bearer(token.body.accessToken))
        .expect(401);
      expect(replay.body.error.code).toBe('UNAUTHORIZED');
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId: 'agent-replay-0001', action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
      });
      expect((audit?.metadata as { reason?: string }).reason).toBe('PRINCIPAL_DISABLED');

      await api(app).post('/api/v1/agent/auth').send(created.credential).expect(401);
      const registration = await prisma.agentRegistration.findUniqueOrThrow({
        where: { principalId: created.principal.id },
      });
      expect(registration.status).toBe('REVOKED');
    });

    it('rejects tokens of a suspended registration', async () => {
      const created = await createAgent('Agent Five');
      const token = await api(app).post('/api/v1/agent/auth').send(created.credential).expect(200);
      await prisma.agentRegistration.update({
        where: { principalId: created.principal.id },
        data: { status: 'SUSPENDED' },
      });
      await api(app)
        .get('/api/v1/principals/me')
        .set('x-request-id', 'agent-suspended-0001')
        .set(bearer(token.body.accessToken))
        .expect(401);
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId: 'agent-suspended-0001', action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
      });
      expect((audit?.metadata as { reason?: string }).reason).toBe('AGENT_SUSPENDED');
    });

    it('prevents agents from creating organizations', async () => {
      const created = await createAgent('Agent Six');
      const token = await api(app).post('/api/v1/agent/auth').send(created.credential).expect(200);
      const response = await api(app)
        .post('/api/v1/organizations')
        .set(bearer(token.body.accessToken))
        .set('x-request-id', 'agent-create-org-0001')
        .send({ slug: 'agent-org', name: 'Agent Org' })
        .expect(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId: 'agent-create-org-0001', action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect((audit?.metadata as { reason?: string }).reason).toBe('HUMAN_REQUIRED');
    });
  });
});
