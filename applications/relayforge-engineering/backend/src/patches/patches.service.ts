import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { PERMISSIONS } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { PatchProposal, Prisma, VerificationRun } from '@prisma/client';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  ENGINEERING_PATCH_PERMISSIONS,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  PATCH_ARTIFACT_TYPE,
  PATCH_OPEN_STATUSES,
  TEST_REPORT_ARTIFACT_TYPE,
  TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO,
  TEST_REPORT_MAX_BYTES,
  validateTestReport,
  type PatchProposalStatus,
  type VerificationStatus,
} from '@relayforge/engineering-domain';
import {
  attestationRequired,
  verifyRunnerAttestation,
  type VerifiedRunnerAttestation,
} from './attestation';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { toDecision } from '../common/serializers';
import { recordVerification } from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../artifacts/storage/object-storage';
import { GitHubService } from './github/github.service';
import type {
  CompleteVerificationDto,
  CreatePatchProposalDto,
  CreateVerificationDto,
  ListPatchProposalsQueryDto,
} from './dto/patch.dto';

export interface PatchProposalView {
  id: string;
  projectId: string;
  defectCaseId: string;
  workItemId: string | null;
  authorPrincipalId: string;
  repository: string;
  pullRequestNumber: number | null;
  targetBranch: string;
  baseCommit: string;
  headSha: string;
  patchArtifactId: string;
  patchArtifactSha256: string | null;
  summary: string;
  riskNotes: string | null;
  status: PatchProposalStatus;
  supersedesPatchId: string | null;
  mergedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationAttestationView {
  issuer: string;
  workflow: string;
  runId: string;
  headSha: string;
  reportSha256: string;
  issuedAt: string;
  verifiedAt: string;
}

export interface VerificationRunView {
  id: string;
  projectId: string;
  patchProposalId: string;
  verifierPrincipalId: string;
  status: VerificationStatus;
  headSha: string | null;
  reportArtifactId: string | null;
  reportSha256: string | null;
  summary: string | null;
  environment: Record<string, unknown> | null;
  attestation: VerificationAttestationView | null;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PatchProposalDetailView extends PatchProposalView {
  verifications: VerificationRunView[];
  mergeAuthorizations: ReturnType<typeof toDecision>[];
}

const MAX_ENVIRONMENT_BYTES = 4096;

/**
 * Engineering Pack — PatchProposal and independent VerificationRun (M7-01/02).
 *
 * - Only a CONFIRMED DefectCase can receive a patch proposal.
 * - The patch is an AVAILABLE `relayforge.engineering.patch` Artifact readable
 *   by the proposer; classification stays immutable and is never reopened.
 * - A verifier may never be the patch author, and PASSED/FAILED results must be
 *   backed by a readable structured `relayforge.engineering.test-report`
 *   Artifact whose report matches the exact head SHA under verification.
 */
@Injectable()
export class PatchesService {
  private readonly logger = new Logger(PatchesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly github: GitHubService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreatePatchProposalDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<PatchProposalDetailView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PATCH_PERMISSIONS.PATCH_MANAGE,
      ctx,
    );
    const defectCase = await this.prisma.defectCase.findFirst({
      where: { id: dto.defectCaseId, projectId: scope.project.id },
    });
    if (!defectCase) {
      return this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'defect_case',
        resourceId: dto.defectCaseId,
        permission: ENGINEERING_PATCH_PERMISSIONS.PATCH_MANAGE,
        requestId: ctx.requestId,
      });
    }
    if (defectCase.status !== 'CONFIRMED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Patch proposals require a CONFIRMED defect case (current: ${defectCase.status})`,
      );
    }
    const patchArtifact = await this.assertReadableArtifact(
      actor,
      projectId,
      dto.patchArtifactId,
      PATCH_ARTIFACT_TYPE,
      'patchArtifactId',
      'patchArtifactId must reference an available relayforge.engineering.patch artifact in this project that the caller may read',
    );
    if (dto.supersedesPatchId) {
      const previous = await this.prisma.patchProposal.findFirst({
        where: { id: dto.supersedesPatchId, projectId: scope.project.id },
      });
      if (!previous) {
        return this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId: scope.project.id,
          resourceType: 'patch_proposal',
          resourceId: dto.supersedesPatchId,
          permission: ENGINEERING_PATCH_PERMISSIONS.PATCH_MANAGE,
          requestId: ctx.requestId,
        });
      }
      if (previous.defectCaseId !== defectCase.id) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'supersedesPatchId must belong to the same defect case',
        );
      }
      if (!PATCH_OPEN_STATUSES.includes(previous.status)) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `Only an open patch proposal can be superseded (current: ${previous.status})`,
        );
      }
    }
    const patchId = randomUUID();
    const created = await this.idempotency.execute<PatchProposalDetailView>({
      actor,
      scope: 'POST /projects/:projectId/patch-proposals',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        if (dto.supersedesPatchId) {
          const superseded = await tx.patchProposal.updateMany({
            where: {
              id: dto.supersedesPatchId,
              projectId,
              status: { in: [...PATCH_OPEN_STATUSES] },
            },
            data: { status: 'SUPERSEDED' },
          });
          if (superseded.count !== 1) {
            throw apiError(
              HttpStatus.CONFLICT,
              ERROR_CODES.CONFLICT,
              'Patch proposal was superseded concurrently',
            );
          }
          const expiredDecisions = await tx.decision.updateMany({
            where: {
              projectId,
              resourceType: 'patch_proposal',
              resourceId: dto.supersedesPatchId,
              decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
              status: { in: ['PENDING', 'APPROVED'] },
            },
            data: {
              status: 'EXPIRED',
              resolutionNote: `Patch proposal ${patchId} superseded this proposal`,
            },
          });
          await this.audit.record({
            client: tx,
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_SUPERSEDED,
            resourceType: 'patch_proposal',
            resourceId: dto.supersedesPatchId as string,
            outcome: 'SUCCESS',
            requestId: ctx.requestId,
            metadata: {
              supersededByPatchId: patchId,
              invalidatedMergeAuthorizations: expiredDecisions.count,
            },
          });
        }
        const row = await tx.patchProposal.create({
          data: {
            id: patchId,
            projectId,
            defectCaseId: defectCase.id,
            workItemId: defectCase.workItemId,
            authorPrincipalId: actor.principalId,
            repository: dto.repository,
            pullRequestNumber: dto.pullRequestNumber ?? null,
            targetBranch: dto.targetBranch,
            baseCommit: dto.baseCommit,
            headSha: dto.headSha,
            patchArtifactId: dto.patchArtifactId,
            summary: dto.summary.trim(),
            riskNotes: dto.riskNotes?.trim() ?? null,
            status: 'PROPOSED',
            supersedesPatchId: dto.supersedesPatchId ?? null,
          },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_PROPOSED,
          resourceType: 'patch_proposal',
          resourceId: row.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            defectCaseId: row.defectCaseId,
            workItemId: row.workItemId,
            patchArtifactId: row.patchArtifactId,
            repository: row.repository,
            pullRequestNumber: row.pullRequestNumber,
            targetBranch: row.targetBranch,
            baseCommit: row.baseCommit,
            headSha: row.headSha,
            supersedesPatchId: row.supersedesPatchId,
          },
        });
        const view: PatchProposalDetailView = {
          ...this.toView(row, patchArtifact.sha256),
          verifications: [],
          mergeAuthorizations: [],
        };
        return { result: view, response: view };
      },
    });
    if (dto.supersedesPatchId && created.id === patchId) {
      const previous = await this.prisma.patchProposal.findUnique({
        where: { id: dto.supersedesPatchId },
      });
      if (previous) {
        await this.bestEffortRevokeStatus(
          previous,
          'Superseded by a newer patch proposal',
          ctx.requestId,
        );
      }
    }
    return created;
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListPatchProposalsQueryDto,
    ctx: RequestContext,
  ): Promise<PatchProposalView[]> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PATCH_PERMISSIONS.PATCH_READ,
      ctx,
    );
    const rows = await this.prisma.patchProposal.findMany({
      where: {
        projectId: scope.project.id,
        ...(query.defectCaseId ? { defectCaseId: query.defectCaseId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { verifications: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
    });
    const artifactIds = [...new Set(rows.map((row) => row.patchArtifactId))];
    const artifacts = await this.loadArtifactDigests(scope.project.id, artifactIds);
    return rows.map((row) => this.toView(row, artifacts.get(row.patchArtifactId) ?? null));
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    ctx: RequestContext,
  ): Promise<PatchProposalDetailView> {
    const { patch } = await this.requirePatch(
      actor,
      projectId,
      patchId,
      ENGINEERING_PATCH_PERMISSIONS.PATCH_READ,
      ctx,
    );
    return this.detailFor(patch, actor);
  }

  async createVerification(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    dto: CreateVerificationDto,
    ctx: RequestContext,
  ): Promise<VerificationRunView> {
    return withSpan(
      'verification.start',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.patch_proposal_id': patchId,
        },
      },
      async (span) => {
        const view = await this.createVerificationRun(actor, projectId, patchId, dto, ctx);
        span.setAttribute('relayforge.verification_run_id', view.id);
        span.setAttribute('relayforge.outcome', view.status);
        return view;
      },
    );
  }

  private async createVerificationRun(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    dto: CreateVerificationDto,
    ctx: RequestContext,
  ): Promise<VerificationRunView> {
    const { scope, patch } = await this.requirePatch(
      actor,
      projectId,
      patchId,
      ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
      ctx,
    );
    if (!PATCH_OPEN_STATUSES.includes(patch.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Patch proposal in status ${patch.status} cannot be verified`,
      );
    }
    await this.assertNotAuthor(
      actor,
      scope,
      patch,
      ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
      ctx,
      'Patch authors cannot verify their own patch proposal',
    );
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.verificationRun.create({
        data: {
          id: randomUUID(),
          projectId,
          patchProposalId: patch.id,
          verifierPrincipalId: actor.principalId,
          status: 'PENDING',
        },
      });
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.VERIFICATION_REQUESTED,
        resourceType: 'verification_run',
        resourceId: created.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          patchProposalId: patch.id,
          headSha: patch.headSha,
          note: dto.note ?? null,
        },
      });
      return created;
    });
    return this.toVerificationView(row, null);
  }

  async completeVerification(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    verificationId: string,
    dto: CompleteVerificationDto,
    ctx: RequestContext,
  ): Promise<VerificationRunView> {
    const startedAt = performance.now();
    return withSpan(
      'verification.complete',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.patch_proposal_id': patchId,
          'relayforge.verification_run_id': verificationId,
          'relayforge.verification_status': dto.status,
        },
      },
      async (span) => {
        try {
          const view = await this.completeVerificationRun(
            actor,
            projectId,
            patchId,
            verificationId,
            dto,
            ctx,
          );
          const durationSeconds = Math.max(
            0,
            view.completedAt
              ? (new Date(view.completedAt).getTime() - new Date(view.startedAt).getTime()) / 1000
              : (performance.now() - startedAt) / 1000,
          );
          span.setAttribute('relayforge.outcome', view.status);
          span.setAttribute('relayforge.verification_duration_seconds', durationSeconds);
          recordVerification(view.status, durationSeconds);
          return view;
        } catch (error) {
          span.setAttribute('relayforge.outcome', 'error');
          throw error;
        }
      },
    );
  }

  private async completeVerificationRun(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    verificationId: string,
    dto: CompleteVerificationDto,
    ctx: RequestContext,
  ): Promise<VerificationRunView> {
    const { scope, patch } = await this.requirePatch(
      actor,
      projectId,
      patchId,
      ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
      ctx,
    );
    const run = await this.prisma.verificationRun.findFirst({
      where: { id: verificationId, projectId, patchProposalId: patch.id },
    });
    if (!run) {
      return this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'verification_run',
        resourceId: verificationId,
        permission: ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
        requestId: ctx.requestId,
      });
    }
    if (run.verifierPrincipalId !== actor.principalId) {
      return this.policy.deny(actor, {
        permission: ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
        reason: 'EXECUTION_OWNER_REQUIRED',
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'verification_run',
        resourceId: run.id,
        requestId: ctx.requestId,
        message: 'Only the verifier who started the run may record its result',
      });
    }
    if (!PATCH_OPEN_STATUSES.includes(patch.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Patch proposal in status ${patch.status} cannot be verified`,
      );
    }
    if (run.status !== 'PENDING') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Verification run has already been completed',
      );
    }
    await this.assertNotAuthor(
      actor,
      scope,
      patch,
      ENGINEERING_PATCH_PERMISSIONS.VERIFICATION_MANAGE,
      ctx,
      'Patch authors cannot record verification results for their own patch',
    );
    let reportArtifact: {
      id: string;
      sha256: string;
      storageKey: string;
      sizeBytes: number;
    } | null = null;
    let environment: Prisma.InputJsonValue | undefined;
    const requireReport = dto.status === 'PASSED' || dto.status === 'FAILED';
    if (requireReport && !dto.reportArtifactId) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'reportArtifactId is required for PASSED or FAILED verification results',
      );
    }
    if (dto.reportArtifactId) {
      reportArtifact = await this.loadStructuredArtifact(
        actor,
        projectId,
        dto.reportArtifactId,
        'reportArtifactId',
      );
    }
    let reportSummary: Record<string, unknown> | null = null;
    if (reportArtifact) {
      const bytes = await this.storage.getObjectBuffer(
        reportArtifact.storageKey,
        TEST_REPORT_MAX_BYTES,
      );
      if (!bytes) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'reportArtifactId object is missing from object storage',
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'report artifact must contain valid JSON',
        );
      }
      if (dto.status === 'ERROR') {
        if (dto.environment !== undefined) environment = this.assertEnvironment(dto.environment);
      } else {
        const validation = validateTestReport(parsed, patch.headSha, {
          verificationRunId: run.id,
          maxSkippedRatio: this.maxSkippedRatio(),
        });
        if (!validation.ok) {
          throw apiError(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            'Test report failed server-side validation',
            { issues: validation.issues },
          );
        }
        const expectedReportStatus = dto.status === 'PASSED' ? 'passed' : 'failed';
        if (validation.report.status !== expectedReportStatus) {
          throw apiError(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            `Test report status "${validation.report.status}" does not match verification result ${dto.status}`,
          );
        }
        reportSummary = {
          tests: validation.report.tests,
          reportStatus: validation.report.status,
          patchHeadSha: validation.report.patchHeadSha,
          verificationRunId: validation.report.verificationRunId,
          suite: validation.report.suite,
          skippedRatio:
            validation.report.tests.total > 0
              ? validation.report.tests.skipped / validation.report.tests.total
              : 0,
        };
        const baseEnv: Record<string, unknown> = {
          os: validation.report.environment.os,
          runtime: validation.report.environment.runtime,
        };
        environment = {
          ...baseEnv,
          ...(dto.environment !== undefined
            ? (this.assertEnvironment(dto.environment) as Record<string, unknown>)
            : {}),
        } as Prisma.InputJsonValue;
      }
    } else if (dto.environment !== undefined) {
      environment = this.assertEnvironment(dto.environment);
    }
    let verifiedAttestation: VerifiedRunnerAttestation | null = null;
    const now = new Date();
    if (dto.attestation !== undefined) {
      if (!reportArtifact || dto.status === 'ERROR') {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'attestation requires a report artifact (PASSED or FAILED verification results)',
        );
      }
      const check = verifyRunnerAttestation(dto.attestation, {
        verificationRunId: run.id,
        headSha: patch.headSha,
        reportSha256: reportArtifact.sha256,
        repository: patch.repository,
        now,
      });
      if (!check.ok) {
        await this.audit.record({
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.VERIFICATION_ATTESTATION_REJECTED,
          resourceType: 'verification_run',
          resourceId: run.id,
          outcome: 'FAILURE',
          requestId: ctx.requestId,
          metadata: { issues: check.issues.slice(0, 10) },
        });
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'Runner attestation failed verification',
          { issues: check.issues },
        );
      }
      verifiedAttestation = check.result;
    }
    if (
      attestationRequired() &&
      (dto.status === 'PASSED' || dto.status === 'FAILED') &&
      !verifiedAttestation
    ) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'A verified runner attestation is required by verification policy for PASSED/FAILED results',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      // Serialize with merge-authorization approval, which locks the patch row
      // before recomputing the merge snapshot (RF-017 #1): a verification run
      // cannot complete between snapshot validation and the approval write.
      await tx.$queryRaw`SELECT "id" FROM "patch_proposals" WHERE "id" = ${patch.id}::uuid FOR UPDATE`;
      const changed = await tx.verificationRun.updateMany({
        where: { id: run.id, status: 'PENDING' },
        data: {
          status: dto.status,
          headSha: patch.headSha,
          reportArtifactId: dto.reportArtifactId ?? null,
          summary: dto.summary.trim(),
          ...(environment !== undefined ? { environment } : {}),
          ...(verifiedAttestation
            ? {
                attestation: {
                  statement: verifiedAttestation.statement,
                } as unknown as Prisma.InputJsonValue,
                attestationIssuer: verifiedAttestation.issuer,
                attestationVerifiedAt: verifiedAttestation.verifiedAt,
              }
            : {}),
          completedAt: now,
        },
      });
      if (changed.count !== 1) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Verification run state changed concurrently',
        );
      }
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.VERIFICATION_COMPLETED,
        resourceType: 'verification_run',
        resourceId: run.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          patchProposalId: patch.id,
          headSha: patch.headSha,
          status: dto.status,
          summary: dto.summary.trim(),
          reportArtifactId: dto.reportArtifactId ?? null,
          reportSha256: reportArtifact?.sha256 ?? null,
          attestationVerified: Boolean(verifiedAttestation),
          attestationIssuer: verifiedAttestation?.issuer ?? null,
          attestationRunId: verifiedAttestation?.statement.runId ?? null,
          ...(reportSummary ?? {}),
        },
      });
      return tx.verificationRun.findUniqueOrThrow({ where: { id: run.id } });
    });
    return this.toVerificationView(updated, reportArtifact?.sha256 ?? null);
  }

  private async requirePatch(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<{ scope: ProjectScope; patch: PatchProposal }> {
    const scope = await this.policy.requireProject(actor, projectId, permission, ctx);
    const patch = await this.prisma.patchProposal.findFirst({
      where: { id: patchId, projectId: scope.project.id },
    });
    if (!patch) {
      return this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId: scope.project.id,
        resourceType: 'patch_proposal',
        resourceId: patchId,
        permission,
        requestId: ctx.requestId,
      });
    }
    return { scope, patch };
  }

  private async assertNotAuthor(
    actor: AuthenticatedPrincipal,
    scope: ProjectScope,
    patch: PatchProposal,
    permission: string,
    ctx: RequestContext,
    message: string,
  ): Promise<void> {
    if (patch.authorPrincipalId !== actor.principalId) return;
    await this.policy.deny(actor, {
      permission,
      reason: 'SELF_APPROVAL_FORBIDDEN',
      organizationId: scope.organization.id,
      projectId: patch.projectId,
      resourceType: 'patch_proposal',
      resourceId: patch.id,
      requestId: ctx.requestId,
      message,
    });
  }

  private async assertReadableArtifact(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    expectedType: string,
    field: string,
    message: string,
  ): Promise<{ id: string; sha256: string }> {
    const artifacts = await this.prisma.artifact.findMany({
      where: { id: artifactId, projectId, status: 'AVAILABLE' },
      select: { id: true, artifactType: true, sha256: true },
    });
    const artifact = artifacts[0];
    const readable = artifact
      ? await this.policy.filterAllowedResources(
          projectId,
          'artifact',
          [artifact.id],
          PERMISSIONS.ARTIFACT_READ,
          actor.principalId,
        )
      : new Set<string>();
    if (!artifact || artifact.artifactType !== expectedType || !readable.has(artifact.id)) {
      throw apiError(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message, {
        [field]: artifactId,
      });
    }
    return { id: artifact.id, sha256: artifact.sha256 };
  }

  private async loadStructuredArtifact(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    field: string,
  ): Promise<{ id: string; sha256: string; storageKey: string; sizeBytes: number }> {
    const artifact = await this.prisma.artifact.findFirst({
      where: { id: artifactId, projectId, status: 'AVAILABLE' },
    });
    if (!artifact) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${field} must reference an available ${TEST_REPORT_ARTIFACT_TYPE} artifact in this project that the caller may read`,
        { [field]: artifactId },
      );
    }
    const readable = await this.policy.filterAllowedResources(
      projectId,
      'artifact',
      [artifact.id],
      PERMISSIONS.ARTIFACT_READ,
      actor.principalId,
    );
    if (
      !readable.has(artifact.id) ||
      artifact.artifactType !== TEST_REPORT_ARTIFACT_TYPE ||
      !artifact.contentType.toLowerCase().startsWith('application/json') ||
      artifact.sizeBytes > TEST_REPORT_MAX_BYTES
    ) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${field} must reference a readable JSON ${TEST_REPORT_ARTIFACT_TYPE} artifact of at most ${TEST_REPORT_MAX_BYTES} bytes`,
        { [field]: artifactId },
      );
    }
    return {
      id: artifact.id,
      sha256: artifact.sha256,
      storageKey: artifact.storageKey,
      sizeBytes: artifact.sizeBytes,
    };
  }

  /** Project verification policy: max skipped ratio allowed for a PASSED report. */
  private maxSkippedRatio(): number {
    const raw = process.env.VERIFICATION_MAX_SKIPPED_RATIO;
    if (raw === undefined || raw.trim() === '') return TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
      ? parsed
      : TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO;
  }

  private assertEnvironment(environment: Record<string, unknown>): Prisma.InputJsonValue {
    const encoded = JSON.stringify(environment);
    if (Buffer.byteLength(encoded, 'utf8') > MAX_ENVIRONMENT_BYTES) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `environment must be at most ${MAX_ENVIRONMENT_BYTES} bytes`,
      );
    }
    return environment as Prisma.InputJsonValue;
  }

  private async loadArtifactDigests(
    projectId: string,
    artifactIds: string[],
  ): Promise<Map<string, string>> {
    if (artifactIds.length === 0) return new Map();
    const rows = await this.prisma.artifact.findMany({
      where: { id: { in: artifactIds }, projectId },
      select: { id: true, sha256: true },
    });
    return new Map(rows.map((row) => [row.id, row.sha256]));
  }

  private toView(patch: PatchProposal, patchSha256: string | null): PatchProposalView {
    return {
      id: patch.id,
      projectId: patch.projectId,
      defectCaseId: patch.defectCaseId,
      workItemId: patch.workItemId,
      authorPrincipalId: patch.authorPrincipalId,
      repository: patch.repository,
      pullRequestNumber: patch.pullRequestNumber,
      targetBranch: patch.targetBranch,
      baseCommit: patch.baseCommit,
      headSha: patch.headSha,
      patchArtifactId: patch.patchArtifactId,
      patchArtifactSha256: patchSha256,
      summary: patch.summary,
      riskNotes: patch.riskNotes,
      status: patch.status,
      supersedesPatchId: patch.supersedesPatchId,
      mergedAt: patch.mergedAt ? patch.mergedAt.toISOString() : null,
      createdAt: patch.createdAt.toISOString(),
      updatedAt: patch.updatedAt.toISOString(),
    };
  }

  private toVerificationView(
    run: VerificationRun,
    reportSha256: string | null,
  ): VerificationRunView {
    const environment =
      run.environment && typeof run.environment === 'object' && !Array.isArray(run.environment)
        ? (run.environment as Record<string, unknown>)
        : null;
    let attestation: VerificationAttestationView | null = null;
    const rawAttestation: unknown = run.attestation;
    if (
      run.attestationVerifiedAt &&
      rawAttestation &&
      typeof rawAttestation === 'object' &&
      !Array.isArray(rawAttestation)
    ) {
      const statement = (rawAttestation as { statement?: Record<string, unknown> }).statement;
      if (statement && typeof statement === 'object') {
        attestation = {
          issuer: String(statement.issuer ?? ''),
          workflow: String(statement.workflow ?? ''),
          runId: String(statement.runId ?? ''),
          headSha: String(statement.headSha ?? ''),
          reportSha256: String(statement.reportSha256 ?? ''),
          issuedAt: String(statement.issuedAt ?? ''),
          verifiedAt: run.attestationVerifiedAt.toISOString(),
        };
      }
    }
    return {
      id: run.id,
      projectId: run.projectId,
      patchProposalId: run.patchProposalId,
      verifierPrincipalId: run.verifierPrincipalId,
      status: run.status,
      headSha: run.headSha,
      reportArtifactId: run.reportArtifactId,
      reportSha256,
      summary: run.summary,
      environment,
      attestation,
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
    };
  }

  private async detailFor(
    patch: PatchProposal,
    _actor: AuthenticatedPrincipal,
  ): Promise<PatchProposalDetailView> {
    const [verifications, decisions, artifacts] = await Promise.all([
      this.prisma.verificationRun.findMany({
        where: { projectId: patch.projectId, patchProposalId: patch.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.decision.findMany({
        where: {
          projectId: patch.projectId,
          resourceType: 'patch_proposal',
          resourceId: patch.id,
          decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.loadArtifactDigests(patch.projectId, [
        patch.patchArtifactId,
        ...new Set(
          (
            await this.prisma.verificationRun.findMany({
              where: { projectId: patch.projectId, patchProposalId: patch.id },
              select: { reportArtifactId: true },
            })
          )
            .map((run) => run.reportArtifactId)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ]),
    ]);
    return {
      ...this.toView(patch, artifacts.get(patch.patchArtifactId) ?? null),
      verifications: verifications.map((run) =>
        this.toVerificationView(
          run,
          run.reportArtifactId ? (artifacts.get(run.reportArtifactId) ?? null) : null,
        ),
      ),
      mergeAuthorizations: decisions.map((decision) => toDecision(decision)),
    };
  }

  /** Revocation on supersede is a best-effort side effect; failures are audited, never fatal. */
  async bestEffortRevokeStatus(
    patch: PatchProposal,
    description: string,
    requestId: string,
  ): Promise<void> {
    if (!this.github.enabled() || !this.github.allowed(patch.repository)) return;
    try {
      await this.github.setCommitStatus(patch.repository, patch.headSha, {
        state: 'failure',
        description,
      });
      await this.audit.record({
        organizationId: null,
        projectId: patch.projectId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNCED,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        outcome: 'SUCCESS',
        requestId,
        metadata: { githubStatus: 'failure', headSha: patch.headSha, reason: description },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to revoke GitHub merge status for patch ${patch.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.audit.record({
        organizationId: null,
        projectId: patch.projectId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNCED,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        outcome: 'FAILURE',
        requestId,
        metadata: { githubStatus: 'failure', headSha: patch.headSha, reason: description },
      });
    }
  }
}
