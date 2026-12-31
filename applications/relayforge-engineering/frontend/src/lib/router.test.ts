import { describe, expect, it } from 'vitest';
import { parseHash, routeToHash } from './router';

describe('console hash router', () => {
  it('parses workspace, defect and approval routes', () => {
    expect(parseHash('#/')).toEqual({ name: 'workspace' });
    expect(parseHash('')).toEqual({ name: 'workspace' });
    expect(parseHash('#/defects/abc-123')).toEqual({ name: 'defect', id: 'abc-123' });
    expect(parseHash('#/approvals')).toEqual({ name: 'approvals' });
    expect(parseHash('#/approvals/dec-1')).toEqual({ name: 'approvals', id: 'dec-1' });
    expect(parseHash('#/login')).toEqual({ name: 'login' });
    expect(parseHash('#/unknown/path')).toEqual({ name: 'workspace' });
    expect(parseHash('#/defects?create=1')).toEqual({ name: 'defects' });
  });

  it('round-trips routes to hashes', () => {
    expect(routeToHash({ name: 'workspace' })).toBe('#/');
    expect(routeToHash({ name: 'defect', id: 'abc-123' })).toBe('#/defects/abc-123');
    expect(routeToHash({ name: 'approvals' })).toBe('#/approvals');
    expect(routeToHash({ name: 'approvals', id: 'dec-1' })).toBe('#/approvals/dec-1');
    expect(routeToHash({ name: 'login' })).toBe('#/login');
  });

  it('parses and round-trips all governance routes', () => {
    const cases = [
      { name: 'defects', hash: '#/defects' },
      { name: 'work-items', hash: '#/work-items' },
      { name: 'work-items', id: 'wi-1', hash: '#/work-items/wi-1' },
      { name: 'conversations', hash: '#/conversations' },
      { name: 'conversations', id: 'conv-1', hash: '#/conversations/conv-1' },
      { name: 'announcements', hash: '#/announcements' },
      { name: 'agents', hash: '#/agents' },
      { name: 'access', hash: '#/access' },
      { name: 'audit', hash: '#/audit' },
      { name: 'artifacts', hash: '#/artifacts' },
      { name: 'health', hash: '#/health' },
      { name: 'setup', hash: '#/setup' },
    ] as const;
    for (const item of cases) {
      const { hash, ...route } = item;
      expect(parseHash(hash)).toEqual(route);
      expect(routeToHash(route)).toBe(hash);
    }
  });
});
