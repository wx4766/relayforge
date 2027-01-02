import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isSpanContextValid, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { REQUEST_ID_HEADER } from '@relayforge/ack-api';
import type { RequestWithId } from '../common/auth-principal';
import { runWithTraceContext, type SpanLinkContext } from './trace-context';
import { recordHttpRequest } from '../observability/metrics';
import { startSpan } from '../observability/tracing';
import {
  formatTraceparent,
  isHexTraceId,
  parseTraceparent,
  TRACEPARENT_HEADER,
} from '../observability/traceparent';

export type { RequestWithId } from '../common/auth-principal';

export const TRACE_ID_HEADER = 'x-trace-id';

const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Route template (low cardinality) once Express has matched the request. */
function routeOf(req: Request): string | undefined {
  const route = (req as Request & { route?: { path?: unknown } }).route;
  const routePath = typeof route?.path === 'string' ? route.path : undefined;
  if (!routePath) return undefined;
  const base = req.baseUrl ?? '';
  if (!base) return routePath;
  return `${base.replace(/\/+$/, '')}${routePath.startsWith('/') ? routePath : `/${routePath}`}`;
}

/**
 * Assigns a correlation ID to every request and establishes the trace context
 * (docs/architecture/04 §12, ADR-0013, RF-014).
 *
 * - `x-request-id`: accepted when well-formed, else generated.
 * - Trace id precedence: accepted `x-trace-id` → W3C `traceparent` trace id →
 *   the OpenTelemetry HTTP span's trace id (when an SDK is running) → request
 *   id (behaviour when telemetry is disabled).
 * - A well-formed `traceparent` (or a 32-hex `x-trace-id`) parents the HTTP
 *   server span so API spans join the caller's trace; a `traceparent` response
 *   header is emitted whenever a real span context exists.
 * - The HTTP span is finished on `finish`/`close` with route template, status
 *   code and duration; `relayforge.http.server.*` metrics are recorded once.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();
  const incomingRequestId = firstHeader(req.headers[REQUEST_ID_HEADER]);
  const requestId =
    incomingRequestId && SAFE_ID.test(incomingRequestId) ? incomingRequestId : randomUUID();
  const incomingTraceId = firstHeader(req.headers[TRACE_ID_HEADER]);
  const acceptedTraceId =
    incomingTraceId && SAFE_ID.test(incomingTraceId) ? incomingTraceId : undefined;

  let parent: SpanLinkContext | undefined = parseTraceparent(
    firstHeader(req.headers[TRACEPARENT_HEADER]),
  );
  if (!parent && isHexTraceId(acceptedTraceId)) {
    // Adopt a 32-hex legacy correlation id as the trace id of this request.
    parent = { traceId: acceptedTraceId, spanId: randomBytes(8).toString('hex'), traceFlags: 1 };
  }

  const span = startSpan(`HTTP ${req.method}`, {
    kind: SpanKind.SERVER,
    ...(parent ? { parent } : {}),
    attributes: {
      'http.request.method': req.method,
      'relayforge.request_id': requestId,
    },
  });
  const rawSpanContext = span.spanContext();
  const spanContext: SpanLinkContext | undefined = isSpanContextValid(rawSpanContext)
    ? {
        traceId: rawSpanContext.traceId,
        spanId: rawSpanContext.spanId,
        traceFlags: rawSpanContext.traceFlags,
      }
    : undefined;
  const traceId = acceptedTraceId ?? parent?.traceId ?? spanContext?.traceId ?? requestId;
  span.setAttribute('relayforge.trace_id', traceId);

  res.setHeader(REQUEST_ID_HEADER, requestId);
  res.setHeader(TRACE_ID_HEADER, traceId);
  if (spanContext) res.setHeader(TRACEPARENT_HEADER, formatTraceparent(spanContext));

  const request = req as RequestWithId;
  request.requestId = requestId;
  request.traceId = traceId;

  let completed = false;
  const complete = (aborted: boolean): void => {
    if (completed) return;
    completed = true;
    const statusCode = res.statusCode;
    const route = routeOf(req);
    span.setAttribute('http.response.status_code', statusCode);
    if (aborted) span.setAttribute('relayforge.http.aborted', true);
    if (statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    if (route) {
      span.setAttribute('http.route', route);
      span.updateName(`HTTP ${req.method} ${route}`);
    }
    span.end();
    recordHttpRequest({
      method: req.method,
      route: route ?? 'unmatched',
      statusCode,
      durationSeconds: (performance.now() - startedAt) / 1000,
    });
  };
  res.once('finish', () => complete(false));
  res.once('close', () => {
    // `close` also fires after `finish`; only treat an unfinished response as aborted.
    if (!res.writableEnded) complete(true);
  });

  runWithTraceContext({ traceId, requestId, ...(spanContext ? { spanContext } : {}), span }, () =>
    next(),
  );
}
