import { describe, expect, it } from 'vitest';
import {
  ACK_SDK_PACKAGE,
  AckSdkConfigurationError,
  normalizeBaseUrl,
  resolveApiUrl,
} from './index';

describe('ack-sdk URL handling', () => {
  it('exposes package identity', () => {
    expect(ACK_SDK_PACKAGE).toBe('@relayforge/ack-sdk');
  });

  it('normalizes valid base URLs', () => {
    expect(normalizeBaseUrl('https://relayforge.example/api/v1/')).toBe(
      'https://relayforge.example/api/v1',
    );
    expect(normalizeBaseUrl(' http://localhost:3000 ')).toBe('http://localhost:3000');
  });

  it('rejects invalid base URLs', () => {
    expect(() => normalizeBaseUrl('not-a-url')).toThrow(AckSdkConfigurationError);
    expect(() => normalizeBaseUrl('ftp://relayforge.example')).toThrow(AckSdkConfigurationError);
    expect(() => normalizeBaseUrl('https://user:pass@relayforge.example')).toThrow(
      AckSdkConfigurationError,
    );
    expect(() => normalizeBaseUrl('https://relayforge.example/api?x=1')).toThrow(
      AckSdkConfigurationError,
    );
  });

  it('resolves API paths against the base URL', () => {
    const config = { baseUrl: 'https://relayforge.example/api/v1/' };
    expect(resolveApiUrl(config, '/health')).toBe('https://relayforge.example/api/v1/health');
    expect(resolveApiUrl(config, 'health')).toBe('https://relayforge.example/api/v1/health');
  });
});
