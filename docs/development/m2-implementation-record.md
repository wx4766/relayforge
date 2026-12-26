# M2 实施记录（ACK Collaboration）

本文件记录 M2-01 – M2-04 的落地实现、契约、安全边界与验证证据，不修改 ADR 基线正文。

## M2 权限、角色与审计扩展（`@relayforge/ack-core`）

- **权限目录（25）**：在 M1 的 16 项基础上新增 `ack.agent.{read,manage}`、`ack.conversation.{read,manage}`、`ack.channel.{read,manage,publish}`、`ack.message.{read,send}`。
- **系统角色（5）与 46 条角色权限**：

| 角色 | M2 新增权限 |
|---|---|
| `ORG_ADMIN` | `ack.agent.read`、`ack.agent.manage` |
| `PROJECT_ADMIN` | `agent.read/manage`、`conversation.read/manage`、`channel.read/manage/publish`、`message.read/send` |
| `PROJECT_MEMBER` | `agent.read`、`conversation.read/manage`、`channel.read`、`message.read/send` |
| `PROJECT_VIEWER` | `agent.read`、`conversation.read`、`channel.read`、`message.read` |

- **人类专属边界**：`HUMAN_ONLY_PERMISSIONS` 增加 `ack.agent.manage`、`ack.channel.manage`；Agent 不能管理 Agent 注册表或频道，但可按项目角色读取注册表、参与会话、读取公开频道并发送消息（`message.send`）。
- **拒绝原因码**：新增 `AGENT_REQUIRED`、`CONVERSATION_MEMBERSHIP_MISSING`、`CONVERSATION_OWNER_REQUIRED`、`HISTORY_NOT_VISIBLE`、`CHANNEL_MEMBERSHIP_MISSING`、`CHANNEL_DISABLED`。
- **审计动作**：`agent.registration.updated`、`agent.suspended`、`agent.resumed`、`agent.revoked`、`conversation.created`、`conversation.member.{added,removed}`、`channel.{created,updated,disabled}`、`channel.member.{added,removed}`、`channel.subscription.{created,deleted}`、`message.sent`、`message.schema.unrecognized`、`message.schema.invalid`、`message.corrected`、`announcement.published`。
- **常量**：`AGENT_REGISTRATION_DEFAULTS`（`runtimeType='generic'`、`version='0.1.0'`、`heartbeatIntervalSeconds=30`、范围 5–3600）、`AGENT_ONLINE_WINDOW_MULTIPLIER=2`、`RUNTIME_TYPE_PATTERN`、会话/频道/受众枚举、`ACK_MESSAGE_SCHEMAS.TEXT='ack.message.text'` 与默认版本 `1.0`、`MAX_MESSAGE_PAYLOAD_BYTES=65536`、`MAX_MESSAGE_ARTIFACT_REFS=50`。

## M2-01 Agent Registry

- **实现位置**：`applications/relayforge-engineering/backend/src/agents/`（`agents.service.ts`、`dto/agent.dto.ts`；控制器按“一文件一控制器”拆分为 `agents-self.controller.ts`、`agents-admin.controller.ts`、`project-agents.controller.ts`）。
- **路由**：`GET/PATCH /agents/me/registration`、`POST /agents/me/heartbeat`、`POST /agents/:agentId/{suspend,resume,revoke}`、`GET /projects/:projectId/agents`、`GET /projects/:projectId/agents/:agentId`。
- **语义**：
  - `AgentRegistration` 与 `Principal` 分离；`status`（`ACTIVE`/`SUSPENDED`/`REVOKED`）是生命周期，`presence.online` 为计算值：`status === 'ACTIVE' && lastHeartbeatAt && now - lastHeartbeatAt <= heartbeatIntervalSeconds * 2`，绝不落库。
  - 创建 Agent Principal 时可选传 `runtimeType` 与 `version`（校验后透传至注册表）；PATCH 允许更新 `runtimeType`、`runtimeVersion`、`version`、`capabilities`（`{key, description?, version?}`，key 唯一，最多 64 项）与 `heartbeatIntervalSeconds`；空对象不写库不审计。
  - `heartbeat` 仅更新 `lastHeartbeatAt` 并返回 `{receivedAt, online:true, status:'ACTIVE', lastHeartbeatAt, onlineWindowSeconds}`，不写审计；人类调用 `/agents/me/*` 返回 403 `AGENT_REQUIRED`。
  - `suspend` 状态置 `SUSPENDED` 并递增 `tokenVersion`（旧 token 立即 401，凭证仍为 `ACTIVE`）；`resume` 恢复 `ACTIVE`，原 secret 可重新换取 token，但暂停前的 token 仍无效。
  - `revoke` 为终态：状态置 `REVOKED`、撤销全部凭证并递增 `tokenVersion`；对 `REVOKED` 的 suspend/resume/revoke 均 409。三个状态变更均在事务内以「源状态条件 `updateMany`」执行，并发 suspend/revoke 也不会把 `REVOKED` 覆盖回 `SUSPENDED`（见 `m2-review.md` R2-03）。
  - 仅 `ack.agent.manage` 人类可管理；Agent 调用管理端点 → 403 `HUMAN_REQUIRED`，成员缺少权限 → 403 `ROLE_PERMISSION_MISSING`；未知/跨范围 Agent 404。
  - 列表仅返回项目中 ACTIVE 且 Principal ACTIVE 的 Agent 注册记录；详情要求目标 Agent 仍是项目活跃成员（已撤销但仍为活跃项目成员时记录可见，便于审计）。
