/**
 * ACK Core (Agent Collaboration Kernel) — generic collaboration primitives.
 *
 * Hard boundary (docs/architecture/02 §17, docs/architecture/05 §3.3):
 * this package must never reference domain concepts such as defects, patches,
 * repositories, commits, pull requests, test reports or code reviews.
 * Those belong to a Domain Pack (e.g. RelayForge Engineering Pack).
 */

export const ACK_CORE_PACKAGE = '@relayforge/ack-core';
export const ACK_CORE_VERSION = '0.1.0';

/** Generic capability layers provided by ACK Core. */
export const ACK_CORE_LAYERS = [
  'identity',
  'organization',
  'project',
  'membership',
  'policy',
  'conversation',
  'channel',
  'messaging',
  'delivery',
  'work-item',
  'execution',
  'collaboration-session',
  'artifact',
  'workflow',
  'decision',
  'audit',
  'observability',
] as const;

export type AckCoreLayer = (typeof ACK_CORE_LAYERS)[number];

/** Generic message intents owned by ACK Core (docs/architecture/02 §7.1). */
export const ACK_MESSAGE_INTENTS = [
  'REQUEST',
  'RESPONSE',
  'NOTIFY',
  'HANDOFF',
  'CLARIFICATION',
  'APPROVAL_REQUEST',
  'DECISION',
  'ARTIFACT_PUBLISHED',
] as const;

export type AckMessageIntent = (typeof ACK_MESSAGE_INTENTS)[number];

/** Generic delivery lifecycle (docs/architecture/04 §9, docs/roadmap/06 M3-02). */
export const DELIVERY_STATUSES = [
  'PENDING',
  'DISPATCHING',
  'DELIVERED',
  'ACKNOWLEDGED',
  'PROCESSED',
  'RETRY',
  'DEAD_LETTER',
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
