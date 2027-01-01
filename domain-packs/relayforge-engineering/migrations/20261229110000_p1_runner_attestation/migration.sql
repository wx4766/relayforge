-- P1 RF-013: trusted-runner attestation on verification runs.
-- The verified Ed25519-signed statement is bound to the verification run id,
-- patch head SHA and report artifact digest; unsigned/legacy runs keep NULLs.
ALTER TABLE "verification_runs" ADD COLUMN "attestation" JSONB;
ALTER TABLE "verification_runs" ADD COLUMN "attestation_issuer" TEXT;
ALTER TABLE "verification_runs" ADD COLUMN "attestation_verified_at" TIMESTAMP(3);
