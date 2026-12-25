/**
 * External integration contracts for RelayForge Engineering Pack (Git, CI).
 * Concrete adapters are implemented in M7; integrations must follow ACK policy
 * and never bypass the kernel governance boundary.
 */

export const ENGINEERING_INTEGRATION_KINDS = ['git', 'ci'] as const;

export type EngineeringIntegrationKind = (typeof ENGINEERING_INTEGRATION_KINDS)[number];

/** Named policy scope used when requesting authorization for a protected branch merge. */
export const PROTECTED_MERGE_ACTION = 'relayforge.engineering.merge.execute';
