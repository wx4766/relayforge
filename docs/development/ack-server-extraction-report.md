# E2-A ACK 通用运行时抽取交付报告（ADR-0022）

> 日期：2027-01-02｜基线：`main@3695ca3`｜批准：`docs/decisions/ADR-0022-ack-server-extraction-scope.md`（Accepted，老汪 2027-01-02 批准）
> **口径声明**：E2-A（模块位置与依赖边界）、E3（最小独立 Host）与 E4（验证报告）工程交付均已完成；独立安全复核已于 2027-01-02 按当前基线重签，但 §12.1 Gate 仍有未满足项（兼容矩阵/接入成本仅部分、E2-B 条件触发未执行）；在其余 Gate 项确认前，**不得对外宣称 ACK 已全面独立可复用**。L1 真实试点工程门槛不受本项影响。

## 1. 结论与任务状态

| 项 | 状态 | 证据 |
|---|---|---|
| E1 ADR-0022 批准 | ✅ Accepted | ADR 状态改为 Accepted，补入 `principals` 白名单与 `HEALTH_GITHUB_PROBE` 边界约定 |
| **E2-A 通用运行时包抽取** | ✅ **VERIFIED** | `packages/ack-server` 落地，R8/R9 门禁，全量 97 文件 / 447 条 / 0 skipped，lines 93.19% |
| E2-B Prisma/迁移物理分目录 | ⏸ DEFERRED | 条件触发（第二个真实 Domain Pack 落地且接口稳定后另立 ADR 修订） |
| E3 `ack-host-minimal` + IT Incident Pack | ✅ **VERIFIED** | `examples/ack-host-minimal/` 仅依赖 ACK 包 + `@relayforge/it-incident-pack`；Host E2E 4 条 + 环境单测 3 条；R10 门禁 10 rules / 242 源文件；全量 99 文件 / 456 条 / 0 skipped、lines 93.30%（详见 `ack-host-validation-report.md`） |
| E4 `ack-host-validation-report.md` | ✅ **报告已产出** | `docs/development/ack-host-validation-report.md` 记录 Host 仍提供能力、§12.1 Gate 评估与残余风险；独立安全复核已重签（2027-01-02），但 §12.1 兼容矩阵/接入成本仍部分满足，**不宣称 ACK 已全面独立可复用** |

## 2. 抽取前后对比

| 维度 | 抽取前（`3695ca3`） | 抽取后（E2-A） |
|---|---|---|
| 通用运行时源码位置 | 散落在 `applications/relayforge-engineering/backend/src` 下 19 个目录 | 物理迁移到 `packages/ack-server/src`（19 个模块目录 + 3 个装配/契约文件，共 **127** 个 `.ts`） |
| Engineering Backend `src` | 148 个 `.ts` | **26** 个 `.ts`（仅保留 `app.module`/`main`/`worker`/`env`/`adapters`/`bootstrap`/`cli`/`defects`/`patches`/`ops`） |
| Nest 装配 | `AppModule` 直接导入 23 个模块 | `AckServerModule.forRoot()` 导入 20 个 ACK 模块；Host `AppModule` 另组合 `DefectsModule`、`PatchesModule`、`OpsModule`、`HealthGitHubProbeModule` |
| 对外包入口 | 无 | `@relayforge/ack-server` 主入口导出装配器、HTTP 管线、所需服务与类型；`pnpm deploy --prod` 已核验自动打包 |
| 架构门禁 | 7 条规则 | **9 条规则**：新增 R8（`packages/ack-server` 禁引 `applications/**`、`domain-packs/**`、`@relayforge/engineering-*`）与 R9（禁止在 backend 重建已抽取模块）；扫描 227 源文件 |
| 授权覆盖门禁 | 仅扫描 backend 控制器 | 扫描 `backend/src` + `packages/ack-server/src`，**139** 条控制器路由（9 public / 130 protected），清单零增删 |
| API/OpenAPI 契约 | 139 operations | **139 operations**（`check:api-docs` 无差异） |
| 迁移分治 | 13 个物理迁移（核心/领域包分目录） | 13 个物理迁移不变 + `ACK_MIGRATIONS`（10）/`DOMAIN_MIGRATIONS`（3）显式清单分治，漂移 fail-closed |
| 测试规模 | 95 文件 / 441 条 | **97 文件 / 447 条 / 0 skipped**；lines **93.19%**、statements 91.84%、functions 97.91%、branches 83.04% |

## 3. 关键改动与根因

1. **`health` 与领域 `patches/github` 解耦（依赖倒置）**
   - 根因：ADR-0022 白名单要求 `health` 进入 `ack-server`，但 `patches/github` 留在领域侧；原 `HealthService` 直接注入 `GitHubService` 构成唯一跨边界 import。
   - 方案：`packages/ack-server/src/health/health-probe.ts` 定义 `ExternalDependencyProbe` 与可选令牌 `HEALTH_GITHUB_PROBE`；`HealthService` 用 `@Optional() @Inject()` 注入，未绑定时 `/health/dependencies.github` 返回 `disabled`。Engineering Host 通过 `adapters/health-github-probe.module.ts`（`@Global`，`useExisting: GitHubService`）恢复原有 `ok/error/disabled` 全语义。契约测试覆盖"无探针"与"Host 注入探针"两路径。
