/**
 * RelayForge Engineering Pack — DefectCase domain semantics (M6-01..M6-03).
 *
 * This file is owned by the domain pack and may use software-engineering domain
 * vocabulary; ACK packages must never import it (architecture rule R3/R7).
 * The domain owns its state machine, verdicts, message schemas, permissions and
 * audit action names; ACK only supplies identity, messaging, artifacts, policy
 * and audit primitives.
 */

export const ENGINEERING_PERMISSIONS = {
  DEFECT_READ: 'relayforge.engineering.defect.read',
  DEFECT_CREATE: 'relayforge.engineering.defect.create',
  DEFECT_MANAGE: 'relayforge.engineering.defect.manage',
  DEFECT_CLASSIFY: 'relayforge.engineering.defect.classify',
} as const;

export const ENGINEERING_AUDIT_ACTIONS = {
  // Canonical Engineering Pack event name from docs/architecture/05 §4.1
  // (`eventSchemas: relayforge.engineering.defect.created` / `.classified`).
  DEFECT_CASE_CREATED: 'relayforge.engineering.defect.created',
  DEFECT_CASE_UPDATED: 'relayforge.engineering.defect.case_updated',
  DEFECT_STATUS_CHANGED: 'relayforge.engineering.defect.status_changed',
  DEFECT_EVIDENCE_ADDED: 'relayforge.engineering.defect.evidence_added',
  DEFECT_CLASSIFIED: 'relayforge.engineering.defect.classified',
} as const;

export const DEFECT_CASE_STATUSES = [
  'SUSPECTED',
  'EVIDENCE_COLLECTION',
  'INVESTIGATING',
  'NEED_MORE_EVIDENCE',
  'CONFIRMED',
  'NOT_A_DEFECT',
  'DUPLICATE',
] as const;
export type DefectCaseStatus = (typeof DEFECT_CASE_STATUSES)[number];

export const DEFECT_CLASSIFICATION_VERDICTS = [
  'CONFIRMED',
  'NOT_A_DEFECT',
  'DUPLICATE',
  'NEED_MORE_EVIDENCE',
] as const;
export type DefectClassificationVerdict = (typeof DEFECT_CLASSIFICATION_VERDICTS)[number];

export const DEFECT_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type DefectSeverity = (typeof DEFECT_SEVERITIES)[number];

/** Explicit statuses a plain status transition may move to (classification uses `classify`). */
export const DEFECT_STATUS_TRANSITIONS: Record<DefectCaseStatus, readonly DefectCaseStatus[]> = {
  SUSPECTED: ['EVIDENCE_COLLECTION'],
  EVIDENCE_COLLECTION: ['INVESTIGATING'],
  INVESTIGATING: ['NEED_MORE_EVIDENCE'],
  NEED_MORE_EVIDENCE: ['EVIDENCE_COLLECTION', 'INVESTIGATING'],
  CONFIRMED: [],
  NOT_A_DEFECT: [],
  DUPLICATE: [],
};

/**
 * Statuses from which classification verdicts can be recorded. A case must be
 * under investigation (or waiting for more evidence) before it can be
 * classified, so `EVIDENCE_COLLECTION` cannot jump straight to a verdict.
 */
export const DEFECT_CLASSIFIABLE_STATUSES: readonly DefectCaseStatus[] = [
  'INVESTIGATING',
  'NEED_MORE_EVIDENCE',
];

export function isAllowedDefectTransition(from: DefectCaseStatus, to: DefectCaseStatus): boolean {
  return DEFECT_STATUS_TRANSITIONS[from].includes(to);
}

export const DEFECT_VERDICT_STATUS: Record<DefectClassificationVerdict, DefectCaseStatus> = {
  CONFIRMED: 'CONFIRMED',
  NOT_A_DEFECT: 'NOT_A_DEFECT',
  DUPLICATE: 'DUPLICATE',
  NEED_MORE_EVIDENCE: 'NEED_MORE_EVIDENCE',
};

export const ENGINEERING_DEFECT_SCHEMA_VERSION = '1.0';

export const ENGINEERING_DEFECT_SCHEMA_NAMES = {
  SUSPECTED: 'relayforge.engineering.defect.suspected',
  EVIDENCE_REQUEST: 'relayforge.engineering.defect.evidence.request',
  EVIDENCE_SUBMITTED: 'relayforge.engineering.defect.evidence.submitted',
  CHALLENGE: 'relayforge.engineering.defect.challenge',
  CLARIFICATION: 'relayforge.engineering.defect.clarification',
  VERDICT_PROPOSED: 'relayforge.engineering.defect.verdict.proposed',
} as const;

export interface EngineeringMessageSchema {
  schema: string;
  version: string;
  description: string;
  /** Returns human-readable issues; empty array means the payload is valid. */
  validate(payload: Record<string, unknown>): string[];
}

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

function checkUuidArray(
  payload: Record<string, unknown>,
  field: string,
  issues: string[],
  options: { required: boolean; max: number },
): void {
  const value = payload[field];
  if (value === undefined) {
    if (options.required) issues.push(`payload.${field} is required`);
    return;
  }
  if (!Array.isArray(value)) {
    issues.push(`payload.${field} must be an array of UUIDs`);
    return;
  }
  if (options.required && value.length === 0) {
    issues.push(`payload.${field} must contain at least one UUID`);
  }
  if (value.length > options.max) {
    issues.push(`payload.${field} must contain at most ${options.max} entries`);
  }
  for (const entry of value) {
    if (typeof entry !== 'string' || !UUID_PATTERN.test(entry)) {
      issues.push(`payload.${field} must contain only UUID strings`);
      break;
    }
  }
}

