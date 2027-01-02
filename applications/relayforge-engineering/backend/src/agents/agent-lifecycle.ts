import { AGENT_ONLINE_WINDOW_MULTIPLIER } from '@relayforge/ack-core';

export type AgentLifecycleState = 'READY' | 'BUSY' | 'OFFLINE' | 'SUSPENDED';

export interface AgentLifecycleInput {
  principalStatus: string;
  registrationStatus: string;
  heartbeatIntervalSeconds: number;
  lastHeartbeatAt: Date | null;
  hasActiveLease: boolean;
  now?: Date;
}

export interface RegistrationPresenceInput {
  registrationStatus: string;
  heartbeatIntervalSeconds: number;
  lastHeartbeatAt: Date | null;
  now?: Date;
}

export function onlineWindowSeconds(heartbeatIntervalSeconds: number): number {
  return Math.max(1, heartbeatIntervalSeconds) * AGENT_ONLINE_WINDOW_MULTIPLIER;
}

/**
 * Pure, process-independent presence derivation from persisted registration
 * fields. Shared by the lifecycle protocol and the public API serializer.
 */
export function isRegistrationOnline(input: RegistrationPresenceInput): boolean {
  if (input.registrationStatus !== 'ACTIVE') return false;
  const now = input.now?.getTime() ?? Date.now();
  const lastHeartbeatMs = input.lastHeartbeatAt?.getTime() ?? null;
  return (
    lastHeartbeatMs !== null &&
    now - lastHeartbeatMs <= onlineWindowSeconds(input.heartbeatIntervalSeconds) * 1000
  );
}

/**
 * Pure, process-independent derivation of the logical Agent lifecycle state
 * defined in docs/development/agent-lifecycle-protocol.md. All inputs come from
 * persisted rows; no in-memory process state participates.
 */
export function deriveAgentLifecycleState(input: AgentLifecycleInput): AgentLifecycleState {
  if (
    input.principalStatus !== 'ACTIVE' ||
    input.registrationStatus === 'SUSPENDED' ||
    input.registrationStatus === 'REVOKED'
  ) {
    return 'SUSPENDED';
  }
  const online = isRegistrationOnline({
    registrationStatus: input.registrationStatus,
    heartbeatIntervalSeconds: input.heartbeatIntervalSeconds,
    lastHeartbeatAt: input.lastHeartbeatAt,
    ...(input.now ? { now: input.now } : {}),
  });
  if (!online) return 'OFFLINE';
  return input.hasActiveLease ? 'BUSY' : 'READY';
}
