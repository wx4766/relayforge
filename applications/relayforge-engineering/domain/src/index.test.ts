import { describe, expect, it } from 'vitest';
import {
  DOMAIN_PACK_ACK_COMPATIBILITY,
  DOMAIN_PACK_ID,
  DOMAIN_PACK_VERSION,
  ENGINEERING_ARTIFACT_TYPES,
  ENGINEERING_DECISION_TYPES,
} from './index';

describe('relayforge-engineering domain pack baseline', () => {
  it('declares its manifest identity', () => {
    expect(DOMAIN_PACK_ID).toBe('relayforge-engineering');
    expect(DOMAIN_PACK_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(DOMAIN_PACK_ACK_COMPATIBILITY).toBe('>=0.1.0 <0.2.0');
  });

  it('declares the four baseline artifact types', () => {
    expect(ENGINEERING_ARTIFACT_TYPES).toHaveLength(4);
    expect(ENGINEERING_ARTIFACT_TYPES).toContain('relayforge.engineering.patch');
  });

  it('declares merge authorization as a decision type', () => {
    expect(ENGINEERING_DECISION_TYPES).toContain('relayforge.engineering.merge-authorization');
  });
});
