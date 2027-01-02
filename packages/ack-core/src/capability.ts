import {
  CAPABILITY_NETWORK_EGRESS,
  CAPABILITY_SCHEMA_LIMITS,
  CAPABILITY_SCHEMA_TYPES,
  CAPABILITY_TRUST_LEVELS,
  RUNTIME_TYPE_PATTERN,
  type CapabilityNetworkEgress,
  type CapabilitySelectionExclusionReason,
  type CapabilityTrustLevel,
} from './capability-constants';

/**
 * F3 Capability Schema minimal version (P1-03 / T-13).
 *
 * Invariants:
 * - Capabilities are **declarations supplied by the Agent**, never permissions
 *   granted by the platform. ACL/RBAC decisions stay exclusively in PolicyService.
 * - The Schema Registry stores declarations verbatim (normalized, validated),
 *   never infers new capabilities from names, descriptions or message payloads.
 * - Selection is a deterministic predicate with explicit exclusion reasons;
 *   there is no LLM semantic routing and no implicit preference by trust level.
 */

export const CAPABILITY_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const PROPERTY_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type',
  'description',
  'properties',
  'required',
  'items',
  'enum',
  'additionalProperties',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
]);

export type CapabilityJsonSchema = Record<string, unknown>;

export interface CapabilityRuntimeRequirement {
  type: string;
  version?: string;
}

export interface CapabilityResourceConstraints {
  maxConcurrentExecutions?: number;
  maxMemoryMb?: number;
  maxRuntimeSeconds?: number;
  networkEgress?: CapabilityNetworkEgress;
}

export interface CapabilityDeclaration {
  key: string;
  description?: string;
  version?: string;
  inputSchema?: CapabilityJsonSchema;
  outputSchema?: CapabilityJsonSchema;
  runtime?: CapabilityRuntimeRequirement;
  resourceConstraints?: CapabilityResourceConstraints;
  trustLevel?: CapabilityTrustLevel;
}

export interface AgentCapabilityCandidate {
  principalId: string;
  projectId: string;
  status: string;
  online: boolean;
  runtimeType: string;
  capabilities: CapabilityDeclaration[];
}

export interface CapabilitySelectionRequirement {
  projectId: string;
  capabilityKey: string;
  capabilityVersion?: string;
  runtimeType?: string;
  /** Defaults to true; offline agents are excluded unless explicitly allowed. */
  requireOnline?: boolean;
}

export interface CapabilitySelectionExclusion {
  principalId: string;
  reason: CapabilitySelectionExclusionReason;
}

export interface CapabilitySelectionResult {
  eligible: AgentCapabilityCandidate[];
  excluded: CapabilitySelectionExclusion[];
}

