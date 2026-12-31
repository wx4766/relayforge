import { useMemo } from 'react';
import { api, listAuditEventsOrEmpty } from '../lib/api';
import { formatDateTime, humanizeAction, shortId } from '../lib/format';
import { DEFECT_STATUS_LABELS } from '../lib/transitions';
import { usePrincipalDirectory } from '../lib/directory';
import { useAsyncData } from '../lib/query';
import {
  IconApproval,
  IconArrowRight,
  IconBox,
  IconBug,
  IconBot,
  IconPlus,
  IconShield,
} from '../lib/icons';
import { navigate } from '../lib/router';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  KpiCard,
  LoadingBlock,
  Meter,
  StatusDot,
} from '../components/ui/Primitives';
import { PageHeader } from '../components/PageHeader';
import { DefectStatusPill, SeverityPill } from '../components/StatusPill';
import type { Organization, Project } from '../lib/types';

export function OverviewPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const directory = usePrincipalDirectory(organization.id, project.id);
  const defects = useAsyncData(`defects:${project.id}`, () => api.listDefectCases(project.id), {
    pollMs: 15_000,
  });
  const agents = useAsyncData(`agents:${project.id}`, () => api.listProjectAgents(project.id), {
    pollMs: 15_000,
  });
  const decisions = useAsyncData(`decisions:${project.id}`, () => api.listDecisions(project.id), {
    pollMs: 15_000,
  });
  const artifacts = useAsyncData(`artifacts:${project.id}`, () => api.listArtifacts(project.id), {
    pollMs: 20_000,
  });
  const audit = useAsyncData(
    `audit:${organization.id}:${project.id}`,
    () => listAuditEventsOrEmpty(organization.id, { projectId: project.id, limit: 12 }),
    { pollMs: 20_000 },
  );
  const deps = useAsyncData('shell:health', () => api.getDependencyHealth(), { pollMs: 30_000 });

  const items = defects.data ?? [];
  const pending = (decisions.data ?? []).filter((d) => d.status === 'PENDING');
  const onlineAgents = (agents.data ?? []).filter((a) => a.presence?.online).length;
  const activeArtifacts = (artifacts.data ?? []).filter((a) => a.status === 'AVAILABLE').length;
  const confirmed = items.filter((d) => d.status === 'CONFIRMED').length;

  const statusBreakdown = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [items]);

  // The API returns cases oldest-first; the overview card promises "most
  // recently updated", so sort a copy by updatedAt descending before slicing.
  const recentDefects = useMemo(
    () => [...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 8),
    [items],
  );

  const loading = defects.loading && !defects.data;

  return (
    <div className="page">
      <PageHeader
        eyebrow={`项目总览 · ${organization.name}`}
        title={project.name}
        description="任务、证据、状态与决策的受治理协作视图。"
        actions={
          <>
            <Button onClick={() => navigate({ name: 'defects' })}>查看全部缺陷</Button>
            <Button
              variant="primary"
              onClick={() => {
                window.location.hash = '#/defects?create=1';
              }}
            >
              <IconPlus size={15} /> 新建疑似缺陷
            </Button>
          </>
        }
      />

      {loading ? (
        <Card>
          <LoadingBlock rows={4} />
        </Card>
      ) : (
        <>
          <div className="grid grid--kpi">
            <KpiCard
              label="缺陷案例"
              value={items.length}
              foot={`${confirmed} 项已确认 · ${items.length - confirmed} 项在流程中`}
              icon={<IconBug size={15} />}
              tone="accent"
            />
            <KpiCard
              label="待人工审批"
              value={pending.length}
              foot="需人类成员在服务端授权"
              icon={<IconApproval size={15} />}
              tone={pending.length > 0 ? 'warning' : 'success'}
            />
            <KpiCard
              label="在线 Agent"
              value={`${onlineAgents} / ${agents.data?.length ?? 0}`}
              foot="心跳推导的在线状态"
              icon={<IconBot size={15} />}
              tone="info"
            />
            <KpiCard
              label="可用证据工件"
              value={activeArtifacts}
              foot="不可变 S3 对象 · SHA-256 校验"
              icon={<IconBox size={15} />}
              tone="success"
            />
          </div>

          <div className="grid grid--main-aside">
            <div className="stack">
              <Card className="card--flush">
                <CardHead
                  title="缺陷工作流"
                  subtitle="按最近更新排序 · 状态驱动推进"
                  actions={
                    <a className="btn-link" href="#/defects">
                      全部 <IconArrowRight size={13} />
                    </a>
                  }
                />
                {items.length === 0 ? (
                  <EmptyState
                    icon={<IconBug size={20} />}
                    title="暂无缺陷案例"
                    description="创建第一个疑似缺陷，启动人类与 Agent 的受治理证据协作。"
                    action={
                      <a className="btn btn--primary" href="#/defects">
                        进入缺陷协作
                      </a>
                    }
                  />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>案例</th>
                          <th>状态</th>
                          <th className="u-hide-xs">严重度</th>
                          <th className="u-hide-xs">更新于</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentDefects.map((item) => (
                          <tr key={item.id}>
                            <td className="cell-grow">
                              <a className="row-title u-truncate" href={`#/defects/${item.id}`}>
                                {item.title}
                              </a>
                              <div className="row-sub mono">{shortId(item.id)}</div>
                            </td>
                            <td className="nowrap">
                              <DefectStatusPill status={item.status} />
                            </td>
                            <td className="u-hide-xs">
                              <SeverityPill severity={item.severity} />
                            </td>
                            <td className="u-muted u-nums nowrap u-hide-xs">
                              {formatDateTime(item.updatedAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              <Card className="card--flush">
                <CardHead
                  title="最近审计事件"
                  subtitle="关键操作全部落库，可按 Trace/Request ID 追踪"
                  actions={
                    <a className="btn-link" href="#/audit">
                      审计日志 <IconArrowRight size={13} />
                    </a>
                  }
                />
                {(audit.data?.items ?? []).length === 0 ? (
                  <EmptyState icon={<IconShield size={20} />} title="暂无审计事件" />
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>动作</th>
                          <th>结果</th>
                          <th>主体</th>
                          <th>时间</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(audit.data?.items ?? []).slice(0, 7).map((event) => (
                          <tr key={event.id}>
                            <td className="u-truncate">{humanizeAction(event.action)}</td>
                            <td>
                              <Badge
                                tone={
                                  event.outcome === 'SUCCESS'
                                    ? 'success'
                                    : event.outcome === 'DENIED'
                                      ? 'danger'
                                      : 'warning'
                                }
                                small
                              >
                                {event.outcome === 'SUCCESS'
                                  ? '成功'
                                  : event.outcome === 'DENIED'
                                    ? '拒绝'
                                    : '失败'}
                              </Badge>
                            </td>
                            <td>{directory.name(event.actorPrincipalId)}</td>
                            <td className="u-muted u-nums nowrap">
                              <span className="audit-time-date">
                                {formatDateTime(event.createdAt).slice(0, 11)}
                              </span>
                              {formatDateTime(event.createdAt).slice(11)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>

            <div className="stack">
              <Card className="card--flush">
                <CardHead
                  title="待你处理"
                  subtitle="合并授权与人工决策"
                  actions={
                    <a className="btn-link" href="#/approvals">
                      审批中心
                    </a>
                  }
                />
                {pending.length === 0 ? (
                  <EmptyState
                    icon={<IconApproval size={20} />}
                    title="没有待决请求"
                    description="所有审批均已处理完毕。"
                  />
                ) : (
                  <div className="stack" style={{ padding: 14 }}>
                    {pending.slice(0, 5).map((decision) => (
                      <button
                        key={decision.id}
                        type="button"
                        className="decision-item decision-item--pending"
                        onClick={() => navigate({ name: 'approvals', id: decision.id })}
                      >
                        <div className="u-row-between">
                          <span className="u-grow u-truncate" style={{ fontWeight: 600 }}>
                            {decision.title ?? decision.action}
                          </span>
                          <Badge tone="warning" small>
                            待决
                          </Badge>
                        </div>
                        <div className="u-muted small u-truncate">
                          {decision.reason ?? decision.decisionType}
                        </div>
                        <div className="u-muted mono">{formatDateTime(decision.createdAt)}</div>
                      </button>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="card--pad">
                <div className="section-label">状态分布</div>
                {statusBreakdown.length === 0 ? (
                  <div className="u-muted small">尚未产生缺陷数据</div>
                ) : (
                  <div className="stack" style={{ gap: 10 }}>
                    <div className="stat-strip">
                      {statusBreakdown.map(([status, count]) => (
                        <span
                          key={status}
                          style={{
                            width: `${(count / items.length) * 100}%`,
                            background:
                              status === 'CONFIRMED'
                                ? 'var(--success)'
                                : status === 'SUSPECTED'
                                  ? 'var(--accent)'
                                  : status === 'INVESTIGATING'
                                    ? 'var(--info)'
                                    : status === 'NEED_MORE_EVIDENCE'
                                      ? 'var(--warning)'
                                      : 'var(--text-tertiary)',
                          }}
                        />
                      ))}
                    </div>
                    {statusBreakdown.map(([status, count]) => (
                      <div key={status} className="u-row-between small">
                        <span className="u-secondary">
                          {DEFECT_STATUS_LABELS[status as keyof typeof DEFECT_STATUS_LABELS] ??
                            status}
                        </span>
                        <span className="u-nums u-mono">{count}</span>
                      </div>
                    ))}
                    <div style={{ marginTop: 4 }}>
                      <Meter
                        value={items.length ? (confirmed / items.length) * 100 : 0}
                        tone="success"
                      />
                    </div>
                    <div className="u-muted" style={{ fontSize: 10 }}>
                      确认率 {items.length ? Math.round((confirmed / items.length) * 100) : 0}%
                    </div>
                  </div>
                )}
              </Card>

              <Card className="card--pad">
                <div className="u-row-between" style={{ marginBottom: 12 }}>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    系统脉搏
                  </div>
                  <a href="#/health" className="btn-link" style={{ fontSize: 11 }}>
                    详情
                  </a>
                </div>
                <div className="stack" style={{ gap: 9 }}>
                  {Object.entries(deps.data?.dependencies ?? {}).map(([key, value]) => (
                    <div key={key} className="u-row-between small">
                      <span className="u-row u-secondary">
                        <StatusDot
                          tone={
                            value.status === 'ok'
                              ? 'ok'
                              : value.status === 'disabled'
                                ? 'neutral'
                                : 'warn'
                          }
                        />
                        {key === 'objectStorage'
                          ? '对象存储'
                          : key === 'database'
                            ? '数据库'
                            : 'GitHub'}
                      </span>
                      <span className="u-muted mono">{value.status}</span>
                    </div>
                  ))}
                  {!deps.data && <div className="u-muted small">正在探测…</div>}
                </div>
              </Card>

              <Card className="card--pad">
                <div className="section-label">协作成员</div>
                <div className="stack" style={{ gap: 8 }}>
                  {(agents.data ?? []).slice(0, 5).map((agent) => (
                    <div key={agent.id} className="u-row-between">
                      <span className="identity">
                        <Avatar name={agent.name} kind="AGENT" size="sm" />
                        <span className="identity-name u-truncate">{agent.name}</span>
                      </span>
                      <StatusDot tone={agent.presence?.online ? 'ok' : 'neutral'} />
                    </div>
                  ))}
                  {!agents.data?.length && <div className="u-muted small">暂无注册 Agent</div>}
                </div>
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
