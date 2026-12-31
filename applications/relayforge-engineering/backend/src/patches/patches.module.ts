import { HttpStatus, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';
import {
  ENGINEERING_PATCH_AUDIT_ACTIONS,
  ENGINEERING_PATCH_MESSAGE_SCHEMAS,
  ENGINEERING_PATCH_PERMISSIONS,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  mergeSnapshotHash,
  type EngineeringMessageSchema,
} from '@relayforge/engineering-domain';
import { apiError } from '../common/api-error';
import {
  DecisionPolicyRegistry,
  DecisionPolicyStaleError,
  type DecisionResolutionInput,
} from '../common/decision-policy';
import { DeliveryModule } from '../delivery/delivery.module';
import { MessageSchemaRegistry } from '../messaging/schema-registry.service';
import { MessagingModule } from '../messaging/messaging.module';
import { PolicyService } from '../policy/policy.service';
import { StorageModule } from '../artifacts/storage/storage.module';
import { GitHubWebhookController } from './github-webhook.controller';
import { GithubWebhookService } from './github-webhook.service';
import { GITHUB_CONFIG, loadGitHubIntegrationConfig } from './github/github.config';
import { GitHubService } from './github/github.service';
import { MergeAuthorizationService, extractStoredPayload } from './merge-authorization.service';
import { PatchesController } from './patches.controller';
import { PatchesService } from './patches.service';

@Injectable()
export class EngineeringPatchSchemaRegistrar implements OnModuleInit {
  constructor(
    private readonly registry: MessageSchemaRegistry,
    private readonly decisionPolicies: DecisionPolicyRegistry,
    private readonly policy: PolicyService,
    private readonly mergeAuthorization: MergeAuthorizationService,
  ) {}

  onModuleInit(): void {
    for (const definition of ENGINEERING_PATCH_MESSAGE_SCHEMAS) {
      if (!this.registry.has(definition.schema, definition.version)) {
        this.registry.register(definition as EngineeringMessageSchema);
      }
    }
    this.decisionPolicies.register({
      decisionType: MERGE_AUTHORIZATION_DECISION_TYPE,
      assertAllowed: (input) => this.assertMergeApprovalAllowed(input),
    });
  }

  /**
   * RF-007 Merge approval policy enforcement (server-side, domain-owned):
   * human actor + `ack.decision.decide` (enforced by the generic runtime) +
   * `relayforge.engineering.merge.approve` + current project membership +
   * separation of duties (neither requester nor patch author) + the stored
   * snapshot must still match the current patch/verification/artifact state.
   */
  private async assertMergeApprovalAllowed(input: DecisionResolutionInput): Promise<void> {
    const { actor, scope, decision, ctx, tx } = input;
    const permission = ENGINEERING_PATCH_PERMISSIONS.MERGE_APPROVE;
    const base = {
      organizationId: scope.organization.id,
      projectId: decision.projectId,
      requestId: ctx.requestId,
    };
    if (actor.kind !== 'HUMAN') {
      await this.policy.deny(actor, {
        ...base,
        permission,
        reason: 'HUMAN_REQUIRED',
        resourceType: 'decision',
        resourceId: decision.id,
      });
    }
    if (!(await this.policy.roleHasPermission(scope.projectRoleKey, permission))) {
      await this.policy.deny(actor, {
        ...base,
        permission,
        reason: 'ROLE_PERMISSION_MISSING',
        resourceType: 'decision',
        resourceId: decision.id,
      });
    }
    // Serialize against concurrent verification completion / patch updates:
    // this lock and the one taken by `completeVerificationRun` order both
    // transactions, so the snapshot validated here cannot change before the
    // approval commits (RF-017 #1).
    await tx.$queryRaw`SELECT "id" FROM "patch_proposals" WHERE "id"::text = ${decision.resourceId} FOR UPDATE`;
    const patch = await tx.patchProposal.findFirst({
      where: { id: decision.resourceId, projectId: decision.projectId },
    });
    if (!patch) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Patch proposal not found');
    }
    if (patch.authorPrincipalId === actor.principalId) {
      await this.policy.deny(actor, {
        ...base,
        permission,
        reason: 'PATCH_AUTHOR_APPROVAL_FORBIDDEN',
        resourceType: 'patch_proposal',
        resourceId: patch.id,
        message: 'Patch authors cannot approve merge authorization for their own patch',
      });
    }
    if (patch.status !== 'PROPOSED') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `Patch proposal in status ${patch.status} cannot be approved for merge`,
      );
    }
    const stored = extractStoredPayload(decision.payload);
    if (!stored || mergeSnapshotHash(stored.snapshot) !== stored.snapshotHash) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Merge authorization snapshot payload is missing or corrupted',
      );
    }
    const current = await this.mergeAuthorization.computeCurrentSnapshot(patch, tx);
    if (!current || current.snapshotHash !== stored.snapshotHash) {
      // The resources moved after the request was created: refuse the approval
      // and let the decision runtime expire the stale pending decision.
      throw new DecisionPolicyStaleError({
        message: 'Merge authorization snapshot is stale; request a new authorization',
        note: 'Merge authorization snapshot changed before approval',
        audit: {
          action: ENGINEERING_PATCH_AUDIT_ACTIONS.MERGE_INVALIDATED,
          resourceType: 'patch_proposal',
          resourceId: patch.id,
          metadata: {
            decisionId: decision.id,
            reason: 'snapshot_changed_before_approval',
            storedSnapshotHash: stored.snapshotHash,
            currentSnapshotHash: current?.snapshotHash ?? null,
          },
        },
        details: {
          decisionId: decision.id,
          storedSnapshotHash: stored.snapshotHash,
          currentSnapshotHash: current?.snapshotHash ?? null,
        },
      });
    }
  }
}

@Module({
  imports: [MessagingModule, DeliveryModule, StorageModule],
  controllers: [PatchesController, GitHubWebhookController],
  providers: [
    PatchesService,
    MergeAuthorizationService,
    GithubWebhookService,
    EngineeringPatchSchemaRegistrar,
    GitHubService,
    {
      provide: GITHUB_CONFIG,
      useFactory: () => loadGitHubIntegrationConfig(),
    },
  ],
  exports: [PatchesService, MergeAuthorizationService, GitHubService],
})
export class PatchesModule {}
