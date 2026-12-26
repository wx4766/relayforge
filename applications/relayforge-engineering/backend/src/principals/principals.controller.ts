import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import type { PublicPrincipal } from '../common/serializers';
import { UuidPipe } from '../common/uuid.pipe';
import { CreatePrincipalDto } from './dto/principal.dto';
import {
  PrincipalsService,
  type CreatePrincipalResponse,
  type OneTimeCredential,
} from './principals.service';

@Controller()
export class PrincipalsController {
  constructor(private readonly principals: PrincipalsService) {}

  @Get('principals/me')
  getMe(@CurrentPrincipal() actor: AuthenticatedPrincipal): Promise<PublicPrincipal> {
    return this.principals.getMe(actor);
  }

  @Get('principals/:principalId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<PublicPrincipal> {
    return this.principals.get(actor, principalId, getRequestContext(req));
  }

  @Post('organizations/:organizationId/principals')
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Body() dto: CreatePrincipalDto,
    @Req() req: Request,
  ): Promise<CreatePrincipalResponse> {
    return this.principals.create(actor, organizationId, dto, getRequestContext(req));
  }

  @Post('principals/:principalId/credential-rotations')
  @HttpCode(HttpStatus.CREATED)
  rotate(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<OneTimeCredential> {
    return this.principals.rotateAgentCredential(actor, principalId, getRequestContext(req));
  }

  @Post('principals/:principalId/disable')
  @HttpCode(HttpStatus.OK)
  disable(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<PublicPrincipal> {
    return this.principals.disable(actor, principalId, getRequestContext(req));
  }
}
