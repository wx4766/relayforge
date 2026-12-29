/**
 * RelayForge Engineering Pack — Patch / Verification / Merge Authorization (M7).
 *
 * Domain-owned semantics layered on top of ACK WorkItem/Execution/Artifact/
 * Decision primitives. Classification (`DefectCase`) stays immutable: a
 * confirmed defect is never reopened; fixes are modeled as separate
 * PatchProposal -> VerificationRun -> human merge Decision aggregates.
 */

import { createHash } from 'node:crypto';
import type { EngineeringMessageSchema } from './defect';

export const ENGINEERING_PATCH_PERMISSIONS = {
  PATCH_READ: 'relayforge.engineering.patch.read',
  PATCH_MANAGE: 'relayforge.engineering.patch.manage',
  VERIFICATION_READ: 'relayforge.engineering.verification.read',
  VERIFICATION_MANAGE: 'relayforge.engineering.verification.manage',
  MERGE_READ: 'relayforge.engineering.merge.read',
  MERGE_REQUEST: 'relayforge.engineering.merge.request',
  MERGE_APPROVE: 'relayforge.engineering.merge.approve',
} as const;

export const ENGINEERING_PATCH_AUDIT_ACTIONS = {
  PATCH_PROPOSED: 'relayforge.engineering.patch.proposed',
  PATCH_SUPERSEDED: 'relayforge.engineering.patch.superseded',
  PATCH_HEAD_UPDATED: 'relayforge.engineering.patch.head_updated',
  PATCH_MERGED: 'relayforge.engineering.patch.merged',
  PATCH_MERGED_UNAUTHORIZED: 'relayforge.engineering.patch.merged_unauthorized',
  PATCH_BASE_BRANCH_CHANGED: 'relayforge.engineering.patch.base_branch_changed',
  PATCH_WITHDRAWN: 'relayforge.engineering.patch.withdrawn',
  VERIFICATION_REQUESTED: 'relayforge.engineering.verification.requested',
  VERIFICATION_COMPLETED: 'relayforge.engineering.verification.completed',
  VERIFICATION_ATTESTATION_REJECTED: 'relayforge.engineering.verification.attestation_rejected',
  MERGE_REQUESTED: 'relayforge.engineering.merge.requested',
  MERGE_INVALIDATED: 'relayforge.engineering.merge.authorization_invalidated',
  MERGE_SYNCED: 'relayforge.engineering.merge.authorization_synced',
  MERGE_SYNC_BLOCKED: 'relayforge.engineering.merge.sync_blocked',
  EXTERNAL_MERGE_DETECTED: 'relayforge.engineering.github.external_merge_detected',
  GITHUB_WEBHOOK_RECEIVED: 'relayforge.engineering.github.webhook_received',
} as const;

export const PATCH_ARTIFACT_TYPE = 'relayforge.engineering.patch';
export const TEST_REPORT_ARTIFACT_TYPE = 'relayforge.engineering.test-report';
export const TEST_REPORT_SCHEMA = 'relayforge.engineering.test-report';
export const TEST_REPORT_SCHEMA_VERSION = '1.1';
export const TEST_REPORT_MAX_BYTES = 1024 * 1024;
/** Default verification policy: no skipped tests are tolerated for a PASSED run. */
export const TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO = 0;

export const RUNNER_ATTESTATION_SCHEMA = 'relayforge.engineering.runner-attestation';
export const RUNNER_ATTESTATION_VERSION = '1.0';
/** Reject attestations older than this (default 24h) or issued in the future beyond clock skew. */
export const RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS = 86400;
export const RUNNER_ATTESTATION_MAX_FUTURE_SKEW_SECONDS = 300;

export const MERGE_AUTHORIZATION_DECISION_TYPE = 'relayforge.engineering.merge-authorization';
export const MERGE_EXECUTE_ACTION = 'relayforge.engineering.merge.execute';
export const GITHUB_MERGE_STATUS_CONTEXT = 'relayforge/merge-authorization';

export const PATCH_PROPOSAL_STATUSES = [
  'PROPOSED',
  'MERGED',
  'MERGED_UNAUTHORIZED',
  'SUPERSEDED',
  'WITHDRAWN',
] as const;
export type PatchProposalStatus = (typeof PATCH_PROPOSAL_STATUSES)[number];

/** Only an open proposal may receive verifications or a merge authorization. */
export const PATCH_OPEN_STATUSES: readonly PatchProposalStatus[] = ['PROPOSED'];

