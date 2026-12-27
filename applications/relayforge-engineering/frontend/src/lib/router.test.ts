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
  });

  it('round-trips routes to hashes', () => {
    expect(routeToHash({ name: 'workspace' })).toBe('#/');
    expect(routeToHash({ name: 'defect', id: 'abc-123' })).toBe('#/defects/abc-123');
    expect(routeToHash({ name: 'approvals' })).toBe('#/approvals');
    expect(routeToHash({ name: 'approvals', id: 'dec-1' })).toBe('#/approvals/dec-1');
    expect(routeToHash({ name: 'login' })).toBe('#/login');
  });
});
