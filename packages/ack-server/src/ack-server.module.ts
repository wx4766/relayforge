import { DynamicModule, Module } from '@nestjs/common';
import { AclModule } from './acl/acl.module';
import { AgentsModule } from './agents/agents.module';
import { ArtifactsModule } from './artifacts/artifacts.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { ChannelsModule } from './channels/channels.module';
import { DecisionPolicyModule } from './common/decision-policy';
import { RateLimitModule } from './common/rate-limit.service';
import { ConversationsModule } from './conversations/conversations.module';
import { DeliveryModule } from './delivery/delivery.module';
import { HealthModule } from './health/health.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PolicyModule } from './policy/policy.module';
import { PrincipalsModule } from './principals/principals.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProjectsModule } from './projects/projects.module';
import { TeamsModule } from './teams/teams.module';
import { WorkModule } from './work/work.module';

export interface AckServerModuleOptions {
  /** Additional Host-owned modules to compose in the same application context. */
  imports?: DynamicModule['imports'];
}

const ACK_CORE_MODULES = [
  PrismaModule,
  ObservabilityModule,
  DecisionPolicyModule,
  RateLimitModule,
  AuditModule,
  PolicyModule,
  AuthModule,
  HealthModule,
  PrincipalsModule,
  OrganizationsModule,
  ProjectsModule,
  TeamsModule,
  AclModule,
  AgentsModule,
  ConversationsModule,
  ChannelsModule,
  MessagingModule,
  DeliveryModule,
  WorkModule,
  ArtifactsModule,
] as const;

/**
 * Domain-agnostic ACK runtime (ADR-0022). A Host mounts this module once and
 * composes its own Domain Pack modules alongside it; the Host's `configureApp`
 * applies `/api/v1` via `configureAckServerApp`. Stage one shares the Host's
 * PostgreSQL database and Prisma schema (no cross-database transactions).
 */
@Module({})
export class AckServerModule {
  static forRoot(options: AckServerModuleOptions = {}): DynamicModule {
    return {
      module: AckServerModule,
      imports: [...ACK_CORE_MODULES, ...(options.imports ?? [])],
      exports: [...ACK_CORE_MODULES],
    };
  }
}
