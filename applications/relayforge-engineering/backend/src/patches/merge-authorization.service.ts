import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { Artifact, Decision, PatchProposal, Prisma, VerificationRun } from '@prisma/client';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  ENGINEERING_PATCH_PERMISSIONS,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  buildMergeSnapshot,
  mergeSnapshotHash,
  type MergeSnapshot,
} from '@relayforge/engineering-domain';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { toDecision } from '../common/serializers';
import { withSpan } from '../observability/tracing';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { GitHubService, type GitHubPullRequest } from './github/github.service';
import { attestationRequired } from './attestation';
import type { CreateMergeAuthorizationDto } from './dto/patch.dto';

export interface MergeAuthorizationView {
  decision: ReturnType<typeof toDecision>;
  snapshot: MergeSnapshot;
  snapshotHash: string;
  github: { enabled: boolean; repositoryAllowed: boolean; status: 'not_synced' };
}

export interface MergeSyncView {
  decisionId: string;
  decisionStatus: string;
  storedSnapshotHash: string;
  currentSnapshotHash: string | null;
  fresh: boolean;
  applied: 'success' | 'failure' | 'none';
  message: string;
  github: {
    enabled: boolean;
    status: 'success' | 'failure' | 'skipped' | 'error';
    detail: string;
  };
}

const DEFAULT_MERGE_AUTH_TTL_SECONDS = 3600;

export function extractStoredPayload(
  payload: Prisma.JsonValue | null,
): { snapshot: MergeSnapshot; snapshotHash: string } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const snapshot = record.snapshot;
  const snapshotHash = record.snapshotHash;
  if (typeof snapshotHash !== 'string' || !/^[0-9a-f]{64}$/.test(snapshotHash)) return null;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const candidate = snapshot as Partial<MergeSnapshot>;
  if (
    candidate.version !== 1 ||
    typeof candidate.projectId !== 'string' ||
    typeof candidate.patchProposalId !== 'string' ||
    typeof candidate.repository !== 'string' ||
    typeof candidate.headSha !== 'string' ||
    typeof candidate.patchArtifactId !== 'string' ||
    typeof candidate.patchArtifactSha256 !== 'string' ||
    !candidate.verification ||
    typeof candidate.verification !== 'object'
  ) {
    return null;
  }
  return { snapshot: candidate as MergeSnapshot, snapshotHash };
}

/**
 * Engineering Pack — human merge authorization (M7-03).
 *
 * A merge authorization is an ACK Decision bound to one immutable snapshot of
 * `{patch artifact hash, head SHA, target branch, latest PASSED verification,
 * report hash, author}`. Approval is human-only via `ack.decision.decide`
 * (never the requester). The GitHub gate publishes `relayforge/merge-authorization`
 * as a commit status only for the exact approved SHA, so branch protection —
 * not a long-lived merge token — blocks unapproved merges and a new commit
 * automatically lacks a passing status.
 */
