/**
 * IT Incident Pack — domain message schemas (RF-018).
 *
 * This file belongs to the Domain Pack, not to ACK Core. It declares versioned
 * payload validators usable by `MessageSchemaRegistry.register()` without
 * changing a single line of ACK Core or the RelayForge backend.
 *
 * Payload content is untrusted input: validators only check closed shapes and
 * bounded strings; they never parse, execute or infer authorization from data.
 */

export interface ItIncidentMessageSchema {
  schema: string;
  version: string;
  description: string;
  /** Human-readable issues; an empty list means the payload satisfies the schema. */
  validate(payload: Record<string, unknown>): string[];
}

const MAX_TEXT_LENGTH = 2000;
const MAX_ARRAY_ITEMS = 50;

function isNonEmptyString(value: unknown, max = MAX_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isEnum<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isBoundedStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_ARRAY_ITEMS &&
    value.every((item) => isNonEmptyString(item, 128))
  );
}

export const IT_INCIDENT_SEVERITIES = ['SEV1', 'SEV2', 'SEV3'] as const;
export const IT_INCIDENT_DIAGNOSTIC_TYPES = ['log', 'metric', 'trace'] as const;
export const IT_INCIDENT_MITIGATION_RISKS = ['LOW', 'MEDIUM', 'HIGH'] as const;

export const IT_INCIDENT_MESSAGE_SCHEMAS: readonly ItIncidentMessageSchema[] = [
  {
    schema: 'relayforge.it-incident.incident.detected',
    version: '1.0',
    description: 'A production IT incident is detected and enters triage.',
    validate(payload) {
      const issues: string[] = [];
      if (!isNonEmptyString(payload.incidentId, 128))
        issues.push('incidentId must be a bounded non-empty string');
      if (!isEnum(payload.severity, IT_INCIDENT_SEVERITIES))
        issues.push('severity must be SEV1|SEV2|SEV3');
      if (!isNonEmptyString(payload.service, 128))
        issues.push('service must be a bounded non-empty string');
      if (!isNonEmptyString(payload.symptom)) issues.push('symptom must be a non-empty string');
      return issues;
    },
  },
  {
    schema: 'relayforge.it-incident.diagnostic.submitted',
    version: '1.0',
    description: 'Diagnostic evidence (logs, metrics or traces) is attached to an incident.',
    validate(payload) {
      const issues: string[] = [];
      if (!isNonEmptyString(payload.incidentId, 128))
        issues.push('incidentId must be a bounded non-empty string');
      if (!isEnum(payload.diagnosticType, IT_INCIDENT_DIAGNOSTIC_TYPES)) {
        issues.push('diagnosticType must be log|metric|trace');
      }
      if (!isNonEmptyString(payload.summary)) issues.push('summary must be a non-empty string');
      if (!isBoundedStringArray(payload.artifactIds))
        issues.push('artifactIds must be a bounded non-empty string array');
      return issues;
    },
  },
  {
    schema: 'relayforge.it-incident.mitigation.proposed',
    version: '1.0',
    description: 'A mitigation action with rollback plan is proposed for human approval.',
    validate(payload) {
      const issues: string[] = [];
      if (!isNonEmptyString(payload.incidentId, 128))
        issues.push('incidentId must be a bounded non-empty string');
      if (!isNonEmptyString(payload.action)) issues.push('action must be a non-empty string');
      if (!isNonEmptyString(payload.rollbackPlan))
        issues.push('rollbackPlan must be a non-empty string');
      if (!isEnum(payload.risk, IT_INCIDENT_MITIGATION_RISKS))
        issues.push('risk must be LOW|MEDIUM|HIGH');
      if (!isNonEmptyString(payload.workItemId, 128))
        issues.push('workItemId must be a bounded non-empty string');
      return issues;
    },
  },
  {
    schema: 'relayforge.it-incident.resolution.approved',
    version: '1.0',
    description: 'A human approves and records the incident resolution.',
    validate(payload) {
      const issues: string[] = [];
      if (!isNonEmptyString(payload.incidentId, 128))
        issues.push('incidentId must be a bounded non-empty string');
      if (!isNonEmptyString(payload.approvedBy, 128))
        issues.push('approvedBy must be a bounded non-empty string');
      if (!isNonEmptyString(payload.decisionId, 128))
        issues.push('decisionId must be a bounded non-empty string');
      if (!isNonEmptyString(payload.resolution))
        issues.push('resolution must be a non-empty string');
      return issues;
    },
  },
];

export function itIncidentSchemaKey(definition: ItIncidentMessageSchema): string {
  return `${definition.schema}@${definition.version}`;
}

export const IT_INCIDENT_CONTRACT_KEYS: readonly string[] =
  IT_INCIDENT_MESSAGE_SCHEMAS.map(itIncidentSchemaKey);
