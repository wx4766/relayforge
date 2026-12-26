import { Injectable } from '@nestjs/common';

export interface LoginThrottleOptions {
  maxFailures: number;
  lockSeconds: number;
  now: () => number;
  /** Upper bound on tracked keys; expired entries are swept before evicting. */
  maxKeys?: number;
}

const DEFAULT_MAX_KEYS = 10_000;

function envPositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * In-memory failed-login throttling: once `maxFailures` failures occur within
 * the lock window for a key (normalized email), further attempts are rejected
 * with 429 until the window expires. A successful login resets the counter.
 */
export class FailureTracker {
  private readonly failures = new Map<string, number[]>();
  private readonly maxFailures: number;
  private readonly lockSeconds: number;
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(options: LoginThrottleOptions) {
    this.maxFailures = options.maxFailures;
    this.lockSeconds = options.lockSeconds;
    this.now = options.now;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.lockSeconds * 1000;
    const list = (this.failures.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    if (list.length === 0) this.failures.delete(key);
    else this.failures.set(key, list);
    return list;
  }

  /** Drops keys whose failures have all aged out; bounds memory under key spraying. */
  private sweep(now: number): void {
    const cutoff = now - this.lockSeconds * 1000;
    for (const [key, timestamps] of this.failures) {
      if (!timestamps.some((timestamp) => timestamp > cutoff)) {
        this.failures.delete(key);
      }
    }
  }

  isLocked(key: string): boolean {
    return this.recent(key).length >= this.maxFailures;
  }

  recordFailure(key: string): void {
    const now = this.now();
    if (!this.failures.has(key) && this.failures.size >= this.maxKeys) {
      this.sweep(now);
      // If the map is still full (many live keys), evict the oldest tracked key.
      while (this.failures.size >= this.maxKeys) {
        const oldest = this.failures.keys().next();
        if (oldest.done) break;
        this.failures.delete(oldest.value);
      }
    }
    const list = this.recent(key);
    list.push(now);
    this.failures.set(key, list);
  }

  reset(key: string): void {
    this.failures.delete(key);
  }
}

/** Nest-injectable service configured from AUTH_LOGIN_* environment variables. */
@Injectable()
export class LoginThrottleService extends FailureTracker {
  constructor() {
    super({
      maxFailures: envPositiveInt(process.env.AUTH_LOGIN_MAX_FAILURES, 5),
      lockSeconds: envPositiveInt(process.env.AUTH_LOGIN_LOCK_SECONDS, 900),
      now: Date.now,
    });
  }
}
