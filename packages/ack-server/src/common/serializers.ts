import type {
  AgentRegistration,
  Artifact,
  AudienceSnapshot,
  Channel,
  ChannelMember,
  CollaborationSession,
  Conversation,
  ConversationMember,
  Decision,
  Delivery,
  Execution,
  InboxEntry,
  Lease,
  Message,
  OrganizationMembership,
  Principal,
  Project,
  ProjectMembership,
  SessionParticipant,
  Subscription,
  Team,
  TeamMembership,
  WorkflowInstance,
  WorkItem,
} from '@prisma/client';
import { type PrincipalKind, type PrincipalStatus } from '@relayforge/ack-core';
import { isRegistrationOnline, onlineWindowSeconds } from '../agents/agent-lifecycle';

export function iso(value: Date): string;
export function iso(value: Date | null): string | null;
export function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export interface PublicPrincipal {
  id: string;
  kind: PrincipalKind;
  displayName: string;
  email: string | null;
  status: PrincipalStatus;
  createdAt: string;
  updatedAt: string;
}

/** Public projection of a principal — never exposes tokenVersion or credentials. */
export function toPublicPrincipal(principal: Principal): PublicPrincipal {
  return {
    id: principal.id,
    kind: principal.kind,
    displayName: principal.displayName,
    email: principal.email,
    status: principal.status,
    createdAt: principal.createdAt.toISOString(),
    updatedAt: principal.updatedAt.toISOString(),
  };
}

export function toProject(project: Project) {
  return {
    id: project.id,
    organizationId: project.organizationId,
    slug: project.slug,
    name: project.name,
    description: project.description,
    status: project.status,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    disabledAt: iso(project.disabledAt),
  };
}

export function toTeam(team: Team) {
  return {
    id: team.id,
    projectId: team.projectId,
    slug: team.slug,
    name: team.name,
    description: team.description,
    status: team.status,
    createdAt: team.createdAt.toISOString(),
    updatedAt: team.updatedAt.toISOString(),
    disabledAt: iso(team.disabledAt),
  };
}

