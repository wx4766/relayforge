import { HttpException, type HttpStatus } from '@nestjs/common';
import type { ErrorCode } from '@relayforge/ack-api';

/**
 * Builds an HttpException whose payload matches the unified error envelope
 * `{ error: { code, message, requestId, details? } }` once the global
 * exception filter adds the request id (docs/architecture/04 §12).
 */
export function apiError(
  status: HttpStatus,
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): HttpException {
  return new HttpException({ code, message, ...(details ? { details } : {}) }, status);
}
