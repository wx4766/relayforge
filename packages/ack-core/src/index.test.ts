import { describe, expect, it } from 'vitest';
import {
  ACK_CORE_LAYERS,
  ACK_CORE_PACKAGE,
  ACK_CORE_VERSION,
  ACK_MESSAGE_INTENTS,
  DELIVERY_STATUSES,
} from './index';

describe('ack-core baseline exports', () => {
  it('exposes package identity', () => {
    expect(ACK_CORE_PACKAGE).toBe('@relayforge/ack-core');
    expect(ACK_CORE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('declares unique generic layers', () => {
    expect(ACK_CORE_LAYERS.length).toBe(17);
    expect(new Set(ACK_CORE_LAYERS).size).toBe(ACK_CORE_LAYERS.length);
    expect(ACK_CORE_LAYERS).toContain('identity');
    expect(ACK_CORE_LAYERS).toContain('decision');
  });

  it('declares the ACK generic message intents without domain-specific values', () => {
    expect(ACK_MESSAGE_INTENTS).toEqual([
      'REQUEST',
      'RESPONSE',
      'NOTIFY',
      'HANDOFF',
      'CLARIFICATION',
      'APPROVAL_REQUEST',
      'DECISION',
      'ARTIFACT_PUBLISHED',
    ]);
  });

  it('declares seven delivery statuses', () => {
    expect(DELIVERY_STATUSES).toHaveLength(7);
    expect(DELIVERY_STATUSES[0]).toBe('PENDING');
    expect(DELIVERY_STATUSES[6]).toBe('DEAD_LETTER');
  });
});