export const VERIFICATION_STATUSES = ['PENDING', 'PASSED', 'FAILED', 'ERROR', 'CANCELLED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_RESULT_STATUSES = ['PASSED', 'FAILED', 'ERROR'] as const;
export type VerificationResultStatus = (typeof VERIFICATION_RESULT_STATUSES)[number];

export const VERIFICATION_TERMINAL_STATUSES: readonly VerificationStatus[] = [
  'PASSED',
  'FAILED',
  'ERROR',
  'CANCELLED',
];

export const PATCH_REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const PATCH_COMMIT_PATTERN = /^[0-9a-f]{7,64}$/;
export const PATCH_BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;

export const ENGINEERING_PATCH_SCHEMA_NAMES = {
  PATCH_PROPOSED: 'relayforge.engineering.patch.proposed',
  VERIFICATION_REQUESTED: 'relayforge.engineering.patch.verification.requested',
  VERIFICATION_SUBMITTED: 'relayforge.engineering.patch.verification.submitted',
  MERGE_AUTHORIZED: 'relayforge.engineering.patch.merge.authorized',
} as const;

export const ENGINEERING_PATCH_SCHEMA_VERSION = '1.0';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkAllowedKeys(
  payload: Record<string, unknown>,
  allowed: readonly string[],
  issues: string[],
): void {
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) issues.push(`payload.${key} is not allowed for this schema`);
  }
}

function checkString(
  payload: Record<string, unknown>,
  field: string,
  bounds: { min: number; max: number },
  issues: string[],
  required = true,
): void {
  const value = payload[field];
  if (value === undefined) {
    if (required) issues.push(`payload.${field} is required`);
    return;
  }
  if (typeof value !== 'string') {
    issues.push(`payload.${field} must be a string`);
    return;
  }
  if (value.trim().length < bounds.min) {
    issues.push(`payload.${field} must not be blank`);
  } else if (value.length > bounds.max) {
    issues.push(`payload.${field} must be at most ${bounds.max} characters`);
  }
}

function checkUuid(payload: Record<string, unknown>, field: string, issues: string[]): void {
  const value = payload[field];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    issues.push(`payload.${field} must be a UUID`);
  }
}

function validatePatchProposed(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(
    payload,
    ['patchProposalId', 'defectCaseId', 'repository', 'pullRequestNumber', 'summary'],
    issues,
  );
  checkUuid(payload, 'patchProposalId', issues);
  checkUuid(payload, 'defectCaseId', issues);
  checkString(payload, 'repository', { min: 3, max: 200 }, issues);
  if (
    typeof payload.repository === 'string' &&
    !PATCH_REPOSITORY_PATTERN.test(payload.repository)
  ) {
    issues.push('payload.repository must be owner/name');
  }
  const number = payload.pullRequestNumber;
  if (
    number !== undefined &&
    (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 999999)
  ) {
    issues.push('payload.pullRequestNumber must be a positive integer');
  }
  checkString(payload, 'summary', { min: 1, max: 2000 }, issues);
  return issues;
}

function validateVerificationRequested(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['patchProposalId', 'verificationId', 'note'], issues);
  checkUuid(payload, 'patchProposalId', issues);
  checkUuid(payload, 'verificationId', issues);
  checkString(payload, 'note', { min: 1, max: 1000 }, issues, false);
  return issues;
}

function validateVerificationSubmitted(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(
    payload,
    ['patchProposalId', 'verificationId', 'status', 'summary', 'reportArtifactId'],
    issues,
  );
  checkUuid(payload, 'patchProposalId', issues);
  checkUuid(payload, 'verificationId', issues);
  if (
    typeof payload.status !== 'string' ||
    !(VERIFICATION_RESULT_STATUSES as readonly string[]).includes(payload.status)
  ) {
    issues.push(`payload.status must be one of ${VERIFICATION_RESULT_STATUSES.join(', ')}`);
  }
  checkString(payload, 'summary', { min: 1, max: 2000 }, issues);
  if (payload.reportArtifactId !== undefined) {
    checkUuid(payload, 'reportArtifactId', issues);
  }
  return issues;
}

function validateMergeAuthorized(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['patchProposalId', 'decisionId', 'snapshotHash', 'headSha'], issues);
  checkUuid(payload, 'patchProposalId', issues);
  checkUuid(payload, 'decisionId', issues);
  checkString(payload, 'snapshotHash', { min: 64, max: 64 }, issues);
  checkString(payload, 'headSha', { min: 7, max: 64 }, issues);
  if (typeof payload.headSha === 'string' && !PATCH_COMMIT_PATTERN.test(payload.headSha)) {
    issues.push('payload.headSha must be a lowercase hex commit SHA');
  }
  return issues;
}

