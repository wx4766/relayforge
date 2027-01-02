import { Controller, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { AgentsService, type AgentRegistrationView } from './agents.service';

@Controller('agents')
export class AgentsAdminController {
  constructor(private readonly agents: AgentsService) {}

  @Post(':agentId/suspend')
  @HttpCode(HttpStatus.OK)
  suspend(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('agentId', UuidPipe) agentId: string,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.suspend(actor, agentId, getRequestContext(req));
  }

  @Post(':agentId/resume')
  @HttpCode(HttpStatus.OK)
  resume(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('agentId', UuidPipe) agentId: string,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.resume(actor, agentId, getRequestContext(req));
  }

  @Post(':agentId/revoke')
  @HttpCode(HttpStatus.OK)
  revoke(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('agentId', UuidPipe) agentId: string,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.revoke(actor, agentId, getRequestContext(req));
  }
}
