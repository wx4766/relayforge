import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { DECISION_TYPE_DEFAULTS } from '../lib/transitions';
import type {
  Decision,
  DefectCaseView,
  Organization,
  PatchProposalView,
  Project,
} from '../lib/types';
import { Notice } from '../components/Notice';
import { DecisionStatusPill } from '../components/StatusPill';

interface ApprovalsPageProps {
  organization: Organization;
  project: Project;
  currentPrincipalId: string;
  selectedId?: string;
  onPendingCount: (count: number | null) => void;
}

export function ApprovalsPage({
  organization,
  project,
  currentPrincipalId,
  selectedId,
  onPendingCount,
}: ApprovalsPageProps) {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [defects, setDefects] = useState<DefectCaseView[]>([]);
  const [patches, setPatches] = useState<PatchProposalView[]>([]);
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionInfo, setActionInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [newCaseId, setNewCaseId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newReason, setNewReason] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const [decisionList, defectList, patchList] = await Promise.all([
          api.listDecisions(project.id),
          api.listDefectCases(project.id),
          api.listPatchProposals(project.id).catch(() => [] as PatchProposalView[]),
        ]);
        setDecisions(decisionList);
        setDefects(defectList);
        setPatches(patchList);
        setNewCaseId((previous) =>
          previous && defectList.some((item) => item.id === previous)
            ? previous
            : (defectList[0]?.id ?? ''),
        );
        onPendingCount(decisionList.filter((item) => item.status === 'PENDING').length);
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [project.id, onPendingCount],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!busy && document.visibilityState === 'visible') void load(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load, busy]);

  const pending = useMemo(() => decisions.filter((item) => item.status === 'PENDING'), [decisions]);
  const visible = useMemo(
    () => (filter === 'PENDING' ? pending : decisions),
    [decisions, filter, pending],
  );
  const selected = decisions.find((item) => item.id === selectedId) ?? null;
  const active = selected ?? visible[0] ?? null;

  const resolve = async (action: 'approve' | 'reject') => {
    if (!active) return;
    setBusy(true);
    setActionError(null);
    setActionInfo(null);
    try {
      if (action === 'approve') {
        await api.approveDecision(project.id, active.id, note.trim() || undefined);
        if (active.decisionType === 'relayforge.engineering.merge-authorization') {
          try {
            const synced = await api.syncMergeAuthorization(
              project.id,
              active.resourceId,
              active.id,
            );
            setActionInfo(`审批已通过；${synced.message}`);
          } catch (syncError) {
            setActionInfo('审批已通过，但 GitHub 门禁同步失败，请在缺陷详情页重试同步');
            setActionError(errorMessage(syncError));
          }
        } else {
          setActionInfo('审批已通过');
        }
      } else {
        await api.rejectDecision(project.id, active.id, note.trim() || undefined);
        setActionInfo('审批已拒绝');
      }
      setNote('');
      await load(true);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createDecision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newCaseId) {
      setActionError('请选择关联的 DefectCase');
      return;
    }
    const target = defects.find((item) => item.id === newCaseId);
    setCreating(true);
    setActionError(null);
    setActionInfo(null);
    try {
      const created = await api.createDecision(project.id, {
        decisionType: DECISION_TYPE_DEFAULTS.MERGE_AUTHORIZATION,
        title: newTitle.trim() || (target ? `合并授权：${target.title}` : '合并授权请求'),
        resourceType: 'defect_case',
        resourceId: newCaseId,
        action: 'relayforge.engineering.merge.execute',
        ...(newReason.trim() ? { reason: newReason.trim() } : {}),
        payload: { defectCaseId: newCaseId },
      });
      setNewTitle('');
      setNewReason('');
      setShowCreate(false);
      await load(true);
      window.location.hash = `#/approvals/${created.id}`;
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="eyebrow">
            人工审批中心 · {organization.name} / {project.name}
          </p>
          <h2>决策与合并授权</h2>
          <p className="muted">
            高风险动作由人类决断：<code>ack.decision.decide</code> 为人类专属权限，Agent
            调用会被拒绝。
          </p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void load()}
            disabled={busy}
          >
            刷新
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => setShowCreate((value) => !value)}
          >
            {showCreate ? '收起' : '＋ 发起审批'}
          </button>
        </div>
      </div>

      {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}
      {actionError && (
        <Notice tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}
      {actionInfo && (
        <Notice tone="info" message={actionInfo} onDismiss={() => setActionInfo(null)} />
      )}

      {showCreate && (
        <section className="card create-card">
          <h3>发起合并授权审批</h3>
          <p className="muted small">
            决策绑定明确的目标资源与动作（不泛化为永久授权）；过期未处理会自动过期。
          </p>
          <form className="form form--grid" onSubmit={(event) => void createDecision(event)}>
            <label className="field">
              <span>关联 DefectCase</span>
              <select
                className="select"
                value={newCaseId}
                onChange={(event) => setNewCaseId(event.target.value)}
                disabled={creating}
              >
                <option value="">请选择…</option>
                {defects.map((defect) => (
                  <option key={defect.id} value={defect.id}>
                    {defect.title}（#{shortId(defect.id)}）
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>标题（可选）</span>
              <input
                className="input"
                maxLength={200}
                placeholder="默认：合并授权：<缺陷标题>"
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                disabled={creating}
              />
            </label>
            <label className="field field--wide">
              <span>原因 / 变更说明</span>
              <textarea
                className="textarea"
                rows={2}
                maxLength={2000}
                placeholder="说明待批准的变更与依据，例如：Patch 已通过复现验证，请求合并到 main"
                value={newReason}
                onChange={(event) => setNewReason(event.target.value)}
                disabled={creating}
              />
            </label>
            <div className="form-actions field--wide">
              <button className="btn btn--primary" type="submit" disabled={creating || !newCaseId}>
                {creating ? '提交中…' : '发起审批请求'}
              </button>
            </div>
          </form>
        </section>
      )}

      <div className="tabs">
        <button
          type="button"
          className={`tab ${filter === 'PENDING' ? 'tab--active' : ''}`}
          onClick={() => setFilter('PENDING')}
        >
          待决 <span className="tab-count">{pending.length}</span>
        </button>
        <button
          type="button"
          className={`tab ${filter === 'ALL' ? 'tab--active' : ''}`}
          onClick={() => setFilter('ALL')}
        >
          全部 <span className="tab-count">{decisions.length}</span>
        </button>
      </div>

      <div className="approvals-grid">
        <section className="card card--flush">
          <div className="card-head">
            <h3>审批请求</h3>
            <span className="muted small">{visible.length} 项</span>
          </div>
          {loading ? (
            <p className="empty">正在加载…</p>
          ) : visible.length === 0 ? (
            <div className="empty">
              <p>{filter === 'PENDING' ? '没有待决的审批请求。' : '还没有任何审批请求。'}</p>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => setShowCreate(true)}
              >
                发起第一个审批
              </button>
            </div>
          ) : (
            <ul className="decision-list">
              {visible.map((decision) => (
                <li key={decision.id}>
                  <a
                    href={`#/approvals/${decision.id}`}
                    className={`decision-item ${
                      active?.id === decision.id ? 'decision-item--active' : ''
                    }`}
                  >
                    <div className="decision-item-top">
                      <strong>{decision.title ?? decision.action}</strong>
                      <DecisionStatusPill status={decision.status} />
                    </div>
                    <div className="meta-row">
                      <span className="muted small">
                        {decision.resourceType === 'defect_case'
                          ? `缺陷：${defects.find((item) => item.id === decision.resourceId)?.title ?? shortId(decision.resourceId, 12)}`
                          : decision.resourceType === 'patch_proposal'
                            ? `补丁：${patches.find((item) => item.id === decision.resourceId)?.summary ?? shortId(decision.resourceId, 12)}`
                            : `${decision.resourceType}:${shortId(decision.resourceId, 12)}`}
                      </span>
                      <span className="muted small">
                        发起人 {shortId(decision.requestedByPrincipalId)} ·{' '}
                        {formatDateTime(decision.createdAt)}
                      </span>
                    </div>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card decision-detail">
          {!active ? (
            <p className="empty">选择一项审批查看详情。</p>
          ) : (
            <>
              <div className="card-head">
                <div>
                  <p className="eyebrow">Decision #{shortId(active.id)}</p>
                  <h3>{active.title ?? active.action}</h3>
                </div>
                <DecisionStatusPill status={active.status} />
              </div>
              <dl className="facts facts--stack">
                <div>
                  <dt>决策类型</dt>
                  <dd className="mono small">{active.decisionType}</dd>
                </div>
                <div>
                  <dt>目标资源 / 动作</dt>
                  <dd className="mono small">
                    {active.resourceType}:{active.resourceId}
                    <br />
                    {active.action}
                  </dd>
                </div>
                <div>
                  <dt>请求人 / 时间</dt>
                  <dd className="small">
                    <span className="mono">{shortId(active.requestedByPrincipalId)}</span> ·{' '}
                    {formatDateTime(active.createdAt)}
                  </dd>
                </div>
                <div>
                  <dt>过期时间</dt>
                  <dd className="small">{formatDateTime(active.expiresAt)}</dd>
                </div>
                {active.reason && (
                  <div>
                    <dt>原因</dt>
                    <dd>{active.reason}</dd>
                  </div>
                )}
                {active.payload && (
                  <div>
                    <dt>Payload</dt>
                    <dd>
                      <pre className="code-block">{JSON.stringify(active.payload, null, 2)}</pre>
                    </dd>
                  </div>
                )}
              </dl>

              {active.status === 'PENDING' ? (
                active.requestedByPrincipalId === currentPrincipalId ? (
                  <div className="resolution">
                    <h4>等待其他人类成员审批</h4>
                    <p className="small muted">
                      你是该请求的发起人。按职责分离原则，发起人不能自行批准或拒绝自己的请求（
                      <code>SELF_APPROVAL_FORBIDDEN</code>）；请由另一位人类成员处理。
                    </p>
                  </div>
                ) : (
                  <form
                    className="resolve-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void resolve('approve');
                    }}
                  >
                    <label className="field">
                      <span>处理附注（可选）</span>
                      <textarea
                        className="textarea"
                        rows={2}
                        maxLength={2000}
                        placeholder="记录批准或拒绝的理由"
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        disabled={busy}
                      />
                    </label>
                    <div className="form-actions">
                      <button className="btn btn--approve" type="submit" disabled={busy}>
                        {busy ? '处理中…' : '通过'}
                      </button>
                      <button
                        className="btn btn--danger"
                        type="button"
                        disabled={busy}
                        onClick={() => void resolve('reject')}
                      >
                        拒绝
                      </button>
                      <span className="muted small">仅人类成员可决断</span>
                    </div>
                  </form>
                )
              ) : (
                <div className="resolution">
                  <h4>处理结果</h4>
                  <p className="small">
                    <DecisionStatusPill status={active.status} />{' '}
                    {active.resolvedByPrincipalId
                      ? `由 ${shortId(active.resolvedByPrincipalId)} 于 ${formatDateTime(active.resolvedAt)} 处理`
                      : '未由人工处理（已过期或取消）'}
                  </p>
                  {active.resolutionNote && (
                    <p className="small muted">附注：{active.resolutionNote}</p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
