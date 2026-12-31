import { useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage, openArtifactDownload, uploadArtifactFile } from '../lib/api';
import { formatBytes, formatDateTime, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconBox, IconDownload, IconRefresh, IconUpload } from '../lib/icons';
import { Badge, Button, Card, EmptyState, LoadingBlock } from '../components/ui/Primitives';
import { Field, Input, SearchInput, Select } from '../components/ui/Forms';
import { Modal } from '../components/ui/Overlays';
import { EvidenceStatusPill } from '../components/StatusPill';
import { PageHeader } from '../components/PageHeader';
import type { Organization, Project } from '../lib/types';

const TYPES = [
  { value: '', label: '全部类型' },
  { value: 'relayforge.engineering.log', label: '应用日志' },
  { value: 'relayforge.engineering.patch', label: '修复补丁' },
  { value: 'relayforge.engineering.test-report', label: '测试报告' },
];

export function ArtifactsPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const { notify } = useToast();
  const artifacts = useAsyncData(`artifacts:${project.id}`, () => api.listArtifacts(project.id), {
    pollMs: 15_000,
  });
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [artifactType, setArtifactType] = useState('relayforge.engineering.log');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (artifacts.data ?? []).filter((item) => {
      if (status && item.status !== status) return false;
      if (type && item.artifactType !== type) return false;
      if (q && !`${item.name} ${item.sha256} ${shortId(item.id)}`.toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [artifacts.data, search, status, type]);

  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) {
      setError('请选择文件');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await uploadArtifactFile(project.id, { file, artifactType });
      invalidateQuery(`artifacts:${project.id}`);
      invalidateQuery(`defect:${project.id}`);
      await artifacts.refresh();
      setUploadOpen(false);
      setFile(null);
      notify('工件已上传并通过 SHA-256 校验');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Immutable Artifacts · S3 + SHA-256"
        title="证据工件"
        description="一次性 staging 上传、服务端摘要校验后不可变提升；正式对象无客户端写权限。"
        actions={
          <>
            <Button onClick={() => void artifacts.refresh()}>
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button variant="primary" onClick={() => setUploadOpen(true)}>
              <IconUpload size={14} /> 上传工件
            </Button>
          </>
        }
      />

      <Card className="card--flush">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <div className="toolbar-left" style={{ flex: 1 }}>
            <SearchInput value={search} onChange={setSearch} placeholder="搜索文件名或 SHA-256…" />
            <Select
              className="select--compact"
              aria-label="按状态筛选"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">全部状态</option>
              <option value="AVAILABLE">可用</option>
              <option value="PENDING_UPLOAD">待上传</option>
              <option value="REJECTED">已拒绝</option>
              <option value="DELETED">已删除</option>
            </Select>
            <Select
              className="select--compact"
              aria-label="按类型筛选"
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="u-muted small u-nums">
            显示 {filtered.length} / {artifacts.data?.length ?? 0} 项
          </div>
        </div>

        {artifacts.loading && !artifacts.data ? (
          <LoadingBlock rows={5} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<IconBox size={20} />}
            title="暂无工件"
            description="上传证据日志、补丁或结构化测试报告。"
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>工件</th>
                  <th>类型</th>
                  <th>状态</th>
                  <th>大小</th>
                  <th>SHA-256</th>
                  <th>上传于</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="row-title u-truncate">{item.name}</div>
                      <div className="row-sub mono">
                        {shortId(item.id)} · v{item.version}
                      </div>
                    </td>
                    <td className="mono u-secondary">{item.artifactType}</td>
                    <td>
                      <EvidenceStatusPill status={item.status} />
                    </td>
                    <td className="u-nums u-secondary">{formatBytes(item.sizeBytes)}</td>
                    <td>
                      <Badge tone="neutral" small className="mono">
                        {shortId(item.sha256, 12)}
                      </Badge>
                    </td>
                    <td className="u-muted u-nums nowrap">{formatDateTime(item.createdAt)}</td>
                    <td>
                      {item.status === 'AVAILABLE' && (
                        <Button
                          size="xs"
                          variant="ghost"
                          icon
                          title="下载"
                          onClick={() => void openArtifactDownload(project.id, item.id)}
                        >
                          <IconDownload size={13} />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {uploadOpen && (
        <Modal
          title="上传工件"
          subtitle="浏览器本地计算 SHA-256 → 预签名 PUT → 服务端 Finalize 不可变提升"
          onClose={() => setUploadOpen(false)}
          footer={
            <>
              <Button onClick={() => setUploadOpen(false)}>取消</Button>
              <Button type="submit" form="upload-artifact-form" variant="primary" disabled={busy}>
                {busy ? (
                  <span className="spinner" />
                ) : (
                  <>
                    <IconUpload size={14} /> 上传并校验
                  </>
                )}
              </Button>
            </>
          }
        >
          <form id="upload-artifact-form" className="form" onSubmit={(e) => void upload(e)}>
            {error && <div className="notice notice--error">{error}</div>}
            <Field label="选择文件" required>
              <Input
                type="file"
                className="input--file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
            <Field label="工件类型">
              <Select value={artifactType} onChange={(e) => setArtifactType(e.target.value)}>
                {TYPES.filter((t) => t.value).map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="u-muted small">
              组织：{organization.name} · 项目：{project.name}
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
