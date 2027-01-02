# E3/E4 最小独立 ACK Host 验证报告（ADR-0022）

> 日期：2027-01-02｜基线：`main@d295294`（E2-A 完成）｜本轮提交：`feat(ack): add minimal independent host and close E3/E4`
> **口径声明**：E3/E4 的工程交付与自动化证据成立；`security-regression-report.md` 已于 2027-01-02 按当前基线重签（含 E3/E4 与 F3 新增面复核）。但 §12.1 Gate 仍未全部满足（兼容矩阵/接入成本仅部分、E2-B 条件触发未执行），且阶段一仍与 Engineering Host 共享单一 PostgreSQL schema（ADR-0022 §3 已声明边界）。本报告本身不构成对外宣称授权，对外表述须保留上述限定。

## 1. 结论与任务状态

| 项 | 状态 | 结论 |
|---|---|---|
| E3 最小独立 Host | ✅ **VERIFIED** | `examples/ack-host-minimal/` 不依赖 Engineering Backend，加载 IT Incident Domain Pack，完成 Principal / Project / Agent、DIRECT / GROUP、WorkItem、Artifact、Decision 与事故闭环；E2E 4 条 + 环境单测 3 条通过 |
| E4 验证报告与口径 | ✅ **报告已产出** | 本文件记录 Host 仍提供的能力、验证证据、§12.1 Gate 评估与残余风险；对外口径保持受限（见 §7） |
| E2-B 独立 Prisma/schema | ⏸ DEFERRED | 阶段一共享单库/schema 与统一迁移入口，未执行物理拆分 |
| 威胁模型 T-14 | ✅ 工程证据已落地 + 独立复核已重签 | R10 门禁 + E2E 负向断言证明边界与权限不扩大；`security-regression-report.md` 2027-01-02 重签已覆盖 E3/E4 变更面 |

## 2. 交付物

| 文件/目录 | 说明 |
|---|---|
| `examples/ack-host-minimal/src/app.module.ts` | `AckServerModule.forRoot({ imports: [ItIncidentModule] })` 装配；无 Engineering 模块 |
| `examples/ack-host-minimal/src/it-incident/it-incident.module.ts` | 启动时注册 4 个版本化消息 Schema；`domainPermissions` 为空（Pack `contracts.policies: []`） |
| `examples/ack-host-minimal/src/{main.ts,worker.ts,app.setup.ts,env.ts}` | API/Worker 入口、HTTP 管线包装、`.env` 与 `_FILE` 密钥加载 |
| `examples/ack-host-minimal/src/cli/bootstrap.ts` | 首个管理员/组织引导（调用 ACK 通用 `bootstrapInitialAdmin`） |
| `examples/ack-host-minimal/test/` | Host E2E（4 条，真实 Nest + PostgreSQL + Outbox/Delivery/Inbox）与环境单测（3 条） |
| `examples/ack-host-minimal/{README.md,.env.example,package.json,tsconfig.json}` | 启动文档、环境模板、依赖清单（仅 ACK 包 + `it-incident-pack`） |
| `domain-packs/it-incident/{package.json,tsconfig.json,index.ts,pack.ts}` | IT Incident Pack 升级为 Nest-free workspace 包 `@relayforge/it-incident-pack`，导出元数据与幂等注册函数 `registerItIncidentPack()` |
| `packages/ack-server/src/bootstrap/bootstrap-admin.ts` | `bootstrapInitialAdmin` 迁入 ACK 通用运行时；Engineering Backend 保留兼容 re-export |
| `packages/ack-server/src/health/health.types.ts` | 新增 `resolveHealthServiceName()`：`ACK_SERVICE_NAME` / `OTEL_SERVICE_NAME` 可覆盖，默认保持原契约 |
| `scripts/check-architecture.mjs` | 新增 **R10**：`examples/ack-host-minimal/**` 禁止 import `applications/**` 与 `@relayforge/engineering-*`；manifest 禁止依赖 Engineering 包 |
| `vitest.config.ts` / `eslint.config.mjs` / `pnpm-workspace.yaml` / 根 `package.json` | 加入新 workspace 包、alias、测试与覆盖率范围、examples 装饰器导入例外；`build:libs`/`build` 先执行 `prisma generate` |

## 3. 验证证据

环境：Node `v22.22.3`、pnpm `12.16.1`、PostgreSQL 16（隔离容器 `relayforge-ack-host-test`，端口 55432）。

