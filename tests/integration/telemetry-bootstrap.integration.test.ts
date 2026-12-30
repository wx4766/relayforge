import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { logs, metrics, trace } from '@opentelemetry/api';
import {
  isTelemetryStarted,
  shutdownTelemetry,
  startTelemetry,
} from '../../applications/relayforge-engineering/backend/src/observability/telemetry';

const ENV_KEYS = [
  'OTEL_ENABLED',
  'OTEL_SDK_DISABLED',
  'OTEL_SERVICE_NAME',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_METRIC_EXPORT_INTERVAL',
  'OTEL_METRICS_PROMETHEUS_PORT',
  'OTEL_METRICS_PROMETHEUS_HOST',
] as const;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

interface OtlpHit {
  url: string;
  contentType: string;
  bytes: number;
}

/**
 * Real SDK bootstrap check (RF-014): starts the OpenTelemetry SDK against a
 * local OTLP/HTTP stub and the Prometheus scrape endpoint, then verifies both
 * egress paths actually receive telemetry produced through the OTel API.
 */
describe('OpenTelemetry SDK bootstrap', () => {
  const stub = createServer();
  const hits: OtlpHit[] = [];
  const saved = new Map<string, string | undefined>();
  let previousGlobalError: unknown;

  beforeAll(async () => {
    stub.on('request', (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        hits.push({
          url: req.url ?? '',
          contentType: String(req.headers['content-type'] ?? ''),
          bytes: Buffer.concat(chunks).length,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    const otlpPort = await listen(stub);
    const prometheusProbe = createServer();
    const prometheusPort = await listen(prometheusProbe);
    await closeServer(prometheusProbe);

    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    delete process.env.OTEL_SDK_DISABLED;
    delete process.env.OTEL_SERVICE_NAME;
    process.env.OTEL_ENABLED = 'true';
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${otlpPort}`;
    process.env.OTEL_METRIC_EXPORT_INTERVAL = '1000';
    process.env.OTEL_METRICS_PROMETHEUS_HOST = '127.0.0.1';
    process.env.OTEL_METRICS_PROMETHEUS_PORT = String(prometheusPort);
  });

  afterAll(async () => {
    await shutdownTelemetry();
    await closeServer(stub);
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (previousGlobalError) throw previousGlobalError;
  });

  it('exports traces/metrics over OTLP and exposes Prometheus metrics', async () => {
    expect(startTelemetry({ defaultServiceName: 'relayforge-telemetry-selftest' })).toBe(true);
    expect(startTelemetry()).toBe(true);
    expect(isTelemetryStarted()).toBe(true);

    const tracer = trace.getTracer('selftest');
    const span = tracer.startSpan('selftest.span');
    span.setAttribute('selftest.attribute', 'ok');
    span.end();
    logs.getLogger('selftest').emit({
      severityNumber: 9,
      severityText: 'INFO',
      body: 'selftest log record',
      attributes: { 'log.level': 'log' },
    });

    const meter = metrics.getMeter('selftest');
    const counter = meter.createCounter('relayforge.selftest.events');
    counter.add(2, { kind: 'unit' });

    const prometheusPort = process.env.OTEL_METRICS_PROMETHEUS_PORT;
    // The Prometheus exporter starts its HTTP server asynchronously inside SDK start.
    let text = '';
    let status = 0;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${prometheusPort}/metrics`);
        status = response.status;
        text = await response.text();
        if (status === 200 && text.includes('relayforge_selftest_events_total')) break;
      } catch {
        // server not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(status).toBe(200);
    expect(text).toContain('relayforge_selftest_events_total');
    expect(text).toMatch(/relayforge_selftest_events_total\{[^}]*kind="unit"[^}]*\} 2/);
    expect(text).toContain('service_name="relayforge-telemetry-selftest"');

    await shutdownTelemetry();
    expect(isTelemetryStarted()).toBe(false);

    const exportDeadline = Date.now() + 5_000;
    while (Date.now() < exportDeadline) {
      const hasTraces = hits.some((hit) => hit.url.endsWith('/v1/traces'));
      const hasMetrics = hits.some((hit) => hit.url.endsWith('/v1/metrics'));
      const hasLogs = hits.some((hit) => hit.url.endsWith('/v1/logs'));
      if (hasTraces && hasMetrics && hasLogs) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const traceHit = hits.find((hit) => hit.url.endsWith('/v1/traces'));
    const metricHit = hits.find((hit) => hit.url.endsWith('/v1/metrics'));
    const logHit = hits.find((hit) => hit.url.endsWith('/v1/logs'));
    expect(traceHit).toBeDefined();
    expect(traceHit!.bytes).toBeGreaterThan(0);
    expect(metricHit).toBeDefined();
    expect(metricHit!.bytes).toBeGreaterThan(0);
    expect(logHit).toBeDefined();
    expect(logHit!.bytes).toBeGreaterThan(0);
    // Headers carrying credentials/fetch are never part of the span payload checks;
    // both exporters use the standard OTLP/HTTP endpoints.
    expect(traceHit!.contentType.length).toBeGreaterThan(0);
  });
});
