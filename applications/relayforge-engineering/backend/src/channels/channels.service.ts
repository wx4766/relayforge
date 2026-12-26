import { HttpStatus, Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { SLUG_PATTERN } from '../common/patterns';
import { toChannel, toChannelMember, toSubscription } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AddChannelMemberDto, CreateChannelDto, UpdateChannelDto } from './dto/channel.dto';

export type ChannelView = ReturnType<typeof toChannel>;
export type ChannelMemberView = ReturnType<typeof toChannelMember>;
export type SubscriptionView = ReturnType<typeof toSubscription>;

/**
 * Channels (M2-03): PROJECT_PUBLIC, PROJECT_PRIVATE and ANNOUNCEMENT topics.
 *
 * Visibility rules:
 * - PROJECT_PUBLIC / ANNOUNCEMENT: readable by any project member with ack.channel.read.
 * - PROJECT_PRIVATE: additionally requires ACTIVE channel membership; removed
 *   members lose access immediately. Managing a channel (ack.channel.manage,
 *   human only) does not require being a channel member.
 * - Subscriptions are a basic per-principal preference stored for M3 delivery
 *   routing; announcements resolve an Audience Snapshot independently.
 */
@Injectable()
export class ChannelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateChannelDto,
    ctx: RequestContext,
  ): Promise<ChannelView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.CHANNEL_MANAGE,
      ctx,
    );
    const slug = dto.slug.trim().toLowerCase();
    const name = dto.name.trim();
    if (!SLUG_PATTERN.test(slug)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid channel slug');
    }
    if (name.length === 0) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name is required');
    }
    const existing = await this.prisma.channel.findUnique({
      where: { projectId_slug: { projectId, slug } },
    });
    if (existing) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'A channel with this slug already exists in the project',
      );
    }
    const channel = await this.prisma.$transaction(async (tx) => {
      const created = await tx.channel.create({
        data: {
          projectId,
          type: dto.type,
          slug,
          name,
          description: dto.description ?? null,
          createdByPrincipalId: actor.principalId,
          members: {
            create: {
              projectId,
              principalId: actor.principalId,
              role: 'OWNER',
            },
          },
        },
      });
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CHANNEL_CREATED,
        resourceType: 'channel',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { type: dto.type, slug },
      });
      return created;
    });
    return toChannel(channel);
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    ctx: RequestContext,
  ): Promise<ChannelView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.CHANNEL_READ, ctx);
    const [channels, memberships] = await Promise.all([
      this.prisma.channel.findMany({
        where: { projectId, status: 'ACTIVE' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.channelMember.findMany({
        where: {
          projectId,
          principalId: actor.principalId,
          status: 'ACTIVE',
        },
        select: { channelId: true },
      }),
    ]);
    const memberChannelIds = new Set(memberships.map((membership) => membership.channelId));
    return channels
      .filter((channel) => channel.type !== 'PROJECT_PRIVATE' || memberChannelIds.has(channel.id))
      .map(toChannel);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<ChannelView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_READ,
      ctx,
    );
    return toChannel(access.channel);
  }

  async update(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    dto: UpdateChannelDto,
    ctx: RequestContext,
  ): Promise<ChannelView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_MANAGE,
      ctx,
    );
    if (dto.name === undefined && dto.description === undefined) {
      // Empty PATCH is a no-op: do not touch the row or write an audit event.
      return toChannel(access.channel);
    }
    const data: Prisma.ChannelUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (name.length === 0) {
        throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'name is required');
      }
      data.name = name;
    }
    if (dto.description !== undefined) data.description = dto.description;
    const updated = await this.prisma.$transaction(async (tx) => {
      const channel = await tx.channel.update({
        where: { id: access.channel.id },
        data,
      });
      await this.audit.record({
        client: tx,
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CHANNEL_UPDATED,
        resourceType: 'channel',
        resourceId: channel.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { fields: Object.keys(data) },
      });
      return channel;
    });
    return toChannel(updated);
  }

  async disable(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<ChannelView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_MANAGE,
      ctx,
    );
    if (access.channel.status === 'DISABLED') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Channel is already disabled');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const channel = await tx.channel.update({
        where: { id: access.channel.id },
        data: { status: 'DISABLED', disabledAt: new Date() },
      });
      await this.audit.record({
        client: tx,
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CHANNEL_DISABLED,
        resourceType: 'channel',
        resourceId: channel.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
      });
      return channel;
    });
    return toChannel(updated);
  }

  async listMembers(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<ChannelMemberView[]> {
    await this.policy.requireChannel(actor, projectId, channelId, PERMISSIONS.CHANNEL_READ, ctx);
    const memberships = await this.prisma.channelMember.findMany({
      where: { channelId, status: 'ACTIVE' },
      include: { principal: true },
      orderBy: [{ joinedAt: 'asc' }, { principalId: 'asc' }],
    });
    return memberships.map(toChannelMember);
  }

  async addMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    dto: AddChannelMemberDto,
    ctx: RequestContext,
  ): Promise<ChannelMemberView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_MANAGE,
      ctx,
    );
    await this.policy.requireActiveProjectMember(
      actor,
      access.scope,
      dto.principalId,
      PERMISSIONS.CHANNEL_MANAGE,
      'principal',
      ctx,
    );
    const existing = await this.prisma.channelMember.findUnique({
      where: { channelId_principalId: { channelId, principalId: dto.principalId } },
    });
    if (existing && existing.status === 'ACTIVE') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Principal is already an active channel member',
      );
    }
    const now = new Date();
    const membership = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.channelMember.upsert({
        where: { channelId_principalId: { channelId, principalId: dto.principalId } },
        create: {
          channelId,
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
        action: AUDIT_ACTIONS.CHANNEL_MEMBER_ADDED,
        resourceType: 'channel',
        resourceId: channelId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId: dto.principalId, reactivated: existing !== null },
      });
      return saved;
    });
    return toChannelMember(membership);
  }

  async removeMember(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    principalId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_MANAGE,
      ctx,
    );
    const existing = await this.prisma.channelMember.findUnique({
      where: { channelId_principalId: { channelId, principalId } },
    });
    if (!existing || existing.status !== 'ACTIVE') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Channel member not found');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.channelMember.update({
        where: { id: existing.id },
        data: { status: 'REMOVED', removedAt: new Date() },
      });
      await tx.subscription.deleteMany({ where: { channelId, principalId } });
      await this.audit.record({
        client: tx,
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.CHANNEL_MEMBER_REMOVED,
        resourceType: 'channel',
        resourceId: channelId,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { principalId },
      });
    });
  }

  async subscribe(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<SubscriptionView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_READ,
      ctx,
    );
    const existing = await this.prisma.subscription.findUnique({
      where: { channelId_principalId: { channelId, principalId: actor.principalId } },
    });
    if (existing) return toSubscription(existing);
    try {
      const subscription = await this.prisma.$transaction(async (tx) => {
        const created = await tx.subscription.create({
          data: { projectId, channelId, principalId: actor.principalId },
        });
        await this.audit.record({
          client: tx,
          organizationId: access.scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_CREATED,
          resourceType: 'channel',
          resourceId: channelId,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
        });
        return created;
      });
      return toSubscription(subscription);
    } catch (error) {
      // Concurrent first-time subscriptions race on the unique key; the loser
      // returns the winner's row so PUT stays idempotent without a second audit.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const concurrent = await this.prisma.subscription.findUnique({
          where: { channelId_principalId: { channelId, principalId: actor.principalId } },
        });
        if (concurrent) return toSubscription(concurrent);
      }
      throw error;
    }
  }

  async unsubscribe(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_READ,
      ctx,
    );
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.subscription.deleteMany({
        where: { channelId, principalId: actor.principalId },
      });
      if (removed.count > 0) {
        await this.audit.record({
          client: tx,
          organizationId: access.scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.CHANNEL_SUBSCRIPTION_DELETED,
          resourceType: 'channel',
          resourceId: channelId,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
        });
      }
    });
  }

  async listSubscriptions(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    ctx: RequestContext,
  ): Promise<SubscriptionView[]> {
    await this.policy.requireChannel(actor, projectId, channelId, PERMISSIONS.CHANNEL_READ, ctx);
    const subscriptions = await this.prisma.subscription.findMany({
      where: { channelId },
      orderBy: [{ createdAt: 'asc' }, { principalId: 'asc' }],
    });
    return subscriptions.map(toSubscription);
  }
}
