import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Session } from '../lib/api';
import {
  IconActivity,
  IconApproval,
  IconAudit,
  IconBot,
  IconBox,
  IconBug,
  IconDashboard,
  IconLayers,
  IconLogOut,
  IconMegaphone,
  IconMenu,
  IconMessage,
  IconMoon,
  IconSearch,
  IconSettings,
  IconSun,
  IconUsers,
  IconX,
} from '../lib/icons';
import { navigate, type Route, type RouteName } from '../lib/router';
import { useAsyncData } from '../lib/query';
import type { DependencyHealth } from '../lib/types';
import { getTheme, toggleTheme, type Theme } from '../lib/theme';
import { Avatar, StatusDot } from './ui/Primitives';
import { CommandPalette, type CommandItem } from './CommandPalette';

interface NavItem {
  name: RouteName;
  label: string;
  icon: ReactNode;
  hash: string;
  badge?: 'pending' | 'defects';
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: '工作区',
    items: [
      { name: 'workspace', label: '项目总览', icon: <IconDashboard size={16} />, hash: '#/' },
      { name: 'defects', label: '缺陷协作', icon: <IconBug size={16} />, hash: '#/defects' },
      { name: 'work-items', label: '工作项', icon: <IconLayers size={16} />, hash: '#/work-items' },
      {
        name: 'approvals',
        label: '人工审批',
        icon: <IconApproval size={16} />,
        hash: '#/approvals',
        badge: 'pending',
      },
    ],
  },
  {
    title: '协作',
    items: [
      {
        name: 'conversations',
        label: '协作会话',
        icon: <IconMessage size={16} />,
        hash: '#/conversations',
      },
      {
        name: 'announcements',
        label: '公告栏',
        icon: <IconMegaphone size={16} />,
        hash: '#/announcements',
      },
      { name: 'artifacts', label: '证据工件', icon: <IconBox size={16} />, hash: '#/artifacts' },
    ],
  },
  {
    title: '治理',
    items: [
      { name: 'agents', label: 'Agent 管理', icon: <IconBot size={16} />, hash: '#/agents' },
      { name: 'access', label: '成员与权限', icon: <IconUsers size={16} />, hash: '#/access' },
      { name: 'audit', label: '审计日志', icon: <IconAudit size={16} />, hash: '#/audit' },
      { name: 'setup', label: '组织与项目', icon: <IconSettings size={16} />, hash: '#/setup' },
    ],
  },
  {
    title: '系统',
    items: [
      { name: 'health', label: '运行健康', icon: <IconActivity size={16} />, hash: '#/health' },
    ],
  },
];

const ROUTE_LABELS: Record<RouteName, string> = {
  workspace: '项目总览',
  defects: '缺陷协作',
  defect: '缺陷详情',
  approvals: '人工审批',
  'work-items': '工作项',
  conversations: '协作会话',
  announcements: '公告栏',
  artifacts: '证据工件',
  agents: 'Agent 管理',
  access: '成员与权限',
  audit: '审计日志',
  health: '运行健康',
  setup: '组织与项目',
  login: '登录',
};

function activeRouteName(route: Route): RouteName {
  return route.name === 'defect' ? 'defects' : route.name;
}

export interface AppShellProps {
  session: Session;
  route: Route;
  orgs: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  orgId: string;
  projectId: string;
  pendingCount: number | null;
  onOrgChange: (id: string) => void;
  onProjectChange: (id: string) => void;
  onLogout: () => void;
  children: ReactNode;
}

