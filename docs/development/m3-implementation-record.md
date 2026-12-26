# M3 实施记录（Reliable Delivery）

本文件记录 M3-01 – M3-04（含 M3-05 参考连接器）的落地实现、契约、安全边界与验证证据；采用“先薄切穿通、再补全”的推进方式（见 `docs/development/milestone-tracker.md`）。不修改 ADR 基线正文。

## M3 权限与审计说明

- **权限目录未变更**：仍为 25 项权限 / 5 个角色 / 46 条角色权限映射（M2 基线），本里程碑未新增权限码或角色（遵循 `docs/development/permission-catalog.md` 的变更流程）。
- 新增审计动作（`@relayforge/ack-core` `AUDIT_ACTIONS`）：
  - `delivery.acknowledged`、`delivery.processed`
  - `delivery.retry_scheduled`、`delivery.dead_lettered`
  - `outbox.event.dead_lettered`
- 新增常量：`DELIVERY_RETRY_DEFAULTS`（最大 5 次，基础 5s，上限 300s 指数退避）、`OUTBOX_DEFAULTS`（最大 5 次，60s 认领租约，批大小 25）、`IDEMPOTENCY_KEY_MAX_LENGTH=128` / `IDEMPOTENCY_KEY_PATTERN` / `IDEMPOTENCY_RECORD_TTL_SECONDS=86400`、`INBOX_PAGE_DEFAULT_LIMIT=50` / `INBOX_PAGE_MAX_LIMIT=100`。

## 数据模型与迁移

- **迁移**：`prisma/migrations/20261226030000_m3_reliable_delivery/migration.sql`（additive only，forward-fix 回滚）。
  - 新增枚举：`OutboxEventStatus`、`DeliveryStatus`、`InboxEntryStatus`。
  - 新增 4 张表（全部含 `project_id` 或显式主体键，并建立 04 §6 要求的关键索引）：
    - `outbox_events`：业务事务内写入，`event_type`、`aggregate_type/id`、`payload`、状态（`PENDING`/`PROCESSING`/`DONE`/`RETRY`/`DEAD_LETTER`）、`attempts`、`available_at`、`locked_at/locked_by`、`last_error`、`processed_at`；索引 `(status, available_at)`、`(status, created_at)`、`(project_id, created_at)`。
    - `deliveries`：每消息每接收方唯一（`UNIQUE(message_id, recipient_principal_id)`）；状态七态；`attempt_count`、`max_attempts`、`available_at`、`locked_at`/`locked_by`、`delivered_at`、`acknowledged_at`、`processed_at`、`dead_lettered_at`、`last_error`；索引 `(recipient_principal_id, status, available_at)`、`(status, available_at)`、`(project_id, status)`。
    - `inbox_entries`：`delivery_id` 唯一、`(message_id, recipient_principal_id)` 唯一；状态 `PENDING`/`ACKNOWLEDGED`/`PROCESSED`；时间戳；索引 `(recipient_principal_id, status, created_at)`、`(project_id, created_at)`。
    - `idempotency_records`：`(principal_id, scope, key)` 唯一；`request_hash`、`response_status`、`response_body`、`expires_at`；索引 `(created_at)`。
  - 不修改既有表；无破坏性变更。

## M3-01 Outbox / Inbox / Dispatcher / 幂等键

- **实现位置**：`backend/src/delivery/`（`outbox.service.ts`、`delivery.service.ts`、`delivery-sink.ts`、`worker.ts`）、`backend/src/common/idempotency.service.ts`、`backend/src/messaging/messages.service.ts`。
- **同事务 Outbox**：5 个消息/公告写路径（会话消息、频道消息、线程回复、公告发布、公告更正）均在原业务事务内完成 `persistMessage → resolve recipients → outboxEvent.create`；业务写入与 Outbox 事件原子提交。
- **接收人冻结与二次校验**：
  - 会话消息：发送时冻结「`status=ACTIVE`、`joinedAt <= message.createdAt` 的活跃成员」；排除发送者；调度时按 `filterAuthorizedRecipients` 再次校验 Principal ACTIVE、项目成员 ACTIVE、Agent 注册 ACTIVE、会话成员仍 ACTIVE。
  - 频道消息（非公告）：活跃频道成员 ∪ 活跃订阅者，排除发送者；调度时再次校验频道 ACTIVE、项目成员 ACTIVE、私有频道仍为活跃成员。
  - 公告/更正：接收人 = 冻结的 `AudienceSnapshot` 成员排除发送者；调度时要求仍在快照内且为活跃协作者。
  - 所有路径均过滤非 ACTIVE Agent（`isActiveCollaborator`，复用 M2 规则）。
