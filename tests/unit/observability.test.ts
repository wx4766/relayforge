import { describe, expect, it } from 'vitest';
import {
  currentSpan,
  currentSpanContext,
  currentTraceContext,
  currentTraceId,
  runWithTraceContext,
} from '../../applications/relayforge-engineering/backend/src/common/trace-context';
import {
  formatTraceparent,
  isHexTraceId,
  parseTraceparent,
  traceIdFromTraceparent,
  TRACEPARENT_HEADER,
} from '../../applications/relayforge-engineering/backend/src/observability/traceparent';
import {
  isTelemetryStarted,
  resolveTelemetryConfig,
  shutdownTelemetry,
  startTelemetry,
  telemetryEnabled,
} from '../../applications/relayforge-engineering/backend/src/observability/telemetry';
import {
  currentTraceparent,
  withSpan,
} from '../../applications/relayforge-engineering/backend/src/observability/tracing';

const TRACE_A = '0123456789abcdef0123456789abcdef';
const SPAN_B = '0123456789abcdef';

describe('W3C traceparent helpers', () => {
  it('parses, formats and extracts valid trace context', () => {
    const parsed = parseTraceparent(`00-${TRACE_A}-${SPAN_B}-01`);
    expect(parsed).toEqual({ traceId: TRACE_A, spanId: SPAN_B, traceFlags: 1 });
    expect(parseTraceparent(`00-${TRACE_A}-${SPAN_B}-00`)).toMatchObject({ traceFlags: 0 });
    expect(formatTraceparent({ traceId: TRACE_A, spanId: SPAN_B, traceFlags: 1 })).toBe(
      `00-${TRACE_A}-${SPAN_B}-01`,
    );
    expect(formatTraceparent({ traceId: TRACE_A, spanId: SPAN_B, traceFlags: 0 })).toBe(
      `00-${TRACE_A}-${SPAN_B}-00`,
    );
    expect(formatTraceparent({ traceId: TRACE_A, spanId: SPAN_B, traceFlags: 0x1ff })).toBe(
      `00-${TRACE_A}-${SPAN_B}-ff`,
    );
    expect(parseTraceparent(` 00-${TRACE_A}-${SPAN_B}-01 `)).toEqual({
      traceId: TRACE_A,
      spanId: SPAN_B,
      traceFlags: 1,
    });
    expect(traceIdFromTraceparent(`00-${TRACE_A}-${SPAN_B}-01`)).toBe(TRACE_A);
    expect(TRACEPARENT_HEADER).toBe('traceparent');
  });

  it('rejects malformed, unsupported or all-zero headers', () => {
    const invalid = [
      undefined,
      '',
      `01-${TRACE_A}-${SPAN_B}-01`,
      `ff-${TRACE_A}-${SPAN_B}-01`,
      `00-${TRACE_A.toUpperCase()}-${SPAN_B}-01`,
      `00-${TRACE_A}-${SPAN_B}-1`,
      `00-${TRACE_A}-${SPAN_B}-01-extra`,
      `00-${'0'.repeat(32)}-${SPAN_B}-01`,
      `00-${TRACE_A}-${'0'.repeat(16)}-01`,
      `00-${TRACE_A}-short-01`,
    ];
    for (const header of invalid) {
      expect(parseTraceparent(header), String(header)).toBeUndefined();
    }
    expect(traceIdFromTraceparent('nope')).toBeUndefined();
    expect(parseTraceparent(`00-${TRACE_A}-${SPAN_B}-zz`)).toBeUndefined();
  });

  it('recognizes 32-hex trace ids', () => {
    expect(isHexTraceId(TRACE_A)).toBe(true);
    expect(isHexTraceId(undefined)).toBe(false);
    expect(isHexTraceId('trace-p25-0001')).toBe(false);
    expect(isHexTraceId('0'.repeat(32))).toBe(false);
    expect(isHexTraceId(TRACE_A.toUpperCase())).toBe(false);
  });
});

