import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface InboxPageBody {
  items: { id: string; status: string; messageId: string }[];
  limit: number;
  offset: number;
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}

describe.skipIf(!testDatabaseUrl)('P1 RF-009 inbox SQL cursor pagination and ACL pushdown', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;
  let conversationId: string;
  const messageIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    // Drain fixture backlog (announcement fan-out) and clear the agent's
    // fixture inbox entries so assertions only cover this test's conversation.
    await delivery.runOnce({ workerId: 'drain-fixture' });
    await prisma.inboxEntry.deleteMany({
      where: { recipientPrincipalId: tenant.agent.principalId },
    });
    const room = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Inbox pagination room',
        memberPrincipalIds: [tenant.agent.principalId],
      })
      .expect(201);
    conversationId = room.body.id as string;
    messageIds.length = 0;
    for (let index = 0; index < 5; index += 1) {
      const sent = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/conversations/${conversationId}/messages`)
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text: `page message ${index}` } })
        .expect(201);
      messageIds.push(sent.body.id as string);
    }
    await delivery.runOnce({ workerId: 'inbox-pagination' });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function fetchPage(query: string) {
    return api(app).get(`/api/v1/agents/me/inbox${query}`).set(bearer(tenant.agent.token));
  }

  it('pages through the durable inbox with a stable keyset cursor', async () => {
    const first = await fetchPage('?limit=2');
    expect(first.status).toBe(200);
    const page1 = first.body as InboxPageBody;
    expect(page1.items).toHaveLength(2);
    expect(page1.total).toBe(5);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.offset).toBe(0);

    const second = await fetchPage(`?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`);
    expect(second.status).toBe(200);
    const page2 = second.body as InboxPageBody;
    expect(page2.items).toHaveLength(2);
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).toBeTruthy();

    const third = await fetchPage(`?limit=2&cursor=${encodeURIComponent(page2.nextCursor!)}`);
    expect(third.status).toBe(200);
    const page3 = third.body as InboxPageBody;
    expect(page3.items).toHaveLength(1);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();

    const ids = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(5);
    expect(ids).toHaveLength(5);
    // Newest pages never repeat an item and returned items belong to the 5 sent messages.
    const messageIdSet = new Set(messageIds);
    for (const item of [...page1.items, ...page2.items, ...page3.items]) {
      expect(messageIdSet.has(item.messageId)).toBe(true);
    }

    // Legacy offset mode remains functional for older clients.
    const legacy = await fetchPage('?limit=2&offset=2');
    expect(legacy.status).toBe(200);
    expect((legacy.body as InboxPageBody).items).toHaveLength(2);
    expect((legacy.body as InboxPageBody).offset).toBe(2);
  });

  it('rejects malformed cursors and filters by receipt status in SQL', async () => {
    const invalid = await fetchPage('?cursor=not-a-valid-cursor');
    expect(invalid.status).toBe(400);

    // Acknowledge the first entry, then filter PENDING in the database.
    const first = await fetchPage('?limit=1');
    const firstItem = (first.body as InboxPageBody).items[0]!;
    await api(app)
      .post(`/api/v1/agents/me/inbox/${firstItem.id}/acknowledge`)
      .set(bearer(tenant.agent.token))
      .expect(200);
    const pending = await fetchPage('?status=PENDING&limit=10');
    const pendingPage = pending.body as InboxPageBody;
    expect(pendingPage.total).toBe(4);
    expect(pendingPage.items).toHaveLength(4);
    expect(pendingPage.items.every((item) => item.status === 'PENDING')).toBe(true);
    const acknowledged = await fetchPage('?status=ACKNOWLEDGED&limit=10');
    expect((acknowledged.body as InboxPageBody).total).toBe(1);
  });

  it('excludes entries whose recipient lost conversation access in the database query', async () => {
    const before = await fetchPage('?limit=10');
    expect((before.body as InboxPageBody).total).toBe(5);
    await prisma.conversationMember.updateMany({
      where: { conversationId, principalId: tenant.agent.principalId },
      data: { status: 'REMOVED', removedAt: new Date() },
    });
    const after = await fetchPage('?limit=10');
    expect(after.status).toBe(200);
    const body = after.body as InboxPageBody;
    expect(body.total).toBe(0);
    expect(body.items).toEqual([]);
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
  });

  it('enforces the conversation join-time history rule inside SQL pagination', async () => {
    // Re-joining later must hide messages created before the new joinedAt.
    await prisma.conversationMember.updateMany({
      where: { conversationId, principalId: tenant.agent.principalId },
      data: { joinedAt: new Date(Date.now() + 60_000) },
    });
    const hidden = await fetchPage('?limit=10');
    expect((hidden.body as InboxPageBody).total).toBe(0);
    expect((hidden.body as InboxPageBody).items).toEqual([]);
  });
});
