# ADR-0004: 第一阶段采用模块化单体

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §12、`docs/architecture/04-relayforge-technical-architecture.md` §4、`docs/roadmap/06-implementation-plan-and-engineering-backlog.md` M0-03

## 背景与问题

系统包含 ACK 内核与 RelayForge Engineering Pack 两个边界，以及 Backend、Worker、Connector 等运行角色。第一阶段规模（单项目几十至数百 Agent）并不需要微服务，但需要边界可验证，避免后期拆分为时已晚。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| 模块化单体（单后端进程 + 独立 Worker 进程） | 事务边界清晰（Outbox 同库同事务）；部署简单；边界可用静态检查强制 | 模块间仍共享进程；需纪律防止越界依赖 |
| 立即拆微服务 | 独立扩展 | 第一阶段运维/分布式事务/契约成本高，违背“不过度微服务化” |
| Serverless | 免运维 | 长轮询/长连接、Outbox Dispatcher 与连接池不匹配 |

## 决策

采用**模块化单体**：

- 一个 NestJS 后端进程承担 REST API 与领域模块，按 ACK 模块与领域模块组织代码边界。
- Worker（Outbox Dispatcher、投递、超时/Lease 过期检测）作为独立进程入口复用同一代码库与数据库。
- ACK 与领域包的依赖方向由 `pnpm test:arch`（6 条规则）与 package.json workspace 依赖双重强制。
- 仓库为 Monorepo，ACK 稳定并经过第二领域验证后再评估拆仓/独立发行（05 §18）。

## 理由

- 保持业务事务与 Outbox 事件同库提交的原子性。
- 早期迭代速度优先；边界通过静态规则而非网络调用保证。
- 后续拆分的接缝已经按 ACK 模块预置。

## 代价与风险

- 单体进程内模块误引用可能绕过代码评审 → 用架构门禁脚本兜底。
- 单一进程的资源争用（API 与后台任务）→ Worker 进程独立后缓解。

## 重新评估条件

- 出现独立扩容需求且基准测试证明单体无法满足；
- 某模块需要独立发布节奏或独立团队所有权。

## 落地影响

- 后端目录按 `src/<ack-module>` 与领域模块划分；禁止跨模块直接读取对方私有实现，仅通过公开服务/接口。
- Worker 入口在 M3（Outbox Dispatcher）落地。
