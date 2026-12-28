import { Global, Injectable, Module } from '@nestjs/common';
import type { Decision } from '@prisma/client';
import type { AuthenticatedPrincipal } from './auth-principal';
import type { RequestContext } from './decorators/current-principal.decorator';
import type { ProjectScope } from '../policy/policy.service';

export interface DecisionResolutionInput {
  actor: AuthenticatedPrincipal;
  scope: ProjectScope;
  decision: Decision;
  ctx: RequestContext;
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
