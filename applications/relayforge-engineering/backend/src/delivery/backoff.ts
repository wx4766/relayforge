import { DELIVERY_RETRY_DEFAULTS } from '@relayforge/ack-core';

/**
 * Exponential backoff with a hard cap (ADR-0016). `attempt` is the 1-based
 * attempt that just failed: attempt 1 -> base, 2 -> 2*base, ... capped.
 */
export function deliveryRetryDelaySeconds(
  attempt: number,
  baseSeconds: number = DELIVERY_RETRY_DEFAULTS.baseDelaySeconds,
  maxSeconds: number = DELIVERY_RETRY_DEFAULTS.maxDelaySeconds,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = baseSeconds * 2 ** (safeAttempt - 1);
  return Math.min(maxSeconds, Math.max(baseSeconds, exponential));
}

const MAX_ERROR_LENGTH = 1000;

/** Truncates unexpected errors before they are stored or audited. */
export function truncateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.length > MAX_ERROR_LENGTH ? `${raw.slice(0, MAX_ERROR_LENGTH - 3)}...` : raw;
}
