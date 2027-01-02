import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ACK_MESSAGE_SCHEMAS,
  ACK_MESSAGE_SCHEMA_DEFAULT_VERSION,
  AUDIT_ACTIONS,
  MAX_MESSAGE_ARTIFACT_REFS,
  MAX_MESSAGE_PAYLOAD_BYTES,
  PERMISSIONS,
  type AckMessageIntent,
  type UnknownSchemaPolicy,
} from '@relayforge/ack-core';
import { ERROR_CODES } from '@relayforge/ack-api';
import type { AudienceSnapshot, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import { RateLimitService, positiveEnv } from '../common/rate-limit.service';
import type { AuthenticatedPrincipal } from '../common/auth-principal';
import {
  isActiveCollaborator,
  resolveChannelRecipientIds,
  resolveConversationRecipientIds,
} from '../common/collaborators';
import type { RequestContext } from '../common/decorators/current-principal.decorator';
import { IdempotencyService } from '../common/idempotency.service';
import { toAudienceDetail, toAudienceSummary, toMessage } from '../common/serializers';
import { OutboxService } from '../delivery/outbox.service';
import { PolicyService, type ProjectScope } from '../policy/policy.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AudienceSpecDto,
  CorrectAnnouncementDto,
  PublishAnnouncementDto,
} from '../channels/dto/channel.dto';
import type { ListMessagesQueryDto, SendMessageDto } from './dto/message.dto';
import { MessageSchemaRegistry } from './schema-registry.service';

export type MessageView = ReturnType<typeof toMessage>;
export type AudienceSummaryView = ReturnType<typeof toAudienceSummary>;
export type AudienceDetailView = ReturnType<typeof toAudienceDetail>;

export interface MessagePage {
  items: MessageView[];
  limit: number;
  offset: number;
  total: number;
}

export interface PublishedAnnouncement {
  message: MessageView;
  audience: AudienceSummaryView;
}

interface EnvelopeInput {
  schema?: string;
  schemaVersion?: string;
  payload: Record<string, unknown>;
  artifactRefs?: string[];
  correlationId?: string;
  causationId?: string;
}

type PersistedMessage = Prisma.MessageGetPayload<{ include: { artifacts: true } }>;

interface PreparedEnvelope {
  intent: AckMessageIntent;
  schema: string;
  schemaVersion: string;
  payload: Record<string, unknown>;
  artifactRefs: string[];
  correlationId: string | null;
  causationId: string | null;
  schemaRegistered: boolean;
}

interface PersistTarget {
  projectId: string;
  conversationId?: string;
  channelId?: string;
  threadId?: string;
  senderPrincipalId: string;
  correctsMessageId?: string;
}

const DEFAULT_PAGE_SIZE = 50;

/**
 * Messaging (M2-04) and announcements (M2-03) share one envelope writer.
 * Messages are append-only: there are no update/delete paths and the database
 * rejects UPDATE/DELETE on `messages` (trigger `messages_immutable`).
 * Corrections are new messages carrying `correctsMessageId`.
 */
