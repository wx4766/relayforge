import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('F3 — Capability Schema & deterministic selection', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let offlineAgent: { principalId: string; token: string };
  let otherCapabilityAgent: { principalId: string; token: string };

  const selectPath = () => `/api/v1/projects/${tenant.projectId}/agents/select`;

  async function createProjectAgent(
    name: string,
    capabilities: Record<string, unknown>[],
    { heartbeat }: { heartbeat: boolean },
  ): Promise<{ principalId: string; token: string }> {
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: name, agentName: name })
      .expect(201);
    const principalId = created.body.principal.id as string;
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);
    const exchanged = await api(app)
      .post('/api/v1/agent/auth')
      .send({
        credentialId: created.body.credential.credentialId,
        secret: created.body.credential.secret,
      })
      .expect(200);
    const token = exchanged.body.accessToken as string;
    await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(token))
      .send({ capabilities })
      .expect(200);
    if (heartbeat) {
      await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(token)).expect(200);
    }
    return { principalId, token };
  }

  const triageCapability = {
    key: 'incident.triage',
    description: 'Triages IT incidents from structured alerts',
    version: '1.2.0',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        severity: { type: 'string', enum: ['SEV1', 'SEV2'] },
        alertId: { type: 'string', minLength: 1 },
      },
      required: ['severity', 'alertId'],
    },
    outputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
    runtime: { type: 'claude-agent-sdk', version: '0.3.0' },
    resourceConstraints: {
      maxConcurrentExecutions: 2,
      maxMemoryMb: 512,
      maxRuntimeSeconds: 120,
      networkEgress: 'ALLOWLISTED',
    },
    trustLevel: 'SANDBOXED',
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');

    await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ runtimeType: 'generic-runtime', capabilities: [triageCapability] })
      .expect(200);
    await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(tenant.agent.token)).expect(200);

    offlineAgent = await createProjectAgent(
      'offline-triage-agent',
      [{ ...triageCapability, key: 'incident.triage', version: '1.3.0' }],
      { heartbeat: false },
    );
    otherCapabilityAgent = await createProjectAgent(
      'other-capability-agent',
      [{ key: 'evidence.collect', version: '1.0.0', trustLevel: 'TRUSTED' }],
      { heartbeat: true },
    );
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('stores extended declarations verbatim and rejects unsafe schemas', async () => {
    const me = await api(app)
      .get('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .expect(200);
    expect(me.body.capabilities).toEqual([triageCapability]);

    const listed = await api(app)
      .get(`/api/v1/projects/${tenant.projectId}/agents/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(listed.body.capabilities).toEqual([triageCapability]);

    const unsafe = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ capabilities: [{ key: 'bad.schema', inputSchema: { $ref: 'external.json' } }] });
    expect(unsafe.status).toBe(400);
    expect(unsafe.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      String(unsafe.body.error.message ?? JSON.stringify(unsafe.body.error.details)),
    ).toContain('Invalid capability declaration');

    const invalidTrust = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ capabilities: [{ key: 'bad.trust', trustLevel: 'ADMIN' }] });
    expect(invalidTrust.status).toBe(400);

    // Capabilities must never carry permissions.
    const permissionInjection = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(tenant.agent.token))
      .send({ capabilities: [{ key: 'bad.permissions', permissions: ['ack.ops.manage'] }] });
    expect(permissionInjection.status).toBe(400);
  });

  it('deterministically selects an eligible Agent and records the human reason', async () => {
    const response = await api(app)
      .post(selectPath())
      .set('x-request-id', 'capability-select-ok')
      .set(bearer(tenant.admin.token))
      .send({
        capabilityKey: 'incident.triage',
        capabilityVersion: '1.1.0',
        selectedPrincipalId: tenant.agent.principalId,
        reason: '值班 Agent 已声明事故分诊能力且在线',
      })
      .expect(200);
    expect(response.body.selected.principalId).toBe(tenant.agent.principalId);
    expect(response.body.criteria).toMatchObject({
      projectId: tenant.projectId,
      capabilityKey: 'incident.triage',
      capabilityVersion: '1.1.0',
      requireOnline: true,
    });
    expect(response.body.eligiblePrincipalIds).toContain(tenant.agent.principalId);
    expect(response.body.eligiblePrincipalIds).not.toContain(offlineAgent.principalId);
    expect(response.body.eligiblePrincipalIds).not.toContain(otherCapabilityAgent.principalId);
    expect(response.body.excluded).toEqual(
      expect.arrayContaining([
        { principalId: offlineAgent.principalId, reason: 'AGENT_OFFLINE' },
        { principalId: otherCapabilityAgent.principalId, reason: 'CAPABILITY_NOT_DECLARED' },
      ]),
    );

    const audit = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'capability-select-ok',
        action: AUDIT_ACTIONS.AGENT_CAPABILITY_SELECTED,
      },
    });
    expect(audit?.outcome).toBe('SUCCESS');
    expect(audit?.resourceId).toBe(tenant.agent.principalId);
    expect(audit?.metadata).toMatchObject({
      capabilityKey: 'incident.triage',
      capabilityVersion: '1.1.0',
      reason: '值班 Agent 已声明事故分诊能力且在线',
      requireOnline: true,
    });
    expect((audit?.metadata as { excludedReasons?: string[] })?.excludedReasons).toEqual(
      expect.arrayContaining(['AGENT_OFFLINE', 'CAPABILITY_NOT_DECLARED']),
    );
  });

  it('enforces human-only selection, project scope and capability != permission', async () => {
    const baseBody = {
      capabilityKey: 'incident.triage',
      selectedPrincipalId: tenant.agent.principalId,
      reason: 'test-selection',
    };

    const agentAttempt = await api(app)
      .post(selectPath())
      .set('x-request-id', 'capability-select-agent')
      .set(bearer(tenant.agent.token))
      .send(baseBody);
    expect(agentAttempt.status).toBe(403);
    const denyAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'capability-select-agent', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(denyAudit?.metadata).toMatchObject({
      permission: 'ack.agent.read',
      reason: 'HUMAN_REQUIRED',
    });

    await api(app).post(selectPath()).set(bearer(tenant.outsider.token)).send(baseBody).expect(403);

    // Explicit requireOnline=false permits an offline agent with a matching declaration.
    const offlineAllowed = await api(app)
      .post(selectPath())
      .set(bearer(tenant.admin.token))
      .send({ ...baseBody, selectedPrincipalId: offlineAgent.principalId, requireOnline: false });
    expect(offlineAllowed.status).toBe(200);
    expect(offlineAllowed.body.selected.principalId).toBe(offlineAgent.principalId);

    const ineligible = await api(app)
      .post(selectPath())
      .set(bearer(tenant.admin.token))
      .send({ ...baseBody, selectedPrincipalId: otherCapabilityAgent.principalId });
    expect(ineligible.status).toBe(400);
    expect(ineligible.body.error.code).toBe('VALIDATION_ERROR');
    expect(ineligible.body.error.details?.excluded).toEqual(
      expect.arrayContaining([
        { principalId: otherCapabilityAgent.principalId, reason: 'CAPABILITY_NOT_DECLARED' },
      ]),
    );

    // A TRUSTED declaration never grants platform permissions (ack.ops.manage stays denied).
    const opsAttempt = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/ops/dead-letters/replay`)
      .set('Idempotency-Key', 'capability-no-privilege-escalation')
      .set(bearer(otherCapabilityAgent.token))
      .send({ outboxEventIds: [] });
    expect(opsAttempt.status).toBe(403);
  });
});
