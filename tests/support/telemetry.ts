import { metrics, trace } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace';

export interface TelemetryHarness {
  spanExporter: InMemorySpanExporter;
  metricExporter: InMemoryMetricExporter;
  meterProvider: MeterProvider;
  tracerProvider: TracerProvider;
  /** Finished spans accumulated since the last reset. */
  spans: () => ReadableSpan[];
  /** Flushes the metric reader and returns the cumulative resource metrics. */
  collectMetrics: () => Promise<ResourceMetrics[]>;
  reset: () => void;
  shutdown: () => Promise<void>;
}

/**
 * Installs in-memory OpenTelemetry SDK providers for a test file (RF-014).
 * Must be called before the Nest app is created; spans and metrics are
 * collected synchronously into memory so assertions are deterministic.
 */
export function installTelemetryHarness(): TelemetryHarness {
  const resource = resourceFromAttributes({ 'service.name': 'relayforge-test' });
  const spanExporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    resource,
    spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
  });
  trace.setGlobalTracerProvider(tracerProvider);

  const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 3_600_000,
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [reader],
  });
  metrics.setGlobalMeterProvider(meterProvider);

  return {
    spanExporter,
    metricExporter,
    meterProvider,
    tracerProvider,
    spans: () => spanExporter.getFinishedSpans(),
    async collectMetrics(): Promise<ResourceMetrics[]> {
      metricExporter.reset();
      await meterProvider.forceFlush();
      return metricExporter.getMetrics();
    },
    reset(): void {
      spanExporter.reset();
      metricExporter.reset();
    },
    async shutdown(): Promise<void> {
      await meterProvider.shutdown();
      await tracerProvider.shutdown();
      spanExporter.reset();
    },
  };
}
