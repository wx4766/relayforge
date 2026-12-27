import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AckConnector, type FetchLike, type FetchResponseLike } from '@relayforge/ack-sdk';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { OBJECT_STORAGE } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

const execFileAsync = promisify(execFile);

describe.skipIf(!testDatabaseUrl)('M3-03 Agent Connector golden path', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;
  let baseUrl: string;
  let port: number;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    delivery = app.get(DeliveryService);
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('poll inbox, acknowledge, process and reply end-to-end over real HTTP', async () => {
    const conversation = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Connector golden path',
        memberPrincipalIds: [tenant.member.principalId, tenant.agent.principalId],
      })
      .expect(201);
    const conversationId = conversation.body.id as string;
    const sent = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .set('Idempotency-Key', 'connector-admin-msg-1')
      .send({ intent: 'REQUEST', payload: { text: 'Investigate the failing check' } })
      .expect(201);
    const messageId = sent.body.id as string;

    // Outbox dispatcher runs outside the request path.
    await delivery.runOnce({ workerId: 'connector-test-worker' });

    const connector = new AckConnector({
      baseUrl,
      credentialId: tenant.agent.credentialId,
      secret: tenant.agent.secret,
    });
    const entries = await connector.pollOnce({
      status: 'PENDING',
      limit: 100,
      autoAcknowledge: true,
      autoProcess: true,
    });
    const target = entries.find((entry) => entry.messageId === messageId);
    expect(target, 'agent inbox contains the conversation message').toBeDefined();
    expect(target?.status).toBe('PROCESSED');
    expect(target?.message.payload).toMatchObject({ text: 'Investigate the failing check' });
    expect(target?.message.senderPrincipalId).toBe(tenant.admin.principalId);

    // Delivery states: sender excluded; agent processed; member only delivered.
    const deliveries = await api(app)
      .get(`/api/v1/projects/${tenant.projectId}/messages/${messageId}/deliveries`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const byRecipient = new Map(
      (deliveries.body.items as { recipientPrincipalId: string; status: string }[]).map((item) => [
        item.recipientPrincipalId,
        item.status,
      ]),
    );
    expect(byRecipient.get(tenant.agent.principalId)).toBe('PROCESSED');
    expect(byRecipient.get(tenant.member.principalId)).toBe('DELIVERED');
    expect(byRecipient.has(tenant.admin.principalId)).toBe(false);

    // Reply through the connector with an Idempotency-Key; a retry replays safely.
    const replyPayload = { intent: 'RESPONSE', payload: { text: 'Agent investigated' } };
    const reply = await connector.sendMessage(
      { projectId: tenant.projectId, conversationId },
      replyPayload,
      { idempotencyKey: 'connector-reply-1' },
    );
    expect(reply.senderPrincipalId).toBe(tenant.agent.principalId);
    const replay = await connector.sendMessage(
      { projectId: tenant.projectId, conversationId },
      replyPayload,
      { idempotencyKey: 'connector-reply-1' },
    );
    expect(replay.id).toBe(reply.id);
    expect(await prisma.message.count({ where: { conversationId } })).toBe(2);

    const timeline = await api(app)
      .get(`/api/v1/projects/${tenant.projectId}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(timeline.body.total).toBe(2);
    expect(
      (timeline.body.items as { payload: { text?: string } }[]).map((item) => item.payload.text),
    ).toContain('Agent investigated');

    const heartbeat = await connector.heartbeat();
    expect(heartbeat.online).toBe(true);
    expect(heartbeat.status).toBe('ACTIVE');

    // The agent inbox no longer reports processed entries as pending.
    const pending = await connector.listInbox({ status: 'PENDING' });
    expect(pending.total).toBe(0);
  });

  it('runs the reference connector CLI against the live API using only outbound HTTP', async () => {
    const script = path.resolve(__dirname, '../../examples/connector-cli/relayforge-agent.mjs');
    const { stdout } = await execFileAsync(process.execPath, [script, 'heartbeat'], {
      timeout: 10_000,
      env: {
        ...process.env,
        RELAYFORGE_BASE_URL: baseUrl,
        RELAYFORGE_CREDENTIAL_ID: tenant.agent.credentialId,
        RELAYFORGE_AGENT_SECRET: tenant.agent.secret,
      },
    });
    const payload = JSON.parse(stdout) as { online: boolean; status: string };
    expect(payload.online).toBe(true);
    expect(payload.status).toBe('ACTIVE');

    const inboxRun = await execFileAsync(process.execPath, [script, 'inbox', 'PENDING'], {
      timeout: 10_000,
      env: {
        ...process.env,
        RELAYFORGE_BASE_URL: baseUrl,
        RELAYFORGE_CREDENTIAL_ID: tenant.agent.credentialId,
        RELAYFORGE_AGENT_SECRET: tenant.agent.secret,
      },
    });
    const page = JSON.parse(inboxRun.stdout) as { items: unknown[]; total: number };
    expect(Array.isArray(page.items)).toBe(true);
    expect(typeof page.total).toBe('number');
  });

  it('uploads an artifact over real HTTP via the presigned flow and references it in a message', async () => {
    const storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    const realFetch = globalThis.fetch.bind(globalThis);
    // Simulates the browser/S3 client side of the presigned PUT against the in-memory store.
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.startsWith('http://memory-storage.invalid/relayforge-artifacts/')) {
        const key = url
          .slice('http://memory-storage.invalid/relayforge-artifacts/'.length)
          .split('?')[0] as string;
        storage.putObject(key, Buffer.from(init.body as Uint8Array), init.headers['Content-Type']);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () => '',
        };
      }
      return (await realFetch(url, init as RequestInit)) as unknown as FetchResponseLike;
    };
    const connector = new AckConnector({
      baseUrl,
      credentialId: tenant.agent.credentialId,
      secret: tenant.agent.secret,
      fetchImpl,
    });
    const bytes = new TextEncoder().encode('agent evidence from connector');
    const artifact = await connector.uploadArtifact({
      projectId: tenant.projectId,
      name: 'connector-evidence.txt',
      contentType: 'text/plain',
      bytes,
    });
    expect(artifact.status).toBe('AVAILABLE');
    expect(artifact.sizeBytes).toBe(bytes.byteLength);
    expect(artifact.sourcePrincipalId).toBe(tenant.agent.principalId);

    const ticket = await connector.getArtifactDownloadUrl(tenant.projectId, artifact.id);
    expect(ticket.method).toBe('GET');
    expect(ticket.url).toContain(`/projects/${tenant.projectId}/artifacts/${artifact.id}`);

    const room = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Artifact over connector',
        memberPrincipalIds: [tenant.agent.principalId],
      })
      .expect(201);
    const message = await connector.sendMessage(
      { projectId: tenant.projectId, conversationId: room.body.id as string },
      { intent: 'NOTIFY', payload: { text: 'evidence attached' }, artifactRefs: [artifact.id] },
    );
    expect(message.artifactRefs).toEqual([artifact.id]);
  });
});
