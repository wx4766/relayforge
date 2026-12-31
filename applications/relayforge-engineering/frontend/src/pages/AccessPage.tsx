import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';
import { invalidateQuery, useAsyncData } from '../lib/query';
import { useToast } from '../lib/toast';
import { IconKey, IconPlus, IconRefresh, IconShield, IconTrash, IconUsers } from '../lib/icons';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHead,
  EmptyState,
  LoadingBlock,
} from '../components/ui/Primitives';
import { Field, Input, Select } from '../components/ui/Forms';
import { PageHeader } from '../components/PageHeader';
import type {
  AclEntry,
  Organization,
  OrganizationMember,
  Principal,
  Project,
  ProjectMember,
  Team,
} from '../lib/types';

type Tab = 'project' | 'organization' | 'teams' | 'acl';

const ACL_PERMISSIONS = [
  'ack.project.read',
  'ack.project.update',
  'ack.team.read',
  'ack.team.manage',
  'ack.artifact.read',
];

export function AccessPage({
  organization,
  project,
}: {
  organization: Organization;
  project: Project;
}) {
  const { notify } = useToast();
  const [tab, setTab] = useState<Tab>('project');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectMembers = useAsyncData<ProjectMember[]>(`project-members:${project.id}`, () =>
    api.listProjectMembers(project.id),
  );
  const orgMembers = useAsyncData<OrganizationMember[]>(`org-members:${organization.id}`, () =>
    api.listOrganizationMembers(organization.id),
  );
  const principals = useAsyncData<Principal[]>(`principals:${organization.id}`, () =>
    api.listOrganizationPrincipals(organization.id),
  );
  const teams = useAsyncData<Team[]>(`teams:${project.id}`, () => api.listTeams(project.id));
  const acl = useAsyncData<AclEntry[]>(`acl:${project.id}`, () => api.listAclEntries(project.id));

  const [memberPrincipal, setMemberPrincipal] = useState('');
  const [memberRole, setMemberRole] = useState('PROJECT_MEMBER');
  const [orgPrincipal, setOrgPrincipal] = useState('');
  const [orgRole, setOrgRole] = useState('ORG_MEMBER');
  const [teamSlug, setTeamSlug] = useState('');
  const [teamName, setTeamName] = useState('');
  const [aclForm, setAclForm] = useState({
    resourceType: 'project',
    resourceId: project.id,
    principalId: '',
    permission: 'ack.artifact.read',
    effect: 'ALLOW',
  });

  const refreshAll = async () => {
    invalidateQuery(`project-members:${project.id}`);
    invalidateQuery(`org-members:${organization.id}`);
    invalidateQuery(`principals:${organization.id}`);
    invalidateQuery(`teams:${project.id}`);
    invalidateQuery(`acl:${project.id}`);
    invalidateQuery(`audit:${organization.id}:${project.id}`);
    await Promise.all([
      projectMembers.refresh(),
      orgMembers.refresh(),
      principals.refresh(),
      teams.refresh(),
      acl.refresh(),
    ]);
  };

  const guard = async (task: () => Promise<unknown>, success: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await task();
      await refreshAll();
      notify(success);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addProjectMember = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!memberPrincipal) return;
    void guard(
      () => api.addProjectMember(project.id, { principalId: memberPrincipal, roleKey: memberRole }),
      '项目成员已添加',
    ).then((ok) => ok && setMemberPrincipal(''));
  };

  const addOrgMember = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!orgPrincipal) return;
    void guard(
      () =>
        api.addOrganizationMember(organization.id, { principalId: orgPrincipal, roleKey: orgRole }),
      '组织成员已添加',
    ).then((ok) => ok && setOrgPrincipal(''));
  };

  const createTeam = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void guard(
      () => api.createTeam(project.id, { slug: teamSlug.trim(), name: teamName.trim() }),
      '团队已创建',
    ).then((ok) => ok && (setTeamSlug(''), setTeamName('')));
  };

  const upsertAcl = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void guard(
      () =>
        api.upsertAclEntry(project.id, {
          ...aclForm,
          resourceId: aclForm.resourceType === 'project' ? project.id : aclForm.resourceId,
        }),
      'ACL 条目已保存',
    );
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="RBAC · ACL · Team"
        title="成员与权限"
        description="组织与项目双层角色、资源级显式 ACL 与团队范围，全部在服务端校验。"
        actions={
          <Button onClick={() => void refreshAll()}>
            <IconRefresh size={14} /> 刷新
          </Button>
        }
      />

      <div className="tabs" role="tablist">
        {(
          [
            {
              id: 'project',
              label: `项目成员 (${projectMembers.data?.length ?? 0})`,
              icon: <IconUsers size={13} />,
            },
            {
              id: 'organization',
              label: `组织成员 (${orgMembers.data?.length ?? 0})`,
              icon: <IconShield size={13} />,
            },
            {
              id: 'teams',
              label: `团队 (${teams.data?.length ?? 0})`,
              icon: <IconUsers size={13} />,
            },
            {
              id: 'acl',
              label: `资源 ACL (${acl.data?.length ?? 0})`,
              icon: <IconKey size={13} />,
            },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`tab ${tab === item.id ? 'tab--active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.icon} {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="notice notice--error" role="alert">
          {error}
        </div>
      )}

      {tab === 'project' && (
        <div className="grid grid--main-aside">
          <Card className="card--flush">
            <CardHead title="项目成员" subtitle={project.name} />
            {projectMembers.loading && !projectMembers.data ? (
              <LoadingBlock rows={4} />
            ) : (projectMembers.data ?? []).length === 0 ? (
              <EmptyState icon={<IconUsers size={20} />} title="暂无项目成员" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>主体</th>
                      <th>角色</th>
                      <th>状态</th>
                      <th>加入于</th>
                      <th />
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
                          <Badge tone={m.status === 'ACTIVE' ? 'success' : 'neutral'} dot small>
                            {m.status}
                          </Badge>
                        </td>
                        <td className="u-muted u-nums nowrap">{formatDateTime(m.createdAt)}</td>
                        <td>
                          <Button
                            size="xs"
                            variant="ghost"
                            icon
                            disabled={busy}
                            title="移除成员"
                            onClick={() =>
                              void guard(
                                () => api.removeProjectMember(project.id, m.principalId),
                                '项目成员已移除',
                              )
                            }
                          >
                            <IconTrash size={12} />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card className="card--pad">
            <div className="section-label">添加项目成员</div>
            <form className="form" onSubmit={addProjectMember}>
              <Field label="主体" required>
                <Select
                  value={memberPrincipal}
                  onChange={(e) => setMemberPrincipal(e.target.value)}
                  required
                >
                  <option value="">选择组织主体…</option>
                  {(principals.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} ({p.kind})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="项目角色">
                <Select value={memberRole} onChange={(e) => setMemberRole(e.target.value)}>
                  <option value="PROJECT_ADMIN">PROJECT_ADMIN</option>
                  <option value="PROJECT_MEMBER">PROJECT_MEMBER</option>
                  <option value="PROJECT_VIEWER">PROJECT_VIEWER</option>
                </Select>
              </Field>
              <Button type="submit" variant="primary" disabled={busy || !memberPrincipal}>
                <IconPlus size={13} /> 添加
              </Button>
            </form>
          </Card>
        </div>
      )}

      {tab === 'organization' && (
        <div className="grid grid--main-aside">
          <Card className="card--flush">
            <CardHead title="组织成员" subtitle={organization.name} />
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>主体</th>
                    <th>角色</th>
                    <th>状态</th>
                    <th>加入于</th>
                    <th />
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
                        <Badge tone={m.status === 'ACTIVE' ? 'success' : 'neutral'} dot small>
                          {m.status}
                        </Badge>
                      </td>
                      <td className="u-muted u-nums nowrap">{formatDateTime(m.createdAt)}</td>
                      <td>
                        <Button
                          size="xs"
                          variant="ghost"
                          icon
                          disabled={busy}
                          title="移除组织成员"
                          onClick={() =>
                            void guard(
                              () => api.removeOrganizationMember(organization.id, m.principalId),
                              '组织成员已移除',
                            )
                          }
                        >
                          <IconTrash size={12} />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card className="card--pad">
            <div className="section-label">添加组织成员</div>
            <form className="form" onSubmit={addOrgMember}>
              <Field label="主体" required>
                <Select
                  value={orgPrincipal}
                  onChange={(e) => setOrgPrincipal(e.target.value)}
                  required
                >
                  <option value="">选择主体…</option>
                  {(principals.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} ({p.kind})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="组织角色">
                <Select value={orgRole} onChange={(e) => setOrgRole(e.target.value)}>
                  <option value="ORG_ADMIN">ORG_ADMIN</option>
                  <option value="ORG_MEMBER">ORG_MEMBER</option>
                </Select>
              </Field>
              <Button type="submit" variant="primary" disabled={busy || !orgPrincipal}>
                <IconPlus size={13} /> 添加
              </Button>
            </form>
          </Card>
        </div>
      )}

      {tab === 'teams' && (
        <div className="grid grid--main-aside">
          <Card className="card--flush">
            <CardHead title="项目团队" subtitle="用于公告受众与最小必要参与者范围" />
            {(teams.data ?? []).length === 0 ? (
              <EmptyState icon={<IconUsers size={20} />} title="暂无团队" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>团队</th>
                      <th>Slug</th>
                      <th>状态</th>
                      <th>创建于</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(teams.data ?? []).map((team) => (
                      <tr key={team.id}>
                        <td className="row-title">{team.name}</td>
                        <td className="mono u-secondary">#{team.slug}</td>
                        <td>
                          <Badge tone={team.status === 'ACTIVE' ? 'success' : 'neutral'} dot small>
                            {team.status}
                          </Badge>
                        </td>
                        <td className="u-muted u-nums nowrap">{formatDateTime(team.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card className="card--pad">
            <div className="section-label">创建团队</div>
            <form className="form" onSubmit={createTeam}>
              <Field label="名称" required>
                <Input value={teamName} onChange={(e) => setTeamName(e.target.value)} required />
              </Field>
              <Field label="Slug" required hint="小写字母、数字与短横线">
                <Input
                  className="mono"
                  value={teamSlug}
                  onChange={(e) => setTeamSlug(e.target.value)}
                  required
                />
              </Field>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !teamName.trim() || !teamSlug.trim()}
              >
                <IconPlus size={13} /> 创建
              </Button>
            </form>
          </Card>
        </div>
      )}

      {tab === 'acl' && (
        <div className="grid grid--main-aside">
          <Card className="card--flush">
            <CardHead title="资源级 ACL" subtitle="ALLOW / DENY 显式条目" />
            {(acl.data ?? []).length === 0 ? (
              <EmptyState icon={<IconKey size={20} />} title="暂无 ACL 条目" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>资源</th>
                      <th>主体</th>
                      <th>权限</th>
                      <th>效果</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {(acl.data ?? []).map((entry) => (
                      <tr key={entry.id}>
                        <td className="mono u-secondary">
                          {entry.resourceType}:{shortId(entry.resourceId)}
                        </td>
                        <td className="mono">{shortId(entry.principalId)}</td>
                        <td className="mono">{entry.permissionKey}</td>
                        <td>
                          <Badge tone={entry.effect === 'ALLOW' ? 'success' : 'danger'} small>
                            {entry.effect}
                          </Badge>
                        </td>
                        <td>
                          <Button
                            size="xs"
                            variant="ghost"
                            icon
                            disabled={busy}
                            title="删除 ACL"
                            onClick={() =>
                              void guard(
                                () => api.deleteAclEntry(project.id, entry.id),
                                'ACL 条目已删除',
                              )
                            }
                          >
                            <IconTrash size={12} />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card className="card--pad">
            <div className="section-label">新增 / 更新 ACL</div>
            <form className="form" onSubmit={upsertAcl}>
              <Field label="资源类型">
                <Select
                  value={aclForm.resourceType}
                  onChange={(e) =>
                    setAclForm({
                      ...aclForm,
                      resourceType: e.target.value,
                      resourceId: e.target.value === 'project' ? project.id : '',
                    })
                  }
                >
                  <option value="project">project</option>
                  <option value="team">team</option>
                  <option value="artifact">artifact</option>
                </Select>
              </Field>
              <Field label="资源 ID" required>
                <Input
                  className="mono"
                  value={aclForm.resourceId}
                  onChange={(e) => setAclForm({ ...aclForm, resourceId: e.target.value })}
                  placeholder={aclForm.resourceType === 'project' ? project.id : 'UUID'}
                />
              </Field>
              <Field label="主体" required>
                <Select
                  value={aclForm.principalId}
                  onChange={(e) => setAclForm({ ...aclForm, principalId: e.target.value })}
                  required
                >
                  <option value="">选择主体…</option>
                  {(principals.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} ({p.kind})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="权限">
                <Select
                  value={aclForm.permission}
                  onChange={(e) => setAclForm({ ...aclForm, permission: e.target.value })}
                >
                  {ACL_PERMISSIONS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="效果">
                <Select
                  value={aclForm.effect}
                  onChange={(e) => setAclForm({ ...aclForm, effect: e.target.value })}
                >
                  <option value="ALLOW">ALLOW</option>
                  <option value="DENY">DENY</option>
                </Select>
              </Field>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !aclForm.principalId || !aclForm.resourceId}
              >
                保存 ACL
              </Button>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}
