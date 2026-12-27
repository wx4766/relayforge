import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from './sha256';

describe('artifact hashing helper', () => {
  it('matches node sha256 for text and binary input', async () => {
    const text = new TextEncoder().encode('checkout stack log');
    const expected = createHash('sha256').update(text).digest('hex');
    expect(await sha256Hex(text)).toBe(expected);
    expect(await sha256Hex(text.buffer.slice(0))).toBe(expected);
  });
});
