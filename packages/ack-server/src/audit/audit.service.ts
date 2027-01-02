import { Injectable, Logger } from '@nestjs/common';
import {
  type Prisma,
  type AuditEvent,
  type AuditOutcome,
  type PrincipalKind,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { currentSpanContext, currentTraceId } from '../common/trace-context';

export interface AuditRecordInput {
  /** Optional transaction client so events commit atomically with the mutation they describe. */
  client?: Prisma.TransactionClient;
  organizationId?: string | null;
  projectId?: string | null;
  actorPrincipalId?: string | null;
  actorKind?: PrincipalKind | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  outcome: AuditOutcome;
  requestId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface AuditListFilter {
  organizationId: string;
  projectId?: string;
  action?: string;
  outcome?: AuditOutcome;
  resourceType?: string;
  resourceId?: string;
  limit: number;
  offset: number;
}

/**
 * Append-only audit trail. Audit failures are logged but never break the
 * request path; no secrets or sensitive payloads may be written here.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditRecordInput): Promise<void> {
    try {
      const client = input.client ?? this.prisma;
      const traceId = currentTraceId();
      const spanTraceId = currentSpanContext()?.traceId;
      // ADR-0013/RF-014: every request-scoped audit event carries its trace ids
      // in metadata (never in credentials/payloads) so HTTP -> outbox -> worker
      // actions can be correlated. When a caller supplied a legacy x-trace-id
      // that differs from the W3C trace id, both are recorded so spans and
      // audit rows remain joinable. Events without metadata stay metadata-less.
      const metadata =
        input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
          ? {
              ...(input.metadata as Record<string, unknown>),
              ...(traceId && !('traceId' in input.metadata) ? { traceId } : {}),
              ...(spanTraceId && spanTraceId !== traceId && !('otelTraceId' in input.metadata)
                ? { otelTraceId: spanTraceId }
                : {}),
            }
          : input.metadata;
      await client.auditEvent.create({
        data: {
          organizationId: input.organizationId ?? null,
          projectId: input.projectId ?? null,
          actorPrincipalId: input.actorPrincipalId ?? null,
          actorKind: input.actorKind ?? null,
          action: input.action,
          resourceType: input.resourceType ?? null,
          resourceId: input.resourceId ?? null,
          outcome: input.outcome,
          requestId: input.requestId ?? null,
          metadata:
            metadata === undefined || metadata === null
              ? undefined
              : (metadata as Prisma.InputJsonValue),
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to record audit event "${input.action}"`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async list(
    filter: AuditListFilter,
  ): Promise<{ items: AuditEvent[]; limit: number; offset: number }> {
    const where: Prisma.AuditEventWhereInput = {
      organizationId: filter.organizationId,
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      ...(filter.action ? { action: filter.action } : {}),
      ...(filter.outcome ? { outcome: filter.outcome } : {}),
      ...(filter.resourceType ? { resourceType: filter.resourceType } : {}),
      ...(filter.resourceId ? { resourceId: filter.resourceId } : {}),
    };
    const items = await this.prisma.auditEvent.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit,
      skip: filter.offset,
    });
    return { items, limit: filter.limit, offset: filter.offset };
  }
}
