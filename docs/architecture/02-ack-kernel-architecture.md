# 02 — ACK：Agent Collaboration Kernel 通用内核架构设计

**版本：** V0.3  
**状态：** Draft / Architecture Baseline  
**定位：** RelayForge 的通用协作内核（ACK），从真实产品实践中逐步抽取

---

## 1. ACK 定义

ACK（Agent Collaboration Kernel）是面向异构自治 Agent 与人类协作的通用运行时内核，提供身份信任、组织项目边界、受治理通信、任务与执行管理、证据交接、工作流决策、可靠投递、审计和可观测能力。

ACK 不是 Agent Runtime，不负责大模型推理、工具执行本身或具体领域业务。

**架构策略：Product-driven Architecture + Kernel Extraction。** 先在 RelayForge 中实现真实能力，再将稳定且可复用的机制抽离为 ACK；不预先构建空泛的“万能 Agent 平台”。

## 2. 设计目标与非目标

### 目标

- 管理人类和 Agent 的统一身份及信任边界。
- 支持多组织、多项目和团队隔离。
- 支持 DIRECT、GROUP、Channel、公告和任务级 Session。
- 支持异步、持久化、可恢复的消息投递。
- 支持 WorkItem、Execution、Lease 和 Workflow。
- 支持 Artifact/Evidence 的引用、访问控制和溯源。
- 将人类 Decision 作为一等持久化对象。
- 提供策略治理、审计和跨 Agent 可观测能力。
- 对外支持 A2A、HTTP、Webhook 等协议适配。

### 非目标

- 不运行 Agent 推理。
- 不管理具体 LLM Provider。
- 不成为通用工具执行沙箱。
- 不内置软件工程领域对象。
- 不提供无限制 Agent 自动发现。
- 不承诺任意领域、任意工作流无需扩展即可适用。

## 3. 分层架构

```text
L0  External Agent Runtime
    Test Agent / Developer Agent / Custom Agent
                │
L1  Protocol & Channel Adapters
    A2A / HTTP / Webhook / Connector / MCP Integration
                │
L2  ACK Generic Collaboration Kernel
    Identity / Trust / Registry / Project / Membership
    Conversation / Channel / Subscription / Message / Delivery
    WorkItem / Execution / Lease / Session / Workflow
    Artifact / Decision / Policy / Audit / Observability
                │
L3  Domain Application
    RelayForge DefectCase / Patch / Verification / Git / CI
                │
L4  Experience & Integration
    Console / Domain UI / IM / External Systems
```

依赖方向必须单向：Domain Application 依赖 ACK 接口，ACK 不依赖领域应用。

## 4. 核心领域对象

| 对象 | 定义 | 不应混淆为 |
|---|---|---|
| Organization/Tenant | 租户安全边界 | Project |
| Project/Workspace | 协作空间和项目范围 | Agent Runtime |
| Principal | 人或 Agent 的安全主体 | Agent Capability |
| Agent Registration | Agent 实例注册、版本、Runtime、状态 | Principal 本身 |
| Membership | Principal 在组织/项目/团队的成员关系 | Agent 注册 |
| Conversation | DIRECT/GROUP 通信关系 | WorkItem |
| Channel | 持久化主题/公告通道 | 群聊 |
| Collaboration Session | 围绕目标的一段阶段性协作上下文 | Conversation 或 Workflow |
| Thread | 消息主题/回复链 | Session |
| Message | 通信载荷和元数据 | Delivery |
| Delivery/Receipt | 向接收方投递及回执状态 | 消息内容 |
| Subscription | 对通道/事件的订阅规则 | ACL |
| Audience | 广播受众及解析快照 | 全项目成员动态集合 |
| WorkItem | 待协作完成的目标 | Execution |
| Execution/Attempt | Agent 对 WorkItem 的一次执行尝试 | Assignment |
| Lease | 有期限的执行权租约 | WorkItem 所有权 |
| Artifact | 文件或结构化产物元数据 | Message Payload |
| Decision | 人类或策略决策记录 | 普通聊天消息 |
| Workflow Instance | 有持久状态的流程实例 | 任意聊天线程 |
| Event | 领域状态变化的事实记录 | 命令 |

