import {
  Body,
  Controller,
  Delete,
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
import { AddSessionParticipantDto, CreateSessionDto } from './dto/session.dto';
import { SessionsService, type SessionParticipantView, type SessionView } from './sessions.service';

@Controller('projects/:projectId')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Get('work-items/:workItemId/sessions')
  listForWorkItem(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Req() req: Request,
  ): Promise<SessionView[]> {
    return this.sessions.listForWorkItem(actor, projectId, workItemId, getRequestContext(req));
  }

  @Post('work-items/:workItemId/sessions')
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('workItemId', UuidPipe) workItemId: string,
    @Body() dto: CreateSessionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<SessionView> {
    return this.sessions.create(
      actor,
      projectId,
      workItemId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Get('sessions/:sessionId')
  get(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('sessionId', UuidPipe) sessionId: string,
    @Req() req: Request,
  ): Promise<SessionView> {
    return this.sessions.get(actor, projectId, sessionId, getRequestContext(req));
  }

  @Get('sessions/:sessionId/participants')
  listParticipants(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('sessionId', UuidPipe) sessionId: string,
    @Req() req: Request,
  ): Promise<SessionParticipantView[]> {
    return this.sessions.listParticipants(actor, projectId, sessionId, getRequestContext(req));
  }

  @Post('sessions/:sessionId/participants')
  @HttpCode(HttpStatus.CREATED)
  addParticipant(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('sessionId', UuidPipe) sessionId: string,
    @Body() dto: AddSessionParticipantDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<SessionParticipantView> {
    return this.sessions.addParticipant(
      actor,
      projectId,
      sessionId,
      dto,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Delete('sessions/:sessionId/participants/:principalId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeParticipant(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('sessionId', UuidPipe) sessionId: string,
    @Param('principalId', UuidPipe) principalId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<void> {
    return this.sessions.removeParticipant(
      actor,
      projectId,
      sessionId,
      principalId,
      getRequestContext(req),
      idempotencyKey,
    );
  }

  @Post('sessions/:sessionId/close')
  @HttpCode(HttpStatus.OK)
  close(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('sessionId', UuidPipe) sessionId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<SessionView> {
    return this.sessions.close(actor, projectId, sessionId, getRequestContext(req), idempotencyKey);
  }
}