- **Dispatcher**：`DeliveryService.runOnce()` 使用 `SELECT ... FOR UPDATE SKIP LOCKED` 认领 Outbox 事件与 Delivery；两者均记录 `locked_at`/`locked_by` 租约（60s；`locked_at IS NULL` 的陈旧中间态也可被回收），崩溃后过期租约可被重新认领。处理完成与失败登记均以 `(status, locked_by=workerId)` 条件更新做租约栅栏（fencing）：失去租约的慢 Worker 的迟到失败不会覆盖新 Worker 已完成的状态；事件处理为独立事务（创建 Delivery 使用 `skipDuplicates`，幂等）；事件失败按指数退避重试，超过 `max_attempts` 置 `DEAD_LETTER` 并审计 `outbox.event.dead_lettered`。
- **Worker 进程**：`backend/src/worker.ts`（`pnpm --filter @relayforge/engineering-backend run worker` / 根 `pnpm dev:worker`），复用 `AppModule`，按 `WORKER_POLL_INTERVAL_MS`（默认 1000ms）轮询，支持 `WORKER_ID` 与 SIGINT/SIGTERM 优雅退出。
- **幂等键（`Idempotency-Key`）**：
  - 覆盖 5 个消息/公告写接口（OpenAPI 标注 `x-ack-idempotency: idempotency-key` 并声明 `Idempotency-Key` 请求头参数）。
  - 记录与业务变更同事务写入；同 key + 相同请求体返回首次响应（不重复写消息/Outbox/审计）；同 key + 不同请求体返回 409 `CONFLICT`；非法 key（空白、超长、非法字符）400 `VALIDATION_ERROR`；并发相同 key 由唯一约束保证一个成功、另一个回滚并返回同一结果；记录超过 `expires_at`（24h）后按未使用处理并惰性删除（尚无后台清理任务）。
  - 受众解析（`resolveAudience`）在幂等事务内部执行，保证公告重放不因团队/成员后续变化而失败；请求哈希使用确定性键序序列化。
  - 请求哈希使用稳定序列化（键顺序无关），scope 为逻辑操作路径，哈希包含路径参数与请求体。
- **验证**：`tests/integration/delivery.integration.test.ts`（7 条，含同事务断言、并发幂等断言、重复/回放事件幂等断言、租约回收与租约栅栏断言、团队禁用后公告幂等重放、过期幂等键复用）。

## M3-02 Delivery / Receipt

- **投递状态机（`DeliveryStatus`）**：`PENDING → DISPATCHING → DELIVERED → ACKNOWLEDGED → PROCESSED`，失败进入 `RETRY` 或 `DEAD_LETTER`；`attempt_count`、`max_attempts`、`available_at`、`last_error`、各阶段时间戳可追踪。
- **传输边界**：`DeliverySink`（`DELIVERY_SINK` token）默认实现 `PrismaDeliverySink` 在同一事务中写入 `inbox_entries` 并将 Delivery 置 `DELIVERED`；测试可注入失败 sink 以验证退避与死信。
- **失败处理**：失败递增 `attempt_count`，未超限按指数退避（5s 起，上限 300s）置 `RETRY` 并审计 `delivery.retry_scheduled`；达到上限置 `DEAD_LETTER`、写 `dead_lettered_at` 与 `last_error`，并审计 `delivery.dead_lettered`；`last_error` 截断至 1000 字符。
- **状态可见性**：
  - `GET /projects/:projectId/messages/:messageId/deliveries`（`ack.message.read` + `requireMessageAccess`）：返回每个接收方的 Delivery 状态、尝试次数、各阶段时间戳、`lastError` 与公开 Principal 投影。
  - `GET /agents/me/inbox`（Agent 自服务）返回收件箱条目及其消息信封。
  - 回执接口：`POST /agents/me/inbox/:entryId/acknowledge`、`POST /agents/me/inbox/:entryId/process`：先 ack 后 process；`PENDING` 不能直接 process（409 `CONFLICT`）；重复 ack/process 幂等且不重复写审计。
- **访问约束**：收件箱列表在返回前按当前权限过滤（项目 ACTIVE、会话成员 ACTIVE 且 `joinedAt <= message.createdAt`、频道 ACTIVE、私有频道需仍为活跃成员）；失去目标的访问权后条目不再返回，ack/process 返回 403 并审计。跨 Agent 的 entryId 返回 404（IDOR-safe）。
- **验证**：`tests/integration/delivery.integration.test.ts`（回执链、收件箱隔离、撤权后隐藏、重试/死信/恢复）；`tests/unit/delivery.test.ts`（退避边界、错误截断、稳定序列化）。

## M3-03 Agent Connector SDK 与参考 CLI

- **SDK**：`packages/ack-sdk` 拆分 `config.ts` 与 `connector.ts`（`AckConnector`）：
  - 认证：`agent/auth` 一次性凭证换取短期令牌，令牌到期前自动重新认证；遇到 401 自动重新认证并重试一次；
  - `listInbox` / `acknowledge` / `process` / `pollOnce`（分页拉取、可选自动 ack/process、`onEntry` 回调）；
  - `sendMessage` / `reply`（自动携带 `Idempotency-Key` 选项，路径校验要求 conversation/channel 二选一）；
  - `sendMessageOrBuffer` 在平台不可达/5xx/429 时将消息写入有界本地缓冲（默认 50 条，保留幂等键）；`flushOutboundBuffer` 按 FIFO 使用同一幂等键重放，网络恢复后可安全补发；
  - `heartbeat`、`getOwnRegistration`；所有请求支持超时、结构化 `AckConnectorHttpError`。
  - 不承担推理、不监听入站端口、不需要平台访问 Agent 入站端口（ADR-0006）。
