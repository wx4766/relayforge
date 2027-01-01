# 数据库迁移策略

依据 `docs/development/03-agent-native-engineering.md` §7–§8、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` §16，以及 ADR-0002 / ADR-0003 / ADR-0017。

## 规则

1. **单一事实源**：`applications/relayforge-engineering/backend/prisma/schema.prisma`。ACK Core 迁移 SQL 位于同目录 `prisma/migrations/<timestamp>_<name>/migration.sql`，Domain Pack 迁移 SQL 位于 `domain-packs/<pack-id>/migrations/<timestamp>_<name>/migration.sql`（Q-08 已关闭）。
2. **只追加**：已合入 `main` 的 Migration 不得原地修改；修正必须新增 Migration。
3. **可重复执行**：在环境与 CI 中统一使用 `pnpm migrate:all` / `backend#prisma:migrate:deploy`（`scripts/migrate-all.mjs`：校验核心/领域表边界后按全局时间序合并并调用原生 `prisma migrate deploy`，幂等）。`prisma migrate dev` 仅用于本地生成迁移。
4. **干净库验证**：每个 Migration 合入前必须通过 `pnpm test:migration`（真实 PostgreSQL 16，应用两次 deploy 并校验迁移历史不变）。
5. **归属边界**：ACK 通用表与 Domain Pack 领域表分目录管理；ACK Core 不得创建或修改领域表（05 §3.4）。
6. **手工 SQL**：Prisma Schema 无法表达的 RLS 策略、`SKIP LOCKED` 索引、部分索引等写入手工 Migration SQL，并在 SQL 顶部注释用途与回滚方式。
7. **项目作用域**：所有项目级表必须包含 `project_id NOT NULL`，并建立 04 §6 要求的关键索引。
8. **禁止项**：不在 Migration 中写入凭据、真实用户数据或不可重复的随机副作用。

## 回滚与恢复

- **首选 forward-fix**：新迁移修复问题，不回滚数据。
- **破坏性变更**（删表、删列、类型收窄、数据回填不可逆）：必须提前标记为破坏性、说明影响行数、提供备份与恢复步骤，并由人类批准（AGENTS.md §9）。
- **恢复手段**：变更前备份（`pg_dump --format=custom`）→ 演练恢复到干净实例 → 抽样校验行数与关键约束。
- 禁止在生产直接执行降级脚本；若必须降级，使用经验证的回滚 Migration 或备份恢复，并在变更记录中写明。

## 本地与 CI 命令

```bash
# 本地依赖
pnpm db:up
cp .env.example .env
pnpm --filter @relayforge/engineering-backend run prisma:validate
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# 干净库迁移验证（自动起停隔离的 Docker Compose 项目）
pnpm test:migration

# 使用外部数据库（CI service container）
TEST_DATABASE_URL=postgresql://relayforge:relayforge@localhost:5432/relayforge_test pnpm test:migration
```

## M0 基线

- `20261226000000_init`：仅创建基础设施表 `public.system_meta(key, value, updated_at)`。
- 业务表自 M1 起按里程碑 Added；领域表（`defect_*` 等）在 M6–M7 由 Domain Pack 拥有。

## M1 基线

- `20261226010000_m1_ack_foundation`（additive only）：
  - 身份：`principals`、`credentials`、`agent_registrations`
  - 工作区：`organizations`、`organization_memberships`、`projects`、`project_memberships`、`teams`、`team_memberships`
  - 授权：`permissions`、`roles`、`role_permissions`、`resource_acls`
  - 审计：`audit_events`
  - 幂等种子：16 项权限、5 个系统角色（`ORG_ADMIN`、`ORG_MEMBER`、`PROJECT_ADMIN`、`PROJECT_MEMBER`、`PROJECT_VIEWER`）、25 条角色权限映射（`ON CONFLICT DO NOTHING`）
