-- M1 ACK Foundation migration (M1-01 identity, M1-02 organization/project/team,
-- M1-03 membership/RBAC/ACL, M1-04 audit support).
-- Additive only: no existing table or data is modified.
-- Rollback/restore: forward-fix migration or restore from backup
-- (docs/development/migration-policy.md). Destructive changes require human approval.
-- CreateEnum
CREATE TYPE "PrincipalKind" AS ENUM ('HUMAN', 'AGENT');

-- CreateEnum
CREATE TYPE "PrincipalStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "CredentialType" AS ENUM ('PASSWORD', 'REFRESH_TOKEN', 'AGENT_SECRET');

-- CreateEnum
CREATE TYPE "CredentialStatus" AS ENUM ('ACTIVE', 'ROTATED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AgentRegistrationStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "OrganizationStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "TeamStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "AclEffect" AS ENUM ('ALLOW', 'DENY');

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'DENIED', 'FAILURE');

-- CreateEnum
CREATE TYPE "RoleScope" AS ENUM ('ORGANIZATION', 'PROJECT');

-- CreateTable
CREATE TABLE "principals" (
    "id" UUID NOT NULL,
    "kind" "PrincipalKind" NOT NULL,
    "display_name" TEXT NOT NULL,
    "email" TEXT,
    "status" "PrincipalStatus" NOT NULL DEFAULT 'ACTIVE',
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "principals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credentials" (
    "id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "type" "CredentialType" NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "status" "CredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "label" TEXT,
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_reason" TEXT,

    CONSTRAINT "credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_registrations" (
    "id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "AgentRegistrationStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "agent_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "OrganizationStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_memberships" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "role_key" TEXT NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "organization_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_memberships" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "role_key" TEXT NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "project_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teams" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "TeamStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_memberships" (
    "id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "key" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "roles" (
    "key" TEXT NOT NULL,
    "scope" "RoleScope" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_key" TEXT NOT NULL,
    "permission_key" TEXT NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_key","permission_key")
);

-- CreateTable
CREATE TABLE "resource_acls" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "principal_id" UUID NOT NULL,
    "permission_key" TEXT NOT NULL,
    "effect" "AclEffect" NOT NULL,
    "created_by_principal_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "resource_acls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "project_id" UUID,
    "actor_principal_id" UUID,
    "actor_kind" "PrincipalKind",
    "action" TEXT NOT NULL,
    "resource_type" TEXT,
    "resource_id" TEXT,
    "outcome" "AuditOutcome" NOT NULL,
    "request_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "principals_email_key" ON "principals"("email");

-- CreateIndex
CREATE INDEX "principals_kind_status_idx" ON "principals"("kind", "status");

-- CreateIndex
CREATE INDEX "credentials_principal_id_type_status_idx" ON "credentials"("principal_id", "type", "status");

-- CreateIndex
CREATE INDEX "credentials_secret_hash_idx" ON "credentials"("secret_hash");

-- CreateIndex
CREATE UNIQUE INDEX "agent_registrations_principal_id_key" ON "agent_registrations"("principal_id");

-- CreateIndex
CREATE INDEX "agent_registrations_organization_id_status_idx" ON "agent_registrations"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE INDEX "organizations_status_idx" ON "organizations"("status");

-- CreateIndex
CREATE INDEX "organization_memberships_principal_id_status_idx" ON "organization_memberships"("principal_id", "status");

-- CreateIndex
CREATE INDEX "organization_memberships_organization_id_role_key_status_idx" ON "organization_memberships"("organization_id", "role_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "organization_memberships_organization_id_principal_id_key" ON "organization_memberships"("organization_id", "principal_id");

-- CreateIndex
CREATE INDEX "projects_organization_id_status_idx" ON "projects"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_slug_key" ON "projects"("organization_id", "slug");

-- CreateIndex
CREATE INDEX "project_memberships_principal_id_status_idx" ON "project_memberships"("principal_id", "status");

-- CreateIndex
CREATE INDEX "project_memberships_project_id_role_key_status_idx" ON "project_memberships"("project_id", "role_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "project_memberships_project_id_principal_id_key" ON "project_memberships"("project_id", "principal_id");

-- CreateIndex
CREATE INDEX "teams_project_id_status_idx" ON "teams"("project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "teams_project_id_slug_key" ON "teams"("project_id", "slug");

-- CreateIndex
CREATE INDEX "team_memberships_project_id_principal_id_idx" ON "team_memberships"("project_id", "principal_id");

-- CreateIndex
CREATE INDEX "team_memberships_principal_id_idx" ON "team_memberships"("principal_id");

-- CreateIndex
CREATE UNIQUE INDEX "team_memberships_team_id_principal_id_key" ON "team_memberships"("team_id", "principal_id");

-- CreateIndex
CREATE INDEX "resource_acls_project_id_resource_type_resource_id_idx" ON "resource_acls"("project_id", "resource_type", "resource_id");

-- CreateIndex
CREATE UNIQUE INDEX "resource_acls_project_id_resource_type_resource_id_principa_key" ON "resource_acls"("project_id", "resource_type", "resource_id", "principal_id", "permission_key");

-- CreateIndex
CREATE INDEX "audit_events_project_id_created_at_idx" ON "audit_events"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_organization_id_created_at_idx" ON "audit_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_actor_principal_id_created_at_idx" ON "audit_events"("actor_principal_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_action_created_at_idx" ON "audit_events"("action", "created_at");

-- AddForeignKey
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_registrations" ADD CONSTRAINT "agent_registrations_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_registrations" ADD CONSTRAINT "agent_registrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_role_key_fkey" FOREIGN KEY ("role_key") REFERENCES "roles"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memberships" ADD CONSTRAINT "project_memberships_role_key_fkey" FOREIGN KEY ("role_key") REFERENCES "roles"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_key_fkey" FOREIGN KEY ("role_key") REFERENCES "roles"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_key_fkey" FOREIGN KEY ("permission_key") REFERENCES "permissions"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_acls" ADD CONSTRAINT "resource_acls_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_acls" ADD CONSTRAINT "resource_acls_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_acls" ADD CONSTRAINT "resource_acls_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "principals"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Seed reference data (idempotent): permissions, system roles, role grants.
-- Must match SYSTEM_ROLE_DEFINITIONS in packages/ack-core/src/index.ts.
-- ---------------------------------------------------------------------------

INSERT INTO "permissions" ("key", "description") VALUES
    ('ack.org.create', 'Create a new organization (self-service for authenticated humans)'),
    ('ack.org.read', 'Read organization metadata and membership'),
    ('ack.org.update', 'Update organization settings'),
    ('ack.org.disable', 'Disable an organization'),
    ('ack.principal.read', 'Read principals within an authorized scope'),
    ('ack.principal.manage', 'Create, disable and rotate credentials of principals'),
    ('ack.membership.read', 'List organization or project memberships'),
    ('ack.membership.manage', 'Grant, update or revoke memberships'),
    ('ack.project.create', 'Create projects within an organization'),
    ('ack.project.read', 'Read a project'),
    ('ack.project.update', 'Update project settings'),
    ('ack.project.disable', 'Disable a project'),
    ('ack.team.read', 'Read teams and team membership'),
    ('ack.team.manage', 'Create, update, disable teams and manage team membership'),
    ('ack.acl.manage', 'Manage resource ACL entries'),
    ('ack.audit.read', 'Read organization audit events')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "roles" ("key", "scope", "name", "description", "is_system") VALUES
    ('ORG_ADMIN', 'ORGANIZATION', 'Organization Admin', 'Manages the organization, its principals, members and audit access.', true),
    ('ORG_MEMBER', 'ORGANIZATION', 'Organization Member', 'Belongs to the organization; project access still requires project membership.', true),
    ('PROJECT_ADMIN', 'PROJECT', 'Project Admin', 'Manages the project, its teams, members, resource ACLs and settings.', true),
    ('PROJECT_MEMBER', 'PROJECT', 'Project Member', 'Reads the project, its teams, members and principals.', true),
    ('PROJECT_VIEWER', 'PROJECT', 'Project Viewer', 'Read-only access to the project itself.', true)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('ORG_ADMIN', 'ack.org.read'),
    ('ORG_ADMIN', 'ack.org.update'),
    ('ORG_ADMIN', 'ack.org.disable'),
    ('ORG_ADMIN', 'ack.principal.read'),
    ('ORG_ADMIN', 'ack.principal.manage'),
    ('ORG_ADMIN', 'ack.membership.read'),
    ('ORG_ADMIN', 'ack.membership.manage'),
    ('ORG_ADMIN', 'ack.project.create'),
    ('ORG_ADMIN', 'ack.audit.read'),
    ('ORG_MEMBER', 'ack.org.read'),
    ('ORG_MEMBER', 'ack.membership.read'),
    ('PROJECT_ADMIN', 'ack.project.read'),
    ('PROJECT_ADMIN', 'ack.project.update'),
    ('PROJECT_ADMIN', 'ack.project.disable'),
    ('PROJECT_ADMIN', 'ack.team.read'),
    ('PROJECT_ADMIN', 'ack.team.manage'),
    ('PROJECT_ADMIN', 'ack.membership.read'),
    ('PROJECT_ADMIN', 'ack.membership.manage'),
    ('PROJECT_ADMIN', 'ack.principal.read'),
    ('PROJECT_ADMIN', 'ack.acl.manage'),
    ('PROJECT_MEMBER', 'ack.project.read'),
    ('PROJECT_MEMBER', 'ack.team.read'),
    ('PROJECT_MEMBER', 'ack.membership.read'),
    ('PROJECT_MEMBER', 'ack.principal.read'),
    ('PROJECT_VIEWER', 'ack.project.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