- **参考 CLI**：`examples/connector-cli/relayforge-agent.mjs`（仅出站 HTTP）：`heartbeat`、`registration`、`inbox [status]`、`poll [--process]`、`ack`、`process`、`send`、`reply`；环境变量 `RELAYFORGE_BASE_URL` / `RELAYFORGE_CREDENTIAL_ID` / `RELAYFORGE_AGENT_SECRET`；说明见 `examples/connector-cli/README.md`。
- **验证**：
  - `packages/ack-sdk/src/connector.test.ts`（7 条：配置/目标校验、认证与查询参数、401 自动重认证、幂等头与错误映射、回执链、离线缓冲与幂等重放、非可重试错误不缓冲）。
  - `tests/integration/connector.integration.test.ts`（2 条，真实 HTTP：轮询 Inbox → ack → process → 回复（幂等重放）→ 心跳；并在 Linux 上以子进程运行参考 CLI `heartbeat` 与 `inbox PENDING`）。
  - 说明：M3-03 范围中的“上传 Artifact”依赖 M5 的 Artifact API（当前消息仅存 `artifactRefs` 逻辑引用），M5 落地后接入；本轮未实现。

## M3-04 公告异步 Fan-out

- 公告/更正发布在 HTTP 请求内只完成：消息与快照事务写库 + 写入 Outbox 事件（接收人取冻结快照成员排除发送者），不等待任何受众投递。
- Dispatcher 异步消费事件：重新校验授权（快照成员、Principal/项目成员/Agent 注册 ACTIVE），按 100 条分块 `createMany skipDuplicates` 创建 Delivery；投递批次以 Delivery 批处理（每批 25，`runOnce` 最多 50 轮），失败可重试/死信，不在请求线程内等待。
- 测试覆盖：冻结快照成员数不变但发布后移除项目成员 → 调度时不产生 Delivery（`tests/integration/delivery.integration.test.ts`）。
- 未实现（后续补全）：速率限制策略、死信运营重放入口、基于快照的投递进度查询聚合。

## 契约、授权覆盖与测试证据

- **OpenAPI**：81 个操作 / 58 个 path / 63 个 Schema / 20 个参数；新增 tag `delivery` 与 4 个操作：`GET /agents/me/inbox`、`POST /agents/me/inbox/{entryId}/acknowledge`、`POST /agents/me/inbox/{entryId}/process`、`GET /projects/{projectId}/messages/{messageId}/deliveries`；新增 `IdempotencyKey` header 参数并挂到 5 个消息/公告写操作；每个操作补齐 `x-ack-*` 端点治理元数据（`docs/api/endpoint-catalog.md` 自动生成）。
- **授权清单**：77 条受保护路由（66 条 `crossTenant`），`pnpm check:authz` 通过（81 控制器路由 / 4 公开 / 77 受保护）；`scripts/check-authz-coverage.mjs` 支持同文件多控制器解析。
- **跨租户安全**：`tests/security/cross-tenant.security.test.ts` 覆盖全部 77 条受保护路由未认证 401 与 66 条跨租户拒绝；状态零变更快照新增 `outbox_events`、`deliveries`、`inbox_entries`、`idempotency_records`。
- **契约测试**：`tests/contract/endpoint-governance.contract.test.ts` 4 条（81 操作元数据完整、与授权清单一致）；`tests/contract/m3-api.contract.test.ts` 1 条（Delivery 列表、Inbox、ack/process 200 与 409/404 错误信封真实响应校验 OpenAPI）。
- **测试汇总（本轮实跑）**：28 个文件 / 166 条全部通过；`pnpm test:migration` 在全新数据库 PASSED（28 张表、25/5/46 种子、4 条迁移记录、幂等重跑）；`pnpm check` 通过（无 DB 时 70 passed / 96 skipped）；`pnpm build` 通过；`pnpm check:audit` 无已知漏洞。

## 已知限制与后续

- 幂等键当前覆盖 5 个消息/公告写接口；其余写接口（创建会话/频道/成员等）尚未接入 `Idempotency-Key`，后续统一扩展；`idempotency_records.expires_at` 已用于过期判定与惰性删除，但尚无后台清理任务。
- 收件箱列表为计算当前可读性会读取该 Agent 的全部匹配条目再分页；大规模收件箱需要转为数据库侧过滤/游标分页（M8 规模测试时评估）。
- 订阅是偏好存储：频道消息投递按发送时的活跃成员 ∪ 活跃订阅者冻结，之后取消订阅不影响在途消息。
- SSE 可选通知端点（ADR-0011）尚未实现；轮询为必需基线。
- 公告 Fan-out 的速率限制、DLQ 管理/重放接口、批量进度聚合留待后续。
- Connector 的 Artifact 上传随 M5 接入；未做 Windows/macOS 实机验证（当前在 Linux 测试环境验证）。
- `deliveries` 的 `available_at` 对应 04 §6 索引中的 `next_retry_at`；`inbox_entries.recipient_principal_id` 对应 `agent_id`。
