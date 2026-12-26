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
import { CorrectAnnouncementDto, PublishAnnouncementDto } from '../channels/dto/channel.dto';
import {
  MessagesService,
  type AudienceDetailView,
  type PublishedAnnouncement,
} from './messages.service';

@Controller('projects/:projectId/channels/:channelId/announcements')
export class AnnouncementsController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  publish(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Body() dto: PublishAnnouncementDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<PublishedAnnouncement> {
    return this.messages.publishAnnouncement(
      actor,
      projectId,
      channelId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Post(':messageId/corrections')
  @HttpCode(HttpStatus.CREATED)
  correct(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Body() dto: CorrectAnnouncementDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<PublishedAnnouncement> {
    return this.messages.correctAnnouncement(
      actor,
      projectId,
      channelId,
      messageId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Get(':messageId/audience')
  audience(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Param('messageId', UuidPipe) messageId: string,
    @Req() req: Request,
  ): Promise<AudienceDetailView> {
    return this.messages.getAudience(
      actor,
      projectId,
      channelId,
      messageId,
      getRequestContext(req),
    );
  }
}
