import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { seedTwoTenants, type TenantFixture, type TwoTenantFixture } from './fixtures';

interface ManifestEndpoint {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  permission: string | null;
  crossTenant: boolean;
  body?: Record<string, unknown>;
}

interface AuthorizationManifest {
  version: number;
  publicEndpoints: { method: string; path: string }[];
  protectedEndpoints: ManifestEndpoint[];
}

const manifest = JSON.parse(
  readFileSync(join(__dirname, 'authorization-manifest.json'), 'utf8'),
) as AuthorizationManifest;

const UUID_PARAM_DEFAULTS = [
  'organizationId',
  'projectId',
  'teamId',
  'principalId',
  'aclId',
  'agentId',
  'conversationId',
  'channelId',
  'messageId',
  'workItemId',
  'executionId',
  'sessionId',
  'workflowInstanceId',
  'decisionId',
  'artifactId',
  'defectCaseId',
  'patchProposalId',
  'verificationId',
];

function resolvePath(path: string, target: TenantFixture): string {
  let resolved = path;
  resolved = resolved.replace(':organizationId', target.organizationId);
  resolved = resolved.replace(':projectId', target.projectId);
  resolved = resolved.replace(':teamId', target.teamId);
  resolved = resolved.replace(':principalId', target.member.principalId);
  resolved = resolved.replace(':aclId', target.aclEntryId);
  resolved = resolved.replace(':agentId', target.agent.principalId);
  resolved = resolved.replace(':conversationId', target.conversationId);
  resolved = resolved.replace(':channelId', target.channelId);
  resolved = resolved.replace(
    ':messageId',
    path.includes('/announcements/') ? target.channelMessageId : target.conversationMessageId,
  );
  resolved = resolved.replace(':workItemId', target.workItemId);
  resolved = resolved.replace(':executionId', target.executionId);
  resolved = resolved.replace(':sessionId', target.sessionId);
  resolved = resolved.replace(':workflowInstanceId', target.workflowInstanceId);
  resolved = resolved.replace(':decisionId', target.decisionId);
  resolved = resolved.replace(':artifactId', target.artifactId);
  resolved = resolved.replace(':defectCaseId', target.defectCaseId);
  // M7 placeholder paths only need a valid UUID: the project guard denies first.
  resolved = resolved.replace(':patchProposalId', target.defectCaseId);
  resolved = resolved.replace(':verificationId', target.defectCaseId);
  return resolved;
}

function resolveBody(
  body: Record<string, unknown> | undefined,
  attacker: TenantFixture,
  target: TenantFixture,
): Record<string, unknown> | undefined {
  if (!body) return undefined;
  const serialized = JSON.stringify(body)
    .replaceAll('{{attackerPrincipalId}}', attacker.admin.principalId)
    .replaceAll('{{projectId}}', target.projectId);
  return JSON.parse(serialized) as Record<string, unknown>;
}