export class CapabilityValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid capability declaration: ${issues.join('; ')}`);
    this.name = 'CapabilityValidationError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
}

/** Validates a bounded JSON Schema subset; rejects $ref, combinators and unknown keywords. */
export function validateCapabilityJsonSchema(node: unknown, path = '$', depth = 0): string[] {
  const issues: string[] = [];
  if (depth > CAPABILITY_SCHEMA_LIMITS.maxDepth) {
    return [`${path}: schema depth exceeds ${CAPABILITY_SCHEMA_LIMITS.maxDepth}`];
  }
  if (!isPlainObject(node)) {
    return [`${path}: schema must be an object`];
  }
  if (utf8Bytes(node) > CAPABILITY_SCHEMA_LIMITS.maxSchemaBytes) {
    issues.push(`${path}: schema exceeds ${CAPABILITY_SCHEMA_LIMITS.maxSchemaBytes} bytes`);
  }
  for (const [key, value] of Object.entries(node)) {
    if (!ALLOWED_SCHEMA_KEYWORDS.has(key)) {
      issues.push(`${path}.${key}: unsupported schema keyword`);
      continue;
    }
    switch (key) {
      case 'type': {
        const types = Array.isArray(value) ? value : [value];
        if (
          types.length === 0 ||
          types.length > CAPABILITY_SCHEMA_TYPES.length ||
          types.some(
            (item) =>
              typeof item !== 'string' ||
              !(CAPABILITY_SCHEMA_TYPES as readonly string[]).includes(item),
          )
        ) {
          issues.push(`${path}.type: must be a supported JSON Schema type`);
        }
        break;
      }
      case 'description':
        if (typeof value !== 'string' || value.length > 200) {
          issues.push(`${path}.description: must be a string of at most 200 characters`);
        }
        break;
      case 'properties': {
        if (!isPlainObject(value)) {
          issues.push(`${path}.properties: must be an object`);
          break;
        }
        const keys = Object.keys(value);
        if (keys.length > CAPABILITY_SCHEMA_LIMITS.maxProperties) {
          issues.push(
            `${path}.properties: exceeds ${CAPABILITY_SCHEMA_LIMITS.maxProperties} properties`,
          );
        }
        for (const prop of keys) {
          if (!PROPERTY_KEY_PATTERN.test(prop)) {
            issues.push(`${path}.properties.${prop}: invalid property name`);
          }
          issues.push(
            ...validateCapabilityJsonSchema(value[prop], `${path}.properties.${prop}`, depth + 1),
          );
        }
        break;
      }
      case 'required': {
        if (
          !Array.isArray(value) ||
          value.some((item) => typeof item !== 'string' || item.length === 0) ||
          new Set(value).size !== value.length
        ) {
          issues.push(`${path}.required: must be a unique non-empty string array`);
        } else if (isPlainObject(node.properties)) {
          for (const item of value) {
            if (!Object.prototype.hasOwnProperty.call(node.properties, item)) {
              issues.push(`${path}.required: ${item} is not declared in properties`);
            }
          }
        }
        break;
      }
      case 'items':
        issues.push(...validateCapabilityJsonSchema(value, `${path}.items`, depth + 1));
        break;
      case 'enum': {
        if (
          !Array.isArray(value) ||
          value.length === 0 ||
          value.length > CAPABILITY_SCHEMA_LIMITS.maxEnumValues
        ) {
          issues.push(
            `${path}.enum: must contain 1..${CAPABILITY_SCHEMA_LIMITS.maxEnumValues} primitive values`,
          );
        } else if (
          value.some(
            (item) =>
              item === null ||
              !['string', 'number', 'boolean'].includes(typeof item) ||
              (typeof item === 'number' && !Number.isFinite(item)),
          )
        ) {
          issues.push(`${path}.enum: only finite primitives are allowed`);
        }
        break;
      }
      case 'additionalProperties':
        if (value !== false) issues.push(`${path}.additionalProperties: only false is allowed`);
        break;
      case 'minimum':
      case 'maximum':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          issues.push(`${path}.${key}: must be a finite number`);
        }
        break;
      default: {
        // minLength / maxLength / minItems / maxItems
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
          issues.push(`${path}.${key}: must be a non-negative integer`);
        }
      }
    }
  }
  return issues;
}

/**
 * Normalizes an Agent-supplied capability declaration without inferring fields.
 * Throws CapabilityValidationError on any unknown/oversized/invalid value.
 */
export function normalizeCapabilityDeclaration(input: unknown): CapabilityDeclaration {
  const issues: string[] = [];
  if (!isPlainObject(input)) {
    throw new CapabilityValidationError(['capability must be an object']);
  }
  for (const key of Object.keys(input)) {
    if (
      ![
        'key',
        'description',
        'version',
        'inputSchema',
        'outputSchema',
        'runtime',
        'resourceConstraints',
        'trustLevel',
      ].includes(key)
    ) {
      issues.push(`unknown capability field: ${key}`);
    }
  }
  if (typeof input.key !== 'string' || !CAPABILITY_KEY_PATTERN.test(input.key)) {
    issues.push('key: must match ^[a-z0-9][a-z0-9._:-]{0,63}$');
  }
  if (input.description !== undefined) {
    if (
      typeof input.description !== 'string' ||
      input.description.length < 1 ||
      input.description.length > 200
    ) {
      issues.push('description: must be 1..200 characters');
    }
  }
  if (input.version !== undefined) {
    if (
      typeof input.version !== 'string' ||
      input.version.length < 1 ||
      input.version.length > 32
    ) {
      issues.push('version: must be 1..32 characters');
    }
  }
  if (input.trustLevel !== undefined) {
    if (!(CAPABILITY_TRUST_LEVELS as readonly string[]).includes(String(input.trustLevel))) {
      issues.push('trustLevel: unsupported value');
    }
  }
  for (const field of ['inputSchema', 'outputSchema'] as const) {
    if (input[field] !== undefined) {
      issues.push(...validateCapabilityJsonSchema(input[field], field));
    }
  }
  if (input.runtime !== undefined) {
    if (!isPlainObject(input.runtime)) {
      issues.push('runtime: must be an object');
    } else {
      for (const key of Object.keys(input.runtime)) {
        if (!['type', 'version'].includes(key)) issues.push(`runtime.${key}: unknown field`);
      }
      if (
        typeof input.runtime.type !== 'string' ||
        !RUNTIME_TYPE_PATTERN.test(input.runtime.type)
      ) {
        issues.push('runtime.type: invalid runtime type');
      }
      if (
        input.runtime.version !== undefined &&
        (typeof input.runtime.version !== 'string' ||
          input.runtime.version.length < 1 ||
          input.runtime.version.length > 64)
      ) {
        issues.push('runtime.version: must be 1..64 characters');
      }
    }
  }
  if (input.resourceConstraints !== undefined) {
    if (!isPlainObject(input.resourceConstraints)) {
      issues.push('resourceConstraints: must be an object');
    } else {
      const allowed = [
        'maxConcurrentExecutions',
        'maxMemoryMb',
        'maxRuntimeSeconds',
        'networkEgress',
      ];
      for (const key of Object.keys(input.resourceConstraints)) {
        if (!allowed.includes(key)) issues.push(`resourceConstraints.${key}: unknown field`);
      }
      for (const key of ['maxConcurrentExecutions', 'maxMemoryMb', 'maxRuntimeSeconds'] as const) {
        const value = input.resourceConstraints[key];
        if (value !== undefined) {
          if (
            typeof value !== 'number' ||
            !Number.isInteger(value) ||
            value < 1 ||
            value > CAPABILITY_SCHEMA_LIMITS.maxConstraintValue
          ) {
            issues.push(
              `resourceConstraints.${key}: must be 1..${CAPABILITY_SCHEMA_LIMITS.maxConstraintValue}`,
            );
          }
        }
      }
      const egress = input.resourceConstraints.networkEgress;
      if (
        egress !== undefined &&
        !(CAPABILITY_NETWORK_EGRESS as readonly string[]).includes(String(egress))
      ) {
        issues.push('resourceConstraints.networkEgress: unsupported value');
      }
    }
  }
  if (issues.length > 0) throw new CapabilityValidationError(issues);

  const normalized: CapabilityDeclaration = { key: input.key as string };
  if (input.description !== undefined) normalized.description = input.description as string;
  if (input.version !== undefined) normalized.version = input.version as string;
  if (input.inputSchema !== undefined)
    normalized.inputSchema = input.inputSchema as CapabilityJsonSchema;
  if (input.outputSchema !== undefined)
    normalized.outputSchema = input.outputSchema as CapabilityJsonSchema;
  if (input.trustLevel !== undefined)
    normalized.trustLevel = input.trustLevel as CapabilityTrustLevel;
  if (input.runtime !== undefined) {
    const runtime = input.runtime as Record<string, unknown>;
    normalized.runtime = {
      type: runtime.type as string,
      ...(runtime.version !== undefined ? { version: runtime.version as string } : {}),
    };
  }
  if (input.resourceConstraints !== undefined) {
    const source = input.resourceConstraints as Record<string, unknown>;
    normalized.resourceConstraints = {};
    for (const key of ['maxConcurrentExecutions', 'maxMemoryMb', 'maxRuntimeSeconds'] as const) {
      if (source[key] !== undefined) normalized.resourceConstraints[key] = source[key] as number;
    }
    if (source.networkEgress !== undefined) {
      normalized.resourceConstraints.networkEgress =
        source.networkEgress as CapabilityNetworkEgress;
    }
  }
  return normalized;
}

/**
 * Deterministic version check: exact match, or equal major with declared minor/patch
 * at least the required minor/patch for `major.minor.patch` strings. Non-semver
 * strings require exact equality.
 */
export function capabilityVersionSatisfies(required: string, declared: string): boolean {
  if (required === declared) return true;
  const parse = (value: string): [number, number, number] | null => {
    const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
    return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null;
  };
  const req = parse(required);
  const dec = parse(declared);
  if (!req || !dec || req[0] !== dec[0]) return false;
  return dec[1] > req[1] || (dec[1] === req[1] && dec[2] >= req[2]);
}

/**
 * Deterministic candidate filtering. The caller MUST have already authorized
 * the actor and fetched only in-scope agents via PolicyService; this function
 * never checks or grants permissions, nor does it infer undeclared capabilities.
 */
export function selectAgentsForCapability(
  candidates: AgentCapabilityCandidate[],
  requirement: CapabilitySelectionRequirement,
): CapabilitySelectionResult {
  const eligible: AgentCapabilityCandidate[] = [];
  const excluded: CapabilitySelectionExclusion[] = [];
  const sorted = [...candidates].sort((a, b) => a.principalId.localeCompare(b.principalId));
  for (const candidate of sorted) {
    const exclude = (reason: CapabilitySelectionExclusion['reason']) => {
      excluded.push({ principalId: candidate.principalId, reason });
    };
    if (candidate.projectId !== requirement.projectId) {
      exclude('PROJECT_SCOPE_MISSING');
      continue;
    }
    if (candidate.status !== 'ACTIVE') {
      exclude('REGISTRATION_INACTIVE');
      continue;
    }
    if (requirement.requireOnline !== false && !candidate.online) {
      exclude('AGENT_OFFLINE');
      continue;
    }
    const declarations = candidate.capabilities.filter(
      (capability) => capability.key === requirement.capabilityKey,
    );
    if (declarations.length === 0) {
      exclude('CAPABILITY_NOT_DECLARED');
      continue;
    }
    if (
      requirement.capabilityVersion !== undefined &&
      !declarations.some((capability) =>
        capabilityVersionSatisfies(
          requirement.capabilityVersion as string,
          capability.version ?? '0.0.0',
        ),
      )
    ) {
      exclude('CAPABILITY_VERSION_MISMATCH');
      continue;
    }
    if (
      requirement.runtimeType !== undefined &&
      candidate.runtimeType !== requirement.runtimeType
    ) {
      exclude('RUNTIME_TYPE_MISMATCH');
      continue;
    }
    eligible.push(candidate);
  }
  return { eligible, excluded };
}
