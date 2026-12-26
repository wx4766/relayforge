# M4 实施记录（Durable Work）

本文件记录 M4-01 – M4-04 的落地实现、契约、权限模型提案、安全边界与验证证据；不修改 ADR 基线正文。采用“先薄切穿通、再补全”的推进方式（见 `docs/development/milestone-tracker.md`）。

## M4 权限模型扩展提案（待人类批准）

依据 `AGENTS.md §9` 与 `docs/development/permission-catalog.md`，权限模型变更需人类批准；以下扩展已在 `feat/m4-durable-work` 分支实现并通过测试，**合入 `main` 前需老汪批准**。

- **新增 11 项权限**（总计 25 → 36）：
  - `ack.work_item.read` / `ack.work_item.manage`
  - `ack.execution.read` / `ack.execution.manage`
  - `ack.session.read` / `ack.session.manage`
  - `ack.workflow.read` / `ack.workflow.manage`
  - `ack.decision.read` / `ack.decision.request` / `ack.decision.decide`
- **角色映射新增 26 条**（总计 46 → 72；系统角色仍为 5 个）：
  - `PROJECT_ADMIN`：全部 11 项（含 `ack.decision.decide`）
  - `PROJECT_MEMBER`：除 `ack.decision.decide` 外的 10 项
  - `PROJECT_VIEWER`：`work_item.read`、`execution.read`、`session.read`、`workflow.read`、`decision.read`
- **人类专属边界**：`HUMAN_ONLY_PERMISSIONS` 新增 `ack.decision.decide`（Agent 不能批准/拒绝决策，403 `HUMAN_REQUIRED`）。`execution.manage`、`workflow.manage`、`session.manage`、`work_item.manage` 保持 Agent 可用以满足协作执行。
- **新增拒绝原因码**：`SESSION_MEMBERSHIP_MISSING`、`SESSION_FACILITATOR_REQUIRED`、`SESSION_CLOSED`、`EXECUTION_OWNER_REQUIRED`、`SELF_APPROVAL_FORBIDDEN`。
- **新增审计动作（24 个）**：`work_item.created/updated/status_changed`、`execution.started/lease_renewed/completed/failed/cancelled/lease_expired/waiting`、`session.created/participant.added/participant.removed/closed`、`workflow.created/event_received/completed/failed/cancelled`、`decision.requested/approved/rejected/expired/cancelled`。
- **服务层附加约束**（不是新权限码）：执行取消仅允许所属 Agent 或人类 `PROJECT_ADMIN`；决策审批禁止请求人自批（403 `SELF_APPROVAL_FORBIDDEN`）；会话变更需 ACTIVE 参与者且为 `FACILITATOR`。

## 数据模型与迁移

