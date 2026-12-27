import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AUDIT_ACTIONS, PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { DefectCase } from '@prisma/client';
import {
  DEFECT_CLASSIFIABLE_STATUSES,
  DEFECT_VERDICT_STATUS,
  ENGINEERING_AUDIT_ACTIONS,
  ENGINEERING_PERMISSIONS,
  isAllowedDefectTransition,
  type DefectCaseStatus,
} from '@relayforge/engineering-domain';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AddDefectEvidenceDto,
  ClassifyDefectCaseDto,
  CreateDefectCaseDto,
  ListDefectCasesQueryDto,
  TransitionDefectCaseDto,
  UpdateDefectCaseDto,
} from './dto/defect.dto';

export interface DefectCaseView {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  severity: string | null;
  status: DefectCaseStatus;
  workItemId: string | null;
  createdByPrincipalId: string;
  classification: {
    verdict: string;
    rationale: string;
    evidenceArtifactIds: string[];
    classifiedByPrincipalId: string | null;
    classifiedAt: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface DefectEvidenceView {
  artifactId: string;
  note: string | null;
  submittedByPrincipalId: string;
  createdAt: string;
  artifact: {
    id: string;
    name: string;
    artifactType: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    status: string;
  } | null;
}

export interface DefectCaseDetailView extends DefectCaseView {
  evidence: DefectEvidenceView[];
}

/**
 * RelayForge Engineering Pack — DefectCase service (M6-01..M6-03).
 *
 * Domain-owned logic: suspected-defect creation (always linked to an ACK
 * WorkItem), the M6 status machine, evidence-set attachment (only AVAILABLE,
 * readable Artifacts), and auditable classification with mandatory rationale
 * and evidence references. Domain tables are never read or written by ACK
 * modules.
 */
@Injectable()
export class DefectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateDefectCaseDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<DefectCaseDetailView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PERMISSIONS.DEFECT_CREATE,
      ctx,
    );
    const defectCaseId = randomUUID();
    return this.idempotency.execute<DefectCaseDetailView>({
      actor,
      scope: 'POST /projects/:projectId/defect-cases',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        const domainRef = { type: 'relayforge.engineering.defect-case', id: defectCaseId };
        const workItem = await tx.workItem.create({
          data: {
            projectId,
            title: dto.title,
            description: dto.description ?? null,
            priority: 'NORMAL',
            domainRef,
            createdByPrincipalId: actor.principalId,
          },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.WORK_ITEM_CREATED,
          resourceType: 'work_item',
          resourceId: workItem.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: { priority: workItem.priority, assigneePrincipalId: null, domainRef },
        });
        const created = await tx.defectCase.create({
          data: {
            id: defectCaseId,
            projectId,
            title: dto.title,
            description: dto.description ?? null,
            severity: dto.severity ?? null,
            status: 'SUSPECTED',
            workItemId: workItem.id,
            createdByPrincipalId: actor.principalId,
          },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED,
          resourceType: 'defect_case',
          resourceId: created.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            title: created.title,
            severity: created.severity,
            workItemId: created.workItemId,
          },
        });
        const view = this.toDetail(created, []);
        return { result: view, response: view };
      },
    });
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListDefectCasesQueryDto,
    ctx: RequestContext,
  ): Promise<DefectCaseView[]> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PERMISSIONS.DEFECT_READ,
      ctx,
    );
    const rows = await this.prisma.defectCase.findMany({
      where: {
        projectId: scope.project.id,
        ...(query.status ? { status: query.status } : {}),
        ...(query.severity ? { severity: query.severity } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.toView(row));
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    ctx: RequestContext,
  ): Promise<DefectCaseDetailView> {
    const { defectCase } = await this.requireDefectCase(
      actor,
      projectId,
      defectCaseId,
      ENGINEERING_PERMISSIONS.DEFECT_READ,
      ctx,
    );
    return this.detail(defectCase);
  }

  async update(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    dto: UpdateDefectCaseDto,
    ctx: RequestContext,
  ): Promise<DefectCaseDetailView> {
    const { scope, defectCase } = await this.requireDefectCase(
      actor,
      projectId,
      defectCaseId,
      ENGINEERING_PERMISSIONS.DEFECT_MANAGE,
      ctx,
    );
    const fields: string[] = [];
    if (dto.title !== undefined) fields.push('title');
    if (dto.description !== undefined) fields.push('description');
    if (dto.severity !== undefined) fields.push('severity');
    if (fields.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'At least one of title, description or severity must be provided',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.defectCase.update({
        where: { id: defectCase.id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.severity !== undefined ? { severity: dto.severity } : {}),
        },
      });
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_UPDATED,
        resourceType: 'defect_case',
        resourceId: row.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { fields },
      });
      return row;
    });
    return this.detail(updated);
  }

  async transition(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    dto: TransitionDefectCaseDto,
    ctx: RequestContext,
  ): Promise<DefectCaseDetailView> {
    const { scope, defectCase } = await this.requireDefectCase(
      actor,
      projectId,
      defectCaseId,
      ENGINEERING_PERMISSIONS.DEFECT_MANAGE,
      ctx,
    );
    if (!isAllowedDefectTransition(defectCase.status, dto.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Defect case cannot transition from ${defectCase.status} to ${dto.status}`,
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.defectCase.updateMany({
        where: { id: defectCase.id, status: defectCase.status },
        data: { status: dto.status },
      });
      if (changed.count !== 1) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Defect case status changed concurrently',
        );
      }
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_AUDIT_ACTIONS.DEFECT_STATUS_CHANGED,
        resourceType: 'defect_case',
        resourceId: defectCase.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { from: defectCase.status, to: dto.status, note: dto.note ?? null },
      });
      return tx.defectCase.findUniqueOrThrow({ where: { id: defectCase.id } });
    });
    return this.detail(updated);
  }

  async addEvidence(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    dto: AddDefectEvidenceDto,
    ctx: RequestContext,
  ): Promise<DefectCaseDetailView> {
    const { scope, defectCase } = await this.requireDefectCase(
      actor,
      projectId,
      defectCaseId,
      ENGINEERING_PERMISSIONS.DEFECT_MANAGE,
      ctx,
    );
    const uniqueIds = [...new Set(dto.artifactIds)];
    const artifacts = await this.prisma.artifact.findMany({
      where: { id: { in: uniqueIds }, projectId, status: 'AVAILABLE' },
      select: { id: true },
    });
    const allowed = await this.policy.filterAllowedResources(
      projectId,
      'artifact',
      artifacts.map((artifact) => artifact.id),
      PERMISSIONS.ARTIFACT_READ,
      actor.principalId,
    );
    const invalid = uniqueIds.filter((id) => !allowed.has(id));
    if (invalid.length > 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'artifactIds must reference available artifacts in this project that the caller may read',
        { artifactIds: invalid },
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.defectCaseEvidence.createMany({
        data: uniqueIds.map((artifactId) => ({
          projectId,
          defectCaseId: defectCase.id,
          artifactId,
          note: dto.note ?? null,
          submittedByPrincipalId: actor.principalId,
        })),
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_AUDIT_ACTIONS.DEFECT_EVIDENCE_ADDED,
          resourceType: 'defect_case',
          resourceId: defectCase.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            artifactIds: uniqueIds,
            addedCount: created.count,
            note: dto.note ?? null,
          },
        });
      }
    });
    const current = await this.prisma.defectCase.findUniqueOrThrow({
      where: { id: defectCase.id },
    });
    return this.detail(current);
  }

  async classify(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    dto: ClassifyDefectCaseDto,
    ctx: RequestContext,
  ): Promise<DefectCaseDetailView> {
    const { scope, defectCase } = await this.requireDefectCase(
      actor,
      projectId,
      defectCaseId,
      ENGINEERING_PERMISSIONS.DEFECT_CLASSIFY,
      ctx,
    );
    if (!DEFECT_CLASSIFIABLE_STATUSES.includes(defectCase.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Defect case in status ${defectCase.status} cannot be classified`,
      );
    }
    const evidenceIds = [...new Set(dto.evidenceArtifactIds ?? [])];
    if (dto.verdict !== 'NEED_MORE_EVIDENCE' && evidenceIds.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'evidenceArtifactIds must reference at least one evidence artifact for this verdict',
      );
    }
    if (evidenceIds.length > 0) {
      const links = await this.prisma.defectCaseEvidence.findMany({
        where: { projectId, defectCaseId: defectCase.id, artifactId: { in: evidenceIds } },
        select: { artifactId: true },
      });
      const linked = new Set(links.map((link) => link.artifactId));
      const missing = evidenceIds.filter((id) => !linked.has(id));
      if (missing.length > 0) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'evidenceArtifactIds must be part of this defect case evidence set',
          { artifactIds: missing },
        );
      }
    }
    const nextStatus = DEFECT_VERDICT_STATUS[dto.verdict];
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.defectCase.updateMany({
        where: { id: defectCase.id, status: defectCase.status },
        data: {
          status: nextStatus,
          classificationVerdict: dto.verdict,
          classificationRationale: dto.rationale,
          classificationEvidenceArtifactIds: evidenceIds,
          classifiedByPrincipalId: actor.principalId,
          classifiedAt: now,
        },
      });
      if (changed.count !== 1) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Defect case state changed concurrently',
        );
      }
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED,
        resourceType: 'defect_case',
        resourceId: defectCase.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          verdict: dto.verdict,
          status: nextStatus,
          rationale: dto.rationale,
          evidenceArtifactIds: evidenceIds,
          fromStatus: defectCase.status,
        },
      });
      return tx.defectCase.findUniqueOrThrow({ where: { id: defectCase.id } });
    });
    return this.detail(updated);
  }

  private async requireDefectCase(
    actor: AuthenticatedPrincipal,
    projectId: string,
    defectCaseId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; defectCase: DefectCase }> {
    const scope = await this.policy.requireProject(actor, projectId, permission, ctx);
    const defectCase = await this.prisma.defectCase.findFirst({
      where: { id: defectCaseId, projectId: scope.project.id },
    });
    if (!defectCase) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'defect_case',
        resourceId: defectCaseId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, defectCase };
  }

  private toView(defectCase: DefectCase): DefectCaseView {
    const verdict = defectCase.classificationVerdict;
    const rawEvidenceIds = defectCase.classificationEvidenceArtifactIds;
    const classification = verdict
      ? {
          verdict,
          rationale: defectCase.classificationRationale ?? '',
          evidenceArtifactIds: Array.isArray(rawEvidenceIds)
            ? rawEvidenceIds.filter((id): id is string => typeof id === 'string')
            : [],
          classifiedByPrincipalId: defectCase.classifiedByPrincipalId,
          classifiedAt: defectCase.classifiedAt ? defectCase.classifiedAt.toISOString() : null,
        }
      : null;
    return {
      id: defectCase.id,
      projectId: defectCase.projectId,
      title: defectCase.title,
      description: defectCase.description,
      severity: defectCase.severity,
      status: defectCase.status,
      workItemId: defectCase.workItemId,
      createdByPrincipalId: defectCase.createdByPrincipalId,
      classification,
      createdAt: defectCase.createdAt.toISOString(),
      updatedAt: defectCase.updatedAt.toISOString(),
    };
  }

  private toDetail(defectCase: DefectCase, evidence: DefectEvidenceView[]): DefectCaseDetailView {
    return { ...this.toView(defectCase), evidence };
  }

  private async detail(defectCase: DefectCase): Promise<DefectCaseDetailView> {
    const rows = await this.prisma.defectCaseEvidence.findMany({
      where: { projectId: defectCase.projectId, defectCaseId: defectCase.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const artifactIds = [...new Set(rows.map((row) => row.artifactId))];
    const artifacts = artifactIds.length
      ? await this.prisma.artifact.findMany({
          where: { id: { in: artifactIds } },
          select: {
            id: true,
            name: true,
            artifactType: true,
            contentType: true,
            sizeBytes: true,
            sha256: true,
            status: true,
          },
        })
      : [];
    const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
    const evidence: DefectEvidenceView[] = rows.map((row) => ({
      artifactId: row.artifactId,
      note: row.note,
      submittedByPrincipalId: row.submittedByPrincipalId,
      createdAt: row.createdAt.toISOString(),
      artifact: byId.get(row.artifactId) ?? null,
    }));
    return this.toDetail(defectCase, evidence);
  }
}
