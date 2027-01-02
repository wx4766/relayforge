# Good First Issues（首次贡献任务清单）

> 面向第一次参与 RelayForge 的贡献者。所有任务均不需要理解全部代码库；开始前请阅读 `CONTRIBUTING.md` 与 `AGENTS.md`。
> 本文件是任务池，不是 GitHub Issue 的自动同步；领取时请先在 Issue/Discussion 中说明，避免重复。

## 文档与采用体验

1. **补一页「5 分钟试玩」图文**：按 README 的 `pnpm demo:up` 路径截图（工作台 → 缺陷详情 → 审批 → 审计），标注每步在界面上看到什么。验收：截图与文字一致、无控制台报错。
2. **英文快速开始校对**：`README.en.md` 与实际命令逐条核对，修正过时表述。验收：在干净环境按文档跑通 `demo:up`。
3. **术语表**：整理 ACK / Outbox / Delivery / Lease / Fencing / Decision / Domain Pack 等 20 个术语的一句话中英对照，放 `docs/glossary.md`。验收：术语与代码/文档命名一致。
4. **错误信息可读性**：从 `docs/api/endpoint-catalog.md` 抽查 10 个常见错误码，补充「用户下一步该做什么」的说明到对应文档。

## 测试与质量

5. **前端空态/错误态补测**：为 2–3 个列表页补充「加载失败可重试」「无数据」断言（参考 `tests/unit/frontend-a11y.test.tsx`）。验收：`pnpm test` 通过。
6. **KPI 报告样例**：用种子数据生成一份可提交的 `kpi:report` 示例（JSON + MD）到 `docs/development/kpi-baseline/`，并在 `kpi-metrics.md` 引用。验收：不引入真实数据。
7. **告警规则负向用例**：为 `deploy/observability/prometheus-alerts.test.yaml` 增加 1–2 条「不应触发」的用例（参考现有 promtool 测试）。
8. **脚本健壮性**：为 `scripts/` 下任一缺少 `--help` 的运维/演练脚本补参数说明与用法示例；不改变默认行为。

## 小功能与开发者体验

9. **示例 Connector 增强**：`examples/connector-cli` 增加 `--dry-run` 或更清晰的错误输出（保持协议兼容）。
10. **Makefile / 任务快捷方式**：提供一个可选的 `justfile` 或 npm script 别名清单（不替换现有 `pnpm` 脚本），覆盖 demo / test / lint / check。

## 如何提交

1. 在 Issue/Discussion 里留言认领，说明你打算怎么做；
2. 新建分支 `docs/<slug>` / `fix/<slug>` / `feat/<slug>`，一个 PR 只做一件事；
3. 本地至少运行 `pnpm format`、`pnpm lint`、`pnpm typecheck` 与相关测试；涉及门禁/发布文件的改动请跑 `pnpm check`；
4. PR 描述请写明：改了什么、为什么、如何验证、有无兼容性影响。
