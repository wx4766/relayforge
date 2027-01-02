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
import { ListMessagesQueryDto, SendMessageDto } from './dto/message.dto';
import { MessagesService, type MessagePage, type MessageView } from './messages.service';
import type { MessageSchemaSummary } from './schema-registry.service';

@Controller()
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get('message-schemas')
  listSchemas(): { schemas: MessageSchemaSummary[] } {
    return { schemas: this.messages.listSchemas() };
  }

  @Get('projects/:projectId/conversations/:conversationId/messages')
  listConversationMessages(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Query() query: ListMessagesQueryDto,
    @Req() req: Request,
  ): Promise<MessagePage> {
    return this.messages.listConversationMessages(
      actor,
      projectId,
      conversationId,
      query,
      getRequestContext(req),
    );
  }

  @Post('projects/:projectId/conversations/:conversationId/messages')
  @HttpCode(HttpStatus.CREATED)
  sendToConversation(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('conversationId', UuidPipe) conversationId: string,
    @Body() dto: SendMessageDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<MessageView> {
    return this.messages.sendToConversation(
      actor,
      projectId,
      conversationId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Get('projects/:projectId/channels/:channelId/messages')
  listChannelMessages(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Query() query: ListMessagesQueryDto,
    @Req() req: Request,
  ): Promise<MessagePage> {
    return this.messages.listChannelMessages(
      actor,
      projectId,
      channelId,
      query,
      getRequestContext(req),
    );
  }

  @Post('projects/:projectId/channels/:channelId/messages')
  @HttpCode(HttpStatus.CREATED)
  sendToChannel(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Body() dto: SendMessageDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<MessageView> {
    return this.messages.sendToChannel(
      actor,
      projectId,
      channelId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Get('projects/:projectId/messages/:messageId')
  getMessage(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Req() req: Request,
  ): Promise<MessageView> {
    return this.messages.getMessage(actor, projectId, messageId, getRequestContext(req));
  }

  @Get('projects/:projectId/messages/:messageId/replies')
  listReplies(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Query() query: ListMessagesQueryDto,
    @Req() req: Request,
  ): Promise<MessagePage> {
    return this.messages.listReplies(actor, projectId, messageId, query, getRequestContext(req));
  }

  @Post('projects/:projectId/messages/:messageId/replies')
  @HttpCode(HttpStatus.CREATED)
  reply(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Body() dto: SendMessageDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<MessageView> {
    return this.messages.reply(
      actor,
      projectId,
      messageId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }
}
