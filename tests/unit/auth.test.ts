import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { loadAuthConfig } from '../../applications/relayforge-engineering/backend/src/auth/auth.config';
import { FailureTracker } from '../../applications/relayforge-engineering/backend/src/auth/login-throttle.service';
import { PasswordService } from '../../applications/relayforge-engineering/backend/src/auth/password.service';
import {
  assertPasswordPolicy,
  passwordPolicyIssues,
} from '../../applications/relayforge-engineering/backend/src/auth/password-policy';
import {
  TokenService,
  TokenVerificationError,
} from '../../applications/relayforge-engineering/backend/src/auth/token.service';

const PRINCIPAL_ID = '11111111-1111-4111-8111-111111111111';
const REGISTRATION_ID = '33333333-3333-4333-8333-333333333333';

describe('auth config (ADR-0007 fail-fast)', () => {
  it('requires a JWT secret of at least 32 characters', () => {
    expect(() => loadAuthConfig({})).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadAuthConfig({ AUTH_JWT_SECRET: 'too-short' })).toThrow(/AUTH_JWT_SECRET/);
    expect(() => loadAuthConfig({ AUTH_JWT_SECRET: 'x'.repeat(31) })).toThrow(/AUTH_JWT_SECRET/);
    expect(() =>
      loadAuthConfig({
        AUTH_JWT_SECRET: 'replace-with-at-least-32-characters-of-random-secret',
      }),
    ).toThrow(/placeholder/);
    expect(() => loadAuthConfig({ AUTH_JWT_SECRET: `change-me-${'x'.repeat(32)}` })).toThrow(
      /placeholder/,
    );
  });

  it('uses documented TTL and throttle defaults and parses overrides', () => {
    const defaults = loadAuthConfig({ AUTH_JWT_SECRET: 's'.repeat(32) });
    expect(defaults).toMatchObject({
      accessTokenTtlSeconds: 900,
      refreshTokenTtlSeconds: 2_592_000,
      loginMaxFailures: 5,
      loginLockSeconds: 900,
    });
    const overridden = loadAuthConfig({
      AUTH_JWT_SECRET: 's'.repeat(32),
      AUTH_ACCESS_TOKEN_TTL_SECONDS: '60',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: '120',
      AUTH_LOGIN_MAX_FAILURES: '3',
      AUTH_LOGIN_LOCK_SECONDS: '30',
    });
    expect(overridden).toMatchObject({
      accessTokenTtlSeconds: 60,
      refreshTokenTtlSeconds: 120,
      loginMaxFailures: 3,
      loginLockSeconds: 30,
    });
    const invalid = loadAuthConfig({
      AUTH_JWT_SECRET: 's'.repeat(32),
      AUTH_ACCESS_TOKEN_TTL_SECONDS: '0',
      AUTH_REFRESH_TOKEN_TTL_SECONDS: 'nope',
    });
    expect(invalid.accessTokenTtlSeconds).toBe(900);
    expect(invalid.refreshTokenTtlSeconds).toBe(2_592_000);
  });
});

