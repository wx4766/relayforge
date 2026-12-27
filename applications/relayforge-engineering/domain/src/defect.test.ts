import { describe, expect, it } from 'vitest';
import {
  DEFECT_CASE_STATUSES,
  DEFECT_CLASSIFIABLE_STATUSES,
  DEFECT_CLASSIFICATION_VERDICTS,
  DEFECT_STATUS_TRANSITIONS,
  DEFECT_VERDICT_STATUS,
  ENGINEERING_AUDIT_ACTIONS,
  ENGINEERING_DEFECT_MESSAGE_SCHEMAS,
  ENGINEERING_DEFECT_SCHEMA_NAMES,
  ENGINEERING_PERMISSIONS,
  isAllowedDefectTransition,
  manifestSchemaToEnvelope,
} from './defect';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_A = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_B = '33333333-3333-4333-8333-333333333333';

function issuesFor(schema: string, payload: Record<string, unknown>): string[] {
  const definition = ENGINEERING_DEFECT_MESSAGE_SCHEMAS.find((entry) => entry.schema === schema);
  if (!definition) throw new Error(`missing schema ${schema}`);
  return definition.validate(payload);
}

describe('Engineering Pack DefectCase domain model', () => {
  it('defines the M6 state machine and verdict mapping', () => {
    expect(DEFECT_CASE_STATUSES).toEqual([
      'SUSPECTED',
      'EVIDENCE_COLLECTION',
      'INVESTIGATING',
      'NEED_MORE_EVIDENCE',
      'CONFIRMED',
      'NOT_A_DEFECT',
      'DUPLICATE',
    ]);
    expect(DEFECT_CLASSIFICATION_VERDICTS).toEqual([
      'CONFIRMED',
      'NOT_A_DEFECT',
      'DUPLICATE',
      'NEED_MORE_EVIDENCE',
    ]);
    expect(isAllowedDefectTransition('SUSPECTED', 'EVIDENCE_COLLECTION')).toBe(true);
    expect(isAllowedDefectTransition('SUSPECTED', 'INVESTIGATING')).toBe(false);
    expect(isAllowedDefectTransition('EVIDENCE_COLLECTION', 'INVESTIGATING')).toBe(true);
    expect(isAllowedDefectTransition('INVESTIGATING', 'NEED_MORE_EVIDENCE')).toBe(true);
    expect(isAllowedDefectTransition('NEED_MORE_EVIDENCE', 'EVIDENCE_COLLECTION')).toBe(true);
    expect(isAllowedDefectTransition('NEED_MORE_EVIDENCE', 'INVESTIGATING')).toBe(true);
    // Classification statuses are reached only through the classify endpoint.
    expect(isAllowedDefectTransition('EVIDENCE_COLLECTION', 'CONFIRMED')).toBe(false);
    for (const terminal of ['CONFIRMED', 'NOT_A_DEFECT', 'DUPLICATE'] as const) {
      expect(DEFECT_STATUS_TRANSITIONS[terminal]).toEqual([]);
      expect(isAllowedDefectTransition(terminal, 'INVESTIGATING')).toBe(false);
    }
    expect(DEFECT_VERDICT_STATUS).toEqual({
      CONFIRMED: 'CONFIRMED',
      NOT_A_DEFECT: 'NOT_A_DEFECT',
      DUPLICATE: 'DUPLICATE',
      NEED_MORE_EVIDENCE: 'NEED_MORE_EVIDENCE',
    });
    // Classification requires investigation; collecting evidence cannot jump to a verdict.
    expect(DEFECT_CLASSIFIABLE_STATUSES).toEqual(['INVESTIGATING', 'NEED_MORE_EVIDENCE']);
    expect(DEFECT_CLASSIFIABLE_STATUSES).not.toContain('EVIDENCE_COLLECTION');
  });

  it('declares domain permissions and audit actions in the domain namespace', () => {
    expect(ENGINEERING_AUDIT_ACTIONS.DEFECT_CASE_CREATED).toBe(
      'relayforge.engineering.defect.created',
    );
    expect(ENGINEERING_AUDIT_ACTIONS.DEFECT_CLASSIFIED).toBe(
      'relayforge.engineering.defect.classified',
    );
    expect(Object.values(ENGINEERING_PERMISSIONS)).toEqual([
      'relayforge.engineering.defect.read',
      'relayforge.engineering.defect.create',
      'relayforge.engineering.defect.manage',
      'relayforge.engineering.defect.classify',
    ]);
    for (const action of Object.values(ENGINEERING_AUDIT_ACTIONS)) {
      expect(action.startsWith('relayforge.engineering.defect.')).toBe(true);
    }
  });

  it('registers the six defect message schemas with version 1.0', () => {
    expect(ENGINEERING_DEFECT_MESSAGE_SCHEMAS).toHaveLength(6);
    expect(ENGINEERING_DEFECT_MESSAGE_SCHEMAS.map((entry) => entry.schema)).toEqual([
      ENGINEERING_DEFECT_SCHEMA_NAMES.SUSPECTED,
      ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
      ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
      ENGINEERING_DEFECT_SCHEMA_NAMES.CHALLENGE,
      ENGINEERING_DEFECT_SCHEMA_NAMES.CLARIFICATION,
      ENGINEERING_DEFECT_SCHEMA_NAMES.VERDICT_PROPOSED,
    ]);
    for (const entry of ENGINEERING_DEFECT_MESSAGE_SCHEMAS) {
      expect(entry.version).toBe('1.0');
      expect(entry.description.length).toBeGreaterThan(0);
    }
  });

  it('validates suspected payloads', () => {
    const schema = ENGINEERING_DEFECT_SCHEMA_NAMES.SUSPECTED;
    expect(issuesFor(schema, { title: 'Login fails on Safari', severity: 'HIGH' })).toEqual([]);
    expect(
      issuesFor(schema, { title: 'Login fails', description: 'Repro steps', severity: 'LOW' }),
    ).toEqual([]);
    expect(issuesFor(schema, { title: '   ' })).toContain('payload.title must not be blank');
    expect(issuesFor(schema, {})).toContain('payload.title is required');
    expect(issuesFor(schema, { title: 'x', severity: 'URGENT' })).toContain(
      'payload.severity must be one of LOW, MEDIUM, HIGH, CRITICAL',
    );
    expect(issuesFor(schema, { title: 'x', verdict: 'CONFIRMED' })).toContain(
      'payload.verdict is not allowed for this schema',
    );
  });

  it('validates evidence requests with structured requested evidence', () => {
    const schema = ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST;
    const valid = {
      defectCaseId: CASE_ID,
      requestedEvidence: ['application_log', 'environment_info'],
      reason: 'Current evidence does not establish the failure condition',
    };
    expect(issuesFor(schema, valid)).toEqual([]);
    expect(issuesFor(schema, { ...valid, defectCaseId: 'not-a-uuid' })).toContain(
      'payload.defectCaseId must be a UUID',
    );
    expect(issuesFor(schema, { ...valid, requestedEvidence: [] })).toContain(
      'payload.requestedEvidence must be a non-empty array of strings',
    );
    expect(issuesFor(schema, { ...valid, requestedEvidence: [''] })).toContain(
      'payload.requestedEvidence entries must be non-empty strings of at most 200 characters',
    );
    expect(issuesFor(schema, { ...valid, reason: undefined })).toContain(
      'payload.reason is required',
    );
    expect(issuesFor(schema, { ...valid, extra: true })).toContain(
      'payload.extra is not allowed for this schema',
    );
  });

  it('validates evidence submissions, challenges and clarifications', () => {
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED, {
        defectCaseId: CASE_ID,
        summary: 'Collected the browser console log',
      }),
    ).toEqual([]);
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED, {
        defectCaseId: CASE_ID,
      }),
    ).toContain('payload.summary is required');
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.CHALLENGE, {
        defectCaseId: CASE_ID,
        question: 'Is the log from the failing build?',
      }),
    ).toEqual([]);
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.CHALLENGE, {
        defectCaseId: CASE_ID,
        question: '  ',
      }),
    ).toContain('payload.question must not be blank');
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.CLARIFICATION, {
        defectCaseId: CASE_ID,
        answer: 'Yes, build 2026.12.27-a',
      }),
    ).toEqual([]);
    expect(
      issuesFor(ENGINEERING_DEFECT_SCHEMA_NAMES.CLARIFICATION, {
        defectCaseId: 'missing',
        answer: 'x',
      }),
    ).toContain('payload.defectCaseId must be a UUID');
  });

  it('validates proposed verdicts including optional evidence references', () => {
    const schema = ENGINEERING_DEFECT_SCHEMA_NAMES.VERDICT_PROPOSED;
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'Reproduced on the failing build; logs show the exception.',
        evidenceArtifactIds: [ARTIFACT_A, ARTIFACT_B],
      }),
    ).toEqual([]);
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'NEED_MORE_EVIDENCE',
        rationale: 'Not enough data yet',
      }),
    ).toEqual([]);
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'Reproduced from the log',
        rootCauseAnalysis: 'Null guard removed from the checkout handler',
        evidenceArtifactIds: [ARTIFACT_A],
      }),
    ).toEqual([]);
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'Reproduced from the log',
        rootCauseAnalysis: '   ',
        evidenceArtifactIds: [ARTIFACT_A],
      }),
    ).toContain('payload.rootCauseAnalysis must not be blank');
    // Definitive verdict proposals must cite evidence, matching the classify API rule.
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'Looks broken',
      }),
    ).toContain('payload.evidenceArtifactIds is required');
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'DUPLICATE',
        rationale: 'Same as #12',
        evidenceArtifactIds: [],
      }),
    ).toContain('payload.evidenceArtifactIds must contain at least one UUID');
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'NOT_A_DEFECT',
        rationale: 'Expected behaviour',
        evidenceArtifactIds: [ARTIFACT_A],
      }),
    ).toEqual([]);
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'MAYBE',
        rationale: 'x',
      }),
    ).toContain(
      'payload.verdict must be one of CONFIRMED, NOT_A_DEFECT, DUPLICATE, NEED_MORE_EVIDENCE',
    );
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'x',
        evidenceArtifactIds: ['bad'],
      }),
    ).toContain('payload.evidenceArtifactIds must contain only UUID strings');
    expect(
      issuesFor(schema, {
        defectCaseId: CASE_ID,
        verdict: 'CONFIRMED',
        rationale: 'x',
        evidenceArtifactIds: 'not-an-array',
      }),
    ).toContain('payload.evidenceArtifactIds must be an array of UUIDs');
  });

  it('maps Manifest .vN declarations to envelope schema + schemaVersion (ADR-0020)', () => {
    expect(manifestSchemaToEnvelope('relayforge.engineering.defect.evidence.request.v1')).toEqual({
      schema: 'relayforge.engineering.defect.evidence.request',
      schemaVersion: '1.0',
    });
    expect(manifestSchemaToEnvelope('relayforge.engineering.defect.classified.v2')).toEqual({
      schema: 'relayforge.engineering.defect.classified',
      schemaVersion: '2.0',
    });
    expect(manifestSchemaToEnvelope('no-version-suffix')).toBeNull();
    expect(manifestSchemaToEnvelope('relayforge.engineering.thing.v0')).toBeNull();
    for (const entry of ENGINEERING_DEFECT_MESSAGE_SCHEMAS) {
      const declaration = `${entry.schema}.v1`;
      expect(manifestSchemaToEnvelope(declaration)).toEqual({
        schema: entry.schema,
        schemaVersion: entry.version,
      });
    }
  });
});