- **迁移**：`prisma/migrations/20261226040000_m4_durable_work/migration.sql`（additive only，forward-fix 回滚）。
  - 新增枚举：`WorkItemStatus`、`WorkItemPriority`、`ExecutionStatus`、`LeaseStatus`、`CollaborationSessionStatus`、`SessionParticipantRole`、`SessionParticipantStatus`、`WorkflowInstanceStatus`、`DecisionStatus`。
  - 新增 7 张表（全部含 `project_id NOT NULL`，除 `session_participants` 等通过外键/项目列约束）：
    - `work_items`（标题/描述/状态/优先级/负责人/`domain_ref` 不透明 JSON/创建人/关闭时间；索引 `(project_id, status, created_at)`、`(project_id, assignee_principal_id)`、`(project_id, priority)`）。
    - `executions`（`project_id`、`work_item_id`、`agent_principal_id`、`attempt_number`、状态、结果/错误、起止时间；唯一 `(work_item_id, attempt_number)`；索引 `(project_id, work_item_id, status)`）。
    - `leases`（`execution_id` 唯一、`agent_principal_id`、`fencing_token`、状态、`expires_at`、`last_renewed_at`；唯一 `(work_item_id, fencing_token)`；索引 `(status, expires_at)`、`(project_id, work_item_id, status)`；**部分唯一索引** `leases_single_active_per_work_item ON leases(work_item_id) WHERE status='ACTIVE'` 保证每个 WorkItem 至多一个有效写入权）。
    - `collaboration_sessions`（标题、`context` JSON、`work_item_id`、`conversation_id` 唯一、状态、创建人、关闭时间；索引 `(project_id, work_item_id, status)`）。
    - `session_participants`（`session_id`、`principal_id`、角色 `FACILITATOR/PARTICIPANT`、状态 `ACTIVE/REMOVED`、`joined_at/removed_at`；唯一 `(session_id, principal_id)`；索引 `(project_id, principal_id, status)`）。
    - `workflow_instances`（`work_item_id` 可空、`definition_key/version`、状态、`state` JSON、`waiting_event_name`、`waiting_decision_id`、乐观版本 `version`、`completed_at`；索引 `(project_id, status, created_at)`、`(project_id, work_item_id)`）。
    - `decisions`（`workflow_instance_id?`、`work_item_id?`、`decision_type`、`resource_type/resource_id/action` 绑定、请求人、`reason`、`payload`、状态、`resolution_note`、处理人/时间、`expires_at`；索引 `(project_id, status, created_at)`、`workflow_instance_id`、`work_item_id`、`(resource_type, resource_id)`）。
  - 幂等种子：11 项新权限、26 条角色权限（`ON CONFLICT DO NOTHING`），累计 36 权限 / 5 角色 / 72 条角色权限映射。
  - 不修改既有表；无破坏性变更。

## M4-01 WorkItem

- **实现位置**：`backend/src/work/work-items.service.ts`、`work-items.controller.ts`、`dto/work-item.dto.ts`。
- **路由**：`POST/GET /projects/:projectId/work-items`、`GET/PATCH :workItemId`、`GET :workItemId/history`（`GET :workItemId/executions` 由执行服务提供，`GET/POST :workItemId/sessions` 由会话服务提供）。
- **语义**：
  - 通用字段仅包含标题、描述、状态（`OPEN/IN_PROGRESS/WAITING/DONE/CANCELLED`）、优先级（`LOW/NORMAL/HIGH/URGENT`）、负责人（可选活跃项目成员）、`domainRef`（不透明 JSON，≤16KB，不建立领域表外键）；**不包含 DefectCase 等领域字段**。
  - 状态转换：`OPEN/IN_PROGRESS/WAITING` 之间可互转并可进入终态 `DONE`/`CANCELLED`；终态不可再变更（409）；进入终态记录 `closedAt`。状态转换使用 `where id + status` 条件更新，防止并发覆盖（R4-03）。
  - 空 PATCH 为无操作（不写库、不审计）；`assigneePrincipalId` 必须是活跃项目成员（跨组织/未知 404，非项目成员 409）。
  - 任务历史：`GET :workItemId/history` 返回按时间排序的审计事件（`work_item.created/updated/status_changed` 等），由审计表承载，不引入冗余历史表。
- **验证**：`tests/integration/durable-work.integration.test.ts`（创建/过滤/更新/状态机/空 PATCH/负责人校验/历史审计/只读角色边界）。

## M4-02 Execution / Lease

