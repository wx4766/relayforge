import { describe, expect, it } from 'vitest';
import {
  ACK_MESSAGE_SCHEMAS,
  ACK_MESSAGE_SCHEMA_DEFAULT_VERSION,
  AGENT_ONLINE_WINDOW_MULTIPLIER,
  HUMAN_ONLY_PERMISSIONS,
  MAX_MESSAGE_ARTIFACT_REFS,
  MAX_MESSAGE_PAYLOAD_BYTES,
  PERMISSIONS,
  SYSTEM_ROLE_DEFINITIONS,
  SYSTEM_ROLES,
} from '@relayforge/ack-core';
import { toAgentRegistration } from '../../applications/relayforge-engineering/backend/src/common/serializers';
import {
  MessageSchemaRegistry,
  TEXT_MESSAGE_MAX_LENGTH,
  validateTextPayload,
} from '../../applications/relayforge-engineering/backend/src/messaging/schema-registry.service';

describe('MessageSchemaRegistry (M2-04)', () => {
  it('registers the built-in ack.message.text schema by default', () => {
    const registry = new MessageSchemaRegistry();
    expect(registry.has(ACK_MESSAGE_SCHEMAS.TEXT, ACK_MESSAGE_SCHEMA_DEFAULT_VERSION)).toBe(true);
    const resolved = registry.resolve(ACK_MESSAGE_SCHEMAS.TEXT, ACK_MESSAGE_SCHEMA_DEFAULT_VERSION);
    expect(resolved?.schema).toBe('ack.message.text');
    expect(resolved?.version).toBe('1.0');
    expect(registry.list()).toEqual([
      expect.objectContaining({ schema: 'ack.message.text', version: '1.0' }),
    ]);
  });

  it('validates text payload boundaries', () => {
    expect(validateTextPayload({ text: 'hello' })).toEqual([]);
    expect(validateTextPayload({ text: 'x'.repeat(TEXT_MESSAGE_MAX_LENGTH) })).toEqual([]);
    expect(validateTextPayload({ text: 'x'.repeat(TEXT_MESSAGE_MAX_LENGTH + 1) })).toHaveLength(1);
    expect(validateTextPayload({ text: '' })).toHaveLength(1);
    expect(validateTextPayload({ text: '   ' })).toHaveLength(1);
    expect(validateTextPayload({ text: 42 })).toHaveLength(1);
    expect(validateTextPayload({})).toHaveLength(1);
  });

  it('registers versioned schemas, rejects duplicates and lists deterministically', () => {
    const registry = new MessageSchemaRegistry();
    registry.register({
      schema: 'acme.deploy.requested',
      version: '1.0',
      description: 'Deployment requested.',
      validate: (payload) => (typeof payload.environment === 'string' ? [] : ['environment']),
    });
    registry.register({
      schema: 'acme.deploy.requested',
      version: '2.0',
      description: 'Deployment requested v2.',
      validate: () => [],
    });
    expect(registry.has('acme.deploy.requested', '1.0')).toBe(true);
    expect(registry.has('acme.deploy.requested', '3.0')).toBe(false);
    expect(registry.resolve('acme.deploy.requested', '9.9')).toBeNull();
    expect(() =>
      registry.register({
        schema: 'acme.deploy.requested',
        version: '1.0',
        description: 'Duplicate',
        validate: () => [],
      }),
    ).toThrow(/already registered/);
    expect(registry.list().map((entry) => `${entry.schema}@${entry.version}`)).toEqual([
      'ack.message.text@1.0',
      'acme.deploy.requested@1.0',
      'acme.deploy.requested@2.0',
    ]);
    expect(registry.resolve('acme.deploy.requested', '1.0')?.validate({})).toEqual(['environment']);
  });

  it('publishes the documented envelope limits', () => {
    expect(MAX_MESSAGE_PAYLOAD_BYTES).toBe(65_536);
    expect(MAX_MESSAGE_ARTIFACT_REFS).toBe(50);
  });
});

