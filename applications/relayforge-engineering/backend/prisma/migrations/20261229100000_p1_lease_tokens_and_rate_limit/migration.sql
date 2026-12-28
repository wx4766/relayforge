-- P1 RF-006: per-claim lease token fencing for outbox events and deliveries.
-- `locked_by` stays as an observability label only; every claim generates a
-- fresh opaque `lease_token` that must match (together with status and an
-- unexpired lease) for complete/retry/dead-letter transitions.
ALTER TABLE "outbox_events" ADD COLUMN "lease_token" TEXT;
ALTER TABLE "deliveries" ADD COLUMN "lease_token" TEXT;

-- P1 RF-010: shared distributed rate-limit counters.
CREATE TABLE "rate_limit_buckets" (
    "key" TEXT NOT NULL,
    "window_started_at" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "rate_limit_buckets_expires_at_idx" ON "rate_limit_buckets"("expires_at");
