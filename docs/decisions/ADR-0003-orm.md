# ADR-0003: ORM 采用 Prisma

- **状态：** Accepted
- **日期：** 2026-12-26
- **决策者：** RelayForge 架构组（M0 基线）
- **关联文档：** `docs/architecture/04-relayforge-technical-architecture.md` §3

## 背景与问题

04 文档列出 Prisma 或 Drizzle 二选一，需通过 ADR 确认。核心诉求：Migration 可版本化且能在 CI 对干净数据库重放；类型安全；团队/Agent 容易理解；支持 JSONB 与复合索引。

## 备选方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| Prisma 6（`prisma migrate deploy`） | Schema 即单一事实源；迁移文件可读 SQL；生成类型完整；生态与文档充分 | 运行时查询引擎二进制较重；复杂 SQL 需 `$queryRaw` |
| Drizzle ORM | 贴近 SQL、轻量、无引擎二进制 | Migration 生成与一致性流程更依赖团队自建规范；Agent 误用风险更高 |
| TypeORM | 熟悉度高 | 迁移与类型体验弱于前两者 |

## 决策

采用 **Prisma 6**（`prisma-client-js`，PostgreSQL provider），并作如下约定：

- Schema 位于 `applications/relayforge-engineering/backend/prisma/schema.prisma`。
- 只使用 `prisma migrate deploy` 在环境（本地/CI/生产）应用迁移；`migrate dev` 仅用于开发期生成迁移。
- 迁移 SQL 入库、可审查；已合入迁移不得原地修改。
- 需要 RLS、`SKIP LOCKED`、复合部分索引等 Prisma Schema 无法表达的对象时，写入手工 Migration SQL 并在 Migration 注释中说明。
- 领域表与 ACK 表分 namespace 管理（见 05 §3.4）。

## 理由

- `migrate deploy` 天然幂等，M0 迁移测试已实测“干净库应用 + 二次重跑无操作”。
- Schema 声明式描述让 Agent 生成的变更更易审查，降低并发开发下的模型漂移。
- 生成的强类型客户端与 NestJS 服务层契合。

## 代价与风险

- Prisma 6 → 8 存在主版本升级，需按升级指南单独评估（不在本阶段自动升级）。
- Prisma 6.19.3 的传递依赖 `effect`、`deepmerge-ts` 存在已披露漏洞，M0 在 `pnpm-workspace.yaml` 的 `overrides` 中固定为已修补版本（`effect@3.22.1`、`deepmerge-ts@8.0.0`），`pnpm check:audit` 已清零；升级 Prisma 时重新评估并移除覆盖。
- 不能表达的数据库特性需要手写 SQL 迁移，须在 CI 中用真实 PG 验证。

## 重新评估条件

- 需要大量复杂分析查询且 `$queryRaw` 占比过高。
- Prisma 主版本升级带来不可接受的破坏性成本。

## 落地影响

- 后端 `build` / `typecheck` 前置 `prisma generate`。
- CI migration job 使用 `prisma validate` + `prisma migrate deploy` 验证。
