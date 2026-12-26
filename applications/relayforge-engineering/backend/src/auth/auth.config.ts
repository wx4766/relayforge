export interface AuthConfig {
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  loginMaxFailures: number;
  loginLockSeconds: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Loads authentication settings from the environment. The JWT signing secret is
 * mandatory and must be at least 32 characters (ADR-0007); missing/insecure
 * configuration fails fast at startup instead of running with a weak default.
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const jwtSecret = env.AUTH_JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error('AUTH_JWT_SECRET must be set to a strong value of at least 32 characters');
  }
  if (/^replace-with/i.test(jwtSecret) || /^change[-_ ]?me/i.test(jwtSecret)) {
    throw new Error(
      'AUTH_JWT_SECRET still uses the example placeholder; generate a random secret (e.g. openssl rand -hex 32)',
    );
  }
  return {
    jwtSecret,
    accessTokenTtlSeconds: positiveInt(env.AUTH_ACCESS_TOKEN_TTL_SECONDS, 900),
    refreshTokenTtlSeconds: positiveInt(env.AUTH_REFRESH_TOKEN_TTL_SECONDS, 2_592_000),
    loginMaxFailures: positiveInt(env.AUTH_LOGIN_MAX_FAILURES, 5),
    loginLockSeconds: positiveInt(env.AUTH_LOGIN_LOCK_SECONDS, 900),
  };
}
