import type {
  OrganizationMembership,
  Principal,
  Project,
  ProjectMembership,
  Team,
  TeamMembership,
} from '@prisma/client';
import type { PrincipalKind, PrincipalStatus } from '@relayforge/ack-core';

export function iso(value: Date): string;
export function iso(value: Date | null): string | null;
export function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export interface PublicPrincipal {
  id: string;
  kind: PrincipalKind;
  displayName: string;
  email: string | null;
  status: PrincipalStatus;
  createdAt: string;
  updatedAt: string;
}

/** Public projection of a principal — never exposes tokenVersion or credentials. */
export function toPublicPrincipal(principal: Principal): PublicPrincipal {
  return {
    id: principal.id,
    kind: principal.kind,
    displayName: principal.displayName,
    email: principal.email,
    status: principal.status,
    createdAt: principal.createdAt.toISOString(),
    updatedAt: principal.updatedAt.toISOString(),
  };
}

export function toProject(project: Project) {
  return {
    id: project.id,
    organizationId: project.organizationId,
    slug: project.slug,
    name: project.name,
    description: project.description,
    status: project.status,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    disabledAt: iso(project.disabledAt),
  };
}

export function toTeam(team: Team) {
  return {
    id: team.id,
    projectId: team.projectId,
    slug: team.slug,
    name: team.name,
    description: team.description,
    status: team.status,
    createdAt: team.createdAt.toISOString(),
    updatedAt: team.updatedAt.toISOString(),
    disabledAt: iso(team.disabledAt),
  };
}

export function toAclEntry(entry: {
  id: string;
  projectId: string;
  resourceType: string;
  resourceId: string;
  principalId: string;
  permissionKey: string;
  effect: 'ALLOW' | 'DENY';
  createdByPrincipalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: entry.id,
    projectId: entry.projectId,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    principalId: entry.principalId,
    permissionKey: entry.permissionKey,
    effect: entry.effect,
    createdByPrincipalId: entry.createdByPrincipalId,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

export function toOrganizationMember(
  membership: OrganizationMembership & { principal: Principal },
) {
  return {
    id: membership.id,
    organizationId: membership.organizationId,
    principalId: membership.principalId,
    roleKey: membership.roleKey,
    status: membership.status,
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    revokedAt: iso(membership.revokedAt),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toProjectMember(membership: ProjectMembership & { principal: Principal }) {
  return {
    id: membership.id,
    projectId: membership.projectId,
    principalId: membership.principalId,
    roleKey: membership.roleKey,
    status: membership.status,
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    revokedAt: iso(membership.revokedAt),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toTeamMember(membership: TeamMembership & { principal: Principal }) {
  return {
    id: membership.id,
    teamId: membership.teamId,
    projectId: membership.projectId,
    principalId: membership.principalId,
    createdAt: membership.createdAt.toISOString(),
    principal: toPublicPrincipal(membership.principal),
  };
}
