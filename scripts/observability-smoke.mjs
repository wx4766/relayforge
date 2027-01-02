#!/usr/bin/env node
/**
 * Observability pipeline smoke check (G1, 2027-01-02).
 *
 * Read-only black-box verification of a running RelayForge stack:
 *   - API liveness/readiness/dependency probes (optional)
 *   - OTLP collector Prometheus scrape endpoint contains relayforge_* series
 *   - Prometheus has loaded all alert rules with health=ok and scrapes the
 *     collector target up
 *   - optional OTLP sink stats show traces and logs were forwarded
 *
 * Usage:
 *   node scripts/observability-smoke.mjs \
 *     --api-base https://pilot.example.com/api/v1 \
 *     --collector-metrics-url http://127.0.0.1:8889/metrics \
 *     --prometheus-url http://127.0.0.1:9090 \
 *     --sink-stats-url http://127.0.0.1:4319/stats \
 *     --out observability-smoke.json
 *
 * Any omitted section is skipped (reported as SKIP), so the script can be used
 * with only a Prometheus endpoint or with the full stack.
 * `--allow-self-signed` is for local/self-signed smoke stacks only.
 *
 * Exit codes: 0 = no FAIL, 1 = at least one FAIL, 2 = invalid arguments.
 */
import { writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { resolve } from 'node:path';

const args = process.argv.slice(2);

function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
}

function env(name) {
  return process.env[name] || '';
}

const API_BASE = (argValue('--api-base') ?? env('RELAYFORGE_API_BASE')).replace(/\/+$/, '');
const COLLECTOR_METRICS_URL =
  argValue('--collector-metrics-url') ??
  env('OBSERVABILITY_COLLECTOR_METRICS_URL') ??
  (env('COLLECTOR_METRICS_URL') || '');
const PROMETHEUS_URL = (
  argValue('--prometheus-url') ??
  env('OBSERVABILITY_PROMETHEUS_URL') ??
  (env('PROMETHEUS_URL') || '')
).replace(/\/+$/, '');
const SINK_STATS_URL = argValue('--sink-stats-url') ?? env('OBSERVABILITY_SINK_STATS_URL') ?? '';
const OUT = argValue('--out') ?? null;
const EXPECT_ALERT_RULES = Number(argValue('--expect-alert-rules') ?? '13');
const TIMEOUT_MS = Number(argValue('--timeout-ms') ?? '10000');
const ALLOW_SELF_SIGNED = args.includes('--allow-self-signed');

if (!Number.isInteger(EXPECT_ALERT_RULES) || EXPECT_ALERT_RULES < 1) {
  console.error('ERROR: --expect-alert-rules must be a positive integer');
  process.exit(2);
}

const checks = [];

function record(id, status, detail) {
  checks.push({ id, status, detail });
  console.log(`[${status}] ${id}: ${detail}`);
}

