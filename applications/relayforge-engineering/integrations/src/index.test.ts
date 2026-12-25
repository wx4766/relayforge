import { describe, expect, it } from 'vitest';
import { ENGINEERING_INTEGRATION_KINDS, PROTECTED_MERGE_ACTION } from './index';

describe('relayforge-engineering integrations baseline', () => {
  it('declares git and ci integration kinds', () => {
    expect(ENGINEERING_INTEGRATION_KINDS).toEqual(['git', 'ci']);
  });

  it('uses the manifest permission name for protected merges', () => {
    expect(PROTECTED_MERGE_ACTION).toBe('relayforge.engineering.merge.execute');
  });
});
