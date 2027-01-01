-- M7 Engineering Pack — PatchProposal / VerificationRun / GitHub webhook dedupe
-- (additive only; forward-fix rollback). Domain-owned tables share the Prisma
-- migrations directory until the M9 directory split (Q-08).
-- Seeds 7 Engineering Pack domain permissions and 16 project-role grants:
-- cumulative 50 permissions / 5 roles / 103 role-permission grants.

-- CreateEnum
CREATE TYPE "PatchProposalStatus" AS ENUM ('PROPOSED', 'MERGED', 'SUPERSEDED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'PASSED', 'FAILED', 'ERROR', 'CANCELLED');

-- CreateTable
CREATE TABLE "patch_proposals" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "defect_case_id" UUID NOT NULL,
    "work_item_id" UUID,
    "author_principal_id" UUID NOT NULL,
    "repository" TEXT NOT NULL,
    "pull_request_number" INTEGER,
    "target_branch" TEXT NOT NULL,
    "base_commit" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "patch_artifact_id" UUID NOT NULL,
    "summary" TEXT NOT NULL,
    "risk_notes" TEXT,
    "status" "PatchProposalStatus" NOT NULL DEFAULT 'PROPOSED',
    "supersedes_patch_id" UUID,
    "merged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patch_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_runs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "patch_proposal_id" UUID NOT NULL,
    "verifier_principal_id" UUID NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "head_sha" TEXT,
    "report_artifact_id" UUID,
    "summary" TEXT,
    "environment" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "verification_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "github_webhook_deliveries" (
    "id" UUID NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "action" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "patch_proposals_supersedes_patch_id_key" ON "patch_proposals"("supersedes_patch_id");

-- CreateIndex
CREATE INDEX "patch_proposals_project_id_defect_case_id_status_idx" ON "patch_proposals"("project_id", "defect_case_id", "status");

-- CreateIndex
CREATE INDEX "patch_proposals_project_id_repository_pull_request_number_idx" ON "patch_proposals"("project_id", "repository", "pull_request_number");

-- CreateIndex
CREATE INDEX "verification_runs_project_id_patch_proposal_id_status_idx" ON "verification_runs"("project_id", "patch_proposal_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "github_webhook_deliveries_delivery_id_key" ON "github_webhook_deliveries"("delivery_id");

-- AddForeignKey
ALTER TABLE "patch_proposals" ADD CONSTRAINT "patch_proposals_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_runs" ADD CONSTRAINT "verification_runs_patch_proposal_id_fkey" FOREIGN KEY ("patch_proposal_id") REFERENCES "patch_proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed M7 Engineering Pack domain permissions (idempotent)
INSERT INTO "permissions" ("key", "description") VALUES
    ('relayforge.engineering.patch.read', 'Read patch proposals and their verification history'),
    ('relayforge.engineering.patch.manage', 'Propose, supersede and withdraw patch proposals'),
    ('relayforge.engineering.verification.read', 'Read verification runs and reports'),
    ('relayforge.engineering.verification.manage', 'Request and record independent verification results'),
    ('relayforge.engineering.merge.read', 'Read merge authorization decisions and GitHub gate status'),
    ('relayforge.engineering.merge.request', 'Request human merge authorization for a verified patch'),
    ('relayforge.engineering.merge.approve', 'Approve a merge authorization snapshot (human only)')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('PROJECT_ADMIN', 'relayforge.engineering.patch.read'),
    ('PROJECT_ADMIN', 'relayforge.engineering.patch.manage'),
    ('PROJECT_ADMIN', 'relayforge.engineering.verification.read'),
    ('PROJECT_ADMIN', 'relayforge.engineering.verification.manage'),
    ('PROJECT_ADMIN', 'relayforge.engineering.merge.read'),
    ('PROJECT_ADMIN', 'relayforge.engineering.merge.request'),
    ('PROJECT_ADMIN', 'relayforge.engineering.merge.approve'),
    ('PROJECT_MEMBER', 'relayforge.engineering.patch.read'),
    ('PROJECT_MEMBER', 'relayforge.engineering.patch.manage'),
    ('PROJECT_MEMBER', 'relayforge.engineering.verification.read'),
    ('PROJECT_MEMBER', 'relayforge.engineering.verification.manage'),
    ('PROJECT_MEMBER', 'relayforge.engineering.merge.read'),
    ('PROJECT_MEMBER', 'relayforge.engineering.merge.request'),
    ('PROJECT_VIEWER', 'relayforge.engineering.patch.read'),
    ('PROJECT_VIEWER', 'relayforge.engineering.verification.read'),
    ('PROJECT_VIEWER', 'relayforge.engineering.merge.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
