-- P0-A Artifact immutable finalization:
--   * `staging_key` is the one-time upload target (clients only receive a
--     presigned PUT for staging keys).
--   * `storage_key` remains the server-controlled final key; existing rows get
--     their old single key preserved as the staging key so pre-migration
--     pending uploads still finalize through copy promotion.
--   * `storage_version_id` records the object-store version of the promoted
--     immutable object.
-- P0-C Authorized vs unauthorized merge:
--   * PatchProposalStatus gains MERGED_UNAUTHORIZED for external merges that
--     were not covered by a valid, fresh merge authorization decision.

ALTER TYPE "PatchProposalStatus" ADD VALUE IF NOT EXISTS 'MERGED_UNAUTHORIZED';

ALTER TABLE "artifacts" ADD COLUMN "staging_key" TEXT;
ALTER TABLE "artifacts" ADD COLUMN "storage_version_id" TEXT;

UPDATE "artifacts"
SET "staging_key" = "storage_key",
    "storage_key" = "storage_key" || '/v' || "version"
WHERE "staging_key" IS NULL;
