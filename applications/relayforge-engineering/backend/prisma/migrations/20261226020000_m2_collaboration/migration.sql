-- M2 Collaboration (Agent Registry metadata, Conversation, Channel, Message, Thread,
-- Audience Snapshot). Additive only: new enum types, new tables, nullable/defaulted
-- columns on agent_registrations and idempotent seed rows for the M2 permission catalog.
-- Rollback strategy: forward-fix with a new migration (no DROP / type narrowing).

-- CreateEnum
CREATE TYPE "ConversationType" AS ENUM ('DIRECT', 'GROUP');

-- CreateEnum
CREATE TYPE "ConversationMemberRole" AS ENUM ('OWNER', 'MEMBER');

-- CreateEnum
CREATE TYPE "ConversationMemberStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "ChannelType" AS ENUM ('PROJECT_PUBLIC', 'PROJECT_PRIVATE', 'ANNOUNCEMENT');

-- CreateEnum
CREATE TYPE "ChannelStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "ChannelMemberRole" AS ENUM ('OWNER', 'MEMBER');

-- CreateEnum
CREATE TYPE "ChannelMemberStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "MessageIntent" AS ENUM ('REQUEST', 'RESPONSE', 'NOTIFY', 'HANDOFF', 'CLARIFICATION', 'APPROVAL_REQUEST', 'DECISION', 'ARTIFACT_PUBLISHED');

-- CreateEnum
CREATE TYPE "AudienceScope" AS ENUM ('PROJECT_MEMBERS', 'TEAM', 'CHANNEL_MEMBERS');