function validateSuspected(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['title', 'description', 'severity'], issues);
  checkString(payload, 'title', { min: 1, max: 200 }, issues);
  checkString(payload, 'description', { min: 1, max: 4000 }, issues, false);
  const severity = payload.severity;
  if (severity !== undefined && !(DEFECT_SEVERITIES as readonly unknown[]).includes(severity)) {
    issues.push(`payload.severity must be one of ${DEFECT_SEVERITIES.join(', ')}`);
  }
  return issues;
}

function validateEvidenceRequest(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['defectCaseId', 'requestedEvidence', 'reason'], issues);
  checkUuid(payload, 'defectCaseId', issues);
  const requested = payload.requestedEvidence;
  if (!Array.isArray(requested) || requested.length === 0) {
    issues.push('payload.requestedEvidence must be a non-empty array of strings');
  } else {
    if (requested.length > 20) {
      issues.push('payload.requestedEvidence must contain at most 20 entries');
    }
    for (const entry of requested) {
      if (typeof entry !== 'string' || entry.trim().length === 0 || entry.length > 200) {
        issues.push(
          'payload.requestedEvidence entries must be non-empty strings of at most 200 characters',
        );
        break;
      }
    }
  }
  checkString(payload, 'reason', { min: 1, max: 2000 }, issues);
  return issues;
}

function validateEvidenceSubmitted(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['defectCaseId', 'summary'], issues);
  checkUuid(payload, 'defectCaseId', issues);
  checkString(payload, 'summary', { min: 1, max: 2000 }, issues);
  return issues;
}

function validateChallenge(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['defectCaseId', 'question'], issues);
  checkUuid(payload, 'defectCaseId', issues);
  checkString(payload, 'question', { min: 1, max: 2000 }, issues);
  return issues;
}

function validateClarification(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(payload, ['defectCaseId', 'answer'], issues);
  checkUuid(payload, 'defectCaseId', issues);
  checkString(payload, 'answer', { min: 1, max: 2000 }, issues);
  return issues;
}

function validateVerdictProposed(payload: Record<string, unknown>): string[] {
  const issues: string[] = [];
  checkAllowedKeys(
    payload,
    ['defectCaseId', 'verdict', 'rationale', 'rootCauseAnalysis', 'evidenceArtifactIds'],
    issues,
  );
  checkUuid(payload, 'defectCaseId', issues);
  if (
    typeof payload.verdict !== 'string' ||
    !(DEFECT_CLASSIFICATION_VERDICTS as readonly string[]).includes(payload.verdict)
  ) {
    issues.push(`payload.verdict must be one of ${DEFECT_CLASSIFICATION_VERDICTS.join(', ')}`);
  }
  checkString(payload, 'rationale', { min: 1, max: 4000 }, issues);
  checkString(payload, 'rootCauseAnalysis', { min: 1, max: 4000 }, issues, false);
  // Definitive verdicts must cite evidence (same grounding rule as the classify API).
  const requiresEvidence =
    payload.verdict === 'CONFIRMED' ||
    payload.verdict === 'NOT_A_DEFECT' ||
    payload.verdict === 'DUPLICATE';
  checkUuidArray(payload, 'evidenceArtifactIds', issues, { required: requiresEvidence, max: 50 });
  return issues;
}

/**
 * Domain message schemas registered by the Engineering Pack (ADR-0020: runtime
 * envelope uses `schema` + `schemaVersion`; Manifest writes them as `... .v1`).
 */
export const ENGINEERING_DEFECT_MESSAGE_SCHEMAS: readonly EngineeringMessageSchema[] = [
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.SUSPECTED,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Announces a suspected defect (not presupposed to be a bug).',
    validate: validateSuspected,
  },
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_REQUEST,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Requests additional evidence for a defect case with a reason.',
    validate: validateEvidenceRequest,
  },
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.EVIDENCE_SUBMITTED,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Submits evidence for a defect case; artifacts travel in envelope artifactRefs.',
    validate: validateEvidenceSubmitted,
  },
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.CHALLENGE,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Challenges an evidence claim or a proposed conclusion.',
    validate: validateChallenge,
  },
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.CLARIFICATION,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Answers a challenge or clarification request.',
    validate: validateClarification,
  },
  {
    schema: ENGINEERING_DEFECT_SCHEMA_NAMES.VERDICT_PROPOSED,
    version: ENGINEERING_DEFECT_SCHEMA_VERSION,
    description: 'Proposes a defect verdict with rationale and evidence references.',
    validate: validateVerdictProposed,
  },
];

/**
 * ADR-0020: Manifest declarations use the `.vN` suffix, e.g.
 * `relayforge.engineering.defect.suspected.v1`, which maps to the envelope's
 * `schema = relayforge.engineering.defect.suspected` + `schemaVersion = 1.0`.
 */
export function manifestSchemaToEnvelope(
  declaration: string,
): { schema: string; schemaVersion: string } | null {
  const match = /^((?:[a-z0-9][a-z0-9._-]*[a-z0-9])|[a-z0-9])\.v([1-9]\d*)$/.exec(declaration);
  if (!match) return null;
  return { schema: match[1] as string, schemaVersion: `${match[2]}.0` };
}
