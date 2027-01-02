import { describe, expect, it } from 'vitest';
import {
  CapabilityValidationError,
  capabilityVersionSatisfies,
  normalizeCapabilityDeclaration,
  selectAgentsForCapability,
  validateCapabilityJsonSchema,
  type AgentCapabilityCandidate,
} from '@relayforge/ack-core';

const VALID_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', minLength: 1, maxLength: 200 },
    count: { type: 'integer', minimum: 1, maximum: 10 },
    modes: { type: 'array', items: { type: 'string', enum: ['fast', 'safe'] }, maxItems: 3 },
  },
  required: ['query'],
};

describe('F3 — Capability Schema minimal version (P1-03 / T-13)', () => {
  it('accepts the bounded JSON Schema subset', () => {
    expect(validateCapabilityJsonSchema(VALID_SCHEMA)).toEqual([]);
    expect(validateCapabilityJsonSchema({ type: ['string', 'null'] })).toEqual([]);
  });

  it('rejects $ref, combinators, oversized/unknown keywords and invalid constraints', () => {
    expect(validateCapabilityJsonSchema({ $ref: '#/definitions/foo' })).toContain(
      '$.$ref: unsupported schema keyword',
    );
    expect(validateCapabilityJsonSchema({ oneOf: [{ type: 'string' }] })).toContain(
      '$.oneOf: unsupported schema keyword',
    );
    expect(validateCapabilityJsonSchema({ additionalProperties: true })).toContain(
      '$.additionalProperties: only false is allowed',
    );
    expect(
      validateCapabilityJsonSchema({
        type: 'object',
        properties: { x: {} },
        required: ['missing'],
      }),
    ).toContain('$.required: missing is not declared in properties');

    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 8; i += 1) deep = { type: 'object', properties: { [`p${i}`]: deep } };
    expect(validateCapabilityJsonSchema(deep).some((issue) => issue.includes('schema depth'))).toBe(
      true,
    );

    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 40; i += 1) wide[`key_${i}`] = { type: 'string' };
    expect(validateCapabilityJsonSchema({ type: 'object', properties: wide })).toContain(
      '$.properties: exceeds 32 properties',
    );

    expect(
      validateCapabilityJsonSchema({ type: 'string', description: 'x'.repeat(9000) }).some(
        (issue) => issue.includes('exceeds 8192 bytes'),
      ),
    ).toBe(true);
  });

  it('normalizes declarations verbatim without inferring capabilities or permissions', () => {
    const declaration = normalizeCapabilityDeclaration({
      key: 'incident.triage',
      description: 'Triages IT incidents',
      version: '1.2.0',
      inputSchema: VALID_SCHEMA,
      outputSchema: { type: 'object', properties: { severity: { type: 'string' } } },
      runtime: { type: 'claude-agent-sdk', version: '0.3.0' },
      resourceConstraints: {
        maxConcurrentExecutions: 2,
        maxMemoryMb: 512,
        maxRuntimeSeconds: 120,
        networkEgress: 'ALLOWLISTED',
      },
      trustLevel: 'SANDBOXED',
    });
    expect(declaration).toEqual({
      key: 'incident.triage',
      description: 'Triages IT incidents',
      version: '1.2.0',
      inputSchema: VALID_SCHEMA,
      outputSchema: { type: 'object', properties: { severity: { type: 'string' } } },
      runtime: { type: 'claude-agent-sdk', version: '0.3.0' },
      resourceConstraints: {
        maxConcurrentExecutions: 2,
        maxMemoryMb: 512,
        maxRuntimeSeconds: 120,
        networkEgress: 'ALLOWLISTED',
      },
      trustLevel: 'SANDBOXED',
    });
    expect(Object.keys(declaration)).not.toContain('permissions');
    expect(normalizeCapabilityDeclaration({ key: 'legacy.key' })).toEqual({ key: 'legacy.key' });
  });

  it('rejects unknown fields, invalid trust/runtime/constraints and bad keys', () => {
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'code.review', permissions: ['ack.ops.manage'] }),
    ).toThrow(CapabilityValidationError);
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'code.review', trustLevel: 'ADMIN' }),
    ).toThrow(/trustLevel/);
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'code.review', inputSchema: { $ref: 'x' } }),
    ).toThrow(/unsupported schema keyword/);
    expect(() =>
      normalizeCapabilityDeclaration({
        key: 'code.review',
        resourceConstraints: { networkEgress: 'UNRESTRICTED' },
      }),
    ).toThrow(/networkEgress/);
    expect(() => normalizeCapabilityDeclaration({ key: 'Bad Key!' })).toThrow(/key/);
  });

  it('rejects malformed schema keyword values and declaration fields', () => {
    expect(() => normalizeCapabilityDeclaration(null)).toThrow(CapabilityValidationError);
    expect(validateCapabilityJsonSchema('not-object')).toContain('$: schema must be an object');
    expect(validateCapabilityJsonSchema({ type: 'unknown' })).toContain(
      '$.type: must be a supported JSON Schema type',
    );
    expect(validateCapabilityJsonSchema({ type: 'object', properties: 'bad' })).toContain(
      '$.properties: must be an object',
    );
    expect(validateCapabilityJsonSchema({ type: 'object', properties: { '1bad': {} } })).toContain(
      '$.properties.1bad: invalid property name',
    );
    expect(validateCapabilityJsonSchema({ required: ['a', 'a'] })).toContain(
      '$.required: must be a unique non-empty string array',
    );
    expect(validateCapabilityJsonSchema({ enum: [] })).toContain(
      '$.enum: must contain 1..32 primitive values',
    );
    expect(validateCapabilityJsonSchema({ enum: [{ nested: true }] })).toContain(
      '$.enum: only finite primitives are allowed',
    );
    expect(validateCapabilityJsonSchema({ minimum: 'x' })).toContain(
      '$.minimum: must be a finite number',
    );
    expect(validateCapabilityJsonSchema({ minLength: -1 })).toContain(
      '$.minLength: must be a non-negative integer',
    );
    expect(() => normalizeCapabilityDeclaration({ key: 'x', description: '' })).toThrow(
      /description/,
    );
    expect(() => normalizeCapabilityDeclaration({ key: 'x', version: 'v'.repeat(33) })).toThrow(
      /version/,
    );
    expect(() => normalizeCapabilityDeclaration({ key: 'x', runtime: 'bad' })).toThrow(
      /runtime: must be an object/,
    );
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'x', runtime: { type: 'generic', extra: 1 } }),
    ).toThrow(/runtime.extra/);
    expect(() => normalizeCapabilityDeclaration({ key: 'x', runtime: { type: 'BAD!' } })).toThrow(
      /runtime.type/,
    );
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'x', runtime: { type: 'generic', version: '' } }),
    ).toThrow(/runtime.version/);
    expect(() => normalizeCapabilityDeclaration({ key: 'x', resourceConstraints: 'bad' })).toThrow(
      /resourceConstraints: must be an object/,
    );
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'x', resourceConstraints: { extra: 1 } }),
    ).toThrow(/resourceConstraints.extra/);
    expect(() =>
      normalizeCapabilityDeclaration({ key: 'x', resourceConstraints: { maxRuntimeSeconds: 0 } }),
    ).toThrow(/resourceConstraints.maxRuntimeSeconds/);
  });

  it('compares capability versions deterministically', () => {
    expect(capabilityVersionSatisfies('1.2.0', '1.2.0')).toBe(true);
    expect(capabilityVersionSatisfies('1.2.0', '1.3.0')).toBe(true);
    expect(capabilityVersionSatisfies('1.2.3', '1.2.4')).toBe(true);
    expect(capabilityVersionSatisfies('1.2.0', '1.1.9')).toBe(false);
    expect(capabilityVersionSatisfies('1.2.0', '2.0.0')).toBe(false);
    expect(capabilityVersionSatisfies('1', '1.2.0')).toBe(false);
    expect(capabilityVersionSatisfies('1', '1')).toBe(true);
  });

  it('filters candidates deterministically by scope, status, presence, declaration and version', () => {
    const candidates: AgentCapabilityCandidate[] = [
      {
        principalId: '00000000-0000-4000-8000-000000000005',
        projectId: 'project-1',
        status: 'ACTIVE',
        online: true,
        runtimeType: 'claude-agent-sdk',
        capabilities: [{ key: 'incident.triage', version: '1.3.0', trustLevel: 'TRUSTED' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000002',
        projectId: 'project-1',
        status: 'ACTIVE',
        online: true,
        runtimeType: 'openai-agents-sdk',
        capabilities: [{ key: 'incident.triage', version: '1.4.0', trustLevel: 'UNTRUSTED' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000003',
        projectId: 'project-1',
        status: 'ACTIVE',
        online: false,
        runtimeType: 'claude-agent-sdk',
        capabilities: [{ key: 'incident.triage', version: '1.3.0' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000004',
        projectId: 'project-1',
        status: 'SUSPENDED',
        online: true,
        runtimeType: 'claude-agent-sdk',
        capabilities: [{ key: 'incident.triage', version: '1.3.0' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000006',
        projectId: 'project-1',
        status: 'ACTIVE',
        online: true,
        runtimeType: 'claude-agent-sdk',
        capabilities: [{ key: 'incident.triage', version: '0.9.0' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000007',
        projectId: 'project-1',
        status: 'ACTIVE',
        online: true,
        runtimeType: 'langgraph',
        capabilities: [{ key: 'other.capability', version: '1.0.0' }],
      },
      {
        principalId: '00000000-0000-4000-8000-000000000008',
        projectId: 'project-2',
        status: 'ACTIVE',
        online: true,
        runtimeType: 'claude-agent-sdk',
        capabilities: [{ key: 'incident.triage', version: '1.3.0' }],
      },
    ];

    const result = selectAgentsForCapability(candidates, {
      projectId: 'project-1',
      capabilityKey: 'incident.triage',
      capabilityVersion: '1.2.0',
      requireOnline: true,
    });
    // Sorted by principalId, never by declared trustLevel.
    expect(result.eligible.map((candidate) => candidate.principalId)).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000005',
    ]);
    expect(result.excluded).toEqual([
      {
        principalId: '00000000-0000-4000-8000-000000000003',
        reason: 'AGENT_OFFLINE',
      },
      {
        principalId: '00000000-0000-4000-8000-000000000004',
        reason: 'REGISTRATION_INACTIVE',
      },
      {
        principalId: '00000000-0000-4000-8000-000000000006',
        reason: 'CAPABILITY_VERSION_MISMATCH',
      },
      {
        principalId: '00000000-0000-4000-8000-000000000007',
        reason: 'CAPABILITY_NOT_DECLARED',
      },
      {
        principalId: '00000000-0000-4000-8000-000000000008',
        reason: 'PROJECT_SCOPE_MISSING',
      },
    ]);

    const runtimeFiltered = selectAgentsForCapability(candidates, {
      projectId: 'project-1',
      capabilityKey: 'incident.triage',
      runtimeType: 'openai-agents-sdk',
      requireOnline: false,
    });
    expect(runtimeFiltered.eligible.map((candidate) => candidate.principalId)).toEqual([
      '00000000-0000-4000-8000-000000000002',
    ]);
  });
});
