import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

const scriptPath = path.resolve(process.cwd(), 'scripts/kpi-report.mjs');
const expectedMetricKeys = [
  'defect_classification_accuracy',
  'evidence_traceability',
  'agent_handoff_success_rate',
  'work_item_completion_rate',
  'average_collaboration_time',
  'human_intervention_ratio',
  'delivery_processing_success_rate',
  'broadcast_audience_accuracy',
  'fault_recovery_rate',
  'audit_coverage',
  'cross_project_unauthorized_events',
];

interface ReportMetric {
  key: string;
  name: string;
  status: string;
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  unit: string;
  target?: number;
  met?: boolean;
  definition: string;
  sql: string;
  detail?: Record<string, unknown>;
  baselineValue?: number | null;
  baselineStatus?: string | null;
  delta?: number | null;
}

interface KpiReport {
  schemaVersion: string;
  generatedAt: string;
  window: { since: string; until: string };
  scope: { kind: string; id: string | null };
  baseline?: {
    path: string;
    generatedAt: string | null;
    window: { since: string; until: string } | null;
  } | null;
  metrics: ReportMetric[];
  summary: {
    totalMetrics: number;
    ok: number;
    noData: number;
    crossProjectUnauthorizedEvents: number | null;
  };
}

function runReport(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
  report: KpiReport;
  markdown: string;
} {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'relayforge-kpi-'));
  const result = spawnSync(
    process.execPath,
    [scriptPath, '--database-url', testDatabaseUrl, '--out-dir', outDir, ...args],
    { encoding: 'utf8', env: process.env },
  );
  let report = null as KpiReport | null;
  let markdown = '';
  try {
    const files = readdirSync(outDir);
    const jsonFile = files.find((file) => file.endsWith('.json'));
    const mdFile = files.find((file) => file.endsWith('.md'));
    if (jsonFile) report = JSON.parse(readFileSync(path.join(outDir, jsonFile), 'utf8'));
    if (mdFile) markdown = readFileSync(path.join(outDir, mdFile), 'utf8');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  if (!report) {
    throw new Error(`KPI report was not written: ${result.stderr || result.stdout}`);
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    report,
    markdown,
  };
}

