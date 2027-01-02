import { Inject, Injectable, Optional } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { OBJECT_STORAGE, type ObjectStorage } from '../artifacts/storage/object-storage';
import { HEALTH_GITHUB_PROBE, type ExternalDependencyProbe } from './health-probe';
import { PrismaService } from '../prisma/prisma.service';
import type {
  DependencyCheck,
  ReadinessCheck,
  WorkerHealth,
  WorkerHealthThresholds,
} from './health.types';

const DEFAULT_CHECK_TIMEOUT_MS = 2000;
const GITHUB_PROBE_CACHE_MS = 30_000;

export function healthCheckTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env.HEALTH_CHECK_TIMEOUT_MS ?? DEFAULT_CHECK_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 100 ? Math.floor(parsed) : DEFAULT_CHECK_TIMEOUT_MS;
}

function thresholdFromEnv(
  key: string,
  fallback: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = Number(env[key] ?? fallback);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

export function workerHealthThresholds(
  env: NodeJS.ProcessEnv = process.env,
): WorkerHealthThresholds {
  return {
    maxOutboxBacklog: thresholdFromEnv('WORKER_HEALTH_MAX_BACKLOG', 100, env),
    maxInboxAgeSeconds: thresholdFromEnv('WORKER_HEALTH_MAX_INBOX_AGE_SECONDS', 300, env),
  };
}

interface ProbeOutcome<T> {
  value?: T;
  error?: string;
  latencyMs: number;
}

async function probe<T>(fn: () => Promise<T>, timeoutMs: number): Promise<ProbeOutcome<T>> {
  const startedAt = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('health check timed out')), timeoutMs);
      }),
    ]);
    return { value, latencyMs: Math.round((performance.now() - startedAt) * 100) / 100 };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function secondsSince(date: Date, now: Date): number {
  return Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
}

function countStatus(
  groups: ReadonlyArray<{ status: unknown; _count?: number | { _all?: number } }>,
  status: string,
): number {
  const group = groups.find((entry) => String(entry.status) === status);
  if (!group) return 0;
  if (typeof group._count === 'number') return group._count;
  return group._count?._all ?? 0;
}

function laterDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * Health orchestration for readiness, dependency diagnostics and worker queue
 * health (Phase 4). Only readiness (database + migration state) gates traffic;
 * object storage and GitHub are reported separately so a non-critical
 * dependency outage does not take the API out of rotation.
 */