| 验证项 | 命令 | 结果 |
|---|---|---|
| 完整工程门禁 | `pnpm check` | ✅ format / lint / typecheck / test:arch / check:secrets / check:authz / check:api-docs / check:release / test 全通过 |
| 真实库全量测试 | `TEST_DATABASE_URL=... pnpm test:ci` | ✅ **99 文件 / 456 条 / 0 failed / 0 skipped**；lines **93.30%**（4722/5061）、statements 91.98%、functions 97.94%、branches 83.34%；较 E2-A（97/447/lines 93.19%）**+2 文件 / +9 条 / +0.11pp** |
| 迁移幂等 | `TEST_DATABASE_URL=... pnpm test:migration` | ✅ 13 迁移、44 表、51 权限（40 ACK + 11 Engineering）、5 角色、104 授权；二次 deploy 为 no-op，历史不变 |
| 架构边界 | `pnpm test:arch` | ✅ **10 rules**，242 源文件，0 违规（含 R10） |
| 授权覆盖 | `pnpm check:authz` | ✅ 139 routes（9 public / 130 protected），与 E2-A 零变化 |
| API 文档 | `pnpm check:api-docs` | ✅ 139 operations，无差异 |
| 密钥扫描 | `pnpm check:secrets` | ✅ 567 文件、5 规则，0 命中 |
| 发布门禁 | `pnpm check:release` | ✅ v0.1.0、2 Domain Packs、13 migrations、7 community files |
| 依赖审计 | `pnpm check:audit` | ✅ 3 moderate / 0 high（均为 devDependency 链，与既有风险接受一致） |
| 独立烟测 | 构建 `dist` → 独立库 `relayforge_host_smoke` 迁移 → `bootstrap:admin` → 启动 `dist/main.js` → curl 健康/登录 | ✅ 引导组织与 HUMAN 管理员成功；`/api/v1/health` 返回 `service: ack-host-minimal`；`/health/ready` HTTP 200（database/migrations ok）；`/health/dependencies` database ok、objectStorage ok（in-memory）、github disabled；`/auth/login` 返回 HUMAN + accessToken |

> 烟测临时库与容器在验证后清理；全量测试中的 Host E2E 使用独立隔离库并仅清空 ACK 核心表（不触碰任何 Engineering 领域表），证明 Host 不依赖领域表。

## 4. E3 最小闭环覆盖

| E3 要求 | 自动化证据 |
|---|---|
| 不 import Engineering Backend | R10 架构门禁 + `tests/unit/ack-server-boundary.test.ts`（Host 源码无 `@relayforge/engineering-*`/`applications/`，依赖清单仅 ACK 包 + it-incident-pack） |
| 只依赖 ACK 公共包 | `package.json` 依赖 `ack-server`/`ack-core`/`ack-api`/`ack-sdk`/`it-incident-pack`；Host 源码仅从包主入口导入 |
| 加载 IT Incident Domain Pack | `ItIncidentPackRegistrar` 在 `onModuleInit` 幂等注册 4 个 Schema；E2E 断言注册摘要 `{registered: 4, skipped: 0}`、`domainPermissions: []`、`MessageSchemaRegistry` 列表包含全部契约键 |
| Principal / Project / Agent | E2E 通过真实 API 引导 HUMAN 管理员、创建成员/观察者/外部人、创建 AGENT 并完成 credential → `/agent/auth` 换令牌 |
| DIRECT / GROUP 与可靠投递 | E2E 创建 DIRECT（无 title、固定成员）与 GROUP 会话，管理员发消息，Worker `runOnce` 后 Agent Inbox 每条消息恰好 1 条、ack/process 成功；重复 drain 不产生第二条 Inbox |
| WorkItem / Artifact / Decision | E2E 创建工作项；Agent 走 ticket → 内存对象存储 staging → finalize → `AVAILABLE` → 下载 URL + 审计；Agent 发起决策后被 403 `HUMAN_REQUIRED`，普通成员 403，管理员批准 200、重复批准 409 |
| 权限不扩大 | E2E 负向：未认证 401、组织内非项目成员读工作项 403、Agent 自批 403（审计含 `ack.decision.decide`/`HUMAN_REQUIRED`）、普通成员审批 403；`check:authz` 139 路由零增删；Pack 零领域权限 |
| IT Incident 端到端 | 事故单 `domainRef`；`incident.detected@1.0` 通过闭合校验并 `schemaRegistered=true`；非法 `severity` 400 + `message.schema.invalid` 审计；未注册 Schema `STORE_OPAQUE`；值班 Agent 收件/处理；`ack.workflow.approval-gate` 进入 `WAITING_DECISION`，Agent 审批 403、HUMAN 审批 200 → Workflow `COMPLETED`；`resolution.approved@1.0` 发送成功；工作项置 `DONE` |

## 5. 关键实现决策与根因

