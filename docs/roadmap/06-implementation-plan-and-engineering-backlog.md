# 06 — RelayForge 开发实施计划与工程任务分解

**版本：** V0.2  
**状态：** Draft / Execution Baseline  
**目标：** 将前五份架构文档拆解为 Agent 可领取、可独立实现、可测试和可验收的工程任务

---

## 1. 执行原则

### 1.1 从可运行骨架开始

先建立能启动、能测试、能迁移、能部署的最小系统，再逐步增加业务能力。不要同时启动所有模块，也不要让多个 Agent 无边界并行开发。

### 1.2 契约先行

每个模块开始编码前，先确认：
- 领域职责和非目标。
- API Contract。
- 数据模型和 Migration。
- 事件/Schema。
- 权限要求。
- 测试场景。
- 上下游依赖。

### 1.3 人类控制关键决策

Agent 可以产出 ADR 草案、实现和测试，但以下事项由人类确认：
- 技术栈和关键架构 ADR。
- 核心领域模型。
- 权限与安全策略。
- 破坏性 Migration。
- 生产部署。
- 正式合并和发布。

### 1.4 任务粒度

一个 WorkItem 应当有一个清晰目标，通常能由一个 Agent 在有限上下文中完成。避免“实现整个 ACK”这种无法验收的大任务。

## 2. 里程碑总览

| 阶段 | 目标 | 主要交付 |
|---|---|---|
| M0 | 工程基线 | Monorepo、CI、AGENTS.md、ADR、开发环境 |
| M1 | ACK Foundation | Identity、Project、Membership、Policy |
| M2 | Collaboration | Agent Registry、Conversation、Channel、Message |
| M3 | Reliable Delivery | Inbox/Outbox、Delivery、Connector、重试 |
| M4 | Durable Work | WorkItem、Execution、Lease、Session、Decision |
| M5 | Evidence | Artifact、对象存储、Provenance |
| M6 | RelayForge Engineering Pack | DefectCase、缺陷协同状态机 |
| M7 | End-to-End | Patch、Verification、Git/CI、人类审批 |
| M8 | Hardening | 安全、可靠性、负载、Eval、文档 |
| M9 | Extraction | Domain Pack 完善、第二领域验证、发布准备 |

阶段顺序表达依赖关系，不代表必须采用固定日历工期。每个里程碑通过验收门禁后才能进入下一阶段。

## 3. 仓库和工程基线任务（M0）

### EPIC M0-01：Monorepo 初始化

**任务：**
- 建立目录结构。
- 配置包管理器和 workspace。
- 配置 TypeScript、Lint、Formatter。
- 配置前后端开发命令。
- 建立环境变量模板。
- 建立本地 Docker Compose。
- 建立 README 和贡献指南。

**验收：**
- 新环境按文档可启动。
- 安装和构建可重复。
- 不包含真实密钥。
- CI 能执行基础检查。

### EPIC M0-02：Agent 工程规则

**任务：**
- 编写根目录 AGENTS.md。
- 编写模块级 AGENTS.md（仅在确有局部规则时）。
- 定义任务报告模板。
- 定义分支、提交和 PR 规则。
- 定义禁止 Agent 自行执行的操作。

**验收：**
- Agent 能按规则定位代码、运行测试和提交变更。
- 架构边界和人工批准点清楚。

### EPIC M0-03：ADR 与架构测试

**任务：**
- 提交技术栈 ADR。
- 提交 Modular Monolith ADR。
- 提交 Outbox、Connector、权限和 Artifact ADR。
- 建立模块依赖检查。
- 建立 API/Schema 版本规则。

**验收：**
- 每项关键决策有背景、备选、理由和代价。
- CI 能检测至少一类禁止依赖。

### EPIC M0-04：测试与 CI

**任务：**
- Unit Test。
- Integration Test 基础设施。
- API Contract Test。
- Migration Test。
- PR CI Workflow。
- 依赖和 Secret 扫描。

