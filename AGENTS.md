# RelayForge — AGENTS.md

> 本文件是 Agent 在当前仓库中工作的**可执行工程规则**，不是项目介绍。
> 依据 `docs/development/03-agent-native-engineering.md` §6 编写。
> Agent 不得擅自修改本文件、架构基线或权限规则；此类变更必须由人类批准。

## 1. 项目目标与架构边界

- **RelayForge** 是面向企业的 Human + Agent 协作平台；首个垂直应用是 **RelayForge Engineering Pack**（疑似缺陷 → 证据协作 → 定性 → Patch → 回归验证 → 人类审批合入）。
- **ACK（Agent Collaboration Kernel）** 是通用协作内核，位于 `packages/ack-*`。
- 依赖方向必须单向：`applications/relayforge-engineering/*` 可以依赖 `@relayforge/ack-*`；**ACK 任何包不得依赖领域包或应用代码**。
- ACK Core 不得出现领域概念与枚举（Defect、Patch、Repository、Commit、Pull Request、Test Report、Regression、Code Review 等）。
- 权威文档：
  - `docs/vision/01-relayforge-product-overview-and-roadmap.md`（V0.4）
  - `docs/architecture/02-ack-kernel-architecture.md`（V0.3）
  - `docs/development/03-agent-native-engineering.md`（V0.2）
  - `docs/architecture/04-relayforge-technical-architecture.md`（V0.2）
  - `docs/architecture/05-ack-domain-pack-extension-spec.md`（V0.2）
  - `docs/roadmap/06-implementation-plan-and-engineering-backlog.md`（V0.2）

## 2. 目录职责与模块所有权

| 路径 | 职责 | 允许依赖 |
|---|---|---|
| `packages/ack-core` | ACK 通用原语（身份、项目、消息、投递、WorkItem、Execution、Lease、Session、Artifact、Workflow、Decision、Audit 等） | 无（仅外部通用 npm 包） |
| `packages/ack-api` | REST/OpenAPI 契约常量与 `openapi/openapi.yaml` | 无 |
| `packages/ack-sdk` | 面向 Connector / 外部调用方的客户端 SDK | 无 |
| `packages/ack-adapters` | A2A / HTTP / Webhook / Connector / MCP 适配契约 | 无 |
| `applications/relayforge-engineering/domain` | RelayForge Engineering Pack 领域语义（DefectCase、Patch、Verification 等） | `@relayforge/ack-*` |
| `applications/relayforge-engineering/integrations` | Git / CI 等外部系统集成契约 | `domain`、`@relayforge/ack-*` |
| `applications/relayforge-engineering/backend` | NestJS 模块化单体后端 | `ack-*`、`domain`、`integrations` |
| `applications/relayforge-engineering/frontend` | React + Vite 控制台 | 不得引用后端/领域/ACK 服务端代码 |
| `tests/*` | 单元、契约、集成、E2E、可靠性、Agent Eval | — |
| `scripts/*` | 门禁脚本（架构边界、密钥扫描、迁移测试等） | — |
| `docs/*` | 产品、架构、ADR、规格、开发与路线图文档 | — |

模块边界由 `pnpm test:arch` 强制检查，违规即构建失败。

## 3. 编码、命名、格式化与 Lint

- TypeScript `strict` 模式（继承 `tsconfig.base.json`），禁止无理由 `any`、`@ts-ignore`、`eslint-disable`。
- 统一使用 Prettier（单引号、结尾逗号、行宽 100），提交前执行 `pnpm format`。
- 命名：文件 `kebab-case.ts`；类型/类 `PascalCase`；函数/变量 `camelCase`；常量 `UPPER_SNAKE_CASE`；数据库表与列 `snake_case`（Prisma `@@map` / `@map`）。
- 错误必须显式处理；面向外部的错误遵循统一错误结构 `{ error: { code, message, requestId, details? } }`。
- 禁止在日志、错误信息、审计载荷中出现明文凭证或个人敏感数据。

## 4. 测试要求与命令

| 命令 | 说明 |
|---|---|
| `pnpm install` | 安装依赖（要求 `--frozen-lockfile` 可在 CI 复现） |
| `pnpm format:check` | 格式检查 |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | 构建库包后递归类型检查 |
| `pnpm test:arch` | 架构边界门禁（6 条规则） |
| `pnpm check:secrets` | 仓库密钥模式扫描 |
| `pnpm test` | Vitest：单元 + 契约 + 集成（无 `TEST_DATABASE_URL` 时自动跳过集成用例） |
| `pnpm test:migration` | 在真实 PostgreSQL 上验证干净库迁移与幂等重跑 |
| `pnpm build` | 构建全部工作区包与前后端 |
| `pnpm check:audit` | 依赖漏洞扫描 |
| `pnpm check` | 本地总门禁（format + lint + typecheck + arch + secrets + test） |

