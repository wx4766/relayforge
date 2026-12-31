import { useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { usePrincipalDirectory } from '../lib/directory';
import { formatDateTime, humanizeAction, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconClock, IconLayers, IconPlus, IconRefresh } from '../lib/icons';
import { Badge, Button, Card, EmptyState, LoadingBlock } from '../components/ui/Primitives';
import { Field, Input, SearchInput, Select, Textarea } from '../components/ui/Forms';
import { Drawer, Modal } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import type {
  Organization,
  Project,
  WorkItem,
  WorkItemPriority,
  WorkItemStatus,
} from '../lib/types';

const STATUS_LABELS: Record<WorkItemStatus, string> = {
  OPEN: '待处理',
  IN_PROGRESS: '进行中',
  WAITING: '等待中',
  DONE: '已完成',
  CANCELLED: '已取消',
};

const STATUS_TONES: Record<string, 'neutral' | 'accent' | 'warning' | 'success' | 'danger'> = {
  OPEN: 'neutral',
  IN_PROGRESS: 'accent',
  WAITING: 'warning',
  DONE: 'success',
  CANCELLED: 'neutral',
};

const STATUSES: WorkItemStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED'];
const PRIORITIES: WorkItemPriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];

export function WorkItemsPage({
  organization,
  project,
  selectedId,
}: {
  organization: Organization;
  project: Project;
  selectedId?: string;
}) {
  const { notify } = useToast();
  const directory = usePrincipalDirectory(organization.id, project.id);
  const items = useAsyncData<WorkItem[]>(`work-items:${project.id}`, () =>
    api.listWorkItems(project.id),
  );
  const agents = useAsyncData(`agents:${project.id}`, () => api.listProjectAgents(project.id));
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [openId, setOpenId] = useState(selectedId ?? '');
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<WorkItemPriority>('NORMAL');
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState('');

  const selected = (items.data ?? []).find((i) => i.id === openId) ?? null;
  const executions = useAsyncData(
    `executions:${project.id}:${openId}`,
    () => api.listWorkItemExecutions(project.id, openId),
    { enabled: Boolean(openId), pollMs: 10_000, staleMs: 5_000 },
  );
  const sessions = useAsyncData(
    `sessions:${project.id}:${openId}`,
    () => api.listWorkItemSessions(project.id, openId),
    { enabled: Boolean(openId), pollMs: 10_000, staleMs: 5_000 },
  );
  const history = useAsyncData(
    `wi-history:${project.id}:${openId}`,
    () => api.getWorkItemHistory(project.id, openId),
    { enabled: Boolean(openId), pollMs: 15_000, staleMs: 8_000 },
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (items.data ?? []).filter((item) => {
      if (status && item.status !== status) return false;
      if (q && !`${item.title} ${item.description ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items.data, search, status]);

  const refreshAll = async () => {
    invalidateQuery(`work-items:${project.id}`);
    invalidateQuery(`executions:${project.id}:${openId}`);
    invalidateQuery(`sessions:${project.id}:${openId}`);
    invalidateQuery(`wi-history:${project.id}:${openId}`);
    invalidateQuery(`audit:${organization.id}:${project.id}`);
    await Promise.all([
      items.refresh(),
      executions.refresh(),
      sessions.refresh(),
      history.refresh(),
    ]);
  };

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createWorkItem(project.id, {
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        ...(assignee ? { assigneePrincipalId: assignee } : {}),
      });
      setTitle('');
      setDescription('');
      setAssignee('');
      setCreateOpen(false);
      await refreshAll();
      notify('工作项已创建');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const updateStatus = async (next: WorkItemStatus) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await api.updateWorkItem(project.id, selected.id, { status: next });
      await refreshAll();
      notify('工作项状态已更新');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const cancelExecution = async (executionId: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.cancelExecution(project.id, executionId);
      await refreshAll();
      notify('执行已取消');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createSession = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !sessionTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.createSession(project.id, selected.id, {
        title: sessionTitle.trim(),
        participantPrincipalIds: (agents.data ?? []).slice(0, 1).map((a) => a.principalId),
      });
      setSessionTitle('');
      await refreshAll();
      notify('协作会话已创建');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="ACK · Durable Work"
        title="工作项"
        description="WorkItem、Execution Lease 与任务级 Collaboration Session。"
        actions={
          <>
            <Button onClick={() => void items.refresh()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <IconPlus size={14} /> 新建工作项
            </Button>
          </>
        }
      />

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <Card className="card--flush">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <div className="toolbar-left" style={{ flex: 1 }}>
            <SearchInput value={search} onChange={setSearch} placeholder="搜索工作项…" />
            <Select
              className="select--compact"
              aria-label="按状态筛选"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">全部状态</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </div>
          <div className="u-muted small u-nums">
            {filtered.length} / {items.data?.length ?? 0} 项
          </div>
        </div>
        {items.loading && !items.data ? (
          <LoadingBlock rows={4} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<IconLayers size={20} />}
            title="暂无工作项"
            description="创建工作项以分配 Agent 执行并跟踪租约与会话。"
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>工作项</th>
                  <th>状态</th>
                  <th>优先级</th>
                  <th>负责人</th>
                  <th>更新于</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id} className={openId === item.id ? 'is-selected' : ''}>
                    <td>
                      <button
                        type="button"
                        className="row-title btn-link"
                        style={{ color: 'var(--text-primary)' }}
                        onClick={() => setOpenId(item.id)}
                      >
                        {item.title}
                      </button>
                      <div className="row-sub mono">
                        {shortId(item.id)}
                        {item.domainRef ? ` · ${JSON.stringify(item.domainRef).slice(0, 80)}` : ''}
                      </div>
                    </td>
                    <td>
                      <Badge tone={STATUS_TONES[item.status] ?? 'neutral'} dot small>
                        {STATUS_LABELS[item.status] ?? item.status}
                      </Badge>
                    </td>
                    <td>
                      <Badge
                        tone={
                          item.priority === 'URGENT'
                            ? 'danger'
                            : item.priority === 'HIGH'
                              ? 'warning'
                              : 'neutral'
                        }
                        small
                      >
                        {item.priority}
                      </Badge>
                    </td>
                    <td>
                      <span className="mono">{shortId(item.assigneePrincipalId)}</span>
                    </td>
                    <td className="u-muted u-nums nowrap">{formatDateTime(item.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selected && (
        <Drawer
          title={selected.title}
          subtitle={`WorkItem ${shortId(selected.id)} · ${STATUS_LABELS[selected.status] ?? selected.status}`}
          onClose={() => setOpenId('')}
        >
          <div className="stack" style={{ gap: 20 }}>
            {selected.description && (
              <div className="description-block">{selected.description}</div>
            )}

            <div>
              <div className="section-label">状态调整</div>
              <div className="u-row" style={{ flexWrap: 'wrap' }}>
                {STATUSES.map((s) => (
                  <Button
                    key={s}
                    size="xs"
                    variant={selected.status === s ? 'primary' : 'default'}
                    disabled={busy}
                    onClick={() => void updateStatus(s)}
                  >
                    {STATUS_LABELS[s]}
                  </Button>
                ))}
              </div>
            </div>

            <div>
              <div className="section-label">Executions · 租约 fencing</div>
              {(executions.data ?? []).length === 0 ? (
                <div className="u-muted small">暂无执行记录。</div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {(executions.data ?? []).map((exec) => (
                    <div
                      key={exec.id}
                      className="evidence-item"
                      style={{ flexDirection: 'column', gap: 6 }}
                    >
                      <div className="u-row-between" style={{ width: '100%' }}>
                        <span className="mono">{shortId(exec.id)}</span>
                        <Badge
                          tone={
                            exec.status === 'SUCCEEDED'
                              ? 'success'
                              : exec.status === 'FAILED' || exec.status === 'EXPIRED'
                                ? 'danger'
                                : 'accent'
                          }
                          small
                        >
                          {exec.status}
                        </Badge>
                      </div>
                      <div className="u-muted small">
                        fencing #{exec.fencingToken} · attempt {exec.attempt} · 到期{' '}
                        {formatDateTime(exec.leaseExpiresAt)}
                      </div>
                      {exec.error && <div className="u-secondary small">{exec.error}</div>}
                      {['RUNNING', 'WAITING'].includes(exec.status) && (
                        <Button
                          size="xs"
                          variant="danger"
                          disabled={busy}
                          onClick={() => void cancelExecution(exec.id)}
                        >
                          取消执行
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="section-label">协作会话 · 最小必要参与者</div>
              <form
                className="u-row"
                style={{ marginBottom: 10 }}
                onSubmit={(e) => void createSession(e)}
              >
                <Input
                  placeholder="新会话标题"
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={busy || !sessionTitle.trim()}>
                  创建
                </Button>
              </form>
              {(sessions.data ?? []).length === 0 ? (
                <div className="u-muted small">暂无协作会话。</div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {(sessions.data ?? []).map((session) => (
                    <div key={session.id} className="evidence-item u-row-between">
                      <div>
                        <div className="small" style={{ fontWeight: 600 }}>
                          {session.title}
                        </div>
                        <div className="u-muted mono" style={{ fontSize: 10 }}>
                          {shortId(session.id)} · {session.status}
                        </div>
                      </div>
                      {session.status === 'OPEN' && (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await api.closeSession(project.id, session.id);
                              await refreshAll();
                              notify('会话已关闭');
                            } catch (err) {
                              setError(errorMessage(err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          关闭
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="section-label">历史审计</div>
              {(history.data ?? []).length === 0 ? (
                <div className="u-muted small">暂无历史事件。</div>
              ) : (
                <div className="timeline">
                  {(history.data ?? []).slice(-15).map((event) => (
                    <div key={event.id} className="timeline-item">
                      <span className="timeline-marker timeline-marker--accent">
                        <IconClock size={10} />
                      </span>
                      <div className="timeline-content">
                        <div className="small">{humanizeAction(event.action)}</div>
                        <div className="u-muted" style={{ fontSize: 10 }}>
                          {formatDateTime(event.createdAt)} ·{' '}
                          <span>{directory.name(event.actorPrincipalId)}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Drawer>
      )}

      {createOpen && (
        <Modal
          title="新建工作项"
          subtitle="一个 WorkItem 应有清晰且可验收的目标"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button type="submit" form="create-work-item-form" variant="primary" disabled={busy}>
                创建工作项
              </Button>
            </>
          }
        >
          <form id="create-work-item-form" className="form" onSubmit={(e) => void create(e)}>
            <Field label="标题" required>
              <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} required />
            </Field>
            <Field label="描述">
              <Textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <div className="form--grid">
              <Field label="优先级">
                <Select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as WorkItemPriority)}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="负责人">
                <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                  <option value="">未指派</option>
                  {(agents.data ?? []).map((a) => (
                    <option key={a.principalId} value={a.principalId}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
