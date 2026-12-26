import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIT_ACTIONS,
  INBOX_PAGE_DEFAULT_LIMIT,
  INBOX_PAGE_MAX_LIMIT,
  PERMISSIONS,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { toInboxEntry } from '../common/serializers';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ListInboxQueryDto } from './dto/inbox.dto';

export type InboxEntryView = ReturnType<typeof toInboxEntry>;

export interface InboxPage {
  items: InboxEntryView[];
  limit: number;
  offset: number;
  total: number;
}

const entryInclude = {
  message: { include: { artifacts: true } },
} satisfies Prisma.InboxEntryInclude;

type EntryWithMessage = Prisma.InboxEntryGetPayload<{ include: typeof entryInclude }>;

/**
 * Durable per-agent inbox (M3-03). Polling returns entries in creation order.
 * Receipt lifecycle mirrors the delivery state machine:
 * PENDING (delivered) -> ACKNOWLEDGED (agent received) -> PROCESSED (handled).
 * Acknowledge and process are idempotent; processing before acknowledging is a
 * conflict so delivery, receipt and handling stay separately observable.
 */
@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async list(
    actor: AuthenticatedPrincipal,
    query: ListInboxQueryDto,
    ctx: RequestContext,
  ): Promise<InboxPage> {
    await this.policy.requireAgentActor(actor, ctx);
    const limit = Math.min(query.limit ?? INBOX_PAGE_DEFAULT_LIMIT, INBOX_PAGE_MAX_LIMIT);
    const offset = query.offset ?? 0;
    const where: Prisma.InboxEntryWhereInput = {
      recipientPrincipalId: actor.principalId,
      ...(query.status ? { status: query.status } : {}),
      message: {
        project: {
          status: 'ACTIVE',
          memberships: { some: { principalId: actor.principalId, status: 'ACTIVE' } },
        },
      },
    };
    const entries = await this.prisma.inboxEntry.findMany({
      where,
      include: entryInclude,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // A delivered entry must not outlive the recipient's access to its target:
    // removed conversation/channel members (or re-joined members who can no
    // longer see older history) must not read the payload from the inbox.
    const readable = await this.filterReadable(actor, entries);
    return {
      items: readable.slice(offset, offset + limit).map(toInboxEntry),
      limit,
      offset,
      total: readable.length,
    };
  }

  private async filterReadable(
    actor: AuthenticatedPrincipal,
    entries: EntryWithMessage[],
  ): Promise<EntryWithMessage[]> {
    if (entries.length === 0) return [];
    const conversationIds = [
      ...new Set(
        entries
          .map((entry) => entry.message.conversationId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const channelIds = [
      ...new Set(
        entries.map((entry) => entry.message.channelId).filter((id): id is string => id !== null),
      ),
    ];
    const [conversationMembers, channelMembers, channels] = await Promise.all([
      conversationIds.length > 0
        ? this.prisma.conversationMember.findMany({
            where: {
              principalId: actor.principalId,
              conversationId: { in: conversationIds },
              status: 'ACTIVE',
            },
            select: { conversationId: true, joinedAt: true },
          })
        : Promise.resolve([]),
      channelIds.length > 0
        ? this.prisma.channelMember.findMany({
            where: {
              principalId: actor.principalId,
              channelId: { in: channelIds },
              status: 'ACTIVE',
            },
            select: { channelId: true },
          })
        : Promise.resolve([]),
      channelIds.length > 0
        ? this.prisma.channel.findMany({
            where: { id: { in: channelIds } },
            select: { id: true, projectId: true, status: true, type: true },
          })
        : Promise.resolve([]),
    ]);
    const conversationMap = new Map(
      conversationMembers.map((member) => [member.conversationId, member.joinedAt]),
    );
    const channelMemberIds = new Set(channelMembers.map((member) => member.channelId));
    const channelMap = new Map(channels.map((channel) => [channel.id, channel]));
    return entries.filter((entry) => {
      const message = entry.message;
      if (message.conversationId) {
        const joinedAt = conversationMap.get(message.conversationId);
        return Boolean(joinedAt && message.createdAt.getTime() >= joinedAt.getTime());
      }
      if (message.channelId) {
        const channel = channelMap.get(message.channelId);
        if (!channel || channel.status !== 'ACTIVE' || channel.projectId !== entry.projectId) {
          return false;
        }
        if (channel.type === 'PROJECT_PRIVATE') return channelMemberIds.has(channel.id);
        return true;
      }
      return false;
    });
  }

  private async findOwnEntry(
    actor: AuthenticatedPrincipal,
    entryId: string,
  ): Promise<EntryWithMessage> {
    const entry = await this.prisma.inboxEntry.findUnique({
      where: { id: entryId },
      include: entryInclude,
    });
    // Foreign entries are indistinguishable from missing ones (IDOR safe).
    if (!entry || entry.recipientPrincipalId !== actor.principalId) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Inbox entry not found');
    }
    return entry;
  }

  private async reload(entryId: string): Promise<EntryWithMessage> {
    return this.prisma.inboxEntry.findUniqueOrThrow({
      where: { id: entryId },
      include: entryInclude,
    });
  }

  async acknowledge(
    actor: AuthenticatedPrincipal,
    entryId: string,
    ctx: RequestContext,
  ): Promise<InboxEntryView> {
    await this.policy.requireAgentActor(actor, ctx);
    const entry = await this.findOwnEntry(actor, entryId);
    const access = await this.policy.requireMessageAccess(
      actor,
      entry.projectId,
      entry.messageId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    if (entry.status !== 'PENDING') {
      return toInboxEntry(entry);
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.inboxEntry.updateMany({
        where: { id: entry.id, status: 'PENDING' },
        data: { status: 'ACKNOWLEDGED', acknowledgedAt: now },
      });
      if (updated.count !== 1) return;
      await tx.delivery.updateMany({
        where: { id: entry.deliveryId, recipientPrincipalId: actor.principalId },
        data: { status: 'ACKNOWLEDGED', acknowledgedAt: now },
      });
      await this.audit.record({
        client: tx,
        organizationId: access.organizationId,
        projectId: entry.projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.DELIVERY_ACKNOWLEDGED,
        resourceType: 'inbox_entry',
        resourceId: entry.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { deliveryId: entry.deliveryId, messageId: entry.messageId },
      });
    });
    return toInboxEntry(await this.reload(entry.id));
  }

  async process(
    actor: AuthenticatedPrincipal,
    entryId: string,
    ctx: RequestContext,
  ): Promise<InboxEntryView> {
    await this.policy.requireAgentActor(actor, ctx);
    const entry = await this.findOwnEntry(actor, entryId);
    const access = await this.policy.requireMessageAccess(
      actor,
      entry.projectId,
      entry.messageId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    if (entry.status === 'PROCESSED') {
      return toInboxEntry(entry);
    }
    if (entry.status === 'PENDING') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Inbox entry must be acknowledged before it can be processed',
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.inboxEntry.updateMany({
        where: { id: entry.id, status: 'ACKNOWLEDGED' },
        data: { status: 'PROCESSED', processedAt: now },
      });
      if (updated.count !== 1) return;
      await tx.delivery.updateMany({
        where: { id: entry.deliveryId, recipientPrincipalId: actor.principalId },
        data: { status: 'PROCESSED', processedAt: now },
      });
      await this.audit.record({
        client: tx,
        organizationId: access.organizationId,
        projectId: entry.projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.DELIVERY_PROCESSED,
        resourceType: 'inbox_entry',
        resourceId: entry.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { deliveryId: entry.deliveryId, messageId: entry.messageId },
      });
    });
    const current = await this.reload(entry.id);
    if (current.status !== 'PROCESSED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Inbox entry must be acknowledged before it can be processed',
      );
    }
    return toInboxEntry(current);
  }
}
