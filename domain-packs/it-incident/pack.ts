/**
 * IT Incident Pack runtime contract (RF-018 / ADR-0022 E3).
 *
 * The pack is Nest-free and dependency-free: a Host injects the pack's
 * versioned message schemas into its own `MessageSchemaRegistry` during
 * startup via `registerItIncidentPack()`. Registration is idempotent so a Host
 * can compose the pack with other modules without double-registering.
 */
import { IT_INCIDENT_MESSAGE_SCHEMAS, type ItIncidentMessageSchema } from './schemas/messages';

export const IT_INCIDENT_PACK_ID = 'relayforge-it-incident';
export const IT_INCIDENT_PACK_VERSION = '0.1.0';

/**
 * The pack declares zero domain-specific permissions (`domain-pack.yaml`
 * `contracts.policies: []`); every authorization decision uses ACK Core
 * permissions and roles unchanged.
 */
export const IT_INCIDENT_DOMAIN_PERMISSIONS = [] as const;
export const IT_INCIDENT_ARTIFACT_TYPES = [
  'relayforge.it-incident.log',
  'relayforge.it-incident.metric-snapshot',
  'relayforge.it-incident.postmortem',
] as const;

/** Structural subset of `MessageSchemaRegistry` the pack needs (no runtime dependency). */
export interface MessageSchemaRegistrar {
  has(schema: string, version: string): boolean;
  register(definition: ItIncidentMessageSchema): void;
}

export interface ItIncidentRegistrationSummary {
  registered: number;
  skipped: number;
}

/** Registers the pack's versioned validators on a host registry. Idempotent. */
export function registerItIncidentPack(
  registry: MessageSchemaRegistrar,
): ItIncidentRegistrationSummary {
  let registered = 0;
  let skipped = 0;
  for (const definition of IT_INCIDENT_MESSAGE_SCHEMAS) {
    if (registry.has(definition.schema, definition.version)) {
      skipped += 1;
      continue;
    }
    registry.register(definition);
    registered += 1;
  }
  return { registered, skipped };
}
