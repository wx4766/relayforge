import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDateTime,
  formatTime,
  humanizeAction,
  shortId,
  summarizeMetadata,
  summarizePayload,
} from './format';

describe('console format helpers', () => {
  it('shortens identifiers and tolerates empty values', () => {
    expect(shortId('12345678-90ab-cdef')).toBe('12345678');
    expect(shortId('abc')).toBe('abc');
    expect(shortId(null)).toBe('—');
  });

  it('formats byte sizes compactly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(Number.NaN)).toBe('—');
  });

  it('formats local timestamps deterministically', () => {
    const iso = new Date(2026, 11, 27, 9, 5, 7).toISOString();
    expect(formatDateTime(iso)).toBe('2026-12-27 09:05');
    expect(formatTime(iso)).toBe('09:05:07');
    expect(formatDateTime(null)).toBe('—');
    expect(formatTime('not-a-date')).toBe('—');
  });

  it('humanizes known audit actions and keeps unknown actions intact', () => {
    expect(humanizeAction('relayforge.engineering.defect.classified')).toBe('记录定性结论');
    expect(humanizeAction('delivery.processed')).toBe('投递消息');
    expect(humanizeAction('delivery.acknowledged')).toBe('确认消息投递');
    expect(humanizeAction('project.membership.granted')).toBe('授予项目成员权限');
    expect(humanizeAction('custom.action')).toBe('custom.action');
  });

  it('summarizes metadata and payloads without dumping unbounded JSON', () => {
    expect(summarizeMetadata(null)).toBe('');
    expect(summarizeMetadata({ verdict: 'CONFIRMED', empty: null })).toBe('verdict: CONFIRMED');
    expect(summarizeMetadata({ rationale: 'x'.repeat(40) })).toContain('rationale:');
    expect(summarizePayload({ text: 'hello' })).toBe('hello');
    expect(summarizePayload({ requestedEvidence: ['a'] })).toContain('requestedEvidence');
    expect(summarizePayload(null)).toBe('');
  });
});
