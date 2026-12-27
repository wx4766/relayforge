import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ARTIFACT_DEFAULTS, AUDIT_ACTIONS, PERMISSIONS, SYSTEM_ROLES } from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Artifact, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { toArtifact } from '../common/serializers';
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

/**
 * Artifact metadata and evidence storage (M5-01 / M5-02, ADR-0009).
 *
 * - Metadata lives in PostgreSQL; bytes live in object storage behind a
 *   server-generated `storageKey` (callers can never choose or traverse keys).
 * - Uploads use a short-lived presigned PUT URL; finalize re-reads the object
 *   server-side and verifies size and SHA-256 before the artifact becomes
 *   AVAILABLE. Content is untrusted input: it is never parsed or executed.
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
    const contentType = dto.contentType.toLowerCase();
    const artifactType = dto.artifactType ?? ARTIFACT_DEFAULTS.artifactType;
    const upload = await this.storage.createUploadUrl({
      key: storageKey,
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

  async finalize(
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

    const head = await this.storage.headObject(artifact.storageKey);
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
      );
    }
    const digest = await this.storage.digestObject(artifact.storageKey);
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
      );
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.artifact.updateMany({
        where: { id: artifact.id, status: 'PENDING_UPLOAD' },
        data: { status: 'AVAILABLE', availableAt: now },
      });
      if (changed.count !== 1) return null;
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
        },
      });
      return tx.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
    });
    if (!updated) {
      const current = await this.prisma.artifact.findUniqueOrThrow({ where: { id: artifact.id } });
      if (current.status === 'AVAILABLE') return toArtifact(current);
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Artifact upload state changed concurrently',
      );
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
    const download = await this.storage.createDownloadUrl({
      key: artifact.storageKey,
      fileName: artifact.name,
      contentType: artifact.contentType,
      expiresInSeconds: ARTIFACT_DEFAULTS.downloadUrlTtlSeconds,
    });
    await this.audit.record({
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
    return {
      url: download.url,
      method: 'GET',
      expiresAt: download.expiresAt.toISOString(),
    };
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
    try {
      await this.storage.deleteObject(artifact.storageKey);
    } catch (error) {
      // Metadata is already DELETED and download URLs can no longer be issued;
      // an orphaned object becomes a retention/cleanup task, not a failed delete.
      this.logger.warn(
        `Failed to delete object for artifact ${artifact.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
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
      await this.storage.deleteObject(artifact.storageKey);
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