describe('telemetry configuration', () => {
  it('is disabled unless OTEL_ENABLED is truthy and not overridden by OTEL_SDK_DISABLED', () => {
    expect(telemetryEnabled({})).toBe(false);
    expect(telemetryEnabled({ OTEL_ENABLED: 'false' })).toBe(false);
    expect(telemetryEnabled({ OTEL_ENABLED: 'true' })).toBe(true);
    expect(telemetryEnabled({ OTEL_ENABLED: '1' })).toBe(true);
    expect(telemetryEnabled({ OTEL_ENABLED: '1', OTEL_SDK_DISABLED: 'true' })).toBe(false);
    expect(resolveTelemetryConfig({})).toBeNull();
  });

  it('resolves defaults and overrides from environment', () => {
    const defaults = resolveTelemetryConfig({ OTEL_ENABLED: 'true' });
    expect(defaults).toEqual({
      serviceName: 'relayforge-engineering-backend',
      environment: 'development',
      metricExportIntervalMs: 60000,
      prometheus: null,
      logs: true,
    });

    const custom = resolveTelemetryConfig(
      {
        OTEL_ENABLED: '1',
        OTEL_SERVICE_NAME: 'relayforge-engineering-worker',
        DEPLOYMENT_ENVIRONMENT: 'staging',
        NODE_ENV: 'production',
        OTEL_METRIC_EXPORT_INTERVAL: '15000',
        OTEL_METRICS_PROMETHEUS_PORT: '9464',
        OTEL_METRICS_PROMETHEUS_HOST: '127.0.0.1',
        OTEL_METRICS_PROMETHEUS_ENDPOINT: '/internal/metrics',
      },
      'fallback-name',
    );
    expect(custom).toEqual({
      serviceName: 'relayforge-engineering-worker',
      environment: 'staging',
      metricExportIntervalMs: 15000,
      prometheus: { port: 9464, host: '127.0.0.1', endpoint: '/internal/metrics' },
      logs: true,
    });

    const fallback = resolveTelemetryConfig(
      {
        OTEL_ENABLED: 'true',
        NODE_ENV: 'test',
        OTEL_METRIC_EXPORT_INTERVAL: '10',
        OTEL_METRICS_PROMETHEUS_PORT: 'not-a-port',
      },
      'custom-default',
    );
    expect(fallback).toEqual({
      serviceName: 'custom-default',
      environment: 'test',
      metricExportIntervalMs: 60000,
      prometheus: null,
      logs: true,
    });

    expect(resolveTelemetryConfig({ OTEL_ENABLED: 'true', OTEL_LOGS_ENABLED: 'false' })?.logs).toBe(
      false,
    );
    expect(resolveTelemetryConfig({ OTEL_ENABLED: 'true', OTEL_LOGS_ENABLED: '0' })?.logs).toBe(
      false,
    );

    expect(
      resolveTelemetryConfig({
        OTEL_ENABLED: 'true',
        OTEL_METRIC_EXPORT_INTERVAL: 'not-a-number',
        OTEL_METRICS_PROMETHEUS_PORT: '70000',
      })?.prometheus,
    ).toBeNull();
    expect(
      resolveTelemetryConfig({ OTEL_ENABLED: 'true', OTEL_METRICS_PROMETHEUS_PORT: '' })
        ?.prometheus,
    ).toBeNull();
  });

  it('does not start an SDK when disabled and shutdown is a safe no-op', async () => {
    expect(startTelemetry({ env: {}, defaultServiceName: 'x' })).toBe(false);
    expect(isTelemetryStarted()).toBe(false);
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });
});

describe('tracing helpers without an SDK', () => {
  it('runs withSpan transparently and exposes the trace context accessors', async () => {
    const result = await withSpan('noop.test', { attributes: { a: 1 } }, (span) => {
      expect(span.isRecording()).toBe(false);
      return 'value';
    });
    expect(result).toBe('value');
    await expect(
      withSpan('noop.error', {}, () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(currentTraceContext()).toBeUndefined();
    expect(currentTraceId()).toBeUndefined();
    expect(currentSpanContext()).toBeUndefined();
    expect(currentSpan()).toBeUndefined();
    expect(currentTraceparent()).toBeUndefined();

    const observed = runWithTraceContext({ traceId: 'trace-1', requestId: 'req-1' }, () => ({
      traceId: currentTraceId(),
      requestId: currentTraceContext()?.requestId,
    }));
    expect(observed).toEqual({ traceId: 'trace-1', requestId: 'req-1' });
  });
});
