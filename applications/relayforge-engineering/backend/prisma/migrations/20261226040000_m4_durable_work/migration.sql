-- M4 Durable Work (additive only, forward-fix rollback)
--
-- Adds work_items, executions, leases, collaboration_sessions,
-- session_participants, workflow_instances and decisions (ADR-0012).
-- A partial unique index guarantees at most one ACTIVE lease per work item.
-- Seeds 11 M4 permissions and 26 project role grants (project admin 11,
-- project member 10, project viewer 5).

-- CreateEnum
CREATE TYPE "WorkItemStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WorkItemPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('RUNNING', 'WAITING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "LeaseStatus" AS ENUM ('ACTIVE', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "CollaborationSessionStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "SessionParticipantRole" AS ENUM ('FACILITATOR', 'PARTICIPANT');

-- CreateEnum
CREATE TYPE "SessionParticipantStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "WorkflowInstanceStatus" AS ENUM ('RUNNING', 'WAITING_EVENT', 'WAITING_DECISION', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DecisionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateTable
CREATE TABLE "work_items" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "WorkItemStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "WorkItemPriority" NOT NULL DEFAULT 'NORMAL',
    "assignee_principal_id" UUID,
    "domain_ref" JSONB,
    "created_by_principal_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "work_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "executions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "agent_principal_id" UUID NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'RUNNING',
    "result" JSONB,
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leases" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "agent_principal_id" UUID NOT NULL,
    "fencing_token" INTEGER NOT NULL,
    "status" "LeaseStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_renewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collaboration_sessions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "work_item_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "context" JSONB,
    "conversation_id" UUID,
    "status" "CollaborationSessionStatus" NOT NULL DEFAULT 'OPEN',
    "created_by_principal_id" UUID NOT NULL,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collaboration_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_participants" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "principal_id" UUID NOT NULL,
    "role" "SessionParticipantRole" NOT NULL DEFAULT 'PARTICIPANT',
    "status" "SessionParticipantStatus" NOT NULL DEFAULT 'ACTIVE',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "session_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_instances" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "work_item_id" UUID,
    "definition_key" TEXT NOT NULL,
    "definition_version" TEXT NOT NULL,
    "status" "WorkflowInstanceStatus" NOT NULL DEFAULT 'RUNNING',
    "state" JSONB,
    "waiting_event_name" TEXT,
    "waiting_decision_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_by_principal_id" UUID NOT NULL,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "decisions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "workflow_instance_id" UUID,
    "work_item_id" UUID,
    "decision_type" TEXT NOT NULL,
    "title" TEXT,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "requested_by_principal_id" UUID NOT NULL,
    "reason" TEXT,
    "payload" JSONB,
    "status" "DecisionStatus" NOT NULL DEFAULT 'PENDING',
    "resolution_note" TEXT,
    "resolved_by_principal_id" UUID,
    "resolved_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "work_items_project_id_status_created_at_idx" ON "work_items"("project_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "work_items_project_id_assignee_principal_id_idx" ON "work_items"("project_id", "assignee_principal_id");

-- CreateIndex
CREATE INDEX "work_items_project_id_priority_idx" ON "work_items"("project_id", "priority");

