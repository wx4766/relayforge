import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { api, bearer, loginHuman, TEST_PASSWORD } from '../support/http';
import { createTestApp } from '../support/test-app';
import {
  createTestPrisma,
  resetDatabase,
  testDatabaseUrl,
  type TestDatabase,
} from '../support/test-db';
import { seedTenantFixture, type TenantFixture } from '../security/fixtures';

interface Operation {
  operationId?: string;
  summary?: string;
  security?: unknown[];
  responses: Record<
    string,
    { description: string; content?: Record<string, { schema?: unknown }> }
  >;
}

interface OpenApiDoc {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
  security?: unknown[];
}

interface ManifestEndpoint {
  method: string;
  path: string;
}

const specPath = fileURLToPath(
  new URL('../../packages/ack-api/openapi/openapi.yaml', import.meta.url),
);
const doc = load(readFileSync(specPath, 'utf8')) as OpenApiDoc;

const manifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../security/authorization-manifest.json', import.meta.url)),
    'utf8',
  ),
) as { publicEndpoints: ManifestEndpoint[]; protectedEndpoints: ManifestEndpoint[] };

function rewriteRefs<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value).replaceAll('#/components/schemas/', '#/definitions/'),
  ) as T;
}

const definitions = rewriteRefs(doc.components.schemas);

function operationFor(method: string, pathTemplate: string): Operation {
  const operation = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!operation) throw new Error(`OpenAPI operation missing: ${method} ${pathTemplate}`);
  return operation;
}

function validatorFor(method: string, pathTemplate: string, status: number) {
  const operation = operationFor(method, pathTemplate);
  const response = operation.responses[String(status)];
  if (!response) throw new Error(`OpenAPI response ${status} missing: ${method} ${pathTemplate}`);
  const schema = response.content?.['application/json']?.schema;
  if (!schema)
    throw new Error(`OpenAPI response ${status} has no JSON schema: ${method} ${pathTemplate}`);
  return new OpenApiResponseValidator({
    responses: {
      [status]: {
        description: response.description,
        content: { 'application/json': { schema: rewriteRefs(schema) as Record<string, unknown> } },
      },
    },
    definitions: definitions as Record<string, Record<string, unknown>>,
  });
}

function expectContract(
  method: string,
  pathTemplate: string,
  response: Response,
  expectedStatus: number,
): void {
  expect(response.status, `${method} ${pathTemplate} status`).toBe(expectedStatus);
  if (expectedStatus === 204) {
    expect(response.text).toBe('');
    return;
  }
  const errors = validatorFor(method, pathTemplate, expectedStatus).validateResponse(
    expectedStatus,
    response.body as Record<string, unknown>,
  );
  expect(
    errors,
    `${method} ${pathTemplate} ${expectedStatus} contract errors: ${JSON.stringify(errors)}`,
  ).toBeUndefined();
}

describe('M1 OpenAPI document', () => {
  it('documents every authorized controller route and nothing stale', () => {
    const documented = new Set<string>();
    for (const [path, operations] of Object.entries(doc.paths)) {
      for (const method of Object.keys(operations)) {
        documented.add(`${method.toUpperCase()} /api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`);
      }
    }
    const manifestRoutes = new Set(
      [...manifest.publicEndpoints, ...manifest.protectedEndpoints].map(
        (e) => `${e.method} ${e.path}`,
      ),
    );
    expect(manifestRoutes.size).toBe(140);
    expect(manifest.publicEndpoints).toHaveLength(9);
    expect(manifest.protectedEndpoints).toHaveLength(131);
    expect([...documented].sort()).toEqual([...manifestRoutes].sort());
  });

  it('marks public operations with empty security and protected operations with bearer responses', () => {
    const publicKeys = new Set(manifest.publicEndpoints.map((e) => `${e.method} ${e.path}`));
    for (const [path, operations] of Object.entries(doc.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const key = `${method.toUpperCase()} /api/v1${path}`;
        expect(operation.operationId, `operationId for ${method} ${path}`).toBeTruthy();
        expect(operation.summary, `summary for ${method} ${path}`).toBeTruthy();
        if (publicKeys.has(key)) {
          expect(operation.security, `public security for ${key}`).toEqual([]);
        } else {
          expect(operation.responses['401'], `401 response for ${key}`).toBeDefined();
        }
        for (const [status, response] of Object.entries(operation.responses)) {
          if (status === '204') continue;
          expect(
            response.content?.['application/json']?.schema,
            `schema for ${key} ${status}`,
          ).toBeDefined();
        }
      }
    }
  });
});

