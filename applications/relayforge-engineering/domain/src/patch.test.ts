import { describe, expect, it } from 'vitest';
import {
  ENGINEERING_PATCH_MESSAGE_SCHEMAS,
  ENGINEERING_PATCH_SCHEMA_NAMES,
  ENGINEERING_PATCH_SCHEMA_VERSION,
  MERGE_AUTHORIZATION_DECISION_TYPE,
  MERGE_EXECUTE_ACTION,
  PATCH_ARTIFACT_TYPE,
  TEST_REPORT_ARTIFACT_TYPE,
  RUNNER_ATTESTATION_SCHEMA,
  RUNNER_ATTESTATION_VERSION,
  TEST_REPORT_SCHEMA,
  TEST_REPORT_SCHEMA_VERSION,
  buildMergeSnapshot,
  mergeSnapshotHash,
  stableCanonicalJson,
  validateRunnerAttestationStatement,
  validateTestReport,
  type MergeSnapshot,
} from './patch';
import { ENGINEERING_ARTIFACT_TYPES, ENGINEERING_DECISION_TYPES } from './index';

const HEAD = 'a'.repeat(40);

function validReport(): Record<string, unknown> {
  return {
    schema: TEST_REPORT_SCHEMA,
    schemaVersion: TEST_REPORT_SCHEMA_VERSION,
    patchHeadSha: HEAD,
    verificationRunId: '00000000-0000-4000-8000-000000000010',
    suite: 'unit+integration',
    status: 'passed',
    tests: { total: 5, passed: 5, failed: 0, skipped: 0 },
    environment: { os: 'linux', runtime: 'node 22' },
  };
}

function snapshot(): MergeSnapshot {
  return buildMergeSnapshot({
    projectId: 'p1',
    defectCaseId: 'd1',
    patchProposalId: 'patch1',
    authorPrincipalId: 'agent1',
    repository: 'wx4766/relayforge',
    pullRequestNumber: 7,
    targetBranch: 'main',
    baseCommit: 'b'.repeat(40),
    headSha: HEAD,
    patchArtifactId: 'art1',
    patchArtifactSha256: 'c'.repeat(64),
    verification: {
      id: 'ver1',
      verifierPrincipalId: 'agent2',
      reportArtifactId: 'art2',
      reportSha256: 'd'.repeat(64),
      completedAt: '2026-12-28T00:00:00.000Z',
    },
  });
}

describe('engineering patch constants', () => {
  it('aligns decision and artifact identifiers with the pack baseline and integrations contract', () => {
    expect(MERGE_EXECUTE_ACTION).toBe('relayforge.engineering.merge.execute');
    expect(ENGINEERING_ARTIFACT_TYPES).toContain(PATCH_ARTIFACT_TYPE);
    expect(ENGINEERING_ARTIFACT_TYPES).toContain(TEST_REPORT_ARTIFACT_TYPE);
    expect(ENGINEERING_DECISION_TYPES).toContain(MERGE_AUTHORIZATION_DECISION_TYPE);
  });

  it('declares four patch message schemas with unique names and versions', () => {
    expect(ENGINEERING_PATCH_MESSAGE_SCHEMAS).toHaveLength(4);
    expect(new Set(ENGINEERING_PATCH_MESSAGE_SCHEMAS.map((entry) => entry.schema)).size).toBe(4);
    for (const schema of ENGINEERING_PATCH_MESSAGE_SCHEMAS) {
      expect(schema.version).toBe(ENGINEERING_PATCH_SCHEMA_VERSION);
      expect(schema.validate({})).not.toEqual([]);
    }
    const proposed = ENGINEERING_PATCH_MESSAGE_SCHEMAS.find(
      (entry) => entry.schema === ENGINEERING_PATCH_SCHEMA_NAMES.PATCH_PROPOSED,
    );
    expect(
      proposed?.validate({
        patchProposalId: '00000000-0000-4000-8000-000000000001',
        defectCaseId: '00000000-0000-4000-8000-000000000002',
        repository: 'wx4766/relayforge',
        pullRequestNumber: 3,
        summary: 'Fix null guard',
      }),
    ).toEqual([]);
  });
});

