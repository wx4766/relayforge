import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@relayforge/ack-core';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

describe.skipIf(!testDatabaseUrl)('M1-02 organization / project / team scoping', () => {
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

  describe('organizations', () => {
    it('creates an organization with the caller as ORG_ADMIN and enforces slug uniqueness', async () => {
      const created = await api(app)
        .post('/api/v1/organizations')
        .set(bearer(tenant.admin.token))
        .send({ slug: 'acme-labs', name: 'Acme Labs' })
        .expect(201);
      expect(created.body).toMatchObject({
        slug: 'acme-labs',
        name: 'Acme Labs',
        status: 'ACTIVE',
      });
      expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/);

      const members = await api(app)
        .get(`/api/v1/organizations/${created.body.id}/members`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(members.body).toHaveLength(1);
      expect(members.body[0]).toMatchObject({
        principalId: tenant.admin.principalId,
        roleKey: 'ORG_ADMIN',
        status: 'ACTIVE',
      });

      const duplicate = await api(app)
        .post('/api/v1/organizations')
        .set(bearer(tenant.admin.token))
        .send({ slug: 'acme-labs', name: 'Another' })
        .expect(409);
      expect(duplicate.body.error.code).toBe('CONFLICT');

      const malformed = await api(app)
        .post('/api/v1/organizations')
        .set(bearer(tenant.admin.token))
        .send({ slug: 'Not A Slug!', name: 'Bad' })
        .expect(400);
      expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(malformed.body.error.details.issues)).toBe(true);

      const audit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.ORGANIZATION_CREATED, organizationId: created.body.id },
      });
      expect(audit?.actorPrincipalId).toBe(tenant.admin.principalId);
      expect(audit?.outcome).toBe('SUCCESS');
    });

    it('lets org admins read and update the organization and audits governance changes', async () => {
      const orgPath = `/api/v1/organizations/${tenant.organizationId}`;

      const readByMember = await api(app).get(orgPath).set(bearer(tenant.member.token)).expect(200);
      expect(readByMember.body.id).toBe(tenant.organizationId);

      const updated = await api(app)
        .patch(orgPath)
        .set(bearer(tenant.admin.token))
        .send({ name: 'Organization A Renamed' })
        .expect(200);
      expect(updated.body.name).toBe('Organization A Renamed');

      const requestId = 'req-org-update-denied-0001';
      const denied = await api(app)
        .patch(orgPath)
        .set('x-request-id', requestId)
        .set(bearer(tenant.member.token))
        .send({ name: 'Not Allowed' })
        .expect(403);
      expect(denied.body.error.code).toBe('FORBIDDEN');
      const event = await deniedEvent(requestId);
      expect(event?.metadata).toMatchObject({
        permission: 'ack.org.update',
        reason: 'ROLE_PERMISSION_MISSING',
      });

      const agentDenied = await api(app)
        .patch(orgPath)
        .set(bearer(tenant.agent.token))
        .send({ name: 'Agent Edit' })
        .expect(403);
      expect(agentDenied.body.error.code).toBe('FORBIDDEN');

      const audit = await prisma.auditEvent.findFirst({
        where: {
          action: AUDIT_ACTIONS.ORGANIZATION_UPDATED,
          organizationId: tenant.organizationId,
        },
      });
      expect(audit?.actorPrincipalId).toBe(tenant.admin.principalId);
    });

    it('hides disabled organizations from listings and blocks further scoped access', async () => {
      const orgPath = `/api/v1/organizations/${tenant.organizationId}`;

      const disabledByMember = await api(app)
        .post(`${orgPath}/disable`)
        .set(bearer(tenant.member.token))
        .expect(403);
      expect(disabledByMember.body.error.code).toBe('FORBIDDEN');

      const disabled = await api(app)
        .post(`${orgPath}/disable`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(disabled.body.status).toBe('DISABLED');
      expect(disabled.body.disabledAt).not.toBeNull();

      const requestId = 'req-org-disabled-access-0001';
      const afterDisable = await api(app)
        .get(orgPath)
        .set('x-request-id', requestId)
        .set(bearer(tenant.admin.token))
        .expect(403);
      expect(afterDisable.body.error.code).toBe('FORBIDDEN');
      const event = await deniedEvent(requestId);
      expect(event?.metadata).toMatchObject({
        permission: 'ack.org.read',
        reason: 'ORGANIZATION_DISABLED',
      });

      const listed = await api(app)
        .get('/api/v1/organizations')
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(listed.body.map((org: { id: string }) => org.id)).not.toContain(tenant.organizationId);

      const audit = await prisma.auditEvent.findFirst({
        where: {
          action: AUDIT_ACTIONS.ORGANIZATION_DISABLED,
          organizationId: tenant.organizationId,
        },
      });
      expect(audit?.outcome).toBe('SUCCESS');
    });
  });

  describe('projects', () => {
    it('creates a project with the caller as PROJECT_ADMIN and scopes listings to memberships', async () => {
      const created = await api(app)
        .post(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.admin.token))
        .send({ slug: 'alpha', name: 'Alpha', description: 'First project' })
        .expect(201);
      expect(created.body).toMatchObject({
        organizationId: tenant.organizationId,
        slug: 'alpha',
        name: 'Alpha',
        description: 'First project',
        status: 'ACTIVE',
      });

      const members = await api(app)
        .get(`/api/v1/projects/${created.body.id}/members`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(members.body).toHaveLength(1);
      expect(members.body[0]).toMatchObject({
        principalId: tenant.admin.principalId,
        roleKey: 'PROJECT_ADMIN',
        status: 'ACTIVE',
      });

      const duplicate = await api(app)
        .post(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.admin.token))
        .send({ slug: 'alpha', name: 'Duplicate' })
        .expect(409);
      expect(duplicate.body.error.code).toBe('CONFLICT');

      const byMember = await api(app)
        .post(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.member.token))
        .send({ slug: 'member-project', name: 'Member Project' })
        .expect(403);
      expect(byMember.body.error.code).toBe('FORBIDDEN');

      const adminList = await api(app)
        .get(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(adminList.body).toHaveLength(3);

      const memberList = await api(app)
        .get(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.member.token))
        .expect(200);
      expect(memberList.body.map((p: { id: string }) => p.id)).toEqual([tenant.projectId]);

      const viewerList = await api(app)
        .get(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.viewer.token))
        .expect(200);
      expect(viewerList.body.map((p: { id: string }) => p.id)).toEqual([tenant.projectId]);

      const outsiderList = await api(app)
        .get(`/api/v1/organizations/${tenant.organizationId}/projects`)
        .set(bearer(tenant.outsider.token))
        .expect(200);
      expect(outsiderList.body).toEqual([]);

      const audit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.PROJECT_CREATED, projectId: created.body.id },
      });
      expect(audit?.organizationId).toBe(tenant.organizationId);
    });

    it('updates, disables and isolates projects from non-members and insufficient roles', async () => {
      const projectPath = `/api/v1/projects/${tenant.projectId}`;

      const readByMember = await api(app)
        .get(projectPath)
        .set(bearer(tenant.member.token))
        .expect(200);
      expect(readByMember.body.id).toBe(tenant.projectId);

      const requestId = 'req-project-outsider-0001';
      const byOutsider = await api(app)
        .get(projectPath)
        .set('x-request-id', requestId)
        .set(bearer(tenant.outsider.token))
        .expect(403);
      expect(byOutsider.body.error.code).toBe('FORBIDDEN');
      expect((await deniedEvent(requestId))?.metadata).toMatchObject({
        permission: 'ack.project.read',
        reason: 'PROJECT_MEMBERSHIP_MISSING',
      });

      const updated = await api(app)
        .patch(projectPath)
        .set(bearer(tenant.admin.token))
        .send({ name: 'Renamed Project', description: 'Updated' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'Renamed Project', description: 'Updated' });

      const viewerUpdate = await api(app)
        .patch(projectPath)
        .set(bearer(tenant.viewer.token))
        .send({ name: 'Viewer Update' })
        .expect(403);
      expect(viewerUpdate.body.error.code).toBe('FORBIDDEN');

      const agentDisable = await api(app)
        .post(`${projectPath}/disable`)
        .set(bearer(tenant.agent.token))
        .expect(403);
      expect(agentDisable.body.error.code).toBe('FORBIDDEN');

      const disabled = await api(app)
        .post(`${projectPath}/disable`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(disabled.body.status).toBe('DISABLED');
      expect(disabled.body.disabledAt).not.toBeNull();

      const disabledRequestId = 'req-project-disabled-access-0001';
      const afterDisable = await api(app)
        .get(projectPath)
        .set('x-request-id', disabledRequestId)
        .set(bearer(tenant.member.token))
        .expect(403);
      expect(afterDisable.body.error.code).toBe('FORBIDDEN');
      expect((await deniedEvent(disabledRequestId))?.metadata).toMatchObject({
        permission: 'ack.project.read',
        reason: 'PROJECT_DISABLED',
      });

      const audit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.PROJECT_DISABLED, projectId: tenant.projectId },
      });
      expect(audit?.outcome).toBe('SUCCESS');
    });
  });

  describe('teams', () => {
    it('creates, lists, updates and disables teams within a single project scope', async () => {
      const teamsPath = `/api/v1/projects/${tenant.projectId}/teams`;

      const created = await api(app)
        .post(teamsPath)
        .set(bearer(tenant.admin.token))
        .send({ slug: 'platform', name: 'Platform', description: 'Core platform' })
        .expect(201);
      expect(created.body).toMatchObject({
        projectId: tenant.projectId,
        slug: 'platform',
        name: 'Platform',
        status: 'ACTIVE',
      });

      const duplicate = await api(app)
        .post(teamsPath)
        .set(bearer(tenant.admin.token))
        .send({ slug: 'platform', name: 'Duplicate' })
        .expect(409);
      expect(duplicate.body.error.code).toBe('CONFLICT');

      const byMember = await api(app)
        .post(teamsPath)
        .set(bearer(tenant.member.token))
        .send({ slug: 'member-team', name: 'Member Team' })
        .expect(403);
      expect(byMember.body.error.code).toBe('FORBIDDEN');

      const byViewer = await api(app).get(teamsPath).set(bearer(tenant.viewer.token)).expect(403);
      expect(byViewer.body.error.code).toBe('FORBIDDEN');

      const byOutsider = await api(app)
        .get(teamsPath)
        .set(bearer(tenant.outsider.token))
        .expect(403);
      expect(byOutsider.body.error.code).toBe('FORBIDDEN');

      const byMemberList = await api(app)
        .get(teamsPath)
        .set(bearer(tenant.member.token))
        .expect(200);
      expect(byMemberList.body.map((t: { id: string }) => t.id)).toEqual(
        expect.arrayContaining([tenant.teamId, created.body.id]),
      );

      const getByMember = await api(app)
        .get(`${teamsPath}/${created.body.id}`)
        .set(bearer(tenant.member.token))
        .expect(200);
      expect(getByMember.body.id).toBe(created.body.id);

      const outOfProjectRequestId = 'req-team-out-of-project-0001';
      const outOfProject = await api(app)
        .get(`${teamsPath}/${tenant.secondaryTeamId}`)
        .set('x-request-id', outOfProjectRequestId)
        .set(bearer(tenant.admin.token))
        .expect(404);
      expect(outOfProject.body.error.code).toBe('NOT_FOUND');
      const outOfProjectEvent = await prisma.auditEvent.findFirst({
        where: { requestId: outOfProjectRequestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect(outOfProjectEvent?.metadata).toMatchObject({ reason: 'RESOURCE_OUT_OF_SCOPE' });

      const updated = await api(app)
        .patch(`${teamsPath}/${created.body.id}`)
        .set(bearer(tenant.admin.token))
        .send({ name: 'Platform Team', description: 'Renamed' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'Platform Team', description: 'Renamed' });

      const memberUpdate = await api(app)
        .patch(`${teamsPath}/${created.body.id}`)
        .set(bearer(tenant.member.token))
        .send({ name: 'Member Edit' })
        .expect(403);
      expect(memberUpdate.body.error.code).toBe('FORBIDDEN');

      const adminCoreUpdate = await api(app)
        .patch(`${teamsPath}/${tenant.teamId}`)
        .set(bearer(tenant.admin.token))
        .send({ description: 'ACL-allowed edit' })
        .expect(200);
      expect(adminCoreUpdate.body.description).toBe('ACL-allowed edit');

      const disabled = await api(app)
        .post(`${teamsPath}/${created.body.id}/disable`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(disabled.body.status).toBe('DISABLED');
      expect(disabled.body.disabledAt).not.toBeNull();

      const addToDisabled = await api(app)
        .post(`${teamsPath}/${created.body.id}/members`)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.member.principalId })
        .expect(409);
      expect(addToDisabled.body.error.code).toBe('CONFLICT');

      const audit = await prisma.auditEvent.findFirst({
        where: { action: AUDIT_ACTIONS.TEAM_DISABLED, resourceId: created.body.id },
      });
      expect(audit?.projectId).toBe(tenant.projectId);
    });

    it('manages team membership, rejects non-project principals and keeps rows project-bound', async () => {
      const membersPath = `/api/v1/projects/${tenant.projectId}/teams/${tenant.teamId}/members`;

      const added = await api(app)
        .post(membersPath)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.member.principalId })
        .expect(201);
      expect(added.body).toMatchObject({
        teamId: tenant.teamId,
        projectId: tenant.projectId,
        principalId: tenant.member.principalId,
      });
      expect(added.body.principal.email).toBe(tenant.member.email);

      const duplicate = await api(app)
        .post(membersPath)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.member.principalId })
        .expect(409);
      expect(duplicate.body.error.code).toBe('CONFLICT');

      const notProjectMember = await api(app)
        .post(membersPath)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.outsider.principalId })
        .expect(409);
      expect(notProjectMember.body.error.code).toBe('CONFLICT');

      const listedByMember = await api(app)
        .get(membersPath)
        .set(bearer(tenant.member.token))
        .expect(200);
      expect(listedByMember.body.map((m: { principalId: string }) => m.principalId)).toEqual([
        tenant.member.principalId,
      ]);

      const crossProjectPath = `/api/v1/projects/${tenant.projectId}/teams/${tenant.secondaryTeamId}/members`;
      const crossProjectRequestId = 'req-team-members-cross-project-0001';
      await api(app)
        .post(crossProjectPath)
        .set('x-request-id', crossProjectRequestId)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.member.principalId })
        .expect(404);
      const crossEvent = await prisma.auditEvent.findFirst({
        where: { requestId: crossProjectRequestId, action: AUDIT_ACTIONS.AUTHZ_DENIED },
      });
      expect(crossEvent?.metadata).toMatchObject({
        reason: 'RESOURCE_OUT_OF_SCOPE',
        permission: 'ack.team.manage',
      });

      await api(app)
        .delete(`${membersPath}/${tenant.member.principalId}`)
        .set(bearer(tenant.admin.token))
        .expect(204);
      const afterRemoval = await api(app)
        .get(membersPath)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(afterRemoval.body).toEqual([]);

      await api(app)
        .delete(`${membersPath}/${tenant.member.principalId}`)
        .set(bearer(tenant.admin.token))
        .expect(404);

      // Re-add, then remove the project membership: team membership must cascade.
      await api(app)
        .post(membersPath)
        .set(bearer(tenant.admin.token))
        .send({ principalId: tenant.member.principalId })
        .expect(201);
      const removedFromProject = await api(app)
        .delete(`/api/v1/projects/${tenant.projectId}/members/${tenant.member.principalId}`)
        .set(bearer(tenant.admin.token))
        .expect(200);
      expect(removedFromProject.body.status).toBe('REVOKED');
      const remainingTeamRows = await prisma.teamMembership.count({
        where: { teamId: tenant.teamId, principalId: tenant.member.principalId },
      });
      expect(remainingTeamRows).toBe(0);

      const teamRow = await prisma.team.findUniqueOrThrow({ where: { id: tenant.teamId } });
      expect(teamRow.projectId).toBe(tenant.projectId);
    });
  });

  it('binds every project-scoped record to an explicit project_id', async () => {
    const teams = await prisma.team.findMany();
    expect(teams.length).toBeGreaterThanOrEqual(2);
    for (const team of teams) {
      expect([tenant.projectId, tenant.secondaryProjectId]).toContain(team.projectId);
    }

    const teamMembership = await prisma.teamMembership.create({
      data: {
        teamId: tenant.teamId,
        projectId: tenant.projectId,
        principalId: tenant.member.principalId,
      },
    });
    expect(teamMembership.projectId).toBe(tenant.projectId);

    const projectMemberships = await prisma.projectMembership.findMany();
    for (const membership of projectMemberships) {
      expect([tenant.projectId, tenant.secondaryProjectId]).toContain(membership.projectId);
    }

    const projectAuditActions = [
      AUDIT_ACTIONS.PROJECT_CREATED,
      AUDIT_ACTIONS.PROJECT_MEMBERSHIP_GRANTED,
      AUDIT_ACTIONS.TEAM_CREATED,
      AUDIT_ACTIONS.ACL_ENTRY_UPSERTED,
    ];
    const projectEvents = await prisma.auditEvent.findMany({
      where: { action: { in: projectAuditActions } },
    });
    expect(projectEvents.length).toBeGreaterThanOrEqual(4);
    for (const event of projectEvents) {
      expect(event.projectId).not.toBeNull();
      expect([tenant.projectId, tenant.secondaryProjectId]).toContain(event.projectId);
    }

    const aclEntries = await prisma.resourceAcl.findMany();
    for (const entry of aclEntries) {
      expect(entry.projectId).toBe(tenant.projectId);
    }
  });

  it('creates principals scoped to the organization and hides disabled principals from active listings', async () => {
    const newEmail = 'new-person@example.test';
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'HUMAN', displayName: 'New Person', email: newEmail, password: TEST_PASSWORD })
      .expect(201);
    expect(created.body.principal).toMatchObject({
      kind: 'HUMAN',
      displayName: 'New Person',
      email: newEmail,
      status: 'ACTIVE',
    });
    expect(created.body.credential).toBeUndefined();
    expect(JSON.stringify(created.body)).not.toContain(TEST_PASSWORD);

    const listed = await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .expect(200);
    expect(listed.body.map((p: { email: string | null }) => p.email)).toContain(newEmail);

    const agentList = await api(app)
      .get(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.agent.token))
      .expect(403);
    expect(agentList.body.error.code).toBe('FORBIDDEN');

    const createdByMember = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.member.token))
      .send({
        kind: 'HUMAN',
        displayName: 'Blocked',
        email: 'blocked@example.test',
        password: TEST_PASSWORD,
      })
      .expect(403);
    expect(createdByMember.body.error.code).toBe('FORBIDDEN');

    const duplicateEmail = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'HUMAN',
        displayName: 'Duplicate',
        email: newEmail,
        password: TEST_PASSWORD,
      })
      .expect(409);
    expect(duplicateEmail.body.error.code).toBe('CONFLICT');

    const login = await loginHuman(app, newEmail);
    const orgs = await api(app)
      .get('/api/v1/organizations')
      .set(bearer(login.accessToken))
      .expect(200);
    expect(orgs.body.map((o: { id: string }) => o.id)).toEqual([tenant.organizationId]);
    const projectAccess = await api(app)
      .get(`/api/v1/projects/${tenant.projectId}`)
      .set(bearer(login.accessToken))
      .expect(403);
    expect(projectAccess.body.error.code).toBe('FORBIDDEN');

    const agentCreated = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: 'Worker', agentName: 'worker' })
      .expect(201);
    expect(agentCreated.body.principal).toMatchObject({ kind: 'AGENT', email: null });
    expect(agentCreated.body.credential.credentialId).toMatch(/^[0-9a-f-]{36}$/);
    expect(agentCreated.body.credential.secret.length).toBeGreaterThanOrEqual(32);

    const audit = await prisma.auditEvent.findFirst({
      where: {
        action: AUDIT_ACTIONS.PRINCIPAL_CREATED,
        resourceId: created.body.principal.id,
      },
    });
    expect(audit?.organizationId).toBe(tenant.organizationId);
  });

  it('rejects explicit null values for optional fields with 400 instead of 500', async () => {
    const orgPatch = await api(app)
      .patch(`/api/v1/organizations/${tenant.organizationId}`)
      .set(bearer(tenant.admin.token))
      .send({ name: null });
    expect(orgPatch.status).toBe(400);
    expect(orgPatch.body.error.code).toBe('VALIDATION_ERROR');

    const projectPatch = await api(app)
      .patch(`/api/v1/projects/${tenant.projectId}`)
      .set(bearer(tenant.admin.token))
      .send({ name: null });
    expect(projectPatch.status).toBe(400);
    expect(projectPatch.body.error.code).toBe('VALIDATION_ERROR');

    const principalCreate = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({ kind: 'AGENT', displayName: 'Null runtime', runtimeType: null });
    expect(principalCreate.status).toBe(400);
    expect(principalCreate.body.error.code).toBe('VALIDATION_ERROR');
  });
});