-- AlterTable
ALTER TABLE "agent_registrations" ADD COLUMN     "capabilities" JSONB,
ADD COLUMN     "heartbeat_interval_seconds" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "last_heartbeat_at" TIMESTAMP(3),
ADD COLUMN     "runtime_type" TEXT NOT NULL DEFAULT 'generic',
ADD COLUMN     "runtime_version" TEXT,
ADD COLUMN     "suspended_at" TIMESTAMP(3),
ADD COLUMN     "version" TEXT NOT NULL DEFAULT '0.1.0';

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "type" "ConversationType" NOT NULL,
    "title" TEXT,
    "direct_key" TEXT,
    "created_by_principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_members" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "role" "ConversationMemberRole" NOT NULL DEFAULT 'MEMBER',
    "status" "ConversationMemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channels" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "type" "ChannelType" NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "ChannelStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_members" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "role" "ChannelMemberRole" NOT NULL DEFAULT 'MEMBER',
    "status" "ChannelMemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "threads" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "conversation_id" UUID,
    "channel_id" UUID,
    "root_message_id" UUID NOT NULL,
    "created_by_principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "conversation_id" UUID,
    "channel_id" UUID,
    "thread_id" UUID,
    "sender_principal_id" UUID NOT NULL,
    "intent" "MessageIntent" NOT NULL,
    "schema" TEXT NOT NULL,
    "schema_version" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "schema_registered" BOOLEAN NOT NULL DEFAULT true,
    "correlation_id" UUID,
    "causation_id" UUID,
    "corrects_message_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_artifacts" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "artifact_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audience_snapshots" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "scope" "AudienceScope" NOT NULL,
    "team_id" UUID,
    "resolved_by_principal_id" UUID NOT NULL,
    "member_count" INTEGER NOT NULL,
    "resolved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audience_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audience_snapshot_members" (
    "id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,

    CONSTRAINT "audience_snapshot_members_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "conversations_direct_key_key" ON "conversations"("direct_key");

-- CreateIndex
CREATE INDEX "conversations_project_id_created_at_idx" ON "conversations"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "conversations_project_id_type_idx" ON "conversations"("project_id", "type");

-- CreateIndex
CREATE INDEX "conversation_members_project_id_principal_id_status_idx" ON "conversation_members"("project_id", "principal_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_members_conversation_id_principal_id_key" ON "conversation_members"("conversation_id", "principal_id");

-- CreateIndex
CREATE INDEX "channels_project_id_type_status_idx" ON "channels"("project_id", "type", "status");

-- CreateIndex
CREATE UNIQUE INDEX "channels_project_id_slug_key" ON "channels"("project_id", "slug");

-- CreateIndex
CREATE INDEX "channel_members_project_id_principal_id_status_idx" ON "channel_members"("project_id", "principal_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "channel_members_channel_id_principal_id_key" ON "channel_members"("channel_id", "principal_id");

-- CreateIndex
CREATE INDEX "subscriptions_project_id_principal_id_idx" ON "subscriptions"("project_id", "principal_id");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_channel_id_principal_id_key" ON "subscriptions"("channel_id", "principal_id");

-- CreateIndex
CREATE UNIQUE INDEX "threads_root_message_id_key" ON "threads"("root_message_id");

-- CreateIndex
CREATE INDEX "threads_project_id_idx" ON "threads"("project_id");

-- CreateIndex
CREATE INDEX "messages_project_id_conversation_id_created_at_idx" ON "messages"("project_id", "conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_project_id_channel_id_created_at_idx" ON "messages"("project_id", "channel_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_thread_id_created_at_idx" ON "messages"("thread_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_corrects_message_id_idx" ON "messages"("corrects_message_id");

-- CreateIndex
CREATE INDEX "message_artifacts_project_id_artifact_id_idx" ON "message_artifacts"("project_id", "artifact_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_artifacts_message_id_artifact_id_key" ON "message_artifacts"("message_id", "artifact_id");

-- CreateIndex
CREATE UNIQUE INDEX "audience_snapshots_message_id_key" ON "audience_snapshots"("message_id");

-- CreateIndex
CREATE INDEX "audience_snapshots_project_id_channel_id_idx" ON "audience_snapshots"("project_id", "channel_id");

-- CreateIndex
CREATE INDEX "audience_snapshot_members_project_id_principal_id_idx" ON "audience_snapshot_members"("project_id", "principal_id");

-- CreateIndex
CREATE UNIQUE INDEX "audience_snapshot_members_snapshot_id_principal_id_key" ON "audience_snapshot_members"("snapshot_id", "principal_id");

-- CreateIndex
CREATE INDEX "agent_registrations_status_last_heartbeat_at_idx" ON "agent_registrations"("status", "last_heartbeat_at");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "threads" ADD CONSTRAINT "threads_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "threads" ADD CONSTRAINT "threads_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "threads" ADD CONSTRAINT "threads_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "threads" ADD CONSTRAINT "threads_root_message_id_fkey" FOREIGN KEY ("root_message_id") REFERENCES "messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "threads" ADD CONSTRAINT "threads_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_principal_id_fkey" FOREIGN KEY ("sender_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_corrects_message_id_fkey" FOREIGN KEY ("corrects_message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_artifacts" ADD CONSTRAINT "message_artifacts_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_artifacts" ADD CONSTRAINT "message_artifacts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshots" ADD CONSTRAINT "audience_snapshots_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshots" ADD CONSTRAINT "audience_snapshots_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshots" ADD CONSTRAINT "audience_snapshots_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshots" ADD CONSTRAINT "audience_snapshots_resolved_by_principal_id_fkey" FOREIGN KEY ("resolved_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshot_members" ADD CONSTRAINT "audience_snapshot_members_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "audience_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshot_members" ADD CONSTRAINT "audience_snapshot_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audience_snapshot_members" ADD CONSTRAINT "audience_snapshot_members_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Seed reference data (idempotent): M2 permissions and role grants.
-- Must match PERMISSIONS / SYSTEM_ROLE_DEFINITIONS in packages/ack-core/src/index.ts.
-- ---------------------------------------------------------------------------

INSERT INTO "permissions" ("key", "description") VALUES
    ('ack.agent.read', 'Read agent registrations and presence'),
    ('ack.agent.manage', 'Update, suspend, resume or revoke agent registrations'),
    ('ack.conversation.read', 'Read conversations the principal is a member of'),
    ('ack.conversation.manage', 'Create conversations and manage conversation membership'),
    ('ack.channel.read', 'Read channels and channel topics within authorized scope'),
    ('ack.channel.manage', 'Create, update, disable channels and manage channel membership'),
    ('ack.channel.publish', 'Publish announcements and corrections to announcement channels'),
    ('ack.message.read', 'Read messages within accessible conversations and channels'),
    ('ack.message.send', 'Send messages to accessible conversations and channels')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('ORG_ADMIN', 'ack.agent.read'),
    ('ORG_ADMIN', 'ack.agent.manage'),
    ('PROJECT_ADMIN', 'ack.agent.read'),
    ('PROJECT_ADMIN', 'ack.agent.manage'),
    ('PROJECT_ADMIN', 'ack.conversation.read'),
    ('PROJECT_ADMIN', 'ack.conversation.manage'),
    ('PROJECT_ADMIN', 'ack.channel.read'),
    ('PROJECT_ADMIN', 'ack.channel.manage'),
    ('PROJECT_ADMIN', 'ack.channel.publish'),
    ('PROJECT_ADMIN', 'ack.message.read'),
    ('PROJECT_ADMIN', 'ack.message.send'),
    ('PROJECT_MEMBER', 'ack.agent.read'),
    ('PROJECT_MEMBER', 'ack.conversation.read'),
    ('PROJECT_MEMBER', 'ack.conversation.manage'),
    ('PROJECT_MEMBER', 'ack.channel.read'),
    ('PROJECT_MEMBER', 'ack.message.read'),
    ('PROJECT_MEMBER', 'ack.message.send'),
    ('PROJECT_VIEWER', 'ack.agent.read'),
    ('PROJECT_VIEWER', 'ack.conversation.read'),
    ('PROJECT_VIEWER', 'ack.channel.read'),
    ('PROJECT_VIEWER', 'ack.message.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;

-- ---------------------------------------------------------------------------
-- Structural invariants that Prisma cannot express in the schema.
-- ---------------------------------------------------------------------------

ALTER TABLE "conversations"
    ADD CONSTRAINT "conversations_direct_key_check" CHECK ("type" <> 'DIRECT' OR "direct_key" IS NOT NULL);
ALTER TABLE "conversations"
    ADD CONSTRAINT "conversations_group_title_check" CHECK ("type" <> 'GROUP' OR ("title" IS NOT NULL AND char_length("title") > 0));

ALTER TABLE "messages"
    ADD CONSTRAINT "messages_single_target_check" CHECK (("conversation_id" IS NOT NULL) <> ("channel_id" IS NOT NULL));
ALTER TABLE "threads"
    ADD CONSTRAINT "threads_single_target_check" CHECK (("conversation_id" IS NOT NULL) <> ("channel_id" IS NOT NULL));
ALTER TABLE "audience_snapshots"
    ADD CONSTRAINT "audience_snapshots_team_scope_check" CHECK ("scope" <> 'TEAM' OR "team_id" IS NOT NULL);

-- Messages are append-only: corrections are published as new messages and the
-- original record is never silently overwritten (docs/architecture/05 §5.3).
CREATE OR REPLACE FUNCTION "messages_enforce_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'messages are immutable (append-only)' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "messages_immutable"
    BEFORE UPDATE OR DELETE ON "messages"
    FOR EACH ROW EXECUTE FUNCTION "messages_enforce_immutable"();