- **实现位置**：`backend/src/work/executions.service.ts`、`executions.controller.ts`、`dto/execution.dto.ts`。
- **路由**：`GET/POST /projects/:projectId/work-items/:workItemId/executions`、`GET /projects/:projectId/executions/:executionId`、`POST :executionId/lease/renew`、`POST :executionId/complete`、`POST :executionId/fail`、`POST :executionId/cancel`。
- **语义**：
  - 仅 AGENT 可启动执行（人类 403 `AGENT_REQUIRED`，审计记录 `ack.execution.manage`）；WorkItem 终态（`DONE`/`CANCELLED`）不可启动（409）。
  - 启动时 `SELECT ... FOR UPDATE` 锁定 WorkItem 行，先回收该 WorkItem 已过期租约，再校验无 ACTIVE 租约；`attemptNumber` 与 `fencingToken` 单调递增（按 WorkItem 最大已有值 +1）；创建 Execution（`RUNNING`）与 Lease（`ACTIVE`，默认 TTL 300s，可配 5–3600s）；若 WorkItem 为 `OPEN` 则置 `IN_PROGRESS`。
  - **单一有效写入权**：服务层行锁 + 部分唯一索引 `leases_single_active_per_work_item` 双重保证；重复启动返回 409。
  - **Fencing**：`renew`/`complete`/`fail` 必须持有执行所属 Agent 身份与当前 `fencingToken`；token 不匹配（409，不回显当前 token）、租约非 ACTIVE/执行非 RUNNING、或租约已过期均被拒绝；所有租约状态更新以 `(id, status=ACTIVE, fencing_token, expires_at > now)` 条件执行，防止过期租约被续租或完成（R4-01）；过期时惰性将 Lease/Execution 置 `EXPIRED` 并写 `execution.lease_expired` 审计。
  - 完成/失败释放租约（`RELEASED`）并记录结果/错误与结束时间；重复完成/失败 409；失败后可重新启动新执行（attempt/token 递增）实现 Retry。
  - 取消：仅执行所属 Agent 或人类 `PROJECT_ADMIN`（其他成员/Agent 403 `EXECUTION_OWNER_REQUIRED`，R4-02）；将非终态执行置 `CANCELLED` 并释放 ACTIVE 租约；终态取消 409。
  - 过期检测：`Expirations` 由 `ExecutionsService.expireDueLeases(now)` 批量回收，`worker.ts` 每轮调度后调用；`renew` 等操作也会在遇到过期租约时惰性结算。
  - 执行历史：`GET .../executions` 按 `attemptNumber` 升序列出全部尝试及租约；`GET /executions/:id` 读取单次执行。
- **验证**：`tests/integration/durable-work.integration.test.ts`（单活跃租约、fencing token 拒绝、续租、所有权校验、完成/失败/取消、过期惰性结算、Worker 批量过期、5 次尝试历史与审计）。

## M4-03 Collaboration Session

- **实现位置**：`backend/src/work/sessions.service.ts`、`sessions.controller.ts`、`dto/session.dto.ts`；`policy.service.ts` 的 `requireSession`；`conversations.service.ts`、`messages.service.ts` 的联动保护。
- **决策 D-01（采用默认建议）**：Session 绑定一个专属 GROUP Conversation（创建 Session 时在同一事务创建），Session 参与者即该会话成员，消息继续复用 M2 消息端点，不改 `messages` 表结构。
- **路由**：`GET/POST /projects/:projectId/work-items/:workItemId/sessions`、`GET /projects/:projectId/sessions/:sessionId`、`GET/POST :sessionId/participants`、`DELETE :sessionId/participants/:principalId`、`POST :sessionId/close`。
- **语义**：
  - 创建会话：需要 `ack.session.manage`；参与者 ≤ 50（含创建者，去重；R4-05），每位成员必须是活跃项目成员/活跃协作者（未知 404，非项目成员或停用 Agent 409）；创建者自动成为 `FACILITATOR` 与会话 OWNER；`context` 为不透明 JSON（≤16KB）；同时写 `conversation.created` 与 `session.created` 审计。
  - **独立 Session ACL**：`requireSession` 先校验项目范围，再要求 ACTIVE `session_participants` 记录；非参与者（即使是项目管理员或 `session.read` 持有者）读取会话/参与者列表均 403 `SESSION_MEMBERSHIP_MISSING`；工作项下的会话列表只返回调用者活跃参与的会话。
  - 成员变更与关闭：仅 `FACILITATOR` 可添加/移除成员与关闭会话（非 facilitator 403 `SESSION_FACILITATOR_REQUIRED`）；已关闭会话的成员变更 403 `SESSION_CLOSED`；FACILITATOR 自身不可被移除（409，需关闭会话）；添加重复活跃成员 409；重新加入重置 `joinedAt`（历史消息按 M2 规则不回放），会话成员与专属 conversation 成员同步；关闭会话幂等（重复关闭 200 不重复审计）。
  - **与 Conversation/Message 的完整性**：session 专属 conversation 不允许通过通用会话 API 增删成员（409 `Conversation membership is managed by its collaboration session`）；关闭后向该会话发送消息/回复返回 409 `Collaboration session is closed`；读取历史仍对参与者开放。
