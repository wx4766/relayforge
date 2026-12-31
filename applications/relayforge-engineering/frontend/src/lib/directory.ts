import { useMemo } from 'react';
import { api } from './api';
import { shortId } from './format';
import { useAsyncData } from './query';
import type { AgentRegistration, OrganizationMember } from './types';

export interface PrincipalDirectory {
  /** Human-readable display name for a principal, with short-ID fallback. */
  name: (id?: string | null) => string;
}

/** Pure name-map builder shared by the hook and unit tests. */
export function buildPrincipalNames(
  members: readonly OrganizationMember[],
  agents: readonly AgentRegistration[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const agent of agents) {
    map.set(agent.principalId, agent.name);
  }
  for (const member of members) {
    map.set(
      member.principalId,
      member.principal.displayName?.trim() || shortId(member.principalId),
    );
  }
  return map;
}

export function resolvePrincipalName(names: Map<string, string>, id?: string | null): string {
  return id ? (names.get(id) ?? shortId(id)) : '—';
}

/**
 * Resolves principal IDs to readable display names using cached organization
 * membership and project agent registrations. Never blocks rendering.
 */
export function usePrincipalDirectory(
  organizationId: string,
  projectId: string,
): PrincipalDirectory {
  const members = useAsyncData(
    `org-members:${organizationId}`,
    () => api.listOrganizationMembers(organizationId),
    { staleMs: 60_000 },
  );
  const agents = useAsyncData(`agents:${projectId}`, () => api.listProjectAgents(projectId), {
    staleMs: 60_000,
  });

  const names = useMemo(
    () => buildPrincipalNames(members.data ?? [], agents.data ?? []),
    [members.data, agents.data],
  );

  return useMemo(
    () => ({ name: (id?: string | null) => resolvePrincipalName(names, id) }),
    [names],
  );
}
