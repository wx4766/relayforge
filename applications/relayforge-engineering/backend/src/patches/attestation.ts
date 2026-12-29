import { createPublicKey, verify } from 'node:crypto';
import {
  RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS,
  stableCanonicalJson,
  validateRunnerAttestationStatement,
  type RunnerAttestationStatement,
} from '@relayforge/engineering-domain';

export interface VerifiedRunnerAttestation {
  statement: RunnerAttestationStatement;
  issuer: string;
  verifiedAt: Date;
}

export type RunnerAttestationCheck =
  { ok: true; result: VerifiedRunnerAttestation } | { ok: false; issues: string[] };

/** Global verification policy: when enabled, PASSED/FAILED require a verified attestation. */
export function attestationRequired(): boolean {
  const raw = process.env.VERIFICATION_REQUIRE_ATTESTATION;
  return raw === 'true' || raw === '1';
}

/**
 * Trusted runners are configured as JSON in VERIFICATION_TRUSTED_RUNNERS:
 *   { "<issuer>": "<base64 DER (SPKI) Ed25519 public key>", ... }
 * Missing/invalid configuration means no runner is trusted (fail closed for any
 * supplied attestation).
 */
function trustedRunnerKeys(): Map<string, string> {
  const raw = process.env.VERIFICATION_TRUSTED_RUNNERS;
  const keys = new Map<string, string>();
  if (!raw) return keys;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return keys;
    for (const [issuer, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.length > 0) keys.set(issuer, value);
    }
  } catch {
    return keys;
  }
  return keys;
}

/**
 * Verifies a trusted-runner attestation: closed statement schema + binding to
 * the run/head/report/repository + freshness + Ed25519 signature over the
 * canonical JSON of the statement using a configured trusted runner key.
 */
export function verifyRunnerAttestation(
  raw: unknown,
  expected: {
    verificationRunId: string;
    headSha: string;
    reportSha256: string;
    repository: string;
    now?: Date;
    maxAgeSeconds?: number;
  },
): RunnerAttestationCheck {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, issues: ['attestation must be a JSON object'] };
  }
  const record = raw as Record<string, unknown>;
  const issues: string[] = [];
  const signature = record.signature;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
    issues.push('attestation.signature must be a base64 Ed25519 signature');
  } else if (Buffer.from(signature, 'base64').length !== 64) {
    issues.push('attestation.signature must decode to 64 bytes');
  }
  const { signature: _signature, ...statementRaw } = record;
  const now = expected.now ?? new Date();
  const validated = validateRunnerAttestationStatement(statementRaw, {
    now,
    maxAgeSeconds: expected.maxAgeSeconds ?? RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS,
  });
  if (!validated.ok) {
    issues.push(...validated.issues);
  } else {
    const statement = validated.statement;
    if (statement.verificationRunId !== expected.verificationRunId) {
      issues.push('attestation.verificationRunId must match the verification run under completion');
    }
    if (statement.headSha !== expected.headSha) {
      issues.push('attestation.headSha must match the patch head SHA under verification');
    }
    if (statement.reportSha256 !== expected.reportSha256) {
      issues.push('attestation.reportSha256 must match the report artifact digest');
    }
    if (statement.repository.toLowerCase() !== expected.repository.toLowerCase()) {
      issues.push('attestation.repository must match the patch repository');
    }
  }
  if (issues.length > 0 || !validated.ok) {
    return { ok: false, issues };
  }
  const statement = validated.statement;
  const keyText = trustedRunnerKeys().get(statement.issuer);
  if (!keyText) {
    return {
      ok: false,
      issues: [`attestation issuer "${statement.issuer}" is not a trusted runner`],
    };
  }
  let signatureValid = false;
  try {
    const key = createPublicKey({
      key: Buffer.from(keyText, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (key.asymmetricKeyType !== 'ed25519') {
      return { ok: false, issues: ['trusted runner key must be Ed25519'] };
    }
    signatureValid = verify(
      null,
      Buffer.from(stableCanonicalJson(statement), 'utf8'),
      key,
      Buffer.from(signature as string, 'base64'),
    );
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return { ok: false, issues: ['attestation signature verification failed'] };
  }
  return { ok: true, result: { statement, issuer: statement.issuer, verifiedAt: now } };
}