**验收：**
- PR 自动执行必需门禁。
- 测试失败会阻止合并。

## 4. ACK Foundation 任务（M1）

### EPIC M1-01：Principal 与认证

**范围：**
- Principal（HUMAN/AGENT）。
- Credential。
- Token 生命周期。
- 撤销。
- 身份审计。

**验收：**
- 无效、过期、撤销凭证均被拒绝。
- Token 不以明文存储。
- 人和 Agent 身份可区分。

### EPIC M1-02：Organization / Project

**范围：**
- Organization。
- Project。
- Team。
- 创建、查询、更新、禁用。
- 租户和项目作用域。

**验收：**
- 不同 Organization/Project 数据隔离。
- 所有项目资源可关联明确 project_id。

### EPIC M1-03：Membership / RBAC

**范围：**
- Project Membership。
- Team Membership。
- Role / Permission。
- Resource ACL。
- 默认拒绝。

**验收：**
- 无成员关系不能访问项目。
- 角色权限和资源 ACL 均经过服务端验证。
- 撤权后受保护访问被拒绝。

**专项测试：**
- 修改 project_id 越权。
- IDOR。
- 跨租户查询。
- 已撤销 Agent 重放旧 Token。

### EPIC M1-04：跨项目越权测试基线

**范围：**
- 建立独立的越权测试套件，覆盖跨 Organization/Project 读取、写入、列举与资源引用。
- 覆盖伪造 `project_id`、路径参数/查询参数替换、批量接口越权、通过 Artifact/Message 引用间接读取其他项目资源。
- 提供可复用的测试夹具与双项目、双租户种子数据。

**验收：**
- 每个受保护端点的越权请求在服务端被拒绝并记录审计事件。
- 越权用例纳入 CI 必需门禁，失败阻止合并。
- 新增受保护端点时必须同步新增越权用例（测试清单可检查）。

## 5. Agent Registry 与通信任务（M2）

### EPIC M2-01：Agent Registry

**范围：**
- Agent Registration。
- Runtime Type。
- Capability Metadata。
- Version。
- Status。
- Heartbeat。
- Suspend / Revoke。

**验收：**
- Agent Registration 与 Principal 分离。
- ACTIVE 和 ONLINE 状态不混为一谈。
- 被撤销 Agent 无法继续获取任务。

### EPIC M2-02：Conversation

**范围：**
- DIRECT。
- GROUP。
- 成员管理。
- Thread。
- 历史访问控制。

**验收：**
- 只有合法成员可读写。
- 加入和移除成员行为有明确历史可见性规则。
- 跨项目会话创建被拒绝。

### EPIC M2-03：Channel / Announcement

**范围：**
- PROJECT_PUBLIC。
- PROJECT_PRIVATE。
- ANNOUNCEMENT。
- Channel Membership。
- 基础 Subscription。
- Audience Snapshot。

**验收：**
- 公告只能触达授权受众。
- 发布时保存受众快照。
- 更正以新消息发布。
- 广播不是创建大型 GROUP。

### EPIC M2-04：Message / Thread

**范围：**
- 通用 Message Envelope。
- Intent。
- Schema Registry 基础接口。
- Thread。
- Artifact Reference。
- Correlation/Causation。

**验收：**
- 消息载荷结构化。
- 未知领域 Schema 不会触发未注册 Handler。
- 消息不可被静默覆盖。

## 6. Reliable Delivery 与 Connector（M3）

### EPIC M3-01：Outbox / Inbox

**范围：**
- Transactional Outbox。
- Inbox Entry。
- Dispatcher。
- 幂等键。
- 重试和死信。

**验收：**
- Message 和 Outbox 同事务提交。
- Dispatcher 崩溃后可恢复。
- 重复事件不会重复创建业务副作用。

### EPIC M3-02：Delivery / Receipt

