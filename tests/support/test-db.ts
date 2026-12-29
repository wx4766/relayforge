import { PrismaService } from '../../applications/relayforge-engineering/backend/src/prisma/prisma.service';

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? '';

/** Test database client typed as the backend PrismaService (a PrismaClient subclass). */
export type TestDatabase = PrismaService;

/** Mutable tables truncated between tests; seeded role/permission reference tables stay intact. */
const MUTABLE_TABLES = [
  'audit_events',
  'decisions',
  'workflow_instances',
  'session_participants',
  'collaboration_sessions',
  'leases',
  'executions',
  'work_items',
  'inbox_entries',
  'deliveries',
  'outbox_events',
  'idempotency_records',
  'rate_limit_buckets',
  'github_webhook_deliveries',
  'audience_snapshot_members',
  'audience_snapshots',
  'artifacts',
  'defect_case_evidence',
  'defect_cases',
  'message_artifacts',
  'messages',
  'threads',
  'subscriptions',
  'channel_members',
  'channels',
  'conversation_members',
  'conversations',
  'resource_acls',
  'team_memberships',
  'teams',
  'project_memberships',
  'projects',
  'organization_memberships',
  'agent_registrations',
  'credentials',
  'principals',
  'organizations',
];

export function createTestPrisma(): TestDatabase {
  return new PrismaService();
}

export async function resetDatabase(prisma: TestDatabase): Promise<void> {
  const list = MUTABLE_TABLES.map((table) => `"${table}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
