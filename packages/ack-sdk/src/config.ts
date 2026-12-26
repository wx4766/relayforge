/**
 * ACK SDK baseline — configuration and URL helpers only.
 * Transport, authentication and resource clients are added in later milestones.
 */

export const ACK_SDK_PACKAGE = '@relayforge/ack-sdk';
export const ACK_SDK_VERSION = '0.1.0';

export interface AckClientConfig {
  /** Platform base URL including the API prefix, e.g. https://relayforge.example/api/v1 */
  baseUrl: string;
  /** Short-lived credential (never persisted in plaintext by the SDK). */
  token?: string;
  requestTimeoutMs?: number;
}

export class AckSdkConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AckSdkConfigurationError';
  }
}

/** Validates and normalizes a base URL: http(s) only, no query/hash, no trailing slash. */
export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AckSdkConfigurationError(`Invalid base URL: "${baseUrl}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AckSdkConfigurationError(`Unsupported protocol "${parsed.protocol}"`);
  }
  if (parsed.username || parsed.password) {
    throw new AckSdkConfigurationError('Credentials must not be embedded in the base URL');
  }
  if (parsed.search || parsed.hash) {
    throw new AckSdkConfigurationError('Base URL must not contain query or hash segments');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export function resolveApiUrl(config: AckClientConfig, path: string): string {
  const base = normalizeBaseUrl(config.baseUrl);
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix === '/' ? '' : suffix}`;
}
