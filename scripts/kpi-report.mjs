#!/usr/bin/env node
/**
 * RelayForge KPI report (P1-3).
 *
 * Computes the fifteen product success metrics from docs/vision/01 §11 directly
 * from PostgreSQL audit/domain tables. Every metric is a read-only query with
 * an explicit numerator/denominator; when a denominator is zero the metric is
 * reported as `no_data` instead of fabricating a number.
 *
 * Report schema 1.1 (2027-01-02 G3): durations are reported in seconds and
 * displayed adaptively (never rounded to `0 h`); WorkItem completion and
 * defect/success outcomes are decomposed into completion, cancellation,
 * confirmation and approved-fix-merge rates; message delivery, agent inbox
 * processing and handoff success are separate metrics.
 *
 * Usage:
 *   KPI_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge \
 *     node scripts/kpi-report.mjs --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z
 *
 * Options:
 *   --database-url <url>   PostgreSQL URL (fallback: KPI_DATABASE_URL, DATABASE_URL)
 *   --project <uuid>       restrict every metric to one project
 *   --organization <uuid>  restrict every metric to one organization
 *   --since <iso>          window start (default: until - 30 days)
 *   --until <iso>          window end (default: now)
 *   --out-dir <dir>        report directory (default: .demo/kpi)
 *   --fail-on-violations   exit 1 when cross-project/tenant denied events > 0
 *   --baseline <path>      compare against a previous KPI JSON report (value deltas)
 *
 * Outputs:
 *   <out-dir>/kpi-report-<stamp>.json
 *   <out-dir>/kpi-report-<stamp>.md
 *
 * Metric definitions and baseline readings: docs/development/kpi-metrics.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import pg from 'pg';

const root = resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseFlags(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = 'true';
    } else {
      flags[key] = next;
      index += 1;
    }
  }
  return flags;
}

const flags = parseFlags(process.argv.slice(2));

if (flags.help) {
  console.log(
    [
      'RelayForge KPI report',
      '',
      '  --database-url <url>   PostgreSQL URL (or KPI_DATABASE_URL / DATABASE_URL)',
      '  --project <uuid>       restrict metrics to one project',
      '  --organization <uuid>  restrict metrics to one organization',
      '  --since <iso>          window start (default: until - 30 days)',
      '  --until <iso>          window end (default: now)',
      '  --out-dir <dir>        output directory (default: .demo/kpi)',
      '  --fail-on-violations   exit 1 if cross-project/tenant denials > 0',
      '  --baseline <path>      compare against a previous KPI JSON report',
    ].join('\n'),
  );
  process.exit(0);
}

const databaseUrl =
  flags['database-url'] ?? process.env.KPI_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
if (!databaseUrl) {
  console.error(
    'Missing database URL: pass --database-url or set KPI_DATABASE_URL / DATABASE_URL.',
  );
  process.exit(2);
}

if (flags.project && flags.organization) {
  console.error('Use either --project or --organization, not both.');
  process.exit(2);
}

const scope = flags.project
  ? { kind: 'project', id: String(flags.project) }
  : flags.organization
    ? { kind: 'organization', id: String(flags.organization) }
    : { kind: 'all', id: null };

function parseDate(value, label) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ${label} timestamp: ${value}`);
  }
  return parsed.toISOString();
}

const untilIso = parseDate(flags.until ?? new Date().toISOString(), '--until');
const sinceIso = parseDate(
  flags.since ?? new Date(new Date(untilIso).getTime() - 30 * 24 * 3600 * 1000).toISOString(),
  '--since',
);
if (new Date(sinceIso).getTime() >= new Date(untilIso).getTime()) {
  console.error('--since must be earlier than --until.');
  process.exit(2);
}

let baselineReport = null;
let baselinePath = null;
if (flags.baseline !== undefined) {
  if (flags.baseline === 'true') {
    console.error('--baseline requires a path to a previous KPI JSON report.');
    process.exit(2);
  }
  baselinePath = resolve(process.cwd(), String(flags.baseline));
  try {
    baselineReport = JSON.parse(readFileSync(baselinePath, 'utf8'));
  } catch (error) {
    console.error(
      `Cannot read baseline report ${baselinePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  if (!baselineReport || !Array.isArray(baselineReport.metrics)) {
    console.error(`Baseline report ${baselinePath} does not contain a metrics array.`);
    process.exit(2);
  }
}

function attachBaseline(metrics, baseline) {
  const byKey = new Map(baseline.metrics.map((metric) => [metric.key, metric]));
  for (const metric of metrics) {
    const base = byKey.get(metric.key) ?? null;
    const baseOk = base?.status === 'ok' && typeof base.value === 'number';
    const sameUnit = !base || base.unit === metric.unit;
    metric.baselineValue = baseOk && sameUnit ? base.value : null;
    metric.baselineStatus = base ? base.status : null;
    metric.baselineUnit = base?.unit ?? null;
    metric.delta =
      metric.status === 'ok' &&
      typeof metric.value === 'number' &&
      metric.baselineValue !== null &&
      metric.value !== null
        ? round2(metric.value - metric.baselineValue)
        : null;
  }
}

const outDir = resolve(root, flags['out-dir'] ?? process.env.KPI_OUT_DIR ?? '.demo/kpi');
const stamp = new Date()
  .toISOString()
  .replace(/[-:TZ.]/g, '')
  .slice(0, 14);

const params = [sinceIso, untilIso, scope.id, scope.kind];

const windowSql = (column) =>
  `${column} >= ($1::timestamptz AT TIME ZONE 'UTC') AND ${column} < ($2::timestamptz AT TIME ZONE 'UTC')`;

const projectScope = (alias) =>
  `($4::text = 'all' OR ($4::text = 'project' AND ${alias}.project_id = $3::uuid) OR ($4::text = 'organization' AND ${alias}.project_id IN (SELECT p_scope.id FROM projects p_scope WHERE p_scope.organization_id = $3::uuid)))`;

const auditScope = (alias) =>
  `($4::text = 'all' OR ($4::text = 'project' AND ${alias}.project_id = $3::uuid) OR ($4::text = 'organization' AND ${alias}.organization_id = $3::uuid))`;

const round2 = (value) => Math.round(value * 100) / 100;
const toNumber = (value) => (value === null || value === undefined ? 0 : Number(value));

function ratioMetric({ numerator, denominator, unit = '%', status, value }) {
  const den = toNumber(denominator);
  const num = toNumber(numerator);
  const effectiveStatus = status ?? (den > 0 ? 'ok' : 'no_data');
  return {
    status: effectiveStatus,
    numerator: num,
    denominator: den,
    value:
      value !== undefined ? value : effectiveStatus === 'ok' ? round2((num / den) * 100) : null,
    unit,
  };
}

function databaseLabel(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.hostname}:${parsed.port || '5432'}/${decodeURIComponent(
      parsed.pathname.replace(/^\//, ''),
    )}`;
  } catch {
    return 'unknown';
  }
}

const DENIED_SCOPE_REASONS = [
  'RESOURCE_OUT_OF_SCOPE',
  'PROJECT_MEMBERSHIP_MISSING',
  'ORGANIZATION_MEMBERSHIP_MISSING',
  'CONVERSATION_MEMBERSHIP_MISSING',
  'CHANNEL_MEMBERSHIP_MISSING',
  'ACL_DENIED',
];

const GOVERNANCE_ACTIONS = [
  'decision.approved',
  'decision.rejected',
  'relayforge.engineering.defect.classified',
  'relayforge.engineering.defect.status_changed',
];

const DEFINITIVE_DEFECT_STATUSES = "('CONFIRMED', 'NOT_A_DEFECT', 'DUPLICATE')";

async function collectMetrics(client) {
  const query = async (sql) => (await client.query(sql, params)).rows;
  const metrics = [];

  // 1. Defect classification accuracy (grounded-verdict proxy).
  {
    const sql = `
WITH classified AS (
  SELECT d.id,
    CASE
      WHEN jsonb_typeof(d.classification_evidence_artifact_ids) = 'array'
        THEN d.classification_evidence_artifact_ids
      ELSE '[]'::jsonb
    END AS cited
  FROM defect_cases d
  WHERE ${windowSql('d.classified_at')}
    AND d.status IN ${DEFINITIVE_DEFECT_STATUSES}
    AND d.classification_verdict IN ${DEFINITIVE_DEFECT_STATUSES}
    AND ${projectScope('d')}
),
evaluated AS (
  SELECT c.id,
    jsonb_array_length(c.cited) AS cited_count,
    NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(c.cited) AS ref(artifact_id)
      WHERE NOT EXISTS (
        SELECT 1
        FROM defect_case_evidence e
        JOIN artifacts a ON a.id = e.artifact_id
        WHERE e.defect_case_id = c.id
          AND e.artifact_id::text = ref.artifact_id
          AND a.status = 'AVAILABLE'
          AND a.deleted_at IS NULL
      )
    ) AS all_cited_mounted
  FROM classified c
)
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE cited_count > 0 AND all_cited_mounted)::int AS numerator
FROM evaluated;`;
    const [row] = await query(sql);
    metrics.push({
      key: 'defect_classification_accuracy',
      name: '缺陷定性准确率',
      category: 'quality',
      ...ratioMetric(row),
      definition:
        '窗口内到达终态定性（CONFIRMED / NOT_A_DEFECT / DUPLICATE）的缺陷案中，引用了至少一个证据且全部引用证据都属于该案证据集、对应工件仍为 AVAILABLE 未删除的占比。系统无外部真值标注，以“证据可验证的定性”作为准确率的可审计代理口径。',
      sql,
    });
  }

  // 2. Evidence traceability.
  {
    const sql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (
    WHERE a.status = 'AVAILABLE'
      AND a.deleted_at IS NULL
      AND a.sha256 ~ '^[0-9a-f]{64}$'
      AND coalesce(a.storage_key, '') <> ''
      AND a.available_at IS NOT NULL
      AND p.id IS NOT NULL
  )::int AS numerator
FROM defect_case_evidence e
LEFT JOIN artifacts a ON a.id = e.artifact_id
LEFT JOIN principals p ON p.id = a.source_principal_id
WHERE ${windowSql('e.created_at')}
  AND ${projectScope('e')};`;
    const [row] = await query(sql);
    const metric = ratioMetric(row);
    metrics.push({
      key: 'evidence_traceability',
      name: '证据溯源率',
      category: 'quality',
      ...metric,
      detail: {
        untraceable: metric.denominator - metric.numerator,
      },
      definition:
        '窗口内挂载到缺陷案的证据记录中，指向的工件仍为 AVAILABLE、未删除、具备 64 位 SHA-256 与最终 storage key、且来源主体存在的占比；满足即证据可由结论回溯到不可变字节与提交者。',
      sql,
    });
  }

  // 3. Defect confirmation rate (decomposition of terminal defect verdicts).
  {
    const sql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE d.status = 'CONFIRMED')::int AS numerator,
  count(*) FILTER (WHERE d.status = 'NOT_A_DEFECT')::int AS not_a_defect,
  count(*) FILTER (WHERE d.status = 'DUPLICATE')::int AS duplicate
FROM defect_cases d
WHERE ${windowSql('d.classified_at')}
  AND d.status IN ${DEFINITIVE_DEFECT_STATUSES}
  AND ${projectScope('d')};`;
    const [row] = await query(sql);
    metrics.push({
      key: 'defect_confirmation_rate',
      name: '缺陷确认率',
      category: 'quality',
      ...ratioMetric(row),
      detail: {
        confirmed: toNumber(row?.numerator),
        notADefect: toNumber(row?.not_a_defect),
        duplicate: toNumber(row?.duplicate),
        notDefectOrDuplicateSharePercent:
          toNumber(row?.denominator) > 0
            ? round2(
                ((toNumber(row?.not_a_defect) + toNumber(row?.duplicate)) /
                  toNumber(row?.denominator)) *
                  100,
              )
            : null,
      },
      definition:
        '窗口内到达终态定性的缺陷案中 CONFIRMED 的占比（分母为 CONFIRMED + NOT_A_DEFECT + DUPLICATE）；detail 单独列出非缺陷与重复等合理终止数量，避免把“非缺陷/重复”误读为失败。',
      sql,
    });
  }

  // 4. Agent handoff success rate.
  {
    const sql = `
WITH handoffs AS (
  SELECT m.id, m.project_id, m.sender_principal_id
  FROM messages m
  JOIN principals sp ON sp.id = m.sender_principal_id AND sp.kind = 'AGENT'
  WHERE m.intent = 'HANDOFF'
    AND ${windowSql('m.created_at')}
    AND ${projectScope('m')}
    AND EXISTS (
      SELECT 1
      FROM deliveries d
      JOIN principals rp ON rp.id = d.recipient_principal_id AND rp.kind = 'AGENT'
      WHERE d.message_id = m.id
        AND d.recipient_principal_id <> m.sender_principal_id
    )
),
evaluated AS (
  SELECT h.id,
    NOT EXISTS (
      SELECT 1
      FROM deliveries d
      JOIN principals rp ON rp.id = d.recipient_principal_id AND rp.kind = 'AGENT'
      LEFT JOIN inbox_entries ie ON ie.delivery_id = d.id
      WHERE d.message_id = h.id
        AND d.recipient_principal_id <> h.sender_principal_id
        AND (d.status = 'DEAD_LETTER' OR ie.id IS NULL OR ie.status <> 'PROCESSED')
    ) AS ok
  FROM handoffs h
)
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE ok)::int AS numerator
FROM evaluated;`;
    const [row] = await query(sql);
    const detailSql = `
SELECT count(*)::int AS with_thread_reply
FROM messages m
WHERE m.intent = 'HANDOFF'
  AND ${windowSql('m.created_at')}
  AND ${projectScope('m')}
  AND EXISTS (
    SELECT 1
    FROM threads t
    JOIN messages r ON r.thread_id = t.id
    WHERE t.root_message_id = m.id
  );`;
    const [detailRow] = await query(detailSql);
    metrics.push({
      key: 'agent_handoff_success_rate',
      name: 'Agent 交接成功率',
      category: 'collaboration',
      ...ratioMetric(row),
      detail: {
        handoffsWithThreadReply: toNumber(detailRow?.with_thread_reply),
      },
      definition:
        '窗口内由 Agent 发出、且至少有一名 Agent 收件人的 HANDOFF 消息中，全部 Agent 收件人的 Inbox 条目均已 PROCESSED 且无 DEAD_LETTER 投递的占比；另附在线程中收到回复的交接数量。',
      sql: `${sql}\n\n-- detail: thread reply closure\n${detailSql}`,
    });
  }

  // 5. WorkItem outcomes: completion (DONE) and cancellation (governance/abnormal) are reported separately.
  {
    const sql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE w.status = 'DONE')::int AS numerator,
  count(*) FILTER (WHERE w.status = 'CANCELLED')::int AS cancelled
FROM work_items w
WHERE ${windowSql('w.closed_at')}
  AND w.status IN ('DONE', 'CANCELLED')
  AND ${projectScope('w')};`;
    const [row] = await query(sql);
    const detailSql = `
SELECT
  count(*) FILTER (WHERE w.status IN ('OPEN', 'IN_PROGRESS', 'WAITING'))::int AS open_backlog,
  count(*) FILTER (WHERE w.status = 'DONE')::int AS done_total,
  count(*)::int AS total_created_in_window
FROM work_items w
WHERE ${windowSql('w.created_at')}
  AND ${projectScope('w')};`;
    const [detailRow] = await query(detailSql);
    const denominator = toNumber(row?.denominator);
    const done = toNumber(row?.numerator);
    const cancelled = toNumber(row?.cancelled);
    metrics.push({
      key: 'work_item_completion_rate',
      name: '目标任务完成率（DONE）',
      category: 'delivery',
      ...ratioMetric(row),
      detail: {
        done,
        cancelled,
        cancelledSharePercent: denominator > 0 ? round2((cancelled / denominator) * 100) : null,
        openBacklogCreatedInWindow: toNumber(detailRow?.open_backlog),
        doneCreatedInWindow: toNumber(detailRow?.done_total),
        totalCreatedInWindow: toNumber(detailRow?.total_created_in_window),
      },
      definition:
        '窗口内关闭的 WorkItem 中状态为 DONE 的占比（分母为 DONE + CANCELLED）；detail 单独列出 cancelled 数量与占比，治理终止/异常失败请结合“工作项取消率”和缺陷确认率解读。',
      sql: `${sql}\n\n-- detail: created-in-window backlog\n${detailSql}`,
    });

    metrics.push({
      key: 'work_item_cancellation_rate',
      name: '工作项取消率（治理/异常终止）',
      category: 'delivery',
      ...ratioMetric({ numerator: cancelled, denominator }),
      detail: {
        cancelled,
        done,
        note: 'WorkItem 无独立取消原因字段；取消可能来自审批拒绝、非缺陷/重复等治理结论或异常终止，需结合缺陷/决策明细区分。',
      },
      definition:
        '窗口内关闭的 WorkItem 中状态为 CANCELLED 的占比（分母为 DONE + CANCELLED）；与“目标任务完成率”互补，单列为治理/异常终止信号，不并入完成率。',
      sql,
    });
  }

  // 6. Average collaboration time (seconds; never rounds sub-precision non-zero values to zero).
  {
    const defectSql = `
SELECT
  count(*)::int AS count,
  round(avg(extract(epoch FROM (d.classified_at - d.created_at)))::numeric, 2)::float8 AS avg_seconds,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (d.classified_at - d.created_at))))::numeric, 2)::float8 AS p50_seconds,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (d.classified_at - d.created_at))))::numeric, 2)::float8 AS p95_seconds
FROM defect_cases d
WHERE ${windowSql('d.classified_at')}
  AND d.status IN ${DEFINITIVE_DEFECT_STATUSES}
  AND ${projectScope('d')};`;
    const workItemSql = `
SELECT
  count(*)::int AS count,
  round(avg(extract(epoch FROM (w.closed_at - w.created_at)))::numeric, 2)::float8 AS avg_seconds,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (w.closed_at - w.created_at))))::numeric, 2)::float8 AS p50_seconds,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (w.closed_at - w.created_at))))::numeric, 2)::float8 AS p95_seconds
FROM work_items w
WHERE ${windowSql('w.closed_at')}
  AND w.status IN ('DONE', 'CANCELLED')
  AND ${projectScope('w')};`;
    const [defectRow] = await query(defectSql);
    const [workItemRow] = await query(workItemSql);
    const defectCount = toNumber(defectRow?.count);
    const workItemCount = toNumber(workItemRow?.count);
    const basis =
      defectCount > 0
        ? 'defect_classification'
        : workItemCount > 0
          ? 'work_item_resolution'
          : 'none';
    const basisRow = defectCount > 0 ? defectRow : workItemCount > 0 ? workItemRow : null;
    metrics.push({
      key: 'average_collaboration_time',
      name: '平均协作耗时',
      category: 'efficiency',
      status: basisRow ? 'ok' : 'no_data',
      numerator: null,
      denominator: defectCount > 0 ? defectCount : workItemCount,
      value: basisRow ? round2(toNumber(basisRow.avg_seconds)) : null,
      unit: 'seconds',
      detail: {
        basis,
        defectClassification: {
          count: defectCount,
          avgSeconds: defectRow?.avg_seconds ?? null,
          p50Seconds: defectRow?.p50_seconds ?? null,
          p95Seconds: defectRow?.p95_seconds ?? null,
        },
        workItemResolution: {
          count: workItemCount,
          avgSeconds: workItemRow?.avg_seconds ?? null,
          p50Seconds: workItemRow?.p50_seconds ?? null,
          p95Seconds: workItemRow?.p95_seconds ?? null,
        },
      },
      definition:
        '窗口内完成终态定性的缺陷案从创建到定性的平均耗时（单位：秒，保留 2 位小数，同时给出 p50/p95 秒数）；若无定性样本则退化为窗口内关闭 WorkItem 从创建到关闭的耗时，并在 detail.basis 标明口径；两类样本均为 0 时报 no_data。显示时按秒/分钟/小时自适应，避免小于显示精度的非零值被写成 0。',
      sql: `${defectSql}\n\n-- detail: work item resolution\n${workItemSql}`,
    });
  }

  // 7. Human intervention ratio.
  {
    const placeholders = GOVERNANCE_ACTIONS.map((_, index) => `$${index + 5}`).join(', ');
    const actionParams = [...params, ...GOVERNANCE_ACTIONS];
    const sql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE a.actor_kind = 'HUMAN')::int AS numerator
FROM audit_events a
WHERE ${windowSql('a.created_at')}
  AND a.action IN (${placeholders})
  AND ${auditScope('a')};`;
    const breakdownSql = `
SELECT
  a.action,
  coalesce(a.actor_kind::text, 'UNKNOWN') AS actor_kind,
  count(*)::int AS count
FROM audit_events a
WHERE ${windowSql('a.created_at')}
  AND a.action IN (${placeholders})
  AND ${auditScope('a')}
GROUP BY 1, 2
ORDER BY 1, 2;`;
    const messageSql = `
SELECT
  count(*)::int AS total,
  count(*) FILTER (WHERE sp.kind = 'HUMAN')::int AS human
FROM messages m
JOIN principals sp ON sp.id = m.sender_principal_id
WHERE ${windowSql('m.created_at')}
  AND ${projectScope('m')};`;
    const [row] = (await client.query(sql, actionParams)).rows;
    const breakdown = (await client.query(breakdownSql, actionParams)).rows;
    const [messageRow] = await query(messageSql);
    const breakdownMap = {};
    for (const entry of breakdown) {
      breakdownMap[`${entry.action}|${entry.actor_kind}`] = toNumber(entry.count);
    }
    const messageTotal = toNumber(messageRow?.total);
    const messageHuman = toNumber(messageRow?.human);
    metrics.push({
      key: 'human_intervention_ratio',
      name: '人工介入比例',
      category: 'governance',
      ...ratioMetric(row),
      detail: {
        breakdown: breakdownMap,
        humanMessageShare: {
          numerator: messageHuman,
          denominator: messageTotal,
          valuePercent: messageTotal > 0 ? round2((messageHuman / messageTotal) * 100) : null,
        },
      },
      definition:
        '窗口内关键治理动作（决策批准/拒绝、缺陷定性、缺陷状态推进）中由 HUMAN 主体执行的占比；另附人类发送消息占全部消息的比例作为协作侧参考。',
      sql: `${sql}\n\n-- detail: governance breakdown\n${breakdownSql}\n\n-- detail: human message share\n${messageSql}`,
    });
  }

  // 9. Message delivery success rate.
  {
    const deliverySql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE d.delivered_at IS NOT NULL)::int AS numerator,
  count(*) FILTER (WHERE d.status = 'DEAD_LETTER')::int AS dead_lettered
FROM deliveries d
WHERE ${windowSql('d.created_at')}
  AND ${projectScope('d')};`;
    const [row] = await query(deliverySql);
    const denominator = toNumber(row?.denominator);
    const delivered = toNumber(row?.numerator);
    metrics.push({
      key: 'message_delivery_success_rate',
      name: '消息投递成功率',
      category: 'reliability',
      ...ratioMetric(row),
      detail: {
        total: denominator,
        delivered,
        deadLettered: toNumber(row?.dead_lettered),
        note: '仅衡量 Delivery 是否已送达（delivered_at 非空）；Agent 处理进度见“消息处理成功率”，HANDOFF 场景见“Agent 交接成功率”。',
      },
      definition:
        '窗口内创建的 Delivery 中已送达（delivered_at 非空）的占比（分母 = 全部 Delivery）；窗口边缘尚未投递的记录按未成功计入。与“消息处理成功率”“Agent 交接成功率”为三个独立指标。',
      sql: deliverySql,
    });
  }

  // 10. Message processing success rate (AGENT recipients only; human inbox is read-only and permanent PENDING).
  {
    const inboxSql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE ie.status = 'PROCESSED')::int AS numerator,
  count(*) FILTER (WHERE ie.status = 'ACKNOWLEDGED')::int AS acknowledged,
  count(*) FILTER (WHERE ie.status = 'PENDING')::int AS pending
FROM inbox_entries ie
JOIN principals rp ON rp.id = ie.recipient_principal_id AND rp.kind = 'AGENT'
WHERE ${windowSql('ie.created_at')}
  AND ${projectScope('ie')};`;
    const [row] = await query(inboxSql);
    const denominator = toNumber(row?.denominator);
    metrics.push({
      key: 'message_processing_success_rate',
      name: '消息处理成功率（Agent 收件人）',
      category: 'reliability',
      ...ratioMetric(row),
      detail: {
        agentInbox: {
          total: denominator,
          processed: toNumber(row?.numerator),
          acknowledged: toNumber(row?.acknowledged),
          pending: toNumber(row?.pending),
        },
        note: '仅统计 AGENT 收件人的 Inbox 条目；人类收件箱只读且设计上永久 PENDING，不计入处理成功率。',
      },
      definition:
        '窗口内 AGENT 收件人的 Inbox 条目中状态为 PROCESSED 的占比（ack/process 仅 AGENT 主体可调用）；人类收件箱只读不参与。与“消息投递成功率”（Delivery 送达）和“Agent 交接成功率”（HANDOFF 全部收件人处理）分开统计。',
      sql: inboxSql,
    });
  }

  // 8. Broadcast audience accuracy.
  {
    const sql = `
WITH snapshots AS (
  SELECT s.id, s.message_id, s.member_count, s.resolved_by_principal_id, m.sender_principal_id
  FROM audience_snapshots s
  JOIN messages m ON m.id = s.message_id
  WHERE ${windowSql('s.resolved_at')}
    AND ${projectScope('s')}
),
evaluated AS (
  SELECT s.id,
    s.member_count = (
      SELECT count(*) FROM audience_snapshot_members sm WHERE sm.snapshot_id = s.id
    ) AS count_matches,
    s.resolved_by_principal_id = s.sender_principal_id AS resolved_by_sender,
    NOT EXISTS (
      SELECT 1
      FROM deliveries d
      WHERE d.message_id = s.message_id
        AND d.recipient_principal_id <> s.sender_principal_id
        AND NOT EXISTS (
          SELECT 1 FROM audience_snapshot_members sm
          WHERE sm.snapshot_id = s.id AND sm.principal_id = d.recipient_principal_id
        )
    ) AS no_extra_deliveries,
    NOT EXISTS (
      SELECT 1
      FROM audience_snapshot_members sm
      WHERE sm.snapshot_id = s.id
        AND sm.principal_id <> s.sender_principal_id
        AND NOT EXISTS (
          SELECT 1 FROM deliveries d
          WHERE d.message_id = s.message_id AND d.recipient_principal_id = sm.principal_id
        )
    ) AS no_missing_deliveries
  FROM snapshots s
)
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (
    WHERE count_matches AND resolved_by_sender AND no_extra_deliveries AND no_missing_deliveries
  )::int AS numerator,
  count(*) FILTER (WHERE NOT count_matches)::int AS member_count_mismatch,
  count(*) FILTER (WHERE NOT resolved_by_sender)::int AS resolved_by_mismatch,
  count(*) FILTER (WHERE NOT no_extra_deliveries)::int AS extra_deliveries,
  count(*) FILTER (WHERE NOT no_missing_deliveries)::int AS missing_deliveries
FROM evaluated;`;
    const [row] = await query(sql);
    const numerator = toNumber(row?.numerator);
    const denominator = toNumber(row?.denominator);
    metrics.push({
      key: 'broadcast_audience_accuracy',
      name: '广播受众正确率',
      category: 'governance',
      ...ratioMetric(row),
      detail: {
        memberCountMismatch: toNumber(row?.member_count_mismatch),
        resolvedByMismatch: toNumber(row?.resolved_by_mismatch),
        extraDeliveries: toNumber(row?.extra_deliveries),
        missingDeliveries: toNumber(row?.missing_deliveries),
        accurateSnapshots: numerator,
        totalSnapshots: denominator,
      },
      definition:
        '窗口内解析的公告受众快照中，member_count 与快照成员数一致、发布者即受众解析人、投递集合恰好等于快照成员（排除发布者）而无额外或缺失投递的占比。',
      sql,
    });
  }

  // 12. Approved fix merge rate (decomposition of patch outcomes).
  {
    const sql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE pp.status = 'MERGED')::int AS numerator,
  count(*) FILTER (WHERE pp.status = 'MERGED_UNAUTHORIZED')::int AS merged_unauthorized
FROM patch_proposals pp
WHERE ${windowSql('pp.merged_at')}
  AND pp.status IN ('MERGED', 'MERGED_UNAUTHORIZED')
  AND ${projectScope('pp')};`;
    const [row] = await query(sql);
    metrics.push({
      key: 'approved_fix_merge_rate',
      name: '已批准修复合入率',
      category: 'delivery',
      ...ratioMetric(row),
      detail: {
        merged: toNumber(row?.numerator),
        mergedUnauthorized: toNumber(row?.merged_unauthorized),
        note: '分母为窗口内进入合并终态（MERGED + MERGED_UNAUTHORIZED）的补丁；MERGED_UNAUTHORIZED 为外部绕过授权合并，需单独告警调查。',
      },
      definition:
        '窗口内进入合并终态的补丁中具备有效批准（状态 MERGED）的占比（分母 = MERGED + MERGED_UNAUTHORIZED）；与缺陷确认率、工作项完成/取消率一起区分合理治理终止与异常结果。',
      sql,
    });
  }

  // 13. Fault recovery rate.
  {
    const outboxSql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE o.status = 'DONE')::int AS numerator,
  count(*) FILTER (WHERE o.status = 'DEAD_LETTER')::int AS dead_lettered
FROM outbox_events o
WHERE ${windowSql('o.created_at')}
  AND o.attempts > 0
  AND ${projectScope('o')};`;
    const deliverySql = `
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE d.delivered_at IS NOT NULL)::int AS numerator,
  count(*) FILTER (WHERE d.status = 'DEAD_LETTER')::int AS dead_lettered
FROM deliveries d
WHERE ${windowSql('d.created_at')}
  AND d.attempt_count > 1
  AND ${projectScope('d')};`;
    const [outboxRow] = await query(outboxSql);
    const [deliveryRow] = await query(deliverySql);
    const outboxDen = toNumber(outboxRow?.denominator);
    const deliveryDen = toNumber(deliveryRow?.denominator);
    const chosen = outboxDen > 0 ? outboxRow : deliveryDen > 0 ? deliveryRow : null;
    const basis = outboxDen > 0 ? 'outbox_event' : deliveryDen > 0 ? 'delivery' : 'none';
    metrics.push({
      key: 'fault_recovery_rate',
      name: '故障恢复率',
      category: 'reliability',
      ...ratioMetric({
        numerator: chosen ? toNumber(chosen.numerator) : 0,
        denominator: chosen ? toNumber(chosen.denominator) : 0,
        status: chosen ? 'ok' : 'no_data',
      }),
      detail: {
        basis,
        outboxRetried: {
          total: outboxDen,
          recovered: toNumber(outboxRow?.numerator),
          deadLettered: toNumber(outboxRow?.dead_lettered),
        },
        deliveryRetried: {
          total: deliveryDen,
          recovered: toNumber(deliveryRow?.numerator),
          deadLettered: toNumber(deliveryRow?.dead_lettered),
        },
        deliveryRetriedBasis: 'attempt_count > 1 (at least one failed attempt before success)',
      },
      definition:
        '窗口内经历过重试的事件中最终恢复成功的占比：Outbox 以 attempts > 0 为重试样本（成功首投 attempts 保持 0），Delivery 以 attempt_count > 1 为至少一次失败后重试成功的样本（attempt_count 为总尝试次数）；优先以 Outbox 重试样本为读数，无样本时退化到 Delivery 重试样本，二者均为 0 时报 no_data。',
      sql: `${outboxSql}\n\n-- detail: delivery retries\n${deliverySql}`,
    });
  }

  // 10. Audit coverage.
  {
    const coreCte = `
WITH core AS (
  SELECT 'message' AS rt, m.id::text AS rid
  FROM messages m
  WHERE ${windowSql('m.created_at')} AND ${projectScope('m')}
  UNION ALL
  SELECT 'defect_case', d.id::text
  FROM defect_cases d
  WHERE ${windowSql('d.created_at')} AND ${projectScope('d')}
  UNION ALL
  SELECT 'decision', dc.id::text
  FROM decisions dc
  WHERE ${windowSql('dc.created_at')} AND ${projectScope('dc')}
  UNION ALL
  SELECT 'work_item', w.id::text
  FROM work_items w
  WHERE ${windowSql('w.created_at')} AND ${projectScope('w')}
  UNION ALL
  SELECT 'artifact', a.id::text
  FROM artifacts a
  WHERE ${windowSql('a.created_at')} AND ${projectScope('a')}
  UNION ALL
  SELECT 'patch_proposal', pp.id::text
  FROM patch_proposals pp
  WHERE ${windowSql('pp.created_at')} AND ${projectScope('pp')}
  UNION ALL
  SELECT 'verification_run', vr.id::text
  FROM verification_runs vr
  WHERE ${windowSql('vr.created_at')} AND ${projectScope('vr')}
),
evaluated AS (
  SELECT core.rt,
    EXISTS (
      SELECT 1 FROM audit_events ae
      WHERE ae.resource_type = core.rt AND ae.resource_id = core.rid
    ) AS audited
  FROM core
)`;
    const sql = `${coreCte}
SELECT
  count(*)::int AS denominator,
  count(*) FILTER (WHERE audited)::int AS numerator
FROM evaluated;`;
    const breakdownSql = `${coreCte}
SELECT
  rt,
  count(*)::int AS total,
  count(*) FILTER (WHERE audited)::int AS audited
FROM evaluated
GROUP BY rt
ORDER BY rt;`;
    const [row] = await query(sql);
    const breakdownRows = await query(breakdownSql);
    const byType = {};
    for (const entry of breakdownRows) {
      byType[entry.rt] = {
        total: toNumber(entry.total),
        audited: toNumber(entry.audited),
      };
    }
    metrics.push({
      key: 'audit_coverage',
      name: '审计覆盖率',
      category: 'governance',
      ...ratioMetric(row),
      detail: { byResourceType: byType },
      definition:
        '窗口内创建的核心资源（message / defect_case / decision / work_item / artifact / patch_proposal / verification_run）中，存在至少一条 resource_type + resource_id 精确匹配的审计事件的占比。',
      sql: `${sql}\n\n-- detail: per resource type\n${breakdownSql}`,
    });
  }

  // 11. Cross-project / cross-tenant denied events (target 0).
  {
    const reasonPlaceholders = DENIED_SCOPE_REASONS.map((_, index) => `$${index + 5}`).join(', ');
    const deniedParams = [...params, ...DENIED_SCOPE_REASONS];
    const sql = `
SELECT
  coalesce(a.metadata->>'reason', 'UNKNOWN') AS reason,
  count(*)::int AS count
FROM audit_events a
WHERE ${windowSql('a.created_at')}
  AND a.action = 'authz.denied'
  AND a.outcome = 'DENIED'
  AND a.metadata->>'reason' IN (${reasonPlaceholders})
  AND ${auditScope('a')}
GROUP BY 1
ORDER BY 2 DESC;`;
    const rows = (await client.query(sql, deniedParams)).rows;
    const breakdown = {};
    let total = 0;
    for (const entry of rows) {
      const count = toNumber(entry.count);
      breakdown[entry.reason] = count;
      total += count;
    }
    metrics.push({
      key: 'cross_project_unauthorized_events',
      name: '跨项目越权事件',
      category: 'security',
      status: 'ok',
      numerator: total,
      denominator: null,
      value: total,
      unit: 'events',
      target: 0,
      met: total === 0,
      detail: { byReason: breakdown },
      definition:
        '窗口内审计为 authz.denied 且 reason 属于项目/租户/会话/频道/ACL 越界族的事件数（target = 0）。被拒绝的越权尝试如实计入；成功越权由授权测试基线与硬性安全门禁保证为 0，无法仅凭审计事件计数。',
      sql,
    });
  }

  return metrics;
}

function formatDurationSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return String(value);
  if (seconds > 0 && seconds < 0.01) return '<0.01 s';
  if (Math.abs(seconds) < 60) {
    return `${seconds.toFixed(2).replace(/\.?0+$/, '')} s`;
  }
  if (Math.abs(seconds) < 3600) {
    return `${(seconds / 60).toFixed(1)} min（${seconds.toFixed(1)} s）`;
  }
  return `${(seconds / 3600).toFixed(2)} h（${seconds.toFixed(1)} s）`;
}

function formatUnitLabel(unit) {
  if (unit === '%') return '%';
  if (unit === 'seconds') return 's';
  if (unit === 'hours') return 'h';
  if (unit === 'events') return 'events';
  return unit ?? '—';
}

function formatUnitValue(value, unit) {
  if (unit === '%') return `${value}%`;
  if (unit === 'seconds') return formatDurationSeconds(value);
  if (unit === 'hours') return `${value} h`;
  if (unit === 'events') return `${value} 次`;
  return String(value);
}

function formatMetricValue(metric) {
  if (metric.status === 'no_data' || metric.value === null || metric.value === undefined) {
    return '无数据';
  }
  return formatUnitValue(metric.value, metric.unit);
}

function formatRatio(metric) {
  if (metric.denominator === null || metric.denominator === undefined)
    return `—（${metric.value}）`;
  if (metric.numerator === null || metric.numerator === undefined) {
    return `分母 ${metric.denominator}`;
  }
  return `${metric.numerator} / ${metric.denominator}`;
}

function formatDelta(metric) {
  if (metric.delta === null || metric.delta === undefined) return '—';
  if (metric.unit === 'seconds') {
    const sign = metric.delta > 0 ? '+' : metric.delta < 0 ? '-' : '';
    return `${sign}${formatDurationSeconds(Math.abs(metric.delta))}`;
  }
  const sign = metric.delta > 0 ? '+' : '';
  const unit =
    metric.unit === '%'
      ? ' pp'
      : metric.unit === 'hours'
        ? ' h'
        : metric.unit === 'events'
          ? ' 次'
          : '';
  return `${sign}${metric.delta}${unit}`;
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# RelayForge KPI 报告（${report.generatedAt}）`);
  lines.push('');
  lines.push(`- 统计窗口（UTC）：\`${report.window.since}\` → \`${report.window.until}\``);
  lines.push(
    `- 作用域：${report.scope.kind === 'all' ? '全部项目' : `${report.scope.kind} \`${report.scope.id}\``}`,
  );
  lines.push(`- 数据库：\`${report.database}\``);
  lines.push(
    `- 指标口径：见 \`docs/development/kpi-metrics.md\`（报告 JSON 含每条指标实际执行的 SQL）`,
  );
  if (report.baseline) {
    lines.push(
      `- 基线报告：\`${report.baseline.path}\`（生成于 ${report.baseline.generatedAt ?? '未知'}；窗口 ${report.baseline.window?.since ?? '?'} → ${report.baseline.window?.until ?? '?'}）`,
    );
  }
  lines.push('');
  lines.push('| 指标 | 读数 | 单位 | 分子 / 分母 | 状态 | 口径 |');
  lines.push('|---|---|---|---|---|---|');
  for (const metric of report.metrics) {
    const status = metric.status === 'ok' ? (metric.met === false ? '超目标' : '正常') : '无数据';
    lines.push(
      `| ${metric.name} | ${formatMetricValue(metric)} | ${formatUnitLabel(metric.unit)} | ${formatRatio(metric)} | ${status} | ${metric.definition} |`,
    );
  }
  lines.push('');
  if (report.baseline) {
    lines.push('## 基线对比');
    lines.push('');
    lines.push('| 指标 | 基线 | 当前 | 变化 |');
    lines.push('|---|---|---|---|');
    for (const metric of report.metrics) {
      const baselineValue =
        metric.baselineValue === null || metric.baselineValue === undefined
          ? '无数据'
          : formatUnitValue(metric.baselineValue, metric.unit);
      lines.push(
        `| ${metric.name} | ${baselineValue} | ${formatMetricValue(metric)} | ${formatDelta(metric)} |`,
      );
    }
    lines.push('');
  }
  lines.push('## 指标明细');
  for (const metric of report.metrics) {
    lines.push('');
    lines.push(`### ${metric.name}（\`${metric.key}\`）`);
    lines.push('');
    lines.push(
      `- 读数：${formatMetricValue(metric)}（${formatRatio(metric)}，status=${metric.status}）`,
    );
    if (metric.target !== undefined) {
      lines.push(`- 目标：${metric.target}；达标：${metric.met ? '是' : '否'}`);
    }
    if (metric.detail && Object.keys(metric.detail).length > 0) {
      for (const [key, value] of Object.entries(metric.detail)) {
        lines.push(
          `- ${key}：${
            typeof value === 'object' && value !== null ? `\`${JSON.stringify(value)}\`` : value
          }`,
        );
      }
    }
  }
  lines.push('');
  lines.push(
    '> `no_data` 表示统计窗口内分母为 0，报告不虚构数值；跨项目越权事件 target 为 0，被拒绝的越权尝试同样计入并需调查。',
  );
  lines.push(
    '> 样本与置信：每条读数的分子/分母与统计窗口见上表；分母 < 5 的读数仅作试点信号，不具统计置信，不应外推为生产 SLA。',
  );
  lines.push('');
  return lines.join('\n');
}

function printSummary(report) {
  console.log(`RelayForge KPI report — ${report.window.since} .. ${report.window.until}`);
  console.log(`Scope: ${report.scope.kind}${report.scope.id ? ` ${report.scope.id}` : ''}`);
  console.log('');
  const nameWidth = Math.max(...report.metrics.map((metric) => metric.name.length)) + 2;
  for (const metric of report.metrics) {
    const name = metric.name.padEnd(nameWidth, ' ');
    const delta = report.baseline ? `  Δ ${formatDelta(metric)}` : '';
    console.log(
      `${name} ${formatMetricValue(metric).padStart(10, ' ')}  ${formatRatio(metric)}  [${metric.status}]${delta}`,
    );
  }
}

const client = new pg.Client({
  connectionString: databaseUrl,
  application_name: 'relayforge-kpi-report',
});

let exitCode = 0;
try {
  await client.connect();
  await client.query('BEGIN TRANSACTION READ ONLY');
  await client.query("SET LOCAL statement_timeout = '60s'");
  const metrics = await collectMetrics(client);
  await client.query('COMMIT');
  if (baselineReport) attachBaseline(metrics, baselineReport);

  const report = {
    schemaVersion: '1.1',
    generatedAt: new Date().toISOString(),
    window: { since: sinceIso, until: untilIso },
    scope,
    database: databaseLabel(databaseUrl),
    baseline: baselineReport
      ? {
          path: baselinePath,
          generatedAt: baselineReport.generatedAt ?? null,
          window: baselineReport.window ?? null,
          scope: baselineReport.scope ?? null,
          database: baselineReport.database ?? null,
        }
      : null,
    metrics,
    summary: {
      totalMetrics: metrics.length,
      ok: metrics.filter((metric) => metric.status === 'ok').length,
      noData: metrics.filter((metric) => metric.status === 'no_data').length,
      crossProjectUnauthorizedEvents:
        metrics.find((metric) => metric.key === 'cross_project_unauthorized_events')?.value ?? null,
    },
  };

  mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, `kpi-report-${stamp}.json`);
  const mdPath = path.join(outDir, `kpi-report-${stamp}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdPath, renderMarkdown(report), 'utf8');

  printSummary(report);
  console.log('');
  console.log(`JSON: ${jsonPath}`);
  console.log(`Markdown: ${mdPath}`);

  const violations = report.summary.crossProjectUnauthorizedEvents;
  if (flags['fail-on-violations'] && violations !== 0) {
    console.error(`Cross-project/tenant denied events = ${violations}; target is 0.`);
    exitCode = 1;
  }
} catch (error) {
  try {
    await client.query('ROLLBACK');
  } catch {
    // connection may already be closed
  }
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
} finally {
  await client.end().catch(() => {});
}

process.exit(exitCode);
