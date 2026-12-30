import type { INestApplication } from '@nestjs/common';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { PrismaService } from '../../applications/relayforge-engineering/backend/src/prisma/prisma.service';
import { ExecutionsService } from '../../applications/relayforge-engineering/backend/src/work/executions.service';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)(
  'Reliability: database disconnect and worker crash recovery',
  () => {
    let app: INestApplication;
    let prisma: TestDatabase;
    let tenant: TenantFixture;

    beforeAll(async () => {
      app = await createTestApp();
      prisma = createTestPrisma();
    });

    beforeEach(async () => {
      await resetDatabase(prisma);
      tenant = await seedTenantFixture(app, prisma, 'a');
    });

    afterAll(async () => {
      await app.close();
      await prisma.$disconnect();
    });

    it('returns an error without false success while the database rejects connections, then recovers', async () => {
      const beforeWorkItems = await prisma.workItem.count();
      const beforeAudit = await prisma.auditEvent.count({
        where: { action: AUDIT_ACTIONS.WORK_ITEM_CREATED },
      });
      const title = `db-outage-${Date.now()}`;
      const databaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.replace(/^\//, ''));
      const quoted = `"${databaseName.replace(/"/g, '""')}"`;

      // A privileged maintenance connection flips the database to reject new
      // connections and terminates existing pooled connections, simulating a
      // hard DB outage for the API process.
      // PostgreSQL refuses ALTER DATABASE ... ALLOW_CONNECTIONS on the database
      // the session is connected to, so the maintenance connection uses `postgres`.
      const maintenanceUrl = new URL(testDatabaseUrl);
      maintenanceUrl.pathname = '/postgres';
      const admin = new Client({ connectionString: maintenanceUrl.toString() });
      await admin.connect();
      let disabled = false;
      try {
        await admin.query(`ALTER DATABASE ${quoted} WITH ALLOW_CONNECTIONS false`);
        disabled = true;
        await admin.query(
          `SELECT pg_terminate_backend(pid)
             FROM pg_stat_activity
            WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [databaseName],
        );
        const failed = await api(app)
          .post(`/api/v1/projects/${tenant.projectId}/work-items`)
          .set(bearer(tenant.admin.token))
          .send({ title });
        expect(failed.status).toBeGreaterThanOrEqual(500);
        expect(failed.body).toMatchObject({
          error: { code: expect.stringMatching(/INTERNAL_ERROR|UNAVAILABLE/) },
        });
        expect(failed.body.id).toBeUndefined();
        // No "false success" header/body from a degraded path.
        expect(failed.body.error.requestId).toEqual(expect.any(String));
      } finally {
        if (disabled) {
          await admin.query(`ALTER DATABASE ${quoted} WITH ALLOW_CONNECTIONS true`);
        }
        // Drop the killed connection pools so both the API and test clients
        // reconnect cleanly to the re-enabled database (the API returned 5xx
        // while the outage lasted; no success was ever reported).
        await app
          .get(PrismaService)
          .$disconnect()
          .catch(() => undefined);
        await prisma.$disconnect().catch(() => undefined);
        await admin.end();
      }

      // Prisma reconnects lazily; no partial row or audit event survived the outage.
      expect(await prisma.workItem.count()).toBe(beforeWorkItems);
      expect(
        await prisma.auditEvent.count({ where: { action: AUDIT_ACTIONS.WORK_ITEM_CREATED } }),
      ).toBe(beforeAudit);

      const retry = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/work-items`)
        .set(bearer(tenant.admin.token))
        .send({ title });
      expect(retry.status).toBe(201);
      expect(await prisma.workItem.count()).toBe(beforeWorkItems + 1);
      expect(
        await prisma.auditEvent.count({ where: { action: AUDIT_ACTIONS.WORK_ITEM_CREATED } }),
      ).toBe(beforeAudit + 1);
    }, 30_000);

    it('reclaims stale outbox and delivery leases after a worker crash and delivers exactly once', async () => {
      const sent = await api(app)
        .post(
          `/api/v1/projects/${tenant.projectId}/conversations/${tenant.conversationId}/messages`,
        )
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text: 'crash recovery message' } });
      expect(sent.status).toBe(201);
      const messageId = sent.body.id as string;
      const outbox = await prisma.outboxEvent.findFirstOrThrow({
        where: { aggregateId: messageId, eventType: 'message.dispatch' },
      });

      // A worker claimed the event and crashed: PROCESSING with a stale lock and old token.
      await prisma.outboxEvent.update({
        where: { id: outbox.id },
        data: {
          status: 'PROCESSING',
          lockedAt: new Date(Date.now() - 3_600_000),
          lockedBy: 'crashed-worker',
          leaseToken: 'crashed-lease-token',
        },
      });
      const delivery = app.get(DeliveryService);
      const first = await delivery.runOnce({ workerId: 'recovery-worker-1' });
      expect(first.eventsProcessed).toBeGreaterThanOrEqual(1);
      const recovered = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outbox.id } });
      expect(recovered.status).toBe('DONE');
      expect(recovered.leaseToken).toBeNull();
      const deliveries = await prisma.delivery.findMany({ where: { messageId } });
      expect(deliveries.length).toBeGreaterThanOrEqual(1);
      for (const row of deliveries) {
        expect(row.status).toBe('DELIVERED');
        expect(await prisma.inboxEntry.count({ where: { deliveryId: row.id } })).toBe(1);
      }

      // A delivery worker crashed mid-dispatch before writing the inbox entry.
      const victim = deliveries[0]!;
      await prisma.inboxEntry.deleteMany({ where: { deliveryId: victim.id } });
      await prisma.delivery.update({
        where: { id: victim.id },
        data: {
          status: 'DISPATCHING',
          lockedAt: new Date(Date.now() - 3_600_000),
          lockedBy: 'crashed-worker',
          leaseToken: 'crashed-delivery-token',
          deliveredAt: null,
        },
      });
      const second = await delivery.runOnce({ workerId: 'recovery-worker-2' });
      expect(second.deliveriesProcessed).toBeGreaterThanOrEqual(1);
      const recoveredDelivery = await prisma.delivery.findUniqueOrThrow({
        where: { id: victim.id },
      });
      expect(recoveredDelivery.status).toBe('DELIVERED');
      expect(recoveredDelivery.leaseToken).toBeNull();
      expect(await prisma.inboxEntry.count({ where: { deliveryId: victim.id } })).toBe(1);
      // A follow-up cycle is a no-op: no duplicate inbox entries or re-delivery.
      const third = await delivery.runOnce({ workerId: 'recovery-worker-2' });
      expect(third.deliveriesProcessed).toBe(0);
      expect(await prisma.inboxEntry.count({ where: { deliveryId: victim.id } })).toBe(1);
    });

    it('expires an overdue execution lease and allows safe reclaim with a monotonically higher fencing token', async () => {
      const createdItem = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/work-items`)
        .set(bearer(tenant.admin.token))
        .send({ title: 'Lease expiry recovery item' });
      expect(createdItem.status).toBe(201);
      const workItemId = createdItem.body.id as string;
      const first = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/work-items/${workItemId}/executions`)
        .set(bearer(tenant.agent.token))
        .send({ leaseTtlSeconds: 600 });
      expect(first.status).toBe(201);
      const lease = await prisma.lease.findFirstOrThrow({
        where: { executionId: first.body.id as string },
      });
      await prisma.lease.update({
        where: { id: lease.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const executions = app.get(ExecutionsService);
      expect(await executions.expireDueLeases()).toBeGreaterThanOrEqual(1);
      expect((await prisma.lease.findUniqueOrThrow({ where: { id: lease.id } })).status).toBe(
        'EXPIRED',
      );

      // Stale fencing token from the expired execution cannot complete.
      const staleComplete = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/executions/${first.body.id as string}/complete`)
        .set(bearer(tenant.agent.token))
        .send({ fencingToken: first.body.lease.fencingToken as number, result: {} });
      expect(staleComplete.status).toBe(409);

      const reclaimed = await api(app)
        .post(`/api/v1/projects/${tenant.projectId}/work-items/${workItemId}/executions`)
        .set(bearer(tenant.agent.token))
        .send({ leaseTtlSeconds: 600 });
      expect(reclaimed.status).toBe(201);
      expect(reclaimed.body.lease.fencingToken).toBeGreaterThan(
        first.body.lease.fencingToken as number,
      );
      const complete = await api(app)
        .post(
          `/api/v1/projects/${tenant.projectId}/executions/${reclaimed.body.id as string}/complete`,
        )
        .set(bearer(tenant.agent.token))
        .send({
          fencingToken: reclaimed.body.lease.fencingToken as number,
          result: { recovered: true },
        });
      expect(complete.status).toBe(200);
      expect(complete.body.status).toBe('SUCCEEDED');
    });
  },
);
