# ADR-0005: 可靠消息投递采用 PostgreSQL Transactional Outbox

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §7、`docs/architecture/04-relayforge-technical-architecture.md` §9

## 背景与问题

消息发送必须在 Agent 离线、Dispatcher 崩溃、重复投递的情况下保证不丢失、可恢复。不得在 HTTP 请求线程中同步等待所有接收方处理完成，也不引入独立消息中间件。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| PostgreSQL Transactional Outbox + Dispatcher | 业务写入与事件同事务原子提交；崩溃可恢复；无需新基础设施 | 需要自行实现 Dispatcher、重试、DLQ 与清理 |
| 业务事务后直接发消息 | 简单 | 事务与发送之间存在丢失窗口（双写不一致） |
| Kafka / RabbitMQ | 成熟吞吐 | 第一阶段运维复杂度过高，跨库事务仍无法保证 |

## 决策

- 业务变更与 `outbox_events` 记录在同一数据库事务提交。
- 独立 Worker 进程中的 Dispatcher 使用 `SELECT ... FOR UPDATE SKIP LOCKED`（或等价认领机制）拉取事件，幂等创建每接收方 `deliveries` 与 `inbox_entries`。
- 投递语义为 **At-least-once + 接收方幂等**（ADR-0016）；不承诺端到端 Exactly-once。
- 重试采用指数退避并设置上限，超过上限进入死信（`DEAD_LETTER`），支持人工/运营重放。
- Delivery 状态：`PENDING / DISPATCHING / DELIVERED / ACKNOWLEDGED / PROCESSED / RETRY / DEAD_LETTER`。
- `outbox_events`、`deliveries`、`inbox_entries`、`idempotency_records` 表在 M3 落地（EPIC M3-01 / M3-02）。

## 理由

- 去掉双写不一致窗口，是“异步可靠”价值的根本保障。
- 第一阶段规模下 PG 完全胜任；M8 基准测试后再评估专用队列。

## 代价与风险

- 轮询延迟（可通过间隔调优与可选 LISTEN/NOTIFY 缓解）。
- 事件表膨胀需归档/清理策略（保留策略随审计要求定义）。

## 重新评估条件

- 基准测试显示 Outbox 成为主要写瓶颈或延迟不可接受；
- 需要跨库/跨区域事件分发。

## 落地影响

- 所有产生事件/投递的业务操作必须走统一 Outbox 写入服务，不允许模块自行 INSERT outbox。
- 迁移测试需覆盖 Outbox 与业务表同事务的崩溃恢复用例（M3 起）。
