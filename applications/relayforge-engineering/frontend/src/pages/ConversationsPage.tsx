import { useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { usePrincipalDirectory } from '../lib/directory';
import { formatDateTime, shortId, summarizePayload } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconMessage, IconPlus, IconRefresh, IconSend } from '../lib/icons';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  LoadingBlock,
  StatusDot,
} from '../components/ui/Primitives';
import { Field, Input, Select } from '../components/ui/Forms';
import { Modal } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import type { Conversation, Message, Organization, Project } from '../lib/types';

export function ConversationsPage({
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
  const conversations = useAsyncData<Conversation[]>(
    `conversations:${project.id}`,
    () => api.listConversations(project.id),
    { pollMs: 12_000 },
  );
  const principals = useAsyncData(`principals:${organization.id}`, () =>
    api.listOrganizationPrincipals(organization.id),
  );
  const [activeId, setActiveId] = useState(selectedId ?? '');
  const [createOpen, setCreateOpen] = useState(false);
  const [convType, setConvType] = useState<'DIRECT' | 'GROUP'>('GROUP');
  const [convTitle, setConvTitle] = useState('');
  const [participants, setParticipants] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active =
    (conversations.data ?? []).find((c) => c.id === activeId) ?? conversations.data?.[0] ?? null;
  const messages = useAsyncData<Message[]>(
    `conversation-messages:${project.id}:${active?.id ?? 'none'}`,
    async () => {
      if (!active) return [];
      const page = await api.listMessages(project.id, active.id, 80);
      return page.items;
    },
    { enabled: Boolean(active), pollMs: 8_000, staleMs: 4_000 },
  );

  const filtered = useMemo(() => {
    return convType === 'GROUP'
      ? (conversations.data ?? []).filter((c) => c.type !== 'DIRECT')
      : (conversations.data ?? []);
  }, [conversations.data, convType]);

  const refreshAll = async () => {
    invalidateQuery(`conversations:${project.id}`);
    invalidateQuery(`conversation-messages:${project.id}:${active?.id ?? 'none'}`);
    invalidateQuery(`audit:${organization.id}:${project.id}`);
    await Promise.all([conversations.refresh(), messages.refresh()]);
  };

  const createConversation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (participants.length === 0) throw new Error('请至少选择一位参与者');
      const created = await api.createConversation(project.id, {
        type: convType,
        title: convTitle.trim() || undefined,
        memberPrincipalIds: participants,
      });
      setCreateOpen(false);
      setConvTitle('');
      setParticipants([]);
      setActiveId(created.id);
      await refreshAll();
      notify('协作会话已创建');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.sendMessage(project.id, active.id, {
        intent: 'NOTIFY',
        payload: { text: text.trim() },
      });
      setText('');
      await refreshAll();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="ACK · DIRECT / GROUP Sessions"
        title="协作会话"
        description="围绕任务的最小必要参与者上下文；所有消息按 ACL 与成员范围校验。"
        actions={
          <>
            <Button onClick={() => void refreshAll()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <IconPlus size={14} /> 新建会话
            </Button>
          </>
        }
      />

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <div
        className="grid grid--main-aside"
        style={{ gridTemplateColumns: '300px minmax(0, 1fr)' }}
      >
        <Card className="card--flush">
          <CardHead title="会话" subtitle={`${conversations.data?.length ?? 0} 个`} />
          {conversations.loading && !conversations.data ? (
            <LoadingBlock rows={4} />
          ) : filtered.length === 0 ? (
            <EmptyState icon={<IconMessage size={20} />} title="暂无会话" />
          ) : (
            <div className="stack" style={{ padding: 10 }}>
              {filtered.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  className={`decision-item ${active?.id === conv.id ? 'decision-item--selected' : ''}`}
                  onClick={() => setActiveId(conv.id)}
                >
                  <div className="u-row-between">
                    <span className="u-grow u-truncate" style={{ fontWeight: 600 }}>
                      {conv.title ?? `${conv.type} ${shortId(conv.id)}`}
                    </span>
                    <Badge tone={conv.type === 'DIRECT' ? 'cyan' : 'accent'} small>
                      {conv.type}
                    </Badge>
                  </div>
                  <div className="u-muted mono" style={{ fontSize: 10 }}>
                    {shortId(conv.id)} · {formatDateTime(conv.updatedAt)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card className="card--flush">
          {!active ? (
            <EmptyState
              icon={<IconMessage size={22} />}
              title="选择一个会话"
              description="在左侧打开会话查看消息与结构化协作记录。"
            />
          ) : (
            <>
              <CardHead
                title={active.title ?? shortId(active.id)}
                subtitle={`${active.type} · ${shortId(active.id)}`}
                actions={<StatusDot tone="ok" />}
              />
              <div className="card-body stack">
                <div className="message-list" style={{ maxHeight: 440 }}>
                  {(messages.data ?? []).length === 0 ? (
                    <EmptyState
                      icon={<IconMessage size={18} />}
                      title="暂无消息"
                      description="发送第一条消息开始协作。"
                    />
                  ) : (
                    (messages.data ?? []).map((msg) => (
                      <div key={msg.id} className="message-bubble">
                        <div className="message-meta">
                          <Avatar name={directory.name(msg.senderPrincipalId)} size="sm" />
                          <span>{directory.name(msg.senderPrincipalId)}</span>
                          {msg.schema && (
                            <Badge tone="accent" small>
                              {msg.schema}
                            </Badge>
                          )}
                          <span className="u-grow" />
                          <span className="u-nums">{formatDateTime(msg.createdAt)}</span>
                        </div>
                        <div className="message-body">{summarizePayload(msg.payload)}</div>
                      </div>
                    ))
                  )}
                </div>
                <form
                  className="u-row"
                  onSubmit={(e) => void send(e)}
                  style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}
                >
                  <Input
                    placeholder="输入消息…"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    disabled={busy}
                  />
                  <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
                    <IconSend size={14} /> 发送
                  </Button>
                </form>
              </div>
            </>
          )}
        </Card>
      </div>

      {createOpen && (
        <Modal
          title="新建协作会话"
          subtitle="仅邀请必要参与者；公告请前往公告栏"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button
                type="submit"
                form="create-conversation-form"
                variant="primary"
                disabled={busy}
              >
                创建会话
              </Button>
            </>
          }
        >
          <form
            id="create-conversation-form"
            className="form"
            onSubmit={(e) => void createConversation(e)}
          >
            <Field label="会话类型">
              <Select
                value={convType}
                onChange={(e) => setConvType(e.target.value as 'DIRECT' | 'GROUP')}
              >
                <option value="GROUP">GROUP · 任务协作组</option>
                <option value="DIRECT">DIRECT · 直接对话</option>
              </Select>
            </Field>
            <Field label="标题">
              <Input
                value={convTitle}
                onChange={(e) => setConvTitle(e.target.value)}
                placeholder="例如：Defect triage room"
              />
            </Field>
            <Field label="参与者" hint="按 Ctrl/⌘ 多选；服务端会校验成员资格">
              <select
                className="select"
                multiple
                size={5}
                value={participants}
                onChange={(e) =>
                  setParticipants(Array.from(e.target.selectedOptions, (o) => o.value))
                }
              >
                {(principals.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName} ({p.kind})
                  </option>
                ))}
              </select>
            </Field>
          </form>
        </Modal>
      )}
    </div>
  );
}
