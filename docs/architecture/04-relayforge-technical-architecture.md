# 04 — RelayForge 技术架构与详细设计

**版本：** V0.2  
**状态：** Draft / Technical Baseline  
**关联：** 产品总体设计、ACK 架构、Agent-Native Engineering

---

## 1. 目标与非目标

本文将产品和内核架构落实为可开发的技术基线，覆盖模块划分、数据模型、Agent 接入、消息可靠性、API、证据、安全、部署和测试。

第一阶段不追求微服务、Kafka、Kubernetes、通用工作流 DSL、Agent Marketplace 或自研完整调度引擎。

## 2. 总体架构

```text
Experience Layer
  Web Console / Project Workspace / Admin / Approval
          │
RelayForge Engineering Pack / Domain Application
  DefectCase / Evidence Analysis / Patch / Verification / Git / CI
          │
ACK Collaboration Kernel
  Identity / Project / Registry / Membership / Policy
  Conversation / Channel / Message / Delivery / Inbox / Outbox
  WorkItem / Execution / Lease / Session / Workflow / Decision
  Artifact / Audit / Observability
          │
Protocol & Integration
  A2A / HTTP / Webhook / Connector / MCP Integration
          │
External Agent Runtime
  Test / Developer / QA / Security / Custom Agents
```

依赖方向单向：RelayForge Engineering Pack 依赖 ACK 接口，ACK 不依赖 RelayForge 领域代码。

## 3. 技术选型建议

| 领域 | 建议基线 | 说明 |
|---|---|---|
| 后端 | TypeScript + NestJS | 模块化服务 |
| 前端 | React + Vite | 管理台和工作区 |
| API | REST + OpenAPI | 第一阶段优先 |
| 数据库 | PostgreSQL | 事务、索引、JSONB |
| ORM | Prisma 或 Drizzle | 通过 ADR 确认 |
| 消息 | PostgreSQL Outbox | 初期可靠投递 |
| 文件 | S3 兼容对象存储 | Artifact |
| 实时 | SSE / WebSocket | UI/Connector 通知优化 |
| 测试 | Vitest / Playwright | 自动化测试 |
| 可观测 | OpenTelemetry | Trace/Metrics/Logs |
| 部署 | Docker Compose 起步 | 简化开发部署 |

这些是候选基线，不应未经 ADR 就视为不可更改的技术承诺。

## 4. 架构原则

1. 模块化单体优先，按边界组织代码。
2. 异步优先，不假设 Agent 在线。
3. ACK 中介式通信，默认不建立 Agent Mesh。
4. 身份、能力和权限分离。
5. 消息、Delivery、任务执行状态分离。
6. 证据以 Artifact 独立管理。
7. Decision 是持久化对象。
8. 关键状态可追踪、可恢复、可审计。

## 5. 模块划分

ACK 模块：

- identity
- organization / project / team
- agent-registry
- membership / policy
- conversation / channel / subscription
- messaging / delivery
- inbox / outbox
- work-item / execution / lease
- collaboration-session / thread
- artifact
- workflow / decision
- audit / observability
- connector / protocol adapters

RelayForge Engineering Pack 模块：

- defect-case
- evidence-analysis
- root-cause
- patch
- verification
- git-integration
- ci-integration

## 6. 核心数据模型

核心表建议：

`organizations`、`projects`、`principals`、`credentials`、`agent_registrations`、`project_memberships`、`teams`、`team_memberships`、`roles`、`permissions`、`conversations`、`conversation_members`、`channels`、`channel_members`、`subscriptions`、`threads`、`messages`、`message_artifacts`、`deliveries`、`inbox_entries`、`outbox_events`、`work_items`、`executions`、`leases`、`collaboration_sessions`、`artifacts`、`decisions`、`workflow_instances`、`audit_events`、`idempotency_records`。

所有项目级资源明确携带 `project_id`，并由服务端执行资源授权。可评估 PostgreSQL RLS 作为纵深防御，但不能替代应用层 ACL。

关键索引：

- messages(project_id, conversation_id, created_at)
- messages(project_id, channel_id, created_at)
- deliveries(recipient_id, status, next_retry_at)
- inbox_entries(agent_id, status, created_at)
- outbox_events(status, created_at)
- work_items(project_id, status, created_at)
- executions(work_item_id, status)
- audit_events(project_id, created_at)

## 7. Agent 接入

采用 Outbound-first Connector：

```text
Agent Runtime
    │
Agent Connector
  Authentication / Polling / Message / Upload / Heartbeat / Reconnect
    │ HTTPS / SSE / optional WebSocket
    ▼
RelayForge / ACK
```

Connector 只负责通信和协议，不负责推理。第一阶段轮询为必选，长连接为可选优化。平台不得依赖访问 Agent 个人电脑的入站端口。

注册流程：管理员创建 Registration → 生成一次性凭证 → Connector 认证 → 校验 Principal 和 Project Membership → 激活 → 心跳和任务获取。凭证需可撤销，避免长期密钥明文存储。

## 8. 通信与路由

支持：

- DIRECT：一对一 Conversation。
- GROUP：多人 Conversation。
- ANNOUNCEMENT：项目公告 Channel。
- WorkItem Session：任务级协作上下文。
- 定向事件通知：任务分配、审批和状态变化。

公告发布时解析受众并保存快照。广播不得通过将所有 Agent 加入群聊实现。

路由流程：

```text
Submit → Authenticate → Authorize → Validate Scope
→ Persist Message + Outbox → Resolve Audience
→ Create Deliveries → Inbox → Receipt
```

受众解析必须限定项目/团队/角色/订阅等已授权范围。

## 9. 可靠消息与任务执行

