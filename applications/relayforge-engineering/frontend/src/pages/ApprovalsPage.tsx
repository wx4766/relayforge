import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { usePrincipalDirectory } from '../lib/directory';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconApproval, IconCheck, IconGitMerge, IconPlus, IconRefresh, IconX } from '../lib/icons';
import {
  Avatar,
  Button,
  Card,
  CardHead,
  EmptyState,
  LoadingBlock,
  StatusDot,
} from '../components/ui/Primitives';
import { Field, Input, Select, Textarea } from '../components/ui/Forms';
import { Modal } from '../components/ui/Overlays';
import { DecisionStatusPill } from '../components/StatusPill';
import { PageHeader } from '../components/PageHeader';
import type {
  Decision,
  DefectCaseView,
  Organization,
  PatchProposalView,
  Project,
  ProjectMember,
} from '../lib/types';

export function ApprovalsPage({
  organization,
  project,
  currentPrincipalId,
  selectedId,
}: {
  organization: Organization;
  project: Project;
  currentPrincipalId: string;
  selectedId?: string;
}) {
  const { notify } = useToast();
  const directory = usePrincipalDirectory(organization.id, project.id);
  const decisions = useAsyncData<Decision[]>(
    `decisions:${project.id}`,
    () => api.listDecisions(project.id),
    { pollMs: 10_000, staleMs: 5_000 },
  );
  const defects = useAsyncData<DefectCaseView[]>(`defects:${project.id}`, () =>
    api.listDefectCases(project.id),
  );
  const members = useAsyncData<ProjectMember[]>(`project-members:${project.id}`, () =>
    api.listProjectMembers(project.id),
  );
  const myMembership = (members.data ?? []).find(
    (m) => m.principalId === currentPrincipalId && !m.revokedAt,
  );
  // Client-side mirror of the server policy: only PROJECT_ADMIN is granted
  // `ack.decision.decide` and `relayforge.engineering.merge.approve`.
  const roleCanDecide = myMembership ? myMembership.roleKey === 'PROJECT_ADMIN' : false;
  const patches = useAsyncData<PatchProposalView[]>(`patches:${project.id}`, () =>
    api.listPatchProposals(project.id),
  );
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>('PENDING');
  const [activeId, setActiveId] = useState(selectedId ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newCaseId, setNewCaseId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newReason, setNewReason] = useState('');

  const filtered = useMemo(() => {
    const items = decisions.data ?? [];
    return filter === 'PENDING' ? items.filter((d) => d.status === 'PENDING') : items;
  }, [decisions.data, filter]);

  const active = (decisions.data ?? []).find((d) => d.id === activeId) ?? filtered[0] ?? null;

  const isOwnRequest = Boolean(active && active.requestedByPrincipalId === currentPrincipalId);
  const isMergePatchAuthor = Boolean(
    active &&
    active.decisionType === 'relayforge.engineering.merge-authorization' &&
    active.resourceType === 'patch_proposal' &&
    (patches.data ?? []).some(
      (p) => p.id === active.resourceId && p.authorPrincipalId === currentPrincipalId,
    ),
  );
  const decideDisabled = busy || isOwnRequest || isMergePatchAuthor || roleCanDecide === false;

  const refreshAll = async (message?: string) => {
    invalidateQuery(`decisions:${project.id}`);
    invalidateQuery(`audit:${organization.id}:${project.id}`);
    invalidateQuery(`patches:${project.id}`);
    await decisions.refresh();
    if (message) {
      setInfo(message);
      notify(message);
    }
  };

  const decide = async (action: 'approve' | 'reject') => {
    if (!active) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      let finalMessage = action === 'approve' ? '审批已通过' : '审批已拒绝';
      if (action === 'approve') {
        await api.approveDecision(project.id, active.id, note.trim() || undefined);
        const patchId = syncPatchId(active);
        if (patchId) {
          try {
            const synced = await api.syncMergeAuthorization(project.id, patchId, active.id);
            finalMessage = `审批已通过；${synced.message}`;
          } catch {
            finalMessage = '审批已通过，但 GitHub 门禁同步失败，请在缺陷详情页重试同步';
          }
        }
      } else {
        await api.rejectDecision(project.id, active.id, note.trim() || undefined);
      }
      setNote('');
      await refreshAll(finalMessage);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const sync = async (decision: Decision) => {
    const patchId = syncPatchId(decision);
    if (!patchId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.syncMergeAuthorization(project.id, patchId, decision.id);
      setInfo(result.message);
      notify(result.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const target = (defects.data ?? []).find((d) => d.id === newCaseId);
      const created = await api.createDecision(project.id, {
        decisionType: 'relayforge.engineering.review.approval',
        title: newTitle.trim() || (target ? `人工审批：${target.title}` : '人工审批请求'),
        resourceType: 'defect_case',
        resourceId: newCaseId,
        action: 'relayforge.engineering.review.approve',
        reason: newReason.trim(),
      });
      setCreateOpen(false);
      setNewTitle('');
      setNewReason('');
      setFilter('ALL');
      setActiveId(created.id);
      await refreshAll('审批请求已创建，等待其他人类成员审批');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Decision · 人类审批边界"
        title="决策与合并授权"
        description="高风险动作必须由人类成员在服务端授权，审批与 PR 快照哈希绑定。"
        actions={
          <>
            <Button onClick={() => void decisions.refresh()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <IconPlus size={15} /> 发起审批
            </Button>
          </>
        }
      />

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}
      {info && (
        <div className="notice notice--info" role="status">
          {info}
        </div>
      )}

      <div
        className="grid grid--main-aside"
        style={{ gridTemplateColumns: 'minmax(300px, 380px) minmax(0, 1fr)' }}
      >
        <Card className="card--flush">
          <CardHead
            title="请求列表"
            subtitle={`${filtered.length} 项`}
            actions={
              <div className="tabs">
                <button
                  type="button"
                  className={`tab ${filter === 'PENDING' ? 'tab--active' : ''}`}
                  onClick={() => setFilter('PENDING')}
                >
                  待决{' '}
                  <span className="tab-count">
                    {(decisions.data ?? []).filter((d) => d.status === 'PENDING').length}
                  </span>
                </button>
                <button
                  type="button"
                  className={`tab ${filter === 'ALL' ? 'tab--active' : ''}`}
                  onClick={() => setFilter('ALL')}
                >
                  全部 <span className="tab-count">{decisions.data?.length ?? 0}</span>
                </button>
              </div>
            }
          />
          {decisions.loading && !decisions.data ? (
            <LoadingBlock rows={4} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<IconApproval size={20} />}
              title="没有待决审批"
              description="当前筛选下没有决策请求。"
            />
          ) : (
            <div className="stack" style={{ padding: 12 }}>
              {filtered.map((decision) => (
                <button
                  key={decision.id}
                  type="button"
                  className={`decision-item ${active?.id === decision.id ? 'decision-item--selected' : ''} ${decision.status === 'PENDING' ? 'decision-item--pending' : ''}`}
                  onClick={() => setActiveId(decision.id)}
                >
                  <div className="u-row-between">
                    <span className="u-grow u-truncate" style={{ fontWeight: 600 }}>
                      {decision.title ?? decision.action}
                    </span>
                    <DecisionStatusPill status={decision.status} />
                  </div>
                  <div className="u-muted small u-truncate">
                    {decision.reason ?? decision.decisionType}
                  </div>
                  <div className="u-muted mono" style={{ fontSize: 10 }}>
                    {shortId(decision.id)} · {formatDateTime(decision.createdAt)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card className="card--flush">
          {!active ? (
            <EmptyState
              icon={<IconApproval size={22} />}
              title="选择一项审批请求"
              description="在左侧列表中打开决策详情以审阅依据并执行批准或拒绝。"
            />
          ) : (
            <>
              <CardHead
                title={active.title ?? active.action}
                subtitle={`${active.decisionType} · ${shortId(active.id)}`}
                actions={<DecisionStatusPill status={active.status} />}
                icon={<IconGitMerge size={16} color="var(--accent)" />}
              />
              <div className="card-body stack">
                <div className="grid grid--2" style={{ gap: 12 }}>
                  <Meta label="申请人">
                    <span className="identity">
                      <Avatar name={directory.name(active.requestedByPrincipalId)} size="sm" />
                      <span>{directory.name(active.requestedByPrincipalId)}</span>
                    </span>
                  </Meta>
                  <Meta label="创建时间">
                    <span className="u-nums">{formatDateTime(active.createdAt)}</span>
                  </Meta>
                  <Meta label="资源类型">
                    <span className="mono">{active.resourceType}</span>
                  </Meta>
                  <Meta label="资源 ID">
                    <span className="mono">{shortId(active.resourceId)}</span>
                  </Meta>
                  <Meta label="动作">
                    <span className="mono">{active.action}</span>
                  </Meta>
                  <Meta label="过期时间">
                    <span className="u-nums">{formatDateTime(active.expiresAt)}</span>
                  </Meta>
                </div>

                {active.reason && (
                  <div>
                    <div className="section-label">申请理由</div>
                    <div className="description-block">{active.reason}</div>
                  </div>
                )}

                {active.payload && Object.keys(active.payload).length > 0 && (
                  <div>
                    <div className="section-label">快照与绑定信息</div>
                    <pre
                      className="mono u-wrap"
                      style={{
                        padding: 12,
                        borderRadius: 8,
                        background: 'var(--surface-code)',
                        border: '1px solid var(--border-subtle)',
                        maxHeight: 220,
                        overflow: 'auto',
                        margin: 0,
                      }}
                    >
                      {JSON.stringify(active.payload, null, 2)}
                    </pre>
                  </div>
                )}

                {active.status === 'PENDING' ? (
                  <div
                    className="approve-form"
                    style={{ paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}
                  >
                    <div className="section-label" style={{ marginBottom: 0 }}>
                      人类裁决
                    </div>
                    {isOwnRequest && (
                      <div className="notice notice--info">
                        职责分离：不能批准自己发起的请求，请由另一位人类成员裁决。
                      </div>
                    )}
                    {!isOwnRequest && isMergePatchAuthor && (
                      <div className="notice notice--info">
                        职责分离：补丁作者不能批准自己的合并授权，需由另一位 PROJECT_ADMIN
                        成员裁决。
                      </div>
                    )}
                    {!isOwnRequest && !isMergePatchAuthor && !myMembership && (
                      <div className="notice notice--info">
                        当前账号不是项目成员，无法在此项目执行裁决；需由 PROJECT_ADMIN 成员处理。
                      </div>
                    )}
                    {!isOwnRequest &&
                      !isMergePatchAuthor &&
                      myMembership &&
                      roleCanDecide === false && (
                        <div className="notice notice--info">
                          当前项目角色 {myMembership.roleKey} 没有审批权限；需由 PROJECT_ADMIN
                          成员执行裁决。
                        </div>
                      )}
                    <Textarea
                      placeholder="记录批准或拒绝的理由"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      disabled={busy}
                    />
                    <div className="u-row">
                      <Button
                        variant="success"
                        onClick={() => void decide('approve')}
                        disabled={decideDisabled}
                      >
                        {busy ? (
                          <span className="spinner" />
                        ) : (
                          <>
                            <IconCheck size={14} /> 通过
                          </>
                        )}
                      </Button>
                      <Button
                        variant="danger"
                        onClick={() => void decide('reject')}
                        disabled={decideDisabled}
                      >
                        <IconX size={14} /> 拒绝
                      </Button>
                      <span className="u-muted small">
                        服务端会校验请求人、审批人权限与快照新鲜度
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="resolution">
                    <div className="u-row-between" style={{ marginBottom: 6 }}>
                      <strong className="small">审批结果</strong>
                      <DecisionStatusPill status={active.status} />
                    </div>
                    <div className="u-secondary small">{active.resolutionNote ?? '—'}</div>
                    <div className="u-muted mono" style={{ fontSize: 10, marginTop: 6 }}>
                      裁决人 {directory.name(active.resolvedByPrincipalId)} ·{' '}
                      {formatDateTime(active.resolvedAt)}
                    </div>
                    {syncPatchId(active) && (
                      <Button
                        size="sm"
                        variant="soft"
                        style={{ marginTop: 10 }}
                        onClick={() => void sync(active)}
                        disabled={busy}
                      >
                        <StatusDot tone="ok" /> 同步 GitHub 门禁状态
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </Card>
      </div>

      {createOpen && (
        <Modal
          title="发起人工审批"
          subtitle="针对已确认缺陷申请人类批准；不能自我批准"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="submit" form="create-decision-form" variant="primary" disabled={busy}>
                发起审批请求
              </Button>
            </>
          }
        >
          <form
            id="create-decision-form"
            className="create-card form"
            onSubmit={(e) => void submitCreate(e)}
          >
            {error && <div className="notice notice--error">{error}</div>}
            <Field label="关联缺陷" required>
              <Select value={newCaseId} onChange={(e) => setNewCaseId(e.target.value)} required>
                <option value="">选择缺陷案例…</option>
                {(defects.data ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="审批标题（可选）">
              <Input
                placeholder="例如：合并授权：修复 checkout 空指针"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </Field>
            <Field label="理由" required>
              <Textarea
                placeholder="说明待批准的变更与依据，例如：Patch 已通过复现验证，请求合并到 main"
                value={newReason}
                onChange={(e) => setNewReason(e.target.value)}
                required
              />
            </Field>
            <div className="u-muted small">
              当前身份：<span className="mono">{shortId(currentPrincipalId)}</span> ·
              服务端会阻止请求人自行批准
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function syncPatchId(decision: Decision): string | null {
  if (decision.decisionType !== 'relayforge.engineering.merge-authorization') return null;
  if (decision.resourceType !== 'patch_proposal') return null;
  return decision.resourceId || null;
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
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