describe.skipIf(!testDatabaseUrl)('P1-3 KPI report script', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let delivery: DeliveryService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    delivery = app.get(DeliveryService);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    await delivery.runOnce({ workerId: 'kpi-report-test' });
  });

  it('computes eleven metrics with explicit numerators, denominators and no-data semantics', async () => {
    // Simulate one outbox event that failed once and then recovered.
    const messageEvents = await prisma.outboxEvent.findMany({
      where: { aggregateType: 'message' },
      orderBy: { createdAt: 'asc' },
    });
    expect(messageEvents.length).toBeGreaterThan(0);
    await prisma.outboxEvent.update({
      where: { id: messageEvents[0].id },
      data: { attempts: 1, status: 'DONE' },
    });

    const now = Date.now();
    const since = new Date(now - 3600_000).toISOString();
    const until = new Date(now + 3600_000).toISOString();
    const { status, report, markdown } = runReport([
      '--project',
      tenant.projectId,
      '--since',
      since,
      '--until',
      until,
    ]);

    expect(status).toBe(0);
    expect(report.schemaVersion).toBe('1.0');
    expect(report.scope).toEqual({ kind: 'project', id: tenant.projectId });
    expect(report.window).toEqual({ since, until });
    expect(report.metrics.map((metric) => metric.key)).toEqual(expectedMetricKeys);
    expect(report.summary.totalMetrics).toBe(11);
    for (const metric of report.metrics) {
      expect(metric.definition.length).toBeGreaterThan(0);
      expect(metric.sql).toContain('SELECT');
    }

    const byKey = new Map(report.metrics.map((metric) => [metric.key, metric]));
    const accuracy = byKey.get('defect_classification_accuracy');
    expect(accuracy?.status).toBe('no_data');
    expect(accuracy?.value).toBeNull();
    expect(accuracy?.denominator).toBe(0);

    const deliveryMetric = byKey.get('delivery_processing_success_rate');
    expect(deliveryMetric?.status).toBe('ok');
    expect(deliveryMetric?.denominator).toBeGreaterThan(0);
    expect(deliveryMetric?.numerator).toBe(deliveryMetric?.denominator);
    expect(deliveryMetric?.value).toBe(100);
    expect(
      (deliveryMetric?.detail as { delivery?: { deadLettered?: number } })?.delivery?.deadLettered,
    ).toBe(0);

    const broadcast = byKey.get('broadcast_audience_accuracy');
    expect(broadcast?.status).toBe('ok');
    expect(broadcast?.denominator).toBe(1);
    expect(broadcast?.numerator).toBe(1);
    expect(broadcast?.value).toBe(100);

    const recovery = byKey.get('fault_recovery_rate');
    expect(recovery?.status).toBe('ok');
    expect(recovery?.numerator).toBe(1);
    expect(recovery?.denominator).toBe(1);
    expect(recovery?.value).toBe(100);

    const audit = byKey.get('audit_coverage');
    expect(audit?.status).toBe('ok');
    expect(audit?.denominator).toBeGreaterThan(0);
    // The fixture inserts its artifact directly in the database without an audit
    // event, so the metric must detect exactly that one unaudited resource while
    // every API-created resource is covered.
    expect(audit?.numerator).toBe((audit?.denominator ?? 0) - 1);
    const byType = (audit?.detail as { byResourceType?: Record<string, Record<string, number>> })
      ?.byResourceType;
    expect(byType?.artifact).toEqual({ total: 1, audited: 0 });
    for (const resourceType of ['message', 'defect_case', 'decision', 'work_item']) {
      expect(byType?.[resourceType]?.audited).toBe(byType?.[resourceType]?.total);
    }

    const violations = byKey.get('cross_project_unauthorized_events');
    expect(violations?.value).toBe(0);
    expect(violations?.target).toBe(0);
    expect(violations?.met).toBe(true);

    expect(markdown).toContain('# RelayForge KPI 报告');
    expect(markdown).toContain('| 指标 | 读数 | 分子 / 分母 | 状态 | 口径 |');
    for (const metric of report.metrics) {
      expect(markdown).toContain(metric.name);
    }
  });

  it('flags cross-project denial events and exits non-zero with --fail-on-violations', async () => {
    await prisma.auditEvent.create({
      data: {
        organizationId: tenant.organizationId,
        projectId: tenant.projectId,
        actorPrincipalId: tenant.outsider.principalId,
        actorKind: 'HUMAN',
        action: 'authz.denied',
        resourceType: 'project',
        resourceId: tenant.projectId,
        outcome: 'DENIED',
        requestId: 'kpi-report-test-denied',
        metadata: { permission: 'ack.project.read', reason: 'RESOURCE_OUT_OF_SCOPE' },
      },
    });
    const now = Date.now();
    const { status, stderr, report } = runReport([
      '--project',
      tenant.projectId,
      '--since',
      new Date(now - 3600_000).toISOString(),
      '--until',
      new Date(now + 3600_000).toISOString(),
      '--fail-on-violations',
    ]);
    expect(status).toBe(1);
    expect(stderr).toContain('target is 0');
    const violations = report.metrics.find(
      (metric) => metric.key === 'cross_project_unauthorized_events',
    );
    expect(violations?.value).toBe(1);
    expect(violations?.met).toBe(false);
    expect((violations?.detail as { byReason?: Record<string, number> })?.byReason).toEqual({
      RESOURCE_OUT_OF_SCOPE: 1,
    });
  });

  it('compares against a baseline report and reports per-metric deltas', async () => {
    const now = Date.now();
    const windowArgs = [
      '--project',
      tenant.projectId,
      '--since',
      new Date(now - 3600_000).toISOString(),
      '--until',
      new Date(now + 3600_000).toISOString(),
    ];
    const current = runReport(windowArgs);
    expect(current.status).toBe(0);

    const baselineDir = mkdtempSync(path.join(os.tmpdir(), 'relayforge-kpi-baseline-'));
    try {
      // Fabricate a baseline from the current report: one metric lower, one no_data.
      const baseline = JSON.parse(JSON.stringify(current.report)) as KpiReport;
      const delivery = baseline.metrics.find(
        (metric) => metric.key === 'delivery_processing_success_rate',
      );
      expect(delivery).toBeDefined();
      delivery!.value = 50;
      const accuracy = baseline.metrics.find(
        (metric) => metric.key === 'defect_classification_accuracy',
      );
      expect(accuracy).toBeDefined();
      accuracy!.status = 'no_data';
      accuracy!.value = null;
      baseline.generatedAt = '2026-12-01T00:00:00.000Z';
      baseline.window = { since: '2026-11-01T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z' };
      const baselineFile = path.join(baselineDir, 'baseline.json');
      writeFileSync(baselineFile, JSON.stringify(baseline), 'utf8');

      const compared = runReport([...windowArgs, '--baseline', baselineFile]);
      expect(compared.status).toBe(0);
      expect(compared.report.baseline).toMatchObject({
        path: baselineFile,
        generatedAt: '2026-12-01T00:00:00.000Z',
      });
      const deliveryMetric = compared.report.metrics.find(
        (metric) => metric.key === 'delivery_processing_success_rate',
      );
      expect(deliveryMetric?.status).toBe('ok');
      expect(deliveryMetric?.value).toBe(100);
      expect(deliveryMetric?.baselineValue).toBe(50);
      expect(deliveryMetric?.delta).toBe(50);
      const accuracyMetric = compared.report.metrics.find(
        (metric) => metric.key === 'defect_classification_accuracy',
      );
      expect(accuracyMetric?.baselineValue).toBeNull();
      expect(accuracyMetric?.delta).toBeNull();
      expect(compared.markdown).toContain('## 基线对比');
      expect(compared.markdown).toContain('| 指标 | 基线 | 当前 | 变化 |');
      expect(compared.markdown).toContain('+50 pp');
      expect(compared.stdout).toContain('Δ +50 pp');

      // A missing baseline file is rejected with exit code 2.
      const missing = spawnSync(
        process.execPath,
        [
          scriptPath,
          '--database-url',
          testDatabaseUrl,
          ...windowArgs,
          '--baseline',
          path.join(baselineDir, 'nope.json'),
        ],
        { encoding: 'utf8', env: process.env },
      );
      expect(missing.status).toBe(2);
      expect(missing.stderr).toContain('Cannot read baseline report');
    } finally {
      rmSync(baselineDir, { recursive: true, force: true });
    }
  });
});
