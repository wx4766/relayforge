import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { REQUEST_ID_HEADER } from '@relayforge/ack-api';
import type { RequestWithId } from '../common/auth-principal';

export type { RequestWithId } from '../common/auth-principal';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Assigns a correlation ID to every request. Accepts a caller-supplied
 * x-request-id only when it is well-formed; otherwise generates a UUID and
 * echoes the final value in the response header (docs/architecture/04 §12).
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  const requestId = candidate && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();
  (req as RequestWithId).requestId = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  next();
}
