/**
 * ACK API baseline constants (docs/architecture/04 §12).
 * All endpoints are served under /api/v1 with JSON, OpenAPI contracts,
 * a unified error envelope and request tracing IDs.
 */

export const ACK_API_PREFIX = 'api/v1';
export const ACK_API_BASE_PATH = `/${ACK_API_PREFIX}`;
export const ACK_API_VERSION = '0.1.0';
export const REQUEST_ID_HEADER = 'x-request-id';
export const AUTHORIZATION_HEADER = 'authorization';
export const BEARER_PREFIX = 'Bearer ';

/** Machine-readable error codes used in the unified error envelope. */
export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function apiPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${ACK_API_BASE_PATH}${normalized === '/' ? '' : normalized}`;
}
