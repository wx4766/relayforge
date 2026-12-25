# ADR-0016: 投递语义采用 At-least-once + 幂等，不承诺 Exactly-once

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §7.2、`docs/architecture/04-relayforge-technical-architecture.md` §9

## 背景与问题

分布式投递与分布式执行无法在故障下同时保证“恰好一次”。文档红线明确：不以 Exactly-once 作为分布式执行承诺；消息送达不等于任务完成；重复投递必须安全。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| At-least-once + 接收方幂等 | 实现可靠、可证明；故障下不丢消息 | 接收方必须处理重复；需要幂等记录与去重窗口 |
| 尽力而为（At-most-once） | 简单 | 可能丢消息，违背异步可靠价值 |
| 追求 Exactly-once | 理论优雅 | 分布式故障下不可实现；复杂度高（明确禁止承诺） |

## 决策

- 投递语义为 **At-least-once**；接收方（Agent/Connector/服务）必须幂等处理重复消息与重复事件。
- `idempotency_records` 表记录幂等键（请求头 `Idempotency-Key`、事件 ID、消息 ID），带唯一约束与合理保留窗口。
- 重试：指数退避 + 上限 + 抖动；超过上限进入 `DEAD_LETTER`，保留失败原因与尝试次数，可运营重放。
- Receipt 分阶段：平台投递（DELIVERED）、Agent 接收（ACKNOWLEDGED）、读取、处理完成（PROCESSED）；**送达不等于完成**。
- 执行侧：Execution 使用 Lease + Fencing Token；租约过期后旧执行者的写入必须被拒绝（M4-02 验收），防止重复执行覆盖新结果。

## 理由

- 与 Outbox（ADR-0005）共同构成可恢复的可靠投递闭环。
- 幂等键让重复投递不会产生重复业务副作用（M3-01 验收）。

## 代价与风险

- 所有写操作（消息接收、事件消费、Decision 提交）都需幂等设计与测试。
- 幂等记录需定期清理，避免无限增长。

## 重新评估条件

- 出现跨服务事务需求时，采用 Saga/补偿而非 Exactly-once。

## 落地影响

- M3-01/M3-02：Outbox、Inbox、Delivery 状态机、重试、DLQ、幂等键。
- 测试必须覆盖：重复消息、重复事件、Dispatcher 崩溃恢复、DLQ 重放。
