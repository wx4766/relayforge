# ADR-0022: ACK 通用运行时抽取范围与独立 Host 边界（M9 / E1 草案）

- **状态：** Accepted（2027-01-02；老汪批准，S4 安全回归已签署，E2-A 启动）
- **日期：** 2027-01-02
- **决策者：** RelayForge 架构组；批准人：老汪（2027-01-02）
- **关联：** `ADR-0018`（ACK 运行时代码位置）、`ADR-0017`（数据隔离）、`docs/development/v0.1-review-action-plan.md` E1–E4、`docs/development/v0.1-remaining-tasks-plan.md` §1 两条完成线

## 背景与问题

`ADR-0018` 确定 Phase 1–4 将 ACK 运行时以领域无关模块放在 `applications/relayforge-engineering/backend/src`，待 M9 抽取为独立包。当前 S1/S2 已完成可观测性、KPI 口径、预检、多 Worker/Fencing 与 Agent 崩溃恢复验证，工程接口趋于稳定，需要用一份**边界明确的 ADR** 约束抽取范围，避免范围膨胀拖住真实试点（L1 Gate 不要求 ACK 独立复用，见 §12）。

## 备选方案

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 抽出 `packages/ack-server` 可复用 Nest 模块 + 最小独立 Host 示例（分两阶段） | 复用现有稳定代码；单库单 Prisma 先行，风险可控；不触碰领域模型 | 仍需大量 import/模块迁移与契约回归；Host 需复制最小配置 | **选定** |
| B. 直接拆成独立进程/服务与独立数据库 | 边界最硬 | 需要跨库事务替代、服务间鉴权与网络分区处理，超出 v0.1 范围 | 否决（引入微服务复杂度） |
| C. 不抽取，仅写文档声明 ACK 可复用 | 零成本 | 与 §12.1 Gate 冲突，不能对外宣称独立复用 | 否决 |

## 决策

### 1. 包名与形态

新增 `packages/ack-server`：NestJS 动态模块 `AckServerModule.forRoot(options)`，导出各 ACK 服务与控制器，路由前缀由 Host 的 `configureApp()` 统一挂载到 `/api/v1`。包内不得 import 任何 `applications/**` 或 `domain-packs/**` 路径。

### 2. 抽取范围（白名单）

**进入 `packages/ack-server`**（现 `applications/relayforge-engineering/backend/src` 下）：
`auth`、`principals`、`organizations`、`projects`、`teams`、`acl`、`agents`、`conversations`、`channels`、`messaging`、`delivery`、`work`、`artifacts`、`policy`、`audit`、`health`、`common`（通用序列化/鉴权/幂等/追踪/校验）、`observability`、`prisma` 适配入口。（`principals` 为身份主体内核，批准实施时补入白名单。）

**留在 Engineering Backend 或领域包**（不得进入 `ack-server`）：
`defects`、`patches`、`github`（Webhook 与合并授权）、`verification`、`trusted-runner`、`ops` 中领域特有部分、前端与 Domain Pack `it-incident` 内容。

### 3. 数据库与迁移边界

- **阶段一（E2-A，推荐）**：保持单一 PostgreSQL 数据库与单一 Prisma schema，`ack-server` 仅承载服务/控制器/通用中间件；Host 注入同一个 `PrismaService`。迁移按 `ACK_MIGRATIONS` 与 `DOMAIN_MIGRATIONS` 分治，`scripts/migrate-all.mjs` 仍作为唯一入口按序校验，保证现有 `test:migration` 与备份恢复证据继续成立。**实施澄清**：已应用的 Prisma 迁移依赖全局时间戳顺序与 `_prisma_migrations` checksum，物理搬迁迁移目录会破坏既有库与备份恢复证据；阶段一采用显式分组清单（`ACK_MIGRATIONS` / `DOMAIN_MIGRATIONS`）做逻辑分治、保持物理路径与 checksum 不变，目录物理拆分留待 E2-B 与迁移幂等复测一并处理。
- **健康探测跨边界约定**：`health` 进入 `ack-server` 后不得 import 领域侧 `patches/github`；通过可选注入令牌 `HEALTH_GITHUB_PROBE` 由 Host 提供 `enabled()` / `checkHealth()` 实现。未提供时 `/health/dependencies.github` 返回 `disabled`，API 响应结构与状态语义 100% 保持。
- **阶段二（E2-B，条件触发）**：仅在有第二个真实 Domain Pack 落地且接口稳定后，再评估独立 Prisma Client / schema 分离；本轮不做跨库事务改造。
- 领域权限键、领域表与领域审计动作不得进入 `packages/ack-core` / `ack-api` / `ack-server`（沿用 ADR-0018 §3）。

### 4. Host 职责与最小示例

`examples/ack-host-minimal/` 是第一个消费方：
- 依赖 `packages/ack-server`、`ack-core`、`ack-api`、`ack-sdk`，**禁止 import `applications/relayforge-engineering/backend`**；
- `AppModule` 导入 `AckServerModule.forRoot(...)` 并注册 `it-incident` Domain Pack 的领域模块与权限；
- 提供最小启动配置（环境变量、迁移入口、健康检查、前端静态资源可选）；
- 自动化 E2E 覆盖 Principal / Project / Agent、DIRECT/GROUP、WorkItem、Artifact、Decision 最小闭环与 IT Incident Pack 端到端。

### 5. 分阶段门禁

1. **E2-A**：移动白名单模块并保持 API/权限/迁移 100% 兼容；架构门禁新增规则 `packages/ack-server/**` 禁止引用 `applications/**`、`domain-packs/**`；全量 `pnpm check` 与 `pnpm test:ci` 0 skipped。
2. **E2-B（可选）**：拆分 Prisma/迁移边界，需单独 ADR 修订与本轮之前的迁移幂等复测。
3. **E3**：`ack-host-minimal` + IT Incident Pack 端到端通过；权限不扩大（沿用 `check:authz` 与跨租户安全套件）。
4. **E4**：产出 `docs/development/ack-host-validation-report.md`；在 `docs/development/v0.1-review-action-plan.md` §12.1 Gate 全部满足前，**不得对外宣称 ACK 独立可复用**。

## 理由

- 冻结 v0.1 领域模型与数据库迁移顺序：阶段一不做跨库/跨服务拆分，把风险限制在模块位置与依赖注入。
- L1 真实试点是关键路径，ACK 抽取为并行长线，不在 S4 安全回归签署前动代码，避免反复 rebase。
- 用架构门禁与最小 Host 两个硬约束证明"独立可复用"，而不是靠口头声明。

## 明确不做

Kafka、微服务、K8s、Marketplace、自动组队、工作流 DSL、LLM 语义路由、把 capability 当权限、重写领域模型、第二数据库事务协调。
