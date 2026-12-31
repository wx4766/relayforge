import { Module } from '@nestjs/common';
import { AclModule } from './acl/acl.module';
import { AgentsModule } from './agents/agents.module';
import { ArtifactsModule } from './artifacts/artifacts.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { DecisionPolicyModule } from './common/decision-policy';
import { RateLimitModule } from './common/rate-limit.service';
import { ChannelsModule } from './channels/channels.module';
import { ConversationsModule } from './conversations/conversations.module';
import { DeliveryModule } from './delivery/delivery.module';
import { DefectsModule } from './defects/defects.module';
import { HealthModule } from './health/health.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { OpsModule } from './ops/ops.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PatchesModule } from './patches/patches.module';
import { PolicyModule } from './policy/policy.module';
import { PrismaModule } from './prisma/prisma.module';
import { PrincipalsModule } from './principals/principals.module';
import { ProjectsModule } from './projects/projects.module';
import { TeamsModule } from './teams/teams.module';
import { WorkModule } from './work/work.module';

@Module({
  imports: [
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
    DefectsModule,
    PatchesModule,
    OpsModule,
  ],
})
export class AppModule {}
