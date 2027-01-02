import { ValidateIf, type ValidationError } from 'class-validator';

export interface ValidationIssue {
  field: string;
  issues: string[];
}

function collect(errors: ValidationError[], parent: string, out: ValidationIssue[]): void {
  for (const error of errors) {
    const field = parent ? `${parent}.${error.property}` : error.property;
    if (error.constraints) {
      out.push({ field, issues: Object.values(error.constraints) });
    }
    if (error.children && error.children.length > 0) {
      collect(error.children, field, out);
    }
  }
}

/** Flattens nested class-validator errors into a stable `details.issues` array. */
export function flattenValidationErrors(errors: ValidationError[]): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  collect(errors, '', out);
  return out;
}

/**
 * Like class-validator's `@IsOptional()`, but only skips validation when the
 * property is `undefined`. An explicit JSON `null` is still validated by the
 * remaining decorators and therefore rejected with 400 instead of bypassing
 * validation and surfacing as a 500 persistence error or being stored as null.
 */
export function SkipIfUndefined(): PropertyDecorator {
  return ValidateIf((_object, value) => value !== undefined);
}
