import type {
  AgentRegistration,
  AudienceSnapshot,
  Channel,
  ChannelMember,
  Conversation,
  ConversationMember,
  Delivery,
  InboxEntry,
  Message,
  OrganizationMembership,
  Principal,
  Project,
  ProjectMembership,
  Subscription,
  Team,
  TeamMembership,
} from '@prisma/client';
import {
  AGENT_ONLINE_WINDOW_MULTIPLIER,
  type PrincipalKind,
  type PrincipalStatus,
} from '@relayforge/ack-core';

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
  const onlineWindowSeconds =
    registration.heartbeatIntervalSeconds * AGENT_ONLINE_WINDOW_MULTIPLIER;
  const lastHeartbeatMs = registration.lastHeartbeatAt?.getTime() ?? null;
  const online =
    registration.status === 'ACTIVE' &&
    lastHeartbeatMs !== null &&
    now - lastHeartbeatMs <= onlineWindowSeconds * 1000;
  const capabilities = Array.isArray(registration.capabilities)
    ? (registration.capabilities as unknown as AgentCapability[])
    : [];
  const presence: AgentPresence = {
    online,
    lastHeartbeatAt: iso(registration.lastHeartbeatAt),
    onlineWindowSeconds,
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