@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
    private readonly registry: MessageSchemaRegistry,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /**
   * Runs a message-producing mutation with optional Idempotency-Key semantics.
   * The mutation and its idempotency record commit in one transaction; a replay
   * with the same key returns the original response without side effects.
   */
  private async assertSessionOpen(conversationId: string): Promise<void> {
    const session = await this.prisma.collaborationSession.findUnique({
      where: { conversationId },
      select: { status: true },
    });
    if (session && session.status !== 'OPEN') {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Collaboration session is closed');
    }
  }

  private async writeWithIdempotency<T>(input: {
    actor: AuthenticatedPrincipal;
    scope: string;
    rawKey: string | undefined;
    requestHashInput: unknown;
    responseStatus: number;
    handler: (tx: Prisma.TransactionClient) => Promise<{ result: T; response: unknown }>;
  }): Promise<T> {
    const key = this.idempotency.normalizeKey(input.rawKey);
    const requestHash = this.idempotency.hashRequest(input.requestHashInput);
    return this.idempotency.execute<T>({
      actor: input.actor,
      scope: input.scope,
      key,
      requestHash,
      responseStatus: input.responseStatus,
      handler: input.handler,
    });
  }

  listSchemas() {
    return this.registry.list();
  }

  private unknownSchemaPolicy(): UnknownSchemaPolicy {
    const configured = process.env.MESSAGE_UNKNOWN_SCHEMA_POLICY;
    return configured === 'REJECT' ? 'REJECT' : 'STORE_OPAQUE';
  }

  private async prepareEnvelope(
    actor: AuthenticatedPrincipal,
    projectId: string,
    organizationId: string,
    intent: AckMessageIntent,
    input: EnvelopeInput,
    ctx: RequestContext,
  ): Promise<PreparedEnvelope> {
    const payload = input.payload;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'payload must be a JSON object',
      );
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    if (serializedBytes > MAX_MESSAGE_PAYLOAD_BYTES) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `payload exceeds the ${MAX_MESSAGE_PAYLOAD_BYTES} byte limit`,
      );
    }
    const artifactRefs = [...new Set(input.artifactRefs ?? [])];
    if (artifactRefs.length > MAX_MESSAGE_ARTIFACT_REFS) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `At most ${MAX_MESSAGE_ARTIFACT_REFS} artifact references are allowed`,
      );
    }
    const schema = (input.schema ?? ACK_MESSAGE_SCHEMAS.TEXT).trim();
    if (schema.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'schema must not be blank',
      );
    }
    const schemaVersion = (input.schemaVersion ?? ACK_MESSAGE_SCHEMA_DEFAULT_VERSION).trim();
    if (schemaVersion.length === 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'schemaVersion must not be blank',
      );
    }
    const definition = this.registry.resolve(schema, schemaVersion);
    let schemaRegistered = false;
    if (definition) {
      const issues = definition.validate(payload);
      if (issues.length > 0) {
        await this.audit.record({
          organizationId,
          projectId,
          actorPrincipalId: actor.principalId,
          actorKind: actor.kind,
          action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID,
          outcome: 'FAILURE',
          requestId: ctx.requestId,
          metadata: { schema, schemaVersion, issues },
        });
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'Message payload does not satisfy its registered schema',
          { issues },
        );
      }
      schemaRegistered = true;
    } else if (this.unknownSchemaPolicy() === 'REJECT') {
      await this.audit.record({
        organizationId,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.MESSAGE_SCHEMA_INVALID,
        outcome: 'FAILURE',
        requestId: ctx.requestId,
        metadata: { schema, schemaVersion, reason: 'UNKNOWN_SCHEMA_REJECTED' },
      });
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Message schema is not registered',
      );
    }
    return {
      intent,
      schema,
      schemaVersion,
      payload,
      artifactRefs,
      correlationId: input.correlationId ?? null,
      causationId: input.causationId ?? null,
      schemaRegistered,
    };
  }

  /**
   * M5: message artifact references must resolve to AVAILABLE artifacts in the
   * same project that the sender may read (project scope + resource ACL). The
   * check runs inside the write transaction so a rejected reference cannot
   * leave a message, outbox event or idempotency record behind.
   */
  private async assertUsableArtifacts(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedPrincipal,
    projectId: string,
    artifactRefs: string[],
  ): Promise<void> {
    if (artifactRefs.length === 0) return;
    const rows = await tx.artifact.findMany({
      where: { id: { in: artifactRefs }, projectId, status: 'AVAILABLE' },
      select: { id: true },
    });
    const allowed = await this.policy.filterAllowedResources(
      projectId,
      'artifact',
      rows.map((row) => row.id),
      PERMISSIONS.ARTIFACT_READ,
      actor.principalId,
    );
    const invalid = artifactRefs.filter((id) => !allowed.has(id));
    if (invalid.length > 0) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'artifactRefs must reference available artifacts in this project that the sender may read',
        { artifactIds: invalid },
      );
    }
  }

  private async persistMessage(
    tx: Prisma.TransactionClient,
    prepared: PreparedEnvelope,
    target: PersistTarget,
    actor: AuthenticatedPrincipal,
    organizationId: string,
    ctx: RequestContext,
    auditAction: string,
    auditMetadata?: Record<string, unknown>,
  ): Promise<PersistedMessage> {
    await this.assertUsableArtifacts(tx, actor, target.projectId, prepared.artifactRefs);
    const message = await tx.message.create({
      data: {
        projectId: target.projectId,
        conversationId: target.conversationId ?? null,
        channelId: target.channelId ?? null,
        threadId: target.threadId ?? null,
        senderPrincipalId: target.senderPrincipalId,
        intent: prepared.intent,
        schema: prepared.schema,
        schemaVersion: prepared.schemaVersion,
        payload: prepared.payload as Prisma.InputJsonValue,
        schemaRegistered: prepared.schemaRegistered,
        correlationId: prepared.correlationId,
        causationId: prepared.causationId,
        correctsMessageId: target.correctsMessageId ?? null,
        ...(prepared.artifactRefs.length > 0
          ? {
              artifacts: {
                create: prepared.artifactRefs.map((artifactId) => ({
                  projectId: target.projectId,
                  artifactId,
                })),
              },
            }
          : {}),
      },
      include: { artifacts: true },
    });
    if (!prepared.schemaRegistered) {
      await this.audit.record({
        client: tx,
        organizationId,
        projectId: target.projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.MESSAGE_SCHEMA_UNRECOGNIZED,
        resourceType: 'message',
        resourceId: message.id,
        outcome: 'SUCCESS',
        requestId: ctx.requestId,
        metadata: { schema: prepared.schema, schemaVersion: prepared.schemaVersion },
      });
    }
    await this.audit.record({
      client: tx,
      organizationId,
      projectId: target.projectId,
      actorPrincipalId: actor.principalId,
      actorKind: actor.kind,
      action: auditAction,
      resourceType: 'message',
      resourceId: message.id,
      outcome: 'SUCCESS',
      requestId: ctx.requestId,
      metadata: auditMetadata ?? null,
    });
    return message;
  }

  async sendToConversation(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    dto: SendMessageDto,
    ctx: RequestContext,
    idempotencyKey?: string,
  ): Promise<MessageView> {
    const access = await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.MESSAGE_SEND,
      ctx,
      { requireMember: true },
    );
    await this.assertSessionOpen(conversationId);
    const prepared = await this.prepareEnvelope(
      actor,
      projectId,
      access.scope.organization.id,
      dto.intent,
      dto,
      ctx,
    );
    return this.writeWithIdempotency<MessageView>({
      actor,
      scope: 'POST /projects/:projectId/conversations/:conversationId/messages',
      rawKey: idempotencyKey,
      requestHashInput: { projectId, conversationId, dto },
      responseStatus: 201,
      handler: async (tx) => {
        const message = await this.persistMessage(
          tx,
          prepared,
          { projectId, conversationId, senderPrincipalId: actor.principalId },
          actor,
          access.scope.organization.id,
          ctx,
          AUDIT_ACTIONS.MESSAGE_SENT,
          { target: 'conversation', conversationId },
        );
        const recipients = await resolveConversationRecipientIds(tx, {
          projectId,
          conversationId,
          senderPrincipalId: actor.principalId,
          at: message.createdAt,
        });
        await this.outbox.enqueueMessageDispatch(tx, {
          projectId,
          messageId: message.id,
          recipientPrincipalIds: recipients,
        });
        const view = toMessage(message);
        return { result: view, response: view };
      },
    });
  }

  async sendToChannel(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    dto: SendMessageDto,
    ctx: RequestContext,
    idempotencyKey?: string,
  ): Promise<MessageView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.MESSAGE_SEND,
      ctx,
    );
    if (access.channel.type === 'ANNOUNCEMENT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Announcements must be published through the announcement endpoint',
      );
    }
    const prepared = await this.prepareEnvelope(
      actor,
      projectId,
      access.scope.organization.id,
      dto.intent,
      dto,
      ctx,
    );
    return this.writeWithIdempotency<MessageView>({
      actor,
      scope: 'POST /projects/:projectId/channels/:channelId/messages',
      rawKey: idempotencyKey,
      requestHashInput: { projectId, channelId, dto },
      responseStatus: 201,
      handler: async (tx) => {
        const message = await this.persistMessage(
          tx,
          prepared,
          { projectId, channelId, senderPrincipalId: actor.principalId },
          actor,
          access.scope.organization.id,
          ctx,
          AUDIT_ACTIONS.MESSAGE_SENT,
          { target: 'channel', channelId },
        );
        const recipients = await resolveChannelRecipientIds(tx, {
          projectId,
          channelId,
          senderPrincipalId: actor.principalId,
        });
        await this.outbox.enqueueMessageDispatch(tx, {
          projectId,
          messageId: message.id,
          recipientPrincipalIds: recipients,
        });
        const view = toMessage(message);
        return { result: view, response: view };
      },
    });
  }

  private paginate(query: ListMessagesQueryDto): { limit: number; offset: number } {
    return { limit: query.limit ?? DEFAULT_PAGE_SIZE, offset: query.offset ?? 0 };
  }

  async listConversationMessages(
    actor: AuthenticatedPrincipal,
    projectId: string,
    conversationId: string,
    query: ListMessagesQueryDto,
    ctx: RequestContext,
  ): Promise<MessagePage> {
    const access = await this.policy.requireConversation(
      actor,
      projectId,
      conversationId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
      { requireMember: true },
    );
    const { limit, offset } = this.paginate(query);
    const membership = access.membership;
    const where: Prisma.MessageWhereInput = {
      projectId,
      conversationId,
      threadId: null,
      ...(membership ? { createdAt: { gte: membership.joinedAt } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.message.findMany({
        where,
        include: { artifacts: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.message.count({ where }),
    ]);
    return { items: items.map(toMessage), limit, offset, total };
  }

  async listChannelMessages(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    query: ListMessagesQueryDto,
    ctx: RequestContext,
  ): Promise<MessagePage> {
    await this.policy.requireChannel(actor, projectId, channelId, PERMISSIONS.MESSAGE_READ, ctx);
    const { limit, offset } = this.paginate(query);
    const where: Prisma.MessageWhereInput = { projectId, channelId, threadId: null };
    const [items, total] = await Promise.all([
      this.prisma.message.findMany({
        where,
        include: { artifacts: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.message.count({ where }),
    ]);
    return { items: items.map(toMessage), limit, offset, total };
  }

  async getMessage(
    actor: AuthenticatedPrincipal,
    projectId: string,
    messageId: string,
    ctx: RequestContext,
  ): Promise<MessageView> {
    const access = await this.policy.requireMessageAccess(
      actor,
      projectId,
      messageId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    const message = await this.prisma.message.findUnique({
      where: { id: access.message.id },
      include: { artifacts: true },
    });
    return toMessage(message ?? access.message);
  }

  async listReplies(
    actor: AuthenticatedPrincipal,
    projectId: string,
    messageId: string,
    query: ListMessagesQueryDto,
    ctx: RequestContext,
  ): Promise<MessagePage> {
    const access = await this.policy.requireMessageAccess(
      actor,
      projectId,
      messageId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    const root = access.message;
    if (root.threadId !== null) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Replies cannot be nested; target the thread root message',
      );
    }
    const { limit, offset } = this.paginate(query);
    const thread = await this.prisma.thread.findUnique({ where: { rootMessageId: root.id } });
    if (!thread) {
      return { items: [], limit, offset, total: 0 };
    }
    const where: Prisma.MessageWhereInput = {
      projectId,
      threadId: thread.id,
      ...(access.conversationMembership
        ? { createdAt: { gte: access.conversationMembership.joinedAt } }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.message.findMany({
        where,
        include: { artifacts: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.message.count({ where }),
    ]);
    return { items: items.map(toMessage), limit, offset, total };
  }

  async reply(
    actor: AuthenticatedPrincipal,
    projectId: string,
    messageId: string,
    dto: SendMessageDto,
    ctx: RequestContext,
    idempotencyKey?: string,
  ): Promise<MessageView> {
    const access = await this.policy.requireMessageAccess(
      actor,
      projectId,
      messageId,
      PERMISSIONS.MESSAGE_SEND,
      ctx,
    );
    const root = access.message;
    if (root.threadId !== null) {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Replies cannot be nested; target the thread root message',
      );
    }
    if (access.channel?.type === 'ANNOUNCEMENT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Announcement channels do not accept thread replies',
      );
    }
    if (root.conversationId) {
      await this.assertSessionOpen(root.conversationId);
    }
    const prepared = await this.prepareEnvelope(
      actor,
      projectId,
      access.organizationId,
      dto.intent,
      dto,
      ctx,
    );
    return this.writeWithIdempotency<MessageView>({
      actor,
      scope: 'POST /projects/:projectId/messages/:messageId/replies',
      rawKey: idempotencyKey,
      requestHashInput: { projectId, messageId, dto },
      responseStatus: 201,
      handler: async (tx) => {
        const thread = await tx.thread.upsert({
          where: { rootMessageId: root.id },
          create: {
            projectId,
            conversationId: root.conversationId,
            channelId: root.channelId,
            rootMessageId: root.id,
            createdByPrincipalId: actor.principalId,
          },
          update: {},
        });
        const message = await this.persistMessage(
          tx,
          prepared,
          {
            projectId,
            ...(root.conversationId ? { conversationId: root.conversationId } : {}),
            ...(root.channelId ? { channelId: root.channelId } : {}),
            threadId: thread.id,
            senderPrincipalId: actor.principalId,
          },
          actor,
          access.organizationId,
          ctx,
          AUDIT_ACTIONS.MESSAGE_SENT,
          {
            target: root.conversationId ? 'conversation' : 'channel',
            threadRootMessageId: root.id,
            threadId: thread.id,
          },
        );
        const recipients = root.conversationId
          ? await resolveConversationRecipientIds(tx, {
              projectId,
              conversationId: root.conversationId,
              senderPrincipalId: actor.principalId,
              at: message.createdAt,
            })
          : await resolveChannelRecipientIds(tx, {
              projectId,
              channelId: root.channelId as string,
              senderPrincipalId: actor.principalId,
            });
        await this.outbox.enqueueMessageDispatch(tx, {
          projectId,
          messageId: message.id,
          recipientPrincipalIds: recipients,
        });
        const view = toMessage(message);
        return { result: view, response: view };
      },
    });
  }

  private async resolveAudience(
    actor: AuthenticatedPrincipal,
    scope: ProjectScope,
    channelId: string,
    spec: AudienceSpecDto,
    ctx: RequestContext,
  ): Promise<string[]> {
    if (spec.scope === 'TEAM') {
      if (!spec.teamId) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'audience.teamId is required for TEAM scope',
        );
      }
      const team = await this.prisma.team.findFirst({
        where: { id: spec.teamId, projectId: scope.project.id },
      });
      if (!team) {
        return await this.policy.resourceNotFound(actor, {
          organizationId: scope.organization.id,
          projectId: scope.project.id,
          resourceType: 'team',
          resourceId: spec.teamId,
          permission: PERMISSIONS.CHANNEL_PUBLISH,
          requestId: ctx.requestId,
        });
      }
      if (team.status !== 'ACTIVE') {
        throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Team is not active');
      }
      const candidates = await this.prisma.teamMembership.findMany({
        where: { teamId: team.id, projectId: scope.project.id },
        select: { principalId: true },
      });
      return this.activeProjectMemberIds(
        scope.project.id,
        candidates.map((candidate) => candidate.principalId),
      );
    }
    if (spec.scope === 'CHANNEL_MEMBERS') {
      const candidates = await this.prisma.channelMember.findMany({
        where: { channelId, status: 'ACTIVE' },
        select: { principalId: true },
      });
      return this.activeProjectMemberIds(
        scope.project.id,
        candidates.map((candidate) => candidate.principalId),
      );
    }
    // PROJECT_MEMBERS
    const memberships = await this.prisma.projectMembership.findMany({
      where: {
        projectId: scope.project.id,
        status: 'ACTIVE',
        principal: { status: 'ACTIVE' },
      },
      select: {
        principalId: true,
        principal: {
          select: { kind: true, status: true, agentRegistration: { select: { status: true } } },
        },
      },
      orderBy: { principalId: 'asc' },
    });
    return memberships
      .filter((membership) => isActiveCollaborator(membership.principal))
      .map((membership) => membership.principalId);
  }

  /** Intersects candidate principals with active project members and active principals. */
  private async activeProjectMemberIds(
    projectId: string,
    candidateIds: string[],
  ): Promise<string[]> {
    if (candidateIds.length === 0) return [];
    const memberships = await this.prisma.projectMembership.findMany({
      where: {
        projectId,
        status: 'ACTIVE',
        principalId: { in: [...new Set(candidateIds)] },
        principal: { status: 'ACTIVE' },
      },
      select: {
        principalId: true,
        principal: {
          select: { kind: true, status: true, agentRegistration: { select: { status: true } } },
        },
      },
      orderBy: { principalId: 'asc' },
    });
    return memberships
      .filter((membership) => isActiveCollaborator(membership.principal))
      .map((membership) => membership.principalId);
  }

  private async createAnnouncement(
    tx: Prisma.TransactionClient,
    input: {
      actor: AuthenticatedPrincipal;
      projectId: string;
      channelId: string;
      organizationId: string;
      prepared: PreparedEnvelope;
      audienceSpec: {
        scope: 'PROJECT_MEMBERS' | 'TEAM' | 'CHANNEL_MEMBERS';
        teamId: string | null;
      };
      audiencePrincipalIds: string[];
      correctsMessageId?: string;
      ctx: RequestContext;
      auditAction: string;
      auditMetadata: Record<string, unknown>;
    },
  ): Promise<{ message: PersistedMessage; snapshot: AudienceSnapshot }> {
    const message = await this.persistMessage(
      tx,
      input.prepared,
      {
        projectId: input.projectId,
        channelId: input.channelId,
        senderPrincipalId: input.actor.principalId,
        ...(input.correctsMessageId ? { correctsMessageId: input.correctsMessageId } : {}),
      },
      input.actor,
      input.organizationId,
      input.ctx,
      input.auditAction,
      input.auditMetadata,
    );
    const snapshot = await tx.audienceSnapshot.create({
      data: {
        projectId: input.projectId,
        channelId: input.channelId,
        messageId: message.id,
        scope: input.audienceSpec.scope,
        teamId: input.audienceSpec.teamId,
        resolvedByPrincipalId: input.actor.principalId,
        memberCount: input.audiencePrincipalIds.length,
        ...(input.audiencePrincipalIds.length > 0
          ? {
              members: {
                create: input.audiencePrincipalIds.map((principalId) => ({
                  projectId: input.projectId,
                  principalId,
                })),
              },
            }
          : {}),
      },
    });
    return { message, snapshot };
  }

  async publishAnnouncement(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    dto: PublishAnnouncementDto,
    ctx: RequestContext,
    idempotencyKey?: string,
  ): Promise<PublishedAnnouncement> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_PUBLISH,
      ctx,
    );
    if (access.channel.type !== 'ANNOUNCEMENT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Announcements can only be published to ANNOUNCEMENT channels',
      );
    }
    const announcementLimit = positiveEnv('ANNOUNCEMENT_RATE_LIMIT_MAX', 20);
    const announcementWindow = positiveEnv('ANNOUNCEMENT_RATE_LIMIT_WINDOW_SECONDS', 60);
    const announcementRate = await this.rateLimit.consume(
      RateLimitService.opaqueKey('announcement:channel', actor.principalId, channelId),
      announcementLimit,
      announcementWindow,
    );
    if (!announcementRate.allowed) {
      await this.audit.record({
        organizationId: access.scope.organization.id,
        projectId,
        actorPrincipalId: actor.principalId,
        actorKind: actor.kind,
        action: AUDIT_ACTIONS.ANNOUNCEMENT_RATE_LIMITED,
        resourceType: 'channel',
        resourceId: channelId,
        outcome: 'DENIED',
        requestId: ctx.requestId,
        metadata: {
          limit: announcementLimit,
          windowSeconds: announcementWindow,
          retryAfterSeconds: announcementRate.retryAfterSeconds,
        },
      });
      throw apiError(
        HttpStatus.TOO_MANY_REQUESTS,
        ERROR_CODES.TOO_MANY_REQUESTS,
        'Announcement rate limit exceeded, try again later',
        { retryAfterSeconds: announcementRate.retryAfterSeconds },
      );
    }
    const prepared = await this.prepareEnvelope(
      actor,
      projectId,
      access.scope.organization.id,
      'NOTIFY',
      dto,
      ctx,
    );
    const teamId = dto.audience.scope === 'TEAM' ? (dto.audience.teamId ?? null) : null;
    return this.writeWithIdempotency<PublishedAnnouncement>({
      actor,
      scope: 'POST /projects/:projectId/channels/:channelId/announcements',
      rawKey: idempotencyKey,
      requestHashInput: { projectId, channelId, dto },
      responseStatus: 201,
      handler: async (tx) => {
        // Resolve the audience inside the idempotency-protected transaction so
        // a replay never fails because a team changed after the first publish.
        const audiencePrincipalIds = await this.resolveAudience(
          actor,
          access.scope,
          channelId,
          dto.audience,
          ctx,
        );
        const result = await this.createAnnouncement(tx, {
          actor,
          projectId,
          channelId,
          organizationId: access.scope.organization.id,
          prepared,
          audienceSpec: { scope: dto.audience.scope, teamId },
          audiencePrincipalIds,
          ctx,
          auditAction: AUDIT_ACTIONS.ANNOUNCEMENT_PUBLISHED,
          auditMetadata: {
            audienceScope: dto.audience.scope,
            teamId,
            memberCount: audiencePrincipalIds.length,
          },
        });
        await this.outbox.enqueueMessageDispatch(tx, {
          projectId,
          messageId: result.message.id,
          recipientPrincipalIds: audiencePrincipalIds.filter(
            (principalId) => principalId !== actor.principalId,
          ),
        });
        const view: PublishedAnnouncement = {
          message: toMessage(result.message),
          audience: toAudienceSummary(result.snapshot),
        };
        return { result: view, response: view };
      },
    });
  }

  async correctAnnouncement(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    messageId: string,
    dto: CorrectAnnouncementDto,
    ctx: RequestContext,
    idempotencyKey?: string,
  ): Promise<PublishedAnnouncement> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.CHANNEL_PUBLISH,
      ctx,
    );
    if (access.channel.type !== 'ANNOUNCEMENT') {
      throw apiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Announcements can only be published to ANNOUNCEMENT channels',
      );
    }
    const original = await this.prisma.message.findFirst({
      where: { id: messageId, projectId, channelId },
      include: { audience: true },
    });
    if (!original) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: access.scope.organization.id,
        projectId,
        resourceType: 'message',
        resourceId: messageId,
        permission: PERMISSIONS.CHANNEL_PUBLISH,
        requestId: ctx.requestId,
      });
    }
    const originalAudience = original.audience;
    if (!originalAudience) {
      throw apiError(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Message is not an announcement');
    }
    const prepared = await this.prepareEnvelope(
      actor,
      projectId,
      access.scope.organization.id,
      'NOTIFY',
      dto,
      ctx,
    );
    const audienceSpec = {
      scope: originalAudience.scope,
      ...(originalAudience.teamId ? { teamId: originalAudience.teamId } : {}),
    };
    return this.writeWithIdempotency<PublishedAnnouncement>({
      actor,
      scope: 'POST /projects/:projectId/channels/:channelId/announcements/:messageId/corrections',
      rawKey: idempotencyKey,
      requestHashInput: { projectId, channelId, messageId, dto },
      responseStatus: 201,
      handler: async (tx) => {
        const audiencePrincipalIds = await this.resolveAudience(
          actor,
          access.scope,
          channelId,
          audienceSpec,
          ctx,
        );
        const result = await this.createAnnouncement(tx, {
          actor,
          projectId,
          channelId,
          organizationId: access.scope.organization.id,
          prepared,
          audienceSpec: {
            scope: originalAudience.scope,
            teamId: originalAudience.teamId,
          },
          audiencePrincipalIds,
          correctsMessageId: original.id,
          ctx,
          auditAction: AUDIT_ACTIONS.MESSAGE_CORRECTED,
          auditMetadata: {
            originalMessageId: original.id,
            audienceScope: originalAudience.scope,
            teamId: originalAudience.teamId,
            memberCount: audiencePrincipalIds.length,
          },
        });
        await this.outbox.enqueueMessageDispatch(tx, {
          projectId,
          messageId: result.message.id,
          recipientPrincipalIds: audiencePrincipalIds.filter(
            (principalId) => principalId !== actor.principalId,
          ),
        });
        const view: PublishedAnnouncement = {
          message: toMessage(result.message),
          audience: toAudienceSummary(result.snapshot),
        };
        return { result: view, response: view };
      },
    });
  }

  async getAudience(
    actor: AuthenticatedPrincipal,
    projectId: string,
    channelId: string,
    messageId: string,
    ctx: RequestContext,
  ): Promise<AudienceDetailView> {
    const access = await this.policy.requireChannel(
      actor,
      projectId,
      channelId,
      PERMISSIONS.MESSAGE_READ,
      ctx,
    );
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, projectId, channelId },
    });
    if (!message) {
      return await this.policy.resourceNotFound(actor, {
        organizationId: access.scope.organization.id,
        projectId,
        resourceType: 'message',
        resourceId: messageId,
        permission: PERMISSIONS.MESSAGE_READ,
        requestId: ctx.requestId,
      });
    }
    const snapshot = await this.prisma.audienceSnapshot.findUnique({
      where: { messageId },
      include: {
        members: {
          include: { principal: true },
          orderBy: { principalId: 'asc' },
        },
      },
    });
    if (!snapshot) {
      throw apiError(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Audience snapshot not found');
    }
    return toAudienceDetail(
      snapshot,
      snapshot.members.map((member) => ({
        principalId: member.principalId,
        principal: member.principal,
      })),
    );
  }
}
