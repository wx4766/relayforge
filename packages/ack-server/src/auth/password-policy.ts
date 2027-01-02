import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';
import { apiError } from '../common/api-error';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function passwordPolicyIssues(password: string): string[] {
  const issues: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    issues.push(`password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    issues.push(`password must be at most ${PASSWORD_MAX_LENGTH} characters`);
  }
  if (!/[A-Za-z]/.test(password)) {
    issues.push('password must contain at least one letter');
  }
  if (!/[0-9]/.test(password)) {
    issues.push('password must contain at least one digit');
  }
  return issues;
}

export function assertPasswordPolicy(password: string): void {
  const issues = passwordPolicyIssues(password);
  if (issues.length > 0) {
    throw apiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'Password does not meet policy',
      { issues: issues.map((issue) => ({ field: 'password', issues: [issue] })) },
    );
  }
}