function request(url, { headers = {} } = {}) {
  return new Promise((resolvePromise, reject) => {
    const target = new URL(url);
    const client = target.protocol === 'https:' ? httpsGet : httpGet;
    const req = client(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { accept: '*/*', ...headers },
        rejectUnauthorized: !ALLOW_SELF_SIGNED,
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
  });
}

async function checkJson(id, url, validate) {
  try {
    const response = await request(url);
    if (response.status !== 200) {
      record(id, 'FAIL', `GET ${url} returned HTTP ${response.status}`);
      return null;
    }
    const body = JSON.parse(response.body);
    const detail = validate(body);
    record(id, 'PASS', detail ?? 'ok');
    return body;
  } catch (error) {
    record(id, 'FAIL', `GET ${url}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

async function main() {
  // 1. API probes (no auth required for /health/*).
  if (API_BASE) {
    await checkJson('api.live', `${API_BASE}/health/live`, () => 'HTTP 200');
    await checkJson('api.ready', `${API_BASE}/health/ready`, (body) => {
      const database = body?.checks?.database ?? body?.database;
      const migrations = body?.checks?.migrations ?? body?.migrations;
      if (body?.status !== 'ok' || database !== 'ok' || migrations !== 'ok') {
        throw new Error(
          `ready body not ok (status=${body?.status}, database=${database}, migrations=${migrations})`,
        );
      }
      return 'status=ok database=ok migrations=ok';
    });
    await checkJson('api.dependencies', `${API_BASE}/health/dependencies`, (body) => {
      const storage = body?.dependencies?.objectStorage;
      if (storage?.status !== 'ok') {
        throw new Error(`objectStorage.status=${storage?.status ?? 'missing'}`);
      }
      return `objectStorage.status=ok versioning=${storage?.versioning ?? 'unknown'}`;
    });
  } else {
    record('api.probes', 'SKIP', 'no --api-base supplied');
  }

  // 2. Collector Prometheus scrape endpoint.
  if (COLLECTOR_METRICS_URL) {
    try {
      const response = await request(COLLECTOR_METRICS_URL);
      if (response.status !== 200) {
        record('collector.metrics', 'FAIL', `HTTP ${response.status}`);
      } else if (!response.body.includes('relayforge_')) {
        record('collector.metrics', 'FAIL', 'no relayforge_* series on the scrape endpoint');
      } else {
        const series = new Set(
          response.body
            .split('\n')
            .filter((line) => line.startsWith('relayforge_'))
            .map((line) => line.split(/[{ ]/)[0]),
        );
        record('collector.metrics', 'PASS', `${series.size} relayforge_* series`);
      }
    } catch (error) {
      record(
        'collector.metrics',
        'FAIL',
        `GET ${COLLECTOR_METRICS_URL}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else {
    record('collector.metrics', 'SKIP', 'no --collector-metrics-url supplied');
  }

  // 3. Prometheus alert rules and scrape target.
  if (PROMETHEUS_URL) {
    const rulesBody = await checkJson(
      'prometheus.rules',
      `${PROMETHEUS_URL}/api/v1/rules?type=alert`,
      (body) => {
        if (body?.status !== 'success') throw new Error('rules API status != success');
        const rules = (body?.data?.groups ?? []).flatMap((group) => group.rules ?? []);
        const alerts = rules.filter((rule) => rule.type === 'alerting');
        const unhealthy = alerts.filter((rule) => rule.health && rule.health !== 'ok');
        if (alerts.length < EXPECT_ALERT_RULES) {
          throw new Error(`expected >= ${EXPECT_ALERT_RULES} alert rules, found ${alerts.length}`);
        }
        if (unhealthy.length > 0) {
          throw new Error(
            `unhealthy rules: ${unhealthy.map((rule) => `${rule.name}(${rule.health})`).join(', ')}`,
          );
        }
        return `${alerts.length} alert rules, all health=ok`;
      },
    );
    if (rulesBody?.status === 'success') {
      const active = (rulesBody.data.groups ?? [])
        .flatMap((group) => group.rules ?? [])
        .filter((rule) => rule.type === 'alerting' && rule.state === 'firing')
        .map((rule) => rule.name);
      record(
        'prometheus.active_alerts',
        'INFO',
        active.length > 0 ? `firing: ${active.join(', ')}` : 'no active alerts',
      );
    }
    await checkJson('prometheus.targets', `${PROMETHEUS_URL}/api/v1/targets`, (body) => {
      if (body?.status !== 'success') throw new Error('targets API status != success');
      const targets = body?.data?.activeTargets ?? [];
      const down = targets.filter(
        (target) => target.health !== 'up' && target.labels?.job === 'relayforge-collector',
      );
      if (targets.length === 0) throw new Error('no scrape targets');
      if (down.length > 0) throw new Error(`relayforge-collector target down: ${down.length}`);
      return `${targets.length} active targets healthy`;
    });
  } else {
    record('prometheus.rules', 'SKIP', 'no --prometheus-url supplied');
  }

  // 4. Optional OTLP sink stats (traces + logs forwarded by the collector).
  if (SINK_STATS_URL) {
    await checkJson('sink.signals', SINK_STATS_URL, (body) => {
      const traces = body?.traces?.requests ?? body?.traces ?? 0;
      const logs = body?.logs?.requests ?? body?.logs ?? 0;
      if (traces <= 0 || logs <= 0) {
        throw new Error(`expected traces>0 and logs>0, got traces=${traces} logs=${logs}`);
      }
      return `traces=${traces} logs=${logs}`;
    });
  } else {
    record('sink.signals', 'SKIP', 'no --sink-stats-url supplied');
  }

  const failed = checks.filter((check) => check.status === 'FAIL');
  const summary = {
    generatedAt: new Date().toISOString(),
    targets: {
      apiBase: API_BASE || null,
      collectorMetricsUrl: COLLECTOR_METRICS_URL || null,
      prometheusUrl: PROMETHEUS_URL || null,
      sinkStatsUrl: SINK_STATS_URL || null,
    },
    checks,
    failed: failed.length,
    passed: checks.filter((check) => check.status === 'PASS').length,
  };
  if (OUT) {
    writeFileSync(resolve(OUT), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    console.log(`\nJSON: ${resolve(OUT)}`);
  }
  console.log(`\nSummary: ${summary.passed} passed, ${summary.failed} failed`);
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
