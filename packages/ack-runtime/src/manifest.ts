/**
 * ACK Runtime — Domain Pack manifest contract (docs/architecture/05 §4.1).
 *
 * A manifest is a declaration and validation entry point, never a license to
 * execute arbitrary code inside the ACK process.
 */

export interface DomainPackManifest {
  apiVersion: 'ack.domain/v1';
  kind: 'DomainPack';
  metadata: {
    id: string;
    name: string;
    version: string;
    description: string;
  };
  compatibility: {
    ackCore: string;
  };
  contracts: {
    messageSchemas: string[];
    eventSchemas: string[];
    workflows: string[];
    decisionTypes: string[];
    artifactTypes: string[];
    policies: string[];
    migrations: {
      namespace: string;
      baseline: string | null;
      ownedTables: string[];
    };
    domainReferences: string[];
  };
  extensibility: {
    ackCoreChanges: number;
    newDomainTables: number;
    backendChanges: number;
  };
}

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_PREFIX_PATTERN = /^\d+\.\d+\.\d+/;
const SCHEMA_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]+@\d+\.\d+$/;
const ARTIFACT_TYPE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Returns human-readable issues; an empty list means the manifest is valid. */
export function validateDomainPackManifest(input: unknown): string[] {
  const issues: string[] = [];
  if (!input || typeof input !== 'object') return ['manifest must be an object'];
  const manifest = input as Partial<DomainPackManifest>;

  if (manifest.apiVersion !== 'ack.domain/v1') issues.push('apiVersion must be ack.domain/v1');
  if (manifest.kind !== 'DomainPack') issues.push('kind must be DomainPack');

  const meta = manifest.metadata;
  if (!meta || typeof meta !== 'object') {
    issues.push('metadata is required');
  } else {
    if (typeof meta.id !== 'string' || !PACK_ID_PATTERN.test(meta.id)) {
      issues.push('metadata.id must be a lowercase slug');
    }
    if (!isNonEmptyString(meta.name)) issues.push('metadata.name is required');
    if (typeof meta.version !== 'string' || !SEMVER_PREFIX_PATTERN.test(meta.version)) {
      issues.push('metadata.version must be semver');
    }
    if (!isNonEmptyString(meta.description)) issues.push('metadata.description is required');
  }

  if (!manifest.compatibility || !isNonEmptyString(manifest.compatibility.ackCore)) {
    issues.push('compatibility.ackCore is required');
  } else if (
    !manifest.compatibility.ackCore.includes('>=0.1.0') ||
    !manifest.compatibility.ackCore.includes('<0.2.0')
  ) {
    issues.push('compatibility.ackCore must accept ACK Core 0.1.x');
  }

  const contracts = manifest.contracts;
  if (!contracts || typeof contracts !== 'object') {
    issues.push('contracts is required');
    return issues;
  }
  const arrayFields = [
    'messageSchemas',
    'eventSchemas',
    'workflows',
    'decisionTypes',
    'artifactTypes',
    'policies',
    'domainReferences',
  ] as const;
  for (const field of arrayFields) {
    if (!isStringArray(contracts[field])) issues.push(`contracts.${field} must be string[]`);
  }
  if (isStringArray(contracts.messageSchemas)) {
    const seen = new Set<string>();
    for (const key of contracts.messageSchemas) {
      if (!SCHEMA_KEY_PATTERN.test(key)) issues.push(`invalid message schema key: ${key}`);
      if (seen.has(key)) issues.push(`duplicate message schema key: ${key}`);
      seen.add(key);
    }
  }
  if (isStringArray(contracts.artifactTypes)) {
    for (const type of contracts.artifactTypes) {
      if (!ARTIFACT_TYPE_PATTERN.test(type)) issues.push(`invalid artifact type: ${type}`);
    }
  }

  const migrations = contracts.migrations;
  if (!migrations || typeof migrations !== 'object') {
    issues.push('contracts.migrations is required');
  } else {
    if (!isNonEmptyString(migrations.namespace)) issues.push('migrations.namespace is required');
    if (!isStringArray(migrations.ownedTables))
      issues.push('migrations.ownedTables must be string[]');
    if (
      migrations.namespace === 'none' &&
      isStringArray(migrations.ownedTables) &&
      migrations.ownedTables.length > 0
    ) {
      issues.push('migrations.namespace=none cannot own tables');
    }
  }

  const ext = manifest.extensibility;
  if (!ext || typeof ext !== 'object') {
    issues.push('extensibility is required');
  } else {
    if (ext.ackCoreChanges !== 0) issues.push('extensibility.ackCoreChanges must be 0');
    if (ext.backendChanges !== 0) issues.push('extensibility.backendChanges must be 0');
    if (migrations?.namespace === 'none' && ext.newDomainTables !== 0) {
      issues.push('zero-migration packs must declare newDomainTables=0');
    }
  }
  return issues;
}
