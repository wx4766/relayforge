import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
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
  CompleteExecutionDto,
  FailExecutionDto,
  RenewLeaseDto,
  StartExecutionDto,
} from './dto/execution.dto';
import { ExecutionsService, type ExecutionView } from './executions.service';

@Controller('projects/:projectId')
export class ExecutionsController {
  constructor(private readonly executions: ExecutionsService) {}

  @Get('work-items/:workItemId/executions')
  listForWorkItem(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Req() req: Request,
  ): Promise<ExecutionView[]> {
    return this.executions.listForWorkItem(actor, projectId, workItemId, getRequestContext(req));
  }

  @Post('work-items/:workItemId/executions')
  @HttpCode(HttpStatus.CREATED)
  start(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Body() dto: StartExecutionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.start(
      actor,
      projectId,
      workItemId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Get('executions/:executionId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('executionId', UuidPipe) executionId: string,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.get(actor, projectId, executionId, getRequestContext(req));
  }

  @Post('executions/:executionId/lease/renew')
  @HttpCode(HttpStatus.OK)
  renewLease(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('executionId', UuidPipe) executionId: string,
    @Body() dto: RenewLeaseDto,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.renewLease(actor, projectId, executionId, dto, getRequestContext(req));
  }

  @Post('executions/:executionId/complete')
  @HttpCode(HttpStatus.OK)
  complete(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('executionId', UuidPipe) executionId: string,
    @Body() dto: CompleteExecutionDto,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.complete(actor, projectId, executionId, dto, getRequestContext(req));
  }

  @Post('executions/:executionId/fail')
  @HttpCode(HttpStatus.OK)
  fail(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('executionId', UuidPipe) executionId: string,
    @Body() dto: FailExecutionDto,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.fail(actor, projectId, executionId, dto, getRequestContext(req));
  }

  @Post('executions/:executionId/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('executionId', UuidPipe) executionId: string,
    @Req() req: Request,
  ): Promise<ExecutionView> {
    return this.executions.cancel(actor, projectId, executionId, getRequestContext(req));
  }
}
