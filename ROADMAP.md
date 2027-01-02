# RelayForge Roadmap

> 更新：2027-01-02（v0.2.0 发布）｜本路线图是**方向说明，不是交付承诺**；优先级由真实试点反馈与安全问题驱动。
> 当前版本：v0.2.0（Early Preview）。状态与证据见 [`docs/status.md`](./docs/status.md)。

## Now（0.2.x，当前迭代）

目标：把「可被外部验证」这件事做扎实。

1. **内网试点证据回流**：由内网责任人执行现场门槛 S1–S6（`docs/development/intranet-pilot-start-standard.md`），产出 `preflight.json`、基线/终期 KPI 与试点报告；结果如实写回仓库（含未通过项）。
2. **可发现性与采用路径**：README/英文入口、5 分钟演示路径、一键 demo 的稳定性；文档按「体验 / 部署 / 试点 / 贡献」分层整理。
3. **问题响应与补丁发布**：按 `SUPPORT.md` 处理 Issue 与安全报告；阻断性缺陷与安全问题进入 0.2.x 补丁发布。
4. **发布节奏**：每个里程碑切一个可引用版本（tag + SBOM + cosign + 发布说明 + 升级说明）。

## Next（0.3，按证据决定是否进入）

候选方向，进入前需有明确证据（试点反馈、Issue、外部需求）：

- **第二 Domain Pack 与外部接入演练**：用 `examples/ack-host-minimal` 验证 ACK 跨领域复用，补齐 §12.1 的兼容矩阵与接入成本数据；若触发 E2-B（第二个真实 Domain Pack 且需独立部署），评估 schema 物理拆分。
- **异构 Runtime 互操作（F2）**：在获得真实 Runtime 凭据与出网授权后，完成两种真实 Runtime 的跨 Runtime 交接闭环，补齐 §12.2 Gate 证据。
- **可安装的 SDK 分发包**：评估将 `@relayforge/ack-*` 从 workspace 包转为可发布包（或提供离线 tarball），降低外部接入门槛。
- **运维补强**：跨版本升级演练、长时间运行（soak）观察、性能优化（仅在试点数据证明必要时，如 fan-out 批处理）。
- **安全流程实战**：漏洞报告响应流程演练、依赖自动更新、按需引入外部安全复核。

## Later（探索，不承诺）

- 能力发现/搜索、自动组队与编排（在 Capability Schema 有真实使用反馈之后）。
- GitHub App（替代单租户 PAT，见 ADR-0021 的后续方向）。
- 更多领域包与接入模板、Agent Connector 多语言示例。

## 明确不做（当前阶段）

- 不引入 Kafka、微服务、Kubernetes/Helm；部署形态保持 Docker Compose 单机自托管。
- 不做 LLM 语义路由、不把 capability 当权限（权限只由策略服务判定）。
- 不做多租户 SaaS、Marketplace、工作流 DSL。
- 不发布未经证据支持的 SLA 或「生产就绪」宣称。

## 决策方式

- 每个版本发布前必须通过 `pnpm check`、`test:ci`、`test:migration`、`check:audit`、`check:release`（见 `docs/releases/v0.2.0.md`）。
- 对外口径遵循 `docs/development/intranet-pilot-start-standard.md` §5 与发布说明的「已知边界与不宣称」。
- 变更记录见 [`CHANGELOG.md`](./CHANGELOG.md) 与 [`docs/development/milestone-tracker.md`](./docs/development/milestone-tracker.md)。
