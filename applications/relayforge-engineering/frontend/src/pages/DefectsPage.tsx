import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { usePrincipalDirectory } from '../lib/directory';
import { formatDateTime, shortId } from '../lib/format';
import {
  DEFECT_SEVERITIES,
  DEFECT_SEVERITY_LABELS,
  DEFECT_STATUS_LABELS,
} from '../lib/transitions';
import { useAction, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconArrowRight, IconBug, IconPlus, IconRefresh } from '../lib/icons';
import { navigate } from '../lib/router';
import { Badge, Button, Card, EmptyState, LoadingBlock } from '../components/ui/Primitives';
import { Field, Input, SearchInput, Select, Textarea } from '../components/ui/Forms';
import { Modal } from '../components/ui/Overlays';
import { PageHeader } from '../components/PageHeader';
import { DefectStatusPill, SeverityPill } from '../components/StatusPill';
import type { DefectSeverity, DefectStatus, Organization, Project } from '../lib/types';

const STATUS_FILTERS: (DefectStatus | 'ALL')[] = [
  'ALL',
  'SUSPECTED',
  'EVIDENCE_COLLECTION',
  'INVESTIGATING',
  'NEED_MORE_EVIDENCE',
  'CONFIRMED',
  'NOT_A_DEFECT',
  'DUPLICATE',
];

export function DefectsPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const { notify } = useToast();
  const directory = usePrincipalDirectory(organization.id, project.id);
  const defects = useAsyncData(`defects:${project.id}`, () => api.listDefectCases(project.id), {
    pollMs: 12_000,
  });
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<DefectStatus | 'ALL'>('ALL');
  const [severity, setSeverity] = useState<string>('ALL');
  const [createOpen, setCreateOpen] = useState(() => window.location.hash.includes('create=1'));
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [newSeverity, setNewSeverity] = useState<DefectSeverity>('MEDIUM');

  const create = useAction({
    invalidate: [`defects:${project.id}`, `audit:${organization.id}:${project.id}`],
  });

  useEffect(() => {
    if (window.location.hash.includes('create=1')) {
      setCreateOpen(true);
      window.history.replaceState(null, '', window.location.pathname + '#/defects');
    }
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (defects.data ?? []).filter((item) => {
      if (status !== 'ALL' && item.status !== status) return false;
      if (severity !== 'ALL' && item.severity !== severity) return false;
      if (
        q &&
        !`${item.title} ${item.description ?? ''} ${shortId(item.id)}`.toLowerCase().includes(q)
      )
        return false;
      return true;
    });
  }, [defects.data, search, status, severity]);

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim()) {
      create.setError('请输入缺陷标题');
      return;
    }
    const ok = await create.run(async () => {
      const created = await api.createDefectCase(project.id, {
        title: title.trim(),
        description: description.trim() || undefined,
        severity: newSeverity,
      });
      setTitle('');
      setDescription('');
      setCreateOpen(false);
      navigate({ name: 'defect', id: created.id });
    }, '疑似缺陷已创建');
    if (ok) notify('疑似缺陷已创建，已进入证据协作流程');
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="DefectCase · 证据驱动协作"
        title="缺陷协作"
        description="从疑似问题到证据收集、调查与定性结论的完整留痕。"
        actions={
          <>
            <Button variant="default" onClick={() => void defects.refresh()} title="刷新">
              <IconRefresh size={14} /> 刷新
            </Button>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <IconPlus size={15} /> 新建疑似缺陷
            </Button>
          </>
        }
      />

      <Card className="card--flush">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <div className="toolbar-left" style={{ flex: 1 }}>
            <SearchInput value={search} onChange={setSearch} placeholder="搜索标题、描述或 ID…" />
            <Select
              className="select--compact"
              aria-label="按状态筛选"
              value={status}
              onChange={(event) => setStatus(event.target.value as DefectStatus | 'ALL')}
            >
              {STATUS_FILTERS.map((item) => (
                <option key={item} value={item}>
                  {item === 'ALL' ? '全部状态' : DEFECT_STATUS_LABELS[item]}
                </option>
              ))}
            </Select>
            <Select
              className="select--compact"
              aria-label="按严重度筛选"
              value={severity}
              onChange={(event) => setSeverity(event.target.value)}
            >
              <option value="ALL">全部严重度</option>
              {DEFECT_SEVERITIES.map((item) => (
                <option key={item} value={item}>
                  {DEFECT_SEVERITY_LABELS[item]}
                </option>
              ))}
            </Select>
          </div>
          <div className="u-muted small u-nums">
            显示 {filtered.length} / {defects.data?.length ?? 0} 项
          </div>
        </div>

        {defects.loading && !defects.data ? (
          <LoadingBlock rows={5} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<IconBug size={20} />}
            title="没有符合条件的缺陷"
            description="调整筛选条件，或创建新的疑似缺陷。"
            action={
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                新建疑似缺陷
              </Button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>案例</th>
                  <th>状态</th>
                  <th>严重度</th>
                  <th>定性结论</th>
                  <th>创建者</th>
                  <th>更新于</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td style={{ maxWidth: 380 }}>
                      <a className="row-title u-truncate" href={`#/defects/${item.id}`}>
                        {item.title}
                      </a>
                      <div className="row-sub u-truncate">
                        <span className="mono">{shortId(item.id)}</span>
                        {item.description ? ` · ${item.description}` : ''}
                      </div>
                    </td>
                    <td>
                      <DefectStatusPill status={item.status} />
                    </td>
                    <td>
                      <SeverityPill severity={item.severity} />
                    </td>
                    <td>
                      {item.classification ? (
                        <Badge
                          tone={item.classification.verdict === 'CONFIRMED' ? 'success' : 'neutral'}
                          small
                          dot
                        >
                          {item.classification.verdict}
                        </Badge>
                      ) : (
                        <span className="u-muted">—</span>
                      )}
                    </td>
                    <td>{directory.name(item.createdByPrincipalId)}</td>
                    <td className="u-muted u-nums nowrap">{formatDateTime(item.updatedAt)}</td>
                    <td>
                      <a
                        className="btn btn--ghost btn--sm"
                        href={`#/defects/${item.id}`}
                        aria-label="打开详情"
                      >
                        <IconArrowRight size={14} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {createOpen && (
        <Modal
          title="新建疑似缺陷"
          subtitle="创建后会生成关联 WorkItem，并可邀请 Agent 共同收集证据"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button
                type="submit"
                form="create-defect-form"
                variant="primary"
                disabled={create.busy}
              >
                {create.busy && <span className="spinner" />} 创建并进入详情
              </Button>
            </>
          }
        >
          <form
            id="create-defect-form"
            className="create-card form"
            onSubmit={(event) => void submitCreate(event)}
          >
            {create.error && (
              <div className="notice notice--error" role="alert">
                {create.error}
              </div>
            )}
            <Field label="标题" required>
              <Input
                autoFocus
                placeholder="例如：Checkout fails after upgrade"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Field label="现象描述" hint="复现条件、影响范围或已观察到的日志线索">
              <Textarea
                placeholder="现象、复现条件或已观察到的影响"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            <Field label="严重度">
              <Select
                value={newSeverity}
                onChange={(event) => setNewSeverity(event.target.value as DefectSeverity)}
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
