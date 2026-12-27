-- M5 Evidence / Artifact metadata (additive only, forward-fix rollback)
--
-- Adds the artifacts table and ArtifactStatus enum (ADR-0009), and turns
-- message_artifacts.artifact_id into a real foreign key to artifacts.
-- Bytes never live in PostgreSQL: storage_key is server-generated and unique,
-- and content is only size-capped and SHA-256 verified in M5-02.
-- Seeds 3 M5 permissions and 6 project role grants (project admin 3,
-- project member 2, project viewer 1).

-- CreateEnum
CREATE TYPE "ArtifactStatus" AS ENUM ('PENDING_UPLOAD', 'AVAILABLE', 'REJECTED', 'DELETED');

-- CreateTable
CREATE TABLE "artifacts" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "artifact_type" TEXT NOT NULL DEFAULT 'file',
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "supersedes_artifact_id" UUID,
    "status" "ArtifactStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "storage_key" TEXT NOT NULL,
    "source_principal_id" UUID NOT NULL,
    "work_item_id" UUID,
    "execution_id" UUID,
    "retention_until" TIMESTAMP(3),
    "available_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_storage_key_key" ON "artifacts"("storage_key");

-- CreateIndex
CREATE INDEX "artifacts_project_id_created_at_idx" ON "artifacts"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "artifacts_project_id_status_idx" ON "artifacts"("project_id", "status");

-- CreateIndex
CREATE INDEX "artifacts_project_id_work_item_id_idx" ON "artifacts"("project_id", "work_item_id");

-- CreateIndex
CREATE INDEX "artifacts_project_id_execution_id_idx" ON "artifacts"("project_id", "execution_id");

-- AddForeignKey
ALTER TABLE "message_artifacts" ADD CONSTRAINT "message_artifacts_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "artifacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_source_principal_id_fkey" FOREIGN KEY ("source_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_supersedes_artifact_id_fkey" FOREIGN KEY ("supersedes_artifact_id") REFERENCES "artifacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Seed M5 permissions (idempotent)
INSERT INTO "permissions" ("key", "description") VALUES
    ('ack.artifact.read', 'Read artifact metadata and obtain short-lived download URLs'),
    ('ack.artifact.create', 'Create artifact upload requests and finalize uploads'),
    ('ack.artifact.manage', 'Delete artifacts and manage retention within a project')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('PROJECT_ADMIN', 'ack.artifact.read'),
    ('PROJECT_ADMIN', 'ack.artifact.create'),
    ('PROJECT_ADMIN', 'ack.artifact.manage'),
    ('PROJECT_MEMBER', 'ack.artifact.read'),
    ('PROJECT_MEMBER', 'ack.artifact.create'),
    ('PROJECT_VIEWER', 'ack.artifact.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
