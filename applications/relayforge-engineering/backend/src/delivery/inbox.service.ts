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
  nextCursor: string | null;
  hasMore: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator <= 0) {
    throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'cursor is invalid');
  }
  const createdAt = new Date(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !UUID_PATTERN.test(id)) {
    throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'cursor is invalid');
  }
  return { createdAt, id };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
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
    const offset = query.cursor ? 0 : (query.offset ?? 0);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    // RF-009: tenant/project membership, conversation membership + join-time
    // history rule and channel visibility are all evaluated inside PostgreSQL.
    // Ordering is a stable (created_at, id) keyset so cursor pages never skip
    // or duplicate rows while new messages are being delivered.
    const aclConditions: Prisma.Sql[] = [
      Prisma.sql`ie."recipient_principal_id" = ${actor.principalId}::uuid`,
      Prisma.sql`p."status"::text = 'ACTIVE'`,
      Prisma.sql`m."project_id" = p."id"`,
      Prisma.sql`EXISTS (
        SELECT 1 FROM "project_memberships" pm
        WHERE pm."project_id" = p."id"
          AND pm."principal_id" = ${actor.principalId}::uuid
          AND pm."status"::text = 'ACTIVE'
      )`,
      Prisma.sql`(
        (m."conversation_id" IS NOT NULL
          AND cm."conversation_id" IS NOT NULL
          AND m."created_at" >= cm."joined_at")
        OR
        (m."channel_id" IS NOT NULL
          AND c."id" IS NOT NULL
          AND c."status"::text = 'ACTIVE'
          AND c."project_id" = m."project_id"
          AND (c."type"::text <> 'PROJECT_PRIVATE' OR chm."channel_id" IS NOT NULL))
      )`,
    ];
    if (query.status) {
      aclConditions.push(Prisma.sql`ie."status"::text = ${query.status}`);
    }
    const pageConditions = [...aclConditions];
    if (cursor) {
      pageConditions.push(
        Prisma.sql`(ie."created_at", ie."id") > (${cursor.createdAt.toISOString()}::timestamp, ${cursor.id}::uuid)`,
      );
    }
    const joins = Prisma.sql`
      FROM "inbox_entries" ie
      JOIN "messages" m ON m."id" = ie."message_id"
      JOIN "projects" p ON p."id" = m."project_id"
      LEFT JOIN "conversation_members" cm
        ON cm."conversation_id" = m."conversation_id"
        AND cm."principal_id" = ${actor.principalId}::uuid
        AND cm."status"::text = 'ACTIVE'
      LEFT JOIN "channels" c ON c."id" = m."channel_id"
      LEFT JOIN "channel_members" chm
        ON chm."channel_id" = m."channel_id"
        AND chm."principal_id" = ${actor.principalId}::uuid
        AND chm."status"::text = 'ACTIVE'
    `;
    const where = Prisma.sql`WHERE ${Prisma.join(pageConditions, ' AND ')}`;
    const legacyOffset = !cursor && offset > 0 ? Prisma.sql`OFFSET ${offset}` : Prisma.empty;
    const pageRows = await this.prisma.$queryRaw<{ id: string; createdAt: Date }[]>`
      SELECT ie."id"::text AS id, ie."created_at" AS "createdAt"
      ${joins}
      ${where}
      ORDER BY ie."created_at" ASC, ie."id" ASC
      LIMIT ${limit + 1}
      ${legacyOffset}
    `;
    const hasMore = pageRows.length > limit;
    const pageIds = pageRows.slice(0, limit).map((row) => row.id);
    const entries =
      pageIds.length > 0
        ? await this.prisma.inboxEntry.findMany({
            where: { id: { in: pageIds } },
            include: entryInclude,
          })
        : [];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const items = pageIds
      .map((id) => byId.get(id))
      .filter((entry): entry is EntryWithMessage => Boolean(entry))
      .map(toInboxEntry);
    const countRows = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS total
      ${joins}
      WHERE ${Prisma.join(aclConditions, ' AND ')}
    `;
    const total = countRows[0]?.total ?? 0;
    const lastRow = pageRows[Math.min(limit, pageRows.length) - 1];
    return {
      items,
      limit,
      offset,
      total,
      nextCursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
      hasMore,
    };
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
