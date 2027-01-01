/**
 * ACK Runtime (Agent Collaboration Kernel) — reusable, domain-agnostic runtime.
 *
 * Hard boundary (docs/architecture/02 §17, docs/architecture/05 §3.3):
 * this package must never reference vertical vocabulary or domain tables.
 */

export const ACK_RUNTIME_PACKAGE = '@relayforge/ack-runtime';
export const ACK_RUNTIME_VERSION = '0.1.0';

export {
  SchemaRegistry,
  computeBackoffSeconds,
  evaluateRolePermission,
  isAclControllablePermission,
  isHumanOnlyPermission,
  isLeaseExpired,
  type SchemaDefinition,
} from './primitives';
export { validateDomainPackManifest, type DomainPackManifest } from './manifest';
export { DomainPackRegistry, satisfiesAckCoreRange, type ContractKind } from './registry';
export {
  buildOrderedMigrationPlan,
  classifyMigrations,
  type MigrationEntry,
  type OrderedMigration,
} from './migrations';
