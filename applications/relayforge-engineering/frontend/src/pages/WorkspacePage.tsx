import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, formatTime, shortId } from '../lib/format';
import { DEFECT_SEVERITIES, DEFECT_STATUS_LABELS, DEFECT_STATUS_ORDER } from '../lib/transitions';
import type {
  AgentRegistration,
  Decision,
  DefectCaseView,
  DefectSeverity,
  DefectStatus,
  Organization,
  Project,
} from '../lib/types';
import { Notice } from '../components/Notice';
import { DefectStatusPill, SeverityPill, VerdictPill } from '../components/StatusPill';

interface WorkspacePageProps {
  organization: Organization;
  project: Project;
  onPendingCount: (count: number | null) => void;
}

export function WorkspacePage({ organization, project, onPendingCount }: WorkspacePageProps) {
  const [defects, setDefects] = useState<DefectCaseView[]>([]);
  const [agents, setAgents] = useState<AgentRegistration[]>([]);
  const [pendingDecisions, setPendingDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<DefectStatus | 'ALL'>('ALL');

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<DefectSeverity>('MEDIUM');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [defectList, agentList, decisions] = await Promise.all([
        api.listDefectCases(project.id),
        api.listProjectAgents(project.id).catch(() => []),
        api.listDecisions(project.id, { status: 'PENDING' }),
      ]);
      setDefects(defectList);
      setAgents(agentList);
      setPendingDecisions(decisions);
      onPendingCount(decisions.length);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [project.id, onPendingCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const byStatus = new Map<DefectStatus, number>();
    for (const status of DEFECT_STATUS_ORDER) byStatus.set(status, 0);
    for (const defect of defects)
      byStatus.set(defect.status, (byStatus.get(defect.status) ?? 0) + 1);
    return byStatus;
  }, [defects]);

  const visible = useMemo(
    () => (filter === 'ALL' ? defects : defects.filter((defect) => defect.status === filter)),
    [defects, filter],
  );

  const createDefect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim()) {
      setCreateError('请填写缺陷标题');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createDefectCase(project.id, {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        severity,
      });
      window.location.hash = `#/defects/${created.id}`;
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const onlineAgents = agents.filter((agent) => agent.presence.online).length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="eyebrow">项目工作台 · {organization.name}</p>
          <h2>{project.name}</h2>
          <p className="muted mono">{project.slug}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn--ghost" onClick={() => void load()}>
            刷新
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => setShowCreate((value) => !value)}
          >
            {showCreate ? '收起表单' : '＋ 新建疑似缺陷'}
          </button>
        </div>
      </div>

      {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}

      {showCreate && (
        <section className="card create-card">
          <h3>报告一个疑似缺陷</h3>
          <p className="muted">
            创建后会自动生成关联的 ACK WorkItem，初始状态为「疑似问题」——先定性，再修复。
          </p>
          {createError && (
            <Notice tone="error" message={createError} onDismiss={() => setCreateError(null)} />
          )}
          <form className="form form--grid" onSubmit={(event) => void createDefect(event)}>
            <label className="field field--wide">
              <span>标题</span>
              <input
                className="input"
                value={title}
                maxLength={200}
                placeholder="例如：Checkout fails after upgrade"
                onChange={(event) => setTitle(event.target.value)}
                disabled={creating}
                autoFocus
              />
            </label>
            <label className="field">
              <span>严重程度</span>
              <select
                className="select"
                value={severity}
                onChange={(event) => setSeverity(event.target.value as DefectSeverity)}
                disabled={creating}
              >
                {DEFECT_SEVERITIES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="field field--wide">
              <span>描述（可选）</span>
              <textarea
                className="textarea"
                rows={2}
                maxLength={4000}
                placeholder="现象、复现条件或已观察到的影响"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={creating}
              />
            </label>
            <div className="form-actions field--wide">
              <button type="submit" className="btn btn--primary" disabled={creating}>
                {creating ? '创建中…' : '创建并进入详情'}
              </button>
            </div>
          </form>
        </section>
      )}

      <div className="stats">
        <button
          type="button"
          className={`stat ${filter === 'ALL' ? 'stat--active' : ''}`}
          onClick={() => setFilter('ALL')}
        >
          <span className="stat-value">{defects.length}</span>
          <span className="stat-label">全部 DefectCase</span>
        </button>
        {DEFECT_STATUS_ORDER.map((status) => (
          <button
            key={status}
            type="button"
            className={`stat ${filter === status ? 'stat--active' : ''}`}
            onClick={() => setFilter(status)}
          >
            <span className="stat-value">{counts.get(status) ?? 0}</span>
            <span className="stat-label">{DEFECT_STATUS_LABELS[status]}</span>
          </button>
        ))}
      </div>

      <div className="workspace-grid">
        <section className="card card--flush">
          <div className="card-head">
            <h3>缺陷列表</h3>
            <span className="muted">
              {filter === 'ALL' ? '全部状态' : DEFECT_STATUS_LABELS[filter]} · {visible.length} 条
            </span>
          </div>
          {loading ? (
            <p className="empty">正在加载…</p>
          ) : visible.length === 0 ? (
            <div className="empty">
              <p>
                还没有
                {filter === 'ALL'
                  ? ''
                  : `「${DEFECT_STATUS_LABELS[filter as DefectStatus]}」状态的`}
                缺陷。
              </p>
              {filter === 'ALL' && (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setShowCreate(true)}
                >
                  创建第一个疑似缺陷
                </button>
              )}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>状态</th>
                    <th>严重度</th>
                    <th>分类</th>
                    <th>更新时间</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((defect) => (
                    <tr
                      key={defect.id}
                      className="table-row--link"
                      onClick={() => {
                        window.location.hash = `#/defects/${defect.id}`;
                      }}
                    >
                      <td>
                        <a className="row-title" href={`#/defects/${defect.id}`}>
                          {defect.title}
                        </a>
                        <div className="row-sub mono">
                          #{shortId(defect.id)} · 工作项 {shortId(defect.workItemId)}
                        </div>
                      </td>
                      <td>
                        <DefectStatusPill status={defect.status} />
                      </td>
                      <td>
                        <SeverityPill severity={defect.severity} />
                      </td>
                      <td>
                        {defect.classification ? (
                          <VerdictPill verdict={defect.classification.verdict} />
                        ) : (
                          <span className="muted">未定性</span>
                        )}
                      </td>
                      <td className="nowrap muted">{formatDateTime(defect.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="stack">
          <section className="card">
            <div className="card-head">
              <h3>协作 Agent</h3>
              <span className={`online-count ${onlineAgents > 0 ? 'online-count--on' : ''}`}>
                {onlineAgents} / {agents.length} 在线
              </span>
            </div>
            {agents.length === 0 ? (
              <p className="muted small">
                尚未注册 Agent。运行 `pnpm demo:seed` 可创建演示 Agent。
              </p>
            ) : (
              <ul className="agent-list">
                {agents.map((agent) => (
                  <li key={agent.id} className="agent-item">
                    <span
                      className={`dot ${agent.presence.online ? 'dot--on' : 'dot--off'}`}
                      aria-hidden="true"
                    />
                    <div className="agent-main">
                      <strong>{agent.name}</strong>
                      <span className="muted small">
                        {agent.status}
                        {agent.presence.lastHeartbeatAt
                          ? ` · 最近心跳 ${formatTime(agent.presence.lastHeartbeatAt)}`
                          : ' · 等待首次心跳'}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>待决审批</h3>
              <span className="muted">{pendingDecisions.length} 项</span>
            </div>
            {pendingDecisions.length === 0 ? (
              <p className="muted small">当前没有等待人类决断的审批请求。</p>
            ) : (
              <ul className="mini-list">
                {pendingDecisions.slice(0, 3).map((decision) => (
                  <li key={decision.id}>
                    <a href={`#/approvals/${decision.id}`}>{decision.title ?? decision.action}</a>
                    <span className="muted small">{formatDateTime(decision.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
            <a className="link-button" href="#/approvals">
              进入人工审批中心 →
            </a>
          </section>
        </aside>
      </div>
    </div>
  );
}
