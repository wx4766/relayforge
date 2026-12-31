import { useCallback, useState, type FormEvent } from 'react';
import { api, errorMessage, openArtifactDownload, uploadArtifactFile } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import {
  IconDownload,
  IconGitBranch,
  IconGitMerge,
  IconPlus,
  IconRefresh,
  IconShield,
} from '../lib/icons';
import { Badge, Button, Card, CardHead, EmptyState, StatusDot } from './ui/Primitives';
import { Field, Input, Select, Textarea } from './ui/Forms';
import { DecisionStatusPill } from './StatusPill';
import type {
  DefectStatus,
  Organization,
  PatchProposalDetail,
  PatchProposalView,
  PatchStatus,
  Project,
  VerificationStatus,
} from '../lib/types';

const PATCH_STATUS_LABELS: Record<PatchStatus, string> = {
  PROPOSED: '提案中',
  MERGED: '已合入',
  MERGED_UNAUTHORIZED: '未授权合入',
  SUPERSEDED: '已替代',
  WITHDRAWN: '已撤回',
};

const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  PENDING: '进行中',
  PASSED: '通过',
  FAILED: '失败',
  ERROR: '异常',
  CANCELLED: '已取消',
};

function defaultRepo(): string {
  return localStorage.getItem('rf.console.repo') ?? '';
}

