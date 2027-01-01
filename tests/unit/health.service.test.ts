import { describe, expect, it, vi } from 'vitest';
import type { ObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import type { GitHubService } from '../../applications/relayforge-engineering/backend/src/patches/github/github.service';
import type { PrismaService } from '../../applications/relayforge-engineering/backend/src/prisma/prisma.service';
import {
  HealthService,
  healthCheckTimeoutMs,
  workerHealthThresholds,
} from '../../applications/relayforge-engineering/backend/src/health/health.service';

interface PrismaMock {
  $queryRaw: ReturnType<typeof vi.fn>;
  outboxEvent: {
    groupBy: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    aggregate: ReturnType<typeof vi.fn>;
  };
  delivery: { groupBy: ReturnType<typeof vi.fn>; aggregate: ReturnType<typeof vi.fn> };
  inboxEntry: { count: ReturnType<typeof vi.fn>; findFirst: ReturnType<typeof vi.fn> };
  lease: { count: ReturnType<typeof vi.fn> };
}

function makePrisma(): PrismaMock {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ ok: 1 }]),
    outboxEvent: {
      groupBy: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      aggregate: vi.fn().mockResolvedValue({ _max: { processedAt: null } }),
    },
    delivery: {
      groupBy: vi.fn().mockResolvedValue([]),
      aggregate: vi.fn().mockResolvedValue({ _max: { deliveredAt: null } }),
    },
    inboxEntry: {
      count: vi.fn().mockResolvedValue(0),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    lease: { count: vi.fn().mockResolvedValue(0) },
  };
}

function makeHealth(
  options: {
    prisma?: PrismaMock;
    storage?: Partial<ObjectStorage>;
    github?: Partial<GitHubService>;
  } = {},
) {
  const prisma = options.prisma ?? makePrisma();
  const storage = {
    checkHealth: vi.fn().mockResolvedValue({ ok: true, versioning: 'Enabled' }),
    ...options.storage,
  };
  const github = {
    enabled: vi.fn().mockReturnValue(false),
    checkHealth: vi.fn().mockResolvedValue({ ok: true }),
    ...options.github,
  };
  const service = new HealthService(
    prisma as unknown as PrismaService,
    storage as unknown as ObjectStorage,
    github as unknown as GitHubService,
  );
  return { service, prisma, storage, github };
}

describe('health configuration helpers', () => {
  it('parses timeout and worker health thresholds with safe fallbacks', () => {
    expect(healthCheckTimeoutMs({})).toBe(2000);
    expect(healthCheckTimeoutMs({ HEALTH_CHECK_TIMEOUT_MS: '500' })).toBe(500);
    expect(healthCheckTimeoutMs({ HEALTH_CHECK_TIMEOUT_MS: '10' })).toBe(2000);
    expect(healthCheckTimeoutMs({ HEALTH_CHECK_TIMEOUT_MS: 'abc' })).toBe(2000);
    expect(workerHealthThresholds({})).toEqual({
      maxOutboxBacklog: 100,
      maxInboxAgeSeconds: 300,
    });
    expect(
      workerHealthThresholds({
        WORKER_HEALTH_MAX_BACKLOG: '25',
        WORKER_HEALTH_MAX_INBOX_AGE_SECONDS: '60',
      }),
    ).toEqual({ maxOutboxBacklog: 25, maxInboxAgeSeconds: 60 });
    expect(
      workerHealthThresholds({
        WORKER_HEALTH_MAX_BACKLOG: '-1',
        WORKER_HEALTH_MAX_INBOX_AGE_SECONDS: 'oops',
      }),
    ).toEqual({ maxOutboxBacklog: 100, maxInboxAgeSeconds: 300 });
  });
});