export function toAclEntry(entry: {
  id: string;
  projectId: string;
  resourceType: string;
  resourceId: string;
  principalId: string;
  permissionKey: string;
  effect: 'ALLOW' | 'DENY';
  createdByPrincipalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: entry.id,
    projectId: entry.projectId,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    principalId: entry.principalId,
    permissionKey: entry.permissionKey,
    effect: entry.effect,
    createdByPrincipalId: entry.createdByPrincipalId,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

export function toOrganizationMember(
  membership: OrganizationMembership & { principal: Principal },
) {
  return {
    id: membership.id,
    organizationId: membership.organizationId,
    principalId: membership.principalId,
    roleKey: membership.roleKey,
    status: membership.status,
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    revokedAt: iso(membership.revokedAt),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toProjectMember(membership: ProjectMembership & { principal: Principal }) {
  return {
    id: membership.id,
    projectId: membership.projectId,
    principalId: membership.principalId,
    roleKey: membership.roleKey,
    status: membership.status,
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    revokedAt: iso(membership.revokedAt),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toTeamMember(membership: TeamMembership & { principal: Principal }) {
  return {
    id: membership.id,
    teamId: membership.teamId,
    projectId: membership.projectId,
    principalId: membership.principalId,
    createdAt: membership.createdAt.toISOString(),
    principal: toPublicPrincipal(membership.principal),
  };
}

export interface AgentCapability {
  key: string;
  description?: string;
  version?: string;
}

export interface AgentPresence {
  online: boolean;
  lastHeartbeatAt: string | null;
  onlineWindowSeconds: number;
}

/** Agent registration plus computed presence; `status` and `online` are never conflated. */
export function toAgentRegistration(registration: AgentRegistration, now: number = Date.now()) {
  const windowSeconds = onlineWindowSeconds(registration.heartbeatIntervalSeconds);
  const online = isRegistrationOnline({
    registrationStatus: registration.status,
    heartbeatIntervalSeconds: registration.heartbeatIntervalSeconds,
    lastHeartbeatAt: registration.lastHeartbeatAt,
    now: new Date(now),
  });
  const capabilities = Array.isArray(registration.capabilities)
    ? (registration.capabilities as unknown as AgentCapability[])
    : [];
  const presence: AgentPresence = {
    online,
    lastHeartbeatAt: iso(registration.lastHeartbeatAt),
    onlineWindowSeconds: windowSeconds,
  };
  return {
    id: registration.id,
    principalId: registration.principalId,
    organizationId: registration.organizationId,
    name: registration.name,
    status: registration.status,
    runtimeType: registration.runtimeType,
    runtimeVersion: registration.runtimeVersion,
    version: registration.version,
    capabilities,
    heartbeatIntervalSeconds: registration.heartbeatIntervalSeconds,
    presence,
    createdAt: registration.createdAt.toISOString(),
    updatedAt: registration.updatedAt.toISOString(),
    suspendedAt: iso(registration.suspendedAt),
    revokedAt: iso(registration.revokedAt),
  };
}

export function toConversation(conversation: Conversation) {
  return {
    id: conversation.id,
    projectId: conversation.projectId,
    type: conversation.type,
    title: conversation.title,
    createdByPrincipalId: conversation.createdByPrincipalId,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  };
}

export function toConversationMember(membership: ConversationMember & { principal: Principal }) {
  return {
    id: membership.id,
    conversationId: membership.conversationId,
    projectId: membership.projectId,
    principalId: membership.principalId,
    role: membership.role,
    status: membership.status,
    joinedAt: membership.joinedAt.toISOString(),
    removedAt: iso(membership.removedAt),
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toChannel(channel: Channel) {
  return {
    id: channel.id,
    projectId: channel.projectId,
    type: channel.type,
    slug: channel.slug,
    name: channel.name,
    description: channel.description,
    status: channel.status,
    createdByPrincipalId: channel.createdByPrincipalId,
    createdAt: channel.createdAt.toISOString(),
    updatedAt: channel.updatedAt.toISOString(),
    disabledAt: iso(channel.disabledAt),
  };
}

export function toChannelMember(membership: ChannelMember & { principal: Principal }) {
  return {
    id: membership.id,
    channelId: membership.channelId,
    projectId: membership.projectId,
    principalId: membership.principalId,
    role: membership.role,
    status: membership.status,
    joinedAt: membership.joinedAt.toISOString(),
    removedAt: iso(membership.removedAt),
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    principal: toPublicPrincipal(membership.principal),
  };
}

export function toSubscription(subscription: Subscription) {
  return {
    id: subscription.id,
    channelId: subscription.channelId,
    projectId: subscription.projectId,
    principalId: subscription.principalId,
    createdAt: subscription.createdAt.toISOString(),
  };
}

/** Message envelope projection. Payload is returned exactly as persisted. */
export function toMessage(message: Message & { artifacts?: { artifactId: string }[] }) {
  return {
    id: message.id,
    projectId: message.projectId,
    conversationId: message.conversationId,
    channelId: message.channelId,
    threadId: message.threadId,
    senderPrincipalId: message.senderPrincipalId,
    intent: message.intent,
    schema: message.schema,
    schemaVersion: message.schemaVersion,
    payload: message.payload,
    schemaRegistered: message.schemaRegistered,
    artifactRefs: (message.artifacts ?? []).map((artifact) => artifact.artifactId),
    correlationId: message.correlationId,
    causationId: message.causationId,
    correctsMessageId: message.correctsMessageId,
    createdAt: message.createdAt.toISOString(),
  };
}

export function toAudienceSummary(snapshot: AudienceSnapshot) {
  return {
    id: snapshot.id,
    projectId: snapshot.projectId,
    channelId: snapshot.channelId,
    messageId: snapshot.messageId,
    scope: snapshot.scope,
    teamId: snapshot.teamId,
    memberCount: snapshot.memberCount,
    resolvedAt: snapshot.resolvedAt.toISOString(),
  };
}

export function toAudienceDetail(
  snapshot: AudienceSnapshot,
  members: { principalId: string; principal: Principal }[],
) {
  return {
    ...toAudienceSummary(snapshot),
    members: members.map((entry) => toPublicPrincipal(entry.principal)),
  };
}

export function toDelivery(delivery: Delivery, recipient?: Principal) {
  return {
    id: delivery.id,
    projectId: delivery.projectId,
    messageId: delivery.messageId,
    recipientPrincipalId: delivery.recipientPrincipalId,
    status: delivery.status,
    attemptCount: delivery.attemptCount,
    maxAttempts: delivery.maxAttempts,
    availableAt: delivery.availableAt.toISOString(),
    deliveredAt: iso(delivery.deliveredAt),
    acknowledgedAt: iso(delivery.acknowledgedAt),
    processedAt: iso(delivery.processedAt),
    deadLetteredAt: iso(delivery.deadLetteredAt),
    lastError: delivery.lastError,
    createdAt: delivery.createdAt.toISOString(),
    updatedAt: delivery.updatedAt.toISOString(),
    ...(recipient ? { recipient: toPublicPrincipal(recipient) } : {}),
  };
}

export function toInboxEntry(
  entry: InboxEntry & { message: Message & { artifacts?: { artifactId: string }[] } },
) {
  return {
    id: entry.id,
    projectId: entry.projectId,
    deliveryId: entry.deliveryId,
    messageId: entry.messageId,
    recipientPrincipalId: entry.recipientPrincipalId,
    status: entry.status,
    acknowledgedAt: iso(entry.acknowledgedAt),
    processedAt: iso(entry.processedAt),
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    message: toMessage(entry.message),
  };
}

export function toWorkItem(item: WorkItem) {
  return {
    id: item.id,
    projectId: item.projectId,
    title: item.title,
    description: item.description,
    status: item.status,
    priority: item.priority,
    assigneePrincipalId: item.assigneePrincipalId,
    domainRef: item.domainRef ?? null,
    createdByPrincipalId: item.createdByPrincipalId,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    closedAt: iso(item.closedAt),
  };
}

export function toLease(lease: Lease) {
  return {
    id: lease.id,
    projectId: lease.projectId,
    workItemId: lease.workItemId,
    executionId: lease.executionId,
    agentPrincipalId: lease.agentPrincipalId,
    fencingToken: lease.fencingToken,
    status: lease.status,
    expiresAt: lease.expiresAt.toISOString(),
    lastRenewedAt: iso(lease.lastRenewedAt),
    createdAt: lease.createdAt.toISOString(),
    updatedAt: lease.updatedAt.toISOString(),
  };
}

export function toExecution(execution: Execution, lease?: Lease | null) {
  return {
    id: execution.id,
    projectId: execution.projectId,
    workItemId: execution.workItemId,
    agentPrincipalId: execution.agentPrincipalId,
    attemptNumber: execution.attemptNumber,
    status: execution.status,
    result: execution.result ?? null,
    error: execution.error,
    startedAt: execution.startedAt.toISOString(),
    endedAt: iso(execution.endedAt),
    createdAt: execution.createdAt.toISOString(),
    updatedAt: execution.updatedAt.toISOString(),
    lease: lease ? toLease(lease) : null,
  };
}

export function toSession(session: CollaborationSession) {
  return {
    id: session.id,
    projectId: session.projectId,
    workItemId: session.workItemId,
    title: session.title,
    context: session.context ?? null,
    conversationId: session.conversationId,
    status: session.status,
    createdByPrincipalId: session.createdByPrincipalId,
    closedAt: iso(session.closedAt),
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
}

export function toSessionParticipant(participant: SessionParticipant, principal?: Principal) {
  return {
    id: participant.id,
    projectId: participant.projectId,
    sessionId: participant.sessionId,
    principalId: participant.principalId,
    role: participant.role,
    status: participant.status,
    joinedAt: participant.joinedAt.toISOString(),
    removedAt: iso(participant.removedAt),
    createdAt: participant.createdAt.toISOString(),
    updatedAt: participant.updatedAt.toISOString(),
    ...(principal ? { principal: toPublicPrincipal(principal) } : {}),
  };
}

export function toWorkflowInstance(instance: WorkflowInstance) {
  return {
    id: instance.id,
    projectId: instance.projectId,
    workItemId: instance.workItemId,
    definitionKey: instance.definitionKey,
    definitionVersion: instance.definitionVersion,
    status: instance.status,
    state: instance.state ?? null,
    waitingEventName: instance.waitingEventName,
    waitingDecisionId: instance.waitingDecisionId,
    version: instance.version,
    createdByPrincipalId: instance.createdByPrincipalId,
    completedAt: iso(instance.completedAt),
    createdAt: instance.createdAt.toISOString(),
    updatedAt: instance.updatedAt.toISOString(),
  };
}

export function toDecision(decision: Decision) {
  return {
    id: decision.id,
    projectId: decision.projectId,
    workflowInstanceId: decision.workflowInstanceId,
    workItemId: decision.workItemId,
    decisionType: decision.decisionType,
    title: decision.title,
    resourceType: decision.resourceType,
    resourceId: decision.resourceId,
    action: decision.action,
    requestedByPrincipalId: decision.requestedByPrincipalId,
    reason: decision.reason,
    payload: decision.payload ?? null,
    status: decision.status,
    resolutionNote: decision.resolutionNote,
    resolvedByPrincipalId: decision.resolvedByPrincipalId,
    resolvedAt: iso(decision.resolvedAt),
    expiresAt: iso(decision.expiresAt),
    createdAt: decision.createdAt.toISOString(),
    updatedAt: decision.updatedAt.toISOString(),
  };
}

/** Artifact metadata view. The server-side `storageKey` is never exposed. */
export function toArtifact(artifact: Artifact) {
  return {
    id: artifact.id,
    projectId: artifact.projectId,
    name: artifact.name,
    artifactType: artifact.artifactType,
    contentType: artifact.contentType,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    version: artifact.version,
    supersedesArtifactId: artifact.supersedesArtifactId ?? null,
    status: artifact.status,
    sourcePrincipalId: artifact.sourcePrincipalId,
    workItemId: artifact.workItemId ?? null,
    executionId: artifact.executionId ?? null,
    retentionUntil: iso(artifact.retentionUntil),
    availableAt: iso(artifact.availableAt),
    createdAt: artifact.createdAt.toISOString(),
    updatedAt: artifact.updatedAt.toISOString(),
  };
}