-- CreateIndex
CREATE INDEX "executions_project_id_work_item_id_status_idx" ON "executions"("project_id", "work_item_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "executions_work_item_id_attempt_number_key" ON "executions"("work_item_id", "attempt_number");

-- CreateIndex
CREATE UNIQUE INDEX "leases_execution_id_key" ON "leases"("execution_id");

-- CreateIndex
CREATE INDEX "leases_status_expires_at_idx" ON "leases"("status", "expires_at");

-- CreateIndex
CREATE INDEX "leases_project_id_work_item_id_status_idx" ON "leases"("project_id", "work_item_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "leases_work_item_id_fencing_token_key" ON "leases"("work_item_id", "fencing_token");

-- CreateIndex
CREATE UNIQUE INDEX "collaboration_sessions_conversation_id_key" ON "collaboration_sessions"("conversation_id");

-- CreateIndex
CREATE INDEX "collaboration_sessions_project_id_work_item_id_status_idx" ON "collaboration_sessions"("project_id", "work_item_id", "status");

-- CreateIndex
CREATE INDEX "session_participants_project_id_principal_id_status_idx" ON "session_participants"("project_id", "principal_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "session_participants_session_id_principal_id_key" ON "session_participants"("session_id", "principal_id");

-- CreateIndex
CREATE INDEX "workflow_instances_project_id_status_created_at_idx" ON "workflow_instances"("project_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "workflow_instances_project_id_work_item_id_idx" ON "workflow_instances"("project_id", "work_item_id");

-- CreateIndex
CREATE INDEX "decisions_project_id_status_created_at_idx" ON "decisions"("project_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "decisions_workflow_instance_id_idx" ON "decisions"("workflow_instance_id");

-- CreateIndex
CREATE INDEX "decisions_work_item_id_idx" ON "decisions"("work_item_id");

-- CreateIndex
CREATE INDEX "decisions_resource_type_resource_id_idx" ON "decisions"("resource_type", "resource_id");

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_assignee_principal_id_fkey" FOREIGN KEY ("assignee_principal_id") REFERENCES "principals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "executions" ADD CONSTRAINT "executions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "executions" ADD CONSTRAINT "executions_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "executions" ADD CONSTRAINT "executions_agent_principal_id_fkey" FOREIGN KEY ("agent_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_agent_principal_id_fkey" FOREIGN KEY ("agent_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participants" ADD CONSTRAINT "session_participants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participants" ADD CONSTRAINT "session_participants_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "collaboration_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participants" ADD CONSTRAINT "session_participants_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_created_by_principal_id_fkey" FOREIGN KEY ("created_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workflow_instance_id_fkey" FOREIGN KEY ("workflow_instance_id") REFERENCES "workflow_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_requested_by_principal_id_fkey" FOREIGN KEY ("requested_by_principal_id") REFERENCES "principals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_resolved_by_principal_id_fkey" FOREIGN KEY ("resolved_by_principal_id") REFERENCES "principals"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Structural invariants that Prisma cannot express in the schema.
-- ---------------------------------------------------------------------------

-- A WorkItem may have at most one active execution lease (single writer right).
CREATE UNIQUE INDEX "leases_single_active_per_work_item"
    ON "leases"("work_item_id")
    WHERE "status" = 'ACTIVE';

-- ---------------------------------------------------------------------------
-- Permissions and role mappings (M4, idempotent seeds).
-- ---------------------------------------------------------------------------

INSERT INTO "permissions" ("key", "description") VALUES
    ('ack.work_item.read', 'Read work items, task history and executions within a project'),
    ('ack.work_item.manage', 'Create, update, assign and transition work items'),
    ('ack.execution.read', 'Read executions and leases within a project'),
    ('ack.execution.manage', 'Start executions, renew/complete/fail/cancel leases'),
    ('ack.session.read', 'Read collaboration sessions where the caller is an active participant'),
    ('ack.session.manage', 'Create, administer and close collaboration sessions'),
    ('ack.workflow.read', 'Read workflow definitions and instances within a project'),
    ('ack.workflow.manage', 'Create workflow instances, signal events and cancel workflows'),
    ('ack.decision.read', 'Read decision requests within a project'),
    ('ack.decision.request', 'Request a decision bound to a resource and action'),
    ('ack.decision.decide', 'Approve or reject a pending decision (human-only)')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
    ('PROJECT_ADMIN', 'ack.work_item.read'),
    ('PROJECT_ADMIN', 'ack.work_item.manage'),
    ('PROJECT_ADMIN', 'ack.execution.read'),
    ('PROJECT_ADMIN', 'ack.execution.manage'),
    ('PROJECT_ADMIN', 'ack.session.read'),
    ('PROJECT_ADMIN', 'ack.session.manage'),
    ('PROJECT_ADMIN', 'ack.workflow.read'),
    ('PROJECT_ADMIN', 'ack.workflow.manage'),
    ('PROJECT_ADMIN', 'ack.decision.read'),
    ('PROJECT_ADMIN', 'ack.decision.request'),
    ('PROJECT_ADMIN', 'ack.decision.decide'),
    ('PROJECT_MEMBER', 'ack.work_item.read'),
    ('PROJECT_MEMBER', 'ack.work_item.manage'),
    ('PROJECT_MEMBER', 'ack.execution.read'),
    ('PROJECT_MEMBER', 'ack.execution.manage'),
    ('PROJECT_MEMBER', 'ack.session.read'),
    ('PROJECT_MEMBER', 'ack.session.manage'),
    ('PROJECT_MEMBER', 'ack.workflow.read'),
    ('PROJECT_MEMBER', 'ack.workflow.manage'),
    ('PROJECT_MEMBER', 'ack.decision.read'),
    ('PROJECT_MEMBER', 'ack.decision.request'),
    ('PROJECT_VIEWER', 'ack.work_item.read'),
    ('PROJECT_VIEWER', 'ack.execution.read'),
    ('PROJECT_VIEWER', 'ack.session.read'),
    ('PROJECT_VIEWER', 'ack.workflow.read'),
    ('PROJECT_VIEWER', 'ack.decision.read')
ON CONFLICT ("role_key", "permission_key") DO NOTHING;
