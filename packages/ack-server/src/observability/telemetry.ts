import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { PeriodicExportingMetricReader, type IMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';

const DEFAULT_SERVICE_NAME = 'relayforge-engineering-backend';
const DEFAULT_METRIC_EXPORT_INTERVAL_MS = 60_000;
const SERVICE_VERSION = '0.1.0';

export interface TelemetryConfig {
  serviceName: string;
  environment: string;
  metricExportIntervalMs: number;
  prometheus: { port: number; host: string; endpoint: string } | null;
  logs: boolean;
}

/** Whether telemetry export is switched on via environment (`OTEL_ENABLED`). */
export function telemetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OTEL_SDK_DISABLED === 'true') return false;
  return env.OTEL_ENABLED === 'true' || env.OTEL_ENABLED === '1';
}

/** Pure configuration resolution; returns null when telemetry is disabled. */
export function resolveTelemetryConfig(
  env: NodeJS.ProcessEnv = process.env,
  defaultServiceName: string = DEFAULT_SERVICE_NAME,
): TelemetryConfig | null {
  if (!telemetryEnabled(env)) return null;
  const parsedInterval = Number(
    env.OTEL_METRIC_EXPORT_INTERVAL ?? DEFAULT_METRIC_EXPORT_INTERVAL_MS,
  );
  const metricExportIntervalMs =
    Number.isFinite(parsedInterval) && parsedInterval >= 1_000
      ? Math.floor(parsedInterval)
      : DEFAULT_METRIC_EXPORT_INTERVAL_MS;
  const rawPort = env.OTEL_METRICS_PROMETHEUS_PORT;
  const parsedPort = rawPort === undefined || rawPort === '' ? Number.NaN : Number(rawPort);
  const prometheus =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535
      ? {
          port: parsedPort,
          host: env.OTEL_METRICS_PROMETHEUS_HOST ?? '0.0.0.0',
          endpoint: env.OTEL_METRICS_PROMETHEUS_ENDPOINT ?? '/metrics',
        }
      : null;
  return {
    serviceName: env.OTEL_SERVICE_NAME || defaultServiceName,
    environment: env.DEPLOYMENT_ENVIRONMENT || env.NODE_ENV || 'development',
    metricExportIntervalMs,
    prometheus,
    logs: env.OTEL_LOGS_ENABLED !== 'false' && env.OTEL_LOGS_ENABLED !== '0',
  };
}

let activeSdk: NodeSDK | undefined;

/**
 * Starts the OpenTelemetry Node SDK for traces (OTLP/HTTP) and metrics
 * (OTLP/HTTP plus an optional Prometheus scrape endpoint). Returns false and
 * leaves the API providers as no-ops when `OTEL_ENABLED` is not set, so local
 * development and tests are unaffected. Endpoint/auth settings use the standard
 * OTEL_EXPORTER_OTLP_* environment variables.
 */
export function startTelemetry(
  options: { defaultServiceName?: string; env?: NodeJS.ProcessEnv } = {},
): boolean {
  if (activeSdk) return true;
  const config = resolveTelemetryConfig(options.env ?? process.env, options.defaultServiceName);
  if (!config) return false;
  const metricReaders: IMetricReader[] = [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter(),
      exportIntervalMillis: config.metricExportIntervalMs,
    }),
  ];
  if (config.prometheus) {
    metricReaders.push(
      new PrometheusExporter({
        port: config.prometheus.port,
        host: config.prometheus.host,
        endpoint: config.prometheus.endpoint,
      }),
    );
  }
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': config.serviceName,
      'service.version': SERVICE_VERSION,
      'deployment.environment.name': config.environment,
    }),
    autoDetectResources: false,
    traceExporter: new OTLPTraceExporter(),
    metricReaders,
    ...(config.logs
      ? { logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })] }
      : {}),
    instrumentations: [],
  });
  sdk.start();
  activeSdk = sdk;
  return true;
}

/** Flushes and shuts down the active SDK; safe to call multiple times. */
export async function shutdownTelemetry(): Promise<void> {
  const sdk = activeSdk;
  activeSdk = undefined;
  if (!sdk) return;
  try {
    await sdk.shutdown();
  } catch {
    // Shutdown is best-effort during process exit.
  }
}

export function isTelemetryStarted(): boolean {
  return activeSdk !== undefined;
}