**范围：**
- 每接收方 Delivery。
- PENDING / DISPATCHING / DELIVERED / ACKNOWLEDGED / PROCESSED / RETRY / DEAD_LETTER。
- Attempt Count。
- Backoff。

**验收：**
- 投递、接收和处理状态分别可见。
- 失败原因可追踪。
- 超过策略上限进入 DLQ。

### EPIC M3-03：Agent Connector SDK

**范围：**
- 认证。
- Poll Inbox。
- 获取任务。
- 发送消息。
- 上传 Artifact。
- Heartbeat。
- 重连。
- 本地发送缓冲（有限）。

**验收：**
- Windows/macOS/Linux 至少选定目标环境完成验证。
- Connector 断线后恢复。
- 不需要平台访问 Agent 入站端口。
- Connector 不承担模型推理。

### EPIC M3-04：公告异步 Fan-out

**范围：**
- 受众解析。
- 受众快照。
- Delivery 批量创建。
- 分页/批次投递。
- 速率限制。

**验收：**
- 不能向未授权 Principal 创建 Delivery。
- 投递批次失败可恢复。
- 不在 HTTP 请求内等待全部受众处理完成。

## 7. Durable Work 与 Decision（M4）

### EPIC M4-01：WorkItem

**范围：**
- 创建、分配、状态和优先级。
- Domain Reference。
- 任务历史。

**验收：**
- WorkItem 不包含 DefectCase 专属字段。
- 可关联领域对象但不依赖领域表。

### EPIC M4-02：Execution / Lease

**范围：**
- Execution Attempt。
- Lease TTL。
- Renew / Expire。
- Fencing Token。
- Retry。
- Cancel。

**验收：**
- 同一任务不会存在两个有效写入权。
- Lease 过期后旧执行者写入被拒绝。
- 执行历史可追踪。

### EPIC M4-03：Collaboration Session

**范围：**
- Session 创建。
- WorkItem 关联。
- 参与者。
- 上下文范围。
- Session 生命周期。

**验收：**
- 一个 WorkItem 可有多个 Session。
- Session 只包含最小必要参与者。
- Session ACL 独立校验。

### EPIC M4-04：Workflow / Decision

**范围：**
- 基础 Workflow Instance。
- 状态持久化。
- Wait for Event。
- Wait for Decision。
- Decision Request/Approve/Reject/Expire。

**验收：**
- 人工等待不持有 Execution Lease。
- Decision 绑定具体资源和动作。
- Agent 不能批准自身被禁止的高风险操作。

## 8. Artifact 与 Evidence（M5）

### EPIC M5-01：Artifact Metadata

**范围：**
- Artifact 元数据。
- Hash。
- Version。
- Provenance。
- Project 和 Resource ACL。

### EPIC M5-02：Object Storage Adapter

**范围：**
- 上传请求。
- 短期上传 URL。
- Finalize。
- Hash/Size 校验。
- 短期下载 URL。
- 删除/保留策略基础能力。

**验收：**
- 未授权不能下载。
- 内容与元数据 Hash 一致。
- 对象存储 Key 不可被用户任意指定为越权路径。
- 文件按不可信输入处理。

## 9. RelayForge Engineering Pack 实施（M6-M7）

### EPIC M6-01：DefectCase

**范围：**
- 疑似问题创建。
- 基本属性。
- 领域状态机。
- WorkItem 关联。
- Evidence Set。

**验收：**
- 可表达“疑似”而非预设为 Bug。
- 状态转换有规则和审计。
- 领域数据留在 RelayForge Engineering Pack。

### EPIC M6-02：Evidence Collaboration

**范围：**
- 证据请求。
- 证据补充。
- 多轮讨论。
- 证据引用。
- 质疑和澄清消息 Schema。

**验收：**
- 消息与 Artifact 分离。
- 每个证据可追溯来源。
- Agent 能请求补充证据，而非只能给最终答案。

### EPIC M6-03：Defect Classification

