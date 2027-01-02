import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CONFIG = readFileSync(
  resolve(__dirname, '../../deploy/observability/otel-collector.yaml'),
  'utf8',
);

function pipelineBlock(name: string): string {
  const match = CONFIG.match(
    new RegExp(`^    ${name}:\\n([\\s\\S]*?)(?=^    [a-z]+:|^  telemetry:)`, 'm'),
  );
  return match?.[1] ?? '';
}

describe('OTel Collector pipeline contract (P1-05)', () => {
  it('receives OTLP over HTTP and gRPC', () => {
    expect(CONFIG).toMatch(/receivers:\s*\n\s*otlp:/);
    expect(CONFIG).toContain('endpoint: 0.0.0.0:4318');
    expect(CONFIG).toContain('endpoint: 0.0.0.0:4317');
  });

  it('exports metrics to Prometheus and traces + logs to the OTLP backend', () => {
    expect(CONFIG).toMatch(/prometheus:\s*\n\s*endpoint: 0\.0\.0\.0:8889/);
    expect(CONFIG).toContain('endpoint: ${env:TRACE_BACKEND_ENDPOINT}');
    expect(pipelineBlock('traces')).toContain('exporters: [otlphttp]');
    expect(pipelineBlock('logs')).toContain('exporters: [otlphttp]');
    expect(pipelineBlock('metrics')).toContain('exporters: [prometheus]');
  });

  it('routes every signal through the batch and memory limiter processors', () => {
    for (const signal of ['traces', 'logs', 'metrics']) {
      expect(pipelineBlock(signal)).toContain('receivers: [otlp]');
      expect(pipelineBlock(signal)).toContain('processors: [memory_limiter, batch]');
    }
  });
});