export function PatchPanel({
  organization,
  project,
  defectId,
  defectStatus,
  workItemId,
  currentPrincipalId,
}: {
  organization: Organization;
  project: Project;
  defectId: string;
  defectStatus: DefectStatus;
  workItemId: string | null;
  currentPrincipalId: string;
}) {
  const { notify } = useToast();
  const projectId = project.id;
  const patches = useAsyncData(`patches:${projectId}:${defectId}`, () =>
    api.listPatchProposals(projectId, { defectCaseId: defectId }),
  );
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [patchFile, setPatchFile] = useState<File | null>(null);
  const [repository, setRepository] = useState(defaultRepo);
  const [prNumber, setPrNumber] = useState('');
  const [targetBranch, setTargetBranch] = useState('main');
  const [baseCommit, setBaseCommit] = useState('');
  const [headSha, setHeadSha] = useState('');
  const [summary, setSummary] = useState('');
  const [riskNotes, setRiskNotes] = useState('');

  const [verificationId, setVerificationId] = useState('');
  const [verifyStatus, setVerifyStatus] = useState<'PASSED' | 'FAILED' | 'ERROR'>('PASSED');
  const [verifyFile, setVerifyFile] = useState<File | null>(null);
  const [verifySummary, setVerifySummary] = useState('');
  const [verifyEnvNote, setVerifyEnvNote] = useState('');

  const activeId =
    selectedId && (patches.data ?? []).some((p) => p.id === selectedId)
      ? selectedId
      : (patches.data?.[0]?.id ?? '');
  const detail = useAsyncData(
    `patch-detail:${projectId}:${activeId}`,
    () => api.getPatchProposal(projectId, activeId),
    { enabled: Boolean(activeId), pollMs: 10_000, staleMs: 6_000 },
  );

  const refreshAll = useCallback(
    async (message?: string) => {
      invalidateQuery(`patches:${projectId}:${defectId}`);
      invalidateQuery(`patch-detail:${projectId}`);
      invalidateQuery(`decisions:${projectId}`);
      invalidateQuery(`audit:${organization.id}:${projectId}`);
      await patches.refresh();
      if (message) {
        setInfo(message);
        notify(message);
      }
    },
    [defectId, organization.id, patches, projectId, notify],
  );

  const guard = async (task: () => Promise<void>, success?: string) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await task();
      await refreshAll(success);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createPatch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void guard(async () => {
      if (!patchFile) throw new Error('请选择补丁文件（.patch / .diff）');
      if (!repository.trim() || !baseCommit.trim() || !headSha.trim() || !summary.trim())
        throw new Error('请填写仓库、基线/目标提交、分支与摘要');
      localStorage.setItem('rf.console.repo', repository.trim());
      const artifact = await uploadArtifactFile(projectId, {
        file: patchFile,
        artifactType: 'relayforge.engineering.patch',
        workItemId,
      });
      const created = await api.createPatchProposal(projectId, {
        defectCaseId: defectId,
        patchArtifactId: artifact.id,
        repository: repository.trim(),
        ...(prNumber.trim() ? { pullRequestNumber: Number(prNumber) } : {}),
        targetBranch: targetBranch.trim(),
        baseCommit: baseCommit.trim(),
        headSha: headSha.trim(),
        summary: summary.trim(),
        ...(riskNotes.trim() ? { riskNotes: riskNotes.trim() } : {}),
      });
      setPatchFile(null);
      setPrNumber('');
      setBaseCommit('');
      setHeadSha('');
      setSummary('');
      setRiskNotes('');
      setShowForm(false);
      setSelectedId(created.id);
    }, '补丁提案已创建；下一步由独立验证者执行验证');
  };

  const startVerification = (patchId: string) =>
    void guard(async () => {
      const run = await api.createPatchVerification(projectId, patchId, '控制台发起的独立回归验证');
      setVerificationId(run.id);
      setVerifyStatus('PASSED');
      setVerifySummary('');
      setVerifyEnvNote('');
      setVerifyFile(null);
    }, '验证运行已创建（PENDING）；请上传结构化测试报告并记录结果');

  const completeVerification = (event: FormEvent<HTMLFormElement>, patch: PatchProposalView) => {
    event.preventDefault();
    void guard(async () => {
      if (!verificationId) throw new Error('请先点击「开始独立验证」创建验证运行');
      if (verifyStatus !== 'ERROR' && !verifyFile)
        throw new Error('PASSED/FAILED 必须上传结构化测试报告 JSON Artifact');
      if (!verifySummary.trim()) throw new Error('请填写验证摘要');
      let reportArtifactId: string | undefined;
      if (verifyFile) {
        const artifact = await uploadArtifactFile(projectId, {
          file: verifyFile,
          artifactType: 'relayforge.engineering.test-report',
          contentType: 'application/json',
          name: 'test-report.json',
          workItemId,
        });
        reportArtifactId = artifact.id;
      }
      await api.completePatchVerification(projectId, patch.id, verificationId, {
        status: verifyStatus,
        ...(reportArtifactId ? { reportArtifactId } : {}),
        summary: verifySummary.trim(),
        ...(verifyEnvNote.trim() ? { environment: { note: verifyEnvNote.trim() } } : {}),
      });
      setVerificationId('');
      setVerifyFile(null);
      setVerifySummary('');
      setVerifyEnvNote('');
    }, '验证结果已记录（报告已通过服务端校验）');
  };

  const requestMerge = (patchId: string) =>
    void guard(async () => {
      const auth = await api.createMergeAuthorization(projectId, patchId, {
        reason: '控制台申请合并授权',
      });
      const message = `合并授权已创建（${shortId(auth.decision.id)}）；请到人工审批中心由另一位人类批准`;
      setInfo(message);
      notify(message);
    });

  const syncMerge = (patchId: string, decisionId: string) =>
    void guard(async () => {
      const result = await api.syncMergeAuthorization(projectId, patchId, decisionId);
      setInfo(`${result.message}（${result.github.detail}）`);
    });

  const download = (artifactId: string) =>
    void guard(async () => {
      await openArtifactDownload(projectId, artifactId);
    });

  const downloadReportTemplate = (patch: PatchProposalView) => {
    const template = {
      schema: 'relayforge.engineering.test-report',
      schemaVersion: '1.1',
      patchHeadSha: patch.headSha,
      verificationRunId: verificationId,
      suite: 'regression',
      status: 'passed',
      tests: { total: 1, passed: 1, failed: 0, skipped: 0 },
      environment: { os: 'linux', runtime: 'node-22' },
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `test-report-${shortId(verificationId, 8)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (defectStatus !== 'CONFIRMED' && (patches.data ?? []).length === 0) return null;

  const active: PatchProposalDetail | undefined = detail.data;
  const isAuthor = Boolean(active && active.authorPrincipalId === currentPrincipalId);

  return (
    <Card className="card--flush">
      <CardHead
        title="修复补丁与合入授权"
        subtitle="独立验证 · 快照哈希绑定 · 人类批准 · GitHub 状态门禁"
        icon={<IconGitMerge size={16} color="var(--accent)" />}
        actions={
          <>
            <span className="u-muted small u-nums">{patches.data?.length ?? 0} 个提案</span>
            <Button
              size="sm"
              variant="ghost"
              icon
              onClick={() => void patches.refresh()}
              disabled={busy}
              aria-label="刷新补丁"
            >
              <IconRefresh size={14} />
            </Button>
            {defectStatus === 'CONFIRMED' && (
              <Button
                size="sm"
                variant="primary"
                onClick={() => setShowForm((v) => !v)}
                disabled={busy}
              >
                <IconPlus size={13} /> {showForm ? '收起' : '提交补丁提案'}
              </Button>
            )}
          </>
        }
      />

      <div className="card-body stack">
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

        {showForm && (
          <form className="form form--grid" onSubmit={createPatch}>
            <Field label="补丁文件（.patch / .diff）" required wide>
              <Input
                type="file"
                className="input--file"
                onChange={(e) => setPatchFile(e.target.files?.[0] ?? null)}
                disabled={busy}
              />
            </Field>
            <Field label="仓库（owner/name）" required>
              <Input
                className="mono"
                placeholder="owner/repo"
                value={repository}
                onChange={(e) => setRepository(e.target.value)}
                disabled={busy}
              />
            </Field>
            <Field label="PR 编号（可选）">
              <Input
                inputMode="numeric"
                placeholder="7"
                value={prNumber}
                onChange={(e) => setPrNumber(e.target.value.replace(/[^0-9]/g, ''))}
                disabled={busy}
              />
            </Field>
            <Field label="目标分支">
              <Input
                className="mono"
                value={targetBranch}
                onChange={(e) => setTargetBranch(e.target.value)}
                disabled={busy}
              />
            </Field>
            <Field label="基线提交 baseCommit" required>
              <Input
                className="mono"
                placeholder="40 位 SHA"
                value={baseCommit}
                onChange={(e) => setBaseCommit(e.target.value.trim())}
                disabled={busy}
              />
            </Field>
            <Field label="目标提交 headSha（与 PR 当前 head 一致）" required wide>
              <Input
                className="mono"
                placeholder="40 位 SHA"
                value={headSha}
                onChange={(e) => setHeadSha(e.target.value.trim())}
                disabled={busy}
              />
            </Field>
            <Field label="摘要" required wide>
              <Input
                maxLength={2000}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                disabled={busy}
              />
            </Field>
            <Field label="风险与影响说明（可选）" wide>
              <Textarea
                rows={2}
                maxLength={2000}
                value={riskNotes}
                onChange={(e) => setRiskNotes(e.target.value)}
                disabled={busy}
              />
            </Field>
            <div className="form-actions field--wide">
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? <span className="spinner" /> : null} 上传补丁并创建提案
              </Button>
            </div>
          </form>
        )}

        {(patches.data ?? []).length === 0 ? (
          <EmptyState
            icon={<IconGitBranch size={20} />}
            title="还没有补丁提案"
            description="缺陷定性为已确认后，可提交补丁并进入独立验证流程。"
          />
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            {(patches.data ?? []).map((patch) => {
              const isActive = active?.id === patch.id;
              return (
                <div key={patch.id} className="card" style={{ background: 'var(--surface-2)' }}>
                  <div className="card-body" style={{ padding: 16 }}>
                    <div className="u-row-between" style={{ alignItems: 'flex-start' }}>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => setSelectedId(patch.id)}
                        style={{ textAlign: 'left' }}
                      >
                        {patch.summary}
                      </button>
                      <Badge
                        tone={
                          patch.status === 'MERGED'
                            ? 'success'
                            : patch.status === 'MERGED_UNAUTHORIZED'
                              ? 'danger'
                              : 'info'
                        }
                        dot
                      >
                        {PATCH_STATUS_LABELS[patch.status]}
                      </Badge>
                    </div>
                    <div className="u-muted small mono" style={{ marginTop: 6 }}>
                      {patch.repository}
                      {patch.pullRequestNumber ? ` #${patch.pullRequestNumber}` : ''} →{' '}
                      {patch.targetBranch}
                      {' · '}head {shortId(patch.headSha, 12)} · 作者{' '}
                      {shortId(patch.authorPrincipalId)}
                    </div>
                    {patch.riskNotes && (
                      <div className="u-secondary small" style={{ marginTop: 6 }}>
                        风险：{patch.riskNotes}
                      </div>
                    )}
                    <div className="u-row" style={{ marginTop: 12 }}>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void download(patch.patchArtifactId)}
                      >
                        <IconDownload size={12} /> 下载补丁 Artifact
                      </Button>
                      {patch.mergedAt && (
                        <span className="u-muted small">
                          合入于 {formatDateTime(patch.mergedAt)}
                        </span>
                      )}
                    </div>

                    {isActive && active && (
                      <div
                        className="stack"
                        style={{
                          marginTop: 16,
                          paddingTop: 16,
                          borderTop: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div className="section-label">验证记录</div>
                        {active.verifications.length === 0 ? (
                          <div className="u-muted small">尚无验证运行。</div>
                        ) : (
                          <div className="timeline">
                            {active.verifications.map((run) => (
                              <div key={run.id} className="timeline-item">
                                <span
                                  className={`timeline-marker ${run.status === 'PASSED' ? 'timeline-marker--success' : run.status === 'FAILED' || run.status === 'ERROR' ? 'timeline-marker--danger' : 'timeline-marker--accent'}`}
                                >
                                  <IconShield size={11} />
                                </span>
                                <div className="timeline-content">
                                  <div className="u-row-between">
                                    <strong className="small">
                                      {VERIFICATION_LABELS[run.status] ?? run.status}
                                    </strong>
                                    <span className="u-muted small u-nums">
                                      {formatDateTime(run.completedAt ?? run.startedAt)}
                                    </span>
                                  </div>
                                  <div className="u-muted small mono">
                                    验证者 {shortId(run.verifierPrincipalId)} · head{' '}
                                    {shortId(run.headSha ?? null, 12)}
                                  </div>
                                  {run.summary && (
                                    <div className="small u-secondary" style={{ marginTop: 4 }}>
                                      {run.summary}
                                    </div>
                                  )}
                                  {run.reportArtifactId && (
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      style={{ marginTop: 6 }}
                                      onClick={() => void download(run.reportArtifactId as string)}
                                    >
                                      <IconDownload size={12} /> 下载验证报告
                                    </Button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {patch.status === 'PROPOSED' && (
                          <div>
                            {isAuthor ? (
                              <div className="notice notice--info">
                                职责分离：补丁作者不能验证自己的提案，请由另一位人类成员打开此缺陷执行独立验证。
                              </div>
                            ) : !verificationId ? (
                              <Button
                                size="sm"
                                variant="soft"
                                onClick={() => startVerification(patch.id)}
                                disabled={busy}
                              >
                                开始独立验证
                              </Button>
                            ) : (
                              <form
                                className="form form--grid"
                                onSubmit={(e) => completeVerification(e, patch)}
                              >
                                <div className="field--wide section-label">提交验证结果</div>
                                <Field label="验证结果">
                                  <Select
                                    value={verifyStatus}
                                    onChange={(e) =>
                                      setVerifyStatus(
                                        e.target.value as 'PASSED' | 'FAILED' | 'ERROR',
                                      )
                                    }
                                    disabled={busy}
                                  >
                                    <option value="PASSED">PASSED</option>
                                    <option value="FAILED">FAILED</option>
                                    <option value="ERROR">ERROR（无报告）</option>
                                  </Select>
                                </Field>
                                <Field
                                  label="测试报告 JSON（PASSED/FAILED 必填）"
                                  hint="必须符合 relayforge.engineering.test-report v1.1（含 os/runtime 与测试计数）"
                                >
                                  <Input
                                    type="file"
                                    className="input--file"
                                    accept="application/json,.json"
                                    onChange={(e) => setVerifyFile(e.target.files?.[0] ?? null)}
                                    disabled={busy}
                                  />
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    style={{ marginTop: 6 }}
                                    disabled={busy}
                                    onClick={() => downloadReportTemplate(patch)}
                                  >
                                    下载合规模板 JSON
                                  </Button>
                                </Field>
                                <Field label="验证摘要" wide>
                                  <Input
                                    placeholder="例如：独立回归测试全部通过"
                                    value={verifySummary}
                                    onChange={(e) => setVerifySummary(e.target.value)}
                                    disabled={busy}
                                  />
                                </Field>
                                <Field label="环境补充说明（可选）" wide>
                                  <Input
                                    value={verifyEnvNote}
                                    onChange={(e) => setVerifyEnvNote(e.target.value)}
                                    disabled={busy}
                                  />
                                </Field>
                                <div className="form-actions field--wide">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setVerificationId('')}
                                    disabled={busy}
                                  >
                                    取消
                                  </Button>
                                  <Button size="sm" type="submit" variant="primary" disabled={busy}>
                                    提交验证结果
                                  </Button>
                                </div>
                              </form>
                            )}
                          </div>
                        )}

                        <div className="section-label" style={{ marginTop: 4 }}>
                          合并授权
                        </div>
                        {active.mergeAuthorizations.length === 0 ? (
                          <div className="u-row">
                            <span className="u-muted small">尚未申请合并授权。</span>
                            {patch.status === 'PROPOSED' && (
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={() => requestMerge(patch.id)}
                                disabled={busy}
                              >
                                申请合并授权
                              </Button>
                            )}
                          </div>
                        ) : (
                          <div className="stack" style={{ gap: 8 }}>
                            {active.mergeAuthorizations.map((decision) => {
                              const payload = (decision.payload ?? {}) as {
                                snapshotHash?: string;
                                snapshot?: { headSha?: string };
                              };
                              return (
                                <div
                                  key={decision.id}
                                  className="decision-item"
                                  style={{ cursor: 'default' }}
                                >
                                  <div className="u-row-between">
                                    <a className="btn-link" href={`#/approvals/${decision.id}`}>
                                      {decision.title ?? decision.action}
                                    </a>
                                    <DecisionStatusPill status={decision.status} />
                                  </div>
                                  <div className="u-muted small mono">
                                    决策 {shortId(decision.id)} · 快照{' '}
                                    {shortId(payload.snapshotHash ?? null, 16)} · head{' '}
                                    {shortId(payload.snapshot?.headSha ?? null, 12)}
                                  </div>
                                  <div className="u-row">
                                    {decision.status === 'PENDING' && (
                                      <a
                                        className="btn btn--primary btn--sm"
                                        href={`#/approvals/${decision.id}`}
                                      >
                                        去审批
                                      </a>
                                    )}
                                    {['APPROVED', 'REJECTED', 'EXPIRED'].includes(
                                      decision.status,
                                    ) && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => syncMerge(patch.id, decision.id)}
                                        disabled={busy}
                                      >
                                        <StatusDot tone="ok" /> 同步 GitHub 门禁状态
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                            {patch.status === 'PROPOSED' &&
                              active.mergeAuthorizations.length > 0 &&
                              !active.mergeAuthorizations.some(
                                (item) => item.status === 'PENDING',
                              ) && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => requestMerge(patch.id)}
                                  disabled={busy}
                                >
                                  再次申请合并授权
                                </Button>
                              )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}
