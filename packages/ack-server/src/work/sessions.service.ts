import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIT_ACTIONS,
  MAX_CONTEXT_BYTES,
  MAX_SESSION_PARTICIPANTS,
  PERMISSIONS,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import { IdempotencyService } from '../common/idempotency.service';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toSession, toSessionParticipant } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AddSessionParticipantDto, CreateSessionDto } from './dto/session.dto';
import { assertJsonBudget } from './validation';

export type SessionView = ReturnType<typeof toSession>;
export type SessionParticipantView = ReturnType<typeof toSessionParticipant>;

/**
 * Collaboration Session (M4-03). A session is a minimal-participant context
 * around a WorkItem backed by one dedicated GROUP conversation (decision D-01).
 * Session access is an independent ACL: only ACTIVE session participants pass,
 * and conversation membership can only be changed through the session.
 */
@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    dto: CreateSessionDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<SessionView> {
    const { scope, workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.SESSION_MANAGE,
      ctx,
    );
    assertJsonBudget(dto.context, MAX_CONTEXT_BYTES, 'context');
    const participantIds = [...new Set(dto.participantPrincipalIds)];
    if (participantIds.length > MAX_SESSION_PARTICIPANTS) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `At most ${MAX_SESSION_PARTICIPANTS} participants are allowed`,
      );
    }
    for (const principalId of participantIds) {
      if (principalId === actor.principalId) continue;
      await this.policy.requireActiveProjectMember(
        actor,
        scope,
        principalId,
        PERMISSIONS.SESSION_MANAGE,
        'principal',
        ctx,
      );
    }
    const allParticipantIds = [
      actor.principalId,
      ...participantIds.filter((id) => id !== actor.principalId),
    ];
    if (allParticipantIds.length > MAX_SESSION_PARTICIPANTS) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `At most ${MAX_SESSION_PARTICIPANTS} participants are allowed`,
      );
    }
    const now = new Date();
    return this.idempotency.execute<SessionView>({
      actor,
      scope: 'POST /projects/:projectId/work-items/:workItemId/sessions',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, workItemId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        const conversation = await tx.conversation.create({
          data: {
            projectId,
            type: 'GROUP',
            title: dto.title,
            createdByPrincipalId: actor.principalId,
          },
        });
        await tx.conversationMember.createMany({
          data: allParticipantIds.map((principalId) => ({
            projectId,
            conversationId: conversation.id,
            principalId,
            role: principalId === actor.principalId ? 'OWNER' : 'MEMBER',
            status: 'ACTIVE',
            joinedAt: now,
          })),
        });
        const created = await tx.collaborationSession.create({
          data: {
            projectId,
            workItemId: workItem.id,
            title: dto.title,
            ...(dto.context ? { context: dto.context as Prisma.InputJsonValue } : {}),
            conversationId: conversation.id,
            createdByPrincipalId: actor.principalId,
          },
        });
        await tx.sessionParticipant.createMany({
          data: allParticipantIds.map((principalId) => ({
            projectId,
            sessionId: created.id,
            principalId,
            role: principalId === actor.principalId ? 'FACILITATOR' : 'PARTICIPANT',
            status: 'ACTIVE',
            joinedAt: now,
          })),
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.CONVERSATION_CREATED,
          resourceType: 'conversation',
          resourceId: conversation.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { type: 'GROUP', collaborationSessionId: created.id },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.SESSION_CREATED,
          resourceType: 'collaboration_session',
          resourceId: created.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            workItemId: workItem.id,
            conversationId: conversation.id,
            participantCount: allParticipantIds.length,
          },
        });
        const view = toSession(created);
        return { result: view, response: view };
      },
    });
  }

  async listForWorkItem(
    actor: AuthenticatedPrincipal,
    projectId: string,
    workItemId: string,
    ctx: RequestContext,
  ): Promise<SessionView[]> {
    const { workItem } = await this.policy.requireWorkItem(
      actor,
      projectId,
      workItemId,
      PERMISSIONS.SESSION_READ,
      ctx,
    );
    const sessions = await this.prisma.collaborationSession.findMany({
      where: {
        projectId,
        workItemId: workItem.id,
        participants: {
          some: { principalId: actor.principalId, status: 'ACTIVE' },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return sessions.map(toSession);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    ctx: RequestContext,
  ): Promise<SessionView> {
    const { session } = await this.policy.requireSession(
      actor,
      projectId,
      sessionId,
      PERMISSIONS.SESSION_READ,
      ctx,
    );
    return toSession(session);
  }

  async listParticipants(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    ctx: RequestContext,
  ): Promise<SessionParticipantView[]> {
    const { session } = await this.policy.requireSession(
      actor,
      projectId,
      sessionId,
      PERMISSIONS.SESSION_READ,
      ctx,
    );
    const rows = await this.prisma.sessionParticipant.findMany({
      where: { sessionId: session.id, status: 'ACTIVE' },
      include: { principal: true },
      orderBy: [{ role: 'asc' }, { principalId: 'asc' }],
    });
    return rows.map((row) => toSessionParticipant(row, row.principal));
  }

  async addParticipant(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    dto: AddSessionParticipantDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<SessionParticipantView> {
    const { scope, session } = await this.policy.requireSession(
      actor,
      projectId,
      sessionId,
      PERMISSIONS.SESSION_MANAGE,
      ctx,
      { requireOpen: true, requireFacilitator: true },
    );
    const principal = await this.policy.requireActiveProjectMember(
      actor,
      scope,
      dto.principalId,
      PERMISSIONS.SESSION_MANAGE,
      'principal',
      ctx,
    );
    return this.idempotency.execute<SessionParticipantView>({
      actor,
      scope: 'POST /projects/:projectId/sessions/:sessionId/participants',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, sessionId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        const currentSession = await tx.collaborationSession.findUniqueOrThrow({
          where: { id: session.id },
        });
        if (currentSession.status !== 'OPEN') {
          throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Session is closed');
        }
        const existing = await tx.sessionParticipant.findUnique({
          where: { sessionId_principalId: { sessionId: session.id, principalId: principal.id } },
        });
        if (existing && existing.status === 'ACTIVE') {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Principal is already an active session participant',
          );
        }
        const now = new Date();
        const upserted = await tx.sessionParticipant.upsert({
          where: { sessionId_principalId: { sessionId: session.id, principalId: principal.id } },
          create: {
            projectId,
            sessionId: session.id,
            principalId: principal.id,
            role: 'PARTICIPANT',
            status: 'ACTIVE',
            joinedAt: now,
          },
          update: { role: 'PARTICIPANT', status: 'ACTIVE', joinedAt: now, removedAt: null },
        });
        if (currentSession.conversationId) {
          await tx.conversationMember.upsert({
            where: {
              conversationId_principalId: {
                conversationId: currentSession.conversationId,
                principalId: principal.id,
              },
            },
            create: {
              projectId,
              conversationId: currentSession.conversationId,
              principalId: principal.id,
              role: 'MEMBER',
              status: 'ACTIVE',
              joinedAt: now,
            },
            update: {
              role: 'MEMBER',
              status: 'ACTIVE',
              joinedAt: now,
              removedAt: null,
            },
          });
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.SESSION_PARTICIPANT_ADDED,
          resourceType: 'collaboration_session',
          resourceId: session.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { principalId: principal.id, reactivated: Boolean(existing) },
        });
        const view = toSessionParticipant(upserted, principal);
        return { result: view, response: view };
      },
    });
  }

  async removeParticipant(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    principalId: string,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<void> {
    const { scope, session } = await this.policy.requireSession(
      actor,
      projectId,
      sessionId,
      PERMISSIONS.SESSION_MANAGE,
      ctx,
      { requireOpen: true, requireFacilitator: true },
    );
    await this.idempotency.execute<void>({
      actor,
      scope: 'DELETE /projects/:projectId/sessions/:sessionId/participants/:principalId',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, sessionId, principalId }),
      responseStatus: 204,
      handler: async (tx) => {
        const currentSession = await tx.collaborationSession.findUniqueOrThrow({
          where: { id: session.id },
        });
        if (currentSession.status !== 'OPEN') {
          throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Session is closed');
        }
        const target = await tx.sessionParticipant.findUnique({
          where: { sessionId_principalId: { sessionId: session.id, principalId } },
        });
        if (!target || target.status !== 'ACTIVE') {
          throw apiError(
            HttpStatus.NOT_FOUND,
            ERROR_CODES.NOT_FOUND,
            'Session participant not found',
          );
        }
        if (target.role === 'FACILITATOR') {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Session facilitator cannot be removed; close the session instead',
          );
        }
        const now = new Date();
        const updated = await tx.sessionParticipant.updateMany({
          where: { id: target.id, status: 'ACTIVE' },
          data: { status: 'REMOVED', removedAt: now },
        });
        if (updated.count !== 1) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Session participant state changed concurrently',
          );
        }
        if (currentSession.conversationId) {
          await tx.conversationMember.updateMany({
            where: {
              conversationId: currentSession.conversationId,
              principalId,
              status: 'ACTIVE',
            },
            data: { status: 'REMOVED', removedAt: now },
          });
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.SESSION_PARTICIPANT_REMOVED,
          resourceType: 'collaboration_session',
          resourceId: session.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { principalId },
        });
        return { result: undefined, response: {} };
      },
    });
  }

  async close(
    actor: AuthenticatedPrincipal,
    projectId: string,
    sessionId: string,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<SessionView> {
    const { scope, session } = await this.policy.requireSession(
      actor,
      projectId,
      sessionId,
      PERMISSIONS.SESSION_MANAGE,
      ctx,
      { requireFacilitator: true },
    );
    return this.idempotency.execute<SessionView>({
      actor,
      scope: 'POST /projects/:projectId/sessions/:sessionId/close',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, sessionId }),
      responseStatus: 200,
      handler: async (tx) => {
        const current = await tx.collaborationSession.findUniqueOrThrow({
          where: { id: session.id },
        });
        if (current.status === 'CLOSED') {
          const view = toSession(current);
          return { result: view, response: view };
        }
        const now = new Date();
        const updated = await tx.collaborationSession.updateMany({
          where: { id: current.id, status: 'OPEN' },
          data: { status: 'CLOSED', closedAt: now },
        });
        if (updated.count === 1) {
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: AUDIT_ACTIONS.SESSION_CLOSED,
            resourceType: 'collaboration_session',
            resourceId: current.id,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: { workItemId: current.workItemId },
          });
        }
        const view = toSession(
          await tx.collaborationSession.findUniqueOrThrow({ where: { id: current.id } }),
        );
        return { result: view, response: view };
      },
    });
  }
}
