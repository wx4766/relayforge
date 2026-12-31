import { useState } from 'react';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useAsyncData } from '../lib/query';
import { IconActivity, IconDatabase, IconRefresh, IconServer } from '../lib/icons';
import {
  Badge,
  Button,
  Card,
  CardHead,
  KpiCard,
  LoadingBlock,
  Meter,
  StatusDot,
} from '../components/ui/Primitives';
import { PageHeader } from '../components/PageHeader';
import type { DependencyHealth, HealthReport, WorkerHealthReport } from '../lib/types';

export function HealthPage() {
  const [tick, setTick] = useState(0);
  const liveness = useAsyncData<HealthReport & { uptimeSeconds?: number }>(
    `health:live:${tick}`,
    () => api.getLiveness(),
    { pollMs: 15_000, staleMs: 0 },
  );
  const readiness = useAsyncData<
    HealthReport & {
      checks?: Record<string, { status: string; latencyMs: number; detail?: string }>;
    }
  >(`health:ready:${tick}`, () => api.getReadiness(), { pollMs: 15_000, staleMs: 0 });
  const dependencies = useAsyncData<DependencyHealth>(
    `health:deps:${tick}`,
    () => api.getDependencyHealth(),
    {
      pollMs: 15_000,
      staleMs: 0,
    },
  );
  const worker = useAsyncData<WorkerHealthReport>(
    `health:worker:${tick}`,
    () => api.getWorkerHealth(),
    {
      pollMs: 15_000,
      staleMs: 0,
    },
  );

  const refreshAll = () => setTick((t) => t + 1);
  const w = worker.data?.worker;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Phase 4 · Probes"
        title="运行健康"
        description="分层探针：存活、就绪（DB + 迁移）、依赖诊断与 Worker 积压；非关键依赖降级不影响就绪。"
        actions={
          <Button onClick={refreshAll}>
            <IconRefresh size={14} /> 立即探测
          </Button>
        }
      />

      {(liveness.loading || readiness.loading || dependencies.loading || worker.loading) &&
      !dependencies.data ? (
        <Card>
          <LoadingBlock rows={5} />
        </Card>
      ) : (
        <>
          <div className="grid grid--kpi">
            <KpiCard
              label="存活 /health/live"
              value={liveness.data?.status === 'ok' ? 'OK' : 'DOWN'}
              foot={
                typeof liveness.data?.uptimeSeconds === 'number'
                  ? `运行 ${liveness.data.uptimeSeconds}s · 不检查依赖`
                  : '仅进程存活，不检查依赖'
              }
              icon={<StatusDot tone="ok" />}
              tone="success"
            />
            <KpiCard
              label="就绪 /health/ready"
              value={readiness.data?.status === 'ok' ? 'READY' : 'UNAVAILABLE'}
              foot="数据库 + 迁移状态"
              icon={<IconDatabase size={15} />}
              tone={readiness.data?.status === 'ok' ? 'success' : 'danger'}
            />
            <KpiCard
              label="依赖 /health/dependencies"
              value={dependencies.data?.status === 'ok' ? 'OK' : 'DEGRADED'}
              foot="DB · Object Storage · GitHub"
              icon={<IconServer size={15} />}
              tone={dependencies.data?.status === 'ok' ? 'success' : 'warning'}
            />
            <KpiCard
              label="Worker /health/worker"
              value={worker.data?.status ?? '—'}
              foot="Outbox · Delivery · Inbox · Lease"
              icon={<IconActivity size={15} />}
              tone={worker.data?.status === 'ok' ? 'success' : 'warning'}
            />
          </div>

          <div className="grid grid--2">
            <Card className="card--flush">
              <CardHead
                title="依赖诊断"
                subtitle={`探测时间 ${formatDateTime(dependencies.data?.timestamp)}`}
              />
              <div className="card-body stack">
                {Object.entries(dependencies.data?.dependencies ?? {}).map(([key, value]) => (
                  <div
                    key={key}
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--surface-2)',
                    }}
                  >
                    <div className="u-row-between">
                      <span className="u-row">
                        <StatusDot
                          tone={
                            value.status === 'ok'
                              ? 'ok'
                              : value.status === 'disabled'
                                ? 'neutral'
                                : 'warn'
                          }
                        />
                        <strong className="small">{key}</strong>
                      </span>
                      <Badge
                        tone={
                          value.status === 'ok'
                            ? 'success'
                            : value.status === 'disabled'
                              ? 'neutral'
                              : 'warning'
                        }
                        small
                      >
                        {value.status}
                      </Badge>
                    </div>
                    <div className="u-muted small mono" style={{ marginTop: 6 }}>
                      {value.latencyMs !== undefined ? `${value.latencyMs}ms` : ''}
                      {value.versioning ? ` · versioning: ${value.versioning}` : ''}
                      {value.detail ? ` · ${value.detail}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="card--flush">
              <CardHead title="就绪检查" subtitle="任何检查失败将返回 503 并摘除流量" />
              <div className="card-body stack">
                {Object.entries(readiness.data?.checks ?? {}).map(([key, value]) => (
                  <div
                    key={key}
                    className="u-row-between"
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--surface-2)',
                    }}
                  >
                    <span className="u-row">
                      <StatusDot tone={value.status === 'ok' ? 'ok' : 'err'} />
                      <strong className="small">{key}</strong>
                    </span>
                    <span className="u-muted small u-nums">
                      {value.latencyMs}ms · {value.status}
                    </span>
                  </div>
                ))}
                <div className="u-muted small">
                  Request ID: <span className="mono">{readiness.data?.requestId ?? '—'}</span>
                </div>
              </div>
            </Card>
          </div>

          {w && (
            <Card className="card--flush">
              <CardHead title="Worker 队列健康" subtitle="积压、死信与租约状态" />
              <div className="card-body">
                <div className="grid grid--3" style={{ gap: 14 }}>
                  <QueueCard
                    title="Outbox"
                    data={w.outbox}
                    threshold={worker.data?.thresholds?.maxOutboxBacklog}
                  />
                  <QueueCard title="Delivery" data={w.delivery} />
                  <QueueCard
                    title="Inbox"
                    data={w.inbox}
                    threshold={worker.data?.thresholds?.maxInboxAgeSeconds}
                  />
                </div>
                <div
                  className="u-row-between small"
                  style={{
                    marginTop: 16,
                    paddingTop: 12,
                    borderTop: '1px solid var(--border-subtle)',
                  }}
                >
                  <span className="u-secondary">
                    活跃租约 <strong className="u-nums">{w.leases.active}</strong> · 过期租约{' '}
                    <strong className="u-nums">{w.leases.overdue}</strong>
                  </span>
                  <span className="u-muted">最近成功 {formatDateTime(w.lastSuccessAt)}</span>
                </div>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function QueueCard({
  title,
  data,
  threshold,
}: {
  title: string;
  data: Record<string, unknown>;
  threshold?: number;
}) {
  const pending = Number(data.pending ?? 0);
  const deadLetter = Number(data.deadLetter ?? 0);
  const ratio = threshold ? Math.min(100, (pending / Math.max(1, threshold)) * 100) : 0;
  return (
    <div
      style={{
        padding: 14,
        borderRadius: 9,
        border: '1px solid var(--border-subtle)',
        background: 'var(--surface-2)',
      }}
    >
      <div className="u-row-between" style={{ marginBottom: 10 }}>
        <strong className="small">{title}</strong>
        <Badge tone={deadLetter > 0 ? 'danger' : 'success'} small dot>
          {deadLetter > 0 ? '有死信' : '正常'}
        </Badge>
      </div>
      <div className="kpi-value" style={{ fontSize: 22 }}>
        {pending}
      </div>
      <div className="u-muted small" style={{ marginBottom: 8 }}>
        pending {threshold !== undefined ? `/ 阈值 ${threshold}` : ''} · DLQ {deadLetter}
      </div>
      <Meter value={ratio} tone={ratio > 80 ? 'danger' : ratio > 50 ? 'warning' : 'accent'} />
    </div>
  );
}
