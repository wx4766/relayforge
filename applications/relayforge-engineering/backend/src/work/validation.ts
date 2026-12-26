import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';
import { apiError } from '../common/api-error';

/** Rejects JSON objects whose serialized size exceeds the ACK budget. */
export function assertJsonBudget(value: unknown, maxBytes: number, field: string): void {
  if (value === undefined) return;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${field} must be a JSON object`,
    );
  }
  const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (bytes > maxBytes) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${field} exceeds the ${maxBytes} byte limit`,
    );
  }
}

export function assertIdentifierName(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || !/^[a-z0-9][a-z0-9._:-]{2,127}$/.test(trimmed)) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${field} must be 3..128 characters of [a-z0-9._:-] starting with alphanumeric`,
    );
  }
  return trimmed;
}
