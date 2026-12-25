# ADR-0002: 主数据库采用 PostgreSQL

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/02-ack-kernel-architecture.md` §12、`docs/architecture/04-relayforge-technical-architecture.md` §3/§6

## 背景与问题

ACK 需要强事务保证（业务状态与 Outbox 同事务提交）、灵活查询（JSONB 元数据、复合索引、分页）、以及身份/权限查询的可靠性。第一阶段几十至数百 Agent，不需要分布式数据库。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| PostgreSQL 16 | 事务、JSONB、索引、行级安全（RLS）、Listen/Notify、生态成熟 | 需要自行做连接池与备份运维 |
| MySQL 8 | 成熟 | JSON/索引表达力与 RLS 缺失；行锁语义对 Outbox 队列不友好 |
| 专用消息队列 + 文档库 | 水平扩展 | 第一阶段引入过多基础设施，违反“不过度微服务化” |

## 决策

采用 **PostgreSQL 16** 作为唯一主数据库：核心状态、消息、Delivery、Outbox、审计、领域表统一存放。消息投递采用 PostgreSQL Transactional Outbox（ADR-0005），不引入 Kafka。所有项目级资源携带 `project_id`；RLS 作为纵深防御而非应用层授权的替代（ADR-0017）。

## 理由

- Transactional Outbox 依赖数据库内事务原子性，PG 原生支持且生态成熟。
- `SKIP LOCKED` 可用于 Dispatcher 并发拉取，降低早期队列实现成本。
- JSONB 可承载可版本化的结构化载荷与元数据，同时保留关系约束。

## 代价与风险

- 单库成为写热点时需要读写分离/分区/分库；须通过 M8-03 基准测试测量后再优化。
- 迁移与回滚需严格流程（见 `docs/development/migration-policy.md`）。

## 重新评估条件

- 基准测试显示单一 PG 实例无法满足已明确的吞吐目标。
- 出现跨区域部署需求（M9 之后）。

## 落地影响

- 本地与 CI 使用 `postgres:16-alpine`；Docker Compose 定义 `postgres` 服务。
- Prisma datasource 为 `postgresql`；所有 Migration 必须在干净 PG 上通过 `pnpm test:migration`。
