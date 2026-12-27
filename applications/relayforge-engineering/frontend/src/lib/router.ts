export type Route =
  | { name: 'workspace' }
  | { name: 'defect'; id: string }
  | { name: 'approvals'; id?: string }
  | { name: 'login' };

export function parseHash(hash: string): Route {
  const clean = (hash || '').replace(/^#\/?/, '').replace(/\/+$/, '');
  if (!clean || clean === 'login')
    return clean === 'login' ? { name: 'login' } : { name: 'workspace' };
  const [head, ...rest] = clean.split('/');
  if (head === 'defects' && rest[0]) return { name: 'defect', id: rest[0] };
  if (head === 'approvals')
    return rest[0] ? { name: 'approvals', id: rest[0] } : { name: 'approvals' };
  return { name: 'workspace' };
}

export function routeToHash(route: Route): string {
  switch (route.name) {
    case 'login':
      return '#/login';
    case 'defect':
      return `#/defects/${route.id}`;
    case 'approvals':
      return route.id ? `#/approvals/${route.id}` : '#/approvals';
    default:
      return '#/';
  }
}

export function navigate(route: Route): void {
  const next = routeToHash(route);
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}
