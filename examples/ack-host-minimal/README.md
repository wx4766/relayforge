# ACK Host Minimal（E3）

独立于 Engineering Backend 的最小 ACK Host：只组合 `@relayforge/ack-server` 通用运行时与 `domain-packs/it-incident` 领域包，用来证明 ACK 可以被第二个 Host 真实启动并跑通 Principal / Project / Agent、DIRECT / GROUP、WorkItem、Artifact、Decision 与 IT Incident Pack 端到端流程（ADR-0022 E3 / §12.1 Gate 证据）。

## 边界

- **不引用 Engineering Backend**：源码、测试、依赖与构建产物均不 import `applications/relayforge-engineering/**`、`@relayforge/engineering-*`；架构门禁规则 `R10` 强制检查（`pnpm test:arch`）。
- **依赖面**：`@relayforge/ack-server`、`@relayforge/ack-core`、`@relayforge/ack-api`、`@relayforge/ack-sdk`、`@relayforge/it-incident-pack`。
- **权限不扩大**：Host 不新增任何权限或角色；IT Incident Pack 声明 `contracts.policies: []`，所有授权沿用 ACK Core 的默认拒绝、系统角色与 `HUMAN_ONLY` 决策规则。
- **阶段一数据库边界**（ADR-0022 §3）：与 Engineering Host 共用同一 PostgreSQL 数据库与同一 Prisma schema；本文的 `db:generate` / `db:migrate` 使用仓库统一入口。独立 Prisma/schema 拆分（E2-B）为条件触发项，当前未执行。

## 目录

| 文件 | 作用 |
|---|---|
| `src/app.module.ts` | `AckServerModule.forRoot({ imports: [ItIncidentModule] })` 装配 |
| `src/it-incident/it-incident.module.ts` | 启动时把 IT Incident Pack 的 4 个版本化消息 Schema 注册进 `MessageSchemaRegistry`；声明零领域权限 |
| `src/app.setup.ts` | `configureAckServerApp()` 包装（`/api/v1` 前缀、请求 ID、统一错误、校验管道） |
| `src/main.ts` | API 进程入口（可选 `FRONTEND_DIST_DIR` 静态资源托管） |
| `src/worker.ts` | 通用 ACK Worker 循环（Outbox/Delivery、租约、决策、限流、悬挂上传清扫） |
| `src/cli/bootstrap.ts` | 首个 HUMAN 管理员 / 组织引导（调用 ACK 通用 `bootstrapInitialAdmin`） |
| `src/env.ts` | 本地 `.env` 与 `_FILE` 密钥文件加载（显式环境变量优先） |
| `test/` | 真实 Nest + PostgreSQL 上的 Host E2E 与环境单测 |

## 快速开始

前置：Node.js ≥ 22、pnpm ≥ 10、可用的 PostgreSQL（与仓库 `docker-compose.yml` 默认实例相同即可）。

```bash
pnpm install
# 1) 生成 Prisma Client 与执行统一迁移入口（阶段一共享仓库 schema/migrations）
pnpm --filter @relayforge/ack-host-minimal run db:generate
pnpm --filter @relayforge/ack-host-minimal run db:migrate

# 2) 配置环境（AUTH_JWT_SECRET 必填，>= 32 字符，不可用占位符）
cp examples/ack-host-minimal/.env.example examples/ack-host-minimal/.env
# 编辑 DATABASE_URL / AUTH_JWT_SECRET；演示可用 ARTIFACT_STORAGE_DRIVER=memory

# 3) 构建并引导首个管理员
pnpm --filter @relayforge/ack-host-minimal run build
pnpm --filter @relayforge/ack-host-minimal run bootstrap:admin -- \
  --email admin@example.com --password 'ChangeMe-2027-Strong' \
  --org-name 'Host Org' --org-slug host-org

# 4) 启动 API 与 Worker（默认端口 3100）
pnpm --filter @relayforge/ack-host-minimal run start
pnpm --filter @relayforge/ack-host-minimal run start:worker
```

健康检查（全部公开、无认证）：

- `GET /api/v1/health` — 存活与 Host 身份（`service: ack-host-minimal`）
- `GET /api/v1/health/live`
- `GET /api/v1/health/ready` — 数据库与迁移状态，未就绪返回 503
- `GET /api/v1/health/dependencies` — 数据库 / 对象存储 / 可选外部探针（未绑定的 GitHub 探针报告 `disabled`）
- `GET /api/v1/health/worker` — 队列积压、死信与租约健康

## 自动化验证

```bash
# 需要一个已执行迁移的测试库（与主仓测试库约定一致）
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_test \
  pnpm exec vitest run examples/ack-host-minimal/test
```

E2E 覆盖（真实 Nest 应用 + PostgreSQL + Outbox/Delivery/Inbox）：

1. Host 健康身份、就绪探针与 IT Incident Pack 4 个 Schema 注册；
2. Principal / Project / Agent、DIRECT 与 GROUP 会话、消息投递 exactly-once、Agent ack/process；
3. WorkItem + 不可变 Artifact + 人类专属 Decision 审批；Agent 自批 403、普通成员无审批权 403、组织外成员读 403、未认证 401；
4. IT Incident Pack 端到端：事故单 `domainRef`、闭合 Schema 校验（非法 400 / 未知 Schema `STORE_OPAQUE`）、值班 Agent 收件处理、`ack.workflow.approval-gate` 人类审批、解决记录与工作项关闭。

## Host 仍需要提供的能力

ACK 只承载通用协作运行时；作为一个可运行服务，Host 仍需提供：

1. 进程入口与环境/密钥注入（本示例：`main.ts`、`worker.ts`、`env.ts`）；
2. PostgreSQL 实例、连接配置、Prisma Client 生成与迁移执行（阶段一共享 schema，见 ADR-0022 §3）；
3. 对象存储配置（`ARTIFACT_STORAGE_DRIVER=memory|s3` 与标准 `S3_*` 变量）；
4. 可选前端静态资源目录、反向代理/TLS 与外部集成探测实现（例如通过 `HEALTH_GITHUB_PROBE` 注入）。

## 不在本示例范围

- 独立数据库/Prisma schema 拆分（E2-B，条件触发）；
- 生产 TLS/反向代理、容器编排与高可用（参见 `docs/development/production-deployment.md`）；
- 第二个领域以外的业务 UI、通知渠道与真实外部集成。
