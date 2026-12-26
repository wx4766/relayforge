import type { Prisma } from '@prisma/client';

/** Shape needed to decide whether a principal can collaborate right now. */
export interface CollaboratorPrincipal {
  kind: string;
  status: string;
  agentRegistration: { status: string } | null;
}

/**
 * Audience fan-out and collaboration membership only target collaborators who
 * can actually act: an ACTIVE human principal or an ACTIVE agent whose
 * registration is ACTIVE. Suspended or revoked agents stay project members but
 * leave audiences, conversation/channel recipient lists and delivery fan-out.
 */
export function isActiveCollaborator(principal: CollaboratorPrincipal): boolean {
  if (principal.status !== 'ACTIVE') return false;
  if (principal.kind !== 'AGENT') return true;
  return principal.agentRegistration?.status === 'ACTIVE';
}

const principalSelect = {
  kind: true,
  status: true,
  agentRegistration: { select: { status: true } },
} as const;

/**
 * Recipients for a conversation message, frozen at send time: active members
 * whose membership started no later than the message, who are still active
 * project members and active collaborators. The sender is excluded.
 */
export async function resolveConversationRecipientIds(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    conversationId: string;
    senderPrincipalId: string;
    at: Date;
  },
): Promise<string[]> {
  const rows = await tx.conversationMember.findMany({
    where: {
      conversationId: input.conversationId,
      projectId: input.projectId,
      status: 'ACTIVE',
      joinedAt: { lte: input.at },
      principalId: { not: input.senderPrincipalId },
      principal: {
        status: 'ACTIVE',
        projectMemberships: {
          some: { projectId: input.projectId, status: 'ACTIVE' },
        },
      },
    },
    select: { principalId: true, principal: { select: principalSelect } },
    orderBy: { principalId: 'asc' },
  });
  return rows
    .filter((row) => isActiveCollaborator(row.principal))
    .map((row) => row.principalId)
    .sort();
}

/**
 * Recipients for a non-announcement channel message: active channel members
 * plus active channel subscribers, minus the sender. All recipients must still
 * be active project members and active collaborators. Frozen at send time.
 */
export async function resolveChannelRecipientIds(
  tx: Prisma.TransactionClient,
  input: { projectId: string; channelId: string; senderPrincipalId: string },
): Promise<string[]> {
  const [members, subscribers] = await Promise.all([
    tx.channelMember.findMany({
      where: {
        channelId: input.channelId,
        projectId: input.projectId,
        status: 'ACTIVE',
        principalId: { not: input.senderPrincipalId },
      },
      select: { principalId: true },
    }),
    tx.subscription.findMany({
      where: {
        channelId: input.channelId,
        projectId: input.projectId,
        principalId: { not: input.senderPrincipalId },
      },
      select: { principalId: true },
    }),
  ]);
  const candidateIds = [
    ...new Set([...members, ...subscribers].map((row) => row.principalId)),
  ].sort();
  if (candidateIds.length === 0) return [];
  const principals = await tx.principal.findMany({
    where: {
      id: { in: candidateIds },
      status: 'ACTIVE',
      projectMemberships: { some: { projectId: input.projectId, status: 'ACTIVE' } },
    },
    select: { id: true, ...principalSelect },
    orderBy: { id: 'asc' },
  });
  return principals
    .filter((principal) => isActiveCollaborator(principal))
    .map((principal) => principal.id)
    .sort();
}

/**
 * Re-validates frozen recipient candidates at dispatch time, so a delivery is
 * never created for a principal whose access was revoked between send and
 * fan-out. Announcement recipients must still be members of the frozen
 * audience snapshot; private-channel recipients must still be channel members;
 * conversation recipients must still be active members able to see the message.
 */
export async function filterAuthorizedRecipients(
  tx: Prisma.TransactionClient,
  message: {
    id: string;
    projectId: string;
    conversationId: string | null;
    channelId: string | null;
    senderPrincipalId: string;
    createdAt: Date;
  },
  candidateIds: string[],
): Promise<string[]> {
  const unique = [...new Set(candidateIds)].filter((id) => id !== message.senderPrincipalId).sort();
  if (unique.length === 0) return [];

  const activePrincipals = await tx.principal.findMany({
    where: {
      id: { in: unique },
      status: 'ACTIVE',
      projectMemberships: { some: { projectId: message.projectId, status: 'ACTIVE' } },
    },
    select: { id: true, ...principalSelect },
    orderBy: { id: 'asc' },
  });
  let allowed = activePrincipals
    .filter((principal) => isActiveCollaborator(principal))
    .map((principal) => principal.id);

  if (message.conversationId) {
    const members = await tx.conversationMember.findMany({
      where: {
        conversationId: message.conversationId,
        status: 'ACTIVE',
        principalId: { in: allowed },
        joinedAt: { lte: message.createdAt },
      },
      select: { principalId: true },
    });
    const memberIds = new Set(members.map((member) => member.principalId));
    allowed = allowed.filter((id) => memberIds.has(id));
  } else if (message.channelId) {
    const channel = await tx.channel.findUnique({ where: { id: message.channelId } });
    if (!channel || channel.status !== 'ACTIVE' || channel.projectId !== message.projectId) {
      return [];
    }
    if (channel.type === 'PROJECT_PRIVATE') {
      const members = await tx.channelMember.findMany({
        where: {
          channelId: channel.id,
          status: 'ACTIVE',
          principalId: { in: allowed },
        },
        select: { principalId: true },
      });
      const memberIds = new Set(members.map((member) => member.principalId));
      allowed = allowed.filter((id) => memberIds.has(id));
    } else if (channel.type === 'ANNOUNCEMENT') {
      const snapshot = await tx.audienceSnapshot.findUnique({
        where: { messageId: message.id },
        include: { members: { select: { principalId: true } } },
      });
      if (!snapshot) return [];
      const audienceIds = new Set(snapshot.members.map((member) => member.principalId));
      allowed = allowed.filter((id) => audienceIds.has(id));
    }
  }
  return allowed.sort();
}
