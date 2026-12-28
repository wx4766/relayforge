import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { Organization, OrganizationMember, Project, ProjectMember } from '../lib/types';
import { Notice } from '../components/Notice';

interface SetupPageProps {
  organization: Organization;
  project: Project | null;
  projects: Project[];
  currentPrincipalId: string;
  onProjectCreated: (project: Project) => void;
  onBack: () => void;
}

const PROJECT_ROLES = ['PROJECT_ADMIN', 'PROJECT_MEMBER', 'PROJECT_VIEWER'] as const;

export function SetupPage({
  organization,
  project,
  projects,
  currentPrincipalId,
  onProjectCreated,
  onBack,
}: SetupPageProps) {
  const [orgMembers, setOrgMembers] = useState<OrganizationMember[]>([]);
  const [projectMembers, setProjectMembers] = useState<ProjectMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [projectSlug, setProjectSlug] = useState('');
  const [projectName, setProjectName] = useState('');
  const [projectDescription, setProjectDescription] = useState('');

  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');

  const [selectedPrincipalId, setSelectedPrincipalId] = useState('');
  const [selectedRole, setSelectedRole] = useState<string>('PROJECT_MEMBER');

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const orgList = await api.listOrganizationMembers(organization.id);
        setOrgMembers(orgList);
        if (project) {
          const projectList = await api.listProjectMembers(project.id);
          setProjectMembers(projectList);
        } else {
          setProjectMembers([]);
        }
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [organization.id, project],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const candidates = useMemo(() => {
    const memberIds = new Set(
      projectMembers.filter((member) => member.status === 'ACTIVE').map((m) => m.principalId),
    );
    return orgMembers.filter(
      (member) =>
        member.status === 'ACTIVE' &&
        member.principal.status !== 'DISABLED' &&
        !memberIds.has(member.principalId),
    );
  }, [orgMembers, projectMembers]);

  const createProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setInfo(null);
    if (!projectName.trim() || !projectSlug.trim()) {
      setError('请填写项目名称与 slug');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createProject(organization.id, {
        slug: projectSlug.trim(),
        name: projectName.trim(),
        ...(projectDescription.trim() ? { description: projectDescription.trim() } : {}),
      });
      setProjectSlug('');
      setProjectName('');
      setProjectDescription('');
      setInfo(`项目「${created.name}」已创建并切换为当前项目`);
      onProjectCreated(created);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setInfo(null);
    if (!memberName.trim() || !memberEmail.trim() || !memberPassword) {
      setError('请填写成员姓名、邮箱与初始密码');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createHumanMember(organization.id, {
        displayName: memberName.trim(),
        email: memberEmail.trim(),
        password: memberPassword,
      });
      setInfo(
        `人类成员「${created.principal.displayName}」已创建；请把邮箱和密码交给 TA 登录（职责分离审批需要另一位人类）。`,
      );
      setMemberName('');
      setMemberEmail('');
      setMemberPassword('');
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const addToProject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!project) return;
    setError(null);
    setInfo(null);
    if (!selectedPrincipalId) {
      setError('请选择要加入项目的人类成员');
      return;
    }
    setBusy(true);
    try {
      await api.addProjectMember(project.id, {
        principalId: selectedPrincipalId,
        roleKey: selectedRole,
      });
      setInfo('成员已加入当前项目');
      setSelectedPrincipalId('');
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="eyebrow">组织与成员 · {organization.name}</p>
          <h2>项目与协作成员</h2>
          <p className="muted">
            当前登录：<strong>{currentPrincipalId.slice(0, 8)}</strong>。新成员创建后使用邮箱 +
            密码登录；合并审批等高风险动作必须由另一位人类完成。
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn--ghost" onClick={onBack}>
            返回工作台
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void load()}
            disabled={busy}
          >
            刷新
          </button>
        </div>
      </div>

      {error && <Notice tone="error" message={error} onDismiss={() => setError(null)} />}
      {info && <Notice tone="info" message={info} onDismiss={() => setInfo(null)} />}

      <div className="detail-grid">
        <div className="stack">
          <section className="card">
            <div className="card-head">
              <h3>新建项目</h3>
              <span className="muted small">当前组织：{organization.name}</span>
            </div>
            <form className="form form--grid" onSubmit={(event) => void createProject(event)}>
              <label className="field">
                <span>项目名称</span>
                <input
                  className="input"
                  value={projectName}
                  maxLength={120}
                  placeholder="例如：Checkout Service"
                  onChange={(event) => setProjectName(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>Slug（小写字母、数字、连字符）</span>
                <input
                  className="input mono"
                  value={projectSlug}
                  maxLength={63}
                  placeholder="checkout-service"
                  onChange={(event) => setProjectSlug(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field field--wide">
                <span>描述（可选）</span>
                <input
                  className="input"
                  value={projectDescription}
                  maxLength={1000}
                  onChange={(event) => setProjectDescription(event.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="form-actions field--wide">
                <button type="submit" className="btn btn--primary" disabled={busy}>
                  {busy ? '处理中…' : '创建项目'}
                </button>
              </div>
            </form>
          </section>

          <section className="card">
            <div className="card-head">
              <h3>邀请人类成员</h3>
              <span className="muted small">仅管理员（ORG_ADMIN / 人类）可创建主体</span>
            </div>
            <form className="form form--grid" onSubmit={(event) => void createMember(event)}>
              <label className="field">
                <span>姓名</span>
                <input
                  className="input"
                  value={memberName}
                  maxLength={100}
                  placeholder="例如：评审人 李工"
                  onChange={(event) => setMemberName(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>邮箱</span>
                <input
                  className="input"
                  type="email"
                  value={memberEmail}
                  maxLength={254}
                  placeholder="reviewer@example.com"
                  onChange={(event) => setMemberEmail(event.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>初始密码（至少 12 位，含大小写/数字/符号）</span>
                <input
                  className="input"
                  type="password"
                  value={memberPassword}
                  maxLength={128}
                  autoComplete="new-password"
                  onChange={(event) => setMemberPassword(event.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="form-actions field--wide">
                <button type="submit" className="btn btn--primary" disabled={busy}>
                  {busy ? '处理中…' : '创建成员'}
                </button>
              </div>
            </form>
          </section>

          <section className="card">
            <div className="card-head">
              <h3>项目成员</h3>
              <span className="muted small">
                {project ? `项目：${project.name} · ${projectMembers.length} 人` : '请先创建项目'}
              </span>
            </div>
            {!project ? (
              <p className="muted small">当前组织还没有项目，请先在上方创建项目。</p>
            ) : (
              <>
                <form className="form form--grid" onSubmit={(event) => void addToProject(event)}>
                  <label className="field field--wide">
                    <span>从组织成员中选择（排除已加入）</span>
                    <select
                      className="select"
                      value={selectedPrincipalId}
                      onChange={(event) => setSelectedPrincipalId(event.target.value)}
                      disabled={busy || candidates.length === 0}
                    >
                      <option value="">
                        {candidates.length === 0 ? '没有可加入的组织成员' : '请选择成员…'}
                      </option>
                      {candidates.map((member) => (
                        <option key={member.principalId} value={member.principalId}>
                          {member.principal.displayName}
                          {member.principal.email ? ` · ${member.principal.email}` : ''}（
                          {member.principal.kind === 'HUMAN' ? '人类' : 'Agent'}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>项目角色</span>
                    <select
                      className="select"
                      value={selectedRole}
                      onChange={(event) => setSelectedRole(event.target.value)}
                      disabled={busy}
                    >
                      {PROJECT_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="form-actions field--wide">
                    <button
                      type="submit"
                      className="btn btn--primary"
                      disabled={busy || !selectedPrincipalId}
                    >
                      加入项目
                    </button>
                  </div>
                </form>
                {projectMembers.length === 0 ? (
                  <p className="empty">项目还没有成员。</p>
                ) : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>成员</th>
                          <th>类型</th>
                          <th>项目角色</th>
                          <th>状态</th>
                          <th>加入时间</th>
                        </tr>
                      </thead>
                      <tbody>
                        {projectMembers.map((member) => (
                          <tr key={member.id}>
                            <td>
                              <strong>{member.principal.displayName}</strong>
                              <div className="row-sub mono">
                                {member.principal.email ?? member.principalId}
                              </div>
                            </td>
                            <td>{member.principal.kind === 'HUMAN' ? '人类' : 'Agent'}</td>
                            <td className="mono">{member.roleKey}</td>
                            <td>{member.status}</td>
                            <td>{formatDateTime(member.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        <aside className="stack">
          <section className="card">
            <div className="card-head">
              <h3>组织成员</h3>
              <span className="muted">{orgMembers.length} 人</span>
            </div>
            {loading ? (
              <p className="empty">正在加载…</p>
            ) : orgMembers.length === 0 ? (
              <p className="muted small">暂无成员。</p>
            ) : (
              <ul className="decision-list">
                {orgMembers.map((member) => (
                  <li key={member.id} className="decision-item">
                    <div className="decision-item-top">
                      <strong>{member.principal.displayName}</strong>
                      <span className="kind-tag">
                        {member.principal.kind === 'HUMAN' ? '人类' : 'Agent'}
                      </span>
                    </div>
                    <div className="muted small mono">
                      {member.principal.email ?? member.principalId} · {member.roleKey}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <div className="card-head">
              <h3>组织项目</h3>
              <span className="muted">{projects.length} 个</span>
            </div>
            {projects.length === 0 ? (
              <p className="muted small">还没有项目。</p>
            ) : (
              <ul className="decision-list">
                {projects.map((item) => (
                  <li key={item.id} className="decision-item">
                    <div className="decision-item-top">
                      <strong>{item.name}</strong>
                      {item.id === project?.id && <span className="kind-tag">当前</span>}
                    </div>
                    <div className="muted small mono">{item.slug}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
