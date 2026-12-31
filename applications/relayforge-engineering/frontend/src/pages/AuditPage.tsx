import { useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { formatDateTime, humanizeAction, shortId, summarizeMetadata } from '../lib/format';
import { usePrincipalDirectory } from '../lib/directory';
import { useAsyncData } from '../lib/query';
import { IconAudit, IconDownload, IconRefresh, IconSearch } from '../lib/icons';
import { Badge, Button, Card, EmptyState, LoadingBlock } from '../components/ui/Primitives';
import { Input, Select } from '../components/ui/Forms';
import { Drawer } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import type { AuditEvent, Organization, Project } from '../lib/types';

const OUTCOME_TONES = { SUCCESS: 'success', DENIED: 'danger', FAILURE: 'warning' } as const;

export function AuditPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('');
  const [limit, setLimit] = useState(100);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const directory = usePrincipalDirectory(organization.id, project.id);

  const audit = useAsyncData<{ items: AuditEvent[]; limit: number; offset: number }>(
    `audit:${organization.id}:${project.id}:${limit}`,
    () => api.listAuditEvents(organization.id, { projectId: project.id, limit }),
    { pollMs: 15_000, staleMs: 8_000 },
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (audit.data?.items ?? []).filter((event) => {
      if (outcome && event.outcome !== outcome) return false;
      if (
        q &&
        !`${event.action} ${directory.name(event.actorPrincipalId)} ${shortId(event.actorPrincipalId ?? null)} ${shortId(event.resourceId ?? null)} ${event.requestId ?? ''}`
          .toLowerCase()
          .includes(q)
      )
        return false;
      return true;
    });
  }, [audit.data, directory, outcome, search]);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `relayforge-audit-${organization.slug}-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Audit Trail · Traceable"
        title="审计日志"
        description="关键操作全部留痕，关联 Request ID 与 Trace ID，支持越权拒绝追溯。"
        actions={
          <>
            <Button onClick={() => void audit.refresh()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button onClick={exportJson} disabled={filtered.length === 0}>
              <IconDownload size={14} /> 导出 JSON
            </Button>
          </>
        }
      />

      {audit.error && (
        <div className="notice notice--warning" role="status">
          当前身份无权查看组织审计日志（需要组织管理员的 <code>ack.audit.read</code> 权限）。
        </div>
      )}

      <Card className="card--flush">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <div className="toolbar-left" style={{ flex: 1 }}>
            <div className="search-box" style={{ minWidth: 240 }}>
              <IconSearch size={14} />
              <Input
                type="search"
                placeholder="搜索动作、主体、资源或 Request ID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select
              className="select--compact"
              aria-label="按结果筛选"
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
            >
              <option value="">全部结果</option>
              <option value="SUCCESS">成功</option>
              <option value="DENIED">拒绝</option>
              <option value="FAILURE">失败</option>
            </Select>
            <Select
              className="select--compact"
              aria-label="条数"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
            >
              <option value={50}>最近 50 条</option>
              <option value={100}>最近 100 条</option>
              <option value={200}>最近 200 条</option>
            </Select>
          </div>
          <div className="u-muted small u-nums">{filtered.length} 条</div>
        </div>

        {audit.loading && !audit.data ? (
          <LoadingBlock rows={6} />
        ) : filtered.length === 0 ? (
          <EmptyState icon={<IconAudit size={20} />} title="没有匹配的审计事件" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>动作</th>
                  <th>结果</th>
                  <th>主体</th>
                  <th>资源</th>
                  <th>元数据</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((event) => (
                  <tr
                    key={event.id}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelected(event)}
                  >
                    <td className="u-muted u-nums nowrap">{formatDateTime(event.createdAt)}</td>
                    <td className="u-truncate" style={{ maxWidth: 280 }}>
                      {humanizeAction(event.action)}
                    </td>
                    <td>
                      <Badge tone={OUTCOME_TONES[event.outcome]} small dot>
                        {event.outcome === 'SUCCESS'
                          ? '成功'
                          : event.outcome === 'DENIED'
                            ? '拒绝'
                            : '失败'}
                      </Badge>
                    </td>
                    <td className="u-secondary">{directory.name(event.actorPrincipalId)}</td>
                    <td className="mono u-muted">
                      {event.resourceType
                        ? `${event.resourceType}:${shortId(event.resourceId ?? null)}`
                        : '—'}
                    </td>
                    <td className="u-muted small u-truncate" style={{ maxWidth: 260 }}>
                      {summarizeMetadata(event.metadata) || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selected && (
        <Drawer
          title={humanizeAction(selected.action)}
          subtitle={`${formatDateTime(selected.createdAt)} · ${selected.outcome}`}
          onClose={() => setSelected(null)}
        >
          <div className="stack" style={{ gap: 14 }}>
            <div className="grid grid--2" style={{ gap: 10 }}>
              <FieldBox label="Actor">
                <span className="u-wrap">{directory.name(selected.actorPrincipalId)}</span>
              </FieldBox>
              <FieldBox label="Actor Kind">
                <span className="mono">{selected.actorKind ?? '—'}</span>
              </FieldBox>
              <FieldBox label="Resource Type">
                <span className="mono">{selected.resourceType ?? '—'}</span>
              </FieldBox>
              <FieldBox label="Resource ID">
                <span className="mono u-wrap">{selected.resourceId ?? '—'}</span>
              </FieldBox>
              <FieldBox label="Request ID">
                <span className="mono u-wrap">{selected.requestId ?? '—'}</span>
              </FieldBox>
              <FieldBox label="Outcome">
                <Badge tone={OUTCOME_TONES[selected.outcome]} small>
                  {selected.outcome}
                </Badge>
              </FieldBox>
            </div>
            <div>
              <div className="section-label">原始动作</div>
              <code>{selected.action}</code>
            </div>
            <div>
              <div className="section-label">Metadata</div>
              <pre
                className="mono u-wrap"
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: 'var(--surface-code)',
                  border: '1px solid var(--border-subtle)',
                  margin: 0,
                }}
              >
                {selected.metadata ? JSON.stringify(selected.metadata, null, 2) : '—'}
              </pre>
            </div>
          </div>
        </Drawer>
      )}
    </div>
  );
}

function FieldBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      style={{
        padding: 10,
        borderRadius: 8,
        border: '1px solid var(--border-subtle)',
        background: 'var(--surface-2)',
      }}
    >
      <div className="eyebrow" style={{ marginBottom: 4 }}>
        {label}
      </div>
      <div className="small u-secondary u-wrap">{children}</div>
    </div>
  );
}
