import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  api,
  errorMessage,
  listAuditEventsOrEmpty,
  openArtifactDownload,
  uploadArtifactFile,
} from '../lib/api';
import { usePrincipalDirectory } from '../lib/directory';
import {
  formatBytes,
  formatDateTime,
  humanizeAction,
  shortId,
  summarizePayload,
} from '../lib/format';
import {
  DEFECT_SCHEMA_LABELS,
  DEFECT_SCHEMA_NAMES,
  DEFECT_SEVERITIES,
  DEFECT_SEVERITY_LABELS,
  DEFECT_STATUS_LABELS,
  DEFECT_VERDICTS,
  DEFECT_VERDICT_LABELS,
  REQUESTABLE_EVIDENCE,
  canClassifyDefect,
  nextDefectStatuses,
} from '../lib/transitions';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import {
  IconArrowLeft,
  IconCheck,
  IconClock,
  IconDownload,
  IconEdit,
  IconMessage,
  IconPlus,
  IconRefresh,
  IconUpload,
} from '../lib/icons';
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
import { Checkbox, Field, Input, Select, Textarea } from '../components/ui/Forms';
import { Modal } from '../components/ui/Overlays';
import {
  DefectStatusPill,
  EvidenceStatusPill,
  SeverityPill,
  VerdictPill,
} from '../components/StatusPill';
import { PatchPanel } from '../components/PatchPanel';
import type {
  Artifact,
  AuditEvent,
  Conversation,
  DefectCaseDetail,
  DefectSeverity,
  DefectStatus,
  DefectVerdict,
  Message,
  Organization,
  Project,
} from '../lib/types';

interface DefectBundle {
  detail: DefectCaseDetail;
  artifacts: Artifact[];
  conversations: Conversation[];
  audit: AuditEvent[];
}

const WORKFLOW_STEPS: DefectStatus[] = [
  'SUSPECTED',
  'EVIDENCE_COLLECTION',
  'INVESTIGATING',
  'NEED_MORE_EVIDENCE',
  'CONFIRMED',
];

function messageSummary(message: Message): string {
  const payload = message.payload ?? {};
  switch (message.schema) {
    case DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST: {
      const requested = Array.isArray(payload.requestedEvidence)
        ? (payload.requestedEvidence as string[]).join('、')
        : '';
      return `请求证据：${requested || '—'}；原因：${String(payload.reason ?? '')}`;
    }
    case DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED:
      return `提交证据：${String(payload.summary ?? '')}`;
    case DEFECT_SCHEMA_NAMES.CHALLENGE:
      return `质疑：${String(payload.question ?? '')}`;
    case DEFECT_SCHEMA_NAMES.CLARIFICATION:
      return `澄清：${String(payload.answer ?? '')}`;
    case DEFECT_SCHEMA_NAMES.VERDICT_PROPOSED:
      return `提议结论：${String(payload.verdict ?? '')}；依据：${String(payload.rationale ?? '')}`;
    case DEFECT_SCHEMA_NAMES.SUSPECTED:
      return `疑似缺陷：${String(payload.title ?? '')}`;
    default:
      return summarizePayload(payload);
  }
}

