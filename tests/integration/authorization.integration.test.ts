import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, AUTHORIZATION_DENY_REASONS } from '@relayforge/ack-core';
import { api, bearer } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M1-03 membership / RBAC / ACL enforcement', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  function deniedEvent(requestId: string) {
    return prisma.auditEvent.findFirst({
      where: { requestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
    });
  }

  it('denies access without project membership and records the stable reason code', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const cases: { path: string; requestId: string; permission: string; reason: string }[] = [
      {
        path: projectPath,
        requestId: 'req-authz-outsider-project',
        permission: 'ack.project.read',
        reason: 'PROJECT_MEMBERSHIP_MISSING',
      },
      {
        path: `${projectPath}/teams`,
        requestId: 'req-authz-outsider-teams',
        permission: 'ack.team.read',
        reason: 'PROJECT_MEMBERSHIP_MISSING',
      },
      {
        path: `${projectPath}/members`,
        requestId: 'req-authz-outsider-members',
        permission: 'ack.membership.read',
        reason: 'PROJECT_MEMBERSHIP_MISSING',
      },
      {
        path: `${projectPath}/acl`,
        requestId: 'req-authz-outsider-acl',
        permission: 'ack.acl.manage',
        reason: 'PROJECT_MEMBERSHIP_MISSING',
      },
    ];
    for (const testCase of cases) {
      const response = await api(app)
        .get(testCase.path)
        .set('x-request-id', testCase.requestId)
        .set(bearer(tenant.outsider.token))
        .expect(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
      const event = await deniedEvent(testCase.requestId);
      expect(event?.outcome).toBe('DENIED');
      expect(event?.organizationId).toBe(tenant.organizationId);
      expect(event?.projectId).toBe(tenant.projectId);
      expect(event?.actorPrincipalId).toBe(tenant.outsider.principalId);
      expect(event?.metadata).toMatchObject({
        permission: testCase.permission,
        reason: testCase.reason,
      });
      expect(AUTHORIZATION_DENY_REASONS).toContain(testCase.reason);
    }

    const patchByOutsider = await api(app)
      .patch(projectPath)
      .set('x-request-id', 'req-authz-outsider-patch')
      .set(bearer(tenant.outsider.token))
      .send({ name: 'Outsider Edit' })
      .expect(403);
    expect(patchByOutsider.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-outsider-patch'))?.metadata).toMatchObject({
      permission: 'ack.project.update',
      reason: 'PROJECT_MEMBERSHIP_MISSING',
    });

    // Organization membership alone is enough for organization reads, not project data.
    await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}`)
      .set(bearer(tenant.outsider.token))
      .expect(200);

    // Organization member without membership in the secondary project is also denied.
    const secondary = await api(app)
      .get(`/api/v1/projects/${tenant.secondaryProjectId}`)
      .set('x-request-id', 'req-authz-secondary-project')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(secondary.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-secondary-project'))?.metadata).toMatchObject({
      reason: 'PROJECT_MEMBERSHIP_MISSING',
    });

    // Unknown project ids are IDOR-safe 404s.
    const unknown = await api(app)
      .get('/api/v1/projects/00000000-0000-4000-8000-000000000000')
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });

  it('enforces role permissions for project, team, membership and audit operations', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;

    await api(app).get(projectPath).set(bearer(tenant.viewer.token)).expect(200);
    const viewerTeams = await api(app)
      .get(`${projectPath}/teams`)
      .set('x-request-id', 'req-authz-viewer-teams')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(viewerTeams.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-viewer-teams'))?.metadata).toMatchObject({
      permission: 'ack.team.read',
      reason: 'ROLE_PERMISSION_MISSING',
    });

    const viewerMembers = await api(app)
      .get(`${projectPath}/members`)
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(viewerMembers.body.error.code).toBe('FORBIDDEN');

    const memberTeams = await api(app)
      .get(`${projectPath}/teams`)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(memberTeams.body.length).toBeGreaterThanOrEqual(1);

    const memberCreateTeam = await api(app)
      .post(`${projectPath}/teams`)
      .set('x-request-id', 'req-authz-member-create-team')
      .set(bearer(tenant.member.token))
      .send({ slug: 'member-team', name: 'Member Team' })
      .expect(403);
    expect(memberCreateTeam.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-member-create-team'))?.metadata).toMatchObject({
      permission: 'ack.team.manage',
      reason: 'ROLE_PERMISSION_MISSING',
    });

    const memberAcl = await api(app)
      .get(`${projectPath}/acl`)
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberAcl.body.error.code).toBe('FORBIDDEN');

    const memberAudit = await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}/audit-events`)
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberAudit.body.error.code).toBe('FORBIDDEN');

    const agentAudit = await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}/audit-events`)
      .set(bearer(tenant.agent.token))
      .expect(403);
    expect(agentAudit.body.error.code).toBe('FORBIDDEN');

    // Admin holds every project-scope permission.
    await api(app).get(`${projectPath}/members`).set(bearer(tenant.admin.token)).expect(200);
    await api(app).get(`${projectPath}/acl`).set(bearer(tenant.admin.token)).expect(200);
    await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}/audit-events`)
      .set(bearer(tenant.admin.token))
      .expect(200);
  });

  it('revokes protected access immediately when project or organization membership is removed', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;

    await api(app).get(projectPath).set(bearer(tenant.member.token)).expect(200);

    const revoked = await api(app)
      .delete(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(revoked.body.status).toBe('REVOKED');
    expect(revoked.body.revokedAt).not.toBeNull();

    const afterRevoke = await api(app)
      .get(projectPath)
      .set('x-request-id', 'req-authz-revoked-project')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(afterRevoke.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-revoked-project'))?.metadata).toMatchObject({
      permission: 'ack.project.read',
      reason: 'PROJECT_MEMBERSHIP_MISSING',
    });
    await api(app).get(`${projectPath}/teams`).set(bearer(tenant.member.token)).expect(403);
    await api(app).get(`${projectPath}/members`).set(bearer(tenant.member.token)).expect(403);

    const members = await api(app)
      .get(`${projectPath}/members`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      members.body.find((m: { principalId: string }) => m.principalId === tenant.member.principalId)
        .status,
    ).toBe('REVOKED');

    const granted = await api(app)
      .post(`${projectPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);
    expect(granted.body.status).toBe('ACTIVE');
    await api(app).get(projectPath).set(bearer(tenant.member.token)).expect(200);

    // Removing the organization membership also blocks project and organization access.
    await api(app)
      .delete(`/api/v1/organizations/${tenant.organizationId}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    const viewerOrg = await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}`)
      .set('x-request-id', 'req-authz-org-membership-revoked')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(viewerOrg.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-org-membership-revoked'))?.metadata).toMatchObject({
      permission: 'ack.org.read',
      reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
    });
    await api(app).get(projectPath).set(bearer(tenant.viewer.token)).expect(403);

    const revokeAudit = await prisma.auditEvent.findFirst({
      where: {
        action: AUDIT_ACTIONS.PROJECT_MEMBERSHIP_REVOKED,
        projectId: tenant.projectId,
        resourceId: tenant.member.principalId,
      },
    });
    expect(revokeAudit?.outcome).toBe('SUCCESS');
  });

  it('applies role changes on the next request without re-authentication', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;

    const demoted = await api(app)
      .patch(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_VIEWER' })
      .expect(200);
    expect(demoted.body.roleKey).toBe('PROJECT_VIEWER');

    await api(app).get(projectPath).set(bearer(tenant.member.token)).expect(200);
    const teamsAfterDemotion = await api(app)
      .get(`${projectPath}/teams`)
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(teamsAfterDemotion.body.error.code).toBe('FORBIDDEN');

    const restored = await api(app)
      .patch(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_MEMBER' })
      .expect(200);
    expect(restored.body.roleKey).toBe('PROJECT_MEMBER');
    await api(app).get(`${projectPath}/teams`).set(bearer(tenant.member.token)).expect(200);

    const promoted = await api(app)
      .patch(`/api/v1/organizations/${tenant.organizationId}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_ADMIN' })
      .expect(200);
    expect(promoted.body.roleKey).toBe('ORG_ADMIN');
    const orgUpdate = await api(app)
      .patch(`/api/v1/organizations/${tenant.organizationId}`)
      .set(bearer(tenant.member.token))
      .send({ name: 'Renamed By Promoted Member' })
      .expect(200);
    expect(orgUpdate.body.name).toBe('Renamed By Promoted Member');

    await api(app)
      .patch(`/api/v1/organizations/${tenant.organizationId}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_MEMBER' })
      .expect(200);
    await api(app)
      .patch(`/api/v1/organizations/${tenant.organizationId}`)
      .set(bearer(tenant.member.token))
      .send({ name: 'Should Fail' })
      .expect(403);
  });

  it('protects the last active organization and project administrator', async () => {
    const orgPath = `/api/v1/organizations/${tenant.organizationId}`;
    const projectPath = `/api/v1/projects/${tenant.projectId}`;

    const demoteOrgAdmin = await api(app)
      .patch(`${orgPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_MEMBER' })
      .expect(409);
    expect(demoteOrgAdmin.body.error.code).toBe('CONFLICT');

    const removeOrgAdmin = await api(app)
      .delete(`${orgPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(409);
    expect(removeOrgAdmin.body.error.code).toBe('CONFLICT');

    const disableLastAdmin = await api(app)
      .post(`/api/v1/principals/${tenant.admin.principalId}/disable`)
      .set(bearer(tenant.admin.token))
      .expect(409);
    expect(disableLastAdmin.body.error.code).toBe('CONFLICT');
    expect(disableLastAdmin.body.error.message).toMatch(/itself/i);

    const demoteProjectAdmin = await api(app)
      .patch(`${projectPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_MEMBER' })
      .expect(409);
    expect(demoteProjectAdmin.body.error.code).toBe('CONFLICT');

    const removeProjectAdmin = await api(app)
      .delete(`${projectPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(409);
    expect(removeProjectAdmin.body.error.code).toBe('CONFLICT');

    const adminOrgMembership = await prisma.organizationMembership.findFirstOrThrow({
      where: { organizationId: tenant.organizationId, principalId: tenant.admin.principalId },
    });
    expect(adminOrgMembership.status).toBe('ACTIVE');
    expect(adminOrgMembership.roleKey).toBe('ORG_ADMIN');

    // Promote the member to PROJECT_ADMIN; the original admin may then leave the project.
    const projectAdmin = await api(app)
      .patch(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_ADMIN' })
      .expect(200);
    expect(projectAdmin.body.roleKey).toBe('PROJECT_ADMIN');
    const removedFromProject = await api(app)
      .delete(`${projectPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(removedFromProject.body.status).toBe('REVOKED');
    const afterProjectLeave = await api(app)
      .get(projectPath)
      .set('x-request-id', 'req-authz-former-project-admin')
      .set(bearer(tenant.admin.token))
      .expect(403);
    expect(afterProjectLeave.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-former-project-admin'))?.metadata).toMatchObject({
      permission: 'ack.project.read',
      reason: 'PROJECT_MEMBERSHIP_MISSING',
    });

    // With a second organization admin, the original admin may leave; access is revoked.
    await api(app)
      .patch(`${orgPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_ADMIN' })
      .expect(200);
    const removedSelf = await api(app)
      .delete(`${orgPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(removedSelf.body.status).toBe('REVOKED');
    const afterLeaving = await api(app)
      .get(orgPath)
      .set('x-request-id', 'req-authz-former-admin')
      .set(bearer(tenant.admin.token))
      .expect(403);
    expect(afterLeaving.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-former-admin'))?.metadata).toMatchObject({
      reason: 'ORGANIZATION_MEMBERSHIP_MISSING',
    });
  });

  it('evaluates resource ACLs as restricted, explicit-allow overrides on top of RBAC', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const teamPath = `${projectPath}/teams/${tenant.teamId}`;
    const aclPath = `${projectPath}/acl`;

    // No team.read ACL entries yet: RBAC allows the member to read the team.
    await api(app).get(teamPath).set(bearer(tenant.member.token)).expect(200);
    await api(app).get(teamPath).set(bearer(tenant.admin.token)).expect(200);

    // DENY for member makes the team restricted for team.read: member and admin are both denied.
    const denyEntry = await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'DENY',
      })
      .expect(200);
    expect(denyEntry.body).toMatchObject({
      projectId: tenant.projectId,
      resourceType: 'team',
      resourceId: tenant.teamId,
      principalId: tenant.member.principalId,
      permissionKey: 'ack.team.read',
      effect: 'DENY',
    });

    const memberDenied = await api(app)
      .get(teamPath)
      .set('x-request-id', 'req-authz-acl-deny-member')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberDenied.body.error.code).toBe('FORBIDDEN');
    const aclEvent = await deniedEvent('req-authz-acl-deny-member');
    expect(aclEvent?.metadata).toMatchObject({
      permission: 'ack.team.read',
      reason: 'ACL_DENIED',
    });
    expect(aclEvent?.resourceType).toBe('team');
    expect(aclEvent?.resourceId).toBe(tenant.teamId);

    const adminDenied = await api(app)
      .get(teamPath)
      .set('x-request-id', 'req-authz-acl-restricted-admin')
      .set(bearer(tenant.admin.token))
      .expect(403);
    expect(adminDenied.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-acl-restricted-admin'))?.metadata).toMatchObject({
      reason: 'ACL_DENIED',
    });

    // Project reads are unaffected by a team-scoped ACL entry.
    await api(app).get(projectPath).set(bearer(tenant.member.token)).expect(200);

    // Upserting the same tuple flips the effect (idempotent, same entry id).
    const allowEntry = await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);
    expect(allowEntry.body.id).toBe(denyEntry.body.id);
    expect(allowEntry.body.effect).toBe('ALLOW');

    await api(app).get(teamPath).set(bearer(tenant.member.token)).expect(200);
    await api(app).get(teamPath).set(bearer(tenant.admin.token)).expect(403);

    // Explicit ALLOW for admin lifts the restriction for admin only.
    const adminAllow = await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.admin.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);
    await api(app).get(teamPath).set(bearer(tenant.admin.token)).expect(200);

    // Listing ACL entries exposes both entries for the team.
    const listed = await api(app)
      .get(`${aclPath}?resourceType=team&resourceId=${tenant.teamId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(listed.body.map((e: { id: string }) => e.id)).toEqual(
      expect.arrayContaining([denyEntry.body.id, adminAllow.body.id]),
    );

    // Removing all team.read entries restores the RBAC default for both principals.
    await api(app)
      .delete(`${aclPath}/${denyEntry.body.id}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    await api(app).get(teamPath).set(bearer(tenant.member.token)).expect(403);
    await api(app).get(teamPath).set(bearer(tenant.admin.token)).expect(200);
    await api(app)
      .delete(`${aclPath}/${adminAllow.body.id}`)
      .set(bearer(tenant.admin.token))
      .expect(204);
    await api(app).get(teamPath).set(bearer(tenant.member.token)).expect(200);
    await api(app).get(teamPath).set(bearer(tenant.admin.token)).expect(200);

    const aclAudit = await prisma.auditEvent.findMany({
      where: { action: AUDIT_ACTIONS.ACL_ENTRY_UPSERTED, projectId: tenant.projectId },
    });
    expect(aclAudit.length).toBeGreaterThanOrEqual(3);
  });

  it('scopes ACL administration to the project and to active members', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const aclPath = `${projectPath}/acl`;

    const memberList = await api(app).get(aclPath).set(bearer(tenant.member.token)).expect(403);
    expect(memberList.body.error.code).toBe('FORBIDDEN');

    const outOfScopeId = 'req-authz-acl-out-of-scope';
    const outOfScope = await api(app)
      .put(aclPath)
      .set('x-request-id', outOfScopeId)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.secondaryTeamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(400);
    expect(outOfScope.body.error.code).toBe('VALIDATION_ERROR');
    const outOfScopeEvent = await deniedEvent(outOfScopeId);
    expect(outOfScopeEvent?.metadata).toMatchObject({ reason: 'RESOURCE_OUT_OF_SCOPE' });

    const notMember = await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.outsider.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(409);
    expect(notMember.body.error.code).toBe('CONFLICT');

    const wrongProjectResource = await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'project',
        resourceId: tenant.secondaryProjectId,
        principalId: tenant.member.principalId,
        permission: 'ack.project.read',
        effect: 'DENY',
      })
      .expect(400);
    expect(wrongProjectResource.body.error.code).toBe('VALIDATION_ERROR');

    // ACL deletion is scoped: an entry from another project is reported as missing.
    const otherProjectAcl = await api(app)
      .put(`/api/v1/projects/${tenant.secondaryProjectId}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'project',
        resourceId: tenant.secondaryProjectId,
        principalId: tenant.admin.principalId,
        permission: 'ack.project.read',
        effect: 'ALLOW',
      })
      .expect(200);
    const crossDeleteId = 'req-authz-acl-cross-delete';
    const crossDelete = await api(app)
      .delete(`${aclPath}/${otherProjectAcl.body.id}`)
      .set('x-request-id', crossDeleteId)
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(crossDelete.body.error.code).toBe('NOT_FOUND');
    expect((await deniedEvent(crossDeleteId))?.metadata).toMatchObject({
      reason: 'RESOURCE_OUT_OF_SCOPE',
    });
  });

  it('prevents agents from exercising human-only governance operations', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const orgPath = `/api/v1/organizations/${tenant.organizationId}`;

    // Promote the agent to PROJECT_ADMIN so only the HUMAN_ONLY boundary is under test.
    const promoted = await api(app)
      .patch(`${projectPath}/members/${tenant.agent.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_ADMIN' })
      .expect(200);
    expect(promoted.body.roleKey).toBe('PROJECT_ADMIN');

    const read = await api(app).get(projectPath).set(bearer(tenant.agent.token)).expect(200);
    expect(read.body.id).toBe(tenant.projectId);

    const humanOnlyCalls: {
      method: 'post' | 'put' | 'delete' | 'patch';
      path: string;
      body?: object;
      permission: string;
    }[] = [
      { method: 'post', path: `${projectPath}/disable`, permission: 'ack.project.disable' },
      {
        method: 'put',
        path: `${projectPath}/acl`,
        body: {
          resourceType: 'project',
          resourceId: tenant.projectId,
          principalId: tenant.agent.principalId,
          permission: 'ack.project.read',
          effect: 'ALLOW',
        },
        permission: 'ack.acl.manage',
      },
      {
        method: 'post',
        path: `${projectPath}/members`,
        body: { principalId: tenant.outsider.principalId, roleKey: 'PROJECT_VIEWER' },
        permission: 'ack.membership.manage',
      },
      {
        method: 'delete',
        path: `${projectPath}/members/${tenant.viewer.principalId}`,
        permission: 'ack.membership.manage',
      },
      {
        method: 'patch',
        path: orgPath,
        body: { name: 'Agent Edit' },
        permission: 'ack.org.update',
      },
      { method: 'post', path: `${orgPath}/disable`, permission: 'ack.org.disable' },
      {
        method: 'post',
        path: `${orgPath}/principals`,
        body: {
          kind: 'HUMAN',
          displayName: 'Agent Made',
          email: 'agent-made@example.test',
          password: 'RelayForge-Test-Pass-2026',
        },
        permission: 'ack.principal.manage',
      },
      {
        method: 'post',
        path: `${orgPath}/projects`,
        body: { slug: 'agent-project', name: 'Agent Project' },
        permission: 'ack.project.create',
      },
      {
        method: 'post',
        path: '/api/v1/organizations',
        body: { slug: 'agent-org', name: 'Agent Org' },
        permission: 'ack.org.create',
      },
    ];

    for (const call of humanOnlyCalls) {
      const requestId = `req-human-only-${call.permission.replace(/\./g, '-')}`;
      const request = api(app)
        [call.method](call.path)
        .set('x-request-id', requestId)
        .set(bearer(tenant.agent.token));
      const response = await (call.body ? request.send(call.body) : request);
      expect(response.status, `${call.method} ${call.path}`).toBe(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
      const event = await deniedEvent(requestId);
      expect(event?.metadata, `${call.method} ${call.path}`).toMatchObject({
        permission: call.permission,
        reason: 'HUMAN_REQUIRED',
      });
      expect(event?.actorKind).toBe('AGENT');
    }

    // Non-human-only project operations remain available to an agent project admin.
    const team = await api(app)
      .post(`${projectPath}/teams`)
      .set(bearer(tenant.agent.token))
      .send({ slug: 'agent-team', name: 'Agent Team' })
      .expect(201);
    expect(team.body.projectId).toBe(tenant.projectId);

    const orgUpdate = await api(app)
      .patch(orgPath)
      .set(bearer(tenant.agent.token))
      .send({ name: 'Should Not Apply' })
      .expect(403);
    expect(orgUpdate.body.error.code).toBe('FORBIDDEN');
  });

  it('exposes organization audit events to admins with filtering and scope validation', async () => {
    const orgPath = `/api/v1/organizations/${tenant.organizationId}`;

    await api(app)
      .patch(orgPath)
      .set(bearer(tenant.admin.token))
      .send({ name: 'Audited Org' })
      .expect(200);
    await api(app)
      .post(`${orgPath}/projects`)
      .set(bearer(tenant.admin.token))
      .send({ slug: 'audited-project', name: 'Audited Project' })
      .expect(201);
    const team = await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/teams`)
      .set(bearer(tenant.admin.token))
      .send({ slug: 'audited-team', name: 'Audited Team' })
      .expect(201);
    await api(app)
      .post(`/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    await api(app)
      .delete(
        `/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members/${tenant.member.principalId}`,
      )
      .set(bearer(tenant.admin.token))
      .expect(204);

    const all = await api(app)
      .get(`${orgPath}/audit-events?limit=200`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(all.body.limit).toBe(200);
    expect(all.body.offset).toBe(0);
    const actions = all.body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        AUDIT_ACTIONS.ORGANIZATION_CREATED,
        AUDIT_ACTIONS.ORGANIZATION_UPDATED,
        AUDIT_ACTIONS.PROJECT_CREATED,
        AUDIT_ACTIONS.TEAM_CREATED,
        AUDIT_ACTIONS.TEAM_MEMBER_ADDED,
        AUDIT_ACTIONS.TEAM_MEMBER_REMOVED,
        AUDIT_ACTIONS.ACL_ENTRY_UPSERTED,
      ]),
    );
    for (const event of all.body.items) {
      expect(JSON.stringify(event)).not.toContain('RelayForge-Test-Pass-2026');
    }
    const teamCreated = all.body.items.find(
      (e: { action: string; resourceId: string }) =>
        e.action === AUDIT_ACTIONS.TEAM_CREATED && e.resourceId === team.body.id,
    );
    expect(teamCreated.projectId).toBe(tenant.projectId);

    const filtered = await api(app)
      .get(
        `${orgPath}/audit-events?action=${AUDIT_ACTIONS.TEAM_MEMBER_ADDED}&outcome=SUCCESS&projectId=${tenant.projectId}&limit=10`,
      )
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(filtered.body.limit).toBe(10);
    expect(filtered.body.items.length).toBeGreaterThanOrEqual(1);
    for (const event of filtered.body.items) {
      expect(event.action).toBe(AUDIT_ACTIONS.TEAM_MEMBER_ADDED);
      expect(event.outcome).toBe('SUCCESS');
      expect(event.projectId).toBe(tenant.projectId);
    }

    // Audit events can be narrowed to one resource for a detail timeline.
    const byResource = await api(app)
      .get(
        `${orgPath}/audit-events?projectId=${tenant.projectId}&resourceType=team&resourceId=${tenant.teamId}&limit=50`,
      )
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(byResource.body.items.length).toBeGreaterThanOrEqual(1);
    for (const event of byResource.body.items) {
      expect(event.resourceType).toBe('team');
      expect(event.resourceId).toBe(tenant.teamId);
      expect(event.projectId).toBe(tenant.projectId);
    }

    // A project from another organization cannot be used as an audit filter.
    const otherOrg = await api(app)
      .post('/api/v1/organizations')
      .set(bearer(tenant.admin.token))
      .send({ slug: 'audit-other-org', name: 'Other Org' })
      .expect(201);
    const otherProject = await api(app)
      .post(`/api/v1/organizations/${otherOrg.body.id}/projects`)
      .set(bearer(tenant.admin.token))
      .send({ slug: 'other-project', name: 'Other Project' })
      .expect(201);
    const crossFilterId = 'req-authz-audit-cross-project';
    const crossFilter = await api(app)
      .get(`${orgPath}/audit-events?projectId=${otherProject.body.id}`)
      .set('x-request-id', crossFilterId)
      .set(bearer(tenant.admin.token))
      .expect(404);
    expect(crossFilter.body.error.code).toBe('NOT_FOUND');
    expect((await deniedEvent(crossFilterId))?.metadata).toMatchObject({
      reason: 'RESOURCE_OUT_OF_SCOPE',
    });

    const invalidQuery = await api(app)
      .get(`${orgPath}/audit-events?limit=999`)
      .set(bearer(tenant.admin.token))
      .expect(400);
    expect(invalidQuery.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('applies team-level ACLs consistently to listings, reads and management operations', async () => {
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const teamsPath = `${projectPath}/teams`;
    const teamPath = `${teamsPath}/${tenant.teamId}`;
    const aclPath = `${projectPath}/acl`;

    // Any entry for ack.team.read restricts the team: without an explicit ALLOW
    // nobody sees it in listings, reads or member listings — including admins.
    await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'DENY',
      })
      .expect(200);

    const memberList = await api(app).get(teamsPath).set(bearer(tenant.member.token)).expect(200);
    expect(memberList.body.map((team: { id: string }) => team.id)).not.toContain(tenant.teamId);
    const adminList = await api(app).get(teamsPath).set(bearer(tenant.admin.token)).expect(200);
    expect(adminList.body.map((team: { id: string }) => team.id)).not.toContain(tenant.teamId);

    const memberTeamMembers = await api(app)
      .get(`${teamPath}/members`)
      .set('x-request-id', 'req-authz-team-acl-members')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberTeamMembers.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-team-acl-members'))?.metadata).toMatchObject({
      permission: 'ack.team.read',
      reason: 'ACL_DENIED',
    });

    // Explicit ALLOW restores visibility for that principal only.
    await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.admin.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);
    const adminVisible = await api(app).get(teamsPath).set(bearer(tenant.admin.token)).expect(200);
    expect(adminVisible.body.map((team: { id: string }) => team.id)).toContain(tenant.teamId);
    const memberStillHidden = await api(app)
      .get(teamsPath)
      .set(bearer(tenant.member.token))
      .expect(200);
    expect(memberStillHidden.body.map((team: { id: string }) => team.id)).not.toContain(
      tenant.teamId,
    );

    // Management is gated by the same team ACL: DENY beats the fixture ALLOW.
    await api(app)
      .put(aclPath)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.admin.principalId,
        permission: 'ack.team.manage',
        effect: 'DENY',
      })
      .expect(200);

    const deniedCalls: {
      method: 'patch' | 'post' | 'delete';
      path: string;
      body?: Record<string, unknown>;
      requestId: string;
    }[] = [
      {
        method: 'patch',
        path: teamPath,
        body: { name: 'ACL Blocked' },
        requestId: 'req-authz-team-acl-update',
      },
      {
        method: 'post',
        path: `${teamPath}/disable`,
        requestId: 'req-authz-team-acl-disable',
      },
      {
        method: 'post',
        path: `${teamPath}/members`,
        body: { principalId: tenant.member.principalId },
        requestId: 'req-authz-team-acl-add-member',
      },
      {
        method: 'delete',
        path: `${teamPath}/members/${tenant.member.principalId}`,
        requestId: 'req-authz-team-acl-remove-member',
      },
    ];
    for (const call of deniedCalls) {
      const request = api(app)
        [call.method](call.path)
        .set('x-request-id', call.requestId)
        .set(bearer(tenant.admin.token));
      const response = await (call.body ? request.send(call.body) : request);
      expect(response.status, call.requestId).toBe(403);
      expect(response.body.error.code).toBe('FORBIDDEN');
      expect((await deniedEvent(call.requestId))?.metadata, call.requestId).toMatchObject({
        permission: 'ack.team.manage',
        reason: 'ACL_DENIED',
      });
    }

    const team = await prisma.team.findUniqueOrThrow({ where: { id: tenant.teamId } });
    expect(team.status).toBe('ACTIVE');
    expect(team.name).toBe('Core Team');
    expect(
      await prisma.teamMembership.count({
        where: { teamId: tenant.teamId, principalId: tenant.member.principalId },
      }),
    ).toBe(0);
  });

  it('does not let disabled principals satisfy last-admin protection and revokes their grants', async () => {
    const orgPath = `/api/v1/organizations/${tenant.organizationId}`;
    const projectPath = `/api/v1/projects/${tenant.projectId}`;

    // Give the member admin roles plus a team seat and a team ACL grant.
    await api(app)
      .post(`${projectPath}/teams/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId })
      .expect(201);
    await api(app)
      .put(`${projectPath}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);
    await api(app)
      .patch(`${orgPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_ADMIN' })
      .expect(200);
    await api(app)
      .patch(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_ADMIN' })
      .expect(200);

    const disabled = await api(app)
      .post(`/api/v1/principals/${tenant.member.principalId}/disable`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(disabled.body.status).toBe('DISABLED');

    // Memberships, team seats and ACL grants were revoked with the identity.
    const orgMembership = await prisma.organizationMembership.findUniqueOrThrow({
      where: {
        organizationId_principalId: {
          organizationId: tenant.organizationId,
          principalId: tenant.member.principalId,
        },
      },
    });
    expect(orgMembership.status).toBe('REVOKED');
    const projectMembership = await prisma.projectMembership.findUniqueOrThrow({
      where: {
        projectId_principalId: {
          projectId: tenant.projectId,
          principalId: tenant.member.principalId,
        },
      },
    });
    expect(projectMembership.status).toBe('REVOKED');
    expect(
      await prisma.teamMembership.count({ where: { principalId: tenant.member.principalId } }),
    ).toBe(0);
    expect(
      await prisma.resourceAcl.count({ where: { principalId: tenant.member.principalId } }),
    ).toBe(0);

    const principals = await api(app)
      .get(`${orgPath}/principals`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(principals.body.map((p: { id: string }) => p.id)).not.toContain(
      tenant.member.principalId,
    );

    // The disabled admin no longer counts, so the active admin is the last one.
    const demoteOrg = await api(app)
      .patch(`${orgPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'ORG_MEMBER' })
      .expect(409);
    expect(demoteOrg.body.error.code).toBe('CONFLICT');
    const demoteProject = await api(app)
      .patch(`${projectPath}/members/${tenant.admin.principalId}`)
      .set(bearer(tenant.admin.token))
      .send({ roleKey: 'PROJECT_MEMBER' })
      .expect(409);
    expect(demoteProject.body.error.code).toBe('CONFLICT');
  });

  it('cascades membership removal to team seats and ACL grants without restoring them on re-join', async () => {
    const orgPath = `/api/v1/organizations/${tenant.organizationId}`;
    const projectPath = `/api/v1/projects/${tenant.projectId}`;
    const teamsPath = `${projectPath}/teams`;

    // Viewer: project member with a team seat and an explicit ACL grant.
    await api(app)
      .post(`${teamsPath}/${tenant.teamId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId })
      .expect(201);
    await api(app)
      .put(`${projectPath}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.viewer.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);

    const removed = await api(app)
      .delete(`${orgPath}/members/${tenant.viewer.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(removed.body.status).toBe('REVOKED');

    const projectMembership = await prisma.projectMembership.findUniqueOrThrow({
      where: {
        projectId_principalId: {
          projectId: tenant.projectId,
          principalId: tenant.viewer.principalId,
        },
      },
    });
    expect(projectMembership.status).toBe('REVOKED');
    expect(
      await prisma.teamMembership.count({ where: { principalId: tenant.viewer.principalId } }),
    ).toBe(0);
    expect(
      await prisma.resourceAcl.count({
        where: { projectId: tenant.projectId, principalId: tenant.viewer.principalId },
      }),
    ).toBe(0);
    const revokeEvent = await prisma.auditEvent.findFirst({
      where: {
        action: AUDIT_ACTIONS.ORGANIZATION_MEMBERSHIP_REVOKED,
        organizationId: tenant.organizationId,
        resourceId: tenant.viewer.principalId,
      },
    });
    expect(revokeEvent?.metadata).toMatchObject({ revokedProjectMemberships: 1 });

    // Re-joining the organization must not silently restore project access.
    await api(app)
      .post(`${orgPath}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.viewer.principalId, roleKey: 'ORG_MEMBER' })
      .expect(201);
    const projectAfterRejoin = await api(app)
      .get(projectPath)
      .set('x-request-id', 'req-authz-rejoin-project')
      .set(bearer(tenant.viewer.token))
      .expect(403);
    expect(projectAfterRejoin.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-rejoin-project'))?.metadata).toMatchObject({
      reason: 'PROJECT_MEMBERSHIP_MISSING',
    });

    // Project-level removal also clears ACL grants for that principal.
    await api(app)
      .put(`${projectPath}/acl`)
      .set(bearer(tenant.admin.token))
      .send({
        resourceType: 'team',
        resourceId: tenant.teamId,
        principalId: tenant.member.principalId,
        permission: 'ack.team.read',
        effect: 'ALLOW',
      })
      .expect(200);
    expect(
      await prisma.resourceAcl.count({
        where: { projectId: tenant.projectId, principalId: tenant.member.principalId },
      }),
    ).toBe(1);
    await api(app)
      .delete(`${projectPath}/members/${tenant.member.principalId}`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(
      await prisma.resourceAcl.count({
        where: { projectId: tenant.projectId, principalId: tenant.member.principalId },
      }),
    ).toBe(0);
  });

  it('returns precise denial reasons on principal management endpoints', async () => {
    const memberRotate = await api(app)
      .post(`/api/v1/principals/${tenant.agent.principalId}/credential-rotations`)
      .set('x-request-id', 'req-authz-member-rotate-agent')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberRotate.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-member-rotate-agent'))?.metadata).toMatchObject({
      permission: 'ack.principal.manage',
      reason: 'ROLE_PERMISSION_MISSING',
    });

    const agentRotate = await api(app)
      .post(`/api/v1/principals/${tenant.agent.principalId}/credential-rotations`)
      .set('x-request-id', 'req-authz-agent-rotate-agent')
      .set(bearer(tenant.agent.token))
      .expect(403);
    expect(agentRotate.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-agent-rotate-agent'))?.metadata).toMatchObject({
      permission: 'ack.principal.manage',
      reason: 'HUMAN_REQUIRED',
    });

    const memberDisable = await api(app)
      .post(`/api/v1/principals/${tenant.agent.principalId}/disable`)
      .set('x-request-id', 'req-authz-member-disable-agent')
      .set(bearer(tenant.member.token))
      .expect(403);
    expect(memberDisable.body.error.code).toBe('FORBIDDEN');
    expect((await deniedEvent('req-authz-member-disable-agent'))?.metadata).toMatchObject({
      permission: 'ack.principal.manage',
      reason: 'ROLE_PERMISSION_MISSING',
    });
  });
});