- **验证**：`tests/integration/agent-registry.integration.test.ts` 10 条（含显式 null 校验、跨租户撤销成员关系隔离、并发 revoke 终态、非 ACTIVE Agent 从协作成员与公告受众中排除）。

## M2-02 Conversation

- **实现位置**：`src/conversations/`（`conversations.service.ts`、`conversations.controller.ts`、`dto/conversation.dto.ts`）。
- **路由**：`POST/GET /projects/:projectId/conversations`、`GET :conversationId`、`GET :conversationId/members`、`POST :conversationId/members`、`DELETE :conversationId/members/:principalId`。
- **语义**：
  - `DIRECT`：恰好 1 名其他成员、无标题、每项目内每对主体唯一（`directKey="${projectId}:${sortedPair}"`，已存在 409）；成员关系不可变更（add/remove 均 409，`requireConversation` 对 DIRECT 跳过 owner 前置判定以便返回准确冲突码）。
  - `GROUP`：必须标题，创建者为 `OWNER`；仅 `OWNER` 可增删成员（非 owner 403 `CONVERSATION_OWNER_REQUIRED`）；owner 不可移除自己（409）。
  - 成员必须是项目活跃成员、Principal ACTIVE，且若为 Agent 则注册状态为 `ACTIVE`：未知/跨租户 404，同组织非项目成员或非 ACTIVE Agent 409；删除为软删除（`REMOVED` + `removedAt`），移除后立即失去访问；重复添加活跃成员 409；重新加入通过自然键 upsert 重置 `joinedAt = now` 并审计 `reactivated`。
  - 列表仅返回调用者拥有 ACTIVE 成员身份的会话；非成员读取会话/成员/消息均 403 `CONVERSATION_MEMBERSHIP_MISSING`。
  - **历史可见性**：消息列表、单条消息详情、回复列表与回复创建均按 `message.createdAt >= membership.joinedAt` 判定；早于当前 `joinedAt` 的消息返回 403 `HISTORY_NOT_VISIBLE`，重新加入不会回放旧历史。
- **验证**：`tests/integration/conversations.integration.test.ts` 5 条。

## M2-03 Channel / Announcement

