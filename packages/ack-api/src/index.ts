/**
 * ACK API baseline constants (docs/architecture/04 §12).
 * All endpoints are served under /api/v1 with JSON, OpenAPI contracts,
 * a unified error envelope and request tracing IDs.
 */

export const ACK_API_PREFIX = 'api/v1';
export const ACK_API_BASE_PATH = `/${ACK_API_PREFIX}`;
export const ACK_API_VERSION = '0.1.0';
export const REQUEST_ID_HEADER = 'x-request-id';

export function apiPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${ACK_API_BASE_PATH}${normalized === '/' ? '' : normalized}`;
}
