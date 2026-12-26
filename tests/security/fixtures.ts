import type { INestApplication } from '@nestjs/common';
import { bootstrapInitialAdmin } from '../../applications/relayforge-engineering/backend/src/bootstrap/bootstrap';
import type { TestDatabase } from '../support/test-db';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';

export interface HumanActor {
  principalId: string;
  email: string;
  token: string;
}

export interface AgentActor {
  principalId: string;
  credentialId: string;
  secret: string;
  token: string;
}

export interface TenantFixture {
  organizationId: string;
  admin: HumanActor;
  member: HumanActor;
  viewer: HumanActor;
  /** Organization member with no project membership. */
  outsider: HumanActor;
  agent: AgentActor;
  /** Primary project: admin + member + viewer + agent; contains a team and one ACL entry. */
  projectId: string;
  teamId: string;
  aclEntryId: string;
  /** Secondary project in the same organization: admin only. */
  secondaryProjectId: string;
  secondaryTeamId: string;
}

export interface TwoTenantFixture {
  a: TenantFixture;
  b: TenantFixture;
}

async function createHuman(
  app: INestApplication,
  adminToken: string,
  organizationId: string,
  displayName: string,
  email: string,
): Promise<string> {
  const response = await api(app)
    .post(`/api/v1/organizations/${organizationId}/principals`)
    .set(bearer(adminToken))
    .send({ kind: 'HUMAN', displayName, email, password: TEST_PASSWORD });
  if (response.status !== 201) {
    throw new Error(`createHuman failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.principal.id as string;
}

export async function seedTenantFixture(
  app: INestApplication,
  prisma: TestDatabase,
  suffix: 'a' | 'b',
): Promise<TenantFixture> {
  const label = suffix.toUpperCase();
  const adminEmail = `admin-${suffix}@example.test`;
  await bootstrapInitialAdmin(prisma, {
    email: adminEmail,
    password: TEST_PASSWORD,
    displayName: `Admin ${label}`,
    organizationName: `Organization ${label}`,
    organizationSlug: `org-${suffix}`,
  });
  const adminLogin = await loginHuman(app, adminEmail);
  const orgList = await api(app)
    .get('/api/v1/organizations')
    .set(bearer(adminLogin.accessToken))
    .expect(200);
  const organizationId = orgList.body[0].id as string;

  const memberEmail = `member-${suffix}@example.test`;
  const viewerEmail = `viewer-${suffix}@example.test`;
  const outsiderEmail = `outsider-${suffix}@example.test`;
  const memberId = await createHuman(
    app,
    adminLogin.accessToken,
    organizationId,
    `Member ${label}`,
    memberEmail,
  );
  const viewerId = await createHuman(
    app,
    adminLogin.accessToken,
    organizationId,
    `Viewer ${label}`,
    viewerEmail,
  );
  const outsiderId = await createHuman(
    app,
    adminLogin.accessToken,
    organizationId,
    `Outsider ${label}`,
    outsiderEmail,
  );
  const memberLogin = await loginHuman(app, memberEmail);
  const viewerLogin = await loginHuman(app, viewerEmail);
  const outsiderLogin = await loginHuman(app, outsiderEmail);

  const agentCreate = await api(app)
    .post(`/api/v1/organizations/${organizationId}/principals`)
    .set(bearer(adminLogin.accessToken))
    .send({ kind: 'AGENT', displayName: `Agent ${label}`, agentName: `agent-${suffix}` })
    .expect(201);
  const agentPrincipalId = agentCreate.body.principal.id as string;
  const credentialId = agentCreate.body.credential.credentialId as string;
  const secret = agentCreate.body.credential.secret as string;
  const agentAuth = await api(app)
    .post('/api/v1/agent/auth')
    .send({ credentialId, secret })
    .expect(200);

  const primary = await api(app)
    .post(`/api/v1/organizations/${organizationId}/projects`)
    .set(bearer(adminLogin.accessToken))
    .send({ slug: `project-${suffix}1`, name: `Project ${label}1` })
    .expect(201);
  const projectId = primary.body.id as string;
  const team = await api(app)
    .post(`/api/v1/projects/${projectId}/teams`)
    .set(bearer(adminLogin.accessToken))
    .send({ slug: 'core', name: 'Core Team' })
    .expect(201);
  const teamId = team.body.id as string;

  const secondary = await api(app)
    .post(`/api/v1/organizations/${organizationId}/projects`)
    .set(bearer(adminLogin.accessToken))
    .send({ slug: `project-${suffix}2`, name: `Project ${label}2` })
    .expect(201);
  const secondaryProjectId = secondary.body.id as string;
  const secondaryTeam = await api(app)
    .post(`/api/v1/projects/${secondaryProjectId}/teams`)
    .set(bearer(adminLogin.accessToken))
    .send({ slug: 'core', name: 'Core Team' })
    .expect(201);
  const secondaryTeamId = secondaryTeam.body.id as string;

  await api(app)
    .post(`/api/v1/projects/${projectId}/members`)
    .set(bearer(adminLogin.accessToken))
    .send({ principalId: memberId, roleKey: 'PROJECT_MEMBER' })
    .expect(201);
  await api(app)
    .post(`/api/v1/projects/${projectId}/members`)
    .set(bearer(adminLogin.accessToken))
    .send({ principalId: viewerId, roleKey: 'PROJECT_VIEWER' })
    .expect(201);
  await api(app)
    .post(`/api/v1/projects/${projectId}/members`)
    .set(bearer(adminLogin.accessToken))
    .send({ principalId: agentPrincipalId, roleKey: 'PROJECT_MEMBER' })
    .expect(201);

  const acl = await api(app)
    .put(`/api/v1/projects/${projectId}/acl`)
    .set(bearer(adminLogin.accessToken))
    .send({
      resourceType: 'team',
      resourceId: teamId,
      principalId: adminLogin.principalId,
      permission: 'ack.team.manage',
      effect: 'ALLOW',
    })
    .expect(200);

  return {
    organizationId,
    admin: {
      principalId: adminLogin.principalId,
      email: adminEmail,
      token: adminLogin.accessToken,
    },
    member: {
      principalId: memberId,
      email: memberEmail,
      token: memberLogin.accessToken,
    },
    viewer: {
      principalId: viewerId,
      email: viewerEmail,
      token: viewerLogin.accessToken,
    },
    outsider: {
      principalId: outsiderId,
      email: outsiderEmail,
      token: outsiderLogin.accessToken,
    },
    agent: {
      principalId: agentPrincipalId,
      credentialId,
      secret,
      token: agentAuth.body.accessToken as string,
    },
    projectId,
    teamId,
    aclEntryId: acl.body.id as string,
    secondaryProjectId,
    secondaryTeamId,
  };
}

/** Seeds two independent tenants with identical shapes and dual projects (M1-04 baseline). */
export async function seedTwoTenants(
  app: INestApplication,
  prisma: TestDatabase,
): Promise<TwoTenantFixture> {
  const a = await seedTenantFixture(app, prisma, 'a');
  const b = await seedTenantFixture(app, prisma, 'b');
  return { a, b };
}