- **实现位置**：`src/channels/`（`channels.service.ts`、`channels.controller.ts`、`dto/channel.dto.ts`）与 `src/messaging/`（公告方法位于 `messages.service.ts`，`announcements.controller.ts`）。
- **频道路由**：`POST/GET /projects/:projectId/channels`、`GET/PATCH :channelId`、`POST :channelId/disable`、`GET/POST :channelId/members`、`DELETE :channelId/members/:principalId`、`PUT/DELETE :channelId/subscriptions/me`、`GET :channelId/subscriptions`。
- **公告路由**：`POST /projects/:projectId/channels/:channelId/announcements`、`POST :messageId/corrections`、`GET :messageId/audience`。
- **语义**：
  - 类型：`PROJECT_PUBLIC`、`PROJECT_PRIVATE`、`ANNOUNCEMENT`；slug 项目内唯一（规范化小写，重复 409）；创建者为频道 `OWNER` 成员。
  - 可见性：`PROJECT_PUBLIC`/`ANNOUNCEMENT` 对项目成员开放（按 `ack.channel.read`）；`PROJECT_PRIVATE` 额外要求 ACTIVE channel membership（否则 403 `CHANNEL_MEMBERSHIP_MISSING`），列表中同样隐藏。
  - 管理权（`ack.channel.manage`，人类专属）：更新、禁用、成员增删不要求调用者为频道成员；但读取私有频道内容（详情/成员/消息/订阅）仍需成员身份，管理不等于内容读授权。
  - 禁用频道后所有调用（含管理者）均 403 `CHANNEL_DISABLED`，且从列表消失。
  - 订阅：`PUT .../subscriptions/me` 幂等（重复调用以及并发首次订阅均返回同一记录，仅成功创建者写审计）；`DELETE` 仅在实际删除时审计；移除频道成员时在同一事务内清理该主体在该频道的订阅。
  - 公告：只能发布到 `ANNOUNCEMENT` 频道（其他频道 409）；`ANNOUNCEMENT` 频道拒绝普通消息与线程回复（409）；仅 `ack.channel.publish` 可发布。发布时解析受众并冻结 `AudienceSnapshot` + `AudienceSnapshotMember`：
    - `PROJECT_MEMBERS`：全部项目活跃成员；
    - `TEAM`：必须提供 `teamId`（缺失 400；团队不存在或跨项目 404；团队非 ACTIVE 409），成员取团队成员并与项目活跃成员、ACTIVE Principal 求交；
    - `CHANNEL_MEMBERS`：当前 ACTIVE 频道成员与项目活跃成员求交。
    - 三类受众均通过 `isActiveCollaborator` 排除非 ACTIVE Principal 以及注册状态非 ACTIVE 的 Agent（`SUSPENDED`/`REVOKED`），避免向已停用 Agent 冻结受众或投递。
  - 更正：以新消息发布并携带 `correctsMessageId`；按原公告快照的 `scope`/`teamId` 重新解析受众生成新快照，原消息与原快照保持不变；成员变化只影响新快照。广播不通过创建大 GROUP 实现。
  - `PATCH` 空请求体为无操作（不写库、不写 `channel.updated` 审计）；显式 `null` 字段由统一校验拒绝（`SkipIfUndefined`）。
- **验证**：`tests/integration/channels-announcements.integration.test.ts` 6 条。

## M2-04 Message / Thread

- **实现位置**：`src/messaging/`（`messages.service.ts`、`messages.controller.ts`、`dto/message.dto.ts`、`schema-registry.service.ts`、`messaging.module.ts`）。
- **路由**：`GET /message-schemas`、`GET/POST /projects/:projectId/conversations/:conversationId/messages`、`GET/POST /projects/:projectId/channels/:channelId/messages`、`GET /projects/:projectId/messages/:messageId`、`GET/POST /projects/:projectId/messages/:messageId/replies`。
- **语义**：
  - 统一信封：`intent`（8 种）、`schema`/`schemaVersion`（默认 `ack.message.text@1.0`）、`payload`（必须 JSON 对象且序列化后 ≤65536 字节）、`artifactRefs`（UUID 去重后 ≤50；仅存逻辑引用 `message_artifacts`，Artifact 元数据在 M5 落地）、`correlationId`、`causationId`、`correctsMessageId`；发送者始终取自认证主体，请求体含额外字段（如伪造 `senderPrincipalId`）返回 400。
  - Append-only：无更新/删除 API；数据库触发器 `messages_immutable`（`BEFORE UPDATE OR DELETE ON messages`）抛 `messages are immutable (append-only)`。
  - Schema Registry：构造时注册内置 `ack.message.text@1.0`（`payload.text` 非空字符串且 ≤4000 字符）；领域 Schema 通过 `register()` 在构建/部署时注册，重复注册抛错。已注册 Schema 校验失败 → 400 `VALIDATION_ERROR`（`details.issues`）并审计 `message.schema.invalid`（FAILURE）。`schema` / `schemaVersion` 去空白后为空直接 400。未知 Schema 默认 `STORE_OPAQUE`：落库且 `schemaRegistered=false`，审计 `message.schema.unrecognized`，绝不触发未注册 Handler；环境变量 `MESSAGE_UNKNOWN_SCHEMA_POLICY=REJECT` 时拒绝（400）并审计 `message.schema.invalid`（`reason='UNKNOWN_SCHEMA_REJECTED'`）。
  - Thread：每个根消息最多一个 `Thread`（`rootMessageId` 唯一）；回复不能嵌套（对回复再回复或查询其回复均 409）；`ANNOUNCEMENT` 频道的消息不可回复（409）；会话线程回复同样遵循 `joinedAt` 历史可见性。
  - 分页：默认 `limit=50`、最大 100，按 `(createdAt ASC, id ASC)`，返回 `{items, limit, offset, total}`；主时间线只列 `threadId IS NULL` 的消息。
  - 消息收发均经 `PolicyService.requireMessageAccess` / `requireConversation` / `requireChannel`；`ack.message.send` 与 `ack.message.read` 双向校验；跨项目/跨租户 404 或 403 并审计。