export const ENGINEERING_PATCH_MESSAGE_SCHEMAS: readonly EngineeringMessageSchema[] = [
  {
    schema: ENGINEERING_PATCH_SCHEMA_NAMES.PATCH_PROPOSED,
    version: ENGINEERING_PATCH_SCHEMA_VERSION,
    description: 'Announces a patch proposal linked to a confirmed defect case.',
    validate: validatePatchProposed,
  },
  {
    schema: ENGINEERING_PATCH_SCHEMA_NAMES.VERIFICATION_REQUESTED,
    version: ENGINEERING_PATCH_SCHEMA_VERSION,
    description: 'Requests an independent verification run for a proposed patch.',
    validate: validateVerificationRequested,
  },
  {
    schema: ENGINEERING_PATCH_SCHEMA_NAMES.VERIFICATION_SUBMITTED,
    version: ENGINEERING_PATCH_SCHEMA_VERSION,
    description: 'Submits the result of a verification run with a report artifact reference.',
    validate: validateVerificationSubmitted,
  },
  {
    schema: ENGINEERING_PATCH_SCHEMA_NAMES.MERGE_AUTHORIZED,
    version: ENGINEERING_PATCH_SCHEMA_VERSION,
    description: 'Records the merge authorization decision snapshot for a patch.',
    validate: validateMergeAuthorized,
  },
];

export interface TestReportCounts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

export interface TestReportEnvironment {
  os: string;
  runtime: string;
}

export interface TestReport {
  schema: typeof TEST_REPORT_SCHEMA;
  schemaVersion: typeof TEST_REPORT_SCHEMA_VERSION;
  patchHeadSha: string;
  /** Binds the report to the exact VerificationRun it was produced for (P0-D). */
  verificationRunId: string;
  /** Human-readable test suite / test plan identifier (e.g. "unit+integration"). */
  suite: string;
  status: 'passed' | 'failed';
  tests: TestReportCounts;
  environment: TestReportEnvironment;
}

export interface TestReportPolicy {
  /** When supplied, `report.verificationRunId` must equal the run under completion. */
  verificationRunId?: string;
  /** Project verification policy: maximum skipped/total ratio for a PASSED run. */
  maxSkippedRatio?: number;
}