describe('validateTestReport', () => {
  it('accepts a closed, consistent passed report for the expected head SHA', () => {
    const result = validateTestReport(validReport(), HEAD);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.tests).toEqual({ total: 5, passed: 5, failed: 0, skipped: 0 });
      expect(result.report.environment).toEqual({ os: 'linux', runtime: 'node 22' });
      expect(result.report.suite).toBe('unit+integration');
      expect(result.report.verificationRunId).toBe('00000000-0000-4000-8000-000000000010');
    }
  });

  it('rejects reports for a different commit SHA', () => {
    const result = validateTestReport(validReport(), 'e'.repeat(40));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join('; ')).toContain('patchHeadSha');
  });

  it('rejects inconsistent counts, unknown fields and mismatched status', () => {
    const badCounts = { ...validReport(), tests: { total: 5, passed: 4, failed: 0, skipped: 0 } };
    const countResult = validateTestReport(badCounts, HEAD);
    expect(countResult.ok).toBe(false);

    const unknownField = { ...validReport(), extra: true };
    expect(validateTestReport(unknownField, HEAD).ok).toBe(false);

    const passedWithFailure = {
      ...validReport(),
      tests: { total: 2, passed: 1, failed: 1, skipped: 0 },
    };
    const statusResult = validateTestReport(passedWithFailure, HEAD);
    expect(statusResult.ok).toBe(false);
    if (!statusResult.ok) expect(statusResult.issues.join('; ')).toContain('zero failed');

    const failedWithoutFailures = {
      ...validReport(),
      status: 'failed',
    };
    expect(validateTestReport(failedWithoutFailures, HEAD).ok).toBe(false);
  });

  it('accepts a failed report with a failing test and rejects non-object input', () => {
    const failed = {
      ...validReport(),
      status: 'failed',
      tests: { total: 3, passed: 2, failed: 1, skipped: 0 },
    };
    expect(validateTestReport(failed, HEAD).ok).toBe(true);
    expect(validateTestReport(null, HEAD).ok).toBe(false);
    expect(validateTestReport([], HEAD).ok).toBe(false);
  });
});

