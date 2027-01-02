# API / SDK 公开导出面兼容策略（H1）

> 日期：2027-01-02｜基线：`main@77b102a`（初始快照 253 导出），F3 评审重签后 276 导出｜门禁：`pnpm check:api-surface`（纳入 `pnpm check` 与 CI `quality` job）

## 1. 目标与范围

v0.1 之后所有对外消费方（独立 ACK Host、Domain Pack、异构 Agent Connector、Engineering 控制台）都通过公开包入口获取稳定契约。本策略冻结这些入口的**顶层导出符号及其类型签名**，避免「内部重构无意破坏外部编译」。

| 公开包 | 入口 | 当前导出数 |
|---|---|---:|
| `@relayforge/ack-api` | `packages/ack-api/src/index.ts` | 9 |
| `@relayforge/ack-core` | `packages/ack-core/src/index.ts` | 134（含 F3 23 项） |
| `@relayforge/ack-sdk` | `packages/ack-sdk/src/index.ts` | 26 |
| `@relayforge/ack-runtime` | `packages/ack-runtime/src/index.ts` | 18 |
| `@relayforge/ack-server` | `packages/ack-server/src/index.ts` | 61 |
| `@relayforge/engineering-sdk` | `packages/engineering-sdk/src/index.ts` | 28 |

总计 **6 个包 / 276 个导出**（F3 之前 253 个，本次评审新增 23 个 `ack-core` 能力声明/确定性选择与审计动作扩展），机器可读基线保存在 `docs/releases/api-surface-v0.1.json`（`ack.api-surface/v1`）。未从主入口导出的内部模块不属于兼容性承诺；Host/生产代码仅从主入口导入（与 E2-A 的 TypeScript `node10` 解析约束一致）。

## 2. 兼容级别

| 变更类型 | 判定 | SemVer 要求 | 处理 |
|---|---|---|---|
| 删除已有导出符号、删除公开包 | `BREAKING` | major | 必须有 ADR + 迁移说明；先评审再 `pnpm check:api-surface --update` |
| 修改已有符号类型/函数签名/常量字面量值 | `BREAKING` | major | 同上；权限清单、枚举取值或审计动作的**删除/改名/改值**一律视为 `BREAKING` |
| 新增导出符号、公开包或 `AUDIT_ACTIONS` 新增键 | `ADDED`（非破坏，但需显式确认） | minor | 评审后在同一次提交中 `pnpm check:api-surface --update` 更新快照；F3 的 `agent.capability.selected` 属此类 |
| 仅内部实现、注释、私有类型变化 | 不影响 | patch | 无需更新快照 |

门禁**默认要求快照与实际导出面完全一致**：任何 `BREAKING` 或 `ADDED` 都会使 `pnpm check:api-surface` 失败。这样新增 API 也必须经过一次人工审阅与快照重签，防止「悄悄扩大公开面」。

## 3. 实现与运行

- 脚本：`scripts/check-api-surface.mjs`，使用 TypeScript Compiler API 解析各入口的 `getExportsOfModule` 并通过 `typeToString(..., NoTruncation)` 生成规范化签名（压缩空白、不含注释与文件路径）。
- 校验：`node scripts/check-api-surface.mjs` == `pnpm check:api-surface`。
- 审阅后更新：`node scripts/check-api-surface.mjs --update`（**仅在确认变更符合第 2 节级别后执行**，更新结果应进入同一个提交）。
- 单测：`tests/unit/api-surface-compatibility.test.ts` 固化基线一致性与删除/签名变更/新增/包增删四类漂移检出。

## 4. 与其他门禁的分工

| 门禁 | 保护对象 |
|---|---|
| `check:api-surface`（本策略） | 公开包 TypeScript 导出符号与签名 |
| `check:api-docs` | OpenAPI 139 operations 与 `docs/api/endpoint-catalog.md` |
| `check:authz` | 139 条控制器路由的权限标注覆盖 |
| `test:arch`（R1–R10） | 包与目录的依赖方向，含最小 Host 不引用 Engineering Backend |

四者互补：路由/权限不变不代表包导出面不变；导出面不变也不代表 HTTP 契约不变。发布前四者均需通过。

## 5. 例外与禁止事项

- 不允许在 CI 中跳过或注释 `check:api-surface` 来绕过破坏性变更。
- 不属于兼容范围的实验性能力应先放在非公开模块或 `examples/`，成熟后再经 minor 评审提升为主入口导出。
- 若未来引入主版本（v1.0.0），新建 `api-surface-v1.json` 并在发布清单 `docs/releases/v1.0.0-manifest.json` 中指向新基线，旧基线保留供差异审计。
