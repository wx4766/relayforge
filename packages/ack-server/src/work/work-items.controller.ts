import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { CreateWorkItemDto, ListWorkItemsQueryDto, UpdateWorkItemDto } from './dto/work-item.dto';
import { WorkItemsService, type WorkItemView } from './work-items.service';

@Controller('projects/:projectId/work-items')
export class WorkItemsController {
  constructor(private readonly workItems: WorkItemsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateWorkItemDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<WorkItemView> {
    return this.workItems.create(actor, projectId, dto, getRequestContext(req), idempotencyKey);
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Query() query: ListWorkItemsQueryDto,
    @Req() req: Request,
  ): Promise<WorkItemView[]> {
    return this.workItems.list(actor, projectId, query, getRequestContext(req));
  }

  @Get(':workItemId/history')
  history(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Req() req: Request,
  ) {
    return this.workItems.history(actor, projectId, workItemId, getRequestContext(req));
  }

  @Get(':workItemId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Req() req: Request,
  ): Promise<WorkItemView> {
    return this.workItems.get(actor, projectId, workItemId, getRequestContext(req));
  }

  @Patch(':workItemId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Body() dto: UpdateWorkItemDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<WorkItemView> {
    return this.workItems.update(
      actor,
      projectId,
      workItemId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }
}
