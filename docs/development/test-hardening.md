# 测试加固记录（M4 后）

- **日期**：2026-12-26
- **分支**：`feat/test-hardening`（基于 `feat/m4-durable-work` `8aee659`）
- **依据**：`docs/development/testing-strategy.md`、`docs/development/03-agent-native-engineering.md` §8、用户评审提出的 4 项 P1 短板与 4 项 P2 短板

## 目标

在进入 M5 Evidence 之前关闭 M4 测试评审暴露的盲区：让覆盖率可度量、让 CI 绿灯不再掩盖跳过、把 worker 从 service 级测试推进到真实进程级、把并发用例从 2 并发样本提升到 10–12 并发。

## 结果总览

| 指标 | 加固前 | 加固后 |
|---|---|---|
| 测试文件 / 用例（带 DB） | 32 / 178 | **33 / 182** |
| 无 DB 的 `pnpm check` | 76 passed / 102 skipped | 76 passed / **106 skipped**（16 passed files / 17 skipped files） |
| 分层构成（unit / contract / integration / security） | —（加固前记录为 32 文件 / 178 条） | **13 文件 65 条 / 6 文件 22 条 / 13 文件 87 条 / 1 文件 8 条** |
| 覆盖率度量 | 无 | `@vitest/coverage-v8`，全局阈值 + 5 个目录阈值 |
| 覆盖率基线 | 未度量 | lines **92.32%** / statements **91.04%** / functions **97.04%** / branches **80.73%** |
| 防跳过门禁 | 无（无 DB 时 CI `quality` 只跑 76 条仍显示绿色） | `pnpm test:ci` + `scripts/check-test-results.mjs`，skipped > 0 直接失败 |
| Worker 进程级测试 | 无（`worker.ts` 零测试引用） | 2 条真实子进程测试（`dist/worker.js`，含双 worker 并发与 SIGTERM） |
| 并发强度 | 2 并发 × 5 处 | refresh/租约/状态转换/决策 10 并发，订阅/幂等 12 并发，另新增 2 个并发用例 |

## 加固项

| 编号 | 内容 | 落地位置 |
|---|---|---|
| H-01 | 覆盖率门禁：`test.coverage`（v8），范围 `packages/*/src` 与 `applications/*/{backend,domain,integrations}/src`，排除测试、`dist`、`main.ts`、`worker.ts` | `vitest.config.ts`、`package.json`（`test:coverage`） |
| H-02 | 防跳过门禁：Vitest JSON 报告解析，存在 failed 或 skipped 即退出 1；本地部分运行可显式 `ALLOW_SKIPPED_TESTS=1` | `scripts/check-test-results.mjs`、`package.json`（`test:ci`） |
| H-03 | Worker 进程级测试：先 `tsc -p tsconfig.json` 编译真实入口，再以子进程运行 `dist/worker.js`；验证 outbox 排空/收件箱落库、SIGTERM 退出码 0 并打印 `Delivery worker stopped`、双 worker 并发处理 12 条消息零重复投递零重试 | `tests/integration/worker-process.integration.test.ts` |
| H-04 | 并发强化：refresh 重放（10）、并发订阅（12）、幂等键并发（12）；新增租约启动竞态（10）、工作项状态转换竞态（10）、决策并发审批（10） | `tests/integration/{auth,channels-announcements,delivery,durable-work,workflow-decisions}.integration.test.ts` |
| H-05 | 修复开发启动缺陷 F-01（见下） | `applications/relayforge-engineering/backend/package.json` |
| H-06 | CI 调整：`quality` job 增加 PostgreSQL 16 service，迁移后执行 `pnpm test:ci`；`migration` job 专注 `pnpm test:migration`；`authorization` job 保留集成与跨租户安全专项 | `.github/workflows/ci.yml` |

## 发现并修复的缺陷

### F-01（P1，开发/运行）`pnpm dev:backend` 与 `pnpm dev:worker` 无法启动 Nest 应用

