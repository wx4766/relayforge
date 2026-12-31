import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api, getSession, onSessionChange, type Session } from './lib/api';
import { parseHash, type Route } from './lib/router';
import { useAsyncData } from './lib/query';
import { ToastProvider } from './lib/toast';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppShell } from './components/AppShell';
import { LoginPage } from './pages/LoginPage';
import { Button, Card, Skeleton } from './components/ui/Primitives';

const OverviewPage = lazy(() =>
  import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage })),
);
const DefectsPage = lazy(() =>
  import('./pages/DefectsPage').then((m) => ({ default: m.DefectsPage })),
);
const DefectDetailPage = lazy(() =>
  import('./pages/DefectDetailPage').then((m) => ({ default: m.DefectDetailPage })),
);
const ApprovalsPage = lazy(() =>
  import('./pages/ApprovalsPage').then((m) => ({ default: m.ApprovalsPage })),
);
const WorkItemsPage = lazy(() =>
  import('./pages/WorkItemsPage').then((m) => ({ default: m.WorkItemsPage })),
);
const ConversationsPage = lazy(() =>
  import('./pages/ConversationsPage').then((m) => ({ default: m.ConversationsPage })),
);
const AnnouncementsPage = lazy(() =>
  import('./pages/AnnouncementsPage').then((m) => ({ default: m.AnnouncementsPage })),
);
const AgentsPage = lazy(() =>
  import('./pages/AgentsPage').then((m) => ({ default: m.AgentsPage })),
);
const AccessPage = lazy(() =>
  import('./pages/AccessPage').then((m) => ({ default: m.AccessPage })),
);
const AuditPage = lazy(() => import('./pages/AuditPage').then((m) => ({ default: m.AuditPage })));
const ArtifactsPage = lazy(() =>
  import('./pages/ArtifactsPage').then((m) => ({ default: m.ArtifactsPage })),
);
const HealthPage = lazy(() =>
  import('./pages/HealthPage').then((m) => ({ default: m.HealthPage })),
);
const SetupPage = lazy(() => import('./pages/SetupPage').then((m) => ({ default: m.SetupPage })));

function PageFallback() {
  return (
    <Card className="card--pad">
      <div className="stack">
        <Skeleton height={24} width="30%" />
        <Skeleton height={14} width="65%" />
        <Skeleton height={120} />
      </div>
    </Card>
  );
}