- **验证**：`tests/integration/durable-work.integration.test.ts`（参与者 ACL、管理员非参与者拒绝、facilitator 专属权限、成员增删/重加历史隐藏、conversation 成员保护、关闭后拒绝变更与发消息、会话列表过滤）。

## M4-04 Workflow / Decision

- **实现位置**：`backend/src/work/workflow-registry.service.ts`、`workflows.service.ts`、`workflows.controller.ts`、`decisions.service.ts`、`decisions.controller.ts`、`dto/workflow.dto.ts`、`dto/decision.dto.ts`。
- **路由**：
  - `GET /projects/:projectId/workflow-definitions`、`POST/GET /projects/:projectId/workflow-instances`、`GET :workflowInstanceId`、`POST :workflowInstanceId/events`、`POST :workflowInstanceId/cancel`。
  - `POST/GET /projects/:projectId/decisions`、`GET :decisionId`、`POST :decisionId/approve`、`POST :decisionId/reject`。
- **Workflow 语义（受控步骤，代码注册）**：
  - `WorkflowRegistry` 在构建时注册内置定义（`docs/architecture/05 §7.3`）：`ack.workflow.approval-gate@1.0`（步骤 `REQUEST_DECISION` → 人工决策批准完成 / 拒绝或过期失败）与 `ack.workflow.event-gate@1.0`（步骤 `WAIT_FOR_EVENT`，事件 `ack.workflow.resume` 完成后合并事件名与载荷进 `state`）；支持 `register()` 扩展，拒绝重复定义；不支持任意 DSL/运行时热加载。
  - 实例持久化于 `workflow_instances`，状态 `RUNNING/WAITING_EVENT/WAITING_DECISION/COMPLETED/FAILED/CANCELLED`，带 `version` 乐观递增；`workItemId` 可空，引用 WorkItem 时校验项目范围。
  - 事件驱动：只有 `WAITING_EVENT` 且事件名匹配时接受信号并完成（409 其他情况）；`cancel` 可将非终态实例置 `CANCELLED` 并同步取消其 PENDING 决策（先锁决策后锁工作流，与决策解决保持同一锁序避免死锁，R4-04）。
  - **人工等待不持有 Execution Lease**：创建实例进入 `WAITING_DECISION`/`WAITING_EVENT` 时，若创建者（Agent）在关联 WorkItem 上持有 ACTIVE 租约，则在同一事务释放该租约（`RELEASED`）、其执行置 `WAITING` 并审计 `execution.waiting`；不触碰他人的租约；另一 Agent 可在等待期间立即启动新执行（新 attempt/fencing token）。
- **Decision 语义（02 §10 / 05 §8）**：
  - 一等多表记录绑定 `resourceType/resourceId/action`、决策类型、请求人、理由与可选 payload（≤16KB）、截止时间（`expiresAt` 可空）；支持独立创建（`ack.decision.request`）或由 workflow 审批步骤创建（绑定 WorkItem 或 WorkflowInstance）。
  - **人类审批边界**：`approve`/`reject` 需 `ack.decision.decide`（人类专属）；Agent 调用 403 `HUMAN_REQUIRED`；请求人自批 403 `SELF_APPROVAL_FORBIDDEN`；非 `PROJECT_ADMIN` 人类成员 403 `ROLE_PERMISSION_MISSING`。
  - 决策状态：`PENDING → APPROVED/REJECTED/EXPIRED/CANCELLED`；已解决再次处理 409；过期决策在审批/查询时惰性置 `EXPIRED`，并由 `DecisionsService.expireDueDecisions(now)`（Worker 每轮调用）批量结算，写 `decision.expired` 审计。
  - 与 Workflow 联动：解决/过期/取消关联的 WAITING_DECISION 实例时，在同一事务转换实例为 `COMPLETED`（批准）/`FAILED`（拒绝或过期）/`CANCELLED`（工作流取消），写对应 `workflow.*` 审计；`cancel` 同步将 PENDING 决策置 `CANCELLED`。