- 项目级表（`project_memberships`、`teams`、`team_memberships`、`resource_acls` 及项目作用域审计）均含 `project_id NOT NULL`；`resource_acls` 通过 `project_id` 约束资源归属，`team` 资源不设跨表外键（由服务层校验归属）。
- 不引入破坏性变更；`pnpm test:migration` 校验 14 张表、种子计数与迁移历史，可重复 `migrate deploy`。
- 回滚策略：forward-fix 新迁移；本迁移无 DROP/类型收窄/数据回填。

## M2 基线

- `20261226020000_m2_collaboration`（additive only，forward-fix 回滚）：
  - 扩展 `agent_registrations`：`runtime_type`、`runtime_version`、`version`、`capabilities`、`heartbeat_interval_seconds`、`last_heartbeat_at`、`suspended_at` 及索引。
  - 新增协作表：`conversations`、`conversation_members`、`channels`、`channel_members`、`subscriptions`、`threads`、`messages`、`message_artifacts`、`audience_snapshots`、`audience_snapshot_members`（共 10 张，全部含 `project_id NOT NULL`）。
  - CHECK 约束：`conversations_direct_key_check`、`conversations_group_title_check`、`messages_single_target_check`、`threads_single_target_check`、`audience_snapshots_team_scope_check`。
  - 手工 SQL：`messages_enforce_immutable()` 函数与 `messages_immutable` 触发器（`BEFORE UPDATE OR DELETE ON messages`），保证 append-only。
  - 幂等种子：9 项新权限、21 条新角色权限（`ON CONFLICT DO NOTHING`），累计 25 权限 / 5 角色 / 46 条角色权限映射。
- 不引入破坏性变更；`pnpm test:migration` 校验 24 张表、种子计数、触发器、三条迁移记录与幂等重跑。
- 回滚策略：forward-fix 新迁移；本迁移无 DROP/类型收窄/数据回填。

## M3 基线

- `20261226030000_m3_reliable_delivery`（additive only，forward-fix 回滚）：
  - 新增枚举：`OutboxEventStatus`、`DeliveryStatus`、`InboxEntryStatus`。
  - 新增 4 张表：`outbox_events`、`deliveries`、`inbox_entries`、`idempotency_records`；全部项目级表含 `project_id NOT NULL`，`idempotency_records` 以 `principal_id` 绑定主体。
  - 关键索引：`outbox_events(status, available_at)`、`outbox_events(status, created_at)`、`deliveries(recipient_principal_id, status, available_at)`、`deliveries(status, available_at)`、`inbox_entries(recipient_principal_id, status, created_at)`、`idempotency_records(principal_id, scope, key)` 唯一。
  - 仅新增表/枚举/索引/外键，不修改既有表、不删列、不回填数据。
- 不引入破坏性变更；`pnpm test:migration` 校验 28 张表、种子计数、`messages_immutable` 触发器、四条迁移记录与幂等重跑。
- 回滚策略：forward-fix 新迁移；本迁移无 DROP/类型收窄/数据回填。

## M4 基线

- `20261226040000_m4_durable_work`（additive only，forward-fix 回滚）：
  - 新增枚举 9 个：`WorkItemStatus`、`WorkItemPriority`、`ExecutionStatus`、`LeaseStatus`、`CollaborationSessionStatus`、`SessionParticipantRole`、`SessionParticipantStatus`、`WorkflowInstanceStatus`、`DecisionStatus`。
  - 新增 7 张表：`work_items`、`executions`、`leases`、`collaboration_sessions`、`session_participants`、`workflow_instances`、`decisions`；全部项目级表含 `project_id NOT NULL`。
  - 结构不变量（手工 SQL）：部分唯一索引 `leases_single_active_per_work_item ON leases(work_item_id) WHERE status = 'ACTIVE'` —— 每个工作项至多一个有效执行租约。
  - 幂等种子：11 项新权限、26 条新角色权限（`ON CONFLICT DO NOTHING`），累计 36 权限 / 5 角色 / 72 条角色权限映射（权限模型扩展待人类批准后随合并生效）。
  - 仅新增表/枚举/索引/外键，不修改既有表、不删列、不回填数据。