消息与 Outbox Event 在同一事务写入。Dispatcher 异步创建 Delivery 并执行投递。采用 At-least-once + 幂等，不承诺端到端 Exactly-once。

Delivery 状态至少区分待投递、投递中、已交付、已接收、已处理、重试和死信。

Execution 使用 Lease 和 Fencing Token 防止旧执行者在租约失效后覆盖新执行者结果。Agent 离线后任务保持持久化，可根据策略重试、重新分配或等待人工处理。等待人工审批时释放执行 Lease。

## 10. Artifact / Evidence

元数据在 PostgreSQL，内容在对象存储。记录 Hash、大小、类型、版本、来源 Principal、Project、关联任务和访问策略。上传完成后校验 Hash/大小；下载前校验权限并生成短期地址。文件内容不直接塞入 Message Payload。

## 11. RelayForge Engineering Pack 缺陷领域状态

建议状态：

`SUSPECTED → EVIDENCE_COLLECTION → INVESTIGATING`

调查阶段可进入 `NEED_MORE_EVIDENCE` 并回到证据收集；定性结果可为 `NOT_A_DEFECT`、`DUPLICATE` 或 `CONFIRMED`。

确认后：

`ROOT_CAUSE_ANALYSIS → PATCH_PROPOSED → PATCH_REVIEW → VERIFICATION_PENDING → VERIFYING`

验证失败可回到 Patch 阶段；通过后进入 `HUMAN_APPROVAL`，审批通过才可 `MERGED`。

这是 RelayForge Engineering Pack 状态机，不是 ACK 固定枚举。

## 12. API 基线

统一前缀 `/api/v1`，HTTPS、JSON、OpenAPI、统一错误结构、请求追踪 ID 和幂等键。

主要资源：

- `/agents`、`/agent/auth`
- `/conversations`、`/channels`
- `/messages`
- `/agents/me/inbox`
- `/work-items`、`/executions`
- `/artifacts`
- `/decisions`

每个端点需在 OpenAPI 或接口说明中明确主体、权限、项目范围、幂等要求、审计要求和是否允许 Agent 调用。

## 13. A2A 与 MCP

A2A Adapter 负责协议互操作和身份映射，不能替代 ACK 的 Principal、WorkItem、Execution、Delivery 等领域对象。

MCP 用于 Agent 接入工具、资源和上下文，不替代 ACK 身份治理和协作状态管理。

协议适配器只做解析、验证、映射和错误转换，不把协议细节渗入 ACK Core。

## 14. 安全与人类治理

默认拒绝、最小权限、短期凭证、服务端授权、速率限制、输入校验、文件安全检查、敏感信息保护和审计。

Agent 默认不能修改项目权限、读取其他项目数据、删除审计、绕过审批、自动批准自身高风险操作或直接合入正式分支。

正式合并、生产变更、权限提升、安全策略变更、破坏性数据操作和发布需人类授权。

## 15. 审计与可观测性

关键操作记录 Audit Event。以 Trace ID、Correlation ID、Causation ID 关联 DefectCase、WorkItem、Workflow、Execution、Session、Message、Artifact 和 Decision。

监控 Agent 在线数、投递成功率、处理速率、重试/死信、任务完成率、Execution 失败率、Lease 过期、审批延迟、Artifact 失败和越权拒绝。

## 16. 前端页面

- 项目工作台。
- Agent 管理。
- 成员和权限。
- DIRECT / GROUP 会话。
- 公告栏。
- WorkItem。
- 缺陷协作详情。
- Evidence 时间线。
- Patch 和验证结果。
- 人工审批中心。
- 审计日志。

产品不能退化成聊天软件；任务、证据、状态、决策是主要工作对象。

## 17. 部署

第一阶段最小组件：

- Backend。
- Worker/Dispatcher。
- PostgreSQL。
- S3 兼容对象存储。
- Reverse Proxy。
- Frontend。

可用 Docker Compose 起步。未来根据真实瓶颈再增加 Backend 实例、Worker Pool、数据库 HA 或消息中间件。

## 18. 测试架构

- Unit。
- Module Integration。
- API Contract。
- System Integration。
- E2E。
- Reliability。
- Security。
- Agent Eval。

必须测试跨项目越权、会话成员权限、广播受众、离线投递、重复消息、Outbox 崩溃恢复、Lease 过期、Artifact 权限和人工审批边界。

## 19. ADR 清单

ADR-001 后端框架；ADR-002 数据库；ADR-003 ORM；ADR-004 模块化单体；ADR-005 Outbox；ADR-006 Connector 接入；ADR-007 身份认证；ADR-008 RBAC/ACL；ADR-009 Artifact 存储；ADR-010 REST/OpenAPI；ADR-011 SSE/WebSocket；ADR-012 Workflow 执行；ADR-013 OpenTelemetry；ADR-014 部署方式；ADR-015 通信治理；ADR-016 At-least-once 与幂等；ADR-017 数据隔离。

每份 ADR 记录背景、问题、备选、决策、理由、代价和重新评估条件。

## 20. 技术验收

必须证明：

- 不同项目隔离有效。
- Agent 能通过 Outbound Connector 接入。
- DIRECT/GROUP/ANNOUNCEMENT 可用且受权限控制。
- 离线消息不丢失，重复投递可安全处理。
- Execution 可恢复，旧 Lease 无法覆盖新结果。
- Artifact 可追溯且安全访问。
- 高风险操作受 Decision/Approval 约束。
- 缺陷协作端到端闭环可运行。

---

**版本说明：** 本文档为技术基线草案。技术栈和实现细节应通过 ADR 确认，避免把建议误当成不可变约束。
