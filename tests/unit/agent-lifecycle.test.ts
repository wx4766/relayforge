import { describe, expect, it } from 'vitest';
import {
  deriveAgentLifecycleState,
  isRegistrationOnline,
  onlineWindowSeconds,
} from '../../applications/relayforge-engineering/backend/src/agents/agent-lifecycle';

const now = new Date('2027-01-02T12:00:00.000Z');
const heartbeat = (secondsAgo: number) => new Date(now.getTime() - secondsAgo * 1000);

const base = {
  principalStatus: 'ACTIVE',
  registrationStatus: 'ACTIVE',
  heartbeatIntervalSeconds: 30,
  lastHeartbeatAt: heartbeat(10),
  hasActiveLease: false,
  now,
};

describe('P1-04 agent lifecycle state derivation', () => {
  it('derives READY, BUSY, OFFLINE and SUSPENDED from persisted fields only', () => {
    expect(deriveAgentLifecycleState(base)).toBe('READY');
    expect(deriveAgentLifecycleState({ ...base, hasActiveLease: true })).toBe('BUSY');
    expect(onlineWindowSeconds(30)).toBe(60);
    expect(deriveAgentLifecycleState({ ...base, lastHeartbeatAt: heartbeat(61) })).toBe('OFFLINE');
    expect(deriveAgentLifecycleState({ ...base, lastHeartbeatAt: null })).toBe('OFFLINE');
    expect(deriveAgentLifecycleState({ ...base, registrationStatus: 'SUSPENDED' })).toBe(
      'SUSPENDED',
    );
    expect(deriveAgentLifecycleState({ ...base, registrationStatus: 'REVOKED' })).toBe('SUSPENDED');
    expect(deriveAgentLifecycleState({ ...base, principalStatus: 'DISABLED' })).toBe('SUSPENDED');
  });

  it('treats the heartbeat window boundary as inclusive and ignores leases while suspended', () => {
    expect(deriveAgentLifecycleState({ ...base, lastHeartbeatAt: heartbeat(60) })).toBe('READY');
    expect(deriveAgentLifecycleState({ ...base, lastHeartbeatAt: heartbeat(60.001) })).toBe(
      'OFFLINE',
    );
    expect(isRegistrationOnline({ ...base, registrationStatus: 'SUSPENDED' })).toBe(false);
    expect(
      deriveAgentLifecycleState({ ...base, registrationStatus: 'REVOKED', hasActiveLease: true }),
    ).toBe('SUSPENDED');
  });
});
