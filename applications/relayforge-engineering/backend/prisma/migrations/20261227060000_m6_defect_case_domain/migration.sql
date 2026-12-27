-- M6 Engineering Pack — DefectCase domain tables (additive only, forward-fix rollback)
--
-- Domain-owned tables (docs/architecture/05 §3.4): defect_cases, defect_case_evidence.
-- They currently share the Prisma migrations directory with ACK tables; directory
-- separation is deferred to M9 (recorded deviation Q-08 / doc-errata #13).
-- Seeds 4 Engineering Pack domain permissions and 9 project role grants:
-- cumulative 43 permissions / 5 roles / 87 role-permission grants.

-- CreateEnum
CREATE TYPE "DefectCaseStatus" AS ENUM ('SUSPECTED', 'EVIDENCE_COLLECTION', 'INVESTIGATING', 'NEED_MORE_EVIDENCE', 'CONFIRMED', 'NOT_A_DEFECT', 'DUPLICATE');

-- CreateTable
CREATE TABLE "defect_cases" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "severity" TEXT,
    "status" "DefectCaseStatus" NOT NULL DEFAULT 'SUSPECTED',
    "work_item_id" UUID,
    "created_by_principal_id" UUID NOT NULL,
    "classification_verdict" TEXT,
    "classification_rationale" TEXT,
    "root_cause_analysis" TEXT,
    "classification_evidence_artifact_ids" JSONB,
    "classified_by_principal_id" UUID,
    "classified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "defect_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "defect_case_evidence" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "defect_case_id" UUID NOT NULL,
    "artifact_id" UUID NOT NULL,
    "note" TEXT,
    "submitted_by_principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "defect_case_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "defect_cases_work_item_id_key" ON "defect_cases"("work_item_id");

-- CreateIndex
CREATE INDEX "defect_cases_project_id_status_created_at_idx" ON "defect_cases"("project_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "defect_cases_project_id_work_item_id_idx" ON "defect_cases"("project_id", "work_item_id");

-- CreateIndex
CREATE INDEX "defect_case_evidence_project_id_defect_case_id_idx" ON "defect_case_evidence"("project_id", "defect_case_id");

-- CreateIndex
CREATE INDEX "defect_case_evidence_artifact_id_idx" ON "defect_case_evidence"("artifact_id");

-- CreateIndex
CREATE UNIQUE INDEX "defect_case_evidence_defect_case_id_artifact_id_key" ON "defect_case_evidence"("defect_case_id", "artifact_id");

-- AddForeignKey
ALTER TABLE "defect_cases" ADD CONSTRAINT "defect_cases_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Seed M6 Engineering Pack domain permissions (idempotent)
INSERT INTO "permissions" ("key", "description") VALUES
    ('relayforge.engineering.defect.read', 'Read defect cases, evidence sets and classifications'),
    ('relayforge.engineering.defect.create', 'Create suspected defect cases linked to a work item'),
    ('relayforge.engineering.defect.manage', 'Update defect cases, transition status and attach evidence'),
    ('relayforge.engineering.defect.classify', 'Classify defect cases with rationale and evidence references')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('PROJECT_ADMIN', 'relayforge.engineering.defect.read'),
    ('PROJECT_ADMIN', 'relayforge.engineering.defect.create'),
    ('PROJECT_ADMIN', 'relayforge.engineering.defect.manage'),
    ('PROJECT_ADMIN', 'relayforge.engineering.defect.classify'),
    ('PROJECT_MEMBER', 'relayforge.engineering.defect.read'),
    ('PROJECT_MEMBER', 'relayforge.engineering.defect.create'),
    ('PROJECT_MEMBER', 'relayforge.engineering.defect.manage'),
    ('PROJECT_MEMBER', 'relayforge.engineering.defect.classify'),
    ('PROJECT_VIEWER', 'relayforge.engineering.defect.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