- **验证**：`tests/integration/workflow-decisions.integration.test.ts`（决策请求/审批/拒绝、Agent 禁止审批、自批禁止与独立审批人、过期惰性/批量、Workflow 事件门与审批门、等待释放租约并允许重试执行、拒绝/过期/取消联动、过滤与越权读取）、`tests/unit/m4-components.test.ts`（权限/人类专属、注册表、校验辅助）。

## 契约、授权覆盖与测试证据

- **OpenAPI**：111 个操作 / 81 个 path / 84 个 Schema / 25 个参数；新增 tag `work-items`、`executions`、`sessions`、`workflows`、`decisions` 与 30 个操作；所有新操作带 `x-ack-*` 治理元数据，`docs/api/endpoint-catalog.md` 自动生成。
- **授权清单**：107 条受保护路由（96 条 `crossTenant`），`pnpm check:authz` 通过（111 控制器路由 / 4 公开 / 107 受保护）。
- **跨租户安全**：`tests/security/cross-tenant.security.test.ts` 覆盖全部 107 条受保护路由未认证 401 与 96 条跨租户拒绝；状态零变更快照新增 `work_items`、`executions`、`leases`、`collaboration_sessions`、`session_participants`、`workflow_instances`、`decisions`。
- **契约测试**：`tests/contract/m4-api.contract.test.ts` 1 条，覆盖全部 M4 响应 Schema（WorkItem/Execution/Lease/Session/SessionParticipant/WorkflowInstance/WorkflowDefinition/Decision 及数组、204、409 错误信封）。
- **测试汇总（本轮实跑）**：32 个文件 / 178 条全部通过；`pnpm test:migration` 在全新数据库 PASSED（35 张表、36/5/72 种子、`messages_immutable` 触发器、5 条迁移记录、幂等重跑）；`pnpm check` 通过（无 DB 时 76 passed / 102 skipped）；`pnpm build` 通过；`pnpm check:audit` 无已知漏洞。

## 已知限制与后续

- **权限模型变更待批准**：合并 `main` 前需批准 M4 权限目录/角色映射/人类专属边界扩展（见文首提案）。
- Workflow 内置仅两个通用受控定义；领域状态机（DefectCase）与更复杂步骤（Invoke Domain Handler / Create WorkItem / Request Evidence）在 M6–M7 注册实现；无任意工作流 DSL。
- 执行取消当前限制为所属 Agent 或人类 `PROJECT_ADMIN`；若未来需要独立协调者角色，可新增权限或领域策略。
- Decision 列表/读取对项目内 `decision.read` 持有者开放（含 payload）；敏感 payload 应避免放入决策对象（放 Artifact，M5）。
- 移除项目成员不会级联清理其 session participant/conversation 成员行（访问仍被 `requireProject` 即时阻断，重新加入项目会恢复原协作身份，沿用 M2/M3 评估结论）；列表/参与者视图可能显示已移除项目成员直到业务关闭会话。
- 工作项/执行/会话/决策等列表返回数组（未分页），规模增长后需分页；M4 新写接口尚未接入 `Idempotency-Key`（沿用 M3 已知限制）。
- 工作流等待释放租约后原执行保持 `WAITING`，恢复需由 Agent 启动新的 Execution attempt（新 attempt/fencing token）；不自动恢复旧执行。
- `workflow.signalEvent` 载荷与事件信息合入 `workflow_instances.state.event` 并受 16KB 预算约束（R4-05）。
