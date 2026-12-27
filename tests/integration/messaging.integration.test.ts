import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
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
import { seedTenantFixture, type TenantFixture, type TwoTenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M2-04 Messages and threads', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
  let tenant: TenantFixture;
  let storage: InMemoryObjectStorage;

  const projectsPath = () => '/api/v1/projects';
  const conversationsPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/conversations`;
  const channelsPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/channels`;
  const projectMessagesPath = (projectId: string = tenant.projectId) =>
    `${projectsPath()}/${projectId}/messages`;

  const state: Record<string, string> = {};

  async function createAvailableArtifact(name: string): Promise<string> {
    const bytes = Buffer.from(`evidence:${name}`, 'utf8');
    const created = await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/artifacts`)
      .set(bearer(tenant.admin.token))
      .send({
        name,
        contentType: 'text/plain',
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
      .expect(201);
    const artifactId = created.body.artifact.id as string;
    storage.putObject(
      ArtifactsService.storageKeyFor(tenant.projectId, artifactId),
      bytes,
      'text/plain',
    );
    await api(app)
      .post(`${projectsPath()}/${tenant.projectId}/artifacts/${artifactId}/finalize`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    return artifactId;
  }

  beforeAll(async () => {
    app = await createTestApp();
    storage = app.get(OBJECT_STORAGE) as InMemoryObjectStorage;
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    const a = await seedTenantFixture(app, prisma, 'a');
    const b = await seedTenantFixture(app, prisma, 'b');
    tenants = { a, b };
    tenant = a;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  function sendMessage(
    conversationId: string,
    token: string,
    body: Record<string, unknown>,
    requestId?: string,
  ) {
    const request = api(app)
      .post(`${conversationsPath()}/${conversationId}/messages`)
      .set(bearer(token));
    if (requestId) request.set('x-request-id', requestId);
    return request.send(body);
  }

  function sendChannelMessage(channelId: string, token: string, body: Record<string, unknown>) {
    return api(app).post(`${channelsPath()}/${channelId}/messages`).set(bearer(token)).send(body);
  }

  it('sends message envelopes with defaults, artifact dedupe and authentic sender identity', async () => {
    const room = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Messaging lab',
        memberPrincipalIds: [
          tenant.member.principalId,
          tenant.viewer.principalId,
          tenant.agent.principalId,
        ],
      })
      .expect(201);
    const roomId = room.body.id as string;
    state.roomId = roomId;

    // Schema listing requires authentication and exposes built-in schemas.
    await api(app).get('/api/v1/message-schemas').expect(401);
    const schemas = await api(app)
      .get('/api/v1/message-schemas')
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(schemas.body.schemas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ schema: 'ack.message.text', version: '1.0' }),
      ]),
    );

    const artifactA = await createAvailableArtifact('evidence-a.txt');
    const artifactB = await createAvailableArtifact('evidence-b.txt');
    const correlationId = randomUUID();
    const causationId = randomUUID();
    const full = await sendMessage(
      roomId,
      tenant.admin.token,
      {
        intent: 'REQUEST',
        payload: { text: 'Hello team' },
        artifactRefs: [artifactA, artifactA, artifactB],
        correlationId,
        causationId,
      },
      'msg-send-full',
    ).expect(201);
    expect(full.body).toMatchObject({
      projectId: tenant.projectId,
      conversationId: roomId,
      channelId: null,
      threadId: null,
      senderPrincipalId: tenant.admin.principalId,
      intent: 'REQUEST',
      schema: 'ack.message.text',
      schemaVersion: '1.0',
      payload: { text: 'Hello team' },
      schemaRegistered: true,
      artifactRefs: [artifactA, artifactB],
      correlationId,
      causationId,
      correctsMessageId: null,
    });
    state.firstMessageId = full.body.id as string;

    const sentAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'msg-send-full', action: AUDIT_ACTIONS.MESSAGE_SENT },
    });
    expect(sentAudit?.metadata).toMatchObject({
      target: 'conversation',
      conversationId: roomId,
    });
    expect(sentAudit?.resourceId).toBe(full.body.id);

    // Agents authenticate as themselves; the sender is never taken from the body.
    const agentMessage = await sendMessage(roomId, tenant.agent.token, {
      intent: 'HANDOFF',
      payload: { text: 'Agent handoff' },
    }).expect(201);
    expect(agentMessage.body.senderPrincipalId).toBe(tenant.agent.principalId);
    expect(agentMessage.body.intent).toBe('HANDOFF');

    const spoofAttempt = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Spoofed' },
      senderPrincipalId: tenant.agent.principalId,
    });
    expect(spoofAttempt.status).toBe(400);
    expect(spoofAttempt.body.error.code).toBe('VALIDATION_ERROR');

    const viewerSend = await sendMessage(roomId, tenant.viewer.token, {
      intent: 'NOTIFY',
      payload: { text: 'Viewer cannot send' },
    });
    expect(viewerSend.status).toBe(403);

    const invalidIntent = await sendMessage(roomId, tenant.admin.token, {
      intent: 'UPDATED',
      payload: { text: 'Bad intent' },
    });
    expect(invalidIntent.status).toBe(400);
  });

  it('validates payload size, artifact limits and registered or unknown schemas', async () => {
    const roomId = state.roomId;

    const emptyText = await sendMessage(
      roomId,
      tenant.admin.token,
      { intent: 'NOTIFY', payload: { text: '   ' } },
      'msg-invalid-empty',
    );
    expect(emptyText.status).toBe(400);
    expect(emptyText.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(emptyText.body.error.details.issues)).toBe(true);
    const invalidAudit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'msg-invalid-empty',
        action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID,
      },
    });
    expect(invalidAudit?.outcome).toBe('FAILURE');
    expect(invalidAudit?.metadata).toMatchObject({
      schema: 'ack.message.text',
      schemaVersion: '1.0',
    });

    const overlongText = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'x'.repeat(4001) },
    });
    expect(overlongText.status).toBe(400);

    const missingText = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: {},
    });
    expect(missingText.status).toBe(400);

    const nonObjectPayload = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: 'plain text',
    });
    expect(nonObjectPayload.status).toBe(400);

    const oversized = await sendMessage(
      roomId,
      tenant.admin.token,
      { intent: 'NOTIFY', payload: { text: 'y'.repeat(66000) } },
      'msg-too-large',
    );
    expect(oversized.status).toBe(400);
    expect(oversized.body.error.message).toContain('65536');
    expect(
      await prisma.auditEvent.findFirst({
        where: { requestId: 'msg-too-large', action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID },
      }),
    ).toBeNull();

    const tooManyArtifacts = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Too many refs' },
      artifactRefs: Array.from({ length: 51 }, () => randomUUID()),
    });
    expect(tooManyArtifacts.status).toBe(400);
    const badArtifact = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Bad ref' },
      artifactRefs: ['not-a-uuid'],
    });
    expect(badArtifact.status).toBe(400);

    // Explicit nulls and blank schema identifiers are rejected, never persisted.
    for (const body of [
      { intent: 'NOTIFY', schema: null, payload: { text: 'Null schema' } },
      { intent: 'NOTIFY', schemaVersion: null, payload: { text: 'Null version' } },
      { intent: 'NOTIFY', payload: null },
      { intent: 'NOTIFY', payload: { text: 'Null refs' }, artifactRefs: null },
      { intent: 'NOTIFY', payload: { text: 'Null correlation' }, correlationId: null },
    ]) {
      const response = await sendMessage(roomId, tenant.admin.token, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
    const blankSchema = await sendMessage(
      roomId,
      tenant.admin.token,
      { intent: 'NOTIFY', schema: '   ', payload: { text: 'Blank schema' } },
      'msg-blank-schema',
    );
    expect(blankSchema.status).toBe(400);
    expect(blankSchema.body.error.message).toContain('schema');
    const blankVersion = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      schemaVersion: '   ',
      payload: { text: 'Blank version' },
    });
    expect(blankVersion.status).toBe(400);
    expect(blankVersion.body.error.message).toContain('schemaVersion');

    // Pagination bounds.
    await api(app)
      .get(`${conversationsPath()}/${roomId}/messages?limit=101`)
      .set(bearer(tenant.member.token))
      .expect(400);
    await api(app)
      .get(`${conversationsPath()}/${roomId}/messages?limit=0`)
      .set(bearer(tenant.member.token))
      .expect(400);

    // Unknown schemas are stored opaque by default and audited, never executed.
    const opaque = await sendMessage(
      roomId,
      tenant.admin.token,
      {
        intent: 'NOTIFY',
        schema: 'acme.custom.event',
        schemaVersion: '2.1',
        payload: { custom: true, nested: { count: 2 } },
      },
      'msg-unknown-store',
    ).expect(201);
    expect(opaque.body).toMatchObject({
      schema: 'acme.custom.event',
      schemaVersion: '2.1',
      schemaRegistered: false,
      payload: { custom: true, nested: { count: 2 } },
    });
    const unrecognizedAudit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'msg-unknown-store',
        action: AUDIT_ACTIONS.MESSAGE_SCHEMA_UNRECOGNIZED,
      },
    });
    expect(unrecognizedAudit?.metadata).toMatchObject({
      schema: 'acme.custom.event',
      schemaVersion: '2.1',
    });
    expect(unrecognizedAudit?.resourceId).toBe(opaque.body.id);

    const fetched = await api(app)
      .get(`${projectMessagesPath()}/${opaque.body.id}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(fetched.body.schemaRegistered).toBe(false);

    const unknownVersion = await sendMessage(roomId, tenant.admin.token, {
      intent: 'NOTIFY',
      schema: 'ack.message.text',
      schemaVersion: '9.9',
      payload: { freeform: 'kept opaque' },
    }).expect(201);
    expect(unknownVersion.body.schemaRegistered).toBe(false);

    // Strict policy rejects unknown schemas without breaking registered ones.
    const previousPolicy = process.env.MESSAGE_UNKNOWN_SCHEMA_POLICY;
    process.env.MESSAGE_UNKNOWN_SCHEMA_POLICY = 'REJECT';
    try {
      const rejected = await sendMessage(
        roomId,
        tenant.admin.token,
        {
          intent: 'NOTIFY',
          schema: 'acme.custom.event',
          schemaVersion: '2.1',
          payload: { custom: true },
        },
        'msg-unknown-reject',
      );
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe('VALIDATION_ERROR');
      const rejectAudit = await prisma.auditEvent.findFirst({
        where: {
          requestId: 'msg-unknown-reject',
          action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID,
        },
      });
      expect(rejectAudit?.metadata).toMatchObject({
        schema: 'acme.custom.event',
        reason: 'UNKNOWN_SCHEMA_REJECTED',
      });

      const stillWorks = await sendMessage(roomId, tenant.admin.token, {
        intent: 'NOTIFY',
        payload: { text: 'Registered schema still accepted' },
      }).expect(201);
      expect(stillWorks.body.schemaRegistered).toBe(true);
    } finally {
      if (previousPolicy === undefined) {
        delete process.env.MESSAGE_UNKNOWN_SCHEMA_POLICY;
      } else {
        process.env.MESSAGE_UNKNOWN_SCHEMA_POLICY = previousPolicy;
      }
    }
  });

  it('keeps messages append-only through the API and a database trigger', async () => {
    const messageId = state.firstMessageId;
    const before = await prisma.message.findUniqueOrThrow({ where: { id: messageId } });

    await api(app)
      .patch(`${projectMessagesPath()}/${messageId}`)
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Edited' } })
      .expect(404);
    await api(app)
      .delete(`${projectMessagesPath()}/${messageId}`)
      .set(bearer(tenant.admin.token))
      .expect(404);

    await expect(
      prisma.$executeRawUnsafe(
        'UPDATE messages SET payload = $1::jsonb WHERE id = $2::uuid',
        '{"text":"Tampered"}',
        messageId,
      ),
    ).rejects.toThrow(/immutable/i);
    await expect(
      prisma.$executeRawUnsafe('DELETE FROM messages WHERE id = $1::uuid', messageId),
    ).rejects.toThrow(/immutable/i);

    const after = await prisma.message.findUniqueOrThrow({ where: { id: messageId } });
    expect(after.payload).toEqual(before.payload);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(after.senderPrincipalId).toBe(before.senderPrincipalId);
  });

  it('creates one thread per root message and rejects nested replies', async () => {
    const roomId = state.roomId;
    const root = await sendMessage(roomId, tenant.admin.token, {
      intent: 'REQUEST',
      payload: { text: 'Root topic' },
    }).expect(201);
    const rootId = root.body.id as string;
    expect(root.body.threadId).toBeNull();
    state.rootMessageId = rootId;

    const replyOne = await api(app)
      .post(`${projectMessagesPath()}/${rootId}/replies`)
      .set(bearer(tenant.member.token))
      .send({ intent: 'RESPONSE', payload: { text: 'First reply' } })
      .expect(201);
    expect(replyOne.body.threadId).toBeTruthy();
    expect(replyOne.body.conversationId).toBe(roomId);

    const replyTwo = await api(app)
      .post(`${projectMessagesPath()}/${rootId}/replies`)
      .set(bearer(tenant.agent.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Second reply' } })
      .expect(201);
    expect(replyTwo.body.threadId).toBe(replyOne.body.threadId);
    expect(replyTwo.body.senderPrincipalId).toBe(tenant.agent.principalId);

    const replies = await api(app)
      .get(`${projectMessagesPath()}/${rootId}/replies`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(replies.body).toMatchObject({ limit: 50, offset: 0, total: 2 });
    expect(replies.body.items.map((item: { id: string }) => item.id)).toEqual([
      replyOne.body.id,
      replyTwo.body.id,
    ]);

    const page = await api(app)
      .get(`${projectMessagesPath()}/${rootId}/replies?limit=1&offset=1`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(page.body).toMatchObject({ limit: 1, offset: 1, total: 2 });
    expect(page.body.items.map((item: { id: string }) => item.id)).toEqual([replyTwo.body.id]);

    // The conversation timeline only lists roots, never thread replies.
    const timeline = await api(app)
      .get(`${conversationsPath()}/${roomId}/messages?limit=100`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    const timelineIds = timeline.body.items.map((item: { id: string }) => item.id);
    expect(timelineIds).toContain(rootId);
    expect(timelineIds).not.toContain(replyOne.body.id);
    expect(
      timeline.body.items.every((item: { threadId: string | null }) => item.threadId === null),
    ).toBe(true);

    const detail = await api(app)
      .get(`${projectMessagesPath()}/${replyOne.body.id}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(detail.body.threadId).toBe(replyOne.body.threadId);

    // Nested replies are rejected for both creation and listing.
    const nested = await api(app)
      .post(`${projectMessagesPath()}/${replyOne.body.id}/replies`)
      .set(bearer(tenant.member.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Nested reply' } });
    expect(nested.status).toBe(409);
    expect(nested.body.error.code).toBe('CONFLICT');
    const nestedList = await api(app)
      .get(`${projectMessagesPath()}/${replyOne.body.id}/replies`)
      .set(bearer(tenant.viewer.token));
    expect(nestedList.status).toBe(409);

    // Replies require ack.message.send.
    const viewerReply = await api(app)
      .post(`${projectMessagesPath()}/${rootId}/replies`)
      .set(bearer(tenant.viewer.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Viewer reply' } });
    expect(viewerReply.status).toBe(403);

    // Channel threads follow the same rules.
    const channel = await api(app)
      .post(channelsPath())
      .set(bearer(tenant.admin.token))
      .send({ type: 'PROJECT_PUBLIC', slug: 'threads', name: 'Threads' })
      .expect(201);
    state.threadChannelId = channel.body.id as string;
    const channelRoot = await sendChannelMessage(state.threadChannelId, tenant.admin.token, {
      intent: 'REQUEST',
      payload: { text: 'Channel root' },
    }).expect(201);
    expect(channelRoot.body.conversationId).toBeNull();
    expect(channelRoot.body.channelId).toBe(state.threadChannelId);

    const channelReply = await api(app)
      .post(`${projectMessagesPath()}/${channelRoot.body.id}/replies`)
      .set(bearer(tenant.member.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Channel reply' } })
      .expect(201);
    expect(channelReply.body.channelId).toBe(state.threadChannelId);
    expect(channelReply.body.threadId).toBeTruthy();
    const channelReplies = await api(app)
      .get(`${projectMessagesPath()}/${channelRoot.body.id}/replies`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    expect(channelReplies.body.total).toBe(1);
    expect(channelReplies.body.items[0].id).toBe(channelReply.body.id);

    // Messages are addressed by project: another project path yields 404.
    const wrongProject = await api(app)
      .get(`${projectMessagesPath(tenant.secondaryProjectId)}/${rootId}`)
      .set(bearer(tenant.admin.token));
    expect(wrongProject.status).toBe(404);
    const wrongProjectReplies = await api(app)
      .get(`${projectMessagesPath(tenant.secondaryProjectId)}/${rootId}/replies`)
      .set(bearer(tenant.admin.token));
    expect(wrongProjectReplies.status).toBe(404);

    const unknownMessage = await api(app)
      .get(`${projectMessagesPath()}/${randomUUID()}`)
      .set(bearer(tenant.admin.token));
    expect(unknownMessage.status).toBe(404);
  });

  it('rejects message access outside conversation membership and tenant scope', async () => {
    // A private pair room that excludes the member.
    const pair = await api(app)
      .post(conversationsPath())
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Pair room',
        memberPrincipalIds: [tenant.viewer.principalId],
      })
      .expect(201);
    const pairId = pair.body.id as string;
    const pairRoot = await sendMessage(pairId, tenant.admin.token, {
      intent: 'NOTIFY',
      payload: { text: 'Pair-only message' },
    }).expect(201);
    const pairRootId = pairRoot.body.id as string;

    const deniedDetail = await api(app)
      .get(`${projectMessagesPath()}/${pairRootId}`)
      .set('x-request-id', 'msg-denied-detail')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(deniedDetail.body.error.code).toBe('FORBIDDEN');
    const detailAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'msg-denied-detail', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(detailAudit?.metadata).toMatchObject({
      permission: 'ack.message.read',
      reason: 'CONVERSATION_MEMBERSHIP_MISSING',
    });

    await api(app)
      .get(`${projectMessagesPath()}/${pairRootId}/replies`)
      .set(bearer(tenant.member.token))
      .expect(403);
    await api(app)
      .get(`${conversationsPath()}/${pairId}/messages`)
      .set(bearer(tenant.member.token))
      .expect(403);

    const deniedReply = await api(app)
      .post(`${projectMessagesPath()}/${pairRootId}/replies`)
      .set('x-request-id', 'msg-denied-reply')
      .set(bearer(tenant.member.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Not a member' } })
      .expect(403);
    expect(deniedReply.body.error.code).toBe('FORBIDDEN');
    const replyAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'msg-denied-reply', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(replyAudit?.metadata).toMatchObject({
      permission: 'ack.message.send',
      reason: 'CONVERSATION_MEMBERSHIP_MISSING',
    });

    // A room member with read permission sees it; without send permission they cannot reply.
    await api(app)
      .get(`${projectMessagesPath()}/${pairRootId}`)
      .set(bearer(tenant.viewer.token))
      .expect(200);
    await api(app)
      .post(`${projectMessagesPath()}/${pairRootId}/replies`)
      .set(bearer(tenant.viewer.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Viewer cannot reply' } })
      .expect(403);

    // Cross-tenant access is rejected at project scope.
    const crossTenant = await api(app)
      .get(`${projectMessagesPath()}/${state.rootMessageId}`)
      .set(bearer(tenants.b.admin.token));
    expect(crossTenant.status).toBe(403);
  });
});
