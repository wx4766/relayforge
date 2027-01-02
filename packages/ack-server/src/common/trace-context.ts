import { AsyncLocalStorage } from 'node:async_hooks';
import type { Span } from '@opentelemetry/api';

/** W3C-compatible identity of the active OpenTelemetry span, if tracing is running. */
export interface SpanLinkContext {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

export interface TraceContext {
  /** Business correlation id (x-trace-id); equals the OTel trace id when one exists. */
  traceId: string;
  requestId: string;
  /** Active span context used to parent child spans without relying on a global context manager. */
  spanContext?: SpanLinkContext;
  /** Active span object so infra layers (e.g. exception filter) can record exceptions on it. */
  span?: Span;
}

const storage = new AsyncLocalStorage<TraceContext>();

/** Runs `fn` with the request trace/correlation context bound to async resources. */
export function runWithTraceContext<T>(context: TraceContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentTraceContext(): TraceContext | undefined {
  return storage.getStore();
}

export function currentTraceId(): string | undefined {
  return storage.getStore()?.traceId;
}

export function currentSpanContext(): SpanLinkContext | undefined {
  return storage.getStore()?.spanContext;
}

export function currentSpan(): Span | undefined {
  return storage.getStore()?.span;
}