**范围：**
- Confirmed。
- Not a Defect。
- Duplicate。
- Need More Evidence。
- 根因分析记录。

**验收：**
- 定性结论包含依据和证据引用。
- 证据不足可以保持未定性。
- 定性过程可审计。

### EPIC M7-01：Patch Proposal

**范围：**
- Patch/变更提案。
- Git 分支或 Patch Artifact 关联。
- 代码审查上下文。
- 风险和影响说明。

**验收：**
- Agent 不直接获得正式合并权限。
- Patch 与 DefectCase/WorkItem/Execution 关联。

### EPIC M7-02：Verification

**范围：**
- 回归任务。
- 测试执行。
- 结果 Artifact。
- 失败回流。
- 验证状态。

**验收：**
- 测试报告有来源和环境信息。
- 失败可回到修复阶段。
- 不能仅凭 Agent 自述“通过”判定通过。

### EPIC M7-03：Human Merge Authorization

**范围：**
- 审批请求。
- 证据快照。
- Approve/Reject。
- Git 平台集成。
- 审批结果审计。

**验收：**
- 合并动作绑定具体 Commit/PR/目标分支。
- 审批人权限有效。
- 未批准时不能执行受保护分支合并。
- 审批过期或对象变化时需重新确认。

## 10. Hardening（M8）

### EPIC M8-01：安全测试

- 跨租户和跨项目越权。
- IDOR。
- Token 泄露与撤销。
- 重放攻击。
- SSRF。
- 文件上传攻击。
- 提示词注入和恶意 Artifact。
- 权限提升。
- 审批绕过。

### EPIC M8-02：可靠性测试

- Backend 崩溃。
- Worker 崩溃。
- Outbox 重复消费。
- Agent 断线。
- 数据库连接中断。
- Lease 过期。
- DLQ 恢复。
- Artifact 上传中断。

### EPIC M8-03：规模测试

以项目几十至数百 Agent 为第一阶段验证目标，测试：
- 同时在线连接。
- Inbox 拉取。
- 多会话消息分页。
- 公告 Fan-out。
- Dispatcher 并发。
- 数据库连接池。
- 权限检查开销。

性能目标必须先通过基准测试确定，不在没有测量前虚构吞吐承诺。

### EPIC M8-04：Agent Evaluation

运行 collaboration、handoff、evidence、decision、reliability、security、multi-agent-isolation、delivery 和 broadcast-audience Eval。

## 11. Domain Pack 与抽象（M9）

### EPIC M9-01：Domain Pack Manifest

- Manifest Schema。
- ACK 兼容范围。
- Message/Event Schema 声明。
- Workflow/Decision/Artifact 声明。
- 权限声明。

### EPIC M9-02：Contract Registry

- Schema 注册。
- 版本检查。
- 未知 Schema 策略。
- Contract Test。

### EPIC M9-03：第二领域验证

选择一个与软件工程明显不同的轻量协作领域，验证 ACK 原语是否真正通用。目标是发现 ACK 中被 RelayForge 业务污染的概念，而不是为了展示而开发大型新产品。

### EPIC M9-04：发布准备

- SDK。
- 示例 Domain Pack。
- API 文档。
- Migration 文档。
- 安全和运维指南。
- 版本策略。
- 开源发布清单。

## 12. Agent 任务分配建议

推荐角色分工：

| Agent 角色 | 主要负责 |
|---|---|
| Architect Agent | ADR、领域模型、模块边界、架构审查 |
| Backend Agent | ACK API、数据模型、服务逻辑 |
| Frontend Agent | 管理台和协作工作区 |
| QA Agent | 独立测试设计、自动化测试和回归 |
| Security Agent | 威胁建模、权限和安全审查 |
| Integration Agent | Connector、A2A、Git/CI Adapter |
| Documentation Agent | 文档、示例和开发者指南 |

小团队可以合并角色，但 QA 和安全审查应保持独立视角。

## 13. 并行依赖关系

