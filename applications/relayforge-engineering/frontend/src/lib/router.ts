export type Route =
  | { name: 'workspace' }
  | { name: 'defects' }
  | { name: 'defect'; id: string }
  | { name: 'approvals'; id?: string }
  | { name: 'work-items'; id?: string }
  | { name: 'conversations'; id?: string }
  | { name: 'announcements' }
  | { name: 'agents' }
  | { name: 'access' }
  | { name: 'audit' }
  | { name: 'artifacts' }
  | { name: 'health' }
  | { name: 'setup' }
  | { name: 'login' };

export type RouteName = Route['name'];

export const SIMPLE_ROUTES: RouteName[] = [
  'workspace',
  'defects',
  'announcements',
  'agents',
  'access',
  'audit',
  'artifacts',
  'health',
  'setup',
  'login',
];

export function parseHash(hash: string): Route {
  const clean = (hash || '').replace(/^#\/?/, '').split('?')[0].replace(/\/+$/, '');
  if (!clean || clean === 'login')
    return clean === 'login' ? { name: 'login' } : { name: 'workspace' };
  const [head, ...rest] = clean.split('/');
  if (head === 'defects') return rest[0] ? { name: 'defect', id: rest[0] } : { name: 'defects' };
  if (head === 'approvals')
    return rest[0] ? { name: 'approvals', id: rest[0] } : { name: 'approvals' };
  if (head === 'work-items')
    return rest[0] ? { name: 'work-items', id: rest[0] } : { name: 'work-items' };
  if (head === 'conversations')
    return rest[0] ? { name: 'conversations', id: rest[0] } : { name: 'conversations' };
  if (SIMPLE_ROUTES.includes(head as RouteName)) return { name: head as RouteName } as Route;
  return { name: 'workspace' };
}

export function routeToHash(route: Route): string {
  switch (route.name) {
    case 'workspace':
      return '#/';
    case 'login':
      return '#/login';
    case 'defect':
      return `#/defects/${route.id}`;
    case 'defects':
      return '#/defects';
    case 'approvals':
      return route.id ? `#/approvals/${route.id}` : '#/approvals';
    case 'work-items':
      return route.id ? `#/work-items/${route.id}` : '#/work-items';
    case 'conversations':
      return route.id ? `#/conversations/${route.id}` : '#/conversations';
    default:
      return `#/${route.name}`;
  }
}

export function navigate(route: Route): void {
  const next = routeToHash(route);
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}
