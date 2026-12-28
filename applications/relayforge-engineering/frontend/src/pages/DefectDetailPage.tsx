import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, errorMessage, openArtifactDownload, uploadArtifactFile } from '../lib/api';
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
  DEFECT_VERDICT_LABELS,
  REQUESTABLE_EVIDENCE,
  canClassifyDefect,
  isTerminalDefectStatus,
  nextDefectStatuses,
} from '../lib/transitions';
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
import { Notice } from '../components/Notice';
import { PatchPanel } from '../components/PatchPanel';
import {
  DefectStatusPill,
  EvidenceStatusPill,
  SeverityPill,
  VerdictPill,
} from '../components/StatusPill';

interface DefectDetailPageProps {
  organization: Organization;
  project: Project;
  defectId: string;
}

const VERDICTS: DefectVerdict[] = ['CONFIRMED', 'NOT_A_DEFECT', 'DUPLICATE', 'NEED_MORE_EVIDENCE'];

function metadataEntries(metadata: Record<string, unknown> | null): [string, string][] {
  if (!metadata) return [];
  return Object.entries(metadata).map(([key, value]) => [
    key,
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value),
  ]);
}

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

export function DefectDetailPage({ organization, project, defectId }: DefectDetailPageProps) {
  const [detail, setDetail] = useState<DefectCaseDetail | null>(null);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionInfo, setActionInfo] = useState<string | null>(null);
  const [messageTick, setMessageTick] = useState(0);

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

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const next = await api.getDefectCase(project.id, defectId);
        setDetail(next);
        const [artifactList, conversationList, caseAudit, workItemAudit] = await Promise.all([
          api.listArtifacts(project.id),
          api.listConversations(project.id),
          api.listAuditEvents(organization.id, {
            projectId: project.id,
            resourceType: 'defect_case',
            resourceId: defectId,
            limit: 200,
          }),
          next.workItemId
            ? api.listAuditEvents(organization.id, {
                projectId: project.id,
                resourceId: next.workItemId,
                limit: 200,
              })
            : Promise.resolve({ items: [] as AuditEvent[], limit: 0, offset: 0 }),
        ]);
        setArtifacts(artifactList);
        setConversations(conversationList);
        setConversationId((previous) => {
          if (previous && conversationList.some((item) => item.id === previous)) return previous;
          return (
            (conversationList.find((item) => item.type === 'GROUP') ?? conversationList[0])?.id ??
            ''
          );
        });
        const merged = [...caseAudit.items, ...workItemAudit.items].sort((a, b) =>
          a.createdAt === b.createdAt
            ? a.id.localeCompare(b.id)
            : a.createdAt.localeCompare(b.createdAt),
        );
        setAudit(merged);
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
        setMessageTick((tick) => tick + 1);
      }
    },
    [project.id, organization.id, defectId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Lightweight 5s polling until SSE/WebSocket push lands (dogfood #3).
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!busy && document.visibilityState === 'visible') void load(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load, busy]);

  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    api
      .listMessages(project.id, conversationId, 50)
      .then((page) => {
        if (!cancelled) setMessages(page.items);
      })
      .catch(() => {
        if (!cancelled) setMessages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, conversationId, messageTick]);

  const attachedIds = useMemo(
    () => new Set((detail?.evidence ?? []).map((item) => item.artifactId)),
    [detail],
  );
  const attachableArtifacts = useMemo(
    () => artifacts.filter((item) => item.status === 'AVAILABLE' && !attachedIds.has(item.id)),
    [artifacts, attachedIds],
  );

  const runAction = async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    setActionInfo(null);
    try {
      await action();
      if (success) setActionInfo(success);
      await load(true);
      return true;
    } catch (err) {
      setActionError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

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
      setActionError('标题不能为空');
      return;
    }
    const ok = await runAction(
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
    const ok = await runAction(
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
      setActionError('请选择定性结论');
      return;
    }
    if (!rationale.trim()) {
      setActionError('请填写定性依据');
      return;
    }
    if (verdict !== 'NEED_MORE_EVIDENCE' && classifyEvidenceIds.length === 0) {
      setActionError('确定性结论至少需要引用一条本案证据');
      return;
    }
    const ok = await runAction(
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
      setActionError('请选择要上传的证据文件');
      return;
    }
    const file = uploadFile;
    const ok = await runAction(async () => {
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
      setActionError('请选择要挂载的 Artifact');
      return;
    }
    const ok = await runAction(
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
    setActionError(null);
    try {
      await openArtifactDownload(project.id, artifactId);
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const sendEvidenceRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!conversationId) {
      setActionError('没有可用的协作会话');
      return;
    }
    if (requestedEvidence.length === 0) {
      setActionError('请至少选择一项需要的证据');
      return;
    }
    if (!requestReason.trim()) {
      setActionError('请填写请求证据的原因');
      return;
    }
    const ok = await runAction(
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
    if (ok) setRequestReason('');
  };

  const toggleEvidence = (artifactId: string) => {
    setClassifyEvidenceIds((current) =>
      current.includes(artifactId)
        ? current.filter((id) => id !== artifactId)
        : [...current, artifactId],
    );
  };

  if (loading && !detail) {
    return (
      <div className="page">
        <a className="back-link" href="#/">
          ← 返回工作台
        </a>
        <p className="empty">正在加载 DefectCase…</p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="page">
        <a className="back-link" href="#/">
          ← 返回工作台
        </a>
        {error && <Notice tone="error" message={error} />}
        <p className="empty">未找到该 DefectCase。</p>
      </div>
    );
  }

  const nextStatuses = nextDefectStatuses(detail.status);
  const classifiable = canClassifyDefect(detail.status);
  const terminal = isTerminalDefectStatus(detail.status);

  return (
    <div className="page">
      <a className="back-link" href="#/">
        ← 返回工作台
      </a>
      {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}

      <section className="card detail-head">
        <div className="detail-head-main">
          {editing ? (
            <form className="form form--grid" onSubmit={(event) => void saveEdit(event)}>
              <label className="field field--wide">
                <span>标题</span>
                <input
                  className="input"
                  value={editTitle}
                  maxLength={200}
                  onChange={(event) => setEditTitle(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>严重程度</span>
                <select
                  className="select"
                  value={editSeverity}
                  onChange={(event) => setEditSeverity(event.target.value as DefectSeverity)}
                  disabled={busy}
                >
                  {DEFECT_SEVERITIES.map((value) => (
                    <option key={value} value={value}>
                      {DEFECT_SEVERITY_LABELS[value]}（{value}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="field field--wide">
                <span>描述</span>
                <textarea
                  className="textarea"
                  rows={2}
                  maxLength={4000}
                  placeholder="留空保存即可清空描述"
                  value={editDescription}
                  onChange={(event) => setEditDescription(event.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="form-actions field--wide">
                <button className="btn btn--primary btn--sm" type="submit" disabled={busy}>
                  保存
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  type="button"
                  onClick={() => setEditing(false)}
                  disabled={busy}
                >
                  取消
                </button>
              </div>
            </form>
          ) : (
            <>
              <p className="eyebrow">
                DefectCase · #{shortId(detail.id)} · {organization.name} / {project.name}
              </p>
              <h2>{detail.title}</h2>
              <p className="detail-desc">{detail.description || '（未填写描述）'}</p>
              <div className="meta-row">
                <DefectStatusPill status={detail.status} />
                <SeverityPill severity={detail.severity} />
                {detail.classification && <VerdictPill verdict={detail.classification.verdict} />}
                <span className="muted small">
                  关联工作项 <span className="mono">{shortId(detail.workItemId)}</span>
                </span>
                <span className="muted small">创建 {formatDateTime(detail.createdAt)}</span>
                <span className="muted small">更新 {formatDateTime(detail.updatedAt)}</span>
              </div>
            </>
          )}
        </div>
        {!editing && (
          <div className="head-actions">
            <span className="muted small">每 5 秒自动刷新</span>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void load(true)}
              disabled={busy}
            >
              刷新
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={startEdit}
              disabled={busy}
            >
              编辑
            </button>
          </div>
        )}
      </section>

      {actionError && (
        <Notice tone="error" message={actionError} onDismiss={() => setActionError(null)} />
      )}
      {actionInfo && (
        <Notice tone="info" message={actionInfo} onDismiss={() => setActionInfo(null)} />
      )}

      <div className="detail-grid">
        <div className="stack">
          <section className="card">
            <div className="card-head">
              <h3>状态流转</h3>
              <span className="muted small">
                {terminal ? '已进入终态' : `当前：${DEFECT_STATUS_LABELS[detail.status]}`}
              </span>
            </div>
            {nextStatuses.length === 0 ? (
              <p className="muted small">
                {terminal
                  ? '该案件已定性或重复，状态机不再流转；描述字段仍可修订，全部变更留痕审计。'
                  : '当前状态没有可用的状态推进。'}
              </p>
            ) : (
              <>
                <div className="approve-form">
                  <input
                    className="input"
                    placeholder="流转备注（可选，写入审计）"
                    maxLength={1000}
                    value={transitionNote}
                    onChange={(event) => setTransitionNote(event.target.value)}
                    disabled={busy}
                  />
                  <div className="chip-row">
                    {nextStatuses.map((next) => (
                      <button
                        key={next}
                        type="button"
                        className="btn btn--primary btn--sm"
                        onClick={() => void transitionTo(next)}
                        disabled={busy}
                      >
                        推进到「{DEFECT_STATUS_LABELS[next]}」
                      </button>
                    ))}
                  </div>
                </div>
                <p className="muted small">
                  状态机：疑似问题 → 收集证据 → 调查中 ⇄ 待补充证据；只有「调查中 /
                  待补充证据」可以定性。
                </p>
              </>
            )}
          </section>

          {detail.classification && (
            <section className="card classification-card">
              <div className="card-head">
                <h3>定性结论</h3>
                <VerdictPill verdict={detail.classification.verdict} />
              </div>
              <dl className="facts">
                <div>
                  <dt>依据</dt>
                  <dd>{detail.classification.rationale}</dd>
                </div>
                {detail.classification.rootCauseAnalysis && (
                  <div>
                    <dt>根因分析</dt>
                    <dd>{detail.classification.rootCauseAnalysis}</dd>
                  </div>
                )}
                <div>
                  <dt>引用证据</dt>
                  <dd>
                    {detail.classification.evidenceArtifactIds.length === 0 ? (
                      <span className="muted">无</span>
                    ) : (
                      <span className="chips">
                        {detail.classification.evidenceArtifactIds.map((id) => (
                          <span key={id} className="chip mono">
                            {shortId(id)}
                          </span>
                        ))}
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>定性人 / 时间</dt>
                  <dd className="small">
                    <span className="mono">
                      {shortId(detail.classification.classifiedByPrincipalId)}
                    </span>{' '}
                    · {formatDateTime(detail.classification.classifiedAt)}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          {classifiable && (
            <section className="card">
              <div className="card-head">
                <h3>{detail.classification ? '更新定性结论' : '记录定性结论'}</h3>
                <span className="muted small">结论需附依据；确定性结论需引用本案证据</span>
              </div>
              <form className="form form--grid" onSubmit={(event) => void submitClassify(event)}>
                <label className="field">
                  <span>结论</span>
                  <select
                    className="select"
                    value={verdict}
                    onChange={(event) => setVerdict(event.target.value as DefectVerdict | '')}
                    disabled={busy}
                  >
                    <option value="">请选择…</option>
                    {VERDICTS.map((value) => (
                      <option key={value} value={value}>
                        {DEFECT_VERDICT_LABELS[value]}（{value}）
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field field--wide">
                  <span>依据（rationale）</span>
                  <textarea
                    className="textarea"
                    rows={2}
                    maxLength={4000}
                    placeholder="说明为什么得出该结论"
                    value={rationale}
                    onChange={(event) => setRationale(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="field field--wide">
                  <span>根因分析（可选，rootCauseAnalysis）</span>
                  <textarea
                    className="textarea"
                    rows={2}
                    maxLength={4000}
                    placeholder="如已定位：触发条件与根因"
                    value={rootCause}
                    onChange={(event) => setRootCause(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <div className="field field--wide">
                  <span>引用证据（来自本案证据集）</span>
                  {detail.evidence.length === 0 ? (
                    <p className="muted small">
                      证据集为空；请先挂载证据，或选择「需要更多证据」。
                    </p>
                  ) : (
                    <div className="check-list">
                      {detail.evidence.map((item) => (
                        <label key={item.artifactId} className="check-item">
                          <input
                            type="checkbox"
                            checked={classifyEvidenceIds.includes(item.artifactId)}
                            onChange={() => toggleEvidence(item.artifactId)}
                            disabled={busy}
                          />
                          <span>
                            {item.artifact
                              ? item.artifact.name
                              : `Artifact ${shortId(item.artifactId)}`}
                            {item.artifact ? `（${formatBytes(item.artifact.sizeBytes)}）` : ''}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                <div className="form-actions field--wide">
                  <button className="btn btn--primary" type="submit" disabled={busy}>
                    {busy ? '提交中…' : '提交定性'}
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h3>证据集</h3>
              <span className="muted">{detail.evidence.length} 项</span>
            </div>
            {detail.evidence.length === 0 ? (
              <p className="muted small">
                尚未挂载证据。Agent 提交的证据或人工上传的文件会出现在这里。
              </p>
            ) : (
              <div className="evidence-list">
                {detail.evidence.map((item) => (
                  <article key={item.artifactId} className="evidence-item">
                    <div className="evidence-main">
                      <div className="evidence-title">
                        {item.artifact
                          ? item.artifact.name
                          : `Artifact ${shortId(item.artifactId)}（无权限查看摘要）`}
                      </div>
                      <div className="meta-row">
                        {item.artifact && (
                          <>
                            <span className="tag">{item.artifact.artifactType}</span>
                            <span className="muted small">{item.artifact.contentType}</span>
                            <span className="muted small">
                              {formatBytes(item.artifact.sizeBytes)}
                            </span>
                            <EvidenceStatusPill status={item.artifact.status} />
                          </>
                        )}
                        <span className="muted small">
                          挂载人 {shortId(item.submittedByPrincipalId)}
                        </span>
                        <span className="muted small">{formatDateTime(item.createdAt)}</span>
                      </div>
                      {item.note && <p className="small muted">备注：{item.note}</p>}
                      {item.artifact && (
                        <p className="mono small muted">
                          sha256 {item.artifact.sha256.slice(0, 24)}…
                        </p>
                      )}
                    </div>
                    {item.artifact && item.artifact.status === 'AVAILABLE' && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => void downloadEvidence(item.artifactId)}
                        disabled={busy}
                      >
                        下载
                      </button>
                    )}
                  </article>
                ))}
              </div>
            )}

            <form
              className="form form--grid upload-form"
              onSubmit={(event) => void uploadAndAttach(event)}
            >
              <label className="field field--wide">
                <span>上传证据文件（校验 SHA-256 后挂载）</span>
                <input
                  ref={fileInputRef}
                  className="input input--file"
                  type="file"
                  onChange={(event) => setUploadFile(event.target.files?.[0] ?? null)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>备注（可选）</span>
                <input
                  className="input"
                  value={uploadNote}
                  maxLength={1000}
                  placeholder="证据来源说明"
                  onChange={(event) => setUploadNote(event.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="form-actions field--wide">
                <button
                  className="btn btn--primary btn--sm"
                  type="submit"
                  disabled={busy || !uploadFile}
                >
                  {busy ? '处理中…' : '上传并挂载'}
                </button>
                <span className="muted small">
                  文件先到对象存储，服务端校验大小与摘要后标记可用。
                </span>
              </div>
            </form>

            {attachableArtifacts.length > 0 && (
              <div className="attach-existing">
                <span className="field-label">或挂载项目中已有的可用 Artifact</span>
                <div className="attach-row">
                  <select
                    className="select"
                    value={attachArtifactId}
                    onChange={(event) => setAttachArtifactId(event.target.value)}
                    disabled={busy}
                  >
                    <option value="">选择 Artifact…</option>
                    {attachableArtifacts.map((artifact) => (
                      <option key={artifact.id} value={artifact.id}>
                        {artifact.name}（{formatBytes(artifact.sizeBytes)}）
                      </option>
                    ))}
                  </select>
                  <input
                    className="input"
                    placeholder="备注（可选）"
                    maxLength={1000}
                    value={attachNote}
                    onChange={(event) => setAttachNote(event.target.value)}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void attachExisting()}
                    disabled={busy || !attachArtifactId}
                  >
                    挂载
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>协作消息</h3>
              <div className="inline-controls">
                {conversations.length > 0 && (
                  <select
                    className="select select--compact"
                    value={conversationId}
                    onChange={(event) => setConversationId(event.target.value)}
                    aria-label="选择协作会话"
                  >
                    {conversations.map((conversation) => (
                      <option key={conversation.id} value={conversation.id}>
                        {conversation.title ?? `${conversation.type} ${shortId(conversation.id)}`}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => setMessageTick((tick) => tick + 1)}
                >
                  刷新消息
                </button>
              </div>
            </div>
            {conversations.length === 0 ? (
              <p className="muted small">
                尚无协作会话；运行 <code>pnpm demo:seed</code> 会创建与 Demo Agent 的 GROUP 会话。
              </p>
            ) : (
              <>
                {messages.length === 0 ? (
                  <p className="muted small">该会话暂无消息。</p>
                ) : (
                  <div className="message-list">
                    {messages.map((message) => (
                      <article
                        key={message.id}
                        className={`message-item ${message.schema ? 'message-item--domain' : ''}`}
                      >
                        <div className="message-head">
                          <span className="mono small">{shortId(message.senderPrincipalId)}</span>
                          <span className="tag">
                            {message.schema
                              ? (DEFECT_SCHEMA_LABELS[message.schema] ?? message.schema)
                              : message.intent}
                          </span>
                          <span className="muted small">{formatDateTime(message.createdAt)}</span>
                        </div>
                        <p className="message-body">{messageSummary(message)}</p>
                        {message.artifactRefs.length > 0 && (
                          <div className="chips">
                            {message.artifactRefs.map((id) => (
                              <span key={id} className="chip mono">
                                证据 {shortId(id)}
                              </span>
                            ))}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
                <form
                  className="form form--grid request-form"
                  onSubmit={(event) => void sendEvidenceRequest(event)}
                >
                  <div className="field field--wide">
                    <span>请求 Agent 补充证据（领域消息 evidence.request）</span>
                    <div className="check-list check-list--inline">
                      {REQUESTABLE_EVIDENCE.map((option) => (
                        <label key={option.key} className="check-item">
                          <input
                            type="checkbox"
                            checked={requestedEvidence.includes(option.key)}
                            onChange={() =>
                              setRequestedEvidence((current) =>
                                current.includes(option.key)
                                  ? current.filter((key) => key !== option.key)
                                  : [...current, option.key],
                              )
                            }
                            disabled={busy}
                          />
                          <span>{option.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <label className="field field--wide">
                    <span>请求原因</span>
                    <input
                      className="input"
                      maxLength={2000}
                      placeholder="例如：现有信息不足以复现该问题"
                      value={requestReason}
                      onChange={(event) => setRequestReason(event.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <div className="form-actions field--wide">
                    <button
                      className="btn btn--primary btn--sm"
                      type="submit"
                      disabled={busy || !conversationId}
                    >
                      发送证据请求
                    </button>
                    <span className="muted small">
                      Demo Agent 运行时会自动上传日志并回复 evidence.submitted。
                    </span>
                  </div>
                </form>
              </>
            )}
          </section>
          <PatchPanel
            projectId={project.id}
            defectId={detail.id}
            defectStatus={detail.status}
            workItemId={detail.workItemId}
            onChanged={() => void load(true)}
          />
        </div>

        <aside className="stack">
          <section className="card">
            <div className="card-head">
              <h3>审计时间线</h3>
              <span className="muted">{audit.length} 条</span>
            </div>
            {audit.length === 0 ? (
              <p className="muted small">暂无审计事件。</p>
            ) : (
              <ol className="timeline">
                {audit
                  .slice()
                  .reverse()
                  .map((event) => {
                    const entries = metadataEntries(event.metadata);
                    return (
                      <li
                        key={event.id}
                        className={`timeline-item timeline-item--${event.outcome.toLowerCase()}`}
                      >
                        <span className="timeline-dot" aria-hidden="true" />
                        <div className="timeline-main">
                          <div className="timeline-head">
                            <strong>{humanizeAction(event.action)}</strong>
                            <span className="muted small">{formatDateTime(event.createdAt)}</span>
                          </div>
                          <div className="muted small mono">
                            {event.action}
                            {event.actorPrincipalId ? ` · ${shortId(event.actorPrincipalId)}` : ''}
                          </div>
                          {entries.length > 0 && (
                            <dl className="audit-meta">
                              {entries.map(([key, value]) => (
                                <div key={key} className="audit-meta-row">
                                  <dt>{key}</dt>
                                  <dd>{value}</dd>
                                </div>
                              ))}
                            </dl>
                          )}
                        </div>
                      </li>
                    );
                  })}
              </ol>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
