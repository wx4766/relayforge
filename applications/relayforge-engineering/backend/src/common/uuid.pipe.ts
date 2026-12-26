import { BadRequestException, ParseUUIDPipe } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';

/** UUID path/query parameter pipe returning the unified validation error payload. */
export const UuidPipe = new ParseUUIDPipe({
  exceptionFactory: () =>
    new BadRequestException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Invalid identifier format',
    }),
});