规则：

- 新逻辑必须有对应单元测试；权限相关代码必须有正向与负向测试。
- 契约测试通过 `packages/ack-api/openapi/openapi.yaml` 校验响应，禁止只改实现不改契约。
- 缺陷修复必须附带复现或回归测试。
- **不得以 Agent 自我声明“测试通过”代替实际命令输出与 CI 证据。**

## 5. 数据库与 Migration 规则

- ORM 为 Prisma（ADR-003），数据库为 PostgreSQL（ADR-002）。Schema 位于 `applications/relayforge-engineering/backend/prisma/schema.prisma`。
- 所有项目级资源必须携带 `project_id`；表名、列名使用 `snake_case` 并显式 `@@map` / `@map`。
- 每个 Migration 必须：
  - 可在干净数据库执行（`pnpm test:migration` 验证）；
  - 重复执行安全（`prisma migrate deploy` 幂等）；
  - 附带回滚/恢复说明（恢复策略见 `docs/development/migration-policy.md`）；
  - 破坏性变更（删表、删列、改类型、数据丢失）必须显式标记并等待人类批准。
- ACK 通用表与 Domain Pack 领域表分目录管理；ACK Core 不得创建 `defect_*` 等领域表。
- 已合入的 Migration 不得原地修改；修正必须新增 Migration。

## 6. API 与 Schema 兼容性

- 所有端点位于 `/api/v1`，先定义 OpenAPI Contract 再实现。
- 破坏性 API 变更必须显式标记（新版本路径或弃用周期）并提交 ADR。
- 消息与事件 Schema 必须唯一命名空间、显式版本化（`relayforge.<domain>.<thing>.vN`）；已持久化的消息 Payload 不得被覆盖。
- 领域事件代表已发生事实，不代表命令；消费者必须幂等。
- 每个端点必须在 OpenAPI 或接口说明中明确：主体、权限、项目范围、幂等要求、审计要求、是否允许 Agent 调用。

## 7. 安全约束

- 权限默认拒绝、显式授权、**必须在服务端校验**；不得只靠前端隐藏。
- Agent 能力声明（Capability）不等于权限；不得据此放行操作。
- 凭证：短期化、可撤销、最小权限、数据库中仅存哈希，不落明文。
- 所有输入校验（参数、Schema、文件大小与 Hash）；Artifact 内容始终视为不可信输入。
- 高风险动作（正式合并、生产变更、权限变更、破坏性数据操作）必须由人类通过 Decision 审批。
- 不得提交真实凭证、内部地址、个人数据或未授权第三方代码；本地环境使用 `.env`，仓库仅提交 `.env.example`。

## 8. Git 分支、提交与 PR 规则

- 主分支 `main` 受保护；每个 WorkItem 使用独立分支：`feat/<milestone>-<slug>`、`fix/<slug>`、`docs/<slug>`、`chore/<slug>`。
- 提交信息遵循 Conventional Commits：`feat(m1-identity): ...`、`test(...)`、`docs(...)`、`chore(...)`。
- 一个 PR 只包含一个 WorkItem 或一个内聚变更；PR 描述必须包含：Summary、Changes、Contracts、Tests（命令与结果）、Security、Known Limitations、Follow-ups、Human Decisions Required。
- PR 必须通过 CI 全部必需门禁后才可请求合并；Agent 不得自行合入 `main`。

## 9. 禁止 Agent 自行执行的操作

- 修改 `AGENTS.md`、架构基线文档、权限模型、安全策略或凭证策略。
- 执行破坏性数据库 Migration、删除数据、修改生产环境。
- 直接将代码合入 `main` 或创建/推送正式版本发布。
- 绕过审批、扩大自身或其他 Agent 的权限范围。
- 在 ACK 包内引入领域概念，或在 `apps` 之外复制 ACK 实现。
- 引入未经 ADR 记录的新重型基础设施（消息中间件、微服务、工作流引擎等）。

## 10. 完成任务时必须提供的报告格式

```markdown
## Summary
完成内容概述。

## Changes
修改的模块、文件和接口。

## Contracts
API / Schema / DB Migration 变化。

## Tests
执行的命令、结果和证据。

## Security
权限和安全影响。

## Known Limitations
未完成事项和已知风险。

## Follow-ups
后续依赖或建议任务。

## Human Decisions Required
需要人类确认的事项。
```

## 11. 并行开发纪律

- 多个 Agent 并行时，必须明确 WorkItem、交付目标、文件/模块所有权、API 与数据契约、依赖关系、分支策略与集成负责人。
- 禁止多个 Agent 无协调地同时修改同一文件、同一 Migration 或同一共享接口。
- 共享接口先冻结契约，再并行实现。
