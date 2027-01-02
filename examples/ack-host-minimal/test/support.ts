import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import {
  ArtifactsService,
  bootstrapInitialAdmin,
  PrismaService,
  type InMemoryObjectStorage,
} from '@relayforge/ack-server';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? '';
export const TEST_PASSWORD = 'RelayForge-Test-Pass-2026';

/** ACK-core tables only — the minimal host must never depend on domain tables. */
const ACK_MUTABLE_TABLES = [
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
  'audience_snapshot_members',
  'audience_snapshots',
  'artifacts',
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

export type TestApi = ReturnType<typeof request>;

export function api(app: INestApplication): TestApi {
  return request(app.getHttpServer());
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export function newPrisma(): PrismaService {
  return new PrismaService();
}

export async function resetAckDatabase(prisma: PrismaService): Promise<void> {
  const list = ACK_MUTABLE_TABLES.map((table) => `"${table}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export async function createHostTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();
  return app;
}

export interface HostLogin {
  token: string;
  principalId: string;
}

export async function loginHuman(
  app: INestApplication,
  email: string,
  password: string = TEST_PASSWORD,
): Promise<HostLogin> {
  const response = await api(app).post('/api/v1/auth/login').send({ email, password });
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(
      `Login failed for ${email}: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }
  return {
    token: response.body.accessToken as string,
    principalId: response.body.principal.id as string,
  };
}

export interface HostHuman {
  principalId: string;
  email: string;
  token: string;
}

export interface HostAgent {
  principalId: string;
  credentialId: string;
  secret: string;
  token: string;
}

export interface HostFixture {
  organizationId: string;
  projectId: string;
  admin: HostHuman;
  member: HostHuman;
  viewer: HostHuman;
  outsider: HostHuman;
  agent: HostAgent;
}

export async function seedHostFixture(
  app: INestApplication,
  prisma: PrismaService,
): Promise<HostFixture> {
  const adminEmail = 'host-admin@example.test';
  await bootstrapInitialAdmin(prisma, {
    email: adminEmail,
    password: TEST_PASSWORD,
    displayName: 'Host Admin',
    organizationName: 'Host Org',
    organizationSlug: 'host-org',
  });
  const adminLogin = await loginHuman(app, adminEmail);
  const adminToken = adminLogin.token;
  const orgs = await api(app).get('/api/v1/organizations').set(bearer(adminToken)).expect(200);
  const organizationId = orgs.body[0].id as string;
  const admin: HostHuman = {
    principalId: adminLogin.principalId,
    email: adminEmail,
    token: adminToken,
  };

  async function createHuman(email: string, displayName: string): Promise<HostHuman> {
    await api(app)
      .post(`/api/v1/organizations/${organizationId}/principals`)
      .set(bearer(adminToken))
      .send({ kind: 'HUMAN', displayName, email, password: TEST_PASSWORD })
      .expect(201);
    const login = await loginHuman(app, email);
    return { principalId: login.principalId, email, token: login.token };
  }

  const member = await createHuman('host-member@example.test', 'Host Member');
  const viewer = await createHuman('host-viewer@example.test', 'Host Viewer');
  const outsider = await createHuman('host-outsider@example.test', 'Host Outsider');

  const agentCreated = await api(app)
    .post(`/api/v1/organizations/${organizationId}/principals`)
    .set(bearer(adminToken))
    .send({ kind: 'AGENT', displayName: 'Oncall Agent', agentName: 'oncall-agent' })
    .expect(201);
  const credentialId = agentCreated.body.credential.credentialId as string;
  const secret = agentCreated.body.credential.secret as string;
  const agentAuth = await api(app).post('/api/v1/agent/auth').send({ credentialId, secret });
  if (agentAuth.status !== 200) {
    throw new Error(`Agent auth failed: ${agentAuth.status} ${JSON.stringify(agentAuth.body)}`);
  }
  const agent: HostAgent = {
    principalId: agentCreated.body.principal.id as string,
    credentialId,
    secret,
    token: agentAuth.body.accessToken as string,
  };

  const project = await api(app)
    .post(`/api/v1/organizations/${organizationId}/projects`)
    .set(bearer(adminToken))
    .send({ slug: 'host-project', name: 'Host Project' })
    .expect(201);
  const projectId = project.body.id as string;
  for (const [principal, roleKey] of [
    [member.principalId, 'PROJECT_MEMBER'],
    [viewer.principalId, 'PROJECT_VIEWER'],
    [agent.principalId, 'PROJECT_MEMBER'],
  ] as const) {
    await api(app)
      .post(`/api/v1/projects/${projectId}/members`)
      .set(bearer(adminToken))
      .send({ principalId: principal, roleKey })
      .expect(201);
  }

  return { organizationId, projectId, admin, member, viewer, outsider, agent };
}

export function sendMessage(
  app: INestApplication,
  projectId: string,
  conversationId: string,
  token: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
) {
  let call = api(app)
    .post(`/api/v1/projects/${projectId}/conversations/${conversationId}/messages`)
    .set(bearer(token));
  if (idempotencyKey) call = call.set('Idempotency-Key', idempotencyKey);
  return call.send(body);
}

export async function drainWorker(
  delivery: { runOnce: (options: { workerId: string }) => Promise<unknown> },
  workerId = 'host-e2e-worker',
): Promise<void> {
  await delivery.runOnce({ workerId });
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function uploadAvailableArtifact(
  app: INestApplication,
  storage: InMemoryObjectStorage,
  projectId: string,
  token: string,
  input: { name: string; content: string; artifactType: string; workItemId?: string },
): Promise<Record<string, unknown> & { id: string }> {
  const bytes = Buffer.from(input.content, 'utf8');
  const contentType = 'text/plain';
  const ticket = await api(app)
    .post(`/api/v1/projects/${projectId}/artifacts`)
    .set(bearer(token))
    .send({
      name: input.name,
      contentType,
      sizeBytes: bytes.length,
      sha256: sha256Hex(bytes),
      artifactType: input.artifactType,
      ...(input.workItemId ? { workItemId: input.workItemId } : {}),
    })
    .expect(201);
  const artifactId = ticket.body.artifact.id as string;
  storage.putObject(ArtifactsService.stagingKeyFor(projectId, artifactId), bytes, contentType);
  const finalized = await api(app)
    .post(`/api/v1/projects/${projectId}/artifacts/${artifactId}/finalize`)
    .set(bearer(token))
    .expect(200);
  return finalized.body;
}
