import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { ARTIFACT_DEFAULTS, AUDIT_ACTIONS, PERMISSIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Artifact, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { toArtifact } from '../common/serializers';
import { recordArtifactFinalize } from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateArtifactDto, ListArtifactsQueryDto } from './dto/artifact.dto';
import { OBJECT_STORAGE, type ObjectStorage } from './storage/object-storage';

export type ArtifactView = ReturnType<typeof toArtifact>;

export interface ArtifactUploadTicket {
  artifact: ArtifactView;
  upload: {
    url: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresAt: string;
  };
}

export interface ArtifactDownloadTicket {
  url: string;
  method: 'GET';
  expiresAt: string;
}

type FinalizeFailureReason = 'OBJECT_NOT_FOUND' | 'SIZE_MISMATCH' | 'HASH_MISMATCH';

/** Default TTL (seconds) after which an unfinished PENDING_UPLOAD artifact is swept. */
export const DEFAULT_PENDING_UPLOAD_TTL_SECONDS = 86_400;

export function pendingUploadTtlSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(
    env.ARTIFACT_PENDING_UPLOAD_TTL_SECONDS ?? DEFAULT_PENDING_UPLOAD_TTL_SECONDS,
  );
  return Number.isFinite(parsed) && parsed >= 60
    ? Math.floor(parsed)
    : DEFAULT_PENDING_UPLOAD_TTL_SECONDS;
}

/**
 * Artifact metadata and evidence storage (M5-01 / M5-02, ADR-0009).
 *
 * - Metadata lives in PostgreSQL; bytes live in object storage behind a
 *   server-generated `storageKey` (callers can never choose or traverse keys).
 * - Uploads use a short-lived presigned PUT URL bound to a one-time STAGING
 *   key. Finalize re-reads the staging object server-side, verifies size and
 *   SHA-256, then performs a server-side copy to the final key (which never
 *   has a client write URL) before the artifact becomes AVAILABLE. Replaying
 *   an old presigned PUT can only overwrite staging bytes, never the
 *   immutable AVAILABLE object (RF-001 / P0-A). Content is untrusted input:
 *   it is never parsed or executed.
 * - Downloads require `ack.artifact.read` (subject to resource ACL) and a
 *   short-lived presigned GET URL with an attachment disposition.
 * - Deletion is a soft delete with an optional retention window.
 */
@Injectable()
export class ArtifactsService {
  private readonly logger = new Logger(ArtifactsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly idempotency: IdempotencyService,
  ) {}

  static storageKeyFor(projectId: string, artifactId: string): string {
    return `projects/${projectId}/artifacts/${artifactId}`;
  }

