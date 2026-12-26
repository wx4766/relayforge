import { Module } from '@nestjs/common';
import { AclModule } from './acl/acl.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { PolicyModule } from './policy/policy.module';
import { PrismaModule } from './prisma/prisma.module';
import { PrincipalsModule } from './principals/principals.module';
import { ProjectsModule } from './projects/projects.module';
import { TeamsModule } from './teams/teams.module';

@Module({
  imports: [
    PrismaModule,
    AuditModule,
    PolicyModule,
    AuthModule,
    HealthModule,
    PrincipalsModule,
    OrganizationsModule,
    ProjectsModule,
    TeamsModule,
    AclModule,
  ],
})
export class AppModule {}
