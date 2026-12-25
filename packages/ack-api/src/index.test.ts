import { describe, expect, it } from 'vitest';
import { ACK_API_BASE_PATH, ACK_API_PREFIX, apiPath } from './index';

describe('ack-api baseline', () => {
  it('uses the /api/v1 prefix', () => {
    expect(ACK_API_PREFIX).toBe('api/v1');
    expect(ACK_API_BASE_PATH).toBe('/api/v1');
  });

  it('builds API paths consistently', () => {
    expect(apiPath('/health')).toBe('/api/v1/health');
    expect(apiPath('health')).toBe('/api/v1/health');
    expect(apiPath('/')).toBe('/api/v1');
  });
});
