import { describe, expect, it } from 'vitest';
import { canClassifyDefect, isTerminalDefectStatus, nextDefectStatuses } from './transitions';

describe('console domain mirrors', () => {
  it('suggests only allowed next statuses', () => {
    expect(nextDefectStatuses('SUSPECTED')).toEqual(['EVIDENCE_COLLECTION']);
    expect(nextDefectStatuses('EVIDENCE_COLLECTION')).toEqual(['INVESTIGATING']);
    expect(nextDefectStatuses('NEED_MORE_EVIDENCE')).toEqual([
      'EVIDENCE_COLLECTION',
      'INVESTIGATING',
    ]);
    expect(nextDefectStatuses('CONFIRMED')).toEqual([]);
  });

  it('allows classification only after investigation', () => {
    expect(canClassifyDefect('INVESTIGATING')).toBe(true);
    expect(canClassifyDefect('NEED_MORE_EVIDENCE')).toBe(true);
    expect(canClassifyDefect('EVIDENCE_COLLECTION')).toBe(false);
    expect(canClassifyDefect('SUSPECTED')).toBe(false);
  });

  it('marks classified statuses as terminal', () => {
    expect(isTerminalDefectStatus('CONFIRMED')).toBe(true);
    expect(isTerminalDefectStatus('NOT_A_DEFECT')).toBe(true);
    expect(isTerminalDefectStatus('DUPLICATE')).toBe(true);
    expect(isTerminalDefectStatus('INVESTIGATING')).toBe(false);
  });
});