describe('Agent presence projection (M2-01)', () => {
  const base = {
    id: 'reg-1',
    principalId: 'principal-1',
    organizationId: 'org-1',
    name: 'agent-one',
    status: 'ACTIVE' as const,
    runtimeType: 'generic',
    runtimeVersion: null,
    version: '0.1.0',
    capabilities: null,
    heartbeatIntervalSeconds: 30,
    lastHeartbeatAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    suspendedAt: null,
    revokedAt: null,
  };

  it('derives online presence from status, last heartbeat and interval window', () => {
    const now = Date.parse('2026-01-01T12:00:00.000Z');
    const windowMs = 30 * AGENT_ONLINE_WINDOW_MULTIPLIER * 1000;
    const atBoundary = toAgentRegistration(
      { ...base, lastHeartbeatAt: new Date(now - windowMs) },
      now,
    );
    expect(atBoundary.status).toBe('ACTIVE');
    expect(atBoundary.presence).toEqual({
      online: true,
      lastHeartbeatAt: new Date(now - windowMs).toISOString(),
      onlineWindowSeconds: 60,
    });

    const pastBoundary = toAgentRegistration(
      { ...base, lastHeartbeatAt: new Date(now - windowMs - 1) },
      now,
    );
    expect(pastBoundary.status).toBe('ACTIVE');
    expect(pastBoundary.presence.online).toBe(false);

    const neverBeat = toAgentRegistration(base, now);
    expect(neverBeat.presence).toMatchObject({ online: false, lastHeartbeatAt: null });

    const customInterval = toAgentRegistration(
      { ...base, heartbeatIntervalSeconds: 5, lastHeartbeatAt: new Date(now - 10_000) },
      now,
    );
    expect(customInterval.presence.onlineWindowSeconds).toBe(10);
    expect(customInterval.presence.online).toBe(true);
    const staleCustom = toAgentRegistration(
      { ...base, heartbeatIntervalSeconds: 5, lastHeartbeatAt: new Date(now - 10_001) },
      now,
    );
    expect(staleCustom.presence.online).toBe(false);
  });

  it('forces offline presence for non-ACTIVE lifecycle states regardless of heartbeat', () => {
    const now = Date.parse('2026-01-01T12:00:00.000Z');
    const freshBeat = new Date(now - 1000);
    for (const status of ['SUSPENDED', 'REVOKED'] as const) {
      const projected = toAgentRegistration({ ...base, status, lastHeartbeatAt: freshBeat }, now);
      expect(projected.status).toBe(status);
      expect(projected.presence.online).toBe(false);
      expect(projected.presence.lastHeartbeatAt).toBe(freshBeat.toISOString());
    }
  });

  it('normalizes missing capabilities to an empty list', () => {
    const projected = toAgentRegistration(
      { ...base, capabilities: [{ key: 'code.review', version: '1' }] },
      0,
    );
    expect(projected.capabilities).toEqual([{ key: 'code.review', version: '1' }]);
    expect(toAgentRegistration(base, 0).capabilities).toEqual([]);
  });
});

describe('M2 permission baseline in @relayforge/ack-core', () => {
  it('exposes 36 permissions across 5 system roles with no duplicates', () => {
    expect(Object.keys(PERMISSIONS)).toHaveLength(36);
    expect(SYSTEM_ROLE_DEFINITIONS.map((role) => role.key)).toEqual([
      SYSTEM_ROLES.ORG_ADMIN,
      SYSTEM_ROLES.ORG_MEMBER,
      SYSTEM_ROLES.PROJECT_ADMIN,
      SYSTEM_ROLES.PROJECT_MEMBER,
      SYSTEM_ROLES.PROJECT_VIEWER,
    ]);
    const allPermissionKeys = new Set(Object.values(PERMISSIONS));
    let totalGrants = 0;
    for (const role of SYSTEM_ROLE_DEFINITIONS) {
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
      for (const permission of role.permissions) {
        expect(allPermissionKeys.has(permission)).toBe(true);
      }
      totalGrants += role.permissions.length;
    }
    expect(totalGrants).toBe(72);
  });

  it('keeps agent registry and channel governance human-only', () => {
    expect(HUMAN_ONLY_PERMISSIONS).toContain(PERMISSIONS.AGENT_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).toContain(PERMISSIONS.CHANNEL_MANAGE);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.AGENT_READ);
    expect(HUMAN_ONLY_PERMISSIONS).not.toContain(PERMISSIONS.CHANNEL_READ);
    const projectMember = SYSTEM_ROLE_DEFINITIONS.find(
      (role) => role.key === SYSTEM_ROLES.PROJECT_MEMBER,
    );
    expect(projectMember?.permissions).not.toContain(PERMISSIONS.AGENT_MANAGE);
    expect(projectMember?.permissions).not.toContain(PERMISSIONS.CHANNEL_MANAGE);
    expect(projectMember?.permissions).not.toContain(PERMISSIONS.CHANNEL_PUBLISH);
  });
});