  /** One-time upload target; the only key a presigned PUT URL is issued for. */
  static stagingKeyFor(projectId: string, artifactId: string): string {
    return `projects/${projectId}/staging/${artifactId}`;
  }

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    dto: CreateArtifactDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ArtifactUploadTicket> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      PERMISSIONS.ARTIFACT_CREATE,
      ctx,
    );

    let workItemId = dto.workItemId ?? null;
    if (dto.workItemId) {
      await this.policy.requireWorkItem(
        actor,
        projectId,
        dto.workItemId,
        PERMISSIONS.ARTIFACT_CREATE,
        ctx,
      );
    }
    if (dto.executionId) {
      const { execution } = await this.policy.requireExecution(
        actor,
        projectId,
        dto.executionId,
        PERMISSIONS.ARTIFACT_CREATE,
        ctx,
      );
      if (workItemId && execution.workItemId !== workItemId) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'executionId does not belong to the referenced workItemId',
        );
      }
      workItemId = execution.workItemId;
    }

    let version = 1;
    if (dto.supersedesArtifactId) {
      const { artifact: previous } = await this.policy.requireArtifact(
        actor,
        projectId,
        dto.supersedesArtifactId,
        PERMISSIONS.ARTIFACT_READ,
        ctx,
      );
      if (previous.status === 'DELETED') {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Cannot supersede a deleted artifact',
        );
      }
      version = previous.version + 1;
    }

    let retentionUntil: Date | null = null;
    if (dto.retentionUntil !== undefined) {
      const parsed = new Date(dto.retentionUntil);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'retentionUntil must be a future ISO-8601 timestamp',
        );
      }
      retentionUntil = parsed;
    }

    const artifactId = randomUUID();
    const storageKey = ArtifactsService.storageKeyFor(projectId, artifactId);
    const stagingKey = ArtifactsService.stagingKeyFor(projectId, artifactId);
    const contentType = dto.contentType.toLowerCase();
    const artifactType = dto.artifactType ?? ARTIFACT_DEFAULTS.artifactType;
    // Presigned uploads target the one-time staging key only. The final
    // storageKey is written exclusively by the server during finalize.
    const upload = await this.storage.createUploadUrl({
      key: stagingKey,
      contentType,
      expiresInSeconds: ARTIFACT_DEFAULTS.uploadUrlTtlSeconds,
    });

    const uploadTicket = (created: Artifact): ArtifactUploadTicket => ({
      artifact: toArtifact(created),
      upload: {
        url: upload.url,
        method: 'PUT',
        headers: upload.headers,
        expiresAt: upload.expiresAt.toISOString(),
      },
    });
    return this.idempotency.execute<ArtifactUploadTicket>({
      actor,
      scope: 'POST /projects/:projectId/artifacts',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        const created = await tx.artifact.create({
          data: {
            id: artifactId,
            projectId,
            name: dto.name,
            artifactType,
            contentType,
            sizeBytes: dto.sizeBytes,
            sha256: dto.sha256,
            version,
            supersedesArtifactId: dto.supersedesArtifactId ?? null,
            stagingKey,
            storageKey,
            sourcePrincipalId: actor.principalId,
            workItemId,
            executionId: dto.executionId ?? null,
            retentionUntil,
          },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_REQUESTED,
          resourceType: 'artifact',
          resourceId: created.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            name: created.name,
            artifactType,
            contentType,
            sizeBytes: created.sizeBytes,
            version,
            workItemId: created.workItemId,
            executionId: created.executionId,
            supersedesArtifactId: created.supersedesArtifactId,
          },
        });
        const ticket = uploadTicket(created);
        return { result: ticket, response: ticket };
      },
    });
  }

  /**
   * Finalize span + metrics wrapper (RF-014). Outcome is `available` for an
   * immutable artifact, `rejected` for size/hash mismatch, `failed` otherwise.
   */
  async finalize(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
  ): Promise<ArtifactView> {
    const startedAt = performance.now();
    return withSpan(
      'artifact.finalize',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.artifact_id': artifactId,
        },
      },
      async (span) => {
        try {
          const result = await this.finalizeArtifact(actor, projectId, artifactId, ctx);
          const outcome = result.status === 'REJECTED' ? 'rejected' : 'available';
          span.setAttribute('relayforge.artifact_status', result.status);
          span.setAttribute('relayforge.outcome', outcome);
          if (result.workItemId) span.setAttribute('relayforge.work_item_id', result.workItemId);
          if (result.executionId) {
            span.setAttribute('relayforge.execution_id', result.executionId);
          }
          recordArtifactFinalize(outcome, (performance.now() - startedAt) / 1000);
          return result;
        } catch (error) {
          const response =
            error instanceof HttpException && typeof error.getResponse() === 'object'
              ? (error.getResponse() as { details?: { reason?: unknown } })
              : undefined;
          const reason =
            typeof response?.details?.reason === 'string' ? response.details.reason : undefined;
          const outcome =
            reason === 'HASH_MISMATCH' || reason === 'SIZE_MISMATCH' ? 'rejected' : 'failed';
          span.setAttribute('relayforge.outcome', outcome);
          if (reason) span.setAttribute('relayforge.finalize_reason', reason);
          recordArtifactFinalize(outcome, (performance.now() - startedAt) / 1000);
          throw error;
        }
      },
    );
  }

  private async finalizeArtifact(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
  ): Promise<ArtifactView> {
    const { scope, artifact } = await this.policy.requireArtifact(
      actor,
      projectId,
      artifactId,
      PERMISSIONS.ARTIFACT_CREATE,
      ctx,
    );
    if (artifact.status === 'DELETED') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Artifact not found');
    }
    if (artifact.status === 'AVAILABLE') return toArtifact(artifact);
    if (artifact.status === 'REJECTED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Artifact upload was rejected; create a new artifact',
      );
    }

    // Only the uploader (provenance source) or a human project admin may finalize.
    const canFinalize =
      actor.principalId === artifact.sourcePrincipalId ||
      (actor.kind === 'HUMAN' && scope.projectRoleKey === SYSTEM_ROLES.PROJECT_ADMIN);
    if (!canFinalize) {
      await this.policy.deny(actor, {
        permission: PERMISSIONS.ARTIFACT_CREATE,
        reason: 'ARTIFACT_OWNER_REQUIRED',
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'artifact',
        resourceId: artifact.id,
        requestId: ctx.requestId,
      });
    }

    const uploadKey = artifact.stagingKey ?? artifact.storageKey;
    const head = await this.storage.headObject(uploadKey);
    if (!head) {
      await this.recordFinalizeFailure(scope, artifact, actor, 'OBJECT_NOT_FOUND', {}, ctx);
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Uploaded object not found for this artifact',
        { reason: 'OBJECT_NOT_FOUND' },
      );
    }
    // Size is checked from HEAD before streaming so an oversized object is
    // rejected without reading it into the hash pipeline.
    if (head.sizeBytes > ARTIFACT_DEFAULTS.maxBytes || head.sizeBytes !== artifact.sizeBytes) {
      return this.rejectPending(
        scope,
        artifact,
        actor,
        'SIZE_MISMATCH',
        {
          expectedSizeBytes: artifact.sizeBytes,
          actualSizeBytes: head.sizeBytes,
        },
        ctx,
        uploadKey,
      );
    }
    const digest = await this.storage.digestObject(uploadKey);
    if (!digest) {
      await this.recordFinalizeFailure(scope, artifact, actor, 'OBJECT_NOT_FOUND', {}, ctx);
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Uploaded object not found for this artifact',
        { reason: 'OBJECT_NOT_FOUND' },
      );
    }
    if (digest.sha256 !== artifact.sha256 || digest.sizeBytes !== artifact.sizeBytes) {
      return this.rejectPending(
        scope,
        artifact,
        actor,
        'HASH_MISMATCH',
        {
          expectedSha256: artifact.sha256,
          actualSha256: digest.sha256,
          expectedSizeBytes: artifact.sizeBytes,
          actualSizeBytes: digest.sizeBytes,
        },
        ctx,
        uploadKey,
      );
    }

    const now = new Date();
    const promotion: { finalKey: string | null; versionId: string | null } = {
      finalKey: null,
      versionId: null,
    };
    let updated: Artifact;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        // Serialize concurrent finalize calls on the artifact row: exactly one
        // performs the promotion copy, the rest observe AVAILABLE.
        await tx.$queryRaw`SELECT "id" FROM "artifacts" WHERE "id" = ${artifact.id}::uuid FOR UPDATE`;
        const locked = await tx.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
        if (locked.status === 'AVAILABLE') return locked;
        if (locked.status !== 'PENDING_UPLOAD') {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Artifact upload state changed concurrently',
          );
        }
        let versionId: string | null = locked.storageVersionId;
        if (uploadKey !== locked.storageKey) {
          let copy: { versionId: string | null };
          try {
            copy = await this.storage.copyObject(uploadKey, locked.storageKey);
          } catch (error) {
            throw apiError(
              HttpStatus.BAD_GATEWAY,
              ERROR_CODES.INTERNAL_ERROR,
              'Failed to promote verified upload to immutable storage',
              { cause: error instanceof Error ? error.message : String(error) },
            );
          }
          promotion.finalKey = locked.storageKey;
          promotion.versionId = copy.versionId;
          versionId = copy.versionId;
        }
        const changed = await tx.artifact.updateMany({
          where: { id: locked.id, status: 'PENDING_UPLOAD' },
          data: { status: 'AVAILABLE', availableAt: now, storageVersionId: versionId },
        });
        if (changed.count !== 1) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Artifact upload state changed concurrently',
          );
        }
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.ARTIFACT_AVAILABLE,
          resourceType: 'artifact',
          resourceId: artifact.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            sha256: artifact.sha256,
            sizeBytes: artifact.sizeBytes,
            version: artifact.version,
            workItemId: artifact.workItemId,
            executionId: artifact.executionId,
            storageVersionId: versionId,
          },
        });
        return tx.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
      });
    } catch (error) {
      // Compensation: if the transaction did not commit after the final object
      // was copied, remove the orphaned final object so a retry starts clean.
      // Before deleting, re-read the authoritative row: if the commit actually
      // succeeded but the client observed an error, the artifact is AVAILABLE
      // and points at this promoted version — deleting it would destroy live
      // data. When the state cannot be read, prefer an orphan over data loss
      // (RF-017 #2).
      if (promotion.finalKey) {
        let committed = false;
        try {
          const current = await this.prisma.artifact.findUnique({
            where: { id: artifact.id },
            select: { status: true, storageKey: true, storageVersionId: true },
          });
          committed =
            current?.status === 'AVAILABLE' &&
            current.storageKey === promotion.finalKey &&
            (promotion.versionId === null || current.storageVersionId === promotion.versionId);
        } catch (inspectionError) {
          committed = true;
          this.logger.warn(
            `Skipped final object compensation for artifact ${artifact.id}: unable to verify committed state (${
              inspectionError instanceof Error ? inspectionError.message : String(inspectionError)
            })`,
          );
        }
        if (!committed) {
          try {
            await this.storage.deleteObject(promotion.finalKey);
          } catch (cleanupError) {
            this.logger.warn(
              `Failed to clean orphaned final object for artifact ${artifact.id}: ${
                cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
              }`,
            );
          }
        }
      }
      throw error;
    }
    if (uploadKey !== artifact.storageKey) {
      // Staging cleanup is best-effort and repeatable; a leftover staging
      // object can only ever be overwritten, never served or finalized again.
      try {
        await this.storage.deleteObject(uploadKey);
      } catch (error) {
        this.logger.warn(
          `Failed to clean staging object for artifact ${artifact.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return toArtifact(updated);
  }

  async get(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
  ): Promise<ArtifactView> {
    const { artifact } = await this.policy.requireArtifact(
      actor,
      projectId,
      artifactId,
      PERMISSIONS.ARTIFACT_READ,
      ctx,
    );
    if (artifact.status === 'DELETED') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Artifact not found');
    }
    return toArtifact(artifact);
  }

  async list(
    actor: AuthenticatedPrincipal,
    projectId: string,
    query: ListArtifactsQueryDto,
    ctx: RequestContext,
  ): Promise<ArtifactView[]> {
    await this.policy.requireProject(actor, projectId, PERMISSIONS.ARTIFACT_READ, ctx);
    const where: Prisma.ArtifactWhereInput = {
      projectId,
      status: query.status ?? { not: 'DELETED' },
      ...(query.artifactType ? { artifactType: query.artifactType } : {}),
      ...(query.workItemId ? { workItemId: query.workItemId } : {}),
      ...(query.executionId ? { executionId: query.executionId } : {}),
    };
    const rows = await this.prisma.artifact.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const allowed = await this.policy.filterAllowedResources(
      projectId,
      'artifact',
      rows.map((row) => row.id),
      PERMISSIONS.ARTIFACT_READ,
      actor.principalId,
    );
    return rows.filter((row) => allowed.has(row.id)).map(toArtifact);
  }

  async createDownloadUrl(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<ArtifactDownloadTicket> {
    const { scope, artifact } = await this.policy.requireArtifact(
      actor,
      projectId,
      artifactId,
      PERMISSIONS.ARTIFACT_READ,
      ctx,
    );
    if (artifact.status === 'DELETED') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Artifact not found');
    }
    if (artifact.status !== 'AVAILABLE') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Artifact is not available for download',
      );
    }
    return this.idempotency.execute<ArtifactDownloadTicket>({
      actor,
      scope: 'POST /projects/:projectId/artifacts/:artifactId/download-url',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, artifactId }),
      responseStatus: 200,
      handler: async (tx) => {
        const download = await this.storage.createDownloadUrl({
          key: artifact.storageKey,
          fileName: artifact.name,
          contentType: artifact.contentType,
          expiresInSeconds: ARTIFACT_DEFAULTS.downloadUrlTtlSeconds,
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.ARTIFACT_DOWNLOAD_URL_ISSUED,
          resourceType: 'artifact',
          resourceId: artifact.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            sizeBytes: artifact.sizeBytes,
            expiresAt: download.expiresAt.toISOString(),
          },
        });
        const ticket: ArtifactDownloadTicket = {
          url: download.url,
          method: 'GET',
          expiresAt: download.expiresAt.toISOString(),
        };
        return { result: ticket, response: ticket };
      },
    });
  }

  async remove(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const { scope, artifact } = await this.policy.requireArtifact(
      actor,
      projectId,
      artifactId,
      PERMISSIONS.ARTIFACT_MANAGE,
      ctx,
    );
    if (artifact.status === 'DELETED') return;
    if (artifact.retentionUntil && artifact.retentionUntil.getTime() > Date.now()) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Artifact is under retention until ${artifact.retentionUntil.toISOString()}`,
      );
    }
    const previousStatus = artifact.status;
    const removed = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.artifact.updateMany({
        where: { id: artifact.id, status: { not: 'DELETED' } },
        data: { status: 'DELETED', deletedAt: new Date() },
      });
      if (changed.count !== 1) return false;
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.ARTIFACT_DELETED,
        resourceType: 'artifact',
        resourceId: artifact.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          name: artifact.name,
          previousStatus,
          version: artifact.version,
        },
      });
      return true;
    });
    if (!removed) return;
    const keys = new Set(
      [artifact.storageKey, artifact.stagingKey].filter((k): k is string => Boolean(k)),
    );
    for (const key of keys) {
      try {
        await this.storage.deleteObject(key);
      } catch (error) {
        // Metadata is already DELETED and download URLs can no longer be issued;
        // an orphaned object becomes a retention/cleanup task, not a failed delete.
        this.logger.warn(
          `Failed to delete object for artifact ${artifact.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * Re-issues a short-lived presigned PUT URL for the artifact's one-time
   * staging key (upload interruption / URL expiry recovery, Phase 4). Only the
   * original uploader (provenance source) or a human project admin may refresh
   * a PENDING_UPLOAD artifact; the final storage key never receives a client
   * write URL.
   */
  async refreshUploadTicket(
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactId: string,
    ctx: RequestContext,
  ): Promise<ArtifactUploadTicket> {
    const { scope, artifact } = await this.policy.requireArtifact(
      actor,
      projectId,
      artifactId,
      PERMISSIONS.ARTIFACT_CREATE,
      ctx,
    );
    if (artifact.status === 'DELETED') {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Artifact not found');
    }
    if (artifact.status !== 'PENDING_UPLOAD') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Artifact in status ${artifact.status} cannot receive a new upload URL`,
      );
    }
    const canRefresh =
      actor.principalId === artifact.sourcePrincipalId ||
      (actor.kind === 'HUMAN' && scope.projectRoleKey === SYSTEM_ROLES.PROJECT_ADMIN);
    if (!canRefresh) {
      await this.policy.deny(actor, {
        permission: PERMISSIONS.ARTIFACT_CREATE,
        reason: 'ARTIFACT_OWNER_REQUIRED',
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'artifact',
        resourceId: artifact.id,
        requestId: ctx.requestId,
      });
    }
    if (!artifact.stagingKey) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Artifact has no staging upload key; create a new artifact',
      );
    }
    const upload = await this.storage.createUploadUrl({
      key: artifact.stagingKey,
      contentType: artifact.contentType,
      expiresInSeconds: ARTIFACT_DEFAULTS.uploadUrlTtlSeconds,
    });
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_URL_REFRESHED,
      resourceType: 'artifact',
      resourceId: artifact.id,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: {
        name: artifact.name,
        expiresAt: upload.expiresAt.toISOString(),
      },
    });
    return {
      artifact: toArtifact(artifact),
      upload: {
        url: upload.url,
        method: 'PUT',
        headers: upload.headers,
        expiresAt: upload.expiresAt.toISOString(),
      },
    };
  }

  /**
   * Lifecycle sweep for abandoned uploads: PENDING_UPLOAD artifacts older than
   * the configured TTL become DELETED and their staging/final objects are
   * removed best-effort. Run periodically by the worker.
   */
  async sweepStalePendingUploads(
    options: { now?: Date; ttlSeconds?: number; limit?: number } = {},
  ): Promise<number> {
    const now = options.now ?? new Date();
    const ttlSeconds = options.ttlSeconds ?? pendingUploadTtlSeconds();
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const cutoff = new Date(now.getTime() - ttlSeconds * 1000);
    const stale = await this.prisma.artifact.findMany({
      where: { status: 'PENDING_UPLOAD', createdAt: { lt: cutoff } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
      include: { project: { select: { organizationId: true } } },
    });
    let expired = 0;
    for (const artifact of stale) {
      const changed = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.artifact.updateMany({
          where: { id: artifact.id, status: 'PENDING_UPLOAD' },
          data: { status: 'DELETED', deletedAt: now },
        });
        if (updated.count !== 1) return false;
        await this.audit.record({
          client: tx,
          organizationId: artifact.project.organizationId,
          projectId: artifact.projectId,
          action: AUDIT_ACTIONS.ARTIFACT_UPLOAD_EXPIRED,
          resourceType: 'artifact',
          resourceId: artifact.id,
          outcome: 'SUCCESS',
          metadata: {
            name: artifact.name,
            reason: 'pending_upload_expired',
            pendingSince: artifact.createdAt.toISOString(),
            ttlSeconds,
          },
        });
        return true;
      });
      if (!changed) continue;
      expired += 1;
      const keys = new Set(
        [artifact.stagingKey, artifact.storageKey].filter((k): k is string => Boolean(k)),
      );
      for (const key of keys) {
        try {
          await this.storage.deleteObject(key);
        } catch (error) {
          this.logger.warn(
            `Failed to delete expired upload object for artifact ${artifact.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
    return expired;
  }

  private async recordFinalizeFailure(
    scope: ProjectScope,
    artifact: Artifact,
    actor: AuthenticatedPrincipal,
    reason: FinalizeFailureReason,
    details: Record<string, unknown>,
    ctx: RequestContext,
  ): Promise<void> {
    await this.audit.record({
      organizationId: scope.organization.id,
      projectId: artifact.projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: AUDIT_ACTIONS.ARTIFACT_FINALIZE_REJECTED,
      resourceType: 'artifact',
      resourceId: artifact.id,
      outcome: 'FAILURE',
      requestId: ctx.requestId,
      metadata: { reason, ...details },
    });
  }

  private async rejectPending(
    scope: ProjectScope,
    artifact: Artifact,
    actor: AuthenticatedPrincipal,
    reason: FinalizeFailureReason,
    details: Record<string, unknown>,
    ctx: RequestContext,
    uploadKey: string = artifact.stagingKey ?? artifact.storageKey,
  ): Promise<ArtifactView> {
    const now = new Date();
    const rejected = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.artifact.updateMany({
        where: { id: artifact.id, status: 'PENDING_UPLOAD' },
        data: { status: 'REJECTED' },
      });
      if (changed.count !== 1) return false;
      await this.audit.record({
        client: tx,
        organizationId: scope.organization.id,
        projectId: artifact.projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.ARTIFACT_FINALIZE_REJECTED,
        resourceType: 'artifact',
        resourceId: artifact.id,
        outcome: 'FAILURE',
        requestId: ctx.requestId,
        metadata: { reason, ...details, rejectedAt: now.toISOString() },
      });
      return true;
    });
    if (!rejected) {
      const current = await this.prisma.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
      if (current.status === 'AVAILABLE') return toArtifact(current);
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Artifact upload state changed concurrently',
      );
    }
    try {
      await this.storage.deleteObject(uploadKey);
    } catch (error) {
      this.logger.warn(
        `Failed to delete rejected object for artifact ${artifact.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    throw apiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.CONFLICT,
      'Artifact upload does not match declared metadata',
      { reason, ...details },
    );
  }
}