function Console() {
  const [session, setSession] = useState<Session | null>(() => getSession());
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => onSessionChange(setSession), []);

  useEffect(() => {
    const onHash = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const orgsQuery = useAsyncData('orgs', () => api.listOrganizations(), {
    enabled: Boolean(session),
  });
  const orgs = orgsQuery.data ?? [];
  const [orgId, setOrgId] = useState('');

  useEffect(() => {
    if (!orgs.length) {
      setOrgId('');
      return;
    }
    const saved = localStorage.getItem('rf.console.org');
    setOrgId((current) =>
      orgs.some((item) => item.id === current)
        ? current
        : (orgs.find((item) => item.id === saved) ?? orgs[0]).id,
    );
  }, [orgs]);

  const projectsQuery = useAsyncData(`projects:${orgId}`, () => api.listProjects(orgId), {
    enabled: Boolean(orgId),
  });
  const projects = projectsQuery.data ?? [];
  const [projectId, setProjectId] = useState('');

  useEffect(() => {
    if (!projects.length) {
      setProjectId('');
      return;
    }
    const saved = localStorage.getItem('rf.console.project');
    setProjectId((current) =>
      projects.some((item) => item.id === current)
        ? current
        : (projects.find((item) => item.id === saved) ?? projects[0]).id,
    );
  }, [projects]);

  const pendingQuery = useAsyncData(
    `pending:${projectId}`,
    () => api.listDecisions(projectId, { status: 'PENDING' }),
    { enabled: Boolean(projectId), pollMs: 12_000, staleMs: 8_000 },
  );

  const handleOrgChange = useCallback((id: string) => {
    localStorage.setItem('rf.console.org', id);
    setProjectId('');
    setOrgId(id);
  }, []);

  const handleProjectChange = useCallback((id: string) => {
    localStorage.setItem('rf.console.project', id);
    setProjectId(id);
  }, []);

  const handleLogout = useCallback(() => {
    void api.logout();
  }, []);

  if (!session) return <LoginPage />;

  const organization = orgs.find((item) => item.id === orgId) ?? null;
  const project = projects.find((item) => item.id === projectId) ?? null;
  const effectiveRoute: Route = route.name === 'login' ? { name: 'workspace' } : route;
  const common: {
    organization: NonNullable<typeof organization>;
    project: NonNullable<typeof project>;
  } = {
    organization: organization!,
    project: project!,
  };

  let body;
  if (orgsQuery.error) {
    body = (
      <Card className="empty-workspace">
        <h2>无法加载组织</h2>
        <p className="u-muted">{orgsQuery.error}</p>
        <Button variant="primary" onClick={() => void orgsQuery.refresh()}>
          重试
        </Button>
      </Card>
    );
  } else if (!organization && !orgsQuery.loading) {
    body = (
      <Card className="empty-workspace">
        <h2>还没有可用组织</h2>
        <p className="u-muted">
          运行 <code>pnpm demo:seed</code> 创建演示组织与项目，或通过 API 创建组织。
        </p>
      </Card>
    );
  } else if (organization && effectiveRoute.name === 'setup') {
    body = (
      <SetupPage
        key={organization.id}
        organization={organization}
        project={project}
        projects={projects}
        currentPrincipalId={session.principal.id}
        onProjectCreated={(created) => {
          setProjectId(created.id);
          localStorage.setItem('rf.console.project', created.id);
          window.location.hash = '#/';
        }}
      />
    );
  } else if (organization && !project && !projectsQuery.loading) {
    body = (
      <Card className="empty-workspace">
        <h2>组织下还没有项目</h2>
        <p className="u-muted">当前组织「{organization.name}」没有项目。</p>
        <a className="btn btn--primary" href="#/setup">
          去创建项目
        </a>
      </Card>
    );
  } else if (organization && project) {
    switch (effectiveRoute.name) {
      case 'defects':
        body = <DefectsPage key={project.id} {...common} />;
        break;
      case 'defect':
        body = (
          <DefectDetailPage
            key={`${project.id}:${effectiveRoute.id}`}
            {...common}
            currentPrincipalId={session.principal.id}
            defectId={effectiveRoute.id}
          />
        );
        break;
      case 'approvals':
        body = (
          <ApprovalsPage
            key={project.id}
            {...common}
            currentPrincipalId={session.principal.id}
            selectedId={effectiveRoute.id}
          />
        );
        break;
      case 'work-items':
        body = <WorkItemsPage key={project.id} {...common} selectedId={effectiveRoute.id} />;
        break;
      case 'conversations':
        body = <ConversationsPage key={project.id} {...common} selectedId={effectiveRoute.id} />;
        break;
      case 'announcements':
        body = <AnnouncementsPage key={project.id} {...common} />;
        break;
      case 'agents':
        body = <AgentsPage key={project.id} {...common} />;
        break;
      case 'access':
        body = <AccessPage key={project.id} {...common} />;
        break;
      case 'audit':
        body = <AuditPage {...common} />;
        break;
      case 'artifacts':
        body = <ArtifactsPage key={project.id} {...common} />;
        break;
      case 'health':
        body = <HealthPage />;
        break;
      default:
        body = <OverviewPage key={project.id} {...common} />;
    }
  } else {
    body = <PageFallback />;
  }

  return (
    <AppShell
      session={session}
      route={effectiveRoute}
      orgs={orgs}
      projects={projects}
      orgId={orgId}
      projectId={projectId}
      pendingCount={pendingQuery.data?.length ?? null}
      onOrgChange={handleOrgChange}
      onProjectChange={handleProjectChange}
      onLogout={handleLogout}
    >
      <ErrorBoundary>
        <Suspense fallback={<PageFallback />}>{body}</Suspense>
      </ErrorBoundary>
    </AppShell>
  );
}

export function App() {
  return (
    <ToastProvider>
      <Console />
    </ToastProvider>
  );
}
