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
import {
  AddProjectMemberDto,
  CreateProjectDto,
  UpdateProjectDto,
  UpdateProjectMemberDto,
} from './dto/project.dto';
import { ProjectsService, type ProjectMemberView, type ProjectView } from './projects.service';

@Controller()
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Post('organizations/:organizationId/projects')
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Body() dto: CreateProjectDto,
    @Req() req: Request,
  ): Promise<ProjectView> {
    return this.projects.create(actor, organizationId, dto, getRequestContext(req));
  }

  @Get('organizations/:organizationId/projects')
  listByOrganization(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Req() req: Request,
  ): Promise<ProjectView[]> {
    return this.projects.listByOrganization(actor, organizationId, getRequestContext(req));
  }

  @Get('projects/:projectId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<ProjectView> {
    return this.projects.get(actor, projectId, getRequestContext(req));
  }

  @Patch('projects/:projectId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: UpdateProjectDto,
    @Req() req: Request,
  ): Promise<ProjectView> {
    return this.projects.update(actor, projectId, dto, getRequestContext(req));
  }

  @Post('projects/:projectId/disable')
  @HttpCode(HttpStatus.OK)
  disable(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<ProjectView> {
    return this.projects.disable(actor, projectId, getRequestContext(req));
  }

  @Get('projects/:projectId/members')
  listMembers(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<ProjectMemberView[]> {
    return this.projects.listMembers(actor, projectId, getRequestContext(req));
  }

  @Post('projects/:projectId/members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: AddProjectMemberDto,
    @Req() req: Request,
  ): Promise<ProjectMemberView> {
    return this.projects.addMember(actor, projectId, dto, getRequestContext(req));
  }

  @Patch('projects/:projectId/members/:principalId')
  updateMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Body() dto: UpdateProjectMemberDto,
    @Req() req: Request,
  ): Promise<ProjectMemberView> {
    return this.projects.updateMember(actor, projectId, principalId, dto, getRequestContext(req));
  }

  @Delete('projects/:projectId/members/:principalId')
  removeMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<ProjectMemberView> {
    return this.projects.removeMember(actor, projectId, principalId, getRequestContext(req));
  }
}