## 5. 多 Agent 通信架构

### 5.1 DIRECT

一对一 Conversation。发送者、接收者、项目范围和资源权限均需验证；默认经过 ACK 中介，不以 Agent 私网直连作为基础机制。

### 5.2 GROUP

多个 Agent 和人类围绕明确议题协作。必须定义成员、角色、加入/退出、历史消息可见性和上下文边界。

### 5.3 Channel / ANNOUNCEMENT

Channel 是持久化主题空间。公告是特殊通道类型，发布时解析 Audience，记录受众快照、发布者、时间、版本和 Delivery 结果。更正以新公告发布，保留原始记录。

### 5.4 WorkItem Session

围绕 WorkItem 的任务级协作上下文。一个 WorkItem 可有多个 Session，例如调查、方案讨论、验证和审批准备。每个 Session 仅邀请最小必要参与者。

### 5.5 定向事件通知

任务分配、补充证据请求、审批请求和状态变化等通知应作为事件/通知机制，不必全部变成聊天消息。

## 6. 权限与隔离

采用默认拒绝、显式授权。授权链至少包含：

1. Principal 身份有效。
2. Organization Membership 有效。
3. Project Membership 有效。
4. Conversation/Channel/Session 成员关系有效。
5. Artifact 或其他资源 ACL 允许。
6. 当前 Action 被策略允许。

权限检查必须在服务端执行，不能只靠前端隐藏。成员撤权后，未来访问应立即受限；历史消息是否继续可见按明确策略处理。跨项目默认隔离。

第一阶段建议 RBAC + Resource ACL；数据库 RLS 可作为纵深防御，不替代应用层授权。

## 7. 消息与可靠投递

### 7.1 消息模型

Message 包含 ID、Project、Conversation/Channel/Session 引用、Sender、Intent、Schema、Schema Version、Payload、Artifact References、Correlation ID、Causation ID 和时间戳。

ACK 提供通用 Intent，例如 REQUEST、RESPONSE、NOTIFY、HANDOFF、CLARIFICATION、APPROVAL_REQUEST、DECISION、ARTIFACT_PUBLISHED。领域语义通过 Schema 扩展，不将 HANDOFF/CHALLENGE/EVIDENCE/VERDICT 等全部固化为内核业务枚举。

### 7.2 投递模型

- Transactional Outbox：业务事务与待分发事件原子提交。
- Inbox：接收方持久化收件箱。
- Delivery：每个接收方独立投递记录。
- At-least-once：允许重复投递，接收方必须幂等。
- Retry：指数退避并设置上限。
- Dead Letter：不可恢复失败进入死信处理。
- Receipt：区分平台投递、Agent 接收、读取和处理完成。
- Fan-out：按 Channel Membership、Subscription 和 Audience 快照异步分发。

不要在请求线程中同步等待所有 Agent 完成投递。

## 8. WorkItem、Execution、Lease 与 Workflow

WorkItem 是协作目标；Execution 是某个 Agent 的一次执行尝试；Lease 是短期执行权。Assignment 不等于 Lease。

需要支持：

- 多次 Execution 和失败重试。
- Lease TTL 和续租。
- Lease 过期检测。
- Fencing Token，阻止过期执行者继续提交有效写入。
- 超时、取消和恢复。
- Workflow 持久化状态。
- 等待人工审批时释放执行 Lease。

初期采用数据库持久化状态机；当流程复杂度和运行可靠性要求真实增长时，再评估 Durable Execution 框架。

## 9. Artifact / Evidence

Artifact 元数据存储于关系型数据库，二进制内容存储于对象存储。记录内容 Hash、大小、类型、版本、来源 Principal、所属 Project、关联 WorkItem/Execution/Message、时间和访问策略。

消息引用 Artifact ID，不内嵌大文件。下载前校验权限并生成短期访问地址。Provenance 用于追溯来源，不等于内容可信；外部输入仍须验证。

