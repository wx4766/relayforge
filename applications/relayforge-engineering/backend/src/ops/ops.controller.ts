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
import { ListDeadLettersQueryDto, ReplayDeadLettersDto } from './dto/ops.dto';
import { OpsService, type DeadLetterListView, type ReplayDeadLettersResult } from './ops.service';

@Controller('projects/:projectId/ops')
export class OpsController {
  constructor(private readonly ops: OpsService) {}

  @Get('dead-letters')
  listDeadLetters(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListDeadLettersQueryDto,
    @Req() req: Request,
  ): Promise<DeadLetterListView> {
    return this.ops.listDeadLetters(actor, projectId, query, getRequestContext(req));
  }

  @Post('dead-letters/replay')
  @HttpCode(HttpStatus.OK)
  replayDeadLetters(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: ReplayDeadLettersDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ReplayDeadLettersResult> {
    return this.ops.replayDeadLetters(
      actor,
      projectId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }
}
