import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  PATCH_COMMIT_PATTERN,
} from '@relayforge/engineering-domain';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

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
  headSha: string;
  baseRef: string;
  mergeCommitSha: string | null;
}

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
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    typeof state !== 'string' ||
    typeof headSha !== 'string' ||
    !PATCH_COMMIT_PATTERN.test(headSha) ||
    typeof baseRef !== 'string'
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
    headSha,
    baseRef,
    mergeCommitSha,
  };
}

/**
 * Handles inbound GitHub webhook deliveries after HMAC verification.
 *
 * - Delivery IDs are deduplicated in `github_webhook_deliveries` for replay
 *   protection (GitHub retries identical deliveries on non-2xx responses).
 * - `pull_request` synchronize/open events update the patch's `headSha` and
 *   expire any pending/approved authorization for the old commit.
 * - `closed` marks the patch MERGED (when merged) or WITHDRAWN.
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
            if (patch.headSha === event.headSha) continue;
            const changed = await tx.patchProposal.updateMany({
              where: { id: patch.id, status: 'PROPOSED', headSha: patch.headSha },
              data: { headSha: event.headSha },
            });
            if (changed.count !== 1) continue;
            touched += 1;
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
              },
            });
            await this.expireOpenAuthorizations(
              tx,
              patch,
              organizationId,
              requestId,
              `Pull request head changed to ${event.headSha}`,
              0,
            );
          } else if (event.action === 'closed') {
            if (patch.status !== 'PROPOSED') continue;
            const now = new Date();
            if (event.merged) {
              const changed = await tx.patchProposal.updateMany({
                where: { id: patch.id, status: 'PROPOSED' },
                data: { status: 'MERGED', mergedAt: now },
              });
              if (changed.count !== 1) continue;
              touched += 1;
              const approved = await tx.decision.findFirst({
                where: {
                  projectId: patch.projectId,
                  resourceType: 'patch_proposal',
                  resourceId: patch.id,
                  decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
                  action: MERGE_EXECUTE_ACTION,
                  status: 'APPROVED',
                },
                orderBy: [{ resolvedAt: 'desc' }, { id: 'desc' }],
                select: { id: true },
              });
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
                  approvedDecisionId: approved?.id ?? null,
                  source: 'github_webhook',
                },
              });
              await this.expireOpenAuthorizations(
                tx,
                patch,
                organizationId,
                requestId,
                'Pull request merged',
                1,
              );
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
                metadata: { source: 'github_webhook', action: event.action },
              });
              await this.expireOpenAuthorizations(
                tx,
                patch,
                organizationId,
                requestId,
                'Pull request closed without merge',
                1,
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
    previousStatus: 0 | 1,
  ): Promise<void> {
    void previousStatus;
    const open = await tx.decision.findMany({
      where: {
        projectId: patch.projectId,
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
        action: MERGE_EXECUTE_ACTION,
        status: { in: ['PENDING', 'APPROVED'] },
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
