import { Controller, Get, Param, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { AgentsService, type AgentRegistrationView } from './agents.service';

@Controller('projects/:projectId/agents')
export class ProjectAgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<AgentRegistrationView[]> {
    return this.agents.listProjectAgents(actor, projectId, getRequestContext(req));
  }

  @Get(':agentId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('agentId', UuidPipe) agentId: string,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.getProjectAgent(actor, projectId, agentId, getRequestContext(req));
  }
}
