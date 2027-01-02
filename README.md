<div align="center">

# RelayForge

**Governed Human + Agent Collaboration Platform**

连接异构 Agent 与人类成员：受治理的通信、任务协作、证据交接、执行追踪与人类决策。

<sub>v0.2.0 · Apache-2.0 · 自托管（Docker Compose）· <a href="./README.en.md">English</a></sub>

</div>

## 它解决什么问题

Agent 会写代码、跑测试，但团队真正需要的是**可追责的协作**：谁提出的、证据在哪、谁验证的、谁批准的、有没有越权、出了问题怎么回滚。

RelayForge 把人类与 Agent 放进同一套受治理的协作原语：身份与权限（默认拒绝、跨租户隔离）、消息与可靠投递（Outbox/Inbox + 重试 + 死信）、任务/执行/租约围栏、不可变工件与证据链、一等人类决策与审计。首个领域包 **Engineering Pack** 把「疑似缺陷 → 证据协作 → 补丁与独立验证 → 人工审批 → GitHub 合并门禁」端到端串起来；**ACK 内核**可通过独立 Host 与 Domain Pack 复用到其他领域（已含 IT Incident 示例包）。

> **当前定位**：v0.2.0 为 Early Preview / 内网试点候选版本。工程门槛（测试、安全复核、故障恢复、发布物）已闭环；真实内网现场验证与异构 Runtime 互操作仍在推进，边界见[边界与口径](#边界与口径)。

| 工作台 | DefectCase 详情 | 人工审批中心 |
|---|---|---|
| ![工作台](docs/assets/console/workspace.png) | ![详情](docs/assets/console/defect-detail.png) | ![审批](docs/assets/console/approvals.png) |

## 三种开始方式

| 你想做什么 | 从这里开始 | 时间 |
|---|---|---|
| **先看看效果** | `pnpm install && pnpm demo:up` → 打开 <http://localhost:3000>（演示账号 `demo@relayforge.local` / `RelayForge-demo-2026`） | 约 3 分钟，见下文「一键演示」 |
| **部署到自己的机器** | `docs/development/production-deployment.md`（Compose + TLS + 持久化 S3 + secrets + 备份恢复） | 约 30 分钟 |
| **做一次受控试点** | `docs/development/intranet-pilot-guide.md`（范围、预检、角色、KPI、退出与回滚） | 按文档执行 |

## 核心能力

- **ACK 内核**：Argon2id + JWT 轮换/重用检测；组织/项目/团队 + RBAC + 资源 ACL；Agent Registry 与能力声明（确定性过滤、人类选择、原因审计）；DIRECT/GROUP/ANNOUNCEMENT 与 Thread；Transactional Outbox + 至少一次投递 + Inbox 回执 + DLQ 重放；WorkItem / Execution 租约围栏 / Workflow / 一等 Decision；Artifact 不可变提升（staging → finalize 校验 → versionId）；分布式限流；结构化审计。
- **Engineering Pack**：DefectCase 状态机与证据集、6 个领域消息 Schema、补丁提案与独立验证（Schema 1.1 测试报告 + Trusted Runner Ed25519 Attestation）、合并授权快照（PR head/base 绑定、新鲜度校验、双权限 + 职责分离）、GitHub commit status 门禁、Webhook 验签、未授权合并审计。
- **控制台**：15 个页面、亮/暗双主题、命令面板、错误边界、响应式、可读主体名；`demo:smoke` 真实浏览器黄金路径 + axe-core 断言。
- **可观测与运维**：`/health/ready` 等健康探针、OTel traces/metrics/logs、Prometheus 告警规则（13 条，零值预注册后首次真实增量即 firing）、定时备份与异地归档、DLQ 排查与重放、运维手册。
- **可复用与兼容**：`@relayforge/ack-*` 包 + 最小独立 Host 示例（`examples/ack-host-minimal`）+ IT Incident Domain Pack；公开导出面门禁（6 包 / 276 导出）与兼容策略。

## 架构概览

```text
Experience Layer        applications/relayforge-engineering/frontend
        │
Domain Application      applications/relayforge-engineering/{domain,backend,integrations}
        │                RelayForge Engineering Pack（缺陷协同定性与修复验证）
        │
ACK Kernel              packages/ack-{core,api,sdk,adapters,server}
        │                Agent Collaboration Kernel（通用协作原语）
        │
Agent Runtime           外部 Test / Developer / QA Agent + Outbound Connector
```

依赖方向单向：Domain Application 依赖 ACK，ACK 不依赖领域应用；边界由 `pnpm test:arch`（10 条规则）强制检查。

## 一键演示（约 3 分钟）

```bash
pnpm install
# 起 Postgres + s3mock → 迁移 → 构建 → backend（同源托管控制台）→ seed → worker + Demo Agent
pnpm demo:up
```

打开 <http://localhost:3000>，用 `demo@relayforge.local` / `RelayForge-demo-2026` 登录。Ctrl+C 停止应用进程（`pnpm demo:down` 停止并清理）。

**演示剧本**：查看示例缺陷与待决审批 → 新建疑似缺陷 → 在协作消息里发起证据请求（Demo Agent 自动上传日志工件并回复）→ 挂载证据 → 提交定性 → 在审批中心通过/拒绝（发起人不能自审）→ 审计时间线还原全过程。

常用命令：

```bash
pnpm demo:seed             # 仅种子，可重复执行
pnpm demo:smoke            # 真实浏览器黄金路径 + axe-core 断言（需先 demo:up，输出 19 张截图）
pnpm console:integration   # 15 步 / 78 条断言的前后端联调（真实 Chromium + REST）
```

## 本地开发

前置：Node.js ≥ 22、pnpm ≥ 10、Docker。

```bash
pnpm install
cp .env.example .env
pnpm db:up                                          # PostgreSQL 16 + s3mock
pnpm --filter @relayforge/engineering-backend run prisma:migrate:deploy
pnpm bootstrap:admin -- --email admin@example.com --password 'RelayForge-Admin-2026' \
  --org-name 'RelayForge' --org-slug relayforge     # 密码 >=12 位且含字母和数字
pnpm dev:backend   # http://localhost:3000/api/v1/health（另开终端）
pnpm dev:worker    # Outbox Dispatcher / Delivery Worker
pnpm dev:frontend  # http://localhost:5173
```

后端启动强制要求 `AUTH_JWT_SECRET`（≥ 32 字符）。接口契约见 `packages/ack-api/openapi/openapi.yaml`（140 操作）；更多规则见 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [AGENTS.md](./AGENTS.md)。

## 质量与验证（v0.2.0 发布时实测）

| 门禁 | 结果 |
|---|---|
| `pnpm check`（format / lint / typecheck / arch / secrets / authz / api-docs / api-surface / release / tests） | 通过 |
| `pnpm test:ci`（隔离 PostgreSQL 16） | **104 文件 / 481 条 / 0 失败 / 0 跳过**；lines **93.46%** / stmts 92.19% / funcs 97.89% / branches 83.83% |
| `pnpm test:migration`（独立空库） | 13 迁移 / 44 表 / 51 权限 / 5 角色 / 104 授权映射，幂等 |
| 静态门禁 | 架构 10 规则 / 246 源文件；`check:authz` 140 路由（9 公开 / 131 受保护）；`check:api-docs` 140 操作；`check:api-surface` 6 包 / 276 导出 |
| `pnpm check:audit` | 0 漏洞 |
| 浏览器黄金路径 | `console-smoke` 15/15 断言，0 console/page error |
| 真实环境验证 | 真实 PostgreSQL 16 / S3 兼容存储（Versioning）/ GitHub API 与公网 Webhook / Chromium；100 Agents、12,200 投递 0 死信；生产镜像 + TLS + 备份恢复 44 表 0 差异；Pilot-D 7 案件闭环 |
| 发布物 | 镜像 `ghcr.io/wx4766/relayforge:0.2.0` + SPDX SBOM + cosign keyless 签名 + `check:release` 清单校验 |

完整记录与证据索引见 [docs/status.md](./docs/status.md)；发布说明见 [docs/releases/v0.2.0.md](./docs/releases/v0.2.0.md)。

## 边界与口径

- **不宣称第三方审计**：安全复核由未参与实现的审查代理完成并签署，Critical/High 0，但不是外部审计机构。
- **不宣称异构 Agent 互操作已全面验证**：F2（两种真实 Runtime 跨 Runtime 交接）待真实凭据与出网授权。
- **不宣称 ACK 已可全面独立复用**：最小独立 Host 参考实现已验证；兼容矩阵/接入成本仅部分满足。
- **不宣称已在真实内网验证**：现场门槛 S1–S6 需由内网责任人执行并以 `preflight.json` 判定。
- **禁用 GitHub 模式不提供自动合并**：不发布 commit status、不自动合并，合并在受控沙箱仓库人工执行并留痕。
- **单维护者项目**：支持为 best-effort，见 [SUPPORT.md](./SUPPORT.md)；路线图见 [ROADMAP.md](./ROADMAP.md)。

## 仓库结构

```text
docs/          设计、ADR、开发记录、试点与发布文档（索引见 docs/README.md）
packages/      ACK 通用内核包（core / api / sdk / adapters / runtime / server / engineering-sdk）
applications/  RelayForge Engineering Pack（backend / frontend / domain / integrations）
domain-packs/  Engineering Pack 与 IT Incident Pack 声明与迁移
examples/      最小独立 ACK Host、参考 Agent Connector CLI
deploy/        生产部署与可观测性（nginx / secrets / s3 / backup / observability）
tests/         unit / integration / contract / security / reliability / e2e / eval
scripts/       门禁、预检、备份恢复、基准、KPI 与冒烟脚本
```

## 文档入口

- 文档总索引：[docs/README.md](./docs/README.md)
- 状态与验证快照：[docs/status.md](./docs/status.md) ｜ 路线图：[ROADMAP.md](./ROADMAP.md) ｜ 版本支持：[SUPPORT.md](./SUPPORT.md)
- 产品与架构：[产品总览与路线图](./docs/vision/01-relayforge-product-overview-and-roadmap.md) ｜ [ACK 内核架构](./docs/architecture/02-ack-kernel-architecture.md) ｜ [技术架构](./docs/architecture/04-relayforge-technical-architecture.md)
- 内网试点：[试点指导文档](./docs/development/intranet-pilot-guide.md) ｜ [启动标准](./docs/development/intranet-pilot-start-standard.md) ｜ [执行手册](./docs/development/pilot-execution-handbook.md)
- 部署与运维：[生产部署](./docs/development/production-deployment.md) ｜ [运维手册](./docs/development/ops-runbook.md) ｜ [备份与恢复演练](./docs/development/p1-5-production-compose-drill.md)
- 安全：[威胁模型 v0.1](./docs/development/threat-model-v0.1.md) ｜ [安全回归与复核报告](./docs/development/security-regression-report.md) ｜ [安全政策](./SECURITY.md)
- 扩展与兼容：[Capability Schema](./docs/development/capability-schema.md) ｜ [API/SDK 兼容策略](./docs/development/api-sdk-compatibility-policy.md) ｜ [Domain Pack 规范](./docs/architecture/05-ack-domain-pack-extension-spec.md)
- 度量与质量：[KPI 口径](./docs/development/kpi-metrics.md) ｜ [测试策略](./docs/development/testing-strategy.md) ｜ [规模基准](./docs/development/scale-benchmark.md)
- 发布记录：[v0.2.0](./docs/releases/v0.2.0.md) ｜ [v0.1.0](./docs/releases/v0.1.0.md) ｜ [CHANGELOG](./CHANGELOG.md)

## 参与贡献

请先阅读 [AGENTS.md](./AGENTS.md)、[CONTRIBUTING.md](./CONTRIBUTING.md)、[SECURITY.md](./SECURITY.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。适合首次贡献的任务见 [docs/development/good-first-issues.md](./docs/development/good-first-issues.md)。

## 许可证

[Apache-2.0](./LICENSE)
