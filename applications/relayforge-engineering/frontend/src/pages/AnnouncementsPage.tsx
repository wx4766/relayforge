import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId, summarizePayload } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconMegaphone, IconPlus, IconRefresh, IconShield, IconUsers } from '../lib/icons';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  LoadingBlock,
} from '../components/ui/Primitives';
import { Field, Input, Select, Textarea } from '../components/ui/Forms';
import { Drawer, Modal } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import type {
  AnnouncementAudience,
  Channel,
  Message,
  Organization,
  Project,
  Team,
} from '../lib/types';

const SCOPES = ['PROJECT_MEMBERS', 'CHANNEL_MEMBERS', 'TEAM'];

export function AnnouncementsPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const { notify } = useToast();
  const channels = useAsyncData<Channel[]>(
    `channels:${project.id}`,
    () => api.listChannels(project.id),
    {
      pollMs: 15_000,
    },
  );
  const teams = useAsyncData<Team[]>(`teams:${project.id}`, () => api.listTeams(project.id));
  const [activeId, setActiveId] = useState('');
  const [publishOpen, setPublishOpen] = useState(false);
  const [channelOpen, setChannelOpen] = useState(false);
  const [channelName, setChannelName] = useState('');
  const [channelSlug, setChannelSlug] = useState('');
  const [channelType, setChannelType] = useState('ANNOUNCEMENT');
  const [channelDescription, setChannelDescription] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState('PROJECT_MEMBERS');
  const [teamId, setTeamId] = useState('');
  const [audience, setAudience] = useState<{
    messageId: string;
    data: AnnouncementAudience;
  } | null>(null);
  const [correctTarget, setCorrectTarget] = useState<Message | null>(null);
  const [correctionBody, setCorrectionBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = (channels.data ?? []).find((c) => c.id === activeId) ?? channels.data?.[0] ?? null;
  const messages = useAsyncData<Message[]>(
    `channel-messages:${project.id}:${active?.id ?? 'none'}`,
    async () => {
      if (!active) return [];
      const page = await api.listChannelMessages(project.id, active.id, 80);
      return page.items;
    },
    { enabled: Boolean(active), pollMs: 10_000, staleMs: 5_000 },
  );

  const refreshAll = async () => {
    invalidateQuery(`channels:${project.id}`);
    invalidateQuery(`channel-messages:${project.id}:${active?.id ?? 'none'}`);
    invalidateQuery(`audit:${organization.id}:${project.id}`);
    await Promise.all([channels.refresh(), messages.refresh()]);
  };

  const createChannel = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!channelName.trim() || !channelSlug.trim()) {
      setError('请填写频道名称与 Slug');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.createChannel(project.id, {
        type: channelType,
        slug: channelSlug.trim(),
        name: channelName.trim(),
        ...(channelDescription.trim() ? { description: channelDescription.trim() } : {}),
      });
      setActiveId(created.id);
      setChannelName('');
      setChannelSlug('');
      setChannelDescription('');
      setChannelOpen(false);
      await refreshAll();
      notify('频道已创建，可以发布第一条公告');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const publish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || !title.trim() || !body.trim()) return;
    if (scope === 'TEAM' && !teamId) {
      setError('选择 TEAM 受众时必须指定团队');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.publishAnnouncement(project.id, active.id, {
        schema: 'ack.message.text',
        schemaVersion: '1.0',
        payload: {
          title: title.trim(),
          body: body.trim(),
          text: `${title.trim()}\n\n${body.trim()}`,
        },
        audience: { scope, ...(scope === 'TEAM' ? { teamId } : {}) },
      });
      setPublishOpen(false);
      setTitle('');
      setBody('');
      await refreshAll();
      notify('公告已发布，受众快照已保存');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const showAudience = async (messageId: string) => {
    if (!active) return;
    setError(null);
    try {
      const data = await api.getAnnouncementAudience(project.id, active.id, messageId);
      setAudience({ messageId, data });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const submitCorrection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || !correctTarget || !correctionBody.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const payload = correctTarget.payload ?? {};
      const original = typeof payload.text === 'string' ? payload.text : '';
      await api.correctAnnouncement(project.id, active.id, correctTarget.id, {
        schema: 'ack.message.text',
        schemaVersion: '1.0',
        payload: {
          ...payload,
          correction: correctionBody.trim(),
          text: `${original ? `${original}\n\n` : ''}更正：${correctionBody.trim()}`,
        },
      });
      setCorrectTarget(null);
      setCorrectionBody('');
      await refreshAll();
      notify('公告更正已以新消息发布');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="ACK · Announcement Channel"
        title="项目公告栏"
        description="明确受众快照与投递记录；公告更正以新消息发布，不混入任务会话。"
        actions={
          <>
            <Button onClick={() => void refreshAll()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button onClick={() => setChannelOpen(true)}>
              <IconPlus size={14} /> 新建频道
            </Button>
            <Button variant="primary" onClick={() => setPublishOpen(true)} disabled={!active}>
              <IconMegaphone size={14} /> 发布公告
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
        style={{ gridTemplateColumns: '280px minmax(0, 1fr)' }}
      >
        <Card className="card--flush">
          <CardHead title="频道" subtitle={`${channels.data?.length ?? 0} 个`} />
          {channels.loading && !channels.data ? (
            <LoadingBlock rows={4} />
          ) : (channels.data ?? []).length === 0 ? (
            <EmptyState
              icon={<IconMegaphone size={20} />}
              title="暂无频道"
              description="先创建公告频道，再发布带受众快照的公告。"
              action={
                <Button variant="primary" onClick={() => setChannelOpen(true)}>
                  新建频道
                </Button>
              }
            />
          ) : (
            <div className="stack" style={{ padding: 10 }}>
              {(channels.data ?? []).map((channel) => (
                <button
                  key={channel.id}
                  type="button"
                  className={`decision-item ${active?.id === channel.id ? 'decision-item--selected' : ''}`}
                  onClick={() => setActiveId(channel.id)}
                >
                  <div className="u-row-between">
                    <span className="u-grow u-truncate" style={{ fontWeight: 600 }}>
                      {channel.name}
                    </span>
                    <Badge tone={channel.type === 'ANNOUNCEMENT' ? 'violet' : 'accent'} small>
                      {channel.type}
                    </Badge>
                  </div>
                  <div className="u-muted mono" style={{ fontSize: 10 }}>
                    #{channel.slug}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card className="card--flush">
          {!active ? (
            <EmptyState
              icon={<IconMegaphone size={22} />}
              title="选择频道"
              description="在左侧选择公告或主题频道。"
            />
          ) : (
            <>
              <CardHead
                title={active.name}
                subtitle={`#${active.slug} · ${active.type}`}
                icon={<IconMegaphone size={15} color="var(--violet)" />}
              />
              <div className="card-body stack">
                {(messages.data ?? []).length === 0 ? (
                  <EmptyState
                    icon={<IconMegaphone size={20} />}
                    title="该频道暂无公告"
                    description="点击右上角「发布公告」创建第一条带受众快照的公告。"
                  />
                ) : (
                  (messages.data ?? []).map((msg) => (
                    <div key={msg.id} className="message-bubble">
                      <div className="message-meta">
                        <Avatar name={shortId(msg.senderPrincipalId)} size="sm" />
                        <span className="mono">{shortId(msg.senderPrincipalId)}</span>
                        {msg.schema && (
                          <Badge tone="violet" small>
                            {msg.schema}
                          </Badge>
                        )}
                        <span className="u-grow" />
                        <span className="u-nums">{formatDateTime(msg.createdAt)}</span>
                      </div>
                      <div className="message-body" style={{ color: 'var(--text-primary)' }}>
                        {summarizePayload(msg.payload)}
                      </div>
                      <div className="u-row" style={{ marginTop: 8 }}>
                        <Button size="xs" variant="ghost" onClick={() => void showAudience(msg.id)}>
                          <IconUsers size={11} /> 受众快照
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setCorrectTarget(msg)}>
                          发布更正
                        </Button>
                        <span className="u-muted mono" style={{ fontSize: 10 }}>
                          {shortId(msg.id)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </Card>
      </div>

      {channelOpen && (
        <Modal
          title="新建频道"
          subtitle="频道用于隔离公告与主题讨论；服务端校验项目成员资格"
          onClose={() => setChannelOpen(false)}
          footer={
            <>
              <Button onClick={() => setChannelOpen(false)}>取消</Button>
              <Button type="submit" form="create-channel-form" variant="primary" disabled={busy}>
                创建频道
              </Button>
            </>
          }
        >
          <form id="create-channel-form" className="form" onSubmit={(e) => void createChannel(e)}>
            <Field label="频道名称" required>
              <Input
                autoFocus
                value={channelName}
                onChange={(e) => setChannelName(e.target.value)}
                placeholder="例如：项目公告"
                required
              />
            </Field>
            <Field label="Slug" required hint="小写字母、数字与短横线">
              <Input
                className="mono"
                value={channelSlug}
                onChange={(e) => setChannelSlug(e.target.value)}
                placeholder="announcements"
                required
              />
            </Field>
            <Field label="频道类型">
              <Select value={channelType} onChange={(e) => setChannelType(e.target.value)}>
                <option value="ANNOUNCEMENT">ANNOUNCEMENT · 公告频道</option>
                <option value="PROJECT_PUBLIC">PROJECT_PUBLIC · 项目公开</option>
                <option value="PROJECT_PRIVATE">PROJECT_PRIVATE · 项目私有</option>
              </Select>
            </Field>
            <Field label="描述">
              <Textarea
                rows={2}
                value={channelDescription}
                onChange={(e) => setChannelDescription(e.target.value)}
              />
            </Field>
          </form>
        </Modal>
      )}

      {publishOpen && active && (
        <Modal
          title="发布公告"
          subtitle={`频道 #${active.slug} · 服务端解析并固定受众快照`}
          onClose={() => setPublishOpen(false)}
          footer={
            <>
              <Button onClick={() => setPublishOpen(false)}>取消</Button>
              <Button
                type="submit"
                form="publish-announcement-form"
                variant="primary"
                disabled={busy}
              >
                发布公告
              </Button>
            </>
          }
        >
          <form id="publish-announcement-form" className="form" onSubmit={(e) => void publish(e)}>
            <Field label="标题" required>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} required />
            </Field>
            <Field label="正文" required>
              <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} required />
            </Field>
            <Field label="受众范围">
              <Select value={scope} onChange={(e) => setScope(e.target.value)}>
                {SCOPES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
            {scope === 'TEAM' && (
              <Field label="目标团队" required>
                <Select value={teamId} onChange={(e) => setTeamId(e.target.value)} required>
                  <option value="">选择团队…</option>
                  {(teams.data ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </form>
        </Modal>
      )}

      {audience && (
        <Drawer
          title="公告受众快照"
          subtitle={`消息 ${shortId(audience.messageId)}`}
          onClose={() => setAudience(null)}
        >
          <div className="stack">
            <div className="u-row">
              <IconShield size={15} color="var(--success)" />
              <span className="small">发送时固化的受众范围，不随后续成员变更扩大</span>
            </div>
            <pre
              className="mono u-wrap"
              style={{
                padding: 14,
                borderRadius: 8,
                background: 'var(--surface-code)',
                border: '1px solid var(--border-subtle)',
                margin: 0,
              }}
            >
              {JSON.stringify(audience.data, null, 2)}
            </pre>
          </div>
        </Drawer>
      )}

      {correctTarget && (
        <Modal
          title="发布公告更正"
          subtitle={`原公告 ${shortId(correctTarget.id)} · 更正以新消息发布，保留原文`}
          onClose={() => setCorrectTarget(null)}
          footer={
            <>
              <Button onClick={() => setCorrectTarget(null)}>取消</Button>
              <Button
                type="submit"
                form="correct-announcement-form"
                variant="primary"
                disabled={busy}
              >
                发布更正
              </Button>
            </>
          }
        >
          <form
            id="correct-announcement-form"
            className="form"
            onSubmit={(e) => void submitCorrection(e)}
          >
            <Field label="更正内容" required>
              <Textarea
                rows={4}
                value={correctionBody}
                onChange={(e) => setCorrectionBody(e.target.value)}
                required
              />
            </Field>
          </form>
        </Modal>
      )}
    </div>
  );
}