1. **引导逻辑进入 ACK 运行时**：独立 Host 不能在首个管理员都不存在时调用管理 API，又不能引用 Engineering Backend 的 `bootstrapInitialAdmin`。根因解法是把这段通用身份初始化（HUMAN + 密码凭据 + 组织 + ORG_ADMIN + 审计）移入 `packages/ack-server`，Backend 保留兼容 re-export；已有集成/安全测试零改动通过。
2. **健康响应不再硬编码 Engineering 身份**：原 `HEALTH_SERVICE_NAME` 固定返回 `relayforge-engineering-backend`，最小 Host 会对外泄露错误身份。新增 `resolveHealthServiceName()`（`ACK_SERVICE_NAME` → `OTEL_SERVICE_NAME` → 原默认值），Host 启动时设置 `ack-host-minimal`，原后端契约测试保持通过。
3. **IT Incident Pack 成为真正可消费的包**：新增 workspace 包 `@relayforge/it-incident-pack`，保持 Nest-free 与零运行时依赖；`registerItIncidentPack()` 幂等注册 4 个 Schema，`IT_INCIDENT_DOMAIN_PERMISSIONS = []` 与 Manifest `policies: []` 对齐；Host 侧只用一个小模块做启动注册。
4. **R10 门禁与构建前置**：`check-architecture.mjs` 扩展扫描 `examples/` 与 `domain-packs/` 并新增 R10（源码 import + manifest 依赖）；同时根 `build:libs` / `build` 先执行 `prisma generate`，修复 E2-A 后新检出环境中 `ack-server` 编译可能早于 Prisma Client 生成的顺序隐患。
5. **阶段一边界不扩张**：示例的 `db:generate` / `db:migrate` 显式调用仓库统一迁移入口；E2E 只清空 ACK 核心表；不在 Host 中引入新表、新权限或领域逻辑。

## 6. Host 仍提供的能力与限制

| 能力 | 本示例中的实现 |
|---|---|
| 进程入口与运行配置 | `main.ts` / `worker.ts`；`.env` + `_FILE` 密钥加载；必填 `AUTH_JWT_SECRET` fail-fast |
| 数据库与迁移 | 阶段一共享 PostgreSQL 与单一 Prisma schema；`db:generate`、`db:migrate` 走仓库统一入口（E2-B 未拆分） |
| 对象存储 | `ARTIFACT_STORAGE_DRIVER=memory|s3` 与标准 `S3_*` 变量；烟测使用 memory |
| 健康与运行探针 | ACK 提供的 `/health`、`/live`、`/ready`、`/dependencies`、`/worker`；Host 覆盖服务名 |
| 外部集成 | 未绑定 GitHub 探针，`/health/dependencies.github` 报告 `disabled`；需要时由 Host 注入 `HEALTH_GITHUB_PROBE` |
| 前端与运维 | 可选 `FRONTEND_DIST_DIR` 静态托管；TLS/反代/容器编排不在示例范围 |

## 7. §12.1 Gate 评估（对外口径）

| Gate 关注点 | 证据 | 判定 |
|---|---|---|
| 独立 Host + IT Incident Pack 端到端 | `examples/ack-host-minimal` 启动烟测 + Host E2E 4 条 | ✅ |
| 权限不扩大 | `check:authz` 139 路由零变化；E2E 401/403 负向；Pack 零领域权限 | ✅ |
| 离线/重试/恢复 | Host 复用同一 `ack-server` 运行时，全量 456 条含 B1–B4 故障注入与租约/fencing 套件；Host E2E 验证重复 drain 不重复投递 | ✅（继承 ACK 级证据；未另做 Host 级 SIGKILL 演练） |
| 兼容矩阵与接入成本 | 已验证组合：Node 22.22.3 / pnpm 12.16.1 / NestJS 11.2.15 / Prisma 6.19.3 / PostgreSQL 16 / ACK 0.1.0；尚无第二个外部团队接入耗时数据 | ⚠️ 部分（本仓库内最小 Host 参考实现，不等于外部接入实测） |
| 非实现方安全复核 | `security-regression-report.md` 2027-01-02 重签（基线 `4ee2f40`，覆盖 E2-A/E3/E4/F3 变更面，Critical/High 0） | ✅ |
| 权限不扩大（F3 后） | `check:authz` 当前 140 路由 = F3 新增 1 条 human-only 能力选择端点 + E3/E4 基线 139 路由零变化 | ✅ |

**结论**：E3/E4 的工程目标已完成并全量验证；`docs/development/ack-host-validation-report.md` 已建立。独立安全复核已重签；§12.1 的兼容矩阵与接入成本仍为部分满足，**因此对外仅可表述为「独立 Host 参考实现验证通过」，不宣称「ACK 已可全面独立复用」或外推外部团队接入成本。**

## 8. 残余风险与下一步

1. **独立安全复核重签（已完成 2027-01-02）**：非实现方已按 E3/E4 与 F3 变更面重跑 `security-regression-report.md` 并更新签署；后续涉及 Host 包、R10、bootstrap 迁移或健康名解析的变更需再次重签。
2. **E2-B 条件触发**：若出现第二个真实 Domain Pack 且有独立部署需求，再评估 Prisma/schema 物理拆分；当前 Host 仍共享单库。
3. **Host 级故障注入（可选补强）**：如需把"离线/重试/恢复"提升为 Host 级独立证据，可在 `examples/ack-host-minimal` 上补 Worker SIGKILL / DB 短断演练；当前依赖 ACK 级 B1–B4 证据。
4. **后续路线**：按 `v0.1-remaining-tasks-plan.md` 进入 F1–F3（真实异构 Runtime/Capability）与 H1–H3（API 兼容门禁、前端测试、依赖/发布卫生）；L1 真实试点仍受外部条件 E1–E7 约束。
