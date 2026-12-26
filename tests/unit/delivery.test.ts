import { describe, expect, it } from 'vitest';
import {
  deliveryRetryDelaySeconds,
  truncateError,
} from '../../applications/relayforge-engineering/backend/src/delivery/backoff';
import { stableStringify } from '../../applications/relayforge-engineering/backend/src/common/idempotency.service';

describe('delivery retry backoff', () => {
  it('uses exponential delays and never exceeds the cap', () => {
    expect(deliveryRetryDelaySeconds(1)).toBe(5);
    expect(deliveryRetryDelaySeconds(2)).toBe(10);
    expect(deliveryRetryDelaySeconds(3)).toBe(20);
    expect(deliveryRetryDelaySeconds(4)).toBe(40);
    expect(deliveryRetryDelaySeconds(7)).toBe(300);
    expect(deliveryRetryDelaySeconds(100)).toBe(300);
  });

  it('normalizes invalid attempts and respects custom bounds', () => {
    expect(deliveryRetryDelaySeconds(0)).toBe(5);
    expect(deliveryRetryDelaySeconds(-3)).toBe(5);
    expect(deliveryRetryDelaySeconds(1.9)).toBe(5);
    expect(deliveryRetryDelaySeconds(2, 1, 3)).toBe(2);
    expect(deliveryRetryDelaySeconds(5, 1, 3)).toBe(3);
  });

  it('truncates long error messages to the stored limit', () => {
    const short = truncateError(new Error('boom'));
    expect(short).toBe('boom');
    const long = truncateError(new Error('x'.repeat(2000)));
    expect(long.length).toBe(1000);
    expect(long.endsWith('...')).toBe(true);
    expect(truncateError('plain failure')).toBe('plain failure');
  });
});

describe('idempotency request hashing helpers', () => {
  it('serializes objects deterministically regardless of key order', () => {
    const a = stableStringify({ b: 1, a: { d: [2, 1], c: undefined, e: 'x' } });
    const b = stableStringify({ a: { e: 'x', d: [2, 1] }, b: 1 });
    expect(a).toBe(b);
    expect(stableStringify({ a: 1, b: 2 })).not.toBe(stableStringify({ a: 1, b: 3 }));
    expect(stableStringify([1, { z: 1, y: 2 }])).toBe(stableStringify([1, { y: 2, z: 1 }]));
  });
});