2. **主入口封装与 TypeScript `node10` 模块解析**
   - 根因：backend `tsconfig` 使用 `moduleResolution: node`，不能通过 package `exports` 解析子路径类型；若放宽为 `node16` 会引入 ESM/CJS 副作用。
   - 方案：Host/领域源码与生产编译产物**仅从 `@relayforge/ack-server` 主入口导入**（主入口精确导出 34 个被消费符号 + 装配入口）；仓内测试通过 Vitest alias 使用包内子路径访问白盒内部符号，既保持公开契约干净，又不牺牲测试覆盖。
3. **迁移分治采用显式清单而非物理搬迁**
   - 根因：Prisma 已应用迁移依赖全局时间戳顺序与 `_prisma_migrations` checksum；物理搬迁核心迁移目录会破坏既有数据库与 NAS 备份恢复证据（44 表 0 差异）。
   - 方案：`scripts/migrate-all.mjs` 新增 `ACK_MIGRATIONS` / `DOMAIN_MIGRATIONS` 清单，按物理目录逐个核对并在漂移时 fail-closed；全局排序与 `prisma migrate deploy` 调用保持不变。细节已写入 ADR-0022 §3 实施澄清，物理目录拆分留待 E2-B。
4. **门禁与覆盖率配置同步**
   - `scripts/check-architecture.mjs` 增加 R8/R9；`scripts/check-authz-coverage.mjs` 合并扫描两个控制器根目录；`vitest.config.ts` 增加 alias 并将 `work`/`policy`/`messaging`/`delivery`/`artifacts` 覆盖率阈值路径同步到 `packages/ack-server/src/**`（阈值数值不变）；`eslint.config.mjs` 将 Nest `emitDecoratorMetadata` 例外扩展至 `packages/ack-server/**`；`tests/unit/ack-server-boundary.test.ts` 固化不变量。

## 4. 验证证据

| 验证项 | 命令 | 结果 |
|---|---|---|
| 完整工程门禁 | `pnpm check`（format/lint/typecheck/test:arch/check:secrets/check:authz/check:api-docs/check:release/test） | ✅ 全通过 |
| 真实库全量测试 | `TEST_DATABASE_URL=... pnpm test:ci` | ✅ **97 文件 / 447 条 / 0 failed / 0 skipped**，lines 93.19% |
| 迁移幂等与分治 | `TEST_DATABASE_URL=... pnpm test:migration` | ✅ 13 迁移、44 表、51 权限（40 ACK + 11 Engineering）、5 角色、104 授权；二次 deploy 为 no-op，历史无变化 |
| 架构边界 | `node scripts/check-architecture.mjs` | ✅ 9 rules，227 源文件，0 违规 |
| 授权覆盖 | `node scripts/check-authz-coverage.mjs` | ✅ 139 routes（9 public / 130 protected） |
| 发布与 API 文档 | `pnpm check:release && pnpm check:api-docs` | ✅ v0.1.0、2 Domain Packs、13 migrations、139 operations |
| 生产部署打包 | `pnpm --filter @relayforge/engineering-backend deploy --prod /tmp/...` | ✅ `node_modules/@relayforge/ack-server/dist` 正确包含，`dist/app.module.js` 引用主入口（临时目录已清理） |
| 新增契约/边界测试 | `tests/contract/ack-server-module.contract.test.ts`、`tests/unit/ack-server-boundary.test.ts` | ✅ 6/6 通过 |

> 测试数据库使用独立容器 `relayforge-migration-test`（host 55432），验证结束后已 `down -v` 清理，无残留容器或卷。

## 5. 兼容性、未解决风险与下一步

- **兼容性**：控制器路由 139 条、权限清单、OpenAPI 139 operations、13 个迁移名称与 checksum、权限种子（51/5/104）均与抽取前一致；`AppModule` 启动的完整集成、安全与可靠性套件全绿。
- **未解决风险**：
  1. E2-B 未执行，迁移仍与 Host 共用物理目录与单一 Prisma schema（阶段一预期行为）。
  2. 本轮验证了 `pnpm deploy --prod` 打包与完整 `pnpm check`，未在 NAS 重跑 Docker 镜像全链构建；部署到真实试点前仍需按 `production-deployment.md` 在目标环境重跑镜像与四探针。
  3. E3 已完成：`examples/ack-host-minimal/` 加载 `it-incident` Domain Pack 并跑通核心闭环；`bootstrapInitialAdmin` 迁入 `ack-server`，健康探针服务名支持 `ACK_SERVICE_NAME`/`OTEL_SERVICE_NAME` 覆盖。R10 门禁禁止 Host 引用 `applications/**` 与 `@relayforge/engineering-*`。残余为 §12.1 Gate 的独立安全复核重签与兼容矩阵/接入成本项（见 `ack-host-validation-report.md` §7）。
- **下一步**：E1–E4 已闭环；按剩余任务计划推进 **F1–F3**（异构 Runtime 互操作与 Capability Schema，需外部凭据/确认）与 **H1–H3** 工程补强；E2-B 由条件触发（第二个真实 Domain Pack 落地且接口稳定后另立 ADR 修订）；对外宣称 ACK 独立可复用前完成非实现方安全复核重签。
