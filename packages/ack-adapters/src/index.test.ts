import { describe, expect, it } from 'vitest';
import { ACK_ADAPTER_KINDS } from './index';

describe('ack-adapters baseline', () => {
  it('declares the five adapter kinds from the architecture baseline', () => {
    expect(ACK_ADAPTER_KINDS).toEqual(['a2a', 'http', 'webhook', 'connector', 'mcp']);
  });
});
