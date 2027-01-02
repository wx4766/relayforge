import { OUTBOX_DEFAULTS } from '@relayforge/ack-core';
import { describe, expect, it } from 'vitest';
import { resolveWorkerLeaseSeconds } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';

describe('P0-02 worker lease duration', () => {
  it('defaults to the ack-core lease bound and accepts 5..300 seconds', () => {
    expect(OUTBOX_DEFAULTS.leaseSeconds).toBe(15);
    expect(resolveWorkerLeaseSeconds(undefined)).toBe(15);
    expect(resolveWorkerLeaseSeconds('')).toBe(15);
    expect(resolveWorkerLeaseSeconds('5')).toBe(5);
    expect(resolveWorkerLeaseSeconds('15')).toBe(15);
    expect(resolveWorkerLeaseSeconds('300')).toBe(300);
  });

  it('falls back on invalid or out-of-range values', () => {
    for (const value of ['0', '4', '301', '-10', '1.5', '15s', 'NaN', 'Infinity']) {
      expect(resolveWorkerLeaseSeconds(value), value).toBe(OUTBOX_DEFAULTS.leaseSeconds);
    }
  });
});
