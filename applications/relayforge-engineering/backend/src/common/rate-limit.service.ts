import { Global, Injectable, Module } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';

export interface RateLimitDecision {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Reads a positive integer environment setting at call time (testable, hot-reloadable). */
export function positiveEnv(name: string, fallback: number): number {
  return positiveInt(process.env[name], fallback);
}

/**
 * PostgreSQL-backed fixed-window rate limiter shared by every API instance
 * (RF-010). Counters are updated with a single atomic upsert so concurrent
 * requests across replicas observe a consistent total. Keys are hashed so no
 * raw email address or credential id is stored in the bucket table.
 */
@Injectable()
export class RateLimitService {
  constructor(private readonly prisma: PrismaService) {}

  static opaqueKey(prefix: string, ...parts: string[]): string {
    const digest = createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex');
    return `${prefix}:${digest.slice(0, 48)}`;
  }

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision> {
    const safeKey = key.length > 200 ? `h:${createHash('sha256').update(key).digest('hex')}` : key;
    const rows = await this.prisma.$queryRaw<{ count: number; retryAfterSeconds: number }[]>`
      INSERT INTO "rate_limit_buckets" ("key", "window_started_at", "count", "expires_at")
      VALUES (${safeKey}, NOW(), 1, NOW() + make_interval(secs => ${windowSeconds}))
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "rate_limit_buckets"."expires_at" <= NOW() THEN 1
          ELSE "rate_limit_buckets"."count" + 1
        END,
        "window_started_at" = CASE
          WHEN "rate_limit_buckets"."expires_at" <= NOW() THEN NOW()
          ELSE "rate_limit_buckets"."window_started_at"
        END,
        "expires_at" = CASE
          WHEN "rate_limit_buckets"."expires_at" <= NOW() THEN NOW() + make_interval(secs => ${windowSeconds})
          ELSE "rate_limit_buckets"."expires_at"
        END
      RETURNING "count",
        GREATEST(1, EXTRACT(EPOCH FROM ("expires_at" - NOW()))::int) AS "retryAfterSeconds"
    `;
    const row = rows[0] ?? { count: 1, retryAfterSeconds: windowSeconds };
    const count = Number(row.count);
    return {
      allowed: count <= limit,
      count,
      limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: Number(row.retryAfterSeconds),
    };
  }

  async peek(key: string): Promise<{ count: number; retryAfterSeconds: number } | null> {
    const safeKey = key.length > 200 ? `h:${createHash('sha256').update(key).digest('hex')}` : key;
    const rows = await this.prisma.$queryRaw<{ count: number; retryAfterSeconds: number }[]>`
      SELECT "count",
        GREATEST(1, EXTRACT(EPOCH FROM ("expires_at" - NOW()))::int) AS "retryAfterSeconds"
      FROM "rate_limit_buckets"
      WHERE "key" = ${safeKey} AND "expires_at" > NOW()
    `;
    const row = rows[0];
    if (!row) return null;
    return { count: Number(row.count), retryAfterSeconds: Number(row.retryAfterSeconds) };
  }

  async reset(key: string): Promise<void> {
    const safeKey = key.length > 200 ? `h:${createHash('sha256').update(key).digest('hex')}` : key;
    await this.prisma.rateLimitBucket.deleteMany({ where: { key: safeKey } });
  }

  /** Deletes expired buckets; safe to call from the worker every cycle. */
  async sweepExpired(now: Date = new Date()): Promise<number> {
    const result = await this.prisma.rateLimitBucket.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return result.count;
  }
}

@Global()
@Module({
  providers: [RateLimitService],
  exports: [RateLimitService],
})
export class RateLimitModule {}
