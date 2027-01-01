import { describe, expect, it } from 'vitest';
import {
  ACK_RUNTIME_PACKAGE,
  ACK_RUNTIME_VERSION,
  DomainPackRegistry,
  SchemaRegistry,
  buildOrderedMigrationPlan,
  classifyMigrations,
  computeBackoffSeconds,
  evaluateRolePermission,
  isAclControllablePermission,
  isHumanOnlyPermission,
  isLeaseExpired,
  satisfiesAckCoreRange,
  validateDomainPackManifest,
  type DomainPackManifest,
} from './index';

function manifest(id: string, overrides: Partial<DomainPackManifest> = {}): DomainPackManifest {
  return {
    apiVersion: 'ack.domain/v1',
    kind: 'DomainPack',
    metadata: {
      id,
      name: `Pack ${id}`,
      version: '0.1.0',
      description: 'A valid domain pack declaration',
    },
    compatibility: { ackCore: '>=0.1.0 <0.2.0' },
    contracts: {
      messageSchemas: [`${id}.created@1.0`],
      eventSchemas: [],
      workflows: [`${id}.workflow`],
      decisionTypes: [`${id}.decision`],
      artifactTypes: [`${id}.log`],
      policies: [],
      migrations: { namespace: 'none', baseline: null, ownedTables: [] },
      domainReferences: [],
    },
    extensibility: { ackCoreChanges: 0, newDomainTables: 0, backendChanges: 0 },
    ...overrides,
  };
}

