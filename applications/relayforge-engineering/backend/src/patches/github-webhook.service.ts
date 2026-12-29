import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  PATCH_COMMIT_PATTERN,
  mergeSnapshotHash,
  type MergeSnapshot,
} from '@relayforge/engineering-domain';
import { AuditService } from '../audit/audit.service';
import { recordUnauthorizedMerge } from '../observability/metrics';
import { withSpan } from '../observability/tracing';
import { PrismaService } from '../prisma/prisma.service';
import { extractStoredPayload } from './merge-authorization.service';
import { attestationRequired } from './attestation';

export interface WebhookProcessResult {
  status: 'processed' | 'duplicate' | 'ignored' | 'pong';
  message: string;
  patches?: number;
}

interface PullRequestEvent {
  action: string;
  repository: string;
  number: number;
  state: string;
  merged: boolean;
  draft: boolean;
  headSha: string;
  baseRef: string;
  baseSha: string | null;
  mergeCommitSha: string | null;
}

interface StoredPatch {
  id: string;
  projectId: string;
  defectCaseId: string;
  authorPrincipalId: string;
  repository: string;
  pullRequestNumber: number | null;
  targetBranch: string;
  baseCommit: string;
  headSha: string;
  patchArtifactId: string;
  status: string;
}

type MergeAuthorizationCheck =
  | { ok: true; decisionId: string; snapshotHash: string; verificationId: string }
  | { ok: false; reason: string; decisionId: string | null; snapshotHash: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePullRequestEvent(payload: unknown): PullRequestEvent | null {
  if (!isRecord(payload)) return null;
  const action = payload.action;
  const repository = isRecord(payload.repository) ? payload.repository.full_name : undefined;
  const pr = payload.pull_request;
  if (typeof action !== 'string' || typeof repository !== 'string' || !isRecord(pr)) return null;
  const number = pr.number;
  const state = pr.state;
  const head = pr.head;
  const base = pr.base;
  const headSha = isRecord(head) ? head.sha : undefined;
  const baseRef = isRecord(base) ? base.ref : undefined;
  const baseSha = isRecord(base) ? base.sha : undefined;
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    typeof state !== 'string' ||
    typeof headSha !== 'string' ||
    !PATCH_COMMIT_PATTERN.test(headSha) ||
    typeof baseRef !== 'string' ||
    baseRef.length === 0 ||
    baseRef.length > 200
  ) {
    return null;
  }
  const mergeCommitSha =
    typeof pr.merge_commit_sha === 'string' && PATCH_COMMIT_PATTERN.test(pr.merge_commit_sha)
      ? pr.merge_commit_sha
      : null;
  return {
    action,
    repository,
    number,
    state,
    merged: pr.merged === true,
    draft: pr.draft === true,
    headSha,
    baseRef,
    baseSha: typeof baseSha === 'string' && PATCH_COMMIT_PATTERN.test(baseSha) ? baseSha : null,
    mergeCommitSha,
  };
}

/**
 * Handles inbound GitHub webhook deliveries after HMAC verification.
 *
 * - Delivery IDs are deduplicated in `github_webhook_deliveries` for replay
 *   protection (GitHub retries identical deliveries on non-2xx responses).
 * - `opened`/`reopened`/`synchronize`/`edited` events update the patch's
 *   `headSha` and expire open authorizations when head OR base branch changes.
 *   A base-branch change is never written onto the patch to ratify an old
 *   approval (RF-002).
 * - `closed` + `merged` distinguishes a merge covered by a valid, fresh,
 *   snapshot-bound approval from an external/unauthorized merge (RF-003):
 *   the former becomes `MERGED`, the latter becomes `MERGED_UNAUTHORIZED`
 *   with security audit events. The external merge fact is always recorded.
 */
