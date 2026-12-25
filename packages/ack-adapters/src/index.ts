/**
 * ACK protocol/channel adapter contracts (docs/architecture/04 §13).
 * Adapters only parse, validate, map and translate errors; protocol details
 * must never leak into ACK Core domain objects.
 */

export const ACK_ADAPTER_KINDS = ['a2a', 'http', 'webhook', 'connector', 'mcp'] as const;

export type AckAdapterKind = (typeof ACK_ADAPTER_KINDS)[number];
