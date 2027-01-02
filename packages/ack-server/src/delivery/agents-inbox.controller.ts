import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { ListInboxQueryDto } from './dto/inbox.dto';
import { InboxService, type InboxEntryView, type InboxPage } from './inbox.service';

@Controller('agents/me/inbox')
export class AgentsInboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Query() query: ListInboxQueryDto,
    @Req() req: Request,
  ): Promise<InboxPage> {
    return this.inbox.list(actor, query, getRequestContext(req));
  }

  @Post(':entryId/acknowledge')
  @HttpCode(HttpStatus.OK)
  acknowledge(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('entryId', UuidPipe) entryId: string,
    @Req() req: Request,
  ): Promise<InboxEntryView> {
    return this.inbox.acknowledge(actor, entryId, getRequestContext(req));
  }

  @Post(':entryId/process')
  @HttpCode(HttpStatus.OK)
  process(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('entryId', UuidPipe) entryId: string,
    @Req() req: Request,
  ): Promise<InboxEntryView> {
    return this.inbox.process(actor, entryId, getRequestContext(req));
  }
}
