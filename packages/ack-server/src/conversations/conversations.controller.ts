import {
  Body,
  Controller,
  Delete,
  Get,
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
  ConversationsService,
  type ConversationMemberView,
  type ConversationView,
} from './conversations.service';
import { AddConversationMemberDto, CreateConversationDto } from './dto/conversation.dto';

@Controller('projects/:projectId/conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateConversationDto,
    @Req() req: Request,
  ): Promise<ConversationView> {
    return this.conversations.create(actor, projectId, dto, getRequestContext(req));
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<ConversationView[]> {
    return this.conversations.list(actor, projectId, getRequestContext(req));
  }

  @Get(':conversationId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Req() req: Request,
  ): Promise<ConversationView> {
    return this.conversations.get(actor, projectId, conversationId, getRequestContext(req));
  }

  @Get(':conversationId/members')
  listMembers(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Req() req: Request,
  ): Promise<ConversationMemberView[]> {
    return this.conversations.listMembers(actor, projectId, conversationId, getRequestContext(req));
  }

  @Post(':conversationId/members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Body() dto: AddConversationMemberDto,
    @Req() req: Request,
  ): Promise<ConversationMemberView> {
    return this.conversations.addMember(
      actor,
      projectId,
      conversationId,
      dto,
      getRequestContext(req),
    );
  }

  @Delete(':conversationId/members/:principalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.conversations.removeMember(
      actor,
      projectId,
      conversationId,
      principalId,
      getRequestContext(req),
    );
  }
}
