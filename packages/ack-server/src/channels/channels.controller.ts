import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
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
  ChannelsService,
  type ChannelMemberView,
  type ChannelView,
  type SubscriptionView,
} from './channels.service';
import { AddChannelMemberDto, CreateChannelDto, UpdateChannelDto } from './dto/channel.dto';

@Controller('projects/:projectId/channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Body() dto: CreateChannelDto,
    @Req() req: Request,
  ): Promise<ChannelView> {
    return this.channels.create(actor, projectId, dto, getRequestContext(req));
  }

  @Get()
  list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Req() req: Request,
  ): Promise<ChannelView[]> {
    return this.channels.list(actor, projectId, getRequestContext(req));
  }

  @Get(':channelId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<ChannelView> {
    return this.channels.get(actor, projectId, channelId, getRequestContext(req));
  }

  @Patch(':channelId')
  update(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Body() dto: UpdateChannelDto,
    @Req() req: Request,
  ): Promise<ChannelView> {
    return this.channels.update(actor, projectId, channelId, dto, getRequestContext(req));
  }

  @Post(':channelId/disable')
  @HttpCode(HttpStatus.OK)
  disable(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<ChannelView> {
    return this.channels.disable(actor, projectId, channelId, getRequestContext(req));
  }

  @Get(':channelId/members')
  listMembers(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<ChannelMemberView[]> {
    return this.channels.listMembers(actor, projectId, channelId, getRequestContext(req));
  }

  @Post(':channelId/members')
  @HttpCode(HttpStatus.CREATED)
  addMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Body() dto: AddChannelMemberDto,
    @Req() req: Request,
  ): Promise<ChannelMemberView> {
    return this.channels.addMember(actor, projectId, channelId, dto, getRequestContext(req));
  }

  @Delete(':channelId/members/:principalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.channels.removeMember(
      actor,
      projectId,
      channelId,
      principalId,
      getRequestContext(req),
    );
  }

  @Put(':channelId/subscriptions/me')
  @HttpCode(HttpStatus.OK)
  subscribe(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<SubscriptionView> {
    return this.channels.subscribe(actor, projectId, channelId, getRequestContext(req));
  }

  @Delete(':channelId/subscriptions/me')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unsubscribe(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.channels.unsubscribe(actor, projectId, channelId, getRequestContext(req));
  }

  @Get(':channelId/subscriptions')
  listSubscriptions(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('channelId', UuidPipe) channelId: string,
    @Req() req: Request,
  ): Promise<SubscriptionView[]> {
    return this.channels.listSubscriptions(actor, projectId, channelId, getRequestContext(req));
  }
}