- **现象**：`backend/package.json` 的 `dev`/`worker` 脚本使用 `tsx` 启动；`tsx` 基于 esbuild，不发射 `emitDecoratorMetadata`，Nest 在启动时报 `UndefinedDependencyException: Nest can't resolve dependencies of the DeliveryService`，`main.ts` 与 `worker.ts` 均失败。此前所有测试通过 `unplugin-swc`（`vitest.config.ts`）运行，掩盖了该问题；`worker.ts` 进程级测试首次以真实入口启动时立即暴露。
- **根因**：违反 `docs/decisions/ADR-0001-backend-framework.md` 的约束“装饰器元数据依赖 `tsc` 构建，`tsx`/esbuild 仅用于无 DI 的轻量启动”。
- **修复**：`dev` 改为 `tsc -p tsconfig.json && node dist/main.js`，`worker` 改为 `tsc -p tsconfig.json && node dist/worker.js`；`start`/`start:worker` 不变；`bootstrap` 为无 DI 的 Prisma 脚本，保留 `tsx`。
- **验证**：`worker-process.integration.test.ts` 两条用例通过（编译后的 `dist/worker.js` 完整初始化 `AppModule` 并处理队列）；`pnpm build` 通过。

### F-02（P3，测试基础设施）覆盖率配置初次落入错误的层级

- `coverage` 曾写在 `defineConfig` 顶层而非 `test` 之下，导致完全回退到默认 reporters（html/clover）并忽略 `include`/`exclude`。已移入 `test.coverage` 并用 `json-summary` 复核基线。

## 覆盖率基线（2026-12-26，带 `TEST_DATABASE_URL`）

全量 `pnpm test:ci`：33 files / 182 tests passed，0 skipped，耗时约 89–98 秒。

| 指标 | 覆盖 / 总数 | 百分比 | 阈值 |
|---|---|---|---|
| Lines | 2357 / 2553 | 92.32% | 90 |
| Statements | 2441 / 2681 | 91.04% | 89 |
| Functions | 592 / 610 | 97.04% | 95 |
| Branches | 1362 / 1687 | 80.73% | 78 |

目录阈值（均低于基线 1.5–3 个百分点）：

| 范围 | Lines | Statements | Functions | Branches |
|---|---|---|---|---|
| `packages/ack-core/src/**` | 97 | 97 | — | — |
| `backend/src/work/**` | 92 | 91 | 98 | 78 |
| `backend/src/policy/**` | 94 | 93 | 98 | 88 |
| `backend/src/messaging/**` | 95 | 94 | 98 | 90 |
| `backend/src/delivery/**` | 84 | 81 | 91 | 69 |

**已知盲区（不纳入阈值，保持可见）**：

- `backend/src/env.ts`（0%）、`backend/src/cli/bootstrap.ts`（0%）为启动/运维脚本，未被测试导入。
- `backend/src/common/http-exception.filter.ts`（lines 57%）为 Nest 异常过滤兜底分支。
- `backend/src/delivery/delivery.service.ts`（lines 78.8%、branches 62.3%）的重试耗尽与异常分支仅通过注入失败 sink 部分覆盖。
- 前端（`frontend/src`，当前仅 3 个脚手架文件）不在覆盖率范围，也尚无前端测试；M5 最小控制台启动时须补。
- `tests/e2e`、`tests/reliability`、`tests/eval` 仍为占位 README（按原计划 M8 门禁）；M5 对象存储与 M6 Patch/CI 引入外部故障面后应补充进程级故障注入。

## 防跳过门禁验证

| 场景 | 结果 |
|---|---|
| 无 `TEST_DATABASE_URL` 对 `durable-work.integration.test.ts` 生成报告 | `check-test-results.mjs` 报告 `skipped=4` 并退出 1 |
| 同上 + `ALLOW_SKIPPED_TESTS=1` | 仅警告，退出 0 |
| CI `pnpm test:ci`（带 DB） | 输出 `[test-results] files=33 total=182 passed=182 failed=0 skipped=0` 与 `[OK] All tests passed with no skipped cases.` |

## 阈值维护规则

- 覆盖率阈值只能在新功能补齐测试后上调；上调或下调都需在本文件记录基线数字与理由。
- 新增模块若使全局阈值低于设定值，必须补测试或先在评审中说明并记录；不得直接关闭工具。
- CI 禁止设置 `ALLOW_SKIPPED_TESTS`；`pnpm test:ci` 是 `quality` job 的强制步骤。

## 复现命令

```bash
# 1. 启动 PostgreSQL 并迁移（或使用已有 TEST_DATABASE_URL）
export TEST_DATABASE_URL=postgresql://relayforge:relayforge@localhost:5432/relayforge_test
DATABASE_URL=$TEST_DATABASE_URL pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy

# 2. 全量测试 + 覆盖率阈值 + 防跳过门禁
pnpm test:ci

# 3. 其他门禁
pnpm check                         # 无 DB：format/lint/typecheck/arch/secrets/authz/api-docs/test
pnpm test:migration                # 全新库迁移与幂等
pnpm build && pnpm check:audit
```
