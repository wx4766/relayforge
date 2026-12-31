import { describe, expect, it } from 'vitest';
import { buildPrincipalNames, resolvePrincipalName } from './directory';
import type { AgentRegistration, OrganizationMember } from './types';

function member(id: string, displayName: string): OrganizationMember {
  return {
    id: `m-${id}`,
    organizationId: 'org-1',
    principalId: id,
    roleKey: 'org_admin',
    status: 'ACTIVE',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
    revokedAt: null,
    principal: {
      id,
      kind: 'HUMAN',
      displayName,
      email: `${id}@example.test`,
    },
  };
}

function agent(id: string, name: string): AgentRegistration {
  return {
    id: `a-${id}`,
    principalId: id,
    name,
    status: 'ACTIVE',
    runtimeType: null,
    presence: { online: false, lastHeartbeatAt: null, onlineWindowSeconds: 60 },
  };
}

describe('principal directory', () => {
  it('maps human members and agent registrations to readable names', () => {
    const names = buildPrincipalNames(
      [member('11111111-1111-1111-1111-111111111111', 'Demo Admin')],
      [agent('22222222-2222-2222-2222-222222222222', 'Demo Triage Agent')],
    );
    expect(resolvePrincipalName(names, '11111111-1111-1111-1111-111111111111')).toBe('Demo Admin');
    expect(resolvePrincipalName(names, '22222222-2222-2222-2222-222222222222')).toBe(
      'Demo Triage Agent',
    );
  });

  it('falls back to a stable short ID for unknown principals and handles empty values', () => {
    const names = buildPrincipalNames([], []);
    expect(resolvePrincipalName(names, 'abcdef12-3456-7890')).toBe('abcdef12');
    expect(resolvePrincipalName(names, null)).toBe('—');
    expect(resolvePrincipalName(names, undefined)).toBe('—');
  });

  it('uses the short ID when a member display name is blank', () => {
    const names = buildPrincipalNames([member('99999999-9999-9999-9999-999999999999', '   ')], []);
    expect(resolvePrincipalName(names, '99999999-9999-9999-9999-999999999999')).toBe('99999999');
  });
});
