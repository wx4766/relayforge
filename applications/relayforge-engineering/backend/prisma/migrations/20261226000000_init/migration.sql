-- M0 baseline migration: infrastructure metadata table only.
-- Rollback/restore: forward-fix migration or restore from backup; see ADR-002 and
-- docs/development/migrations.md. Destructive changes require human approval.
CREATE TABLE "system_meta" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_meta_pkey" PRIMARY KEY ("key")
);