@Injectable()
export class HealthService {
  private githubCache: { at: number; result: DependencyCheck } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Optional() @Inject(HEALTH_GITHUB_PROBE) private readonly github?: ExternalDependencyProbe,
  ) {}

  async readiness(): Promise<{
    ready: boolean;
    checks: { database: ReadinessCheck; migrations: ReadinessCheck };
  }> {
    const timeoutMs = healthCheckTimeoutMs();
    const database = await probe(() => this.prisma.$queryRaw`SELECT 1`, timeoutMs);
    if (database.error) {
      const failure = {
        status: 'error' as const,
        latencyMs: database.latencyMs,
        detail: database.error,
      };
      return {
        ready: false,
        checks: {
          database: failure,
          migrations: {
            status: 'error',
            latencyMs: database.latencyMs,
            detail: 'database unavailable',
          },
        },
      };
    }
    const migrations = await probe(async () => {
      const rows = await this.prisma.$queryRaw<{ table: string | null }[]>`
        SELECT to_regclass('public._prisma_migrations')::text AS "table"
      `;
      if (!rows[0]?.table) throw new Error('migrations table is missing');
      const incomplete = await this.prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL
      `;
      if ((incomplete[0]?.count ?? 0) > 0) throw new Error('unfinished migrations present');
      return true;
    }, timeoutMs);
    const failure = migrations.error;
    return {
      ready: !failure,
      checks: {
        database: { status: 'ok', latencyMs: database.latencyMs },
        migrations: failure
          ? { status: 'error', latencyMs: migrations.latencyMs, detail: failure }
          : { status: 'ok', latencyMs: migrations.latencyMs },
      },
    };
  }

  async dependencies(): Promise<{
    status: 'ok' | 'degraded';
    dependencies: {
      database: DependencyCheck;
      objectStorage: DependencyCheck;
      github: DependencyCheck;
    };
  }> {
    const timeoutMs = healthCheckTimeoutMs();
    const dbProbe = await probe(() => this.prisma.$queryRaw`SELECT 1`, timeoutMs);
    const database: DependencyCheck = dbProbe.error
      ? { status: 'error', latencyMs: dbProbe.latencyMs, detail: dbProbe.error }
      : { status: 'ok', latencyMs: dbProbe.latencyMs };

    const storageProbe = await probe(() => this.storage.checkHealth(), timeoutMs);
    let objectStorage: DependencyCheck;
    if (storageProbe.error || !storageProbe.value) {
      objectStorage = {
        status: 'error',
        latencyMs: storageProbe.latencyMs,
        detail: storageProbe.error ?? 'object storage probe failed',
      };
    } else {
      const health = storageProbe.value;
      objectStorage = {
        status: health.ok ? 'ok' : 'error',
        latencyMs: storageProbe.latencyMs,
        ...(health.detail ? { detail: health.detail } : {}),
        ...(typeof health.versioning === 'string' ? { versioning: health.versioning } : {}),
      };
    }

    const github = await this.probeGitHub(timeoutMs);
    const degraded =
      database.status === 'error' || objectStorage.status === 'error' || github.status === 'error';
    return {
      status: degraded ? 'degraded' : 'ok',
      dependencies: { database, objectStorage, github },
    };
  }

  private async probeGitHub(timeoutMs: number): Promise<DependencyCheck> {
    const github = this.github;
    if (!github || !github.enabled()) {
      return { status: 'disabled', detail: 'GitHub integration is not configured' };
    }
    const now = Date.now();
    if (this.githubCache && now - this.githubCache.at < GITHUB_PROBE_CACHE_MS) {
      return this.githubCache.result;
    }
    const outcome = await probe(() => github.checkHealth(), timeoutMs);
    let result: DependencyCheck;
    if (outcome.error || !outcome.value) {
      result = {
        status: 'error',
        latencyMs: outcome.latencyMs,
        detail: outcome.error ?? 'GitHub probe failed',
      };
    } else if (outcome.value.ok) {
      result = { status: 'ok', latencyMs: outcome.latencyMs };
    } else {
      result = {
        status: 'error',
        latencyMs: outcome.latencyMs,
        detail: outcome.value.detail ?? 'GitHub probe failed',
      };
    }
    this.githubCache = { at: now, result };
    return result;
  }

  async workerHealth(options: Partial<WorkerHealthThresholds> = {}): Promise<{
    status: 'ok' | 'degraded' | 'unavailable';
    worker?: WorkerHealth;
    thresholds?: WorkerHealthThresholds;
    detail?: string;
  }> {
    const defaults = workerHealthThresholds();
    const thresholds: WorkerHealthThresholds = {
      maxOutboxBacklog: options.maxOutboxBacklog ?? defaults.maxOutboxBacklog,
      maxInboxAgeSeconds: options.maxInboxAgeSeconds ?? defaults.maxInboxAgeSeconds,
    };
    const now = new Date();
    try {
      const [
        outboxGroups,
        oldestOutbox,
        lastOutbox,
        deliveryGroups,
        lastDelivery,
        inboxPending,
        oldestInbox,
        activeLeases,
        overdueLeases,
      ] = await Promise.all([
        this.prisma.outboxEvent.groupBy({ by: ['status'], _count: true }),
        this.prisma.outboxEvent.findFirst({
          where: { status: { in: ['PENDING', 'RETRY'] } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { createdAt: true },
        }),
        this.prisma.outboxEvent.aggregate({ _max: { processedAt: true } }),
        this.prisma.delivery.groupBy({ by: ['status'], _count: true }),
        this.prisma.delivery.aggregate({ _max: { deliveredAt: true } }),
        // Agent inboxes are the durable delivery queue (ack/process require an
        // AGENT actor). Human inbox rows are never acknowledged, so counting
        // them would mark the worker degraded forever.
        this.prisma.inboxEntry.count({
          where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
        }),
        this.prisma.inboxEntry.findFirst({
          where: { status: 'PENDING', recipient: { kind: 'AGENT' } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { createdAt: true },
        }),
        this.prisma.lease.count({ where: { status: 'ACTIVE' } }),
        this.prisma.lease.count({ where: { status: 'ACTIVE', expiresAt: { lte: now } } }),
      ]);

      const worker: WorkerHealth = {
        outbox: {
          pending: countStatus(outboxGroups, 'PENDING'),
          retry: countStatus(outboxGroups, 'RETRY'),
          processing: countStatus(outboxGroups, 'PROCESSING'),
          deadLetter: countStatus(outboxGroups, 'DEAD_LETTER'),
          oldestOpenAgeSeconds: oldestOutbox ? secondsSince(oldestOutbox.createdAt, now) : null,
          lastProcessedAt: lastOutbox._max.processedAt?.toISOString() ?? null,
        },
        delivery: {
          pending: countStatus(deliveryGroups, 'PENDING'),
          retry: countStatus(deliveryGroups, 'RETRY'),
          dispatching: countStatus(deliveryGroups, 'DISPATCHING'),
          deadLetter: countStatus(deliveryGroups, 'DEAD_LETTER'),
          lastDeliveredAt: lastDelivery._max.deliveredAt?.toISOString() ?? null,
        },
        inbox: {
          pending: inboxPending,
          oldestPendingAgeSeconds: oldestInbox ? secondsSince(oldestInbox.createdAt, now) : null,
        },
        leases: { active: activeLeases, overdue: overdueLeases },
        lastSuccessAt:
          laterDate(lastOutbox._max.processedAt, lastDelivery._max.deliveredAt)?.toISOString() ??
          null,
      };
      const degraded =
        worker.outbox.deadLetter + worker.delivery.deadLetter > 0 ||
        worker.outbox.pending + worker.outbox.retry > thresholds.maxOutboxBacklog ||
        (worker.inbox.oldestPendingAgeSeconds ?? 0) > thresholds.maxInboxAgeSeconds ||
        overdueLeases > 0;
      return { status: degraded ? 'degraded' : 'ok', worker, thresholds };
    } catch (error) {
      return {
        status: 'unavailable',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
