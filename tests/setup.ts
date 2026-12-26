/**
 * Vitest global setup.
 * - Provides a deterministic, test-only JWT signing secret so in-process app
 *   tests can boot without real secrets (never used outside NODE_ENV=test).
 * - Points Prisma at TEST_DATABASE_URL when a test database is provided.
 */
if (!process.env.AUTH_JWT_SECRET || process.env.AUTH_JWT_SECRET.length < 32) {
  process.env.AUTH_JWT_SECRET = 'relayforge-test-only-jwt-secret-0123456789abcdef';
}
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