describe.skipIf(!testDatabaseUrl)('M1 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let adminLogin: Awaited<ReturnType<typeof loginHuman>>;

  const orgPath = '/api/v1/organizations';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
    adminLogin = await loginHuman(app, tenant.admin.email);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates the authentication, agent exchange and principal read contracts', async () => {
    const login = await api(app)
      .post('/api/v1/auth/login')
      .send({ email: tenant.admin.email, password: TEST_PASSWORD });
    expectContract('POST', '/auth/login', login, 200);

    const refreshed = await api(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expectContract('POST', '/auth/refresh', refreshed, 200);

    const agent = await api(app)
      .post('/api/v1/agent/auth')
      .send({ credentialId: tenant.agent.credentialId, secret: tenant.agent.secret });
    expectContract('POST', '/agent/auth', agent, 200);

    const me = await api(app).get('/api/v1/principals/me').set(bearer(adminLogin.accessToken));
    expectContract('GET', '/principals/me', me, 200);

    const profile = await api(app)
      .get(`/api/v1/principals/${tenant.member.principalId}`)
      .set(bearer(adminLogin.accessToken));
    expectContract('GET', '/principals/{principalId}', profile, 200);

    const logoutLogin = await loginHuman(app, tenant.member.email);
    const logout = await api(app)
      .post('/api/v1/auth/logout')
      .set(bearer(logoutLogin.accessToken))
      .send({ refreshToken: logoutLogin.refreshToken });
    expectContract('POST', '/auth/logout', logout, 204);

    // Restore the member session token after logout (tokenVersion bumped).
    tenant.member.token = (await loginHuman(app, tenant.member.email)).accessToken;
  });

  it('validates organization, membership, audit and project collection contracts', async () => {
    const created = await api(app)
      .post(orgPath)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-org', name: 'Contract Org' });
    expectContract('POST', '/organizations', created, 201);

    const list = await api(app).get(orgPath).set(bearer(adminLogin.accessToken));
    expectContract('GET', '/organizations', list, 200);

    // Disable contract for a throwaway organization so the seeded tenant stays active.
    const disposable = await api(app)
      .post(orgPath)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-org-disable', name: 'Disposable Contract Org' });
    expect(disposable.status).toBe(201);
    const disabledOrg = await api(app)
      .post(`${orgPath}/${disposable.body.id}/disable`)
      .set(bearer(adminLogin.accessToken));
    expectContract('POST', '/organizations/{organizationId}/disable', disabledOrg, 200);

    const orgId = tenant.organizationId;
    expectContract(
      'GET',
      '/organizations/{organizationId}',
      await api(app).get(`${orgPath}/${orgId}`).set(bearer(adminLogin.accessToken)),
      200,
    );
    expectContract(
      'PATCH',
      '/organizations/{organizationId}',
      await api(app)
        .patch(`${orgPath}/${orgId}`)
        .set(bearer(adminLogin.accessToken))
        .send({ name: 'Organization A (contract)' }),
      200,
    );

    expectContract(
      'GET',
      '/organizations/{organizationId}/members',
      await api(app).get(`${orgPath}/${orgId}/members`).set(bearer(adminLogin.accessToken)),
      200,
    );

    const removed = await api(app)
      .delete(`${orgPath}/${orgId}/members/${tenant.viewer.principalId}`)
      .set(bearer(adminLogin.accessToken));
    expectContract('DELETE', '/organizations/{organizationId}/members/{principalId}', removed, 200);

    const added = await api(app)
      .post(`${orgPath}/${orgId}/members`)
      .set(bearer(adminLogin.accessToken))
      .send({ principalId: tenant.viewer.principalId, roleKey: 'ORG_MEMBER' });
    expectContract('POST', '/organizations/{organizationId}/members', added, 201);

    const patchedMember = await api(app)
      .patch(`${orgPath}/${orgId}/members/${tenant.viewer.principalId}`)
      .set(bearer(adminLogin.accessToken))
      .send({ roleKey: 'ORG_MEMBER' });
    expectContract(
      'PATCH',
      '/organizations/{organizationId}/members/{principalId}',
      patchedMember,
      200,
    );

    expectContract(
      'GET',
      '/organizations/{organizationId}/principals',
      await api(app).get(`${orgPath}/${orgId}/principals`).set(bearer(adminLogin.accessToken)),
      200,
    );
    expectContract(
      'GET',
      '/organizations/{organizationId}/audit-events',
      await api(app)
        .get(`${orgPath}/${orgId}/audit-events?limit=20&outcome=SUCCESS`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );
    expectContract(
      'GET',
      '/organizations/{organizationId}/projects',
      await api(app).get(`${orgPath}/${orgId}/projects`).set(bearer(adminLogin.accessToken)),
      200,
    );

    const project = await api(app)
      .post(`${orgPath}/${orgId}/projects`)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-project', name: 'Contract Project', description: 'OpenAPI flow' });
    expectContract('POST', '/organizations/{organizationId}/projects', project, 201);

    expectContract(
      'GET',
      '/projects/{projectId}',
      await api(app).get(`/api/v1/projects/${project.body.id}`).set(bearer(adminLogin.accessToken)),
      200,
    );
    expectContract(
      'PATCH',
      '/projects/{projectId}',
      await api(app)
        .patch(`/api/v1/projects/${project.body.id}`)
        .set(bearer(adminLogin.accessToken))
        .send({ name: 'Contract Project Renamed' }),
      200,
    );

    const throwawayProject = await api(app)
      .post(`${orgPath}/${orgId}/projects`)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-disabled-project', name: 'Contract Disabled Project' });
    expectContract('POST', '/organizations/{organizationId}/projects', throwawayProject, 201);
    expectContract(
      'POST',
      '/projects/{projectId}/disable',
      await api(app)
        .post(`/api/v1/projects/${throwawayProject.body.id}/disable`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );
  });

  it('validates project membership, team, team membership and ACL contracts', async () => {
    const orgId = tenant.organizationId;
    const project = await api(app)
      .post(`${orgPath}/${orgId}/projects`)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-teams-project', name: 'Contract Teams Project' });
    expectContract('POST', '/organizations/{organizationId}/projects', project, 201);
    const projectId = project.body.id as string;

    expectContract(
      'GET',
      '/projects/{projectId}/members',
      await api(app)
        .get(`/api/v1/projects/${projectId}/members`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );

    const addedMember = await api(app)
      .post(`/api/v1/projects/${projectId}/members`)
      .set(bearer(adminLogin.accessToken))
      .send({ principalId: tenant.outsider.principalId, roleKey: 'PROJECT_VIEWER' });
    expectContract('POST', '/projects/{projectId}/members', addedMember, 201);

    const patchedMember = await api(app)
      .patch(`/api/v1/projects/${projectId}/members/${tenant.outsider.principalId}`)
      .set(bearer(adminLogin.accessToken))
      .send({ roleKey: 'PROJECT_MEMBER' });
    expectContract('PATCH', '/projects/{projectId}/members/{principalId}', patchedMember, 200);

    expectContract(
      'GET',
      '/projects/{projectId}/teams',
      await api(app).get(`/api/v1/projects/${projectId}/teams`).set(bearer(adminLogin.accessToken)),
      200,
    );
    const team = await api(app)
      .post(`/api/v1/projects/${projectId}/teams`)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-team', name: 'Contract Team', description: 'Team contract' });
    expectContract('POST', '/projects/{projectId}/teams', team, 201);

    expectContract(
      'GET',
      '/projects/{projectId}/teams/{teamId}',
      await api(app)
        .get(`/api/v1/projects/${projectId}/teams/${team.body.id}`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );
    expectContract(
      'PATCH',
      '/projects/{projectId}/teams/{teamId}',
      await api(app)
        .patch(`/api/v1/projects/${projectId}/teams/${team.body.id}`)
        .set(bearer(adminLogin.accessToken))
        .send({ name: 'Contract Team Renamed' }),
      200,
    );

    expectContract(
      'GET',
      '/projects/{projectId}/teams/{teamId}/members',
      await api(app)
        .get(`/api/v1/projects/${projectId}/teams/${team.body.id}/members`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );
    const teamMember = await api(app)
      .post(`/api/v1/projects/${projectId}/teams/${team.body.id}/members`)
      .set(bearer(adminLogin.accessToken))
      .send({ principalId: tenant.outsider.principalId });
    expectContract('POST', '/projects/{projectId}/teams/{teamId}/members', teamMember, 201);

    expectContract(
      'DELETE',
      '/projects/{projectId}/teams/{teamId}/members/{principalId}',
      await api(app)
        .delete(
          `/api/v1/projects/${projectId}/teams/${team.body.id}/members/${tenant.outsider.principalId}`,
        )
        .set(bearer(adminLogin.accessToken)),
      204,
    );

    const throwawayTeam = await api(app)
      .post(`/api/v1/projects/${projectId}/teams`)
      .set(bearer(adminLogin.accessToken))
      .send({ slug: 'contract-disabled-team', name: 'Contract Disabled Team' });
    expectContract('POST', '/projects/{projectId}/teams', throwawayTeam, 201);
    expectContract(
      'POST',
      '/projects/{projectId}/teams/{teamId}/disable',
      await api(app)
        .post(`/api/v1/projects/${projectId}/teams/${throwawayTeam.body.id}/disable`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );

    expectContract(
      'GET',
      '/projects/{projectId}/acl',
      await api(app).get(`/api/v1/projects/${projectId}/acl`).set(bearer(adminLogin.accessToken)),
      200,
    );
    const acl = await api(app)
      .put(`/api/v1/projects/${projectId}/acl`)
      .set(bearer(adminLogin.accessToken))
      .send({
        resourceType: 'project',
        resourceId: projectId,
        principalId: tenant.outsider.principalId,
        permission: 'ack.project.read',
        effect: 'ALLOW',
      });
    expectContract('PUT', '/projects/{projectId}/acl', acl, 200);

    expectContract(
      'DELETE',
      '/projects/{projectId}/acl/{aclId}',
      await api(app)
        .delete(`/api/v1/projects/${projectId}/acl/${acl.body.id}`)
        .set(bearer(adminLogin.accessToken)),
      204,
    );

    expectContract(
      'DELETE',
      '/projects/{projectId}/members/{principalId}',
      await api(app)
        .delete(`/api/v1/projects/${projectId}/members/${tenant.outsider.principalId}`)
        .set(bearer(adminLogin.accessToken)),
      200,
    );
  });

  it('validates principal creation, credential rotation and disable contracts', async () => {
    const orgId = tenant.organizationId;
    const human = await api(app)
      .post(`${orgPath}/${orgId}/principals`)
      .set(bearer(adminLogin.accessToken))
      .send({
        kind: 'HUMAN',
        displayName: 'Contract Human',
        email: 'contract-human@example.test',
        password: TEST_PASSWORD,
      });
    expectContract('POST', '/organizations/{organizationId}/principals', human, 201);

    const agent = await api(app)
      .post(`${orgPath}/${orgId}/principals`)
      .set(bearer(adminLogin.accessToken))
      .send({ kind: 'AGENT', displayName: 'Contract Agent', agentName: 'contract-agent' });
    expectContract('POST', '/organizations/{organizationId}/principals', agent, 201);

    const rotated = await api(app)
      .post(`/api/v1/principals/${agent.body.principal.id}/credential-rotations`)
      .set(bearer(adminLogin.accessToken));
    expectContract('POST', '/principals/{principalId}/credential-rotations', rotated, 201);

    const disabled = await api(app)
      .post(`/api/v1/principals/${human.body.principal.id}/disable`)
      .set(bearer(adminLogin.accessToken));
    expectContract('POST', '/principals/{principalId}/disable', disabled, 200);
  });

  it('validates the unified error envelope for every documented error status', async () => {
    const orgId = tenant.organizationId;

    expectContract('GET', '/organizations', await api(app).get(orgPath), 401);
    expectContract(
      'PATCH',
      '/organizations/{organizationId}',
      await api(app)
        .patch(`${orgPath}/${orgId}`)
        .set(bearer(tenant.member.token))
        .send({ name: 'Member Cannot' }),
      403,
    );
    expectContract(
      'GET',
      '/projects/{projectId}',
      await api(app)
        .get('/api/v1/projects/00000000-0000-4000-8000-000000000000')
        .set(bearer(adminLogin.accessToken)),
      404,
    );
    expectContract(
      'POST',
      '/organizations',
      await api(app)
        .post(orgPath)
        .set(bearer(adminLogin.accessToken))
        .send({ slug: 'Bad Slug', name: 'Invalid' }),
      400,
    );
    expectContract(
      'POST',
      '/organizations',
      await api(app)
        .post(orgPath)
        .set(bearer(adminLogin.accessToken))
        .send({ slug: 'org-a', name: 'Duplicate Slug' }),
      409,
    );

    const throttleEmail = 'contract-throttle@example.test';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await api(app)
        .post('/api/v1/auth/login')
        .send({ email: throttleEmail, password: 'Wrong-Password-2026' })
        .expect(401);
    }
    expectContract(
      'POST',
      '/auth/login',
      await api(app)
        .post('/api/v1/auth/login')
        .send({ email: throttleEmail, password: 'Wrong-Password-2026' }),
      429,
    );
  });
});