describe('TokenService', () => {
  const tokens = new TokenService();

  it('signs an HS256 access token with issuer, audience and expiry', async () => {
    const signed = await tokens.signAccessToken({
      principalId: PRINCIPAL_ID,
      kind: 'HUMAN',
      tokenVersion: 4,
      registrationId: null,
    });
    expect(signed.token.split('.')).toHaveLength(3);
    expect(signed.expiresIn).toBe(tokens.accessTokenTtlSeconds);
    expect(Number.isNaN(Date.parse(signed.expiresAt))).toBe(false);
    const header = JSON.parse(Buffer.from(signed.token.split('.')[0], 'base64url').toString());
    expect(header).toMatchObject({ alg: 'HS256', typ: 'JWT' });
    const payload = JSON.parse(Buffer.from(signed.token.split('.')[1], 'base64url').toString());
    expect(payload).toMatchObject({
      sub: PRINCIPAL_ID,
      kind: 'HUMAN',
      tv: 4,
      iss: 'relayforge',
      aud: 'relayforge-api',
    });
    expect(payload.reg).toBeUndefined();
    expect(payload.jti).toBeTruthy();
  });

  it('round-trips human and agent claims including the agent registration id', async () => {
    const human = await tokens.signAccessToken({
      principalId: PRINCIPAL_ID,
      kind: 'HUMAN',
      tokenVersion: 0,
      registrationId: null,
    });
    await expect(tokens.verifyAccessToken(human.token)).resolves.toEqual({
      principalId: PRINCIPAL_ID,
      kind: 'HUMAN',
      tokenVersion: 0,
      registrationId: null,
    });

    const agent = await tokens.signAccessToken({
      principalId: PRINCIPAL_ID,
      kind: 'AGENT',
      tokenVersion: 9,
      registrationId: REGISTRATION_ID,
    });
    await expect(tokens.verifyAccessToken(agent.token)).resolves.toEqual({
      principalId: PRINCIPAL_ID,
      kind: 'AGENT',
      tokenVersion: 9,
      registrationId: REGISTRATION_ID,
    });
  });

  it('rejects expired tokens with TOKEN_EXPIRED', async () => {
    const expired = await tokens.signAccessToken(
      { principalId: PRINCIPAL_ID, kind: 'HUMAN', tokenVersion: 0, registrationId: null },
      { ttlSeconds: -5 },
    );
    await expect(tokens.verifyAccessToken(expired.token)).rejects.toMatchObject({
      name: TokenVerificationError.name,
      reason: 'TOKEN_EXPIRED',
    });
  });

  it('rejects tampered, malformed and foreign-key tokens with TOKEN_INVALID', async () => {
    const signed = await tokens.signAccessToken({
      principalId: PRINCIPAL_ID,
      kind: 'HUMAN',
      tokenVersion: 0,
      registrationId: null,
    });
    const parts = signed.token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;

    const foreignKey = new TextEncoder().encode('a-completely-different-secret-0123456789abcdef');
    const foreign = await new SignJWT({ kind: 'HUMAN', tv: 0 })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('relayforge')
      .setAudience('relayforge-api')
      .setSubject(PRINCIPAL_ID)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(foreignKey);

    for (const candidate of ['', 'not-a-jwt', 'a.b', tampered, foreign]) {
      await expect(tokens.verifyAccessToken(candidate)).rejects.toMatchObject({
        name: TokenVerificationError.name,
        reason: 'TOKEN_INVALID',
      });
    }
  });

  it('rejects tokens with missing or malformed custom claims', async () => {
    const key = new TextEncoder().encode(process.env.AUTH_JWT_SECRET);
    const base = new SignJWT({ kind: 'HUMAN' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('relayforge')
      .setAudience('relayforge-api')
      .setSubject(PRINCIPAL_ID)
      .setIssuedAt()
      .setExpirationTime('5m');
    await expect(tokens.verifyAccessToken(await base.sign(key))).rejects.toMatchObject({
      reason: 'TOKEN_INVALID',
    });

    const badKind = new SignJWT({ kind: 'ROBOT', tv: 0 })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('relayforge')
      .setAudience('relayforge-api')
      .setSubject(PRINCIPAL_ID)
      .setIssuedAt()
      .setExpirationTime('5m');
    await expect(tokens.verifyAccessToken(await badKind.sign(key))).rejects.toMatchObject({
      reason: 'TOKEN_INVALID',
    });

    const noSubject = new SignJWT({ kind: 'HUMAN', tv: 0 })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('relayforge')
      .setAudience('relayforge-api')
      .setIssuedAt()
      .setExpirationTime('5m');
    await expect(tokens.verifyAccessToken(await noSubject.sign(key))).rejects.toMatchObject({
      reason: 'TOKEN_INVALID',
    });
  });
});

describe('password policy and hashing', () => {
  it('enforces minimum length, maximum length, letters and digits', () => {
    expect(passwordPolicyIssues('Short1')).toEqual(['password must be at least 12 characters']);
    expect(passwordPolicyIssues('abcdefghijkl')).toEqual([
      'password must contain at least one digit',
    ]);
    expect(passwordPolicyIssues('123456789012')).toEqual([
      'password must contain at least one letter',
    ]);
    expect(passwordPolicyIssues('a1'.repeat(65))).toEqual([
      'password must be at most 128 characters',
    ]);
    expect(passwordPolicyIssues('RelayForge-Test-Pass-2026')).toEqual([]);
    expect(passwordPolicyIssues('')).toHaveLength(3);
  });

  it('throws a structured validation error when the policy is violated', () => {
    try {
      assertPasswordPolicy('short1');
      expect.unreachable('expected assertPasswordPolicy to throw');
    } catch (error) {
      const response = (error as { getResponse: () => Record<string, unknown> }).getResponse();
      expect(response).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(response.details).toBeTruthy();
    }
    expect(() => assertPasswordPolicy('RelayForge-Test-Pass-2026')).not.toThrow();
  });

  it('hashes with argon2id and verifies without keeping the plaintext', async () => {
    const passwords = new PasswordService();
    const first = await passwords.hash('RelayForge-Test-Pass-2026');
    const second = await passwords.hash('RelayForge-Test-Pass-2026');
    expect(first.startsWith('$argon2id$')).toBe(true);
    expect(first).not.toContain('RelayForge-Test-Pass-2026');
    expect(first).not.toBe(second);

    await expect(passwords.verify(first, 'RelayForge-Test-Pass-2026')).resolves.toBe(true);
    await expect(passwords.verify(first, 'RelayForge-Test-Pass-2027')).resolves.toBe(false);
    await expect(passwords.verify('not-a-hash', 'RelayForge-Test-Pass-2026')).resolves.toBe(false);
    await expect(passwords.verifyDummy('anything')).resolves.toBe(false);
  });
});

describe('FailureTracker', () => {
  it('locks after max failures and unlocks once the window passes', () => {
    let now = 1_000_000;
    const tracker = new FailureTracker({ maxFailures: 3, lockSeconds: 60, now: () => now });
    const key = 'user@example.test';

    expect(tracker.isLocked(key)).toBe(false);
    tracker.recordFailure(key);
    tracker.recordFailure(key);
    expect(tracker.isLocked(key)).toBe(false);
    tracker.recordFailure(key);
    expect(tracker.isLocked(key)).toBe(true);

    now += 59_000;
    expect(tracker.isLocked(key)).toBe(true);

    now += 2_000; // 61s after the first failure: the whole window has expired
    expect(tracker.isLocked(key)).toBe(false);
    // Expired failures are pruned, so a single new failure does not re-lock.
    tracker.recordFailure(key);
    expect(tracker.isLocked(key)).toBe(false);
    tracker.recordFailure(key);
    tracker.recordFailure(key);
    expect(tracker.isLocked(key)).toBe(true);
  });

  it('resets the counter on success and tracks keys independently', () => {
    const now = 5_000;
    const tracker = new FailureTracker({ maxFailures: 2, lockSeconds: 60, now: () => now });
    tracker.recordFailure('a@example.test');
    tracker.recordFailure('a@example.test');
    tracker.recordFailure('b@example.test');
    expect(tracker.isLocked('a@example.test')).toBe(true);
    expect(tracker.isLocked('b@example.test')).toBe(false);

    tracker.reset('a@example.test');
    expect(tracker.isLocked('a@example.test')).toBe(false);
    tracker.recordFailure('a@example.test');
    expect(tracker.isLocked('a@example.test')).toBe(false);
  });

  it('bounds tracked keys under key spraying by evicting the oldest entry', () => {
    const now = 1_000;
    const tracker = new FailureTracker({
      maxFailures: 2,
      lockSeconds: 60,
      now: () => now,
      maxKeys: 2,
    });
    tracker.recordFailure('a@example.test');
    tracker.recordFailure('b@example.test');
    tracker.recordFailure('c@example.test');
    expect(tracker.isLocked('a@example.test')).toBe(false);
    tracker.recordFailure('b@example.test');
    expect(tracker.isLocked('b@example.test')).toBe(true);
    expect(tracker.isLocked('c@example.test')).toBe(false);
  });

  it('drops failures that fall outside the lock window when recording new ones', () => {
    let now = 0;
    const tracker = new FailureTracker({ maxFailures: 2, lockSeconds: 30, now: () => now });
    tracker.recordFailure('c@example.test'); // t=0
    now = 31_000;
    tracker.recordFailure('c@example.test'); // t=31: old failure pruned, still one
    expect(tracker.isLocked('c@example.test')).toBe(false);
    now = 32_000;
    tracker.recordFailure('c@example.test'); // second within window
    expect(tracker.isLocked('c@example.test')).toBe(true);
  });
});
