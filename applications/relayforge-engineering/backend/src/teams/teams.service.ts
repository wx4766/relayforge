import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Team } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { SLUG_PATTERN } from '../common/patterns';
import { toTeam, toTeamMember } from '../common/serializers';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AddTeamMemberDto, CreateTeamDto, UpdateTeamDto } from './dto/team.dto';

export type TeamView = ReturnType<typeof toTeam>;
export type TeamMemberView = ReturnType<typeof toTeamMember>;

@Injectable()
export class TeamsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  private async requireTeamInProject(
    actor: AuthenticatedPrincipal,
    scope: ProjectScope,
    teamId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<Team> {
    const team = await this.prisma.team.findFirst({
      where: { id: teamId, projectId: scope.project.id },
    });
    if (!team) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'team',
        resourceId: teamId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return team;
  }

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateTeamDto,
    ctx: RequestContext,
  ): Promise<TeamView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_MANAGE, ctx);
    const slug = dto.slug.trim().toLowerCase();
    const name = dto.name.trim();
    if (!SLUG_PATTERN.test(slug)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid team slug');
    }
    if (name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name is required');
    }
    const existing = await this.prisma.team.findUnique({
      where: { projectId_slug: { projectId, slug } },
    });
    if (existing) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'A team with this slug already exists in the project',
      );
    }
    const team = await this.prisma.team.create({
      data: { projectId, slug, name, description: dto.description ?? null },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.TEAM_CREATED,
      resourceType: 'team',
      resourceId: team.id,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { slug },
    });
    return toTeam(team);
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<TeamView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_READ, ctx);
    const teams = await this.prisma.team.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
    });
    // Team-scoped `ack.team.read` ACL entries restrict individual teams; filter
    // them out of the collection exactly as the single-team endpoint denies them.
    const visibleIds = await this.policy.filterAllowedResources(
      projectId,
      'team',
      teams.map((team) => team.id),
      PERMISSIONS.TEAM_READ,
      actor.principalId,
    );
    return teams.filter((team) => visibleIds.has(team.id)).map(toTeam);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    ctx: RequestContext,
  ): Promise<TeamView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_READ, ctx, {
      resource: { type: 'team', id: teamId },
    });
    const team = await this.requireTeamInProject(actor, scope, teamId, PERMISSIONS.TEAM_READ, ctx);
    return toTeam(team);
  }

  async update(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    dto: UpdateTeamDto,
    ctx: RequestContext,
  ): Promise<TeamView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_MANAGE, ctx, {
      resource: { type: 'team', id: teamId },
    });
    if (dto.name === undefined && dto.description === undefined) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'No updatable fields provided',
      );
    }
    const team = await this.requireTeamInProject(
      actor,
      scope,
      teamId,
      PERMISSIONS.TEAM_MANAGE,
      ctx,
    );
    const name = dto.name === undefined ? undefined : dto.name.trim();
    if (name !== undefined && name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name cannot be empty');
    }
    const updated = await this.prisma.team.update({
      where: { id: team.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.TEAM_UPDATED,
      resourceType: 'team',
      resourceId: teamId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return toTeam(updated);
  }

  async disable(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    ctx: RequestContext,
  ): Promise<TeamView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_MANAGE, ctx, {
      resource: { type: 'team', id: teamId },
    });
    const team = await this.requireTeamInProject(
      actor,
      scope,
      teamId,
      PERMISSIONS.TEAM_MANAGE,
      ctx,
    );
    const updated = await this.prisma.team.update({
      where: { id: team.id },
      data: { status: 'DISABLED', disabledAt: new Date() },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.TEAM_DISABLED,
      resourceType: 'team',
      resourceId: teamId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
    });
    return toTeam(updated);
  }

  async listMembers(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    ctx: RequestContext,
  ): Promise<TeamMemberView[]> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_READ, ctx, {
      resource: { type: 'team', id: teamId },
    });
    await this.requireTeamInProject(actor, scope, teamId, PERMISSIONS.TEAM_READ, ctx);
    const memberships = await this.prisma.teamMembership.findMany({
      where: { teamId, projectId },
      include: { principal: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map(toTeamMember);
  }

  async addMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    dto: AddTeamMemberDto,
    ctx: RequestContext,
  ): Promise<TeamMemberView> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_MANAGE, ctx, {
      resource: { type: 'team', id: teamId },
    });
    const team = await this.requireTeamInProject(
      actor,
      scope,
      teamId,
      PERMISSIONS.TEAM_MANAGE,
      ctx,
    );
    if (team.status !== 'ACTIVE') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Team is disabled');
    }
    const principal = await this.prisma.principal.findUnique({
      where: { id: dto.principalId },
    });
    if (!principal) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Principal not found');
    }
    const projectMembership = await this.prisma.projectMembership.findUnique({
      where: { projectId_principalId: { projectId, principalId: dto.principalId } },
    });
    if (
      !projectMembership ||
      projectMembership.status !== 'ACTIVE' ||
      principal.status !== 'ACTIVE'
    ) {
      if (await this.policy.belongsToAnotherOrganization(dto.principalId, scope.organization.id)) {
        return await this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId,
          resourceType: 'principal',
          resourceId: dto.principalId,
          permission: PERMISSIONS.TEAM_MANAGE,
          requestId: ctx.requestId,
        });
      }
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal must be an active member of the project',
      );
    }
    const existing = await this.prisma.teamMembership.findUnique({
      where: { teamId_principalId: { teamId, principalId: dto.principalId } },
    });
    if (existing) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal is already a team member',
      );
    }
    const membership = await this.prisma.teamMembership.create({
      data: { teamId, projectId, principalId: dto.principalId },
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.TEAM_MEMBER_ADDED,
      resourceType: 'team',
      resourceId: teamId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { principalId: dto.principalId },
    });
    return toTeamMember({ ...membership, principal });
  }

  async removeMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    teamId: string,
    principalId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const scope = await this.policy.requireProject(actor, projectId, PERMISSIONS.TEAM_MANAGE, ctx, {
      resource: { type: 'team', id: teamId },
    });
    await this.requireTeamInProject(actor, scope, teamId, PERMISSIONS.TEAM_MANAGE, ctx);
    const membership = await this.prisma.teamMembership.findUnique({
      where: { teamId_principalId: { teamId, principalId } },
    });
    if (!membership || membership.projectId !== projectId) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Team member not found');
    }
    await this.prisma.teamMembership.delete({ where: { id: membership.id } });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.TEAM_MEMBER_REMOVED,
      resourceType: 'team',
      resourceId: teamId,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: { principalId },
    });
  }
}
