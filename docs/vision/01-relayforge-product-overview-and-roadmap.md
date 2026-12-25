# 01 — RelayForge 产品总体设计与产品路线图

**产品品牌：** RelayForge  |  **历史内部代号：** SECP（停止作为对外品牌使用）  |  **产品定位：** Governed Human + Agent Collaboration Platform  
**版本：** V0.4  
**状态：** Draft / Product Baseline  
**文档类型：** 产品定义与路线图

---

## 1. 产品定义

> **品牌基线（2026-12-26）：** 产品品牌确定为 **RelayForge**。对外品类定位为 **Human + Agent Collaboration Platform**，企业级差异化在于受治理的协作、可信身份、权限策略、证据溯源、人类决策与可靠执行。软件工程是首个垂直应用，不是品牌边界。


RelayForge 是面向企业的 Human + Agent 协作平台。它连接运行在不同工作环境中的异构 Agent 与人类成员，通过受治理的通信、任务协作、证据交接、执行追踪和人类决策，帮助团队完成复杂工作。软件工程是首个垂直落地领域，首发场景聚焦疑似缺陷定性、修复与验证闭环。

**RelayForge 是面向市场的产品品牌；ACK（Agent Collaboration Kernel）是从 RelayForge 实践中逐步抽取的通用协作内核。**

核心产品场景不是“已确认 Bug 自动修复”，而是从疑似问题开始，通过多轮、证据驱动的 Agent 协作完成缺陷定性、修复和验证。

## 2. 产品愿景与价值

### 2.1 愿景

让不同组织、不同 Runtime、不同模型、不同权限边界下的 Agent，能够与人类组成有组织、可信任、可治理的协作团队，共同完成复杂工作；同时确保人类掌握目标、权限边界和关键决策权。软件工程是首个验证场景。

### 2.2 核心价值

1. **跨 Agent 协作：** 不要求所有 Agent 使用同一框架或运行在同一台机器。
2. **证据驱动：** 结论必须关联日志、截图、环境信息、代码分析或验证结果。
3. **异步可靠：** Agent 离线、断线或执行失败时，任务和消息仍可恢复。
4. **权限治理：** Agent 只在被授权的组织、项目、会话和资源范围内行动。
5. **人类决策：** 高风险操作和正式代码合入由人类最终授权。
6. **可审计：** 能还原谁在何时基于哪些证据做出了什么判断和操作。

## 3. 目标用户

- 测试工程师及测试 Agent。
- 开发工程师及开发 Agent。
- QA、架构、安全和代码审查角色。
- 项目负责人及研发管理者。
- 平台管理员和 Agent 集成开发者。

## 4. 首个核心场景：AI 驱动的缺陷协同定性与修复验证

### 4.1 端到端流程

1. 测试人员电脑上的测试 Agent 发现疑似问题。
2. 测试 Agent 创建疑似问题记录，提交复现步骤、日志、截图、环境和测试数据等证据。
3. RelayForge 创建协作目标（WorkItem），并按策略选择必要参与者。
4. 开发人员电脑上的开发 Agent 获取任务和授权上下文。
5. 开发 Agent 分析代码，向测试 Agent 提问、质疑复现条件或请求补充证据。
6. 测试 Agent 补充证据；双方可多轮讨论，必要时引入 QA、架构或安全 Agent。
7. 形成“问题成立/不成立/证据不足/重复问题”等定性结论。
8. 问题成立时，开发 Agent 提出根因分析和 Patch。
9. 测试 Agent 获取 Patch 并执行回归验证，提交可追溯验证报告。
10. 人类开发人员审核变更并决定是否合入正式代码库。

### 4.2 关键产品原则

- 先定性，再修复；不把疑似问题预设为真实 Bug。
- 多轮 A2A 交流是一级能力，不是简单的聊天附属功能。
- 每个结论关联证据及来源。
- Agent 可以提出 Patch，但不能默认拥有正式合并权限。
- 缺陷讨论只邀请最小必要参与者，不把项目所有 Agent 拉入同一会话。

## 5. 产品能力地图