## 10. Decision

Decision 是一等持久化对象，记录：

- 决策请求者和审批人。
- 决策类型和资源/操作范围。
- 可选项和决策策略。
- 证据快照。
- 截止时间。
- 理由和结果。
- 决策渠道与时间。
- 审计关联。

不能只把审批结果写成一条聊天消息。高风险操作必须绑定具体资源和具体动作。

## 11. Agent 接入

第一阶段 Outbound-first：

- Agent Connector 主动连接平台。
- 支持 HTTPS 轮询，长连接作为可选通知优化。
- Connector 负责认证、任务获取、消息收发、Artifact 上传、心跳、重连。
- Connector 不负责推理。
- Direct Callback 仅在网络可达且策略允许时使用。
- 凭证短期化、可撤销、最小权限。

## 12. 数据与部署架构

第一阶段推荐模块化单体：

- PostgreSQL：核心状态、消息、Delivery、Outbox、审计。
- S3 兼容对象存储：Artifact。
- Backend：REST API 和领域模块。
- Worker：Outbox Dispatcher、投递、超时和恢复任务。
- Connector：运行在 Agent 所在环境。

初期几十至数百 Agent 不要求微服务、Kafka 或 Kubernetes。数据模型和模块接口保持可横向扩展。

## 13. 核心模块

- Identity & Trust
- Organization / Project / Team
- Agent Registry
- Membership / Policy
- Conversation / Channel / Subscription
- Messaging / Delivery / Inbox / Outbox
- WorkItem / Execution / Lease
- Collaboration Session / Thread
- Artifact
- Workflow / Decision
- Audit / Observability
- Protocol Adapters / Connector

## 14. 安全与可观测性

安全基线：最小权限、短期凭证、默认拒绝、服务端授权、输入校验、文件安全检查、速率限制、敏感信息保护、高风险操作人工审批和不可随意篡改的审计记录。

可观测性通过 Trace ID、Correlation ID、Causation ID 关联 Agent 调用、消息、工具执行、状态转换和 Decision。可采用 OpenTelemetry，避免将敏感 Payload 放入 Metrics 标签。

## 15. 第一阶段必须实现

- Tenant/Project 隔离。
- Principal、Agent Registry、Membership、RBAC。
- DIRECT、GROUP。
- ANNOUNCEMENT 基础通道和受众快照。
- Message、Delivery、Inbox/Outbox。
- 离线获取、幂等、重试和基础回执。
- Artifact 元数据和安全访问。
- WorkItem、Execution、Lease 基础能力。
- Collaboration Session。
- 基础 Workflow 和 Decision。
- Audit。
- Outbound Connector。

## 16. 后续增强

- 复杂动态订阅。
- Agent 能力自动发现和语义路由。
- 跨组织联邦。
- 大规模流式广播。
- 复杂策略语言。
- 高级在线状态和已读状态。
- 多区域部署。
- 通用 Agent Marketplace。
- 通用向量记忆和自动上下文压缩。

## 17. 技术红线

1. ACK 不依赖 RelayForge Engineering Pack。
2. 不把 Agent Runtime 放入 ACK。
3. 不把消息送达等同于任务完成。
4. 不以 Exactly-once 作为分布式执行承诺。
5. 不允许无授权 Agent Mesh。
6. 不将公告广播实现为全员群聊。
7. 不把 Artifact 内容塞入 Message。
8. 不让等待人工审批的流程长期占用 Execution Lease。
9. 不将 Agent 能力声明当作权限。
10. 不在第一阶段过度微服务化。

## 18. 演进策略

先在 RelayForge Engineering Pack 验证真实工作流，再稳定 ACK API、Schema、SDK 和 Adapter。ACK 是否值得独立发行，应由第二领域验证和实际复用证据决定，而不是提前拆仓。

---

**版本说明：** V0.3 在 V0.2 基础上纳入项目/会话隔离、多形态通信、公告受众快照、异步可靠投递、Execution/Lease、Decision 与 A2A/MCP 协议适配边界，作为内核架构基线。
