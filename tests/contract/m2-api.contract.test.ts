import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { load } from 'js-yaml';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import OpenApiResponseValidator from 'openapi-response-validator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { api, bearer } from '../support/http';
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
  responses: Record<
    string,
    { description: string; content?: Record<string, { schema?: unknown }> }
  >;
}

interface OpenApiDoc {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
}

const specPath = fileURLToPath(
  new URL('../../packages/ack-api/openapi/openapi.yaml', import.meta.url),
);
const doc = load(readFileSync(specPath, 'utf8')) as OpenApiDoc;

function rewriteRefs<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value).replaceAll('#/components/schemas/', '#/definitions/'),
  ) as T;
}

const definitions = rewriteRefs(doc.components.schemas);

function validatorFor(method: string, pathTemplate: string, status: number) {
  const operation = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!operation) throw new Error(`OpenAPI operation missing: ${method} ${pathTemplate}`);
  const response = operation.responses[String(status)];
  if (!response) throw new Error(`OpenAPI response ${status} missing: ${method} ${pathTemplate}`);
  const schema = response.content?.['application/json']?.schema;
  if (!schema) {
    throw new Error(`OpenAPI response ${status} has no JSON schema: ${method} ${pathTemplate}`);
  }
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

describe.skipIf(!testDatabaseUrl)('M2 API responses validate against the OpenAPI contract', () => {
  let app: INestApplication;
  let prisma: TestDatabase;
  let tenant: TenantFixture;
  let contractAgent: { principalId: string; credentialId: string; secret: string };

  let publicChannelId = '';
  let conversationId = '';
  let announcementChannelId = '';

  const projectPath = () => `/api/v1/projects/${tenant.projectId}`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    tenant = await seedTenantFixture(app, prisma, 'a');
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('validates Agent Registry self, heartbeat, listing and lifecycle contracts', async () => {
    const created = await api(app)
      .post(`/api/v1/organizations/${tenant.organizationId}/principals`)
      .set(bearer(tenant.admin.token))
      .send({
        kind: 'AGENT',
        displayName: 'Contract Agent M2',
        agentName: 'contract-agent-m2',
        runtimeType: 'local-cli',
        version: '1.0.0',
      });
    expectContract('POST', '/organizations/{organizationId}/principals', created, 201);
    contractAgent = {
      principalId: created.body.principal.id,
      credentialId: created.body.credential.credentialId,
      secret: created.body.credential.secret,
    };

    const exchanged = await api(app)
      .post('/api/v1/agent/auth')
      .send({ credentialId: contractAgent.credentialId, secret: contractAgent.secret });
    expectContract('POST', '/agent/auth', exchanged, 200);
    const agentToken = exchanged.body.accessToken as string;

    expectContract(
      'GET',
      '/agents/me/registration',
      await api(app).get('/api/v1/agents/me/registration').set(bearer(agentToken)),
      200,
    );

    const patched = await api(app)
      .patch('/api/v1/agents/me/registration')
      .set(bearer(agentToken))
      .send({
        runtimeType: 'local-cli',
        runtimeVersion: '2.0.1',
        version: '1.1.0',
        capabilities: [{ key: 'code.review', description: 'Reviews changes', version: '1' }],
        heartbeatIntervalSeconds: 20,
      });
    expectContract('PATCH', '/agents/me/registration', patched, 200);

    expectContract(
      'POST',
      '/agents/me/heartbeat',
      await api(app).post('/api/v1/agents/me/heartbeat').set(bearer(agentToken)),
      200,
    );

    // Humans cannot use the agent self endpoints.
    expectContract(
      'GET',
      '/agents/me/registration',
      await api(app).get('/api/v1/agents/me/registration').set(bearer(tenant.admin.token)),
      403,
    );

    await api(app)
      .post(`${projectPath()}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: contractAgent.principalId, roleKey: 'PROJECT_MEMBER' })
      .expect(201);

    expectContract(
      'GET',
      '/projects/{projectId}/agents',
      await api(app).get(`${projectPath()}/agents`).set(bearer(tenant.admin.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/agents/{agentId}',
      await api(app)
        .get(`${projectPath()}/agents/${contractAgent.principalId}`)
        .set(bearer(tenant.admin.token)),
      200,
    );

    const suspended = await api(app)
      .post(`/api/v1/agents/${contractAgent.principalId}/suspend`)
      .set(bearer(tenant.admin.token));
    expectContract('POST', '/agents/{agentId}/suspend', suspended, 200);
    expectContract(
      'POST',
      '/agents/{agentId}/resume',
      await api(app)
        .post(`/api/v1/agents/${contractAgent.principalId}/resume`)
        .set(bearer(tenant.admin.token)),
      200,
    );
    expectContract(
      'POST',
      '/agents/{agentId}/revoke',
      await api(app)
        .post(`/api/v1/agents/${contractAgent.principalId}/revoke`)
        .set(bearer(tenant.admin.token)),
      200,
    );
    expectContract(
      'POST',
      '/agents/{agentId}/suspend',
      await api(app).post(`/api/v1/agents/${randomUUID()}/suspend`).set(bearer(tenant.admin.token)),
      404,
    );
  });

  it('validates conversation and membership contracts', async () => {
    const created = await api(app)
      .post(`${projectPath()}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'GROUP',
        title: 'Contract Room',
        memberPrincipalIds: [tenant.member.principalId, tenant.viewer.principalId],
      });
    expectContract('POST', '/projects/{projectId}/conversations', created, 201);
    conversationId = created.body.id as string;

    expectContract(
      'GET',
      '/projects/{projectId}/conversations',
      await api(app).get(`${projectPath()}/conversations`).set(bearer(tenant.admin.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/conversations/{conversationId}',
      await api(app)
        .get(`${projectPath()}/conversations/${conversationId}`)
        .set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/conversations/{conversationId}/members',
      await api(app)
        .get(`${projectPath()}/conversations/${conversationId}/members`)
        .set(bearer(tenant.member.token)),
      200,
    );

    const added = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.agent.principalId });
    expectContract(
      'POST',
      '/projects/{projectId}/conversations/{conversationId}/members',
      added,
      201,
    );
    expectContract(
      'DELETE',
      '/projects/{projectId}/conversations/{conversationId}/members/{principalId}',
      await api(app)
        .delete(
          `${projectPath()}/conversations/${conversationId}/members/${tenant.agent.principalId}`,
        )
        .set(bearer(tenant.admin.token)),
      204,
    );

    const direct = await api(app)
      .post(`${projectPath()}/conversations`)
      .set(bearer(tenant.admin.token))
      .send({ type: 'DIRECT', memberPrincipalIds: [tenant.member.principalId] });
    expectContract('POST', '/projects/{projectId}/conversations', direct, 201);

    expectContract(
      'POST',
      '/projects/{projectId}/conversations',
      await api(app)
        .post(`${projectPath()}/conversations`)
        .set(bearer(tenant.admin.token))
        .send({ type: 'DIRECT', memberPrincipalIds: [tenant.member.principalId] }),
      409,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/conversations',
      await api(app)
        .post(`${projectPath()}/conversations`)
        .set(bearer(tenant.admin.token))
        .send({ type: 'GROUP', memberPrincipalIds: [tenant.member.principalId] }),
      400,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/conversations',
      await api(app)
        .post(`${projectPath()}/conversations`)
        .set(bearer(tenant.viewer.token))
        .send({ type: 'GROUP', title: 'Denied', memberPrincipalIds: [tenant.member.principalId] }),
      403,
    );
  });

  it('validates channel, member and subscription contracts', async () => {
    const created = await api(app)
      .post(`${projectPath()}/channels`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'PROJECT_PUBLIC',
        slug: 'contract-public',
        name: 'Contract Public',
        description: 'Contract channel',
      });
    expectContract('POST', '/projects/{projectId}/channels', created, 201);
    publicChannelId = created.body.id as string;

    expectContract(
      'GET',
      '/projects/{projectId}/channels',
      await api(app).get(`${projectPath()}/channels`).set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}',
      await api(app)
        .get(`${projectPath()}/channels/${publicChannelId}`)
        .set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'PATCH',
      '/projects/{projectId}/channels/{channelId}',
      await api(app)
        .patch(`${projectPath()}/channels/${publicChannelId}`)
        .set(bearer(tenant.admin.token))
        .send({ name: 'Contract Public Renamed' }),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}/members',
      await api(app)
        .get(`${projectPath()}/channels/${publicChannelId}/members`)
        .set(bearer(tenant.member.token)),
      200,
    );
    const added = await api(app)
      .post(`${projectPath()}/channels/${publicChannelId}/members`)
      .set(bearer(tenant.admin.token))
      .send({ principalId: tenant.member.principalId });
    expectContract('POST', '/projects/{projectId}/channels/{channelId}/members', added, 201);

    const subscribed = await api(app)
      .put(`${projectPath()}/channels/${publicChannelId}/subscriptions/me`)
      .set(bearer(tenant.member.token));
    expectContract(
      'PUT',
      '/projects/{projectId}/channels/{channelId}/subscriptions/me',
      subscribed,
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}/subscriptions',
      await api(app)
        .get(`${projectPath()}/channels/${publicChannelId}/subscriptions`)
        .set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'DELETE',
      '/projects/{projectId}/channels/{channelId}/subscriptions/me',
      await api(app)
        .delete(`${projectPath()}/channels/${publicChannelId}/subscriptions/me`)
        .set(bearer(tenant.member.token)),
      204,
    );
    expectContract(
      'DELETE',
      '/projects/{projectId}/channels/{channelId}/members/{principalId}',
      await api(app)
        .delete(`${projectPath()}/channels/${publicChannelId}/members/${tenant.member.principalId}`)
        .set(bearer(tenant.admin.token)),
      204,
    );

    const throwaway = await api(app)
      .post(`${projectPath()}/channels`)
      .set(bearer(tenant.admin.token))
      .send({ type: 'PROJECT_PRIVATE', slug: 'contract-private', name: 'Contract Private' });
    expectContract('POST', '/projects/{projectId}/channels', throwaway, 201);
    expectContract(
      'POST',
      '/projects/{projectId}/channels/{channelId}/disable',
      await api(app)
        .post(`${projectPath()}/channels/${throwaway.body.id}/disable`)
        .set(bearer(tenant.admin.token)),
      200,
    );

    expectContract(
      'POST',
      '/projects/{projectId}/channels',
      await api(app)
        .post(`${projectPath()}/channels`)
        .set(bearer(tenant.admin.token))
        .send({ type: 'PROJECT_PUBLIC', slug: 'contract-public', name: 'Duplicate' }),
      409,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/channels',
      await api(app)
        .post(`${projectPath()}/channels`)
        .set(bearer(tenant.member.token))
        .send({ type: 'PROJECT_PUBLIC', slug: 'contract-denied', name: 'Denied' }),
      403,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}',
      await api(app)
        .get(`${projectPath()}/channels/${randomUUID()}`)
        .set(bearer(tenant.admin.token)),
      404,
    );
  });

  it('validates message, thread, announcement and audience contracts', async () => {
    const schemas = await api(app).get('/api/v1/message-schemas').set(bearer(tenant.member.token));
    expectContract('GET', '/message-schemas', schemas, 200);

    const sent = await api(app)
      .post(`${projectPath()}/conversations/${conversationId}/messages`)
      .set(bearer(tenant.admin.token))
      .send({
        intent: 'REQUEST',
        payload: { text: 'Contract conversation message' },
        artifactRefs: [tenant.artifactId],
      });
    expectContract(
      'POST',
      '/projects/{projectId}/conversations/{conversationId}/messages',
      sent,
      201,
    );

    expectContract(
      'GET',
      '/projects/{projectId}/conversations/{conversationId}/messages',
      await api(app)
        .get(`${projectPath()}/conversations/${conversationId}/messages?limit=10`)
        .set(bearer(tenant.member.token)),
      200,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/messages/{messageId}',
      await api(app)
        .get(`${projectPath()}/messages/${sent.body.id}`)
        .set(bearer(tenant.member.token)),
      200,
    );

    const reply = await api(app)
      .post(`${projectPath()}/messages/${sent.body.id}/replies`)
      .set(bearer(tenant.member.token))
      .send({ intent: 'RESPONSE', payload: { text: 'Contract reply' } });
    expectContract('POST', '/projects/{projectId}/messages/{messageId}/replies', reply, 201);

    expectContract(
      'GET',
      '/projects/{projectId}/messages/{messageId}/replies',
      await api(app)
        .get(`${projectPath()}/messages/${sent.body.id}/replies`)
        .set(bearer(tenant.viewer.token)),
      200,
    );
    expectContract(
      'POST',
      '/projects/{projectId}/messages/{messageId}/replies',
      await api(app)
        .post(`${projectPath()}/messages/${reply.body.id}/replies`)
        .set(bearer(tenant.member.token))
        .send({ intent: 'RESPONSE', payload: { text: 'Nested' } }),
      409,
    );

    const channelMessage = await api(app)
      .post(`${projectPath()}/channels/${publicChannelId}/messages`)
      .set(bearer(tenant.member.token))
      .send({ intent: 'NOTIFY', payload: { text: 'Contract channel message' } });
    expectContract(
      'POST',
      '/projects/{projectId}/channels/{channelId}/messages',
      channelMessage,
      201,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}/messages',
      await api(app)
        .get(`${projectPath()}/channels/${publicChannelId}/messages`)
        .set(bearer(tenant.viewer.token)),
      200,
    );

    expectContract(
      'POST',
      '/projects/{projectId}/conversations/{conversationId}/messages',
      await api(app)
        .post(`${projectPath()}/conversations/${conversationId}/messages`)
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text: '   ' } }),
      400,
    );

    const announcementChannel = await api(app)
      .post(`${projectPath()}/channels`)
      .set(bearer(tenant.admin.token))
      .send({
        type: 'ANNOUNCEMENT',
        slug: 'contract-announcements',
        name: 'Contract Announcements',
      });
    expectContract('POST', '/projects/{projectId}/channels', announcementChannel, 201);
    announcementChannelId = announcementChannel.body.id as string;

    const published = await api(app)
      .post(`${projectPath()}/channels/${announcementChannelId}/announcements`)
      .set(bearer(tenant.admin.token))
      .send({
        payload: { text: 'Contract announcement' },
        audience: { scope: 'PROJECT_MEMBERS' },
      });
    expectContract(
      'POST',
      '/projects/{projectId}/channels/{channelId}/announcements',
      published,
      201,
    );

    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}/announcements/{messageId}/audience',
      await api(app)
        .get(
          `${projectPath()}/channels/${announcementChannelId}/announcements/${published.body.message.id}/audience`,
        )
        .set(bearer(tenant.viewer.token)),
      200,
    );

    const corrected = await api(app)
      .post(
        `${projectPath()}/channels/${announcementChannelId}/announcements/${published.body.message.id}/corrections`,
      )
      .set(bearer(tenant.admin.token))
      .send({ payload: { text: 'Contract announcement corrected' } });
    expectContract(
      'POST',
      '/projects/{projectId}/channels/{channelId}/announcements/{messageId}/corrections',
      corrected,
      201,
    );

    expectContract(
      'POST',
      '/projects/{projectId}/channels/{channelId}/messages',
      await api(app)
        .post(`${projectPath()}/channels/${announcementChannelId}/messages`)
        .set(bearer(tenant.admin.token))
        .send({ intent: 'NOTIFY', payload: { text: 'Not allowed in announcements' } }),
      409,
    );
    expectContract(
      'GET',
      '/projects/{projectId}/channels/{channelId}/announcements/{messageId}/audience',
      await api(app)
        .get(
          `${projectPath()}/channels/${announcementChannelId}/announcements/${randomUUID()}/audience`,
        )
        .set(bearer(tenant.admin.token)),
      404,
    );
  });
});
