import { Global, Injectable, Module } from '@nestjs/common';
import type { Decision, Prisma } from '@prisma/client';
import type { AuthenticatedPrincipal } from './auth-principal';
import type { RequestContext } from './decorators/current-principal.decorator';
import type { ProjectScope } from '../policy/policy.service';

export interface DecisionResolutionInput {
  actor: AuthenticatedPrincipal;
  scope: ProjectScope;
  /** The decision row re-read under `FOR UPDATE` inside the resolution transaction. */
  decision: Decision;
  ctx: RequestContext;
  /**
   * Resolution transaction client. Domain policies must perform every read
   * that feeds the approval decision through this client so the validation and
   * the `PENDING -> APPROVED/REJECTED` write commit atomically (RF-017 #1).
   */
  tx: Prisma.TransactionClient;
}

/**
 * Domain-owned guard evaluated by the generic Decision runtime before a
 * PENDING decision may be resolved. This keeps domain approval rules (e.g.
 * merge authorizations requiring the domain permission plus separation of
 * duties) out of ACK core while enforcing them at the single server-side
 * policy decision point.
 */
export interface DecisionResolutionPolicy {
  decisionType: string;
  assertAllowed(input: DecisionResolutionInput): Promise<void>;
}

export interface DecisionPolicyStaleErrorOptions {
  message: string;
  /** Resolution note written when the decision is marked EXPIRED. */
  note: string;
  audit: {
    action: string;
    resourceType: string;
    resourceId: string;
    metadata?: Record<string, unknown>;
  };
  details?: Record<string, unknown>;
}

/**
 * Thrown by a domain policy when the resources bound to a pending decision
 * changed before resolution. The resolution transaction rolls back (the
 * approval is refused with 409); the decision runtime then expires the stale
 * decision and records the policy-provided audit event in a fresh transaction.
 */
export class DecisionPolicyStaleError extends Error {
  readonly options: DecisionPolicyStaleErrorOptions;

  constructor(options: DecisionPolicyStaleErrorOptions) {
    super(options.message);
    this.name = 'DecisionPolicyStaleError';
    this.options = options;
  }
}

@Injectable()
export class DecisionPolicyRegistry {
  private readonly policies = new Map<string, DecisionResolutionPolicy>();

  register(policy: DecisionResolutionPolicy): void {
    this.policies.set(policy.decisionType, policy);
  }

  find(decisionType: string): DecisionResolutionPolicy | undefined {
    return this.policies.get(decisionType);
  }
}

@Global()
@Module({
  providers: [DecisionPolicyRegistry],
  exports: [DecisionPolicyRegistry],
})
export class DecisionPolicyModule {}
