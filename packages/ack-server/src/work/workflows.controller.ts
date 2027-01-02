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
import {
  CancelWorkflowDto,
  CreateWorkflowInstanceDto,
  ListWorkflowsQueryDto,
  WorkflowEventDto,
} from './dto/workflow.dto';
import type { WorkflowDefinitionSummary } from './workflow-registry.service';
import { WorkflowsService, type WorkflowInstanceView } from './workflows.service';

@Controller('projects/:projectId')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get('workflow-definitions')
  definitions(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<WorkflowDefinitionSummary[]> {
    return this.workflows.definitions(actor, projectId, getRequestContext(req));
  }

  @Post('workflow-instances')
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateWorkflowInstanceDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<WorkflowInstanceView> {
    return this.workflows.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get('workflow-instances')
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListWorkflowsQueryDto,
    @Req() req: Request,
  ): Promise<WorkflowInstanceView[]> {
    return this.workflows.list(actor, projectId, query, getRequestContext(req));
  }

  @Get('workflow-instances/:workflowInstanceId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workflowInstanceId', UuidPipe) workflowInstanceId: string,
    @Req() req: Request,
  ): Promise<WorkflowInstanceView> {
    return this.workflows.get(actor, projectId, workflowInstanceId, getRequestContext(req));
  }

  @Post('workflow-instances/:workflowInstanceId/events')
  @HttpCode(HttpStatus.OK)
  signalEvent(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workflowInstanceId', UuidPipe) workflowInstanceId: string,
    @Body() dto: WorkflowEventDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<WorkflowInstanceView> {
    return this.workflows.signalEvent(
      actor,
      projectId,
      workflowInstanceId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Post('workflow-instances/:workflowInstanceId/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workflowInstanceId', UuidPipe) workflowInstanceId: string,
    @Body() dto: CancelWorkflowDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<WorkflowInstanceView> {
    return this.workflows.cancel(
      actor,
      projectId,
      workflowInstanceId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }
}
