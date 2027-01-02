import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PERMISSIONS } from '@relayforge/ack-core';
import type { AuditEvent } from '@prisma/client';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  CurrentPrincipal,
  getRequestContext,
} from '../common/decorators/current-principal.decorator';
import { UuidPipe } from '../common/uuid.pipe';
import { PolicyService } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';
import { ListAuditQueryDto } from './dto/audit.dto';

@Controller('organizations')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly policy: PolicyService,
    private readonly prisma: PrismaService,
  ) {}

  @Get(':organizationId/audit-events')
  async list(
    @CurrentPrincipal() actor: AuthenticatedPrincipal,
    @Param('organizationId', UuidPipe) organizationId: string,
    @Query() query: ListAuditQueryDto,
    @Req() req: Request,
  ): Promise<{ items: AuditEvent[]; limit: number; offset: number }> {
    const ctx = getRequestContext(req);
    await this.policy.requireOrganization(actor, organizationId, PERMISSIONS.AUDIT_READ, ctx);
    if (query.projectId) {
      const project = await this.prisma.project.findFirst({
        where: { id: query.projectId, organizationId },
        select: { id: true },
      });
      if (!project) {
        return await this.policy.resourceNotFound(actor, {
          organizationId,
          // Never persist a foreign project id as the scope of an organization audit event.
          projectId: null,
          resourceType: 'project',
          resourceId: query.projectId,
          permission: PERMISSIONS.AUDIT_READ,
          requestId: ctx.requestId,
        });
      }
    }
    return this.audit.list({
      organizationId,
      projectId: query.projectId,
      action: query.action,
      outcome: query.outcome,
      ...(query.resourceType ? { resourceType: query.resourceType } : {}),
      ...(query.resourceId ? { resourceId: query.resourceId } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }
}
