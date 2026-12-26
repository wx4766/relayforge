import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toConversation, toConversationMember } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AddConversationMemberDto, CreateConversationDto } from './dto/conversation.dto';

export type ConversationView = ReturnType<typeof toConversation>;
export type ConversationMemberView = ReturnType<typeof toConversationMember>;

/**
 * Conversations (M2-02): DIRECT and GROUP threads inside one project.
 *
 * Visibility rules:
 * - Only ACTIVE members can read a conversation, its timeline and its members.
 * - A member sees only messages created at or after their current `joinedAt`
 *   (joining a GROUP or being re-added never reveals earlier history).
 * - Removed members lose access immediately; re-adding resets `joinedAt`.
 * - DIRECT membership is fixed (two participants, no title, one per pair).
 */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateConversationDto,
    ctx: RequestContext,
  ): Promise<ConversationView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.CONVERSATION_MANAGE,
      ctx,
    );
    const uniqueMembers = [...new Set(dto.memberPrincipalIds)];
    if (uniqueMembers.length !== dto.memberPrincipalIds.length) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'memberPrincipalIds must not contain duplicates',
      );
    }
    if (uniqueMembers.includes(actor.principalId)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Do not list the acting principal in memberPrincipalIds',
      );
    }
    const title = dto.title?.trim() ?? '';
    if (dto.type === 'DIRECT' && uniqueMembers.length !== 1) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'DIRECT conversations require exactly one other member',
      );
    }
    if (dto.type === 'GROUP' && title.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'GROUP conversations require a title',
      );
    }

    for (const memberId of uniqueMembers) {
      await this.policy.requireActiveProjectMember(
        actor,
        scope,
        memberId,
        PERMISSIONS.CONVERSATION_MANAGE,
        'principal',
        ctx,
      );
    }

    let directKey: string | null = null;
    if (dto.type === 'DIRECT') {
      directKey = `${projectId}:${[actor.principalId, uniqueMembers[0]].sort().join(':')}`;
      const existing = await this.prisma.conversation.findUnique({ where: { directKey } });
      if (existing) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'A direct conversation between these principals already exists',
        );
      }
    }

    const conversation = await this.prisma.$transaction(async (tx) => {
      const created = await tx.conversation.create({
        data: {
          projectId,
          type: dto.type,
          title: dto.type === 'GROUP' ? title : null,
          directKey,
          createdByPrincipalId: actor.principalId,
          members: {
            create: [
              {
                projectId,
                principalId: actor.principalId,
                role: dto.type === 'GROUP' ? 'OWNER' : 'MEMBER',
              },
              ...uniqueMembers.map((principalId) => ({
                projectId,
                principalId,
                role: 'MEMBER' as const,
              })),
            ],
          },
        },
      });
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CONVERSATION_CREATED,
        resourceType: 'conversation',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          type: dto.type,
          memberPrincipalIds: [actor.principalId, ...uniqueMembers],
        },
      });
      return created;
    });
    return toConversation(conversation);
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<ConversationView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.CONVERSATION_READ, ctx);
    const conversations = await this.prisma.conversation.findMany({
      where: {
        projectId,
        members: { some: { principalId: actor.principalId, status: 'ACTIVE' } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return conversations.map(toConversation);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    ctx: RequestContext,
  ): Promise<ConversationView> {
    const access = await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.CONVERSATION_READ,
      ctx,
      { requireMember: true },
    );
    return toConversation(access.conversation);
  }

  async listMembers(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    ctx: RequestContext,
  ): Promise<ConversationMemberView[]> {
    await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.CONVERSATION_READ,
      ctx,
      { requireMember: true },
    );
    const memberships = await this.prisma.conversationMember.findMany({
      where: { conversationId, status: 'ACTIVE' },
      include: { principal: true },
      orderBy: [{ joinedAt: 'asc' }, { principalId: 'asc' }],
    });
    return memberships.map((membership) => toConversationMember(membership));
  }

  async addMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    dto: AddConversationMemberDto,
    ctx: RequestContext,
  ): Promise<ConversationMemberView> {
    const access = await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.CONVERSATION_MANAGE,
      ctx,
      { requireOwner: true },
    );
    if (access.conversation.type === 'DIRECT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'DIRECT conversation membership cannot be changed',
      );
    }
    const linkedSession = await this.prisma.collaborationSession.findUnique({
      where: { conversationId },
      select: { id: true },
    });
    if (linkedSession) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Conversation membership is managed by its collaboration session',
      );
    }
    await this.policy.requireActiveProjectMember(
      actor,
      access.scope,
      dto.principalId,
      PERMISSIONS.CONVERSATION_MANAGE,
      'principal',
      ctx,
    );
    const existing = await this.prisma.conversationMember.findUnique({
      where: {
        conversationId_principalId: { conversationId, principalId: dto.principalId },
      },
    });
    if (existing && existing.status === 'ACTIVE') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal is already an active conversation member',
      );
    }
    const now = new Date();
    const membership = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.conversationMember.upsert({
        where: {
          conversationId_principalId: { conversationId, principalId: dto.principalId },
        },
        create: {
          conversationId,
          projectId,
          principalId: dto.principalId,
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
        include: { principal: true },
      });
      await this.audit.record({
        client: tx,
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CONVERSATION_MEMBER_ADDED,
        resourceType: 'conversation',
        resourceId: conversationId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId: dto.principalId, reactivated: existing !== null },
      });
      return saved;
    });
    return toConversationMember(membership);
  }

  async removeMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    principalId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const access = await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.CONVERSATION_MANAGE,
      ctx,
      { requireOwner: true },
    );
    if (access.conversation.type === 'DIRECT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'DIRECT conversation membership cannot be changed',
      );
    }
    if (principalId === actor.principalId) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'The conversation owner cannot remove themselves',
      );
    }
    const linkedSession = await this.prisma.collaborationSession.findUnique({
      where: { conversationId },
      select: { id: true },
    });
    if (linkedSession) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Conversation membership is managed by its collaboration session',
      );
    }
    const existing = await this.prisma.conversationMember.findUnique({
      where: { conversationId_principalId: { conversationId, principalId } },
    });
    if (!existing || existing.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Conversation member not found');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.conversationMember.update({
        where: { id: existing.id },
        data: { status: 'REMOVED', removedAt: new Date() },
      });
      await this.audit.record({
        client: tx,
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CONVERSATION_MEMBER_REMOVED,
        resourceType: 'conversation',
        resourceId: conversationId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId },
      });
    });
  }
}