export function AppShell({
  session,
  route,
  orgs,
  projects,
  orgId,
  projectId,
  pendingCount,
  onOrgChange,
  onProjectChange,
  onLogout,
  children,
}: AppShellProps) {
  const [theme, setTheme] = useState<Theme>(() => getTheme());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const activeName = activeRouteName(route);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const health = useAsyncData<DependencyHealth | null>(
    'shell:health',
    () => api.getDependencyHealth().catch(() => null),
    { pollMs: 30_000, staleMs: 20_000 },
  );

  const deps = health.data?.dependencies;
  const degraded = deps ? Object.values(deps).some((dep) => dep.status === 'error') : false;

  const commands = useMemo<CommandItem[]>(() => {
    const pageItems: CommandItem[] = NAV_GROUPS.flatMap((group) =>
      group.items.map((item) => ({
        id: `nav:${item.name}`,
        title: item.label,
        subtitle: group.title,
        group: '页面导航',
        icon: item.icon,
        onSelect: () => navigate({ name: item.name } as Route),
      })),
    );
    return pageItems;
  }, []);

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <div className="sidebar-scrim" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
      )}
      <aside className={`sidebar ${sidebarOpen ? 'sidebar--open' : ''}`}>
        <div className="sidebar-brand">
          <span className="brand-mark">RF</span>
          <div>
            <h1>RelayForge</h1>
            <p>ACK · Engineering Pack</p>
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--icon btn--sm sidebar-close-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="关闭菜单"
          >
            <IconX size={15} />
          </button>
        </div>

        <div className="sidebar-context">
          <div className="context-label">组织</div>
          <select
            className="select select--compact"
            style={{ width: '100%', maxWidth: 'none' }}
            aria-label="切换组织"
            value={orgId}
            onChange={(event) => onOrgChange(event.target.value)}
          >
            {orgs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <div className="context-label" style={{ marginTop: 4 }}>
            项目
          </div>
          <select
            className="select select--compact"
            style={{ width: '100%', maxWidth: 'none' }}
            aria-label="切换项目"
            value={projectId}
            onChange={(event) => onProjectChange(event.target.value)}
          >
            {projects.length === 0 && <option value="">暂无项目</option>}
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.title}>
              <div className="nav-group-title">{group.title}</div>
              {group.items.map((item) => (
                <a
                  key={item.name}
                  href={item.hash}
                  className={`nav-link ${activeName === item.name ? 'nav-link--active' : ''}`}
                  onClick={() => setSidebarOpen(false)}
                >
                  {item.icon}
                  <span className="u-truncate">{item.label}</span>
                  {item.badge === 'pending' && pendingCount !== null && pendingCount > 0 && (
                    <span className="nav-badge">{pendingCount}</span>
                  )}
                </a>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="health-mini">
            <StatusDot tone={degraded ? 'warn' : 'ok'} pulse={!deps} />
            <span className="u-grow">
              {deps ? (degraded ? '部分依赖降级' : '依赖健康') : '正在探测依赖…'}
            </span>
            <a href="#/health" onClick={() => setSidebarOpen(false)} aria-label="查看运行健康">
              <IconActivity size={13} />
            </a>
          </div>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn--ghost btn--icon mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="打开菜单"
            >
              <IconMenu size={18} />
            </button>
            <div className="breadcrumb">
              <span>工作台</span>
              <span>/</span>
              <strong>{ROUTE_LABELS[route.name]}</strong>
            </div>
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className="command-trigger"
              onClick={() => setPaletteOpen(true)}
              aria-label="快速跳转… ⌘K（打开命令面板）"
            >
              <IconSearch size={14} />
              <span>快速跳转…</span>
              <kbd>⌘K</kbd>
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--icon"
              onClick={() => setTheme((current) => toggleTheme(current))}
              aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            >
              {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
            </button>
            <span
              className="user-chip"
              title={session.principal.email ?? session.principal.displayName}
            >
              <Avatar
                name={session.principal.displayName}
                kind={session.principal.kind}
                size="sm"
              />
              <span>{session.principal.displayName}</span>
              <span className="u-muted" style={{ fontSize: 10 }}>
                {session.principal.kind === 'HUMAN' ? '人类' : 'Agent'}
              </span>
            </span>
            <button
              type="button"
              className="btn btn--ghost btn--icon"
              onClick={onLogout}
              aria-label="退出登录"
              title="退出登录"
            >
              <IconLogOut size={15} />
            </button>
          </div>
        </header>

        <main className="content">{children}</main>

        <footer className="app-footer">
          <span>RelayForge · ACK Agent Collaboration Kernel · 所有权限在服务端强制校验</span>
          <span className="u-mono">Human + Agent, Governed</span>
        </footer>
      </div>

      {paletteOpen && <CommandPalette items={commands} onClose={() => setPaletteOpen(false)} />}
    </div>
  );
}