@Injectable()
export class MergeAuthorizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly github: GitHubService,
  ) {}

  async create(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    dto: CreateMergeAuthorizationDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<MergeAuthorizationView> {
    return withSpan(
      'merge.authorization.create',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.patch_proposal_id': patchId,
        },
      },
      async (span) => {
        const view = await this.createAuthorization(actor, projectId, patchId, dto, ctx, rawKey);
        span.setAttribute('relayforge.decision_id', view.decision.id);
        span.setAttribute('relayforge.snapshot_hash', view.snapshotHash);
        span.setAttribute('relayforge.outcome', 'requested');
        return view;
      },
    );
  }

  private async createAuthorization(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    dto: CreateMergeAuthorizationDto,
    ctx: RequestContext,
    rawKey?: string,
  ): Promise<MergeAuthorizationView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PATCH_PERMISSIONS.MERGE_REQUEST,
      ctx,
    );
    const patch = await this.requirePatch(
      scope,
      actor,
      patchId,
      ENGINEERING_PATCH_PERMISSIONS.MERGE_REQUEST,
      ctx,
    );
    if (patch.status !== 'PROPOSED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Patch proposal in status ${patch.status} cannot request merge authorization`,
      );
    }
    const current = await this.computeCurrentSnapshot(patch);
    if (!current) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Merge authorization requires a latest PASSED verification by an independent verifier with an available report artifact',
      );
    }
    if (this.github.enabled()) {
      if (!this.github.allowed(patch.repository)) {
        throw apiError(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          'Repository is not allowed for the GitHub merge gate',
        );
      }
      if (patch.pullRequestNumber === null) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'A linked GitHub pull request number is required for merge authorization when the GitHub merge gate is enabled',
        );
      }
      const pr = await this.github.getPullRequest(patch.repository, patch.pullRequestNumber);
      if (!pr) {
        throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'GitHub pull request not found');
      }
      if (pr.number !== patch.pullRequestNumber) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'GitHub pull request response does not match the linked pull request',
        );
      }
      if (pr.state !== 'open' || pr.merged) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'GitHub pull request is not open',
        );
      }
      if (pr.headSha !== patch.headSha || pr.baseRef !== patch.targetBranch) {
        throw apiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          'Patch proposal is stale relative to the current GitHub pull request',
          {
            expectedHeadSha: patch.headSha,
            currentHeadSha: pr.headSha,
            expectedBaseRef: patch.targetBranch,
            currentBaseRef: pr.baseRef,
            baseSha: pr.baseSha,
          },
        );
      }
    }
    const { snapshot, snapshotHash } = current;
    const expiresInSeconds = dto.expiresInSeconds ?? DEFAULT_MERGE_AUTH_TTL_SECONDS;
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const created = await this.idempotency.execute<Decision>({
      actor,
      scope: 'POST /projects/:projectId/patch-proposals/:patchProposalId/merge-authorizations',
      key: this.idempotency.normalizeKey(rawKey),
      requestHash: this.idempotency.hashRequest({ projectId, patchId, dto }),
      responseStatus: 201,
      handler: async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "patch_proposals" WHERE "id" = ${patch.id}::uuid FOR UPDATE`;
        const locked = await tx.patchProposal.findUniqueOrThrow({ where: { id: patch.id } });
        if (locked.status !== 'PROPOSED') {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Patch proposal state changed before merge authorization was requested',
          );
        }
        const pending = await tx.decision.findFirst({
          where: {
            projectId,
            resourceType: 'patch_proposal',
            resourceId: patch.id,
            decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
            action: MERGE_EXECUTE_ACTION,
            status: 'PENDING',
          },
          select: { id: true },
        });
        if (pending) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'A pending merge authorization request already exists for this patch',
            { decisionId: pending.id },
          );
        }
        const latest = await tx.verificationRun.findFirst({
          where: { projectId, patchProposalId: patch.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        });
        if (!latest || latest.id !== snapshot.verification.id) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Verification state changed while requesting merge authorization; please retry',
          );
        }
        const decision = await tx.decision.create({
          data: {
            projectId,
            workItemId: patch.workItemId,
            decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
            title: `Merge authorization: ${patch.repository}${
              patch.pullRequestNumber ? ` #${patch.pullRequestNumber}` : ''
            }`,
            resourceType: 'patch_proposal',
            resourceId: patch.id,
            action: MERGE_EXECUTE_ACTION,
            requestedByPrincipalId: actor.principalId,
            reason: dto.reason?.trim() ?? null,
            payload: { snapshot, snapshotHash } as unknown as Prisma.InputJsonValue,
            expiresAt,
          },
        });
        await this.audit.record({
          client: tx,
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_REQUESTED,
          resourceType: 'patch_proposal',
          resourceId: patch.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            decisionId: decision.id,
            snapshotHash,
            headSha: snapshot.headSha,
            verificationId: snapshot.verification.id,
            reportSha256: snapshot.verification.reportSha256,
            expiresAt: expiresAt.toISOString(),
          },
        });
        return { result: decision, response: decision };
      },
    });
    return {
      decision: toDecision(created),
      snapshot,
      snapshotHash,
      github: {
        enabled: this.github.enabled(),
        repositoryAllowed: this.github.enabled() && this.github.allowed(patch.repository),
        status: 'not_synced',
      },
    };
  }

  async sync(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    decisionId: string,
    ctx: RequestContext,
  ): Promise<MergeSyncView> {
    return withSpan(
      'merge.authorization.sync',
      {
        attributes: {
          'relayforge.project_id': projectId,
          'relayforge.patch_proposal_id': patchId,
          'relayforge.decision_id': decisionId,
        },
      },
      async (span) => {
        const view = await this.syncAuthorization(actor, projectId, patchId, decisionId, ctx);
        span.setAttribute('relayforge.outcome', view.applied);
        span.setAttribute('relayforge.github_status', view.github.status);
        span.setAttribute('relayforge.decision_status', view.decisionStatus);
        return view;
      },
    );
  }

  private async syncAuthorization(
    actor: AuthenticatedPrincipal,
    projectId: string,
    patchId: string,
    decisionId: string,
    ctx: RequestContext,
  ): Promise<MergeSyncView> {
    const scope = await this.policy.requireProject(
      actor,
      projectId,
      ENGINEERING_PATCH_PERMISSIONS.MERGE_REQUEST,
      ctx,
    );
    const patch = await this.requirePatch(
      scope,
      actor,
      patchId,
      ENGINEERING_PATCH_PERMISSIONS.MERGE_REQUEST,
      ctx,
    );
    const decision = await this.prisma.decision.findFirst({
      where: {
        id: decisionId,
        projectId,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
        action: MERGE_EXECUTE_ACTION,
      },
    });
    if (!decision) {
      return this.policy.resourceNotFound(actor, {
        organizationId: scope.organization.id,
        projectId,
        resourceType: 'decision',
        resourceId: decisionId,
        permission: ENGINEERING_PATCH_PERMISSIONS.MERGE_READ,
        requestId: ctx.requestId,
      });
    }
    const stored = extractStoredPayload(decision.payload);
    if (!stored || mergeSnapshotHash(stored.snapshot) !== stored.snapshotHash) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Merge authorization decision payload is missing or corrupted',
      );
    }
    const now = new Date();
    let freshPatch: PatchProposal = patch;
    let prIssue: string | null = null;
    let pr: GitHubPullRequest | null = null;
    const githubEnabled = this.github.enabled();
    const repoAllowed = githubEnabled && this.github.allowed(patch.repository);
    if (repoAllowed) {
      if (patch.pullRequestNumber === null) {
        prIssue = 'Patch proposal has no linked pull request';
      } else {
        try {
          pr = await this.github.getPullRequest(patch.repository, patch.pullRequestNumber);
        } catch (error) {
          // Fail closed (RF-005): when the authoritative PR state cannot be
          // read, never publish a success status. The decision is left intact
          // so the caller can retry `sync` once GitHub is reachable again.
          await this.audit.record({
            organizationId: scope.organization.id,
            projectId,
            actorPrincipalId: actor.principalId,
            actorKind: actor.kind,
            action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNC_BLOCKED,
            resourceType: 'patch_proposal',
            resourceId: patch.id,
            outcome: 'FAILURE',
            requestId: ctx.requestId,
            metadata: {
              decisionId: decision.id,
              reason: 'github_pr_unavailable',
              detail:
                error instanceof Error ? error.message.slice(0, 300) : 'GitHub API request failed',
            },
          });
          throw apiError(
            HttpStatus.BAD_GATEWAY,
            ERROR_CODES.INTERNAL_ERROR,
            'Unable to verify the current GitHub pull request state; no merge status was published',
          );
        }
        if (!pr) {
          prIssue = 'GitHub pull request not found';
        } else if (pr.number !== patch.pullRequestNumber) {
          prIssue = 'GitHub pull request number mismatch';
        } else if (pr.state !== 'open' || pr.merged) {
          prIssue = 'GitHub pull request is no longer open';
        } else {
          if (pr.headSha !== patch.headSha) {
            const changed = await this.prisma.patchProposal.updateMany({
              where: { id: patch.id, headSha: patch.headSha, status: 'PROPOSED' },
              data: { headSha: pr.headSha },
            });
            if (changed.count === 1) {
              freshPatch = { ...patch, headSha: pr.headSha };
              await this.audit.record({
                organizationId: scope.organization.id,
                projectId,
                actorPrincipalId: actor.principalId,
                actorKind: actor.kind,
                action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_HEAD_UPDATED,
                resourceType: 'patch_proposal',
                resourceId: patch.id,
                outcome: 'SUCCESS',
                requestId: ctx.requestId,
                metadata: {
                  previousHeadSha: patch.headSha,
                  headSha: pr.headSha,
                  source: 'github_sync',
                },
              });
            } else {
              const refreshed = await this.prisma.patchProposal.findUnique({
                where: { id: patch.id },
              });
              if (refreshed) freshPatch = refreshed;
            }
          }
          if (pr.baseRef !== freshPatch.targetBranch) {
            // RF-002: a base-branch change never ratifies the old approval and
            // is never silently written onto the patch proposal. The old
            // authorization is invalidated and a new patch/verification flow
            // is required for the new target branch.
            prIssue = `Pull request base branch changed from ${freshPatch.targetBranch} to ${pr.baseRef}`;
            await this.audit.record({
              organizationId: scope.organization.id,
              projectId,
              actorPrincipalId: actor.principalId,
              actorKind: actor.kind,
              action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_BASE_BRANCH_CHANGED,
              resourceType: 'patch_proposal',
              resourceId: patch.id,
              outcome: 'SUCCESS',
              requestId: ctx.requestId,
              metadata: {
                targetBranch: freshPatch.targetBranch,
                baseRef: pr.baseRef,
                baseSha: pr.baseSha,
                headSha: pr.headSha,
                source: 'github_sync',
                decisionId: decision.id,
              },
            });
          }
        }
      }
    }
    const current = await this.computeCurrentSnapshot(freshPatch);
    const currentSnapshotHash = current?.snapshotHash ?? null;
    const fresh = currentSnapshotHash !== null && currentSnapshotHash === stored.snapshotHash;
    const staleReasons: string[] = [];
    if (freshPatch.status !== 'PROPOSED') staleReasons.push(`patch status is ${freshPatch.status}`);
    if (freshPatch.headSha !== stored.snapshot.headSha)
      staleReasons.push('pull request head changed');
    if (!fresh) staleReasons.push('patch/verification snapshot changed');
    if (prIssue) staleReasons.push(prIssue);
    if (pr && pr.state === 'open' && !pr.merged) {
      if (pr.headSha !== stored.snapshot.headSha) {
        staleReasons.push('pull request head changed since approval');
      }
      if (pr.baseRef !== stored.snapshot.targetBranch) {
        staleReasons.push('pull request base branch changed since approval');
      }
      if (
        stored.snapshot.pullRequestNumber !== null &&
        pr.number !== stored.snapshot.pullRequestNumber
      ) {
        staleReasons.push('pull request number mismatch');
      }
    }
    if (
      decision.expiresAt &&
      decision.expiresAt.getTime() <= now.getTime() &&
      decision.status === 'APPROVED'
    ) {
      staleReasons.push('authorization expired');
    }
    const isStale = !fresh || staleReasons.length > 0;
    if (decision.status === 'APPROVED') {
      if (isStale) {
        const reason = staleReasons.join('; ') || 'snapshot changed';
        await this.expireDecision(decision.id, `Merge authorization invalidated: ${reason}`);
        await this.audit.record({
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
          resourceType: 'patch_proposal',
          resourceId: patch.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            decisionId: decision.id,
            reason,
            storedSnapshotHash: stored.snapshotHash,
            currentSnapshotHash,
            approvedHeadSha: stored.snapshot.headSha,
          },
        });
        let githubStatus: MergeSyncView['github'] = {
          enabled: githubEnabled,
          status: 'skipped',
          detail: 'GitHub gate is disabled',
        };
        if (githubEnabled && this.github.allowed(stored.snapshot.repository)) {
          try {
            await this.github.setCommitStatus(stored.snapshot.repository, stored.snapshot.headSha, {
              state: 'failure',
              description: `Merge authorization invalidated: ${reason}`,
            });
            githubStatus = {
              enabled: true,
              status: 'failure',
              detail: 'Invalidated commit status published',
            };
          } catch (error) {
            githubStatus = {
              enabled: true,
              status: 'error',
              detail: error instanceof Error ? error.message : 'GitHub status update failed',
            };
          }
        }
        return {
          decisionId: decision.id,
          decisionStatus: 'EXPIRED',
          storedSnapshotHash: stored.snapshotHash,
          currentSnapshotHash,
          fresh: false,
          applied: 'failure',
          message: `Merge authorization invalidated: ${reason}`,
          github: githubStatus,
        };
      }
      if (githubEnabled) {
        const repository = patch.repository;
        if (!this.github.allowed(repository)) {
          throw apiError(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            'Repository is not allowed for the GitHub merge gate',
          );
        }
        // Publish against the live pull request values read and verified in
        // this call, so the invariant is local to the publish site (RF-017 #4).
        if (
          !pr ||
          pr.state !== 'open' ||
          pr.merged ||
          pr.headSha !== stored.snapshot.headSha ||
          pr.baseRef !== stored.snapshot.targetBranch
        ) {
          throw apiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            'Pull request state changed before merge authorization could be published',
          );
        }
        await this.github.setCommitStatus(repository, pr.headSha, {
          state: 'success',
          description: `Merge authorized by decision ${decision.id.slice(0, 8)}`,
        });
        await this.audit.record({
          organizationId: scope.organization.id,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_SYNCED,
          resourceType: 'patch_proposal',
          resourceId: patch.id,
          outcome: 'SUCCESS',
          requestId: ctx.requestId,
          metadata: {
            decisionId: decision.id,
            snapshotHash: stored.snapshotHash,
            headSha: pr.headSha,
            repository,
            githubStatus: 'success',
            context: this.github.statusContext(),
          },
        });
        return {
          decisionId: decision.id,
          decisionStatus: decision.status,
          storedSnapshotHash: stored.snapshotHash,
          currentSnapshotHash,
          fresh: true,
          applied: 'success',
          message: 'Merge authorization status published to GitHub',
          github: {
            enabled: true,
            status: 'success',
            detail: `${this.github.statusContext()} = success on ${pr.headSha.slice(0, 12)}`,
          },
        };
      }
      return {
        decisionId: decision.id,
        decisionStatus: decision.status,
        storedSnapshotHash: stored.snapshotHash,
        currentSnapshotHash,
        fresh: true,
        applied: 'none',
        message: 'Merge authorization is approved; GitHub gate is disabled',
        github: { enabled: false, status: 'skipped', detail: 'GitHub gate is disabled' },
      };
    }
    if (decision.status === 'PENDING' && isStale) {
      await this.expireDecision(
        decision.id,
        `Merge authorization invalidated before approval: ${staleReasons.join('; ') || 'snapshot changed'}`,
      );
      await this.audit.record({
        organizationId: scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: {
          decisionId: decision.id,
          reason: staleReasons.join('; ') || 'snapshot changed',
          storedSnapshotHash: stored.snapshotHash,
          currentSnapshotHash,
          previousStatus: 'PENDING',
        },
      });
      return {
        decisionId: decision.id,
        decisionStatus: 'EXPIRED',
        storedSnapshotHash: stored.snapshotHash,
        currentSnapshotHash,
        fresh: false,
        applied: 'failure',
        message: 'Pending merge authorization expired because the patch snapshot changed',
        github: { enabled: githubEnabled, status: 'skipped', detail: 'No status published' },
      };
    }
    return {
      decisionId: decision.id,
      decisionStatus: decision.status,
      storedSnapshotHash: stored.snapshotHash,
      currentSnapshotHash,
      fresh,
      applied: 'none',
      message:
        decision.status === 'PENDING'
          ? 'Merge authorization is still pending human approval'
          : 'Decision is not approved; no merge status published',
      github: { enabled: githubEnabled, status: 'skipped', detail: 'No status published' },
    };
  }

  private async expireDecision(decisionId: string, note: string): Promise<void> {
    await this.prisma.decision.updateMany({
      where: { id: decisionId, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'EXPIRED', resolutionNote: note },
    });
  }

  private async requirePatch(
    scope: ProjectScope,
    actor: AuthenticatedPrincipal,
    patchId: string,
    permission: string,
    ctx: RequestContext,
  ): Promise<PatchProposal> {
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
    return patch;
  }

  /**
   * Recomputes the snapshot that would be authorized right now. Returns null
   * when the patch is closed, the latest verification is not an independent
   * PASSED run, or any referenced artifact is no longer AVAILABLE.
   */
  async computeCurrentSnapshot(
    patch: PatchProposal,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{ snapshot: MergeSnapshot; snapshotHash: string } | null> {
    if (patch.status !== 'PROPOSED') return null;
    const [patchArtifact, latest] = await Promise.all([
      client.artifact.findFirst({
        where: { id: patch.patchArtifactId, projectId: patch.projectId, status: 'AVAILABLE' },
      }),
      client.verificationRun.findFirst({
        where: { projectId: patch.projectId, patchProposalId: patch.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    if (!patchArtifact) return null;
    const verification = await this.validVerification(patch, latest, client);
    if (!verification) return null;
    const snapshot = buildMergeSnapshot({
      projectId: patch.projectId,
      defectCaseId: patch.defectCaseId,
      patchProposalId: patch.id,
      authorPrincipalId: patch.authorPrincipalId,
      repository: patch.repository,
      pullRequestNumber: patch.pullRequestNumber,
      targetBranch: patch.targetBranch,
      baseCommit: patch.baseCommit,
      headSha: patch.headSha,
      patchArtifactId: patch.patchArtifactId,
      patchArtifactSha256: patchArtifact.sha256,
      verification,
    });
    return { snapshot, snapshotHash: mergeSnapshotHash(snapshot) };
  }

  private async validVerification(
    patch: PatchProposal,
    run: VerificationRun | null,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<MergeSnapshot['verification'] | null> {
    if (!run || run.status !== 'PASSED' || run.verifierPrincipalId === patch.authorPrincipalId) {
      return null;
    }
    if (attestationRequired() && !run.attestationVerifiedAt) return null;
    if (run.headSha !== patch.headSha) return null;
    if (!run.reportArtifactId || !run.completedAt) return null;
    const artifact: Artifact | null = await client.artifact.findFirst({
      where: { id: run.reportArtifactId, projectId: patch.projectId, status: 'AVAILABLE' },
    });
    if (!artifact) return null;
    if (artifact.artifactType !== 'relayforge.engineering.test-report') return null;
    return {
      id: run.id,
      verifierPrincipalId: run.verifierPrincipalId,
      reportArtifactId: artifact.id,
      reportSha256: artifact.sha256,
      completedAt: run.completedAt.toISOString(),
    };
  }
}
