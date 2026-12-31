import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import { ArtifactsService } from '../../applications/relayforge-engineering/backend/src/artifacts/artifacts.service';
import type { DeliveryService } from '../../applications/relayforge-engineering/backend/src/delivery/delivery.service';
import { api, bearer } from '../support/http';

export interface EvalAgent {
  principalId: string;
  credentialId: string;
  secret: string;
  token: string;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Creates an AGENT principal in the organization and exchanges its credentials for a token. */
export async function createEvalAgent(
  app: INestApplication,
  adminToken: string,
  organizationId: string,
  agentName: string,
  displayName?: string,
): Promise<EvalAgent> {
  const created = await api(app)
    .post(`/api/v1/organizations/${organizationId}/principals`)
    .set(bearer(adminToken))
    .send({ kind: 'AGENT', displayName: displayName ?? agentName, agentName });
  if (created.status !== 201) {
    throw new Error(`createEvalAgent failed: ${created.status} ${JSON.stringify(created.body)}`);
  }
  const credentialId = created.body.credential.credentialId as string;
  const secret = created.body.credential.secret as string;
  const exchanged = await api(app).post('/api/v1/agent/auth').send({ credentialId, secret });
  if (exchanged.status !== 200) {
    throw new Error(
      `eval agent auth failed: ${exchanged.status} ${JSON.stringify(exchanged.body)}`,
    );
  }
  return {
    principalId: created.body.principal.id as string,
    credentialId,
    secret,
    token: exchanged.body.accessToken as string,
  };
}

export async function addProjectMember(
  app: INestApplication,
  adminToken: string,
  projectId: string,
  principalId: string,
  roleKey = 'PROJECT_MEMBER',
): Promise<void> {
  const response = await api(app)
    .post(`/api/v1/projects/${projectId}/members`)
    .set(bearer(adminToken))
    .send({ principalId, roleKey });
  if (response.status !== 201) {
    throw new Error(`addProjectMember failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
}

export async function createRoom(
  app: INestApplication,
  token: string,
  projectId: string,
  title: string,
  memberPrincipalIds: string[],
): Promise<string> {
  const response = await api(app)
    .post(`/api/v1/projects/${projectId}/conversations`)
    .set(bearer(token))
    .send({ type: 'GROUP', title, memberPrincipalIds });
  if (response.status !== 201) {
    throw new Error(`createRoom failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.id as string;
}

export function sendMessage(
  app: INestApplication,
  projectId: string,
  conversationId: string,
  token: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
) {
  let request = api(app)
    .post(`/api/v1/projects/${projectId}/conversations/${conversationId}/messages`)
    .set(bearer(token));
  if (idempotencyKey) request = request.set('Idempotency-Key', idempotencyKey);
  return request.send(body);
}

/** Uploads bytes through the real ticket → storage → finalize flow and returns the artifact view. */
export async function uploadAvailableArtifact(
  app: INestApplication,
  storage: InMemoryObjectStorage,
  projectId: string,
  token: string,
  input: {
    name: string;
    content: string;
    contentType?: string;
    artifactType?: string;
    workItemId?: string;
  },
): Promise<Record<string, unknown> & { id: string; name: string; sourcePrincipalId: string }> {
  const bytes = Buffer.from(input.content, 'utf8');
  const contentType = input.contentType ?? 'text/plain';
  const ticket = await api(app)
    .post(`/api/v1/projects/${projectId}/artifacts`)
    .set(bearer(token))
    .send({
      name: input.name,
      contentType,
      sizeBytes: bytes.length,
      sha256: sha256Hex(bytes),
      ...(input.artifactType ? { artifactType: input.artifactType } : {}),
      ...(input.workItemId ? { workItemId: input.workItemId } : {}),
    });
  if (ticket.status !== 201) {
    throw new Error(`artifact ticket failed: ${ticket.status} ${JSON.stringify(ticket.body)}`);
  }
  const artifactId = ticket.body.artifact.id as string;
  storage.putObject(ArtifactsService.stagingKeyFor(projectId, artifactId), bytes, contentType);
  const finalized = await api(app)
    .post(`/api/v1/projects/${projectId}/artifacts/${artifactId}/finalize`)
    .set(bearer(token));
  if (finalized.status !== 200) {
    throw new Error(
      `artifact finalize failed: ${finalized.status} ${JSON.stringify(finalized.body)}`,
    );
  }
  return finalized.body;
}

/** Runs one worker pass (outbox claim + delivery claim rounds). */
export async function drainWorker(
  delivery: DeliveryService,
  workerId = 'eval-worker',
): Promise<void> {
  await delivery.runOnce({ workerId });
}

/**
 * The shared tenant fixture seeds a conversation message and an announcement,
 * but does not run a worker. Drain those seed events once and clear their
 * Inbox/delivery rows so every eval case starts from a zero-delivery baseline
 * (the outbox events stay DONE and are never replayed).
 */
export async function establishCleanDeliveryBaseline(
  prisma: {
    inboxEntry: { deleteMany: (args: Record<string, never>) => Promise<unknown> };
    delivery: { deleteMany: (args: Record<string, never>) => Promise<unknown> };
  },
  delivery: DeliveryService,
  workerId = 'eval-seed-drain',
): Promise<void> {
  await delivery.runOnce({ workerId });
  await prisma.inboxEntry.deleteMany({});
  await prisma.delivery.deleteMany({});
}
