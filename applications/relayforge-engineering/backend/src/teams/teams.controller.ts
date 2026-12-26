import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { AddTeamMemberDto, CreateTeamDto, UpdateTeamDto } from './dto/team.dto';
import { TeamsService, type TeamMemberView, type TeamView } from './teams.service';

@Controller('projects/:projectId/teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateTeamDto,
    @Req() req: Request,
  ): Promise<TeamView> {
    return this.teams.create(actor, projectId, dto, getRequestContext(req));
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<TeamView[]> {
    return this.teams.list(actor, projectId, getRequestContext(req));
  }

  @Get(':teamId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Req() req: Request,
  ): Promise<TeamView> {
    return this.teams.get(actor, projectId, teamId, getRequestContext(req));
  }

  @Patch(':teamId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Body() dto: UpdateTeamDto,
    @Req() req: Request,
  ): Promise<TeamView> {
    return this.teams.update(actor, projectId, teamId, dto, getRequestContext(req));
  }

  @Post(':teamId/disable')
  @HttpCode(HttpStatus.OK)
  disable(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Req() req: Request,
  ): Promise<TeamView> {
    return this.teams.disable(actor, projectId, teamId, getRequestContext(req));
  }

  @Get(':teamId/members')
  listMembers(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Req() req: Request,
  ): Promise<TeamMemberView[]> {
    return this.teams.listMembers(actor, projectId, teamId, getRequestContext(req));
  }

  @Post(':teamId/members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Body() dto: AddTeamMemberDto,
    @Req() req: Request,
  ): Promise<TeamMemberView> {
    return this.teams.addMember(actor, projectId, teamId, dto, getRequestContext(req));
  }

  @Delete(':teamId/members/:principalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('teamId', UuidPipe) teamId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.teams.removeMember(actor, projectId, teamId, principalId, getRequestContext(req));
  }
}