describe('@relayforge/ack-runtime', () => {
  it('exposes package identity', () => {
    expect(ACK_RUNTIME_PACKAGE).toBe('@relayforge/ack-runtime');
    expect(ACK_RUNTIME_VERSION).toBe('0.1.0');
  });

  it('registers, resolves, deduplicates and lists versioned schemas', () => {
    const registry = new SchemaRegistry();
    const definition = {
      schema: 'generic.event.created',
      version: '1.0',
      description: 'Created event',
      validate: (payload: Record<string, unknown>) =>
        typeof payload.id === 'string' ? [] : ['id required'],
    };
    registry.register(definition);
    expect(SchemaRegistry.key(definition.schema, definition.version)).toBe(
      'generic.event.created@1.0',
    );
    expect(registry.has('generic.event.created', '1.0')).toBe(true);
    expect(registry.has('generic.event.created', '2.0')).toBe(false);
    expect(registry.resolve('generic.event.created', '1.0')).toBe(definition);
    expect(registry.resolve('missing', '1.0')).toBeNull();
    expect(() => registry.register(definition)).toThrow('already registered');
    expect(registry.list()).toEqual([
      { schema: 'generic.event.created', version: '1.0', description: 'Created event' },
    ]);
  });

  it('provides pure policy, backoff and lease helpers', () => {
    expect(evaluateRolePermission(['a.read', 'a.write'], 'a.write')).toBe(true);
    expect(evaluateRolePermission(['a.read'], 'a.write')).toBe(false);
    expect(evaluateRolePermission(new Set(['a.read']), 'a.read')).toBe(true);
    expect(evaluateRolePermission(new Set(['a.read']), 'a.write')).toBe(false);
    expect(evaluateRolePermission(undefined, 'a.read')).toBe(false);
    expect(isHumanOnlyPermission('a.decide', ['a.decide'])).toBe(true);
    expect(isHumanOnlyPermission('a.read', ['a.decide'])).toBe(false);
    expect(isAclControllablePermission('a.read', ['a.read'])).toBe(true);
    expect(isAclControllablePermission('a.decide', ['a.read'])).toBe(false);
    expect(computeBackoffSeconds(1, 5, 300)).toBe(5);
    expect(computeBackoffSeconds(3, 5, 300)).toBe(20);
    expect(computeBackoffSeconds(50, 5, 300)).toBe(300);
    expect(computeBackoffSeconds(0, 5, 300)).toBe(5);
    const now = new Date('2027-01-01T00:00:00.000Z');
    expect(isLeaseExpired('2026-12-31T23:59:59.000Z', now)).toBe(true);
    expect(isLeaseExpired(now, now)).toBe(true);
    expect(isLeaseExpired(new Date('2027-01-01T00:01:00.000Z'), now)).toBe(false);
    expect(isLeaseExpired('not-a-date', now)).toBe(false);
  });

  it('validates manifests and rejects invalid or intrusive declarations', () => {
    expect(validateDomainPackManifest(manifest('alpha'))).toEqual([]);
    expect(validateDomainPackManifest(null)).toContain('manifest must be an object');
    expect(
      validateDomainPackManifest({ ...manifest('alpha'), apiVersion: 'ack.domain/v0' }),
    ).toContain('apiVersion must be ack.domain/v1');
    expect(validateDomainPackManifest({ ...manifest('alpha'), kind: 'Plugin' })).toContain(
      'kind must be DomainPack',
    );
    expect(
      validateDomainPackManifest({
        ...manifest('Bad_ID'),
        metadata: { ...manifest('alpha').metadata, id: 'Bad_ID' },
      }),
    ).toContain('metadata.id must be a lowercase slug');
    expect(
      validateDomainPackManifest({ ...manifest('alpha'), compatibility: { ackCore: '>=0.2.0' } }),
    ).toContain('compatibility.ackCore must accept ACK Core 0.1.x');
    expect(
      validateDomainPackManifest({
        ...manifest('alpha'),
        contracts: {
          ...manifest('alpha').contracts,
          messageSchemas: ['invalid-key', 'alpha.created@1.0', 'alpha.created@1.0'],
          artifactTypes: ['BAD TYPE'],
        },
      }),
    ).toEqual(
      expect.arrayContaining([
        'invalid message schema key: invalid-key',
        'duplicate message schema key: alpha.created@1.0',
        'invalid artifact type: BAD TYPE',
      ]),
    );
    expect(
      validateDomainPackManifest({
        ...manifest('alpha'),
        contracts: {
          ...manifest('alpha').contracts,
          migrations: { namespace: 'none', baseline: null, ownedTables: ['some_table'] },
        },
      }),
    ).toContain('migrations.namespace=none cannot own tables');
    expect(
      validateDomainPackManifest({
        ...manifest('alpha'),
        extensibility: { ackCoreChanges: 1, newDomainTables: 0, backendChanges: 0 },
      }),
    ).toContain('extensibility.ackCoreChanges must be 0');
    expect(
      validateDomainPackManifest({
        ...manifest('alpha'),
        extensibility: { ackCoreChanges: 0, newDomainTables: 1, backendChanges: 0 },
      }),
    ).toContain('zero-migration packs must declare newDomainTables=0');
  });

  it('rejects missing sections and non-string contract arrays', () => {
    const valid = manifest('alpha');
    expect(
      validateDomainPackManifest({ ...valid, metadata: undefined, compatibility: undefined }),
    ).toEqual(
      expect.arrayContaining(['metadata is required', 'compatibility.ackCore is required']),
    );
    expect(validateDomainPackManifest({ ...valid, contracts: undefined })).toContain(
      'contracts is required',
    );
    expect(
      validateDomainPackManifest({
        ...valid,
        contracts: { ...valid.contracts, messageSchemas: [123] },
      }),
    ).toContain('contracts.messageSchemas must be string[]');
    expect(
      validateDomainPackManifest({
        ...valid,
        contracts: { ...valid.contracts, migrations: undefined },
      }),
    ).toContain('contracts.migrations is required');
    expect(
      validateDomainPackManifest({
        ...valid,
        contracts: {
          ...valid.contracts,
          migrations: { namespace: '', baseline: null, ownedTables: 'bad' },
        },
      }),
    ).toEqual(
      expect.arrayContaining([
        'migrations.namespace is required',
        'migrations.ownedTables must be string[]',
      ]),
    );
    expect(validateDomainPackManifest({ ...valid, extensibility: undefined })).toContain(
      'extensibility is required',
    );
    expect(
      validateDomainPackManifest({
        ...valid,
        extensibility: { ackCoreChanges: 0, newDomainTables: 0, backendChanges: 2 },
      }),
    ).toContain('extensibility.backendChanges must be 0');
  });

  it('registers packs with compatibility and contract conflict detection', () => {
    const registry = new DomainPackRegistry();
    registry.register(manifest('alpha'));
    registry.register(manifest('beta'));
    registry.register(
      manifest('shared', {
        contracts: {
          ...manifest('alpha').contracts,
          messageSchemas: ['shared.created@1.0'],
          eventSchemas: ['shared.created'],
          workflows: ['ack.workflow.approval-gate'],
          decisionTypes: ['ack.decision.generic'],
          artifactTypes: ['shared.log'],
          policies: ['shared.read'],
        },
      }),
    );
    expect(registry.has('alpha')).toBe(true);
    expect(registry.get('alpha')?.metadata.id).toBe('alpha');
    expect(registry.list().map((pack) => pack.metadata.id)).toEqual(['alpha', 'beta', 'shared']);
    expect(registry.checkCompatibility('0.1.0')).toEqual({ ok: true, incompatible: [] });
    expect(registry.checkCompatibility('0.2.0')).toEqual({
      ok: false,
      incompatible: ['alpha', 'beta', 'shared'],
    });
    expect(registry.findContractOwner('workflows', 'alpha.workflow')).toBe('alpha');
    expect(registry.findContractOwner('workflows', 'unknown')).toBeUndefined();
    expect(satisfiesAckCoreRange('0.1.5', '>=0.1.0 <0.2.0')).toBe(true);
    expect(satisfiesAckCoreRange('0.0.9', '>=0.1.0 <0.2.0')).toBe(false);
    expect(satisfiesAckCoreRange('invalid', '>=0.1.0 <0.2.0')).toBe(false);
    expect(() => registry.register(manifest('alpha'))).toThrow('Duplicate domain pack id');
    expect(() =>
      registry.register(
        manifest('gamma', {
          contracts: { ...manifest('alpha').contracts, messageSchemas: ['alpha.created@1.0'] },
        }),
      ),
    ).toThrow('already owned');
    expect(() =>
      registry.register({ ...manifest('bad'), kind: 'Plugin' } as DomainPackManifest),
    ).toThrow('Invalid domain pack manifest');
  });

  it('classifies split migration directories into a globally ordered deployment plan', () => {
    const entries = classifyMigrations(
      [
        '20261226010000_m1_ack_foundation',
        '20261227060000_m6_defect_case_domain',
        '20261226000000_init',
      ],
      { relayforge_engineering: ['20261227060000_m6_defect_case_domain'] },
    );
    expect(entries).toEqual([
      { name: '20261226010000_m1_ack_foundation', owner: 'ack-core' },
      { name: '20261227060000_m6_defect_case_domain', owner: 'relayforge_engineering' },
      { name: '20261226000000_init', owner: 'ack-core' },
    ]);
    const plan = buildOrderedMigrationPlan(entries);
    expect(plan.map((item) => item.name)).toEqual([
      '20261226000000_init',
      '20261226010000_m1_ack_foundation',
      '20261227060000_m6_defect_case_domain',
    ]);
    expect(plan.map((item) => item.position)).toEqual([1, 2, 3]);
    expect(() => classifyMigrations(['m1'], { a: ['m1'], b: ['m1'] })).toThrow('multiple packs');
    expect(() => buildOrderedMigrationPlan([...entries, entries[0]!])).toThrow(
      'Duplicate migration',
    );
    expect(() => buildOrderedMigrationPlan([{ name: 'bad', owner: 'ack-core' }])).toThrow(
      'Invalid migration name',
    );
    expect(() => buildOrderedMigrationPlan([{ name: '20261226000000_init', owner: '' }])).toThrow(
      'has no owner',
    );
  });
});
