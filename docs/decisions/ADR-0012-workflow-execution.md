# ADR-0012: Workflow 执行采用数据库持久化状态机

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §8、`docs/architecture/05-ack-domain-pack-extension-spec.md` §7

## 背景与问题

ACK 需要持久化 Workflow Instance、等待事件、等待人工 Decision、超时与恢复；但不能实现任意工作流 DSL/BPMN（明确不做），也不能在等待审批时占用 Execution Lease。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| 数据库持久化状态机 + 受控步骤类型 | 可审计、可恢复、易测试；无新基础设施 | 复杂并行流程表达有限 |
| Temporal / 外部 Durable Execution 框架 | 长流程编排能力强 | 第一阶段引入额外服务与学习成本；05 §7.3 明确不做任意 DSL |
| 纯代码内存状态机 | 最简单 | 崩溃丢失、无法等待人工审批 |

## 决策

- Workflow Instance 持久化于 PostgreSQL（`workflow_instances`）；状态转换在事务中完成并写入 Outbox 事件。
- 步骤仅允许受控类型（05 §7.3）：`Invoke Domain Handler`、`Create WorkItem`、`Request Evidence`、`Wait for Event`、`Request Decision`、`Complete/Fail`。
- 人工等待点：进入等待时**释放 Execution Lease**；Decision 到达后由事件驱动恢复流程。
- 领域状态机（如 DefectCase）由 Domain Pack 定义并通过 ACK Workflow Runtime 持久化执行，ACK 不内置领域枚举。
- 超时、重试、补偿策略由 Domain Pack 声明，Runtime 提供基础能力与恢复接口。
- 当复杂度与可靠性要求真实增长时，再评估 Durable Execution 框架（不预先引入）。

## 理由

- 持久化状态机满足“关键状态可追踪、可恢复、可审计”原则，并与 At-least-once 事件模型兼容。
- 受控步骤类型限制了爆炸半径，避免 Agent 生成任意流程逻辑绕过策略。

## 代价与风险

- 长耗时定时器（如审批截止）需要轮询扫描任务，扫描间隔与索引需调优。
- 并发状态转换需乐观锁/版本号防止覆盖。

## 重新评估条件

- 领域流程需要大量并行分支、子流程或长时间运行补偿；
- 现有扫描/恢复机制无法满足可靠性目标。

## 落地影响

- M4-04 交付 Workflow Instance 持久化、Wait for Event/Decision、超时与恢复；M6–M7 领域状态机接入。
