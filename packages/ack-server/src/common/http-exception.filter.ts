import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ERROR_CODES, type ErrorCode } from '@relayforge/ack-api';
import type { Response } from 'express';
import type { RequestWithId } from './auth-principal';
import { currentSpan } from './trace-context';

interface NormalizedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

function defaultCode(status: number): ErrorCode {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return ERROR_CODES.VALIDATION_ERROR;
    case HttpStatus.UNAUTHORIZED:
      return ERROR_CODES.UNAUTHORIZED;
    case HttpStatus.FORBIDDEN:
      return ERROR_CODES.FORBIDDEN;
    case HttpStatus.NOT_FOUND:
      return ERROR_CODES.NOT_FOUND;
    case HttpStatus.CONFLICT:
      return ERROR_CODES.CONFLICT;
    case HttpStatus.TOO_MANY_REQUESTS:
      return ERROR_CODES.TOO_MANY_REQUESTS;
    default:
      return status >= 500 ? ERROR_CODES.INTERNAL_ERROR : ERROR_CODES.VALIDATION_ERROR;
  }
}

function defaultMessage(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'Bad request';
    case HttpStatus.UNAUTHORIZED:
      return 'Authentication required';
    case HttpStatus.FORBIDDEN:
      return 'Access denied';
    case HttpStatus.NOT_FOUND:
      return 'Resource not found';
    case HttpStatus.CONFLICT:
      return 'Request conflicts with the current state of the resource';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'Too many requests';
    default:
      return status >= 500 ? 'Internal server error' : 'Request failed';
  }
}

function normalize(exception: unknown): NormalizedError {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    if (typeof response === 'string') {
      return { status, code: defaultCode(status), message: response };
    }
    if (response && typeof response === 'object') {
      const body = response as Record<string, unknown>;
      const code = typeof body.code === 'string' ? (body.code as ErrorCode) : defaultCode(status);
      let message = defaultMessage(status);
      let details: Record<string, unknown> | undefined;
      if (typeof body.message === 'string') {
        message = body.message;
      } else if (Array.isArray(body.message)) {
        message = 'Request validation failed';
        details = { issues: body.message };
      }
      if (body.details && typeof body.details === 'object') {
        details = body.details as Record<string, unknown>;
      }
      return { status, code, message, ...(details ? { details } : {}) };
    }
    return { status, code: defaultCode(status), message: defaultMessage(status) };
  }

  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (exception.code === 'P2002') {
      return {
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.CONFLICT,
        message: 'Resource already exists',
      };
    }
    if (exception.code === 'P2025') {
      return {
        status: HttpStatus.NOT_FOUND,
        code: ERROR_CODES.NOT_FOUND,
        message: 'Resource not found',
      };
    }
    if (exception.code === 'P2003') {
      return {
        status: HttpStatus.CONFLICT,
        code: ERROR_CODES.CONFLICT,
        message: 'Related resource constraint failed',
      };
    }
  }

  // Body parser / framework errors that carry an HTTP status but are not HttpException.
  const candidate = exception as { status?: unknown; statusCode?: unknown } | null;
  const maybeStatus =
    typeof candidate?.status === 'number'
      ? candidate.status
      : typeof candidate?.statusCode === 'number'
        ? candidate.statusCode
        : undefined;
  if (maybeStatus && maybeStatus >= 400 && maybeStatus < 500) {
    return {
      status: maybeStatus,
      code: defaultCode(maybeStatus),
      message: defaultMessage(maybeStatus),
    };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: 'Internal server error',
  };
}

/**
 * Global exception filter producing the documented error envelope
 * `{ error: { code, message, requestId, details? } }` for every failure path.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<RequestWithId>();
    const requestId =
      typeof req?.requestId === 'string' && req.requestId.length > 0 ? req.requestId : 'unknown';
    const error = normalize(exception);

    if (error.status >= 500) {
      const span = currentSpan();
      if (span?.isRecording()) {
        span.recordException(exception instanceof Error ? exception : String(exception));
      }
      this.logger.error(
        `${req?.method ?? '?'} ${req?.originalUrl ?? '?'} failed with ${error.status} (${requestId})${
          typeof req?.traceId === 'string' && req.traceId.length > 0 ? ` trace=${req.traceId}` : ''
        }`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    if (res.headersSent) return;
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        requestId,
        ...(error.details ? { details: error.details } : {}),
      },
    });
  }
}
