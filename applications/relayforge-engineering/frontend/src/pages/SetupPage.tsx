import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconPlus, IconRefresh, IconSettings, IconUsers } from '../lib/icons';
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
import { PageHeader } from '../components/PageHeader';
import type {
  Organization,
  OrganizationMember,
  Project,
  ProjectMember,
  Project as ProjectType,
} from '../lib/types';

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

export function SetupPage({
  organization,
  project,
  projects,
  currentPrincipalId,
  onProjectCreated,
}: {
  organization: Organization;
  project: Project | null;
  projects: Project[];
  currentPrincipalId: string;
  onProjectCreated: (created: ProjectType) => void;
}) {
  const { notify } = useToast();
  const orgMembers = useAsyncData<OrganizationMember[]>(`org-members:${organization.id}`, () =>
    api.listOrganizationMembers(organization.id),
  );
  const projectMembers = useAsyncData<ProjectMember[]>(
    `project-members:${project?.id ?? 'none'}`,
    () => api.listProjectMembers(project!.id),
    { enabled: Boolean(project) },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [projectSlug, setProjectSlug] = useState('');
  const [projectName, setProjectName] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [selectedPrincipalId, setSelectedPrincipalId] = useState('');
  const [selectedRole, setSelectedRole] = useState('PROJECT_MEMBER');

  const refreshAll = async () => {
    invalidateQuery(`org-members:${organization.id}`);
    invalidateQuery(`project-members:${project?.id ?? 'none'}`);
    await Promise.all([orgMembers.refresh(), projectMembers.refresh()]);
  };

  const guard = async (task: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await task();
      await refreshAll();
      setInfo(success);
      notify(success);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const slug = projectSlug.trim() || slugify(projectName);
    if (!slug) {
      setError('请填写项目 Slug');
      return;
    }
    const ok = await guard(async () => {
      const created = await api.createProject(organization.id, {
        slug,
        name: projectName.trim(),
        description: projectDescription.trim() || undefined,
      });
      setProjectName('');
      setProjectSlug('');
      setProjectDescription('');
      onProjectCreated(created);
    }, '项目已创建并切换为当前项目');
    if (!ok) return;
  };

  const submitMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = await guard(async () => {
      await api.createHumanMember(organization.id, {
        displayName: memberName.trim(),
        email: memberEmail.trim(),
        password: memberPassword,
      });
      setMemberName('');
      setMemberEmail('');
      setMemberPassword('');
    }, '人类成员已创建');
    if (ok) setSelectedPrincipalId('');
  };

  const addToProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!project || !selectedPrincipalId) return;
    const ok = await guard(
      () =>
        api.addProjectMember(project.id, {
          principalId: selectedPrincipalId,
          roleKey: selectedRole,
        }),
      '成员已加入项目',
    );
    if (ok) setSelectedPrincipalId('');
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Organization & Project"
        title="组织与项目"
        description={`当前组织：${organization.name}（${organization.slug}）· 精细权限请前往「成员与权限」。`}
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
      {info && (
        <div className="notice notice--info" role="status">
          {info}
        </div>
      )}

      <div className="grid grid--2">
        <Card className="card--flush">
          <CardHead
            title="创建项目"
            subtitle="在组织下隔离协作空间"
            icon={<IconSettings size={15} color="var(--accent)" />}
          />
          <form className="card-body form" onSubmit={(e) => void submitProject(e)}>
            <Field label="项目名称" required>
              <Input
                placeholder="例如：RelayForge Core"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                required
              />
            </Field>
            <Field label="Slug" hint="留空时自动生成">
              <Input
                className="mono"
                placeholder="relayforge-core"
                value={projectSlug}
                onChange={(e) => setProjectSlug(e.target.value)}
              />
            </Field>
            <Field label="描述">
              <Textarea
                rows={2}
                value={projectDescription}
                onChange={(e) => setProjectDescription(e.target.value)}
              />
            </Field>
            <div className="form-actions">
              <Button type="submit" variant="primary" disabled={busy}>
                <IconPlus size={14} /> 创建项目
              </Button>
            </div>
          </form>
        </Card>

        <Card className="card--flush">
          <CardHead
            title="创建人类成员"
            subtitle="用于独立审批与人工裁决"
            icon={<IconUsers size={15} color="var(--success)" />}
          />
          <form className="card-body form" onSubmit={(e) => void submitMember(e)}>
            <Field label="显示名" required>
              <Input
                placeholder="例如：Alice"
                value={memberName}
                onChange={(e) => setMemberName(e.target.value)}
                required
              />
            </Field>
            <Field label="邮箱" required>
              <Input
                type="email"
                placeholder="alice@example.com"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                required
              />
            </Field>
            <Field label="初始密码" required>
              <Input
                type="password"
                autoComplete="new-password"
                value={memberPassword}
                onChange={(e) => setMemberPassword(e.target.value)}
                required
              />
            </Field>
            <div className="form-actions">
              <Button type="submit" variant="primary" disabled={busy}>
                <IconPlus size={14} /> 创建成员
              </Button>
            </div>
          </form>
        </Card>
      </div>

      {project && (
        <Card className="card--flush">
          <CardHead
            title={`将成员加入项目 · ${project.name}`}
            subtitle="审批要求请求人与批准人为不同人类成员"
          />
          <form className="card-body form" onSubmit={(e) => void addToProject(e)}>
            <div className="form--grid">
              <Field label="组织主体" required>
                <Select
                  value={selectedPrincipalId}
                  onChange={(e) => setSelectedPrincipalId(e.target.value)}
                  required
                >
                  <option value="">选择主体…</option>
                  {(orgMembers.data ?? []).map((m) => (
                    <option key={m.principalId} value={m.principalId}>
                      {m.principal.displayName} ({m.roleKey})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="项目角色">
                <Select value={selectedRole} onChange={(e) => setSelectedRole(e.target.value)}>
                  <option value="PROJECT_ADMIN">PROJECT_ADMIN</option>
                  <option value="PROJECT_MEMBER">PROJECT_MEMBER</option>
                  <option value="PROJECT_VIEWER">PROJECT_VIEWER</option>
                </Select>
              </Field>
            </div>
            <div className="form-actions">
              <Button type="submit" variant="primary" disabled={busy || !selectedPrincipalId}>
                加入项目
              </Button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid grid--2">
        <Card className="card--flush">
          <CardHead title="组织成员" subtitle={`${orgMembers.data?.length ?? 0} 人`} />
          {orgMembers.loading && !orgMembers.data ? (
            <LoadingBlock rows={3} />
          ) : (orgMembers.data ?? []).length === 0 ? (
            <EmptyState icon={<IconUsers size={20} />} title="暂无组织成员" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>角色</th>
                    <th>加入于</th>
                  </tr>
                </thead>
                <tbody>
                  {(orgMembers.data ?? []).map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="identity">
                          <Avatar
                            name={m.principal.displayName}
                            kind={m.principal.kind}
                            size="sm"
                          />
                          <div>
                            <div className="row-title">{m.principal.displayName}</div>
                            <div className="row-sub mono">
                              {shortId(m.principalId)}
                              {m.principalId === currentPrincipalId ? ' · 你' : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <Badge tone="accent" small>
                          {m.roleKey}
                        </Badge>
                      </td>
                      <td className="u-muted u-nums nowrap">{formatDateTime(m.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="card--flush">
          <CardHead title="项目成员" subtitle={project?.name ?? '未选择项目'} />
          {(projectMembers.data ?? []).length === 0 ? (
            <EmptyState icon={<IconUsers size={20} />} title="暂无项目成员" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>角色</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {(projectMembers.data ?? []).map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="identity">
                          <Avatar
                            name={m.principal.displayName}
                            kind={m.principal.kind}
                            size="sm"
                          />
                          <div>
                            <div className="row-title">{m.principal.displayName}</div>
                            <div className="row-sub mono">{shortId(m.principalId)}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <Badge tone="accent" small>
                          {m.roleKey}
                        </Badge>
                      </td>
                      <td>
                        <Badge tone={m.status === 'ACTIVE' ? 'success' : 'neutral'} small dot>
                          {m.status}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="card-foot u-muted small">当前组织共 {projects.length} 个项目</div>
        </Card>
      </div>
    </div>
  );
}
