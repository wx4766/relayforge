import { useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconBot, IconKey, IconPause, IconPlay, IconRefresh, IconShield } from '../lib/icons';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  KpiCard,
  LoadingBlock,
  StatusDot,
} from '../components/ui/Primitives';
import { Modal } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import type { AgentRegistration, Organization, Project } from '../lib/types';

export function AgentsPage({ project }: { organization: Organization; project: Project }) {
  const { notify } = useToast();
  const agents = useAsyncData<AgentRegistration[]>(
    `agents:${project.id}`,
    () => api.listProjectAgents(project.id),
    {
      pollMs: 10_000,
      staleMs: 5_000,
    },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{
    agent: AgentRegistration;
    action: 'suspend' | 'resume' | 'revoke';
  } | null>(null);
  const [rotated, setRotated] = useState<{ name: string; credential: string } | null>(null);

  const list = agents.data ?? [];
  const online = list.filter((a) => a.presence?.online).length;
  const active = list.filter((a) => a.status === 'ACTIVE').length;

  const refreshAll = async () => {
    invalidateQuery(`agents:${project.id}`);
    await agents.refresh();
  };

  const execute = async () => {
    if (!confirm) return;
    setBusy(true);
    setError(null);
    try {
      const id = confirm.agent.principalId;
      if (confirm.action === 'suspend') await api.suspendAgent(id);
      else if (confirm.action === 'resume') await api.resumeAgent(id);
      else await api.revokeAgent(id);
      setConfirm(null);
      await refreshAll();
      notify(
        `Agent ${confirm.action === 'suspend' ? '已暂停' : confirm.action === 'resume' ? '已恢复' : '已吊销'}`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async (agent: AgentRegistration) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.rotatePrincipalCredential(agent.principalId);
      setRotated({
        name: agent.name,
        credential: result.credential ?? result.token ?? JSON.stringify(result),
      });
      notify('凭证已轮换，请立即保存新凭证');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="ACK · Agent Registry"
        title="Agent 管理"
        description="ACTIVE 为注册状态，ONLINE 由心跳推导；暂停、恢复与吊销均由服务端鉴权并记录审计。"
        actions={
          <Button onClick={() => void refreshAll()}>
            <IconRefresh size={14} /> 刷新
          </Button>
        }
      />

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <div className="grid grid--kpi">
        <KpiCard
          label="注册 Agent"
          value={list.length}
          foot="当前项目可见"
          icon={<IconBot size={15} />}
          tone="accent"
        />
        <KpiCard
          label="在线"
          value={online}
          foot="心跳窗口内活跃"
          icon={<StatusDot tone="ok" />}
          tone="success"
        />
        <KpiCard
          label="ACTIVE"
          value={active}
          foot="允许参与协作"
          icon={<IconShield size={15} />}
          tone="info"
        />
        <KpiCard
          label="暂停 / 吊销"
          value={list.length - active}
          foot="已阻止新任务分配"
          icon={<IconKey size={15} />}
          tone="warning"
        />
      </div>

      <Card className="card--flush">
        <CardHead title="Agent 注册表" subtitle={`${list.length} 个主体`} />
        {agents.loading && !agents.data ? (
          <LoadingBlock rows={4} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<IconBot size={20} />}
            title="暂无 Agent"
            description="通过 ACK API 注册 Agent 并授予项目成员资格。"
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>注册状态</th>
                  <th>在线状态</th>
                  <th>运行时</th>
                  <th>最近心跳</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((agent) => (
                  <tr key={agent.id}>
                    <td>
                      <div className="identity">
                        <Avatar name={agent.name} kind="AGENT" size="sm" />
                        <div>
                          <div className="row-title">{agent.name}</div>
                          <div className="row-sub mono">{shortId(agent.principalId)}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <Badge
                        tone={
                          agent.status === 'ACTIVE'
                            ? 'success'
                            : agent.status === 'SUSPENDED'
                              ? 'warning'
                              : 'neutral'
                        }
                        dot
                        small
                      >
                        {agent.status}
                      </Badge>
                    </td>
                    <td>
                      <span className="u-row" style={{ gap: 6 }}>
                        <StatusDot tone={agent.presence?.online ? 'ok' : 'neutral'} />
                        <span className="small u-secondary">
                          {agent.presence?.online ? '在线' : '离线'}
                        </span>
                      </span>
                    </td>
                    <td className="mono u-secondary">{agent.runtimeType ?? '—'}</td>
                    <td className="u-muted u-nums nowrap">
                      {formatDateTime(agent.presence?.lastHeartbeatAt)}
                    </td>
                    <td>
                      <div className="u-row">
                        {agent.status === 'ACTIVE' && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setConfirm({ agent, action: 'suspend' })}
                            disabled={busy}
                          >
                            <IconPause size={11} /> 暂停
                          </Button>
                        )}
                        {agent.status === 'SUSPENDED' && (
                          <Button
                            size="xs"
                            variant="soft"
                            onClick={() => setConfirm({ agent, action: 'resume' })}
                            disabled={busy}
                          >
                            <IconPlay size={11} /> 恢复
                          </Button>
                        )}
                        {agent.status !== 'REVOKED' && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setConfirm({ agent, action: 'revoke' })}
                            disabled={busy}
                          >
                            吊销
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void rotate(agent)}
                          disabled={busy}
                          title="轮换凭证"
                        >
                          <IconKey size={11} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {confirm && (
        <Modal
          title={`确认${confirm.action === 'suspend' ? '暂停' : confirm.action === 'resume' ? '恢复' : '吊销'} Agent`}
          subtitle={confirm.agent.name}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>取消</Button>
              <Button
                variant={confirm.action === 'revoke' ? 'danger' : 'primary'}
                onClick={() => void execute()}
                disabled={busy}
              >
                {busy ? <span className="spinner" /> : '确认执行'}
              </Button>
            </>
          }
        >
          <p className="u-secondary" style={{ fontSize: 'var(--text-sm)' }}>
            {confirm.action === 'revoke'
              ? '吊销将永久停用该 Agent 注册与凭证，且不可恢复。'
              : confirm.action === 'suspend'
                ? '暂停后该 Agent 不再接收新任务，现有租约按既定规则处理。'
                : '恢复后该 Agent 可重新参与受治理协作。'}
            此操作会写入组织审计日志。
          </p>
        </Modal>
      )}

      {rotated && (
        <Modal
          title="新凭证已生成"
          subtitle={rotated.name}
          onClose={() => setRotated(null)}
          footer={
            <Button variant="primary" onClick={() => setRotated(null)}>
              我已保存
            </Button>
          }
        >
          <div className="notice notice--info" style={{ marginBottom: 12 }}>
            新凭证仅显示一次，请立即复制并安全保存。
          </div>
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
            {rotated.credential}
          </pre>
        </Modal>
      )}
    </div>
  );
}
