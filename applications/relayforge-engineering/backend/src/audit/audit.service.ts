import { Injectable, Logger } from '@nestjs/common';
import {
  type Prisma,
  type AuditEvent,
  type AuditOutcome,
  type PrincipalKind,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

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
            input.metadata === undefined || input.metadata === null
              ? undefined
              : (input.metadata as Prisma.InputJsonValue),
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
