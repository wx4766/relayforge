/**
 * RelayForge Engineering Pack — domain semantics that belong to the first vertical
 * application. ACK Core must never import this package (docs/architecture/05 §3.3).
 *
 * Domain entities, state machines, message schemas and workflow definitions are
 * implemented in M6–M7; this baseline declares the pack identity from the Manifest
 * (docs/architecture/05 §4.1).
 */

export const DOMAIN_PACK_ID = 'relayforge-engineering';
export const DOMAIN_PACK_VERSION = '0.1.0';
export const DOMAIN_PACK_DISPLAY_NAME = 'Software Engineering Collaboration';
export const DOMAIN_PACK_ACK_COMPATIBILITY = '>=0.1.0 <0.2.0';

export const ENGINEERING_ARTIFACT_TYPES = [
  'relayforge.engineering.log',
  'relayforge.engineering.screenshot',
  'relayforge.engineering.test-report',
  'relayforge.engineering.patch',
] as const;

export const ENGINEERING_DECISION_TYPES = [
  'relayforge.engineering.merge-authorization',
  'relayforge.engineering.production-change-approval',
] as const;

export * from './defect';
export * from './patch';
