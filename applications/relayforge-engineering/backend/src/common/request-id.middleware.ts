import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { REQUEST_ID_HEADER } from '@relayforge/ack-api';
import type { RequestWithId } from '../common/auth-principal';
import { runWithTraceContext } from './trace-context';

export type { RequestWithId } from '../common/auth-principal';

export const TRACE_ID_HEADER = 'x-trace-id';

const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Assigns a correlation ID to every request and establishes the trace context
 * (docs/architecture/04 §12, ADR-0013). A well-formed `x-trace-id` is accepted
 * for cross-service correlation; otherwise the request id becomes the trace id.
 * Both ids are echoed in response headers and propagated to audit/outbox data.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incomingRequestId = firstHeader(req.headers[REQUEST_ID_HEADER]);
  const requestId =
    incomingRequestId && SAFE_ID.test(incomingRequestId) ? incomingRequestId : randomUUID();
  const incomingTraceId = firstHeader(req.headers[TRACE_ID_HEADER]);
  const traceId = incomingTraceId && SAFE_ID.test(incomingTraceId) ? incomingTraceId : requestId;
  const request = req as RequestWithId;
  request.requestId = requestId;
  request.traceId = traceId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  res.setHeader(TRACE_ID_HEADER, traceId);
  runWithTraceContext({ traceId, requestId }, () => next());
}
