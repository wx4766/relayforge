import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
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
  /** GROUP conversation in the primary project with admin (owner) and member, plus one message. */
  conversationId: string;
  conversationMessageId: string;
  /** ANNOUNCEMENT channel in the primary project with one published announcement. */
  channelId: string;
  channelMessageId: string;
  /** M4 fixtures: work item, session (with its dedicated conversation), execution, workflow and decision. */
  workItemId: string;
  sessionId: string;
  sessionConversationId: string;
  executionId: string;
  workflowInstanceId: string;
  decisionId: string;
  /** M5 fixture: an AVAILABLE artifact owned by the tenant admin. */
  artifactId: string;
  /** M6 fixture: a SUSPECTED defect case owned by the tenant admin (linked work item). */
  defectCaseId: string;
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

  const conversation = await api(app)
    .post(`/api/v1/projects/${projectId}/conversations`)
    .set(bearer(adminLogin.accessToken))
    .send({ type: 'GROUP', title: 'Fixture Group', memberPrincipalIds: [memberId] });
  if (conversation.status !== 201) {
    throw new Error(
      `seed conversation failed: ${conversation.status} ${JSON.stringify(conversation.body)}`,
    );
  }
  const conversationId = conversation.body.id as string;
  const conversationMessage = await api(app)
    .post(`/api/v1/projects/${projectId}/conversations/${conversationId}/messages`)
    .set(bearer(adminLogin.accessToken))
    .send({ intent: 'REQUEST', payload: { text: 'Fixture conversation message' } });
  if (conversationMessage.status !== 201) {
    throw new Error(
      `seed conversation message failed: ${conversationMessage.status} ${JSON.stringify(conversationMessage.body)}`,
    );
  }
  const conversationMessageId = conversationMessage.body.id as string;

  const channel = await api(app)
    .post(`/api/v1/projects/${projectId}/channels`)
    .set(bearer(adminLogin.accessToken))
    .send({ type: 'ANNOUNCEMENT', slug: 'announcements', name: 'Announcements' });
  if (channel.status !== 201) {
    throw new Error(`seed channel failed: ${channel.status} ${JSON.stringify(channel.body)}`);
  }
  const channelId = channel.body.id as string;
  const announcement = await api(app)
    .post(`/api/v1/projects/${projectId}/channels/${channelId}/announcements`)
    .set(bearer(adminLogin.accessToken))
    .send({
      payload: { text: 'Fixture announcement' },
      audience: { scope: 'PROJECT_MEMBERS' },
    });
  if (announcement.status !== 201) {
    throw new Error(
      `seed announcement failed: ${announcement.status} ${JSON.stringify(announcement.body)}`,
    );
  }
  const channelMessageId = announcement.body.message.id as string;

  // M4 fixtures.
  const workItem = await api(app)
    .post(`/api/v1/projects/${projectId}/work-items`)
    .set(bearer(adminLogin.accessToken))
    .send({ title: 'Fixture Work Item', priority: 'NORMAL' });
  if (workItem.status !== 201) {
    throw new Error(`seed work item failed: ${workItem.status} ${JSON.stringify(workItem.body)}`);
  }
  const workItemId = workItem.body.id as string;

  const session = await api(app)
    .post(`/api/v1/projects/${projectId}/work-items/${workItemId}/sessions`)
    .set(bearer(adminLogin.accessToken))
    .send({ title: 'Fixture Session', participantPrincipalIds: [memberId] });
  if (session.status !== 201) {
    throw new Error(`seed session failed: ${session.status} ${JSON.stringify(session.body)}`);
  }
  const sessionId = session.body.id as string;
  const sessionConversationId = session.body.conversationId as string;

  const workflow = await api(app)
    .post(`/api/v1/projects/${projectId}/workflow-instances`)
    .set(bearer(adminLogin.accessToken))
    .send({
      definitionKey: 'ack.workflow.event-gate',
      workItemId,
      title: 'Fixture Workflow',
    });
  if (workflow.status !== 201) {
    throw new Error(`seed workflow failed: ${workflow.status} ${JSON.stringify(workflow.body)}`);
  }
  const workflowInstanceId = workflow.body.id as string;

  const decision = await api(app)
    .post(`/api/v1/projects/${projectId}/decisions`)
    .set(bearer(memberLogin.accessToken))
    .send({
      resourceType: 'work_item',
      resourceId: workItemId,
      action: 'ack.work_item.complete',
      workItemId,
      title: 'Fixture Decision',
    });
  if (decision.status !== 201) {
    throw new Error(`seed decision failed: ${decision.status} ${JSON.stringify(decision.body)}`);
  }
  const decisionId = decision.body.id as string;

  const executableItem = await api(app)
    .post(`/api/v1/projects/${projectId}/work-items`)
    .set(bearer(adminLogin.accessToken))
    .send({ title: 'Fixture Executable Work Item' });
  if (executableItem.status !== 201) {
    throw new Error(
      `seed executable item failed: ${executableItem.status} ${JSON.stringify(executableItem.body)}`,
    );
  }
  const execution = await api(app)
    .post(`/api/v1/projects/${projectId}/work-items/${executableItem.body.id}/executions`)
    .set(bearer(agentAuth.body.accessToken as string))
    .send({ leaseTtlSeconds: 3600 });
  if (execution.status !== 201) {
    throw new Error(`seed execution failed: ${execution.status} ${JSON.stringify(execution.body)}`);
  }
  const executionId = execution.body.id as string;

  const artifactId = randomUUID();
  await prisma.artifact.create({
    data: {
      id: artifactId,
      projectId,
      name: 'Fixture evidence log',
      artifactType: 'file',
      contentType: 'text/plain',
      sizeBytes: 16,
      sha256: createHash('sha256').update('fixture artifact').digest('hex'),
      version: 1,
      storageKey: `projects/${projectId}/artifacts/${artifactId}`,
      sourcePrincipalId: adminLogin.principalId,
      status: 'AVAILABLE',
      availableAt: new Date(),
    },
  });

  const defectCaseResponse = await api(app)
    .post(`/api/v1/projects/${projectId}/defect-cases`)
    .set(bearer(adminLogin.accessToken))
    .send({ title: 'Fixture Defect Case', severity: 'MEDIUM' });
  if (defectCaseResponse.status !== 201) {
    throw new Error(
      `seed defect case failed: ${defectCaseResponse.status} ${JSON.stringify(defectCaseResponse.body)}`,
    );
  }
  const defectCaseId = defectCaseResponse.body.id as string;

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
    conversationId,
    conversationMessageId,
    channelId,
    channelMessageId,
    workItemId,
    sessionId,
    sessionConversationId,
    executionId,
    workflowInstanceId,
    decisionId,
    artifactId,
    defectCaseId,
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