describe('merge snapshot hashing', () => {
  it('is deterministic regardless of object key insertion order', () => {
    expect(stableCanonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    const first = snapshot();
    const reordered: MergeSnapshot = {
      verification: { ...first.verification },
      patchArtifactSha256: first.patchArtifactSha256,
      patchArtifactId: first.patchArtifactId,
      headSha: first.headSha,
      baseCommit: first.baseCommit,
      targetBranch: first.targetBranch,
      pullRequestNumber: first.pullRequestNumber,
      repository: first.repository,
      authorPrincipalId: first.authorPrincipalId,
      patchProposalId: first.patchProposalId,
      defectCaseId: first.defectCaseId,
      projectId: first.projectId,
      version: 1,
    };
    expect(mergeSnapshotHash(first)).toBe(mergeSnapshotHash(reordered));
    expect(mergeSnapshotHash(first)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when any bound property changes', () => {
    const base = snapshot();
    const movedHead = { ...base, headSha: 'f'.repeat(40) };
    const differentVerification = {
      ...base,
      verification: { ...base.verification, reportSha256: '0'.repeat(64) },
    };
    expect(mergeSnapshotHash(movedHead)).not.toBe(mergeSnapshotHash(base));
    expect(mergeSnapshotHash(differentVerification)).not.toBe(mergeSnapshotHash(base));
  });
});

describe('validateTestReport strictness', () => {
  it('reports structural issues for malformed test counts and environment', () => {
    const base = validReport();
    const cases: Record<string, unknown>[] = [
      { ...base, schema: 'wrong' },
      { ...base, schemaVersion: '2.0' },
      { ...base, patchHeadSha: 'short' },
      { ...base, status: 'unknown' },
      { ...base, tests: 'nope' },
      { ...base, tests: { total: 1, passed: 1, failed: 0, skipped: 0, extra: 1 } },
      { ...base, tests: { total: 0, passed: 0, failed: 0, skipped: 0 } },
      { ...base, tests: { total: 2, passed: -1, failed: 0, skipped: 0 } },
      { ...base, tests: { total: 2.5, passed: 2, failed: 0, skipped: 0 } },
      { ...base, status: 'failed', tests: { total: 2, passed: 2, failed: 0, skipped: 0 } },
      { ...base, tests: { total: 3, passed: 1, failed: 1, skipped: 1 } },
      { ...base, environment: 'linux' },
      { ...base, environment: { os: 'linux', runtime: 'node', extra: true } },
      { ...base, environment: { os: '', runtime: 'node' } },
      { ...base, environment: { os: 'linux', runtime: 22 } },
      { ...base, tests: { total: 1, passed: 0, failed: 0, skipped: 1 } },
      { ...base, tests: { total: 2, passed: 1, failed: 0, skipped: 1 } },
      { ...base, verificationRunId: 'not-a-uuid' },
      { ...base, verificationRunId: undefined },
      { ...base, suite: '' },
      { ...base, suite: 42 },
    ];
    for (const candidate of cases) {
      expect(validateTestReport(candidate, HEAD).ok, JSON.stringify(candidate)).toBe(false);
    }
  });

  it('enforces the verification run binding and project skip policy', () => {
    const runId = '00000000-0000-4000-8000-0000000000aa';
    expect(validateTestReport(validReport(), HEAD, { verificationRunId: runId }).ok).toBe(false);
    const bound = {
      ...validReport(),
      verificationRunId: runId,
      tests: { total: 10, passed: 8, failed: 0, skipped: 2 },
    };
    const strict = validateTestReport(bound, HEAD, { verificationRunId: runId });
    expect(strict.ok).toBe(false);
    if (!strict.ok) expect(strict.issues.join('; ')).toContain('skipped');
    expect(
      validateTestReport(bound, HEAD, { verificationRunId: runId, maxSkippedRatio: 0.2 }).ok,
    ).toBe(true);
    expect(
      validateTestReport(bound, HEAD, { verificationRunId: runId, maxSkippedRatio: 0.1 }).ok,
    ).toBe(false);
    // Failed reports may contain skipped tests under any policy.
    const failedWithSkips = {
      ...bound,
      status: 'failed',
      tests: { total: 10, passed: 5, failed: 1, skipped: 4 },
    };
    expect(validateTestReport(failedWithSkips, HEAD, { verificationRunId: runId }).ok).toBe(true);
  });

  it('accepts a failed report with skipped tests and reports missing pieces', () => {
    const failed = {
      ...validReport(),
      status: 'failed',
      tests: { total: 4, passed: 2, failed: 1, skipped: 1 },
      environment: { os: 'linux', runtime: 'node 22' },
    };
    expect(validateTestReport(failed, HEAD).ok).toBe(true);
    const missing = validateTestReport({}, HEAD);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.issues.length).toBeGreaterThan(5);
    }
  });
});

