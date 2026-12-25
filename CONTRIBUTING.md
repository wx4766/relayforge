# Contributing to RelayForge

感谢你愿意参与 RelayForge。本仓库同时是 **Agent-Native Engineering** 的真实验证场景：人类和 Agent 都遵循同一套工程规则。

## 开始之前

1. 阅读 `AGENTS.md`（工程规则、模块边界、禁止事项）。
2. 阅读相关设计文档（`docs/`）与 ADR（`docs/decisions/`）。
3. 确认你领取的 WorkItem 有明确的 Scope、Non-goals、Contract、Acceptance Criteria 与 Human Approval 边界（模板见 `docs/roadmap/06-implementation-plan-and-engineering-backlog.md` §14）。

## 开发环境

- Node.js ≥ 22（见 `.nvmrc`）
- pnpm（版本由 `packageManager` 字段固定）
- Docker / Docker Compose（本地 PostgreSQL 与 MinIO）

```bash
pnpm install
cp .env.example .env
pnpm db:up
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy
```

## 分支与提交

- 分支：`feat/<milestone>-<slug>`、`fix/<slug>`、`docs/<slug>`、`chore/<slug>`
- 提交信息遵循 Conventional Commits：`feat(m1-identity): add principal credential model`
- 一个 PR 聚焦一个 WorkItem；说明使用 `.github/pull_request_template.md` 模板。

## 合并前必须通过

```bash
pnpm check
pnpm build
pnpm test:migration
```

CI 会重复执行以上门禁并运行依赖漏洞扫描。任何一条失败都会阻止合并。

## 契约变更

- API：先更新 `packages/ack-api/openapi/openapi.yaml`，再实现；破坏性变更需 ADR。
- 数据库：新增 Migration 必须可在干净库执行且幂等；破坏性变更需人类批准。
- 领域 Schema / Workflow / Decision / Artifact：遵循 `docs/architecture/05-ack-domain-pack-extension-spec.md` 的版本化规则。

## 人类批准边界

以下事项必须由人类批准：架构基线与关键 ADR、权限/安全/凭证策略变更、生产操作、破坏性数据迁移、正式合并与发布、对外安全公告、扩大 Agent 权限。

## 行为准则

参与本项目即表示你同意遵守 `CODE_OF_CONDUCT.md`。