export function DefectDetailPage({
  organization,
  project,
  defectId,
  currentPrincipalId,
}: {
  organization: Organization;
  project: Project;
  defectId: string;
  currentPrincipalId: string;
}) {
  const { notify } = useToast();
  const directory = usePrincipalDirectory(organization.id, project.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState('');
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSeverity, setEditSeverity] = useState<DefectSeverity>('MEDIUM');

  const [transitionNote, setTransitionNote] = useState('');
  const [verdict, setVerdict] = useState<DefectVerdict | ''>('');
  const [rationale, setRationale] = useState('');
  const [rootCause, setRootCause] = useState('');
  const [classifyEvidenceIds, setClassifyEvidenceIds] = useState<string[]>([]);

  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadNote, setUploadNote] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachArtifactId, setAttachArtifactId] = useState('');
  const [attachNote, setAttachNote] = useState('');

  const [requestedEvidence, setRequestedEvidence] = useState<string[]>(['application_log']);
  const [requestReason, setRequestReason] = useState('');
  const [messageTick, setMessageTick] = useState(0);

  const bundle = useAsyncData<DefectBundle>(
    `defect:${project.id}:${defectId}`,
    async () => {
      const detail = await api.getDefectCase(project.id, defectId);
      const [artifacts, conversations, caseAudit, workItemAudit] = await Promise.all([
        api.listArtifacts(project.id),
        api.listConversations(project.id),
        listAuditEventsOrEmpty(organization.id, {
          projectId: project.id,
          resourceType: 'defect_case',
          resourceId: defectId,
          limit: 200,
        }),
        detail.workItemId
          ? listAuditEventsOrEmpty(organization.id, {
              projectId: project.id,
              resourceId: detail.workItemId,
              limit: 200,
            })
          : Promise.resolve({ items: [] as AuditEvent[], limit: 0, offset: 0 }),
      ]);
      const audit = [...caseAudit.items, ...workItemAudit.items].sort((a, b) =>
        a.createdAt === b.createdAt
          ? a.id.localeCompare(b.id)
          : a.createdAt.localeCompare(b.createdAt),
      );
      return { detail, artifacts, conversations, audit };
    },
    { pollMs: 8000, staleMs: 4_000 },
  );

  const messages = useAsyncData<Message[]>(
    `messages:${project.id}:${conversationId}:${messageTick}`,
    async () => {
      if (!conversationId) return [];
      const page = await api.listMessages(project.id, conversationId, 50);
      return page.items;
    },
    { enabled: Boolean(conversationId), pollMs: 8000, staleMs: 4_000 },
  );

  const detail = bundle.data?.detail;
  const artifacts = bundle.data?.artifacts ?? [];
  const conversations = bundle.data?.conversations ?? [];
  const audit = bundle.data?.audit ?? [];

  useEffect(() => {
    if (!conversations.length) return;
    setConversationId((previous) => {
      if (previous && conversations.some((item) => item.id === previous)) return previous;
      return (conversations.find((item) => item.type === 'GROUP') ?? conversations[0]).id;
    });
  }, [conversations]);

  const attachedIds = useMemo(
    () => new Set((detail?.evidence ?? []).map((item) => item.artifactId)),
    [detail],
  );
  const attachableArtifacts = useMemo(
    () => artifacts.filter((item) => item.status === 'AVAILABLE' && !attachedIds.has(item.id)),
    [artifacts, attachedIds],
  );

  const run = useCallback(
    async (task: () => Promise<unknown>, success?: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await task();
        invalidateQuery(`defect:${project.id}:${defectId}`);
        invalidateQuery(`defects:${project.id}`);
        invalidateQuery(`audit:${organization.id}:${project.id}`);
        invalidateQuery(`artifacts:${project.id}`);
        await bundle.refresh();
        if (success) notify(success);
        return true;
      } catch (err) {
        setError(errorMessage(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [bundle, defectId, notify, organization.id, project.id],
  );

  const startEdit = () => {
    if (!detail) return;
    setEditTitle(detail.title);
    setEditDescription(detail.description ?? '');
    setEditSeverity(detail.severity ?? 'MEDIUM');
    setEditing(true);
  };

  const saveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editTitle.trim()) {
      setError('标题不能为空');
      return;
    }
    const ok = await run(
      () =>
        api.updateDefectCase(project.id, defectId, {
          title: editTitle.trim(),
          description: editDescription.trim() ? editDescription.trim() : null,
          severity: editSeverity,
        }),
      '缺陷信息已更新',
    );
    if (ok) setEditing(false);
  };

  const transitionTo = async (next: DefectStatus) => {
    const ok = await run(
      () =>
        api.transitionDefect(project.id, defectId, {
          status: next,
          ...(transitionNote.trim() ? { note: transitionNote.trim() } : {}),
        }),
      `状态已推进为「${DEFECT_STATUS_LABELS[next]}」`,
    );
    if (ok) setTransitionNote('');
  };

  const submitClassify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!verdict) {
      setError('请选择定性结论');
      return false;
    }
    if (!rationale.trim()) {
      setError('请填写定性依据');
      return false;
    }
    if (verdict !== 'NEED_MORE_EVIDENCE' && classifyEvidenceIds.length === 0) {
      setError('确定性结论至少需要引用一条本案证据');
      return false;
    }
    const ok = await run(
      () =>
        api.classifyDefect(project.id, defectId, {
          verdict,
          rationale: rationale.trim(),
          ...(rootCause.trim() ? { rootCauseAnalysis: rootCause.trim() } : {}),
          ...(classifyEvidenceIds.length > 0 ? { evidenceArtifactIds: classifyEvidenceIds } : {}),
        }),
      '定性结论已记录',
    );
    if (ok) {
      setVerdict('');
      setRationale('');
      setRootCause('');
      setClassifyEvidenceIds([]);
    }
  };

  const uploadAndAttach = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!uploadFile) {
      setError('请选择要上传的证据文件');
      return false;
    }
    const file = uploadFile;
    const ok = await run(async () => {
      const artifact = await uploadArtifactFile(project.id, {
        file,
        artifactType: 'relayforge.engineering.log',
        workItemId: detail?.workItemId ?? null,
      });
      await api.addDefectEvidence(project.id, defectId, {
        artifactIds: [artifact.id],
        ...(uploadNote.trim() ? { note: uploadNote.trim() } : {}),
      });
    }, '证据已上传并挂载到证据集');
    if (ok) {
      setUploadFile(null);
      setUploadNote('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const attachExisting = async () => {
    if (!attachArtifactId) {
      setError('请选择要挂载的 Artifact');
      return false;
    }
    const ok = await run(
      () =>
        api.addDefectEvidence(project.id, defectId, {
          artifactIds: [attachArtifactId],
          ...(attachNote.trim() ? { note: attachNote.trim() } : {}),
        }),
      '证据已挂载',
    );
    if (ok) {
      setAttachArtifactId('');
      setAttachNote('');
    }
  };

  const downloadEvidence = async (artifactId: string) => {
    setError(null);
    try {
      await openArtifactDownload(project.id, artifactId);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const sendEvidenceRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!conversationId) {
      setError('没有可用的协作会话');
      return false;
    }
    if (requestedEvidence.length === 0) {
      setError('请至少选择一项需要的证据');
      return false;
    }
    if (!requestReason.trim()) {
      setError('请填写请求证据的原因');
      return false;
    }
    const ok = await run(
      () =>
        api.sendMessage(project.id, conversationId, {
          intent: 'REQUEST',
          schema: DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
          schemaVersion: '1.0',
          payload: {
            defectCaseId: defectId,
            requestedEvidence,
            reason: requestReason.trim(),
          },
        }),
      '证据请求已发送；Agent 轮询收件箱后会响应（Worker 负责投递）',
    );
    if (ok) {
      setRequestReason('');
      setMessageTick((tick) => tick + 1);
    }
  };

  const toggleEvidence = (artifactId: string) => {
    setClassifyEvidenceIds((current) =>
      current.includes(artifactId)
        ? current.filter((id) => id !== artifactId)
        : [...current, artifactId],
    );
  };

  if (bundle.loading && !detail) {
    return (
      <Card>
        <LoadingBlock rows={5} />
      </Card>
    );
  }

  if (!detail) {
    return (
      <div className="page">
        <a className="back-link" href="#/defects">
          <IconArrowLeft size={13} /> 返回缺陷协作
        </a>
        {error && <div className="notice notice--error">{error}</div>}
        <EmptyState
          title="未找到该 DefectCase"
          description="案例可能已被移除或当前账号无访问权限。"
        />
      </div>
    );
  }

  const nextStatuses = nextDefectStatuses(detail.status);
  const classifiable = canClassifyDefect(detail.status);
  const selectedConversation = conversations.find((c) => c.id === conversationId);

  return (
    <div className="page">
      <a className="back-link" href="#/defects">
        <IconArrowLeft size={13} /> 返回缺陷协作
      </a>

      <Card className="card--flush">
        <div className="detail-head">
          <div className="u-row-between" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div className="u-col" style={{ gap: 8 }}>
              <div className="u-row" style={{ flexWrap: 'wrap' }}>
                <span className="mono u-muted">CASE {shortId(detail.id)}</span>
                <DefectStatusPill status={detail.status} />
                <SeverityPill severity={detail.severity} />
                {detail.classification && <VerdictPill verdict={detail.classification.verdict} />}
              </div>
              <h2>{detail.title}</h2>
              <div className="detail-meta">
                <span>创建于 {formatDateTime(detail.createdAt)}</span>
                <span>·</span>
                <span>更新于 {formatDateTime(detail.updatedAt)}</span>
                {detail.workItemId && (
                  <>
                    <span>·</span>
                    <span className="mono">WorkItem {shortId(detail.workItemId)}</span>
                  </>
                )}
              </div>
            </div>
            <div className="u-row">
              <Button size="sm" onClick={() => void bundle.refresh()} disabled={busy}>
                <IconRefresh size={13} /> 刷新
              </Button>
              <Button size="sm" variant="soft" onClick={startEdit}>
                <IconEdit size={13} /> 编辑
              </Button>
            </div>
          </div>
          {detail.description && <div className="description-block">{detail.description}</div>}
        </div>
      </Card>

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      <div className="grid grid--detail">
        <div className="stack">
          {/* Status workflow */}
          <Card>
            <CardHead
              title="状态流转"
              subtitle="按证据驱动的状态机推进；服务端校验合法转换"
              icon={<IconClock size={15} color="var(--accent)" />}
            />
            <div className="card-body stack">
              <div className="u-row" style={{ flexWrap: 'wrap' }}>
                {WORKFLOW_STEPS.map((step, index) => {
                  const current = WORKFLOW_STEPS.indexOf(detail.status);
                  const done = current > index || detail.status === 'CONFIRMED';
                  const active = current === index;
                  return (
                    <div key={step} className="u-row" style={{ gap: 6 }}>
                      <Badge tone={done ? 'success' : active ? 'accent' : 'neutral'} dot small>
                        {DEFECT_STATUS_LABELS[step]}
                      </Badge>
                      {index < WORKFLOW_STEPS.length - 1 && <span className="u-muted">→</span>}
                    </div>
                  );
                })}
              </div>
              {nextStatuses.length > 0 && (
                <div className="u-row" style={{ flexWrap: 'wrap' }}>
                  <Input
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="状态推进备注（可选）"
                    value={transitionNote}
                    onChange={(e) => setTransitionNote(e.target.value)}
                  />
                  {nextStatuses.map((next) => (
                    <Button
                      key={next}
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void transitionTo(next)}
                    >
                      推进到「{DEFECT_STATUS_LABELS[next]}」
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </Card>

          {/* Classification */}
          {detail.classification && (
            <div className="classification-card">
              <div className="u-row-between" style={{ marginBottom: 8 }}>
                <div className="u-row">
                  <IconCheck size={15} />
                  <strong>定性结论</strong>
                  <VerdictPill verdict={detail.classification.verdict} />
                </div>
                <span className="u-muted small u-nums">
                  {formatDateTime(detail.classification.classifiedAt)}
                </span>
              </div>
              <div className="small u-secondary">{detail.classification.rationale}</div>
              {detail.classification.rootCauseAnalysis && (
                <div style={{ marginTop: 10 }}>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>
                    根因分析
                  </div>
                  <div className="small u-secondary">{detail.classification.rootCauseAnalysis}</div>
                </div>
              )}
              {detail.classification.evidenceArtifactIds.length > 0 && (
                <div className="u-row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                  <span className="eyebrow">引用证据</span>
                  {detail.classification.evidenceArtifactIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="btn btn--xs"
                      onClick={() => void downloadEvidence(id)}
                    >
                      <IconDownload size={11} /> {shortId(id)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {classifiable && (
            <section className="card card--flush">
              <CardHead
                title="记录定性结论"
                subtitle="确定性结论需引用至少一条本案证据"
                icon={<IconCheck size={15} color="var(--success)" />}
              />
              <form className="card-body form" onSubmit={(e) => void submitClassify(e)}>
                <Field label="结论" required>
                  <Select
                    value={verdict}
                    onChange={(e) => setVerdict(e.target.value as DefectVerdict | '')}
                  >
                    <option value="">请选择结论…</option>
                    {DEFECT_VERDICTS.map((item) => (
                      <option key={item} value={item}>
                        {DEFECT_VERDICT_LABELS[item]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="定性依据" required>
                  <Textarea
                    placeholder="说明证据如何支持该结论"
                    value={rationale}
                    onChange={(e) => setRationale(e.target.value)}
                  />
                </Field>
                <Field label="根因分析（可选）">
                  <Textarea
                    placeholder="技术根因、影响面与修复方向"
                    value={rootCause}
                    onChange={(e) => setRootCause(e.target.value)}
                  />
                </Field>
                {(detail.evidence ?? []).length > 0 && (
                  <div className="field">
                    <span className="field-label">引用证据</span>
                    <div className="check-list">
                      {detail.evidence.map((item) => (
                        <Checkbox
                          key={item.artifactId}
                          label={`${item.artifact?.name ?? shortId(item.artifactId)} · ${item.note ?? formatDateTime(item.createdAt)}`}
                          checked={classifyEvidenceIds.includes(item.artifactId)}
                          onChange={() => toggleEvidence(item.artifactId)}
                        />
                      ))}
                    </div>
                  </div>
                )}
                <div className="form-actions">
                  <Button type="submit" variant="primary" disabled={busy}>
                    提交定性
                  </Button>
                </div>
              </form>
            </section>
          )}

          {/* Evidence set */}
          <Card className="card--flush">
            <CardHead
              title="证据集"
              subtitle={`${detail.evidence.length} 条已挂载 · SHA-256 服务端校验`}
              icon={<IconPlus size={15} color="var(--cyan)" />}
            />
            <div className="card-body stack">
              {detail.evidence.length === 0 ? (
                <div className="u-muted small">还没有挂载证据。可上传新文件或挂载已有工件。</div>
              ) : (
                <div>
                  {detail.evidence.map((item) => (
                    <div key={item.artifactId} className="evidence-item">
                      <AttachmentIcon />
                      <div className="u-grow" style={{ minWidth: 0 }}>
                        <div className="u-row" style={{ flexWrap: 'wrap' }}>
                          <strong className="small u-truncate">
                            {item.artifact?.name ?? shortId(item.artifactId)}
                          </strong>
                          {item.artifact && <EvidenceStatusPill status={item.artifact.status} />}
                        </div>
                        <div className="u-muted small mono" style={{ marginTop: 2 }}>
                          {item.artifact
                            ? `${formatBytes(item.artifact.sizeBytes)} · ${shortId(item.artifact.sha256, 12)}`
                            : shortId(item.artifactId)}
                          {' · '}
                          {formatDateTime(item.createdAt)}
                        </div>
                        {item.note && (
                          <div className="u-secondary small" style={{ marginTop: 3 }}>
                            {item.note}
                          </div>
                        )}
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        icon
                        onClick={() => void downloadEvidence(item.artifactId)}
                        aria-label="下载证据"
                      >
                        <IconDownload size={13} />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid--2" style={{ gap: 14, marginTop: 6 }}>
                <form className="upload-form" onSubmit={(e) => void uploadAndAttach(e)}>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    上传并挂载
                  </div>
                  <Input
                    ref={fileInputRef}
                    type="file"
                    className="input--file"
                    onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                    disabled={busy}
                  />
                  <Input
                    placeholder="证据来源说明"
                    value={uploadNote}
                    onChange={(e) => setUploadNote(e.target.value)}
                    disabled={busy}
                  />
                  <Button type="submit" size="sm" variant="primary" disabled={busy}>
                    <IconUpload size={13} /> 上传并挂载
                  </Button>
                </form>

                <div className="attach-existing">
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    挂载已有工件
                  </div>
                  <Select
                    value={attachArtifactId}
                    onChange={(e) => setAttachArtifactId(e.target.value)}
                    disabled={busy || attachableArtifacts.length === 0}
                  >
                    <option value="">
                      {attachableArtifacts.length === 0 ? '暂无可挂载工件' : '选择一个可用工件…'}
                    </option>
                    {attachableArtifacts.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    placeholder="挂载备注（可选）"
                    value={attachNote}
                    onChange={(e) => setAttachNote(e.target.value)}
                    disabled={busy}
                  />
                  <Button
                    size="sm"
                    disabled={busy || !attachArtifactId}
                    onClick={() => void attachExisting()}
                  >
                    <IconPlus size={13} /> 挂载
                  </Button>
                </div>
              </div>
            </div>
          </Card>

          {/* Collaboration messages */}
          <Card className="card--flush">
            <CardHead
              title="协作会话"
              subtitle={
                selectedConversation
                  ? `${selectedConversation.type} · ${selectedConversation.title ?? shortId(selectedConversation.id)}`
                  : '最小必要参与者范围'
              }
              icon={<IconMessage size={15} color="var(--violet)" />}
              actions={
                <>
                  {conversations.length > 1 && (
                    <Select
                      className="select--compact"
                      aria-label="选择会话"
                      value={conversationId}
                      onChange={(e) => setConversationId(e.target.value)}
                    >
                      {conversations.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title ?? `${c.type} ${shortId(c.id)}`}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setMessageTick((t) => t + 1)}>
                    <IconRefresh size={13} /> 刷新消息
                  </Button>
                </>
              }
            />
            <div className="card-body stack">
              <div className="message-list">
                {(messages.data ?? []).length === 0 ? (
                  <EmptyState
                    icon={<IconMessage size={18} />}
                    title="暂无会话消息"
                    description="发起证据请求或由 Agent 提交证据后，消息将显示在此。"
                  />
                ) : (
                  (messages.data ?? []).map((message) => (
                    <div key={message.id} className="message-bubble">
                      <div className="message-meta">
                        <Avatar
                          name={directory.name(message.senderPrincipalId)}
                          kind={
                            message.senderPrincipalId === detail.createdByPrincipalId
                              ? 'HUMAN'
                              : 'AGENT'
                          }
                          size="sm"
                        />
                        <span>{directory.name(message.senderPrincipalId)}</span>
                        {message.schema && (
                          <Badge tone="accent" small>
                            {DEFECT_SCHEMA_LABELS[message.schema] ?? message.schema}
                          </Badge>
                        )}
                        <span className="u-grow" />
                        <span className="u-nums">{formatDateTime(message.createdAt)}</span>
                      </div>
                      <div className="message-body">{messageSummary(message)}</div>
                    </div>
                  ))
                )}
              </div>

              <form
                className="request-form"
                onSubmit={(e) => void sendEvidenceRequest(e)}
                style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}
              >
                <div className="section-label" style={{ marginBottom: 0 }}>
                  向 Agent 请求证据
                </div>
                <div className="check-list check-list--inline">
                  {REQUESTABLE_EVIDENCE.map((item) => (
                    <Checkbox
                      key={item.key}
                      label={item.label}
                      checked={requestedEvidence.includes(item.key)}
                      onChange={() =>
                        setRequestedEvidence((current) =>
                          current.includes(item.key)
                            ? current.filter((k) => k !== item.key)
                            : [...current, item.key],
                        )
                      }
                    />
                  ))}
                </div>
                <Input
                  placeholder="例如：现有信息不足以复现该问题"
                  value={requestReason}
                  onChange={(e) => setRequestReason(e.target.value)}
                  disabled={busy}
                />
                <div>
                  <Button type="submit" size="sm" variant="soft" disabled={busy}>
                    <IconMessage size={13} /> 发送证据请求
                  </Button>
                </div>
              </form>
            </div>
          </Card>

          <PatchPanel
            organization={organization}
            project={project}
            defectId={defectId}
            defectStatus={detail.status}
            workItemId={detail.workItemId}
            currentPrincipalId={currentPrincipalId}
          />
        </div>

        {/* Right sidebar */}
        <div className="stack">
          <Card className="card--pad">
            <div className="section-label">案例信息</div>
            <div className="stack" style={{ gap: 10 }}>
              <InfoRow label="状态">
                <DefectStatusPill status={detail.status} />
              </InfoRow>
              <InfoRow label="严重度">
                <SeverityPill severity={detail.severity} />
              </InfoRow>
              <InfoRow label="关联 WorkItem">
                <span className="mono">{shortId(detail.workItemId)}</span>
              </InfoRow>
              <InfoRow label="创建者">
                <span>{directory.name(detail.createdByPrincipalId)}</span>
              </InfoRow>
              <InfoRow label="已挂载证据">
                <span className="u-nums">{detail.evidence.length} 项</span>
              </InfoRow>
              <InfoRow label="案例 ID">
                <span className="mono u-wrap">{detail.id}</span>
              </InfoRow>
            </div>
          </Card>

          <Card className="card--flush">
            <CardHead title="审计时间线" subtitle="按时间正序 · 含 WorkItem 事件" />
            <div className="card-body">
              {audit.length === 0 ? (
                <div className="u-muted small">暂无审计事件。</div>
              ) : (
                <div className="timeline">
                  {audit.map((event) => (
                    <div key={event.id} className="timeline-item">
                      <span
                        className={`timeline-marker ${event.outcome === 'SUCCESS' ? 'timeline-marker--success' : event.outcome === 'DENIED' ? 'timeline-marker--danger' : ''}`}
                      >
                        <StatusDot tone={event.outcome === 'SUCCESS' ? 'ok' : 'warn'} />
                      </span>
                      <div className="timeline-content">
                        <div className="small" style={{ fontWeight: 550 }}>
                          {humanizeAction(event.action)}
                        </div>
                        <div className="u-muted" style={{ fontSize: 10 }}>
                          {formatDateTime(event.createdAt)} ·{' '}
                          <span>{directory.name(event.actorPrincipalId)}</span>
                        </div>
                        {event.metadata && (
                          <div className="u-muted" style={{ fontSize: 10, marginTop: 2 }}>
                            {Object.entries(event.metadata)
                              .slice(0, 2)
                              .map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      {editing && (
        <Modal
          title="编辑缺陷信息"
          onClose={() => setEditing(false)}
          footer={
            <>
              <Button onClick={() => setEditing(false)}>取消</Button>
              <Button type="submit" form="edit-defect-form" variant="primary" disabled={busy}>
                保存
              </Button>
            </>
          }
        >
          <form id="edit-defect-form" className="form" onSubmit={(e) => void saveEdit(e)}>
            <Field label="标题" required>
              <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
            </Field>
            <Field label="描述">
              <Textarea
                rows={4}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </Field>
            <Field label="严重度">
              <Select
                value={editSeverity}
                onChange={(e) => setEditSeverity(e.target.value as DefectSeverity)}
              >
                {DEFECT_SEVERITIES.map((item) => (
                  <option key={item} value={item}>
                    {DEFECT_SEVERITY_LABELS[item]}
                  </option>
                ))}
              </Select>
            </Field>
          </form>
        </Modal>
      )}
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="u-row-between small" style={{ gap: 10 }}>
      <span className="u-muted">{label}</span>
      <span className="u-secondary u-truncate" style={{ textAlign: 'right' }}>
        {children}
      </span>
    </div>
  );
}

function AttachmentIcon() {
  return (
    <span className="avatar avatar--sm avatar--agent" aria-hidden="true">
      <IconDownload size={11} />
    </span>
  );
}