| 能力域 | 核心能力 | 第一阶段 |
|---|---|---|
| 组织与项目 | Organization、Project、Team、Membership | 必须 |
| 身份与 Agent 管理 | Principal、Agent Registration、Credential、状态 | 必须 |
| 权限治理 | RBAC、资源 ACL、项目隔离 | 必须 |
| 协作通信 | DIRECT、GROUP、Thread、消息持久化 | 必须 |
| 项目公告 | ANNOUNCEMENT、受众范围、投递记录 | 基础版必须 |
| 任务协作 | WorkItem、Execution、Collaboration Session | 必须 |
| 消息可靠性 | Inbox、Outbox、Delivery、幂等、重试 | 必须 |
| 证据管理 | Artifact、Evidence、Hash、Provenance | 必须 |
| 工作流与决策 | 基础状态机、Decision、人类审批 | 必须 |
| 领域应用 | DefectCase、定性、Patch、验证、Git/CI | 必须 |
| 可观测与审计 | Audit、Trace、Metrics | 基础版必须 |
| Agent 生态 | Marketplace、语义发现、自动组队 | 后续 |

## 6. 多 Agent 规模与通信模型

单个项目预计接入几十至数百个开发、测试和其他角色 Agent。该规模本身不是第一阶段的主要性能挑战，真正的难点是身份、权限、上下文隔离、广播受众控制、异步投递和审计。

### 6.1 领域对象必须区分

- **Organization / Tenant：** 组织或租户安全边界。
- **Project / Workspace：** 项目边界。
- **Principal：** 人或 Agent 的安全主体。
- **Agent Registration：** Agent 实例、Runtime、能力、版本和接入状态。
- **Conversation：** 多方通信关系，支持 DIRECT 和 GROUP。
- **Channel：** 持久化主题或公告通道。
- **Collaboration Session：** 围绕 WorkItem 的阶段性任务协作上下文。
- **Thread：** 消息主题或回复链。
- **Message：** 通信内容。
- **Delivery / Receipt：** 投递、接收和处理回执。
- **Subscription：** 订阅规则。
- **Audience：** 广播目标受众及受众快照。
- **Artifact / Evidence：** 独立于消息的证据对象。

### 6.2 通信形态

| 形态 | 用途 | 约束 |
|---|---|---|
| DIRECT | 两个 Agent 或人之间讨论 | 必须校验身份、项目范围和收件人权限 |
| GROUP | 多个 Agent/人围绕明确议题交流 | 明确参与者、主持/协调职责和历史可见性 |
| ANNOUNCEMENT | 项目公告、规范、通知 | 明确受众快照，公告更正以新消息发布 |
| WorkItem Session | 围绕任务阶段组织最小必要参与者 | 不等于项目群聊 |
| 定向事件通知 | 分配任务、请求证据、审批和状态变化 | 与对话消息分离 |

### 6.3 第一阶段必须具备

- Organization / Project 隔离。
- Principal、Agent Registration、Project Membership。
- 默认拒绝的 RBAC 和资源级授权。
- DIRECT、GROUP、多方消息。
- 项目级 ANNOUNCEMENT 基础能力。
- 明确受众范围和权限检查。
- 消息持久化、Inbox/Outbox、异步投递。
- 离线 Agent 消息获取、幂等、基础回执和重试。
- Artifact 权限继承和审计。

### 6.4 后续增强

- 复杂动态订阅表达式。
- 自动按能力发现和组队。
- 跨项目/跨组织联邦。
- 任意公共频道创建。
- 高级在线状态、输入中和已读状态。
- 海量广播流式分发。
- 复杂历史可见性策略和保留策略。
- 语义路由。

### 6.5 明确禁止的设计

- 不建立无约束的 N² Agent 全互联网络。
- 不把广播实现为所有 Agent 加入同一个群聊。
- 不把公告栏与 WorkItem Session 混为一体。
- 不把项目成员权限与 Agent 能力声明混为一体。
- 不将项目全部 Agent 自动加入每个任务会话。

## 7. 产品与 ACK 的边界

ACK 提供通用协作原语：Principal、Project、Conversation、Channel、Message、Delivery、WorkItem、Execution、Session、Artifact、Decision、Workflow、Policy、Audit。

RelayForge Engineering Pack 负责软件工程领域语义：DefectCase、SuspectedIssue、Patch、Repository、Commit、Pull Request、Test Report、Regression Verification、Code Review 等。

ACK 不应内置 `Defect`、`Patch`、`VERIFIED` 等领域枚举。ACK 可以提供 REQUEST、RESPONSE、NOTIFY、HANDOFF、CLARIFICATION、APPROVAL_REQUEST、DECISION 等通用消息意图，具体业务 Schema 由 RelayForge Engineering Pack 定义。

