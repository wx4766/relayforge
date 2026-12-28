import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage, openArtifactDownload, uploadArtifactFile } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import type {
  PatchProposalDetail,
  PatchProposalView,
  PatchStatus,
  VerificationRun,
} from '../lib/types';
import { Notice } from '../components/Notice';

interface PatchPanelProps {
  projectId: string;
  defectId: string;
  defectStatus: string;
  workItemId: string | null;
  onChanged: () => void;
}

const PATCH_STATUS_LABELS: Record<PatchStatus, string> = {
  PROPOSED: '待合入',
  MERGED: '已合入',
  MERGED_UNAUTHORIZED: '未授权合并',
  SUPERSEDED: '已被替代',
  WITHDRAWN: '已撤回',
};

const VERIFICATION_LABELS: Record<string, string> = {
  PENDING: '待验证',
  PASSED: '通过',
  FAILED: '失败',
  ERROR: '执行错误',
  CANCELLED: '已取消',
};

function defaultRepo(): string {
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem('rf.console.repo') ?? '';
}

export function PatchPanel({
  projectId,
  defectId,
  defectStatus,
  workItemId,
  onChanged,
}: PatchPanelProps) {
  const [patches, setPatches] = useState<PatchProposalView[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<PatchProposalDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [showPatchForm, setShowPatchForm] = useState(false);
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

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const list = await api.listPatchProposals(projectId, { defectCaseId: defectId });
        setPatches(list);
        setSelectedId((previous) => {
          if (previous && list.some((item) => item.id === previous)) return previous;
          return list[list.length - 1]?.id ?? '';
        });
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [projectId, defectId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getPatchProposal(projectId, selectedId)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, selectedId]);

  const refreshAll = async (message?: string) => {
    await load(true);
    if (selectedId) {
      try {
        setDetail(await api.getPatchProposal(projectId, selectedId));
      } catch {
        // list refresh reports the error state
      }
    }
    onChanged();
    if (message) setInfo(message);
  };

  const createPatch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setInfo(null);
    if (!patchFile) {
      setError('请选择补丁文件（.patch / .diff）');
      return;
    }
    if (!repository.trim() || !baseCommit.trim() || !headSha.trim() || !summary.trim()) {
      setError('请填写仓库、基线/目标提交、分支与摘要');
      return;
    }
    setBusy(true);
    try {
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
      setShowPatchForm(false);
      setSelectedId(created.id);
      await refreshAll('补丁提案已创建；下一步由独立验证者执行验证');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startVerification = async (patchId: string) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const run = await api.createPatchVerification(projectId, patchId, '控制台发起的独立回归验证');
      setVerificationId(run.id);
      setVerifyStatus('PASSED');
      setVerifySummary('');
      setVerifyEnvNote('');
      setVerifyFile(null);
      setInfo('验证运行已创建（PENDING）；请上传结构化测试报告并记录结果');
      await load(true);
      setDetail(await api.getPatchProposal(projectId, patchId));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const completeVerification = async (
    event: FormEvent<HTMLFormElement>,
    patch: PatchProposalView,
  ) => {
    event.preventDefault();
    setError(null);
    setInfo(null);
    if (!verificationId) {
      setError('请先点击「开始验证」创建验证运行');
      return;
    }
    if (verifyStatus !== 'ERROR' && !verifyFile) {
      setError('PASSED/FAILED 必须上传结构化测试报告 JSON Artifact');
      return;
    }
    if (!verifySummary.trim()) {
      setError('请填写验证摘要');
      return;
    }
    setBusy(true);
    try {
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
      await refreshAll('验证结果已记录（报告已通过服务端校验）');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const requestMerge = async (patchId: string) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const authorization = await api.createMergeAuthorization(projectId, patchId, {
        reason: '控制台申请合并授权',
      });
      await refreshAll(
        `合并授权已创建（${shortId(authorization.decision.id)}）；请到人工审批中心由另一位人类批准`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const syncMerge = async (patchId: string, decisionId: string) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const result = await api.syncMergeAuthorization(projectId, patchId, decisionId);
      await refreshAll(result.message);
      if (result.github.status === 'success') {
        setInfo(`${result.message}（${result.github.detail}）`);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const download = async (artifactId: string) => {
    setError(null);
    try {
      await openArtifactDownload(projectId, artifactId);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (defectStatus !== 'CONFIRMED' && patches.length === 0) {
    return null;
  }

  return (
    <section className="card">
      <div className="card-head">
        <h3>修复补丁与合入授权</h3>
        <div className="head-actions">
          <span className="muted small">{patches.length} 个补丁提案</span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void load(true)}
            disabled={busy}
          >
            刷新
          </button>
          {defectStatus === 'CONFIRMED' && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setShowPatchForm((value) => !value)}
              disabled={busy}
            >
              {showPatchForm ? '收起' : '＋ 提交补丁提案'}
            </button>
          )}
        </div>
      </div>
      <p className="muted small">
        补丁只能挂到已定性为 <code>CONFIRMED</code> 的缺陷；验证者不能是补丁作者，PASSED/FAILED
        必须附带服务端校验的结构化测试报告；人类批准后仅对精确的 head SHA 发布 GitHub 状态检查。
      </p>
      {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}
      {info && <Notice tone="info" message={info} onDismiss={() => setInfo(null)} />}

      {showPatchForm && (
        <form className="form form--grid" onSubmit={(event) => void createPatch(event)}>
          <label className="field field--wide">
            <span>补丁文件（.patch / .diff）</span>
            <input
              className="input"
              type="file"
              onChange={(event) => setPatchFile(event.target.files?.[0] ?? null)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>仓库（owner/name）</span>
            <input
              className="input mono"
              value={repository}
              placeholder="wx4766/relayforge-dogfood"
              onChange={(event) => setRepository(event.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>PR 编号（可选）</span>
            <input
              className="input"
              inputMode="numeric"
              value={prNumber}
              placeholder="7"
              onChange={(event) => setPrNumber(event.target.value.replace(/[^0-9]/g, ''))}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>目标分支</span>
            <input
              className="input mono"
              value={targetBranch}
              onChange={(event) => setTargetBranch(event.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>基线提交 baseCommit</span>
            <input
              className="input mono"
              value={baseCommit}
              placeholder="40 位 SHA"
              onChange={(event) => setBaseCommit(event.target.value.trim())}
              disabled={busy}
            />
          </label>
          <label className="field field--wide">
            <span>目标提交 headSha（必须与 PR 当前 head 一致）</span>
            <input
              className="input mono"
              value={headSha}
              placeholder="40 位 SHA"
              onChange={(event) => setHeadSha(event.target.value.trim())}
              disabled={busy}
            />
          </label>
          <label className="field field--wide">
            <span>摘要</span>
            <input
              className="input"
              value={summary}
              maxLength={2000}
              onChange={(event) => setSummary(event.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field field--wide">
            <span>风险与影响说明（可选）</span>
            <textarea
              className="textarea"
              rows={2}
              value={riskNotes}
              maxLength={2000}
              onChange={(event) => setRiskNotes(event.target.value)}
              disabled={busy}
            />
          </label>
          <div className="form-actions field--wide">
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy ? '上传并提交中…' : '上传补丁并创建提案'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="empty">正在加载补丁…</p>
      ) : patches.length === 0 ? (
        <p className="muted small">还没有补丁提案。</p>
      ) : (
        <ul className="stack">
          {patches.map((patch) => {
            const active = detail && detail.id === patch.id ? detail : null;
            return (
              <li key={patch.id} className="patch-card">
                <div className="decision-item-top">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setSelectedId(patch.id)}
                  >
                    <strong>{patch.summary}</strong>
                  </button>
                  <span className={`pill pill--${patch.status.toLowerCase()}`}>
                    {PATCH_STATUS_LABELS[patch.status]}
                  </span>
                </div>
                <div className="muted small mono">
                  {patch.repository}
                  {patch.pullRequestNumber ? ` #${patch.pullRequestNumber}` : ''} →{' '}
                  {patch.targetBranch} · head {patch.headSha.slice(0, 12)} · 作者{' '}
                  {shortId(patch.authorPrincipalId)}
                </div>
                {patch.riskNotes && <p className="muted small">风险：{patch.riskNotes}</p>}
                <div className="meta-row">
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void download(patch.patchArtifactId)}
                  >
                    下载补丁 Artifact
                  </button>
                  {patch.supersedesPatchId && (
                    <span className="muted small">替代补丁 {shortId(patch.supersedesPatchId)}</span>
                  )}
                  {patch.mergedAt && (
                    <span className="muted small">合入于 {formatDateTime(patch.mergedAt)}</span>
                  )}
                </div>

                {active && (
                  <div className="patch-detail">
                    <h4>验证记录</h4>
                    {active.verifications.length === 0 ? (
                      <p className="muted small">尚无验证运行。</p>
                    ) : (
                      <ul className="timeline">
                        {active.verifications.map((run: VerificationRun) => (
                          <li key={run.id} className="timeline-item">
                            <span className="timeline-dot" aria-hidden="true" />
                            <div className="timeline-main">
                              <div className="timeline-head">
                                <strong>{VERIFICATION_LABELS[run.status] ?? run.status}</strong>
                                <span className="muted small">
                                  {formatDateTime(run.completedAt ?? run.startedAt)}
                                </span>
                              </div>
                              <div className="muted small mono">
                                验证者 {shortId(run.verifierPrincipalId)} · head{' '}
                                {(run.headSha ?? '—').slice(0, 12)}
                              </div>
                              {run.summary && <p className="small">{run.summary}</p>}
                              {run.reportArtifactId && (
                                <button
                                  type="button"
                                  className="btn btn--ghost btn--sm"
                                  onClick={() => void download(run.reportArtifactId as string)}
                                >
                                  下载验证报告
                                </button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}

                    {patch.status === 'PROPOSED' && (
                      <div className="patch-actions">
                        {!verificationId ? (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => void startVerification(patch.id)}
                            disabled={busy}
                          >
                            开始独立验证
                          </button>
                        ) : (
                          <form
                            className="form form--grid"
                            onSubmit={(event) => void completeVerification(event, patch)}
                          >
                            <label className="field">
                              <span>验证结果</span>
                              <select
                                className="select"
                                value={verifyStatus}
                                onChange={(event) =>
                                  setVerifyStatus(
                                    event.target.value as 'PASSED' | 'FAILED' | 'ERROR',
                                  )
                                }
                                disabled={busy}
                              >
                                <option value="PASSED">PASSED</option>
                                <option value="FAILED">FAILED</option>
                                <option value="ERROR">ERROR（无报告）</option>
                              </select>
                            </label>
                            <label className="field">
                              <span>测试报告 JSON（PASSED/FAILED 必填）</span>
                              <input
                                className="input"
                                type="file"
                                accept="application/json,.json"
                                onChange={(event) => setVerifyFile(event.target.files?.[0] ?? null)}
                                disabled={busy}
                              />
                            </label>
                            <label className="field field--wide">
                              <span>验证摘要</span>
                              <input
                                className="input"
                                value={verifySummary}
                                onChange={(event) => setVerifySummary(event.target.value)}
                                disabled={busy}
                              />
                            </label>
                            <label className="field field--wide">
                              <span>环境补充说明（可选）</span>
                              <input
                                className="input"
                                value={verifyEnvNote}
                                onChange={(event) => setVerifyEnvNote(event.target.value)}
                                disabled={busy}
                              />
                            </label>
                            <div className="form-actions field--wide">
                              <button
                                type="submit"
                                className="btn btn--primary btn--sm"
                                disabled={busy}
                              >
                                提交验证结果
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost btn--sm"
                                onClick={() => setVerificationId('')}
                                disabled={busy}
                              >
                                取消
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}

                    <h4>合并授权</h4>
                    {active.mergeAuthorizations.length === 0 ? (
                      <div className="meta-row">
                        <span className="muted small">尚未申请合并授权。</span>
                        {patch.status === 'PROPOSED' && (
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={() => void requestMerge(patch.id)}
                            disabled={busy}
                          >
                            申请合并授权
                          </button>
                        )}
                      </div>
                    ) : (
                      <ul className="decision-list">
                        {active.mergeAuthorizations.map((decision) => {
                          const payload = (decision.payload ?? {}) as {
                            snapshotHash?: string;
                            snapshot?: { headSha?: string };
                          };
                          return (
                            <li key={decision.id} className="decision-item">
                              <div className="decision-item-top">
                                <a href={`#/approvals/${decision.id}`}>
                                  <strong>{decision.title ?? decision.action}</strong>
                                </a>
                                <span className={`pill pill--${decision.status.toLowerCase()}`}>
                                  {decision.status}
                                </span>
                              </div>
                              <div className="muted small mono">
                                决策 {shortId(decision.id)} · 快照{' '}
                                {(payload.snapshotHash ?? '—').slice(0, 16)} · head{' '}
                                {(payload.snapshot?.headSha ?? '—').slice(0, 12)}
                              </div>
                              {decision.status === 'PENDING' && (
                                <a
                                  className="btn btn--primary btn--sm"
                                  href={`#/approvals/${decision.id}`}
                                >
                                  去审批
                                </a>
                              )}
                              {(decision.status === 'APPROVED' ||
                                decision.status === 'REJECTED' ||
                                decision.status === 'EXPIRED') && (
                                <button
                                  type="button"
                                  className="btn btn--ghost btn--sm"
                                  onClick={() => void syncMerge(patch.id, decision.id)}
                                  disabled={busy}
                                >
                                  同步 GitHub 门禁状态
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {patch.status === 'PROPOSED' &&
                      active.mergeAuthorizations.length > 0 &&
                      !active.mergeAuthorizations.some((item) => item.status === 'PENDING') && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => void requestMerge(patch.id)}
                          disabled={busy}
                        >
                          再次申请合并授权
                        </button>
                      )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