export type TestReportValidation =
  { ok: true; report: TestReport } | { ok: false; issues: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Server-side validation of the structured test report embedded in a
 * `relayforge.engineering.test-report` artifact. The report is untrusted JSON:
 * only this closed schema is accepted, counts must add up, and the reported
 * commit must match the patch head SHA being verified.
 */
export function validateTestReport(
  raw: unknown,
  expectedHeadSha: string,
  policy: TestReportPolicy = {},
): TestReportValidation {
  const issues: string[] = [];
  if (!isRecord(raw)) return { ok: false, issues: ['report must be a JSON object'] };
  const allowedTop = [
    'schema',
    'schemaVersion',
    'patchHeadSha',
    'verificationRunId',
    'suite',
    'status',
    'tests',
    'environment',
  ];
  for (const key of Object.keys(raw)) {
    if (!allowedTop.includes(key)) issues.push(`report.${key} is not allowed`);
  }
  if (raw.schema !== TEST_REPORT_SCHEMA) {
    issues.push(`report.schema must be "${TEST_REPORT_SCHEMA}"`);
  }
  if (raw.schemaVersion !== TEST_REPORT_SCHEMA_VERSION) {
    issues.push(`report.schemaVersion must be "${TEST_REPORT_SCHEMA_VERSION}"`);
  }
  if (typeof raw.patchHeadSha !== 'string' || !PATCH_COMMIT_PATTERN.test(raw.patchHeadSha)) {
    issues.push('report.patchHeadSha must be a lowercase hex commit SHA');
  } else if (raw.patchHeadSha !== expectedHeadSha) {
    issues.push('report.patchHeadSha must match the patch head SHA under verification');
  }
  if (typeof raw.verificationRunId !== 'string' || !UUID_PATTERN.test(raw.verificationRunId)) {
    issues.push('report.verificationRunId must be a UUID');
  } else if (
    policy.verificationRunId !== undefined &&
    raw.verificationRunId !== policy.verificationRunId
  ) {
    issues.push('report.verificationRunId must match the verification run under completion');
  }
  if (typeof raw.suite !== 'string' || raw.suite.trim().length === 0 || raw.suite.length > 200) {
    issues.push('report.suite must be a non-empty suite identifier (<=200 chars)');
  }
  if (raw.status !== 'passed' && raw.status !== 'failed') {
    issues.push('report.status must be "passed" or "failed"');
  }
  let counts: TestReportCounts | null = null;
  if (!isRecord(raw.tests)) {
    issues.push('report.tests must be an object');
  } else {
    const tests = raw.tests;
    for (const key of Object.keys(tests)) {
      if (!['total', 'passed', 'failed', 'skipped'].includes(key)) {
        issues.push(`report.tests.${key} is not allowed`);
      }
    }
    const total = tests.total;
    const passed = tests.passed;
    const failed = tests.failed;
    const skipped = tests.skipped;
    if (
      !isNonNegativeInt(total) ||
      !isNonNegativeInt(passed) ||
      !isNonNegativeInt(failed) ||
      !isNonNegativeInt(skipped)
    ) {
      issues.push('report.tests total/passed/failed/skipped must be non-negative integers');
    } else {
      if (total < 1) issues.push('report.tests.total must be at least 1');
      if (passed + failed + skipped !== total) {
        issues.push('report.tests passed + failed + skipped must equal total');
      }
      if (raw.status === 'passed') {
        if (failed > 0) issues.push('report.status "passed" requires zero failed tests');
        if (passed < 1) {
          issues.push('report.status "passed" requires at least one passed test');
        }
        const maxSkippedRatio =
          typeof policy.maxSkippedRatio === 'number' &&
          policy.maxSkippedRatio >= 0 &&
          policy.maxSkippedRatio <= 1
            ? policy.maxSkippedRatio
            : TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO;
        if (total > 0 && skipped / total > maxSkippedRatio + 1e-9) {
          issues.push(
            `report.status "passed" allows at most ${Math.round(maxSkippedRatio * 100)}% skipped tests`,
          );
        }
      }
      if (raw.status === 'failed' && failed < 1) {
        issues.push('report.status "failed" requires at least one failed test');
      }
      counts = { total, passed, failed, skipped };
    }
  }
  let environment: TestReportEnvironment | null = null;
  if (!isRecord(raw.environment)) {
    issues.push('report.environment must be an object');
  } else {
    const env = raw.environment;
    for (const key of Object.keys(env)) {
      if (!['os', 'runtime'].includes(key)) {
        issues.push(`report.environment.${key} is not allowed`);
      }
    }
    if (typeof env.os !== 'string' || env.os.trim().length === 0 || env.os.length > 100) {
      issues.push('report.environment.os must be a non-empty string (<=100 chars)');
    }
    if (
      typeof env.runtime !== 'string' ||
      env.runtime.trim().length === 0 ||
      env.runtime.length > 100
    ) {
      issues.push('report.environment.runtime must be a non-empty string (<=100 chars)');
    }
    if (
      typeof env.os === 'string' &&
      typeof env.runtime === 'string' &&
      env.os.trim().length > 0 &&
      env.runtime.trim().length > 0
    ) {
      environment = { os: env.os, runtime: env.runtime };
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    report: {
      schema: TEST_REPORT_SCHEMA,
      schemaVersion: TEST_REPORT_SCHEMA_VERSION,
      patchHeadSha: raw.patchHeadSha as string,
      verificationRunId: raw.verificationRunId as string,
      suite: raw.suite as string,
      status: raw.status as 'passed' | 'failed',
      tests: counts as TestReportCounts,
      environment: environment as TestReportEnvironment,
    },
  };
}

export interface RunnerAttestationStatement {
  schema: typeof RUNNER_ATTESTATION_SCHEMA;
  version: typeof RUNNER_ATTESTATION_VERSION;
  issuer: string;
  repository: string;
  workflow: string;
  runId: string;
  headSha: string;
  verificationRunId: string;
  reportSha256: string;
  issuedAt: string;
}

export interface RunnerAttestationOptions {
  now?: Date;
  maxAgeSeconds?: number;
}

export type RunnerAttestationValidation =
  { ok: true; statement: RunnerAttestationStatement } | { ok: false; issues: string[] };

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Closed-schema validation of a trusted-runner attestation statement (RF-013).
 * Signature verification against configured runner public keys happens in the
 * backend; this function only enforces shape, binding fields and freshness.
 */
export function validateRunnerAttestationStatement(
  raw: unknown,
  options: RunnerAttestationOptions = {},
): RunnerAttestationValidation {
  const issues: string[] = [];
  if (!isRecord(raw)) return { ok: false, issues: ['attestation statement must be a JSON object'] };
  const allowed = [
    'schema',
    'version',
    'issuer',
    'repository',
    'workflow',
    'runId',
    'headSha',
    'verificationRunId',
    'reportSha256',
    'issuedAt',
  ];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) issues.push(`attestation.${key} is not allowed`);
  }
  if (raw.schema !== RUNNER_ATTESTATION_SCHEMA) {
    issues.push(`attestation.schema must be "${RUNNER_ATTESTATION_SCHEMA}"`);
  }
  if (raw.version !== RUNNER_ATTESTATION_VERSION) {
    issues.push(`attestation.version must be "${RUNNER_ATTESTATION_VERSION}"`);
  }
  const checkText = (field: string, max: number): void => {
    const value = raw[field];
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
      issues.push(`attestation.${field} must be a non-empty string (<=${max} chars)`);
    }
  };
  checkText('issuer', 100);
  checkText('workflow', 200);
  checkText('runId', 200);
  checkText('repository', 200);
  if (typeof raw.repository === 'string' && !PATCH_REPOSITORY_PATTERN.test(raw.repository)) {
    issues.push('attestation.repository must be owner/name');
  }
  if (typeof raw.headSha !== 'string' || !PATCH_COMMIT_PATTERN.test(raw.headSha)) {
    issues.push('attestation.headSha must be a lowercase hex commit SHA');
  }
  if (typeof raw.verificationRunId !== 'string' || !UUID_PATTERN.test(raw.verificationRunId)) {
    issues.push('attestation.verificationRunId must be a UUID');
  }
  if (typeof raw.reportSha256 !== 'string' || !SHA256_HEX_PATTERN.test(raw.reportSha256)) {
    issues.push('attestation.reportSha256 must be a lowercase hex SHA-256 digest');
  }
  const now = options.now ?? new Date();
  if (typeof raw.issuedAt !== 'string') {
    issues.push('attestation.issuedAt must be an ISO-8601 timestamp');
  } else {
    const issuedAt = new Date(raw.issuedAt);
    if (Number.isNaN(issuedAt.getTime())) {
      issues.push('attestation.issuedAt must be an ISO-8601 timestamp');
    } else {
      const ageSeconds = (now.getTime() - issuedAt.getTime()) / 1000;
      const maxAgeSeconds = options.maxAgeSeconds ?? RUNNER_ATTESTATION_DEFAULT_MAX_AGE_SECONDS;
      if (ageSeconds > maxAgeSeconds) {
        issues.push(`attestation.issuedAt is older than ${maxAgeSeconds} seconds`);
      }
      if (ageSeconds < -RUNNER_ATTESTATION_MAX_FUTURE_SKEW_SECONDS) {
        issues.push('attestation.issuedAt is too far in the future');
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    statement: {
      schema: RUNNER_ATTESTATION_SCHEMA,
      version: RUNNER_ATTESTATION_VERSION,
      issuer: raw.issuer as string,
      repository: raw.repository as string,
      workflow: raw.workflow as string,
      runId: raw.runId as string,
      headSha: raw.headSha as string,
      verificationRunId: raw.verificationRunId as string,
      reportSha256: raw.reportSha256 as string,
      issuedAt: raw.issuedAt as string,
    },
  };
}

export interface MergeSnapshotVerification {
  id: string;
  verifierPrincipalId: string;
  reportArtifactId: string;
  reportSha256: string;
  completedAt: string;
}

export interface MergeSnapshot {
  version: 1;
  projectId: string;
  defectCaseId: string;
  patchProposalId: string;
  authorPrincipalId: string;
  repository: string;
  pullRequestNumber: number | null;
  targetBranch: string;
  baseCommit: string;
  headSha: string;
  patchArtifactId: string;
  patchArtifactSha256: string;
  verification: MergeSnapshotVerification;
}

export type MergeSnapshotInput = Omit<MergeSnapshot, 'version'>;

export function buildMergeSnapshot(input: MergeSnapshotInput): MergeSnapshot {
  return { version: 1, ...input };
}

/** Deterministic JSON (sorted object keys) so equal snapshots hash identically. */
export function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableCanonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableCanonicalJson(record[key])}`)
    .join(',')}}`;
}

export function mergeSnapshotHash(snapshot: MergeSnapshot): string {
  return createHash('sha256').update(stableCanonicalJson(snapshot), 'utf8').digest('hex');
}
