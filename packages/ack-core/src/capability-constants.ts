/** Shared ACK registration and capability vocabulary (M2 / F3). */

/** Runtime type identifiers are lowercase slugs, e.g. `generic`, `local-cli`. */
export const RUNTIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;

// F3 — Capability Schema minimal version (P1-03, T-13).
// Declarations are metadata provided by the Agent, never permissions granted
// by the platform. Selection is deterministic; no LLM semantic routing.
export const CAPABILITY_SCHEMA_TYPES = [
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
] as const;
export type CapabilitySchemaType = (typeof CAPABILITY_SCHEMA_TYPES)[number];

export const CAPABILITY_TRUST_LEVELS = ['UNTRUSTED', 'SANDBOXED', 'TRUSTED'] as const;
export type CapabilityTrustLevel = (typeof CAPABILITY_TRUST_LEVELS)[number];

export const CAPABILITY_NETWORK_EGRESS = ['NONE', 'ALLOWLISTED'] as const;
export type CapabilityNetworkEgress = (typeof CAPABILITY_NETWORK_EGRESS)[number];

export const CAPABILITY_SELECTION_EXCLUSION_REASONS = [
  'PROJECT_SCOPE_MISSING',
  'REGISTRATION_INACTIVE',
  'AGENT_OFFLINE',
  'CAPABILITY_NOT_DECLARED',
  'CAPABILITY_VERSION_MISMATCH',
  'RUNTIME_TYPE_MISMATCH',
] as const;
export type CapabilitySelectionExclusionReason =
  (typeof CAPABILITY_SELECTION_EXCLUSION_REASONS)[number];

export const CAPABILITY_SCHEMA_LIMITS = {
  maxDepth: 6,
  maxProperties: 32,
  maxEnumValues: 32,
  maxSchemaBytes: 8192,
  maxReasonLength: 500,
  maxConstraintValue: 86400,
} as const;