describe('HealthService', () => {
  it('reports readiness ok when the database and migrations are healthy', async () => {
    const { service, prisma } = makeHealth();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ ok: 1 }])
      .mockResolvedValueOnce([{ table: '_prisma_migrations' }])
      .mockResolvedValueOnce([{ count: 0 }]);
    const result = await service.readiness();
    expect(result.ready).toBe(true);
    expect(result.checks.database.status).toBe('ok');
    expect(result.checks.migrations.status).toBe('ok');
    expect(typeof result.checks.database.latencyMs).toBe('number');
  });

  it('reports readiness unavailable on database, migration table and unfinished migration failures', async () => {
    const dbDown = makeHealth({
      prisma: Object.assign(makePrisma(), {
        $queryRaw: vi.fn().mockRejectedValue(new Error('connection refused')),
      }),
    });
    const downResult = await dbDown.service.readiness();
    expect(downResult.ready).toBe(false);
    expect(downResult.checks.database).toMatchObject({
      status: 'error',
      detail: 'connection refused',
    });
    expect(downResult.checks.migrations.detail).toBe('database unavailable');

    const missingTable = makeHealth();
    missingTable.prisma.$queryRaw
      .mockResolvedValueOnce([{ ok: 1 }])
      .mockResolvedValueOnce([{ table: null }]);
    const missingResult = await missingTable.service.readiness();
    expect(missingResult.ready).toBe(false);
    expect(missingResult.checks.migrations).toMatchObject({
      status: 'error',
      detail: 'migrations table is missing',
    });

    const unfinished = makeHealth();
    unfinished.prisma.$queryRaw
      .mockResolvedValueOnce([{ ok: 1 }])
      .mockResolvedValueOnce([{ table: '_prisma_migrations' }])
      .mockResolvedValueOnce([{ count: 2 }]);
    const unfinishedResult = await unfinished.service.readiness();
    expect(unfinishedResult.ready).toBe(false);
    expect(unfinishedResult.checks.migrations.detail).toBe('unfinished migrations present');
  });

  it('reports dependency health separately and degrades on non-critical errors', async () => {
    const healthy = makeHealth({
      github: {
        enabled: vi.fn().mockReturnValue(true),
        checkHealth: vi.fn().mockResolvedValue({ ok: true }),
      },
    });
    const ok = await healthy.service.dependencies();
    expect(ok.status).toBe('ok');
    expect(ok.dependencies.database.status).toBe('ok');
    expect(ok.dependencies.objectStorage).toMatchObject({ status: 'ok', versioning: 'Enabled' });
    expect(ok.dependencies.github.status).toBe('ok');
    // GitHub probe result is cached briefly to avoid hammering the API on health scrapes.
    await healthy.service.dependencies();
    expect(healthy.github.checkHealth).toHaveBeenCalledTimes(1);

    const disabled = makeHealth();
    const disabledResult = await disabled.service.dependencies();
    expect(disabledResult.dependencies.github).toMatchObject({
      status: 'disabled',
      detail: 'GitHub integration is not configured',
    });

    const storageError = makeHealth({
      storage: { checkHealth: vi.fn().mockResolvedValue({ ok: false, detail: 'bucket missing' }) },
    });
    const degraded = await storageError.service.dependencies();
    expect(degraded.status).toBe('degraded');
    expect(degraded.dependencies.objectStorage).toMatchObject({
      status: 'error',
      detail: 'bucket missing',
    });

    const storageThrows = makeHealth({
      storage: { checkHealth: vi.fn().mockRejectedValue(new Error('network down')) },
    });
    expect((await storageThrows.service.dependencies()).dependencies.objectStorage).toMatchObject({
      status: 'error',
      detail: 'network down',
    });

    const githubError = makeHealth({
      github: {
        enabled: vi.fn().mockReturnValue(true),
        checkHealth: vi.fn().mockResolvedValue({ ok: false, detail: 'HTTP 401' }),
      },
    });
    expect((await githubError.service.dependencies()).dependencies.github).toMatchObject({
      status: 'error',
      detail: 'HTTP 401',
    });

    const githubThrows = makeHealth({
      github: {
        enabled: vi.fn().mockReturnValue(true),
        checkHealth: vi.fn().mockRejectedValue(new Error('timeout')),
      },
    });
    expect((await githubThrows.service.dependencies()).dependencies.github).toMatchObject({
      status: 'error',
      detail: 'timeout',
    });

    const dbDown = makeHealth({
      prisma: Object.assign(makePrisma(), {
        $queryRaw: vi.fn().mockRejectedValue(new Error('db down')),
      }),
    });
    const dbDownResult = await dbDown.service.dependencies();
    expect(dbDownResult.status).toBe('degraded');
    expect(dbDownResult.dependencies.database).toMatchObject({
      status: 'error',
      detail: 'db down',
    });
  });

  it('reports worker queue health, thresholds and degraded conditions', async () => {
    const ok = makeHealth();
    const okResult = await ok.service.workerHealth();
    expect(okResult).toMatchObject({
      status: 'ok',
      thresholds: { maxOutboxBacklog: 100, maxInboxAgeSeconds: 300 },
      worker: {
        outbox: {
          pending: 0,
          retry: 0,
          processing: 0,
          deadLetter: 0,
          oldestOpenAgeSeconds: null,
          lastProcessedAt: null,
        },
        delivery: {
          pending: 0,
          retry: 0,
          dispatching: 0,
          deadLetter: 0,
          lastDeliveredAt: null,
        },
        inbox: { pending: 0, oldestPendingAgeSeconds: null },
        leases: { active: 0, overdue: 0 },
        lastSuccessAt: null,
      },
    });

    const busy = makeHealth();
    const now = Date.now();
    busy.prisma.outboxEvent.groupBy.mockResolvedValue([
      { status: 'PENDING', _count: 120 },
      { status: 'RETRY', _count: { _all: 3 } },
      { status: 'PROCESSING', _count: 1 },
      { status: 'DEAD_LETTER', _count: 2 },
    ]);
    busy.prisma.outboxEvent.findFirst.mockResolvedValue({
      createdAt: new Date(now - 10_000),
    });
    busy.prisma.outboxEvent.aggregate.mockResolvedValue({
      _max: { processedAt: new Date(now - 5_000) },
    });
    busy.prisma.delivery.groupBy.mockResolvedValue([
      { status: 'PENDING', _count: 1 },
      { status: 'RETRY', _count: 2 },
      { status: 'DISPATCHING', _count: 1 },
      { status: 'DEAD_LETTER', _count: 3 },
    ]);
    busy.prisma.delivery.aggregate.mockResolvedValue({
      _max: { deliveredAt: new Date(now - 2_000) },
    });
    busy.prisma.inboxEntry.count.mockResolvedValue(4);
    busy.prisma.inboxEntry.findFirst.mockResolvedValue({ createdAt: new Date(now - 3_600_000) });
    busy.prisma.lease.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    const busyResult = await busy.service.workerHealth();
    expect(busyResult.status).toBe('degraded');
    expect(busyResult.worker).toMatchObject({
      outbox: {
        pending: 120,
        retry: 3,
        processing: 1,
        deadLetter: 2,
      },
      delivery: { pending: 1, retry: 2, dispatching: 1, deadLetter: 3 },
      inbox: { pending: 4 },
      leases: { active: 2, overdue: 1 },
    });
    expect(busy.prisma.inboxEntry.count).toHaveBeenCalledWith({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
    });
    expect(busy.prisma.inboxEntry.findFirst).toHaveBeenCalledWith({
      where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { createdAt: true },
    });
    expect(busyResult.worker?.inbox.oldestPendingAgeSeconds).toBeGreaterThanOrEqual(3599);
    expect(busyResult.worker?.outbox.oldestOpenAgeSeconds).toBeGreaterThanOrEqual(9);
    expect(busyResult.worker?.outbox.lastProcessedAt).not.toBeNull();
    expect(busyResult.worker?.delivery.lastDeliveredAt).not.toBeNull();
    expect(busyResult.worker?.lastSuccessAt).not.toBeNull();

    const lowerThreshold = await busy.service.workerHealth({ maxOutboxBacklog: 5 });
    expect(lowerThreshold.status).toBe('degraded');
    expect(lowerThreshold.thresholds?.maxOutboxBacklog).toBe(5);

    const laterDelivery = makeHealth();
    laterDelivery.prisma.outboxEvent.aggregate.mockResolvedValue({
      _max: { processedAt: new Date(now - 60_000) },
    });
    laterDelivery.prisma.delivery.aggregate.mockResolvedValue({
      _max: { deliveredAt: new Date(now - 1_000) },
    });
    const later = await laterDelivery.service.workerHealth();
    expect(later.worker?.lastSuccessAt).toBe(new Date(now - 1_000).toISOString());

    const unavailable = makeHealth();
    unavailable.prisma.outboxEvent.groupBy.mockRejectedValue(new Error('db unavailable'));
    const failed = await unavailable.service.workerHealth();
    expect(failed).toEqual({ status: 'unavailable', detail: 'db unavailable' });
  });
});
