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
        payload: { title: title.trim(), body: body.trim() },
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
      await api.correctAnnouncement(project.id, active.id, correctTarget.id, {
        payload: { ...payload, correction: correctionBody.trim() },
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
            <Button variant="primary" onClick={() => setPublishOpen(true)} disabled={!active}>
              <IconPlus size={14} /> 发布公告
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
            <EmptyState icon={<IconMegaphone size={20} />} title="暂无频道" />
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