- 不引入破坏性变更；`pnpm test:migration` 校验 35 张表、36/5/72 种子、`messages_immutable` 触发器、五条迁移记录与幂等重跑。
- 回滚策略：forward-fix 新迁移；本迁移无 DROP/类型收窄/数据回填。

## M5 基线

- `20261226050000_m5_evidence`（additive only，forward-fix 回滚；权限模型扩展待人类批准后随合并生效）：
  - 新增枚举：`ArtifactStatus`（`PENDING_UPLOAD`、`AVAILABLE`、`REJECTED`、`DELETED`）。
  - 新增表 `artifacts`（项目级，`project_id NOT NULL`）：元数据、`sha256`、`size_bytes`、`version`、`supersedes_artifact_id`、`storage_key`（唯一，服务端生成）、`source_principal_id`、`work_item_id`、`execution_id`、`retention_until`、`available_at`、`deleted_at`。
  - 外键：`project_id → projects`（CASCADE）、`source_principal_id → principals`（RESTRICT）、`supersedes_artifact_id → artifacts`（SET NULL）；并将 `message_artifacts.artifact_id → artifacts(id)` 由逻辑引用升级为真实外键（RESTRICT）。升级前无存量数据（M5 前该列为逻辑 UUID）；若存在引用，迁移会因外键校验失败而整体回滚，需先清理/回填孤儿引用（本仓库无生产数据）。
  - 索引：`(project_id, created_at)`、`(project_id, status)`、`(project_id, work_item_id)`、`(project_id, execution_id)`；`storage_key` 唯一。
  - 幂等种子：3 项新权限、6 条新角色权限（`ON CONFLICT DO NOTHING`），累计 39 权限 / 5 角色 / 78 条角色权限映射（权限扩展待人类批准后随合并生效）。
  - 不删除列、不修改既有列、不回填数据；唯一结构变更是对 `message_artifacts` 增加外键（additive constraint）。
- 不引入破坏性变更；`pnpm test:migration` 校验 36 张表、39/5/78 种子、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、六条迁移记录与幂等重跑。
- 回滚策略：forward-fix 新迁移（如需撤回外键，新增迁移 `DROP CONSTRAINT`）；本迁移无 DROP/类型收窄/数据回填。

## M6 基线

- `20261227060000_m6_defect_case_domain`（additive only，forward-fix 回滚；领域权限扩展待人类批准后随合并生效）：
  - 新增枚举 `DefectCaseStatus`（`SUSPECTED`、`EVIDENCE_COLLECTION`、`INVESTIGATING`、`NEED_MORE_EVIDENCE`、`CONFIRMED`、`NOT_A_DEFECT`、`DUPLICATE`）。
  - 新增领域表 2 张（RelayForge Engineering Pack 拥有）：`defect_cases`（`project_id NOT NULL`、FK→`projects` CASCADE、`work_item_id` 唯一逻辑引用、定性字段、`(project_id, status, created_at)` 等索引）与 `defect_case_evidence`（唯一 `(defect_case_id, artifact_id)`，索引 `(project_id, defect_case_id)`、`(artifact_id)`）。
  - 幂等种子：4 项领域权限、9 条角色权限（`ON CONFLICT DO NOTHING`），累计 43 权限 / 5 角色 / 87 条角色权限映射（权限扩展待人类批准后随合并生效）。
  - **Q-08 / doc-errata #13 已关闭（RF-019）**：3 条领域迁移物理拆至 `domain-packs/relayforge-engineering/migrations/`，核心目录保留 10 条；`scripts/migrate-all.mjs` 自动校验双向表边界与全局时间序，见 `docs/development/rf-019-ack-runtime-extraction.md`。
  - 仅新增表/枚举/索引/外键（`defect_cases.project_id`），不修改 ACK 既有表、不删列、不回填数据。
- 不引入破坏性变更；`pnpm test:migration` 校验 38 张表、43/5/87 种子、`messages_immutable` 触发器、`message_artifacts_artifact_id_fkey`、七条迁移记录与幂等重跑。
- 回滚策略：forward-fix 新迁移；本迁移无 DROP/类型收窄/数据回填。
