import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALERT_COUNTER_PRIMES,
  getInstruments,
  recordUnauthorizedMerge,
} from '../../applications/relayforge-engineering/backend/src/observability/metrics';

const ALERTS_FILE = resolve(__dirname, '../../deploy/observability/prometheus-alerts.yml');

/** High-cardinality counter whose alert threshold (>20) cannot fire on a single event. */
const INTENTIONALLY_UNPRIMED = new Set(['relayforge_policy_denies_total']);

interface CollectedPoint {
  name: string;
  attributes: Record<string, string>;
  value: number;
}

async function collectPoints(reader: PeriodicExportingMetricReader): Promise<CollectedPoint[]> {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics.flatMap((scope) =>
    scope.metrics.flatMap((metric) => {
      if (metric.dataPoints.some((point) => 'value' in point)) {
        // Prometheus exporter normalizes dots to underscores and appends `_total`
        // to monotonic counters — the exact names used by the alert rules.
        const name =
          metric.descriptor.type === 'COUNTER'
            ? `${metric.descriptor.name.replace(/\./g, '_')}_total`
            : metric.descriptor.name;
        return metric.dataPoints.map((point) => ({
          name,
          attributes: Object.fromEntries(
            Object.entries(point.attributes).map(([key, value]) => [key, String(value)]),
          ),
          value: Number('value' in point ? point.value : 0),
        }));
      }
      return [];
    }),
  );
}

describe('alert counter zero-value priming (Pilot-D follow-up)', () => {
  let exporter: InMemoryMetricExporter;
  let reader: PeriodicExportingMetricReader;
  let provider: MeterProvider;

  beforeAll(() => {
    exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    reader = new PeriodicExportingMetricReader({
      exporter,
      exportIntervalMillis: 60_000,
    });
    provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
    getInstruments();
  });

  afterAll(async () => {
    await provider.shutdown();
    metrics.disable();
  });

  it('exports a zero baseline for every increase() alert counter series', async () => {
    const points = await collectPoints(reader);
    for (const prime of ALERT_COUNTER_PRIMES) {
      const expected = 'attributes' in prime ? prime.attributes : {};
      const matching = points.filter(
        (point) =>
          point.name === prime.metric &&
          Object.entries(expected).every(([key, value]) => point.attributes[key] === value),
      );
      expect(matching, `${prime.alert}: ${prime.metric}`).toHaveLength(1);
      expect(matching[0].value).toBe(0);
    }
  });

  it('allows a first unauthorized merge to produce a non-zero increase', async () => {
    const unauthorizedMergeName = 'relayforge_merge_unauthorized_total';
    const before = await collectPoints(reader);
    expect(before.find((point) => point.name === unauthorizedMergeName)?.value).toBe(0);
    recordUnauthorizedMerge();
    const after = await collectPoints(reader);
    const counter = after.find((point) => point.name === unauthorizedMergeName);
    expect(counter?.value).toBe(1);
    // Prometheus increase() from the primed zero baseline to the first increment.
    expect((counter?.value ?? 0) - 0).toBeGreaterThan(0);
  });

  it('covers every increase() counter referenced by the alert rules', () => {
    const rules = readFileSync(ALERTS_FILE, 'utf8');
    const referenced = new Set<string>(
      [...rules.matchAll(/increase\((relayforge_[a-z_]+_total)\[/g)].map((match) => match[1]),
    );
    expect(referenced.size).toBeGreaterThan(0);
    const primed = new Set(ALERT_COUNTER_PRIMES.map((prime) => prime.metric));
    for (const metric of referenced) {
      if (!INTENTIONALLY_UNPRIMED.has(metric)) {
        expect(primed.has(metric), `${metric} must be primed`).toBe(true);
      }
    }
    expect([...INTENTIONALLY_UNPRIMED].every((metric) => referenced.has(metric))).toBe(true);
  });
});
