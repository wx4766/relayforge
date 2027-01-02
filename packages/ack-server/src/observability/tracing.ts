import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  isSpanContextValid,
  trace,
  type Attributes,
  type Span,
} from '@opentelemetry/api';
import {
  currentSpanContext,
  currentTraceContext,
  runWithTraceContext,
  type SpanLinkContext,
  type TraceContext,
} from '../common/trace-context';
import { formatTraceparent } from './traceparent';

export const TRACER_NAME = 'relayforge';
export const TRACER_VERSION = '0.1.0';

export interface StartSpanOptions {
  kind?: SpanKind;
  attributes?: Attributes;
  /** Explicit parent (e.g. parsed from a persisted traceparent) instead of the ambient context. */
  parent?: SpanLinkContext;
}

function spanLinkOf(span: Span): SpanLinkContext | undefined {
  const spanContext = span.spanContext();
  if (!isSpanContextValid(spanContext)) return undefined;
  return {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    traceFlags: spanContext.traceFlags,
  };
}

/** W3C traceparent of the active span, when tracing is running. */
export function currentTraceparent(): string | undefined {
  const spanContext = currentSpanContext();
  return spanContext ? formatTraceparent(spanContext) : undefined;
}

/**
 * Starts a span parented to the explicit `parent` or, failing that, the span
 * recorded in the RelayForge async trace context. Parent linkage is passed
 * directly to the tracer, so it works with the API's no-op context manager and
 * with any SDK `ContextManager` without depending on a global propagator.
 */
export function startSpan(name: string, options: StartSpanOptions = {}): Span {
  const tracer = trace.getTracer(TRACER_NAME, TRACER_VERSION);
  const parent = options.parent ?? currentSpanContext();
  const parentContext = parent
    ? trace.setSpanContext(ROOT_CONTEXT, {
        traceId: parent.traceId,
        spanId: parent.spanId,
        traceFlags: parent.traceFlags,
        isRemote: false,
      })
    : ROOT_CONTEXT;
  return tracer.startSpan(
    name,
    {
      kind: options.kind ?? SpanKind.INTERNAL,
      ...(options.attributes ? { attributes: options.attributes } : {}),
      root: !parent,
    },
    parentContext,
  );
}

/**
 * Binds `span` as the active span for `fn`. When tracing is disabled and no
 * store exists, `fn` runs without creating a store so no-SDK behaviour is
 * identical to before telemetry was introduced.
 */
export function runWithSpanStore<T>(span: Span, fn: () => T): T {
  const link = spanLinkOf(span);
  const store = currentTraceContext();
  if (!store && !link) return fn();
  const base: TraceContext = store
    ? { ...store }
    : { traceId: link ? link.traceId : '', requestId: '' };
  const next: TraceContext = {
    ...base,
    traceId: base.traceId || (link ? link.traceId : ''),
    ...(link ? { spanContext: link } : {}),
    span,
  };
  return runWithTraceContext(next, fn);
}

/**
 * Runs `fn` inside a span. Failures are recorded on the span and re-thrown;
 * the span always ends, and the previous async trace context is restored.
 */
export async function withSpan<T>(
  name: string,
  options: StartSpanOptions,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const span = startSpan(name, options);
  return runWithSpanStore(span, async () => {
    try {
      return await fn(span);
    } catch (error) {
      if (span.isRecording()) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    } finally {
      span.end();
    }
  });
}