function sendEndpoint(
  app: INestApplication,
  endpoint: ManifestEndpoint,
  path: string,
  body: Record<string, unknown> | undefined,
  token?: string,
  requestId?: string,
) {
  const request =
    api(app)[endpoint.method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'](path);
  if (requestId) request.set('x-request-id', requestId);
  if (token) request.set(bearer(token));
  return body ? request.send(body) : request;
}

describe.skipIf(!testDatabaseUrl)('M1-04 cross-tenant authorization security baseline', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenants: TwoTenantFixture;
  let stateSnapshot: string;

  const protectedEndpoints = manifest.protectedEndpoints;
  const crossTenantEndpoints = protectedEndpoints.filter((e) => e.crossTenant);

  async function snapshotTenantState(): Promise<string> {
    const [
      organizations,
      projects,
      teams,
      orgMemberships,
      projectMemberships,
      teamMemberships,
      acl,
      principals,
      conversations,
      channels,
      messages,
      conversationMembers,
      channelMembers,
      subscriptions,
      threads,
      messageArtifacts,
      audienceSnapshots,
      audienceSnapshotMembers,
      outboxEvents,
      deliveries,
      inboxEntries,
      idempotencyRecords,
      workItems,
      executions,
      leases,
      collaborationSessions,
      sessionParticipants,
      workflowInstances,
      decisions,
      artifacts,
      defectCases,
      defectCaseEvidence,
    ] = await Promise.all([
      prisma.organization.findMany({
        orderBy: { slug: 'asc' },
        select: { id: true, slug: true, name: true, status: true },
      }),
      prisma.project.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, organizationId: true, slug: true, name: true, status: true },
      }),
      prisma.team.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, slug: true, name: true, status: true },
      }),
      prisma.organizationMembership.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          organizationId: true,
          principalId: true,
          roleKey: true,
          status: true,
        },
      }),
      prisma.projectMembership.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, principalId: true, roleKey: true, status: true },
      }),
      prisma.teamMembership.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, teamId: true, projectId: true, principalId: true },
      }),
      prisma.resourceAcl.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, resourceId: true, principalId: true, effect: true },
      }),
      prisma.principal.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, kind: true, email: true, status: true },
      }),
      prisma.conversation.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, type: true, title: true },
      }),
      prisma.channel.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, type: true, slug: true, status: true },
      }),
      prisma.message.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          conversationId: true,
          channelId: true,
          senderPrincipalId: true,
          intent: true,
        },
      }),
      prisma.conversationMember.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          conversationId: true,
          projectId: true,
          principalId: true,
          role: true,
          status: true,
          joinedAt: true,
        },
      }),
      prisma.channelMember.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          channelId: true,
          projectId: true,
          principalId: true,
          role: true,
          status: true,
          joinedAt: true,
        },
      }),
      prisma.subscription.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, channelId: true, projectId: true, principalId: true },
      }),
      prisma.thread.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          conversationId: true,
          channelId: true,
          rootMessageId: true,
        },
      }),
      prisma.messageArtifact.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, projectId: true, messageId: true, artifactId: true },
      }),
      prisma.audienceSnapshot.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          channelId: true,
          messageId: true,
          scope: true,
          teamId: true,
          memberCount: true,
        },
      }),
      prisma.audienceSnapshotMember.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, snapshotId: true, projectId: true, principalId: true },
      }),
      prisma.outboxEvent.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          eventType: true,
          aggregateId: true,
          status: true,
          attempts: true,
        },
      }),
      prisma.delivery.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          messageId: true,
          recipientPrincipalId: true,
          status: true,
          attemptCount: true,
        },
      }),
      prisma.inboxEntry.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          deliveryId: true,
          messageId: true,
          recipientPrincipalId: true,
          status: true,
        },
      }),
      prisma.idempotencyRecord.findMany({
        orderBy: { id: 'asc' },
        select: { id: true, principalId: true, scope: true, key: true },
      }),
      prisma.workItem.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          title: true,
          status: true,
          priority: true,
          assigneePrincipalId: true,
        },
      }),
      prisma.execution.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          workItemId: true,
          agentPrincipalId: true,
          attemptNumber: true,
          status: true,
        },
      }),
      prisma.lease.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          workItemId: true,
          executionId: true,
          fencingToken: true,
          status: true,
          expiresAt: true,
        },
      }),
      prisma.collaborationSession.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          workItemId: true,
          title: true,
          status: true,
          conversationId: true,
        },
      }),
      prisma.sessionParticipant.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          sessionId: true,
          principalId: true,
          role: true,
          status: true,
          joinedAt: true,
        },
      }),
      prisma.workflowInstance.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          workItemId: true,
          definitionKey: true,
          status: true,
          waitingDecisionId: true,
          waitingEventName: true,
          version: true,
        },
      }),
      prisma.decision.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          workflowInstanceId: true,
          workItemId: true,
          resourceType: true,
          resourceId: true,
          action: true,
          status: true,
          resolvedByPrincipalId: true,
          resolvedAt: true,
        },
      }),
      prisma.artifact.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          name: true,
          artifactType: true,
          contentType: true,
          sizeBytes: true,
          sha256: true,
          version: true,
          status: true,
          storageKey: true,
          sourcePrincipalId: true,
          workItemId: true,
          executionId: true,
          retentionUntil: true,
          availableAt: true,
          deletedAt: true,
        },
      }),
      prisma.defectCase.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          title: true,
          description: true,
          severity: true,
          status: true,
          workItemId: true,
          createdByPrincipalId: true,
          classificationVerdict: true,
          classificationRationale: true,
          classifiedByPrincipalId: true,
          classifiedAt: true,
        },
      }),
      prisma.defectCaseEvidence.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          projectId: true,
          defectCaseId: true,
          artifactId: true,
          note: true,
          submittedByPrincipalId: true,
        },
      }),
    ]);
    return JSON.stringify({
      organizations,
      projects,
      teams,
      orgMemberships,
      projectMemberships,
      teamMemberships,
      acl,
      principals,
      conversations,
      channels,
      messages,
      conversationMembers,
      channelMembers,
      subscriptions,
      threads,
      messageArtifacts,
      audienceSnapshots,
      audienceSnapshotMembers,
      outboxEvents,
      deliveries,
      inboxEntries,
      idempotencyRecords,
      workItems,
      executions,
      leases,
      collaborationSessions,
      sessionParticipants,
      workflowInstances,
      decisions,
      artifacts,
      defectCases,
      defectCaseEvidence,
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenants = await seedTwoTenants(app, prisma);
    stateSnapshot = await snapshotTenantState();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('declares the expected coverage shape in the authorization manifest', () => {
    expect(manifest.version).toBe(1);
    expect(manifest.publicEndpoints.length).toBeGreaterThanOrEqual(1);
    expect(protectedEndpoints.length).toBe(127);
    expect(crossTenantEndpoints.length).toBe(116);
    const keys = protectedEndpoints.map((e) => `${e.method} ${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const endpoint of crossTenantEndpoints) {
      expect(
        UUID_PARAM_DEFAULTS.some((name) => endpoint.path.includes(`:${name}`)),
        `${endpoint.method} ${endpoint.path} must carry a tenant-scoped path parameter`,
      ).toBe(true);
    }
  });

  it('rejects every protected endpoint without a bearer token using the unified 401 envelope', async () => {
    const failures: string[] = [];
    let attempted = 0;

    for (const [index, endpoint] of protectedEndpoints.entries()) {
      attempted += 1;
      const path = resolvePath(endpoint.path, tenants.a);
      const body = resolveBody(endpoint.body, tenants.a, tenants.a);
      const requestId = `sec-unauth-${index}-${randomUUID()}`;
      const response = await sendEndpoint(app, endpoint, path, body, undefined, requestId);
      const label = `${endpoint.method} ${endpoint.path}`;

      if (response.status !== 401) {
        failures.push(`${label}: expected 401, got ${response.status}`);
        continue;
      }
      if (response.body?.error?.code !== 'UNAUTHORIZED') {
        failures.push(`${label}: unexpected error code ${response.body?.error?.code}`);
      }
      if (response.body?.error?.requestId !== requestId) {
        failures.push(`${label}: error.requestId does not echo x-request-id`);
      }
      if (response.headers['x-request-id'] !== requestId) {
        failures.push(`${label}: response x-request-id mismatch`);
      }
      if (JSON.stringify(response.body).includes('stack')) {
        failures.push(`${label}: error body leaks a stack trace`);
      }
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId, action: AUDIT_ACTIONS.AUTH_TOKEN_REJECTED },
      });
      if (!audit || audit.outcome !== 'FAILURE') {
        failures.push(`${label}: missing auth.token.rejected audit event`);
      }
    }

    expect(failures).toEqual([]);
    expect(attempted).toBe(protectedEndpoints.length);
  });

  it('denies cross-tenant access on every protected endpoint and records an audit event', async () => {
    const failures: string[] = [];
    let attempted = 0;

    for (const [index, endpoint] of crossTenantEndpoints.entries()) {
      attempted += 1;
      const path = resolvePath(endpoint.path, tenants.a);
      const body = resolveBody(endpoint.body, tenants.b, tenants.a);
      const requestId = `sec-xtenant-${index}-${randomUUID()}`;
      const response = await sendEndpoint(
        app,
        endpoint,
        path,
        body,
        tenants.b.admin.token,
        requestId,
      );
      const label = `${endpoint.method} ${endpoint.path}`;

      if (response.status !== 403 && response.status !== 404) {
        failures.push(`${label}: expected 403/404, got ${response.status}`);
        continue;
      }
      const code = response.body?.error?.code;
      if (response.status === 403 && code !== 'FORBIDDEN') {
        failures.push(`${label}: 403 with unexpected code ${code}`);
      }
      if (response.status === 404 && code !== 'NOT_FOUND') {
        failures.push(`${label}: 404 with unexpected code ${code}`);
      }
      if (JSON.stringify(response.body).includes('Organization A')) {
        failures.push(`${label}: error body leaks tenant A data`);
      }
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      if (!audit) {
        failures.push(`${label}: missing authz.denied audit event`);
        continue;
      }
      if (audit.outcome !== 'DENIED') {
        failures.push(`${label}: audit outcome ${audit.outcome} !== DENIED`);
      }
      if (audit.actorPrincipalId !== tenants.b.admin.principalId) {
        failures.push(`${label}: audit actor mismatch`);
      }
      const metadata = audit.metadata as { permission?: string; reason?: string } | null;
      if (endpoint.permission && metadata?.permission !== endpoint.permission) {
        failures.push(
          `${label}: audit permission ${metadata?.permission} !== ${endpoint.permission}`,
        );
      }
      if (!metadata?.reason) {
        failures.push(`${label}: audit missing reason code`);
      }
    }

    expect(failures).toEqual([]);
    expect(attempted).toBe(crossTenantEndpoints.length);
  });

  it('rejects forged project, team, member and ACL identifiers on the attacker own paths', async () => {
    const a = tenants.a;
    const b = tenants.b;
    const bProject = `/api/v1/projects/${b.projectId}`;
    const bTeams = `${bProject}/teams`;
    const bOrg = `/api/v1/organizations/${b.organizationId}`;

    async function expectOutOfScope(
      response: { status: number; body: { error?: { code?: string } } },
      requestId: string,
      permission: string,
    ) {
      expect(response.status).toBe(404);
      expect(response.body.error?.code).toBe('NOT_FOUND');
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect(audit).not.toBeNull();
      expect(audit?.metadata).toMatchObject({ reason: 'RESOURCE_OUT_OF_SCOPE', permission });
      expect(audit?.actorPrincipalId).toBe(b.admin.principalId);
    }

    // Own project path + foreign team id: indistinguishable from a missing team.
    const getForeignTeam = await sendEndpoint(
      app,
      { method: 'GET', path: '', permission: 'ack.team.read', crossTenant: false },
      `${bTeams}/${a.teamId}`,
      undefined,
      b.admin.token,
      'sec-forged-team-get',
    );
    await expectOutOfScope(getForeignTeam, 'sec-forged-team-get', 'ack.team.read');

    const patchForeignTeam = await sendEndpoint(
      app,
      { method: 'PATCH', path: '', permission: 'ack.team.manage', crossTenant: false },
      `${bTeams}/${a.teamId}`,
      { name: 'Forged Update' },
      b.admin.token,
      'sec-forged-team-patch',
    );
    await expectOutOfScope(patchForeignTeam, 'sec-forged-team-patch', 'ack.team.manage');

    const addForeignTeamMember = await sendEndpoint(
      app,
      { method: 'POST', path: '', permission: 'ack.team.manage', crossTenant: false },
      `${bTeams}/${a.teamId}/members`,
      { principalId: b.member.principalId },
      b.admin.token,
      'sec-forged-team-member-add',
    );
    await expectOutOfScope(addForeignTeamMember, 'sec-forged-team-member-add', 'ack.team.manage');

    // Own team path + foreign principal id: 404 without disclosing the principal exists.
    const removeForeignTeamMember = await sendEndpoint(
      app,
      { method: 'DELETE', path: '', permission: 'ack.team.manage', crossTenant: false },
      `${bTeams}/${b.teamId}/members/${a.member.principalId}`,
      undefined,
      b.admin.token,
      'sec-forged-team-member-remove',
    );
    expect(removeForeignTeamMember.status).toBe(404);
    expect(removeForeignTeamMember.body.error?.code).toBe('NOT_FOUND');

    // Own ACL path + foreign ACL entry id.
    const deleteForeignAcl = await sendEndpoint(
      app,
      { method: 'DELETE', path: '', permission: 'ack.acl.manage', crossTenant: false },
      `${bProject}/acl/${a.aclEntryId}`,
      undefined,
      b.admin.token,
      'sec-forged-acl-delete',
    );
    await expectOutOfScope(deleteForeignAcl, 'sec-forged-acl-delete', 'ack.acl.manage');

    // Own organization/project membership paths + foreign principal ids.
    const patchForeignOrgMember = await sendEndpoint(
      app,
      { method: 'PATCH', path: '', permission: 'ack.membership.manage', crossTenant: false },
      `${bOrg}/members/${a.member.principalId}`,
      { roleKey: 'ORG_MEMBER' },
      b.admin.token,
      'sec-forged-org-member-patch',
    );
    expect(patchForeignOrgMember.status).toBe(404);

    const deleteForeignOrgMember = await sendEndpoint(
      app,
      { method: 'DELETE', path: '', permission: 'ack.membership.manage', crossTenant: false },
      `${bOrg}/members/${a.member.principalId}`,
      undefined,
      b.admin.token,
      'sec-forged-org-member-delete',
    );
    expect(deleteForeignOrgMember.status).toBe(404);

    const deleteForeignProjectMember = await sendEndpoint(
      app,
      { method: 'DELETE', path: '', permission: 'ack.membership.manage', crossTenant: false },
      `${bProject}/members/${a.member.principalId}`,
      undefined,
      b.admin.token,
      'sec-forged-project-member-delete',
    );
    expect(deleteForeignProjectMember.status).toBe(404);

    // Forged project_id in query strings must never widen a listing or an audit filter.
    const forgedQueryProject = await sendEndpoint(
      app,
      { method: 'GET', path: '', permission: null, crossTenant: false },
      `${bProject}?projectId=${a.projectId}`,
      undefined,
      b.admin.token,
      'sec-query-project-read',
    );
    expect(forgedQueryProject.status).toBe(200);
    expect(forgedQueryProject.body.id).toBe(b.projectId);

    const forgedQueryProjects = await sendEndpoint(
      app,
      { method: 'GET', path: '', permission: null, crossTenant: false },
      `${bOrg}/projects?organizationId=${a.organizationId}`,
      undefined,
      b.admin.token,
      'sec-query-project-list',
    );
    expect(forgedQueryProjects.status).toBe(200);
    expect(
      forgedQueryProjects.body.map((p: { organizationId: string }) => p.organizationId),
    ).toEqual([b.organizationId, b.organizationId]);

    const forgedAuditFilter = await sendEndpoint(
      app,
      { method: 'GET', path: '', permission: null, crossTenant: false },
      `${bOrg}/audit-events?projectId=${a.projectId}`,
      undefined,
      b.admin.token,
      'sec-query-audit-filter',
    );
    expect(forgedAuditFilter.status).toBe(404);
    const forgedAuditEvent = await prisma.auditEvent.findFirst({
      where: {
        requestId: 'sec-query-audit-filter',
        action: AUDIT_ACTIONS.AUTHZ_DENIED,
      },
    });
    expect(forgedAuditEvent?.organizationId).toBe(b.organizationId);
    expect(forgedAuditEvent?.metadata).toMatchObject({ reason: 'RESOURCE_OUT_OF_SCOPE' });

    // Unknown identifiers are IDOR-safe 404s.
    for (const path of [
      '/api/v1/projects/00000000-0000-4000-8000-000000000000',
      '/api/v1/organizations/00000000-0000-4000-8000-000000000000',
    ]) {
      const response = await api(app).get(path).set(bearer(b.admin.token));
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('treats foreign principals as not found on organization, project, team and ACL references', async () => {
    const a = tenants.a;
    const b = tenants.b;
    const bOrg = `/api/v1/organizations/${b.organizationId}`;
    const bProject = `/api/v1/projects/${b.projectId}`;
    const bTeam = `${bProject}/teams/${b.teamId}`;

    const cases: {
      label: string;
      requestId: string;
      method: 'POST' | 'PUT';
      path: string;
      body: Record<string, unknown>;
      permission: string;
    }[] = [
      {
        label: 'organization member',
        requestId: 'sec-foreign-org-member',
        method: 'POST',
        path: `${bOrg}/members`,
        body: { principalId: a.member.principalId, roleKey: 'ORG_MEMBER' },
        permission: 'ack.membership.manage',
      },
      {
        label: 'project member',
        requestId: 'sec-foreign-project-member',
        method: 'POST',
        path: `${bProject}/members`,
        body: { principalId: a.member.principalId, roleKey: 'PROJECT_VIEWER' },
        permission: 'ack.membership.manage',
      },
      {
        label: 'team member',
        requestId: 'sec-foreign-team-member',
        method: 'POST',
        path: `${bTeam}/members`,
        body: { principalId: a.member.principalId },
        permission: 'ack.team.manage',
      },
      {
        label: 'ACL grant',
        requestId: 'sec-foreign-acl-grant',
        method: 'PUT',
        path: `${bProject}/acl`,
        body: {
          resourceType: 'team',
          resourceId: b.teamId,
          principalId: a.member.principalId,
          permission: 'ack.team.read',
          effect: 'ALLOW',
        },
        permission: 'ack.acl.manage',
      },
    ];

    for (const testCase of cases) {
      const response = await sendEndpoint(
        app,
        { method: testCase.method, path: '', permission: testCase.permission, crossTenant: false },
        testCase.path,
        testCase.body,
        b.admin.token,
        testCase.requestId,
      );
      expect(response.status, testCase.label).toBe(404);
      expect(response.body.error?.code, testCase.label).toBe('NOT_FOUND');
      const audit = await prisma.auditEvent.findFirst({
        where: { requestId: testCase.requestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect(audit, testCase.label).not.toBeNull();
      expect(audit?.organizationId, testCase.label).toBe(b.organizationId);
      expect(audit?.metadata, testCase.label).toMatchObject({
        reason: 'RESOURCE_OUT_OF_SCOPE',
        permission: testCase.permission,
      });
    }

    // No cross-tenant membership or ACL grant was created in either direction.
    const foreignOrgMembership = await prisma.organizationMembership.findUnique({
      where: {
        organizationId_principalId: {
          organizationId: b.organizationId,
          principalId: a.member.principalId,
        },
      },
    });
    expect(foreignOrgMembership).toBeNull();
    const foreignProjectMembership = await prisma.projectMembership.findUnique({
      where: {
        projectId_principalId: { projectId: b.projectId, principalId: a.member.principalId },
      },
    });
    expect(foreignProjectMembership).toBeNull();
    const foreignAcl = await prisma.resourceAcl.findFirst({
      where: { projectId: b.projectId, principalId: a.member.principalId },
    });
    expect(foreignAcl).toBeNull();

    // A same-tenant principal that is not yet a project member still gets the business 409.
    const sameTenantNonMemberTeam = await sendEndpoint(
      app,
      { method: 'POST', path: '', permission: 'ack.team.manage', crossTenant: false },
      `${bTeam}/members`,
      { principalId: b.outsider.principalId },
      b.admin.token,
      'sec-same-tenant-team-non-member',
    );
    expect(sameTenantNonMemberTeam.status).toBe(409);
    expect(sameTenantNonMemberTeam.body.error?.code).toBe('CONFLICT');

    const sameTenantNonMemberAcl = await sendEndpoint(
      app,
      { method: 'PUT', path: '', permission: 'ack.acl.manage', crossTenant: false },
      `${bProject}/acl`,
      {
        resourceType: 'team',
        resourceId: b.teamId,
        principalId: b.outsider.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      },
      b.admin.token,
      'sec-same-tenant-acl-non-member',
    );
    expect(sameTenantNonMemberAcl.status).toBe(409);
    expect(sameTenantNonMemberAcl.body.error?.code).toBe('CONFLICT');
  });

  it('keeps listings, principal profiles and self-service reads inside the caller tenant', async () => {
    const a = tenants.a;
    const b = tenants.b;
    const tenantAIds = new Set([
      a.organizationId,
      a.projectId,
      a.secondaryProjectId,
      a.teamId,
      a.secondaryTeamId,
      a.admin.principalId,
      a.member.principalId,
      a.viewer.principalId,
      a.outsider.principalId,
      a.agent.principalId,
    ]);

    const adminOrgs = await api(app)
      .get('/api/v1/organizations')
      .set(bearer(b.admin.token))
      .expect(200);
    expect(adminOrgs.body.map((o: { id: string }) => o.id)).toEqual([b.organizationId]);

    const memberOrgs = await api(app)
      .get('/api/v1/organizations')
      .set(bearer(b.member.token))
      .expect(200);
    expect(memberOrgs.body.map((o: { id: string }) => o.id)).toEqual([b.organizationId]);

    const adminProjects = await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/projects`)
      .set(bearer(b.admin.token))
      .expect(200);
    expect(adminProjects.body.map((p: { id: string }) => p.id).sort()).toEqual(
      [b.projectId, b.secondaryProjectId].sort(),
    );
    for (const project of adminProjects.body) {
      expect(project.organizationId).toBe(b.organizationId);
      expect(tenantAIds.has(project.id)).toBe(false);
    }

    const memberProjects = await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/projects`)
      .set(bearer(b.member.token))
      .expect(200);
    expect(memberProjects.body.map((p: { id: string }) => p.id)).toEqual([b.projectId]);

    const members = await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/members`)
      .set(bearer(b.admin.token))
      .expect(200);
    for (const member of members.body) {
      expect(tenantAIds.has(member.principalId)).toBe(false);
      expect(member.organizationId).toBe(b.organizationId);
    }

    const principals = await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/principals`)
      .set(bearer(b.admin.token))
      .expect(200);
    for (const principal of principals.body) {
      expect(tenantAIds.has(principal.id)).toBe(false);
    }

    const audit = await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/audit-events?limit=200`)
      .set(bearer(b.admin.token))
      .expect(200);
    for (const event of audit.body.items) {
      expect(event.organizationId).toBe(b.organizationId);
      if (event.projectId !== null) {
        expect([b.projectId, b.secondaryProjectId]).toContain(event.projectId);
      }
    }

    const me = await api(app).get('/api/v1/principals/me').set(bearer(b.admin.token)).expect(200);
    expect(me.body).toMatchObject({ id: b.admin.principalId, email: 'admin-b@example.test' });

    const sameTenantProfile = await api(app)
      .get(`/api/v1/principals/${b.member.principalId}`)
      .set(bearer(b.admin.token))
      .expect(200);
    expect(sameTenantProfile.body).toMatchObject({
      id: b.member.principalId,
      email: 'member-b@example.test',
    });

    const selfProfile = await api(app)
      .get(`/api/v1/principals/${b.member.principalId}`)
      .set(bearer(b.member.token))
      .expect(200);
    expect(selfProfile.body.id).toBe(b.member.principalId);

    const foreignProfileRequestId = 'sec-foreign-profile-read';
    const foreignProfile = await api(app)
      .get(`/api/v1/principals/${a.member.principalId}`)
      .set('x-request-id', foreignProfileRequestId)
      .set(bearer(b.admin.token))
      .expect(403);
    expect(foreignProfile.body.error.code).toBe('FORBIDDEN');
    expect(JSON.stringify(foreignProfile.body)).not.toContain('member-a@example.test');
    const foreignProfileAudit = await prisma.auditEvent.findFirst({
      where: { requestId: foreignProfileRequestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(foreignProfileAudit?.outcome).toBe('DENIED');

    const outsiderProfile = await api(app)
      .get(`/api/v1/principals/${b.member.principalId}`)
      .set(bearer(b.outsider.token))
      .expect(403);
    expect(outsiderProfile.body.error.code).toBe('FORBIDDEN');

    // The same-tenant outsider is denied by project membership, not by cross-tenant logic.
    const outsiderProject = await api(app)
      .get(`/api/v1/projects/${b.projectId}`)
      .set('x-request-id', 'sec-same-tenant-outsider-project')
      .set(bearer(b.outsider.token))
      .expect(403);
    expect(outsiderProject.body.error.code).toBe('FORBIDDEN');
    const outsiderAudit = await prisma.auditEvent.findFirst({
      where: { requestId: 'sec-same-tenant-outsider-project', action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
    expect(outsiderAudit?.organizationId).toBe(b.organizationId);
    expect(outsiderAudit?.metadata).toMatchObject({ reason: 'PROJECT_MEMBERSHIP_MISSING' });
  });

  it('allows same-tenant positive-control requests so denials are scoped, not blanket failures', async () => {
    const b = tenants.b;

    await api(app)
      .get(`/api/v1/organizations/${b.organizationId}`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app).get(`/api/v1/projects/${b.projectId}`).set(bearer(b.admin.token)).expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/teams`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/teams/${b.teamId}`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/teams/${b.teamId}/members`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/members`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/acl`)
      .set(bearer(b.admin.token))
      .expect(200);
    await api(app)
      .get(`/api/v1/organizations/${b.organizationId}/audit-events`)
      .set(bearer(b.admin.token))
      .expect(200);

    await api(app).get(`/api/v1/projects/${b.projectId}`).set(bearer(b.member.token)).expect(200);
    await api(app)
      .get(`/api/v1/projects/${b.projectId}/teams`)
      .set(bearer(b.member.token))
      .expect(200);

    const memberUpdate = await api(app)
      .patch(`/api/v1/projects/${b.projectId}`)
      .set(bearer(b.member.token))
      .send({ name: 'Member Update' })
      .expect(403);
    expect(memberUpdate.body.error.code).toBe('FORBIDDEN');
    const agentUpdate = await api(app)
      .patch(`/api/v1/organizations/${b.organizationId}`)
      .set(bearer(b.agent.token))
      .send({ name: 'Agent Update' })
      .expect(403);
    expect(agentUpdate.body.error.code).toBe('FORBIDDEN');
  });

  it('leaves tenant state byte-for-byte unchanged after every cross-tenant attempt', async () => {
    expect(await snapshotTenantState()).toBe(stateSnapshot);
  });
});
