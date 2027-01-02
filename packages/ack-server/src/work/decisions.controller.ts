import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { DecisionsService, type DecisionView } from './decisions.service';
import { CreateDecisionDto, ListDecisionsQueryDto, ResolveDecisionDto } from './dto/decision.dto';

@Controller('projects/:projectId/decisions')
export class DecisionsController {
  constructor(private readonly decisions: DecisionsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateDecisionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<DecisionView> {
    return this.decisions.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListDecisionsQueryDto,
    @Req() req: Request,
  ): Promise<DecisionView[]> {
    return this.decisions.list(actor, projectId, query, getRequestContext(req));
  }

  @Get(':decisionId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('decisionId', UuidPipe) decisionId: string,
    @Req() req: Request,
  ): Promise<DecisionView> {
    return this.decisions.get(actor, projectId, decisionId, getRequestContext(req));
  }

  @Post(':decisionId/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('decisionId', UuidPipe) decisionId: string,
    @Body() dto: ResolveDecisionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<DecisionView> {
    return this.decisions.approve(
      actor,
      projectId,
      decisionId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Post(':decisionId/reject')
  @HttpCode(HttpStatus.OK)
  reject(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('decisionId', UuidPipe) decisionId: string,
    @Body() dto: ResolveDecisionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<DecisionView> {
    return this.decisions.reject(
      actor,
      projectId,
      decisionId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }
}
