import type { SpanLinkContext } from '../common/trace-context';

export const TRACEPARENT_HEADER = 'traceparent';

const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

/**
 * Parses a W3C `traceparent` header (`00-<32 hex>-<16 hex>-<2 hex>`).
 * Returns undefined for malformed, all-zero, unsupported-version or
 * non-lowercase values so callers fail open to a fresh root trace.
 */
export function parseTraceparent(header: string | undefined): SpanLinkContext | undefined {
  if (!header) return undefined;
  const match = TRACEPARENT_PATTERN.exec(header.trim());
  if (!match) return undefined;
  const traceId = match[1] as string;
  const spanId = match[2] as string;
  const flags = match[3] as string;
  if (traceId === ZERO_TRACE_ID || spanId === ZERO_SPAN_ID) return undefined;
  return { traceId, spanId, traceFlags: Number.parseInt(flags, 16) };
}

export function formatTraceparent(span: SpanLinkContext): string {
  const flags = (span.traceFlags & 0xff).toString(16).padStart(2, '0');
  return `00-${span.traceId}-${span.spanId}-${flags}`;
}

/** True when `value` is a syntactically valid 32-hex trace id (non-zero). */
export function isHexTraceId(value: string | undefined): value is string {
  return typeof value === 'string' && TRACE_ID_PATTERN.test(value) && value !== ZERO_TRACE_ID;
}

/** Extracts the trace id from a `traceparent` header, if valid. */
export function traceIdFromTraceparent(header: string | undefined): string | undefined {
  return parseTraceparent(header)?.traceId;
}
