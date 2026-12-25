import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

const connectionString = process.env.TEST_DATABASE_URL;

/**
 * Integration test infrastructure (docs/roadmap/06 M0-04).
 * Runs when TEST_DATABASE_URL is provided (CI migration job or local compose);
 * skipped otherwise so `pnpm test` stays deterministic without a database.
 */
describe.skipIf(!connectionString)('PostgreSQL integration infrastructure', () => {
  it('connects to PostgreSQL and finds the migrated baseline table', async () => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      const tables = await client.query("select to_regclass('public.system_meta') as name");
      expect(tables.rows[0]?.name).toBe('system_meta');

      const migrations = await client.query(
        'select count(*)::int as count from "_prisma_migrations" where finished_at is not null and rolled_back_at is null',
      );
      expect(migrations.rows[0]?.count).toBeGreaterThanOrEqual(1);
    } finally {
      await client.end();
    }
  });
});