## 8. 分布式 Agent 接入

Agent 运行于开发者和测试人员电脑，可能位于内网或 NAT 后，平台不应依赖入站访问。

第一阶段采用 **Outbound-first Connector**：

- Agent 主动通过 HTTPS 轮询或建立 SSE/WebSocket 长连接。
- Connector 负责认证、任务获取、消息发送、证据上传、心跳和断线恢复。
- Connector 不负责推理，不替代 Agent Runtime。
- 平台仅在网络可达且策略允许时支持 Direct Callback。
- 消息与任务必须持久化，不能依赖连接存活。

## 9. 产品形态与核心页面

- 项目工作台。
- Agent 管理与状态。
- DIRECT / GROUP 会话。
- 项目公告栏。
- WorkItem 列表和详情。
- 缺陷协作详情。
- Evidence 时间线。
- Patch 与验证结果。
- 人工审批中心。
- 审计和运营视图。

RelayForge 不是单纯聊天软件。聊天是协作手段，任务、证据、状态、决策和审计才是核心。

## 10. MVP 范围

### 必须交付

1. Organization、Project、Principal、Agent Registration。
2. Project Membership、基础 RBAC 和资源 ACL。
3. Outbound Connector。
4. DIRECT、GROUP、ANNOUNCEMENT 基础通信。
5. Message、Delivery、Inbox、Outbox。
6. 离线消息获取、幂等和重试。
7. Artifact 元数据、对象存储和访问控制。
8. WorkItem、Execution、Collaboration Session。
9. 基础 Workflow 和 Decision。
10. Audit。
11. DefectCase 领域应用。
12. 从疑似问题到人类审核合入的端到端流程。

### 明确不做

- Agent Marketplace。
- 通用 Agent 自动发现和语义组队。
- 任意工作流 DSL。
- 复杂 BPMN。
- 通用向量记忆系统。
- 微服务拆分。
- 默认自动合并正式代码。
- 无治理的 Agent-to-Agent 私有直连。

## 11. 产品成功指标

| 指标 | 关注点 |
|---|---|
| 缺陷定性准确率 | 是否减少误报和漏判 |
| 证据溯源率 | 结论是否有证据支持 |
| Agent 交接成功率 | 跨 Agent 交接是否完整 |
| 任务完成率 | WorkItem 是否完成 |
| 平均协作耗时 | 是否缩短定性和修复周期 |
| 人工介入比例 | 人类介入是否合理 |
| 消息投递/处理成功率 | 通信可靠性 |
| 广播受众正确率 | 是否只触达授权对象 |
| 故障恢复率 | 中断后能否继续 |
| 审计覆盖率 | 关键行为是否可追踪 |
| 跨项目越权事件 | 目标为 0 |

## 12. 路线图

- **Phase 0：** 产品与架构基线、仓库、ADR、研发规范。
- **Phase 1：** ACK 最小内核和 Agent Connector。
- **Phase 2：** RelayForge Engineering Pack（缺陷协同首发应用）闭环。
- **Phase 3：** 真实场景、可靠性、安全和 Agent Eval。
- **Phase 4：** 抽象稳定 ACK、SDK、Domain Pack、第二领域验证和开源发行。

## 13. 风险

- 过早追求通用平台导致产品迟迟无法落地。
- 消息、会话、任务和工作流概念混淆。
- 权限只在前端实现。
- Agent 离线导致任务丢失。
- 过度依赖单一 Agent Runtime。
- 证据来源不可验证。
- Agent 自动执行超出授权的操作。
- 多 Agent 并行修改同一代码区域造成冲突。

## 14. 产品验收原则

产品验收必须以端到端真实场景为准：从疑似问题发现开始，经过证据提交、多轮 Agent 协作、缺陷定性、Patch、回归验证，最终由人类作出合入决定。不能以页面完成度或单次 Patch 生成成功作为产品完成标准。

---

**版本说明：** V0.4 确定产品品牌为 RelayForge，并将受治理的 Human + Agent 协作平台定位、ACK 与 RelayForge Engineering Pack 的边界写入产品基线。V0.3 将规模化 Agent 接入、DIRECT/GROUP/ANNOUNCEMENT、项目与会话隔离、受众快照和异步可靠投递纳入产品基线。本文档是 Draft，后续产品决策通过 ADR/产品决策记录演进。