@Injectable()
export class GithubWebhookService {
  private readonly logger = new Logger(GithubWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async process(
    eventName: string,
    deliveryId: string,
    payload: unknown,
    requestId: string,
  ): Promise<WebhookProcessResult> {
    return withSpan(
      'github.webhook',
      {
        attributes: {
          'relayforge.github_event': eventName,
          'relayforge.github_delivery_id': deliveryId,
          ...(isRecord(payload) && typeof payload.action === 'string'
            ? { 'relayforge.github_action': payload.action.slice(0, 64) }
            : {}),
        },
      },
      async (span) => {
        const result = await this.processEvent(eventName, deliveryId, payload, requestId);
        span.setAttribute('relayforge.webhook_result', result.status);
        if (typeof result.patches === 'number') {
          span.setAttribute('relayforge.patches_touched', result.patches);
        }
        return result;
      },
    );
  }

  private async processEvent(
    eventName: string,
    deliveryId: string,
    payload: unknown,
    requestId: string,
  ): Promise<WebhookProcessResult> {
    if (eventName === 'ping') {
      return { status: 'pong', message: 'pong' };
    }
    const action =
      isRecord(payload) && typeof payload.action === 'string' ? payload.action.slice(0, 64) : null;
    const existing = await this.prisma.githubWebhookDelivery.findUnique({
      where: { deliveryId },
      select: { id: true },
    });
    if (existing) {
      return { status: 'duplicate', message: 'Webhook delivery already processed' };
    }
    if (eventName !== 'pull_request') {
      await this.recordDelivery(deliveryId, eventName, action);
      return { status: 'ignored', message: `Event ${eventName} is not handled` };
    }
    const event = parsePullRequestEvent(payload);
    if (!event) {
      await this.recordDelivery(deliveryId, eventName, action);
      return { status: 'ignored', message: 'Malformed pull_request payload' };
    }
    let unauthorizedMergeDetected = false;
    try {
      const patchesTouched = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "github_webhook_deliveries" WHERE "delivery_id" = ${deliveryId} FOR UPDATE`;
        const replay = await tx.githubWebhookDelivery.findUnique({
          where: { deliveryId },
          select: { id: true },
        });
        if (replay) return -1;
        const patches = await tx.patchProposal.findMany({
          where: {
            repository: { equals: event.repository, mode: 'insensitive' },
            pullRequestNumber: event.number,
          },
        });
        let touched = 0;
        for (const patch of patches) {
          const project = await tx.project.findUnique({
            where: { id: patch.projectId },
            select: { organizationId: true },
          });
          const organizationId = project?.organizationId ?? null;
          const active =
            event.action === 'opened' ||
            event.action === 'reopened' ||
            event.action === 'synchronize' ||
            event.action === 'edited';
          if (active && event.state === 'open') {
            if (patch.status !== 'PROPOSED') continue;
            const headChanged = patch.headSha !== event.headSha;
            const baseChanged = patch.targetBranch !== event.baseRef;
            if (!headChanged && !baseChanged) continue;
            if (headChanged) {
              const changed = await tx.patchProposal.updateMany({
                where: { id: patch.id, status: 'PROPOSED', headSha: patch.headSha },
                data: { headSha: event.headSha },
              });
              if (changed.count !== 1) continue;
              await this.audit.record({
                client: tx,
                organizationId,
                projectId: patch.projectId,
                action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_HEAD_UPDATED,
                resourceType: 'patch_proposal',
                resourceId: patch.id,
                outcome: 'SUCCESS',
                requestId,
                metadata: {
                  previousHeadSha: patch.headSha,
                  headSha: event.headSha,
                  source: 'github_webhook',
                  action: event.action,
                  deliveryId,
                },
              });
            }
            if (baseChanged) {
              // Never ratify the old approval by rewriting targetBranch: record
              // the observed base change, invalidate open approvals and leave
              // the patch target untouched.
              await this.audit.record({
                client: tx,
                organizationId,
                projectId: patch.projectId,
                action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_BASE_BRANCH_CHANGED,
                resourceType: 'patch_proposal',
                resourceId: patch.id,
                outcome: 'SUCCESS',
                requestId,
                metadata: {
                  previousTargetBranch: patch.targetBranch,
                  baseRef: event.baseRef,
                  baseSha: event.baseSha,
                  source: 'github_webhook',
                  action: event.action,
                  deliveryId,
                },
              });
            }
            touched += 1;
            await this.expireOpenAuthorizations(
              tx,
              { ...patch, headSha: event.headSha },
              organizationId,
              requestId,
              headChanged && baseChanged
                ? `Pull request head changed to ${event.headSha} and base branch changed to ${event.baseRef}`
                : headChanged
                  ? `Pull request head changed to ${event.headSha}`
                  : `Pull request base branch changed to ${event.baseRef}`,
            );
          } else if (event.action === 'closed') {
            if (patch.status !== 'PROPOSED') continue;
            const now = new Date();
            if (event.merged) {
              if (patch.headSha !== event.headSha) {
                // The PR merged a different commit than this proposal: it was
                // not the merged change. Record withdrawal and expire approvals.
                const changed = await tx.patchProposal.updateMany({
                  where: { id: patch.id, status: 'PROPOSED' },
                  data: { status: 'WITHDRAWN' },
                });
                if (changed.count !== 1) continue;
                touched += 1;
                await this.audit.record({
                  client: tx,
                  organizationId,
                  projectId: patch.projectId,
                  action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_WITHDRAWN,
                  resourceType: 'patch_proposal',
                  resourceId: patch.id,
                  outcome: 'SUCCESS',
                  requestId,
                  metadata: {
                    source: 'github_webhook',
                    action: event.action,
                    reason: 'external_merge_of_different_commit',
                    mergedHeadSha: event.headSha,
                    proposedHeadSha: patch.headSha,
                    baseRef: event.baseRef,
                    mergeCommitSha: event.mergeCommitSha,
                    deliveryId,
                  },
                });
                await this.expireOpenAuthorizations(
                  tx,
                  patch,
                  organizationId,
                  requestId,
                  'Pull request merged with a different commit',
                );
                continue;
              }
              const authorization = await this.validateAuthorizedMerge(tx, patch, event, now);
              if (authorization.ok) {
                const changed = await tx.patchProposal.updateMany({
                  where: { id: patch.id, status: 'PROPOSED' },
                  data: { status: 'MERGED', mergedAt: now },
                });
                if (changed.count !== 1) continue;
                touched += 1;
                await this.audit.record({
                  client: tx,
                  organizationId,
                  projectId: patch.projectId,
                  action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED,
                  resourceType: 'patch_proposal',
                  resourceId: patch.id,
                  outcome: 'SUCCESS',
                  requestId,
                  metadata: {
                    mergeCommitSha: event.mergeCommitSha,
                    headSha: event.headSha,
                    baseRef: event.baseRef,
                    baseSha: event.baseSha,
                    approvedDecisionId: authorization.decisionId,
                    snapshotHash: authorization.snapshotHash,
                    verificationId: authorization.verificationId,
                    source: 'github_webhook',
                    deliveryId,
                  },
                });
                await this.expireOpenAuthorizations(
                  tx,
                  patch,
                  organizationId,
                  requestId,
                  'Pull request merged',
                  authorization.decisionId,
                );
              } else {
                const changed = await tx.patchProposal.updateMany({
                  where: { id: patch.id, status: 'PROPOSED' },
                  data: { status: 'MERGED_UNAUTHORIZED', mergedAt: now },
                });
                if (changed.count !== 1) continue;
                touched += 1;
                unauthorizedMergeDetected = true;
                await this.audit.record({
                  client: tx,
                  organizationId,
                  projectId: patch.projectId,
                  action: ENGINEERING_PATCH_AUDIT_ACTIONS.EXTERNAL_MERGE_DETECTED,
                  resourceType: 'patch_proposal',
                  resourceId: patch.id,
                  outcome: 'FAILURE',
                  requestId,
                  metadata: {
                    reason: authorization.reason,
                    repository: patch.repository,
                    pullRequestNumber: patch.pullRequestNumber,
                    mergeCommitSha: event.mergeCommitSha,
                    headSha: event.headSha,
                    baseRef: event.baseRef,
                    baseSha: event.baseSha,
                    candidateDecisionId: authorization.decisionId,
                    snapshotHash: authorization.snapshotHash,
                    deliveryId,
                    source: 'github_webhook',
                  },
                });
                await this.audit.record({
                  client: tx,
                  organizationId,
                  projectId: patch.projectId,
                  action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_MERGED_UNAUTHORIZED,
                  resourceType: 'patch_proposal',
                  resourceId: patch.id,
                  outcome: 'FAILURE',
                  requestId,
                  metadata: {
                    reason: authorization.reason,
                    mergeCommitSha: event.mergeCommitSha,
                    headSha: event.headSha,
                    baseRef: event.baseRef,
                    candidateDecisionId: authorization.decisionId,
                    snapshotHash: authorization.snapshotHash,
                    deliveryId,
                    source: 'github_webhook',
                  },
                });
                this.logger.warn(
                  `Unauthorized external merge detected for patch ${patch.id} (${patch.repository}#${patch.pullRequestNumber}): ${authorization.reason}`,
                );
                await this.expireOpenAuthorizations(
                  tx,
                  patch,
                  organizationId,
                  requestId,
                  `Pull request merged without valid authorization: ${authorization.reason}`,
                );
              }
            } else {
              const changed = await tx.patchProposal.updateMany({
                where: { id: patch.id, status: 'PROPOSED' },
                data: { status: 'WITHDRAWN' },
              });
              if (changed.count !== 1) continue;
              touched += 1;
              await this.audit.record({
                client: tx,
                organizationId,
                projectId: patch.projectId,
                action: ENGINEERING_PATCH_AUDIT_ACTIONS.PATCH_WITHDRAWN,
                resourceType: 'patch_proposal',
                resourceId: patch.id,
                outcome: 'SUCCESS',
                requestId,
                metadata: { source: 'github_webhook', action: event.action, deliveryId },
              });
              await this.expireOpenAuthorizations(
                tx,
                patch,
                organizationId,
                requestId,
                'Pull request closed without merge',
              );
            }
          }
        }
        await tx.githubWebhookDelivery.create({
          data: { deliveryId, event: eventName, action },
        });
        return touched;
      });
      if (patchesTouched === -1) {
        return { status: 'duplicate', message: 'Webhook delivery already processed' };
      }
      if (unauthorizedMergeDetected) recordUnauthorizedMerge();
      return {
        status: 'processed',
        message: `Processed pull_request.${event.action}`,
        patches: patchesTouched,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        String(error.meta?.target ?? '').includes('delivery_id')
      ) {
        return { status: 'duplicate', message: 'Webhook delivery already processed' };
      }
      this.logger.error(
        `Failed to process GitHub webhook ${deliveryId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }

  /**
   * Validates that an external merge fact for `patch` is covered by a fresh,
   * APPROVED decision whose immutable snapshot exactly matches this merge and
   * whose evidence (patch artifact, verification run, report artifact) is
   * still valid for the merged head SHA (RF-003).
   */
  private async validateAuthorizedMerge(
    tx: Prisma.TransactionClient,
    patch: StoredPatch,
    event: PullRequestEvent,
    now: Date,
  ): Promise<MergeAuthorizationCheck> {
    const candidates = await tx.decision.findMany({
      where: {
        projectId: patch.projectId,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
        action: MERGE_EXECUTE_ACTION,
        status: 'APPROVED',
      },
      orderBy: [{ resolvedAt: 'desc' }, { id: 'desc' }],
      take: 5,
    });
    if (candidates.length === 0) {
      return {
        ok: false,
        reason: 'no approved merge authorization',
        decisionId: null,
        snapshotHash: null,
      };
    }
    let lastFailure: MergeAuthorizationCheck = {
      ok: false,
      reason: 'no valid approved merge authorization',
      decisionId: candidates[0]!.id,
      snapshotHash: null,
    };
    for (const decision of candidates) {
      const stored = extractStoredPayload(decision.payload);
      if (!stored || mergeSnapshotHash(stored.snapshot) !== stored.snapshotHash) {
        lastFailure = {
          ok: false,
          reason: 'decision payload is missing or corrupted',
          decisionId: decision.id,
          snapshotHash: stored?.snapshotHash ?? null,
        };
        continue;
      }
      const snapshot: MergeSnapshot = stored.snapshot;
      const fail = (reason: string): MergeAuthorizationCheck => ({
        ok: false,
        reason,
        decisionId: decision.id,
        snapshotHash: stored.snapshotHash,
      });
      if (decision.resolvedByPrincipalId === decision.requestedByPrincipalId) {
        lastFailure = fail('decision was self-approved');
        continue;
      }
      if (decision.expiresAt && decision.expiresAt.getTime() <= now.getTime()) {
        lastFailure = fail('authorization expired before the merge');
        continue;
      }
      if (!decision.resolvedAt) {
        lastFailure = fail('decision has no resolution timestamp');
        continue;
      }
      if (
        snapshot.projectId !== patch.projectId ||
        snapshot.patchProposalId !== patch.id ||
        snapshot.authorPrincipalId !== patch.authorPrincipalId ||
        snapshot.patchArtifactId !== patch.patchArtifactId
      ) {
        lastFailure = fail('snapshot does not match the patch proposal');
        continue;
      }
      if (snapshot.repository.toLowerCase() !== event.repository.toLowerCase()) {
        lastFailure = fail('snapshot repository does not match the merged pull request');
        continue;
      }
      if (snapshot.pullRequestNumber !== event.number) {
        lastFailure = fail('snapshot pull request number does not match the merged pull request');
        continue;
      }
      if (snapshot.headSha !== event.headSha) {
        lastFailure = fail('snapshot head SHA does not match the merged commit');
        continue;
      }
      if (snapshot.targetBranch !== event.baseRef) {
        lastFailure = fail('snapshot target branch does not match the merge base branch');
        continue;
      }
      const patchArtifact = await tx.artifact.findUnique({
        where: { id: snapshot.patchArtifactId },
      });
      if (
        !patchArtifact ||
        patchArtifact.projectId !== patch.projectId ||
        patchArtifact.status !== 'AVAILABLE' ||
        patchArtifact.sha256 !== snapshot.patchArtifactSha256
      ) {
        lastFailure = fail('approved patch artifact is no longer available with the approved hash');
        continue;
      }
      const run = await tx.verificationRun.findUnique({ where: { id: snapshot.verification.id } });
      const reportArtifact = await tx.artifact.findUnique({
        where: { id: snapshot.verification.reportArtifactId },
      });
      if (
        !run ||
        run.projectId !== patch.projectId ||
        run.patchProposalId !== patch.id ||
        run.status !== 'PASSED' ||
        run.headSha !== event.headSha ||
        run.verifierPrincipalId === patch.authorPrincipalId ||
        run.verifierPrincipalId !== snapshot.verification.verifierPrincipalId ||
        run.reportArtifactId !== snapshot.verification.reportArtifactId ||
        (attestationRequired() && !run.attestationVerifiedAt) ||
        !run.completedAt ||
        run.completedAt.toISOString() !== snapshot.verification.completedAt
      ) {
        lastFailure = fail('approved verification run is no longer valid for the merged head');
        continue;
      }
      if (
        !reportArtifact ||
        reportArtifact.projectId !== patch.projectId ||
        reportArtifact.status !== 'AVAILABLE' ||
        reportArtifact.artifactType !== 'relayforge.engineering.test-report' ||
        reportArtifact.sha256 !== snapshot.verification.reportSha256
      ) {
        lastFailure = fail('approved verification report artifact is missing or modified');
        continue;
      }
      const latestRun = await tx.verificationRun.findFirst({
        where: { projectId: patch.projectId, patchProposalId: patch.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      if (!latestRun || latestRun.id !== run.id) {
        lastFailure = fail('a newer verification run superseded the approved verification');
        continue;
      }
      return {
        ok: true,
        decisionId: decision.id,
        snapshotHash: stored.snapshotHash,
        verificationId: run.id,
      };
    }
    return lastFailure;
  }

  private async recordDelivery(
    deliveryId: string,
    event: string,
    action: string | null,
  ): Promise<void> {
    try {
      await this.prisma.githubWebhookDelivery.create({
        data: { deliveryId, event, action },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
        throw error;
      }
    }
  }

  private async expireOpenAuthorizations(
    tx: Prisma.TransactionClient,
    patch: { id: string; projectId: string; headSha: string },
    organizationId: string | null,
    requestId: string,
    reason: string,
    excludeDecisionId?: string,
  ): Promise<void> {
    const open = await tx.decision.findMany({
      where: {
        projectId: patch.projectId,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
        action: MERGE_EXECUTE_ACTION,
        status: { in: ['PENDING', 'APPROVED'] },
        ...(excludeDecisionId ? { id: { not: excludeDecisionId } } : {}),
      },
      select: { id: true, status: true },
    });
    for (const decision of open) {
      const changed = await tx.decision.updateMany({
        where: { id: decision.id, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'EXPIRED', resolutionNote: reason },
      });
      if (changed.count !== 1) continue;
      await this.audit.record({
        client: tx,
        organizationId,
        projectId: patch.projectId,
        action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        outcome: 'SUCCESS',
        requestId,
        metadata: {
          decisionId: decision.id,
          previousStatus: decision.status,
          reason,
          headSha: patch.headSha,
        },
      });
    }
  }
}