- **验证**：`tests/integration/messaging.integration.test.ts` 5 条；`tests/unit/m2-components.test.ts`（Schema Registry 与存在性投影、权限基线）9 条。

## 数据模型与迁移

- **迁移**：`prisma/migrations/20261226020000_m2_collaboration/migration.sql`（additive only，forward-fix 回滚）。
  - `agent_registrations` 增列 `runtime_type`、`runtime_version`、`version`、`capabilities`、`heartbeat_interval_seconds`、`last_heartbeat_at`、`suspended_at` 及索引。
  - 新增 10 张表：`conversations`、`conversation_members`、`channels`、`channel_members`、`subscriptions`、`threads`、`messages`、`message_artifacts`、`audience_snapshots`、`audience_snapshot_members`；全部项目级表含 `project_id NOT NULL`。
  - CHECK 约束：`conversations_direct_key_check`、`conversations_group_title_check`、`messages_single_target_check`、`threads_single_target_check`、`audience_snapshots_team_scope_check`。
  - 触发器：`messages_enforce_immutable()` + `messages_immutable`。
  - 幂等种子：9 项新权限、21 条新角色权限（`ON CONFLICT DO NOTHING`），合计 25 权限 / 5 角色 / 46 条映射。
- **迁移门禁**：`pnpm test:migration` 校验 24 张表、25/5/46 种子、`messages_immutable` 触发器、三条迁移记录与幂等重跑。

## 契约、授权覆盖与测试证据

- **OpenAPI**：`packages/ack-api/openapi/openapi.yaml` 覆盖 77 条操作（54 个 path、59 个 Schema、18 个参数），新增 36 条 M2 路由与请求/响应 Schema。
- **契约测试**：`tests/contract/m1-api.contract.test.ts`（7 条，覆盖 77 条路由一致性/安全声明与错误信封）、`tests/contract/m2-api.contract.test.ts`（4 条，真实响应校验 Agent Registry、会话、频道/订阅、消息/线程/公告/受众），`health.contract.test.ts` 5 条。
- **授权清单**：`tests/security/authorization-manifest.json` 共 77 条（4 公开 + 73 受保护，其中 65 条 `crossTenant: true`）；`pnpm check:authz` 通过。
- **跨租户安全**：`tests/security/cross-tenant.security.test.ts` 覆盖全部 73 条受保护路由未认证 401 与 65 条跨租户拒绝；状态零变更快照覆盖会话/频道/消息及全部 M2 子表（成员、订阅、线程、artifact 引用、受众快照及成员）。
- **实测门禁（2026-12-26）**：

| 门禁 | 结果 |
|---|---|
| `pnpm check`（format / lint / typecheck / arch / secrets / authz / test 无 DB） | 通过（55 passed，81 skipped） |
| 全量测试（带 `TEST_DATABASE_URL`） | 22 个文件、141 条全部通过 |
| `pnpm build` | 通过（8 个包） |
| `TEST_DATABASE_URL=… pnpm test:migration` | PASSED（24 表、25/5/46 种子、trigger、幂等重跑） |
| `pnpm check:audit` | 无已知漏洞 |

## 深度评审与修复

交付后完成一轮独立视角的深度自检（3 项 P1、3 项 P2、4 项 P3）：Agent 管理共享组织判定、DTO 显式 null 校验、Agent 生命周期并发终态、非 ACTIVE Agent 受众排除、订阅并发幂等、空白 Schema 校验、空 PATCH 无操作、列表排序、跨租户快照补全与配置文档。全部修复并补充回归测试，详见 `docs/development/m2-review.md`。

## 已知限制与后续里程碑

- 消息投递、Outbox/Inbox、回执、重试与连接器属于 M3（本里程碑订阅仅为偏好存储，未做投递路由）。
- `message_artifacts` 仅保存逻辑 Artifact 引用，Artifact 元数据与存储校验在 M5。
- `AudienceSnapshot` 为发布时冻结快照，尚未提供基于快照的异步 Fan-out（M3）。
- 未新增 ADR；M2 未引入超出既有 ADR-0015/ADR-0016 原则的新架构决策。
