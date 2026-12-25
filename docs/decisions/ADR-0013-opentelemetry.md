# ADR-0013: 可观测性采用 OpenTelemetry 语义与关联标识

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §14、`docs/architecture/04-relayforge-technical-architecture.md` §15

## 背景与问题

跨 Agent 协作链路长：一次缺陷定性可能涉及多轮消息、Artifact、Workflow、Execution 与 Decision。需要可还原“谁在何时基于哪些证据做了什么判断”，且不得把敏感载荷泄露进指标标签。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| OpenTelemetry + Trace/Correlation/Causation ID | 标准语义、可对接多种后端；与领域事件天然关联 | 需要埋点纪律与采样策略 |
| 仅结构化日志 | 简单 | 跨服务/跨 Agent 链路难以还原 |
| 自研埋点体系 | 完全可控 | 重复造轮子，生态兼容差 |

## 决策

- 采用 OpenTelemetry 作为 Trace/Metrics/Logs 的标准接口；第一阶段埋点以结构化日志 + Trace ID 透传为主，Collector/后端导出在可观测性接入阶段补齐。
- 每个请求、消息、事件、Workflow 转换、Decision 都携带：`trace_id`、`correlation_id`、`causation_id`（与 `request_id` 关联）。
- 审计事件（`audit_events`）与 Domain Pack 领域事件区分存放/区分命名空间；关键操作必须有审计。
- 指标包括：Agent 在线数、投递成功率、处理速率、重试/死信、任务完成率、Execution 失败率、Lease 过期、审批延迟、Artifact 失败、越权拒绝等。
- **禁止**将敏感 Payload、凭证、个人数据放入 Metrics 标签或 Span 属性；仅记录 ID 与低基数属性。

## 理由

- 04 §15 与 02 §14 已明确要求；OTel 是事实标准，避免后期迁移成本。

## 代价与风险

- 埋点与上下文传播需统一中间件/封装，避免散落。
- 采样与存储成本需在 M8 评估。

## 重新评估条件

- 可观测性后端选型与合规留存要求明确后，细化导出与保留策略。

## 落地影响

- M0：HTTP 请求追踪 ID 中间件已落地（`x-request-id`）。
- 后续里程碑：在消息、Outbox、Delivery、Execution 与 Decision 链路透传 `correlation_id` / `causation_id`。