describe('patch message schema validators', () => {
  const validators = new Map(
    ENGINEERING_PATCH_MESSAGE_SCHEMAS.map((entry) => [entry.schema, entry.validate]),
  );
  const validate = (schema: string, payload: Record<string, unknown>) =>
    validators.get(schema)?.(payload) ?? ['missing schema'];

  it('validates patch.proposed', () => {
    const schema = ENGINEERING_PATCH_SCHEMA_NAMES.PATCH_PROPOSED;
    const id = '00000000-0000-4000-8000-000000000001';
    expect(
      validate(schema, {
        patchProposalId: id,
        defectCaseId: id,
        repository: 'wx4766/relayforge',
        pullRequestNumber: 7,
        summary: 'Fix',
      }),
    ).toEqual([]);
    expect(
      validate(schema, {
        patchProposalId: 'bad',
        defectCaseId: id,
        repository: 'nope',
        pullRequestNumber: 0,
        summary: '',
        extra: true,
      }).length,
    ).toBeGreaterThan(3);
    expect(
      validate(schema, {
        patchProposalId: id,
        defectCaseId: id,
        repository: 'wx4766/relayforge',
        pullRequestNumber: '7',
        summary: 123,
      }).length,
    ).toBeGreaterThan(1);
  });

  it('validates verification.requested and verification.submitted', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const requested = ENGINEERING_PATCH_SCHEMA_NAMES.VERIFICATION_REQUESTED;
    expect(validate(requested, { patchProposalId: id, verificationId: id })).toEqual([]);
    expect(
      validate(requested, { patchProposalId: id, verificationId: id, note: '' }).length,
    ).toBeGreaterThan(0);

    const submitted = ENGINEERING_PATCH_SCHEMA_NAMES.VERIFICATION_SUBMITTED;
    expect(
      validate(submitted, {
        patchProposalId: id,
        verificationId: id,
        status: 'PASSED',
        summary: 'green',
        reportArtifactId: id,
      }),
    ).toEqual([]);
    expect(
      validate(submitted, {
        patchProposalId: id,
        verificationId: id,
        status: 'MAYBE',
        summary: 'x',
        reportArtifactId: 1,
      }).length,
    ).toBeGreaterThan(1);
  });

  it('validates merge.authorized', () => {
    const schema = ENGINEERING_PATCH_SCHEMA_NAMES.MERGE_AUTHORIZED;
    const id = '00000000-0000-4000-8000-000000000001';
    const hash = 'f'.repeat(64);
    expect(
      validate(schema, { patchProposalId: id, decisionId: id, snapshotHash: hash, headSha: HEAD }),
    ).toEqual([]);
    expect(
      validate(schema, {
        patchProposalId: id,
        decisionId: id,
        snapshotHash: 'short',
        headSha: 'ZZZZZZZ',
        extra: 1,
      }).length,
    ).toBeGreaterThan(2);
  });
});

describe('stableCanonicalJson edge cases', () => {
  it('handles arrays, nulls and skips undefined object properties', () => {
    expect(stableCanonicalJson(null)).toBe('null');
    expect(stableCanonicalJson([2, { b: 1, a: 2 }, null])).toBe('[2,{"a":2,"b":1},null]');
    expect(stableCanonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe('validateRunnerAttestationStatement', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const valid = {
    schema: RUNNER_ATTESTATION_SCHEMA,
    version: RUNNER_ATTESTATION_VERSION,
    issuer: 'ci-runner',
    repository: 'wx4766/relayforge',
    workflow: '.github/workflows/verify.yml',
    runId: 'run-42',
    headSha: HEAD,
    verificationRunId: '00000000-0000-4000-8000-000000000001',
    reportSha256: 'f'.repeat(64),
    issuedAt: '2026-12-29T11:59:00.000Z',
  };

  it('accepts a closed, fresh statement bound to a run and report', () => {
    const result = validateRunnerAttestationStatement(valid, { now });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.statement).toEqual(valid);
    }
  });

  it('rejects non-objects, unknown fields and malformed bindings', () => {
    expect(validateRunnerAttestationStatement(null, { now }).ok).toBe(false);
    expect(validateRunnerAttestationStatement({ ...valid, extra: true }, { now }).ok).toBe(false);
    const invalidCases: Record<string, unknown>[] = [
      { ...valid, schema: 'wrong' },
      { ...valid, version: '2.0' },
      { ...valid, issuer: ' ' },
      { ...valid, workflow: '' },
      { ...valid, runId: '' },
      { ...valid, repository: 'not-a-repo' },
      { ...valid, headSha: 'short' },
      { ...valid, verificationRunId: 'not-uuid' },
      { ...valid, reportSha256: 'F'.repeat(64) },
      { ...valid, reportSha256: 'f'.repeat(63) },
      { ...valid, issuedAt: 'yesterday' },
      { ...valid, issuedAt: '2026-12-27T12:00:00.000Z' },
      { ...valid, issuedAt: '2026-12-29T12:06:00.000Z' },
    ];
    for (const candidate of invalidCases) {
      expect(
        validateRunnerAttestationStatement(candidate, { now }).ok,
        JSON.stringify(candidate),
      ).toBe(false);
    }
    // maxAgeSeconds override makes an older statement acceptable.
    expect(
      validateRunnerAttestationStatement(
        { ...valid, issuedAt: '2026-12-27T12:00:00.000Z' },
        { now, maxAgeSeconds: 3 * 86400 },
      ).ok,
    ).toBe(true);
  });
});
