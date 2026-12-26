import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { Public } from '../common/decorators/public.decorator';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { AuthService, type AgentTokenResponse, type TokenResponse } from './auth.service';
import { AgentAuthDto, LoginDto, LogoutDto, RefreshDto } from './dto/auth.dto';

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto, @Req() req: Request): Promise<TokenResponse> {
    return this.auth.login(dto, getRequestContext(req));
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshDto, @Req() req: Request): Promise<TokenResponse> {
    return this.auth.refresh(dto, getRequestContext(req));
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Body() dto: LogoutDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.logout(actor, dto, getRequestContext(req));
  }

  @Public()
  @Post('agent/auth')
  @HttpCode(HttpStatus.OK)
  agentAuth(@Body() dto: AgentAuthDto, @Req() req: Request): Promise<AgentTokenResponse> {
    return this.auth.agentAuth(dto, getRequestContext(req));
  }
}
