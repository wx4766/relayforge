import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, getSession, onSessionChange, type Session } from './lib/api';
import { parseHash, type Route } from './lib/router';
import type { Organization, Project } from './lib/types';
import { Notice } from './components/Notice';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { DefectDetailPage } from './pages/DefectDetailPage';
import { LoginPage } from './pages/LoginPage';
import { SetupPage } from './pages/SetupPage';
import { WorkspacePage } from './pages/WorkspacePage';

export function App() {
  const [session, setSession] = useState<Session | null>(getSession());
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [orgId, setOrgId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [bootError, setBootError] = useState<string | null>(null);
  const [booting, setBooting] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  useEffect(() => onSessionChange(setSession), []);

  useEffect(() => {
    const onHash = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!session) {
      setOrgs([]);
      setProjects([]);
      setOrgId('');
      setProjectId('');
      setBootError(null);
      return;
    }
    let cancelled = false;
    setBooting(true);
    setBootError(null);
    void (async () => {
      try {
        const list = await api.listOrganizations();
        if (cancelled) return;
        setOrgs(list);
        const saved = localStorage.getItem('rf.console.org');
        const organization = list.find((item) => item.id === saved) ?? list[0];
        setOrgId(organization?.id ?? '');
      } catch (err) {
        if (!cancelled) setBootError(errorMessage(err));
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session]);

  useEffect(() => {
    setPendingCount(null);
    if (!orgId) {
      setProjects([]);
      setProjectId('');
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await api.listProjects(orgId);
        if (cancelled) return;
        setProjects(list);
        const saved = localStorage.getItem('rf.console.project');
        const project = list.find((item) => item.id === saved) ?? list[0];
        setProjectId(project?.id ?? '');
      } catch (err) {
        if (!cancelled) setBootError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const handlePendingCount = useCallback((count: number | null) => {
    setPendingCount(count);
  }, []);

  const handleProjectCreated = useCallback((created: Project) => {
    setProjects((current) => [...current, created]);
    localStorage.setItem('rf.console.project', created.id);
    setProjectId(created.id);
    window.location.hash = '#/setup';
  }, []);

  if (!session) {
    return <LoginPage />;
  }

  const organization = orgs.find((item) => item.id === orgId) ?? null;
  const project = projects.find((item) => item.id === projectId) ?? null;
  const effectiveRoute: Route = route.name === 'login' ? { name: 'workspace' } : route;
  const activeNav =
    effectiveRoute.name === 'approvals'
      ? 'approvals'
      : effectiveRoute.name === 'setup'
        ? 'setup'
        : 'workspace';

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brand-mark" aria-hidden="true">
            RF
          </span>
          <div>
            <h1>RelayForge</h1>
            <p>Governed Human + Agent Collaboration</p>
          </div>
        </a>
        <nav className="nav" aria-label="主导航">
          <a
            href="#/"
            className={`nav-link ${activeNav === 'workspace' ? 'nav-link--active' : ''}`}
          >
            项目工作台
          </a>
          <a
            href="#/approvals"
            className={`nav-link ${activeNav === 'approvals' ? 'nav-link--active' : ''}`}
          >
            人工审批
            {pendingCount !== null && pendingCount > 0 && (
              <span className="nav-badge">{pendingCount}</span>
            )}
          </a>
          <a
            href="#/setup"
            className={`nav-link ${activeNav === 'setup' ? 'nav-link--active' : ''}`}
          >
            组织与成员
          </a>
        </nav>
        <div className="topbar-right">
          {orgs.length > 1 && (
            <select
              className="select select--compact"
              aria-label="切换组织"
              value={orgId}
              onChange={(event) => {
                localStorage.setItem('rf.console.org', event.target.value);
                setOrgId(event.target.value);
              }}
            >
              {orgs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
          {projects.length > 1 && (
            <select
              className="select select--compact"
              aria-label="切换项目"
              value={projectId}
              onChange={(event) => {
                localStorage.setItem('rf.console.project', event.target.value);
                setProjectId(event.target.value);
              }}
            >
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
          <span
            className="user-chip"
            title={session.principal.email ?? session.principal.displayName}
          >
            {session.principal.displayName}
            <span className={`kind-tag kind-tag--${session.principal.kind.toLowerCase()}`}>
              {session.principal.kind === 'HUMAN' ? '人类' : 'Agent'}
            </span>
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void api.logout()}
          >
            退出
          </button>
        </div>
      </header>

      <main className="content">
        {bootError && (
          <Notice tone="error" message={bootError} onDismiss={() => setBootError(null)} />
        )}
        {booting && !organization && <p className="empty">正在加载工作区…</p>}
        {!booting && !organization && !bootError && (
          <section className="card empty-state">
            <h2>还没有可用组织</h2>
            <p className="muted">
              运行 <code>pnpm demo:seed</code> 创建演示组织与项目，或通过 API 创建组织。
            </p>
          </section>
        )}
        {organization && effectiveRoute.name === 'setup' && (
          <SetupPage
            key={organization.id}
            organization={organization}
            project={project}
            projects={projects}
            currentPrincipalId={session.principal.id}
            onProjectCreated={handleProjectCreated}
            onBack={() => {
              window.location.hash = '#/';
            }}
          />
        )}
        {organization && !project && !booting && effectiveRoute.name !== 'setup' && (
          <section className="card empty-state">
            <h2>组织下还没有项目</h2>
            <p className="muted">当前组织「{organization.name}」没有项目。</p>
            <a className="btn btn--primary" href="#/setup">
              去创建项目
            </a>
          </section>
        )}
        {organization && project && effectiveRoute.name === 'workspace' && (
          <WorkspacePage
            key={project.id}
            organization={organization}
            project={project}
            onPendingCount={handlePendingCount}
          />
        )}
        {organization && project && effectiveRoute.name === 'defect' && (
          <DefectDetailPage
            key={`${project.id}:${effectiveRoute.id}`}
            organization={organization}
            project={project}
            defectId={effectiveRoute.id}
          />
        )}
        {organization && project && effectiveRoute.name === 'approvals' && (
          <ApprovalsPage
            key={project.id}
            organization={organization}
            project={project}
            currentPrincipalId={session.principal.id}
            selectedId={effectiveRoute.id}
            onPendingCount={handlePendingCount}
          />
        )}
      </main>

      <footer className="footer">
        RelayForge · ACK Agent Collaboration Kernel · 控制台（D-03）· 所有权限在服务端校验
      </footer>
    </div>
  );
}
