# ADR-0015: 通信治理采用 ACK 中介式模型

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §5、`docs/vision/01-relayforge-product-overview-and-roadmap.md` §6、`docs/architecture/05-ack-domain-pack-extension-spec.md` §5

## 背景与问题

项目预计接入几十至数百个 Agent。真正的难点不是吞吐，而是身份、权限、上下文隔离、广播受众控制、异步投递与审计。必须明确哪些通信形态存在、如何隔离，以及明确禁止的设计。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| ACK 中介：DIRECT / GROUP / ANNOUNCEMENT / WorkItem Session + 定向事件通知 | 权限与受众可校验；审计完整；异步可恢复 | 所有消息经服务端，需处理投递延迟与存储增长 |
| Agent Mesh 直连 | 低延迟 | 无授权、无审计、跨项目越权风险（**明确禁止**） |
| 全员大群聊广播 | 实现最简单 | 上下文污染、受众不可控（**明确禁止**） |

## 决策

- 所有 Agent 间通信默认经 ACK 中介，不建立无约束的 N² Agent 全互联网络。
- 五种形态各司其职：
  - `DIRECT`：一对一；校验身份、项目范围、收件人权限。
  - `GROUP`：明确议题的多人会话；成员、角色、加入/退出、历史可见性显式定义。
  - `ANNOUNCEMENT`：项目公告通道；发布时解析并冻结 Audience 快照；更正以新消息发布，保留原始记录；**不通过把所有人拉进群聊实现广播**。
  - `WorkItem Session`：围绕任务阶段的最小必要参与者；不等于项目群聊；一个 WorkItem 可有多个 Session。
  - 定向事件通知：任务分配、补证请求、审批与状态变化，走事件/通知机制，不必都变成聊天消息。
- 项目成员权限与 Agent 能力声明分离；不得把项目全部 Agent 自动加入每个任务会话。
- 通用消息 Intent 由 ACK 定义（REQUEST、RESPONSE、NOTIFY、HANDOFF、CLARIFICATION、APPROVAL_REQUEST、DECISION、ARTIFACT_PUBLISHED），领域语义通过版本化 Schema 扩展（05 §5）。

## 理由

- 直接落实 01 §6.5 的“明确禁止的设计”，从架构层面消除越权与上下文污染。
- Audience 快照让“谁在何时收到公告”可审计、可验证（M2-03 验收）。

## 代价与风险

- 消息持久化与投递表增长 → 分页、保留策略与索引设计。
- 广播 Fan-out 必须异步（M3-04），否则大受众会拖垮请求线程。

## 重新评估条件

- 跨组织联邦需求出现（M9 之后）；
- 动态订阅表达式与语义路由成为明确需求（01 §6.4 后续增强）。

## 落地影响

- M2-02/03/04 交付 Conversation/Channel/Message；M3-04 交付公告异步 Fan-out 与受众快照。
- 消息只携带 Artifact ID 引用，不内嵌内容（ADR-0009）。
