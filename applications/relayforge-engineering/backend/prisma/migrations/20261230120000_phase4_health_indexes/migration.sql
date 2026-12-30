-- Phase 4 (production readiness): supporting indexes for worker-health probes
-- and the stale PENDING_UPLOAD artifact lifecycle sweep.
-- Additive only; rollback is forward-fix (DROP INDEX in a later migration).
CREATE INDEX "inbox_entries_status_created_at_idx" ON "inbox_entries"("status", "created_at");
CREATE INDEX "artifacts_status_created_at_idx" ON "artifacts"("status", "created_at");
