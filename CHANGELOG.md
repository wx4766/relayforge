# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added — M1 ACK Foundation

- **M1-01 Principal 与认证（ADR-0007）**
  - `principals`、`credentials`、`agent_registrations` 数据模型与迁移 `20261226010000_m1_ack_foundation`
  - Argon2id 密码哈希、HS256 短期 JWT 访问令牌（`jose`）、不透明刷新令牌（库中仅存 SHA-256）与轮换/重用检测
  - Human 登录/刷新/登出、Agent 一次性密钥换取令牌与凭证轮换；`tokenVersion` 实现登出与撤销即时生效
  - 登录失败内存限流（429）、全局 `AuthGuard`、每次拒绝写入 `audit_events`、统一错误信封
  - 管理员引导 CLI：`pnpm bootstrap:admin`
- **M1-02 Organization / Project / Team**
  - 组织、项目、团队 CRUD 与禁用；创建者自动成为 `ORG_ADMIN` / `PROJECT_ADMIN`
  - 所有项目级资源（团队、成员关系、ACL、审计事件）显式绑定 `project_id`
  - 列表按调用者活跃成员关系过滤；跨组织 Principal 引用按 404 + `RESOURCE_OUT_OF_SCOPE` 审计处理
- **M1-03 Membership / RBAC / Resource ACL（ADR-0008）**
  - 16 项权限、5 个系统角色、25 条角色权限种子；六步授权链统一收敛到 `PolicyService`
  - 默认拒绝并记录 `authz.denied`（含稳定 reason 码）；撤权与角色变更下一次请求立即生效
  - 最后管理员保护（组织与项目）；`HUMAN_ONLY_PERMISSIONS` 阻止 Agent 执行治理类操作
  - 资源 ACL：存在条目即受限、DENY 优先、需显式 ALLOW；ACL 管理仅限项目内有效资源与活跃成员
- **M1-04 跨项目越权测试基线**
  - 双租户/双项目夹具（`tests/security/fixtures.ts`）与 37 条受保护路由授权清单（`tests/security/authorization-manifest.json`）
  - `scripts/check-authz-coverage.mjs` 双向校验控制器路由与清单；`pnpm check:authz`
  - `tests/security/cross-tenant.security.test.ts`：逐路由未认证 401、跨租户拒绝、伪造 `project_id`、跨租户 principal 引用与状态零变更断言
  - CI 新增 `authorization` 必需门禁任务
- **契约与测试**
  - `packages/ack-api/openapi/openapi.yaml` 覆盖全部 41 条路由（4 公开 + 37 受保护）与 M1 Schema
  - 契约测试校验文档覆盖、公共/受保护安全声明与真实响应（含错误信封）
  - 集成测试：认证 17 条、工作区 9 条、授权 9 条；单元测试覆盖 ACL 评估、令牌、密码策略与限流窗口
  - 本地 `.env` 自动加载（`src/env.ts`）；`.env.example` 增加 `AUTH_*` 变量

## [0.1.0] - 2026-12-26

### Added

- **M0 工程基线**
  - pnpm workspace 单仓（`packages/ack-*`、`applications/relayforge-engineering/*`、`tests/*`）
  - TypeScript strict、ESLint 9、Prettier 3、EditorConfig
  - `AGENTS.md` 工程规则与 `.github` PR / Issue 模板、CODEOWNERS、CI 工作流
  - 17 份架构决策记录（`docs/decisions/ADR-0001` – `ADR-0017`）
  - 首批设计文档归档与 6 处文档勘误（`docs/development/doc-errata.md`）
  - 架构边界门禁脚本（6 条规则）与密钥扫描脚本
  - Vitest 单元测试、OpenAPI 契约测试（`/api/v1/health`）、PostgreSQL 集成测试基础设施
  - Prisma baseline migration 与 Docker 迁移测试脚本
  - NestJS 后端骨架（`/api/v1/health`、请求追踪 ID）与 React + Vite 控制台骨架
  - Docker Compose 本地依赖（PostgreSQL 16、MinIO）
