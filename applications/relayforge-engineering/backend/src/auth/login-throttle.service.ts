import { Injectable } from '@nestjs/common';

export interface LoginThrottleOptions {
  maxFailures: number;
  lockSeconds: number;
  now: () => number;
}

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

  constructor(options: LoginThrottleOptions) {
    this.maxFailures = options.maxFailures;
    this.lockSeconds = options.lockSeconds;
    this.now = options.now;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.lockSeconds * 1000;
    const list = (this.failures.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    if (list.length === 0) this.failures.delete(key);
    else this.failures.set(key, list);
    return list;
  }

  isLocked(key: string): boolean {
    return this.recent(key).length >= this.maxFailures;
  }

  recordFailure(key: string): void {
    const list = this.recent(key);
    list.push(this.now());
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
