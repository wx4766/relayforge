import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { AgentsService, type AgentRegistrationView, type HeartbeatAck } from './agents.service';
import { UpdateAgentRegistrationDto } from './dto/agent.dto';

@Controller('agents/me')
export class AgentsSelfController {
  constructor(private readonly agents: AgentsService) {}

  @Get('registration')
  getRegistration(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.getMe(actor, getRequestContext(req));
  }

  @Patch('registration')
  updateRegistration(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Body() dto: UpdateAgentRegistrationDto,
    @Req() req: Request,
  ): Promise<AgentRegistrationView> {
    return this.agents.updateMe(actor, dto, getRequestContext(req));
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  heartbeat(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Req() req: Request,
  ): Promise<HeartbeatAck> {
    return this.agents.heartbeat(actor, getRequestContext(req));
  }
}