推荐并行方式：

- M0 阶段：仓库、CI、文档骨架可并行；技术 ADR 需先确认。
- M1 阶段：Principal、Project 数据模型可分工，但共享 Migration 由指定负责人整合。
- M2 阶段：Agent Registry、Conversation、Channel 可在身份和权限契约冻结后并行。
- M3 阶段：Connector SDK 与 Outbox 可并行，但 API Contract 必须先确定。
- M4 阶段：WorkItem、Execution、Session、Decision 按领域依赖拆分。
- M6-M7：RelayForge Engineering Pack 领域功能可并行，但状态机和事件 Schema 必须统一。
- M8：测试、安全、性能和 Eval 可并行执行。
- M9：必须基于稳定接口开展，不提前阻塞 MVP。

禁止多个 Agent 同时修改同一 Migration、共享核心接口或同一关键模块而没有明确集成负责人。

## 14. 每个 WorkItem 的标准模板

```markdown
# WorkItem: <明确任务名称>

## Goal
要实现什么可验证结果？

## Context
相关产品/架构文档、ADR、上游模块。

## Scope
本任务必须完成的内容。

## Non-goals
明确不做什么。

## Contract
API、Schema、数据模型和依赖接口。

## Authorization
允许访问和修改的资源、目录及操作。

## Acceptance Criteria
可验证的完成条件。

## Tests
必须新增和运行的测试。

## Risks
安全、兼容、数据和并发风险。

## Deliverables
代码、Migration、测试、文档、报告。

## Human Approval
哪些内容必须等待人类批准？
```

## 15. Agent 完成报告模板

```markdown
## Summary
完成内容概述。

## Changes
修改的模块、文件和接口。

## Contracts
API / Schema / DB Migration 变化。

## Tests
执行的命令、结果和证据。

## Security
权限和安全影响。

## Known Limitations
未完成事项和已知风险。

## Follow-ups
后续依赖或建议任务。

## Human Decisions Required
需要人类确认的事项。
```

## 16. 全局 Definition of Done

每个任务必须满足：
- 需求和非目标清晰。
- 契约和权限明确。
- 代码符合模块边界。
- Migration 可重复执行。
- 测试通过且结果可核验。
- 安全和错误路径有测试。
- 文档同步更新。
- 独立 QA/审查完成。
- 人类批准合并。
- 监控、审计和恢复要求明确。

## 17. 项目级发布门禁

发布前必须完成：

1. 核心功能验收。
2. 跨项目和跨会话隔离测试。
3. Outbox/Inbox 故障恢复测试。
4. Agent 离线恢复测试。
5. Artifact 权限和完整性测试。
6. Decision 和审批边界测试。
7. 端到端疑似缺陷协作演练。
8. 安全审查。
9. 依赖漏洞扫描。
10. 文档、迁移和回滚说明。
11. 人类 Release Approval。

## 18. 第一批可以立即创建的工程任务

建议按以下顺序创建首批 WorkItem：

**第一批（M0，立即创建）：**

1. `M0-01` 初始化 Monorepo 和 workspace。
2. `M0-02` 建立 AGENTS.md 与工程规范。
3. `M0-03` 建立 ADR 模板和首批技术 ADR。
4. `M0-04` 建立 CI、Lint、Unit Test 和 Migration Test。

**第二批（M1，M0 验收门禁通过后创建）：**

5. `M1-01` Principal 与认证模型设计。
6. `M1-02` Organization / Project 数据模型。
7. `M1-03` Membership / RBAC / ACL 契约。
8. `M1-04` 跨项目越权测试基线。

先完成 M0 验收，再启动 M1 编码。不要同时让 Agent 开始开发全部模块。

---

**结论：** 这份计划把架构转成可执行任务，但不替代每个任务的详细设计。每个 WorkItem 开始前仍需核对最新 ADR、契约和依赖；任何偏离架构基线的变更都必须显式提出并由人类批准。
