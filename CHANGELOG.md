# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.2.0] - 2027-01-02

> 发布说明：`docs/releases/v0.2.0.md`；发布清单：`docs/releases/v0.2.0-manifest.json`；镜像 `ghcr.io/wx4766/relayforge:0.2.0`（SBOM + cosign keyless）。
> 自 v0.1.0 起的主要变更包括：ACK 可复用面（E1–E4 / ADR-0022）、Capability Schema 最小版与人类选择端点（F3）、API/SDK 导出面门禁（H1）、前端 a11y/权限态测试（H2）、依赖漏洞清零（H3）、F1 Runtime 选型、内网试点启动标准与执行包（#48/#49/#50）、安全复核按当前基线重签；升级说明见 `docs/releases/v0.2.0.md`。

### 内网试点启动标准与剩余任务收口（#48 / #49 / #50）（2027-01-02）

- **#48 告警首次增量漏报关闭**：`ALERT_COUNTER_PRIMES` 已覆盖全部 `increase()` 告警计数器/标签并预注册零值；`tests/unit/metrics-alert-priming.test.ts`（3 条）与 `deploy/observability/prometheus-alerts.test.yaml`（promtool 规则测试）通过；Pilot-D 复跑真实观测到 `RelayForgeGitHubRateLimited` 与 `RelayForgeVerificationFailures` 均在**首次真实增量**后 firing（不再需要第二次发生）
- **#49 故障恢复率 KPI 真实样本**：`scripts/pilot/run.mjs` 新增 `deliveryRetryFaultDrill(ctx)`——用 PostgreSQL `BEFORE INSERT` 触发器仅对 triage Agent 注入一次瞬时 `inbox_entries` 写入失败，投递先 `RETRY`（`attempt_count=1`），移除触发器后重试送达（`attempt_count=2`、`outbox=DONE`、无死信），`finally` 清理触发器/函数；Pilot-D 复跑 KPI `fault_recovery_rate=100% (1/1, basis=delivery)`（样本 1 条，报告 §8 声明仅证明口径与恢复路径）；`stack.mjs down()` 先停止存活的试点 Agent 再停其余进程（修复残留 Agent 轮询耗尽认证限流导致 429 的问题）
- **#50 内网试点启动标准与执行包**：新增 `docs/development/intranet-pilot-start-standard.md`（两层门槛：工程侧 IS-1–IS-7 全部达成；现场 S1–S6 / E1–E7 必须由内网责任人执行并由 `preflight.json` 判定，仓库侧保持 ⬜ 待填）、`docs/development/pilot-execution-handbook.md`（T-72h 资源与密文、T-48h 部署、T-24h 预检、P7-1 基线、P7-2 日常检查与故障演练、P7-3 收尾评估、终止/回滚与证据归档）、`docs/development/pilot/intranet-preflight-rehearsal.json`；同步 `pilot-preflight.md`、`pilot-readiness-checklist.md`、`phase7-pilot-plan.md`、`pilot-test-plan.md`
- **preflight intranet profile**：`scripts/pilot/preflight.mjs` 新增 `--profile standard|intranet`（默认 `standard`）与 `--tls-self-signed-ack` / `--github-disabled-ack`（`standard` 下传 ack 退出码 2）；`preflight-core.mjs` 的 E1 接受 `tlsPolicy`、E3 在 `intranet` + ack + 部署 `github=disabled` 时 PASS（部署非 disabled 则 FAIL）、E4 在内网模式下改判「受控沙箱仓库（与生产隔离、受控写入）」；`preflight.json` schema `1.0` → `1.1`（新增 `profile`、`tlsPolicy`、`intranet`）；`tests/unit/preflight.test.ts` 8 → **9 条**
- **独立安全复核重签**：`docs/development/security-regression-report.md` 按当前基线（`4ee2f40` + 本轮脚本/测试/文档变更）重签，覆盖 E2-A/E3/E4/F3 新增面与 T-13/T-14 复核结论，Critical/High 0；`threat-model-v0.1.md` T-13/T-14 状态更新；`ack-host-validation-report.md`、`ack-server-extraction-report.md`、`agent-runtime-selection.md` 口径同步
- **Pilot-D 复跑（窗口 `2027-01-02T11:42Z`）**：7 案件闭环（4 MERGED / 1 审批拒绝 / 2 NOT_A_DEFECT·DUPLICATE）、7/7 探针、审计 535 条 / 31 类动作 / 关键动作 8/8、备份恢复 44 表 / 13 迁移 / 1970 行一致、浏览器 15/15（0 console/page error）、Worker SIGKILL 4647ms、Agent 离线 7657ms / 恢复 9987ms、S3 中断 44ms、GitHub 429/503 502 fail-closed 后恢复、瞬时投递失败首次 `RETRY` → 重试送达；15 项 KPI：定性 100%（7/7）、溯源 100%（15/15）、确认率 71.43%（5/7）、交接 100%（7/7）、目标任务完成率 57.14%（4/7）、取消率 42.86%（3/7）、平均协作耗时 1.96 s、人工介入 41.38%（12/29）、投递 100%（340/340）、处理 100%（145/145）、广播 100%（1/1）、已批准修复合入 100%（4/4）、故障恢复率 100%（1/1）、审计覆盖 100%（128/128）、越权 0；`pilot-report-local.md`、`pilot-kpi.{json,md}`、`baseline-kpi.json` 更新，`kpi-metrics.md` 区分历史归档库与本次 schema 1.1 读数
- **验证**：`pnpm check` 全通过；`pnpm test:ci` **104 文件 / 481 条 / 0 failed / 0 skipped**（覆盖率 lines 93.52% / stmts 92.25% / funcs 97.99% / branches 83.90%）；`test:migration` 13 迁移 / 44 表 / 51 权限 / 5 角色 / 104 授权幂等；`test:arch` 10 rules / 246 源文件；`check:authz` 140 路由（9 public / 131 protected）、`check:api-docs` 140 operations、`check:api-surface` 6 包 276 导出、`check:secrets` 582 文件、`check:audit` 0 漏洞
- **口径**：工程侧 IS-1–IS-7 达成；现场 S1–S6 / E1–E7 必须由公司内网责任人在目标主机执行（`intranet-preflight-rehearsal.json` 是本地等价演练，不代表现场）；F2 仍阻塞于真实 Runtime 凭据与出网授权，§12.2 Gate 未通过，不宣称异构互操作；§12.1 的兼容矩阵/接入成本仍部分满足，不宣称 ACK 已全面独立可复用

### 工程补强与 Capability Schema 最小版（H1 / F3 / H2 / H3 / F1）（2027-01-02）

- **H1 API/SDK 公开导出面兼容门禁**：新增 `scripts/check-api-surface.mjs`（TypeScript Compiler API 解析 6 个公开包顶层导出与类型签名）、基线快照 `docs/releases/api-surface-v0.1.json`、兼容策略 `docs/development/api-sdk-compatibility-policy.md`；纳入 `pnpm check` 与 CI `quality` job；单测 4 条验证删除/签名变更/新增/包增删漂移检出
- **F3 Capability Schema 最小版（P1-03 / T-13）**：`packages/ack-core/src/capability.ts` 提供有界 JSON Schema 子集校验（深度 ≤6、属性 ≤32、≤8192 字节、白名单关键字拒绝 `$ref`/组合器）、声明规范化（只存白名单不推断、不授予权限）与确定性过滤 `selectAgentsForCapability`（六类排除码、按 `principalId` 稳定排序、版本兼容规则）；`AgentCapabilityDto` 扩展 `inputSchema`/`outputSchema`/`runtime`/`resourceConstraints`/`trustLevel`；新增人类专属端点 `POST /api/v1/projects/:projectId/agents/select` 与 `agent.capability.selected` 原因审计；OpenAPI/端点目录/授权清单同步至 140 路由；单测 7 条 + 真实库集成 3 条；规格见 `docs/development/capability-schema.md`
- **H2 前端测试补齐与 a11y/权限态修复**：新增 `frontend-a11y.test.tsx`（5 条）与 `approvals-permissions.test.tsx`（5 条），覆盖 axe-core 严重/关键违规扫描、表单标签关联、错误边界重试、登录、空态/加载态、管理员/项目成员/非成员/自申请职责分离、审批通过与拒绝交互；修复 4 处真实缺陷——`Field` 缺失 `htmlFor`/`id`/`required` 关联、`LoadingBlock` 无 `role="status"`、无项目成员身份时审批按钮未禁用、命令面板按钮 `aria-label` 与可见文字不匹配；`scripts/console-smoke.mjs` 增加 3 处真实浏览器 axe-core 断言与自审批禁用断言（19 张截图，0 console/page error）
- **H3 依赖与发布卫生**：`pnpm-workspace.yaml` 精确 overrides 修复 `minimatch` / `@isaacs/nonrecursive-glob-match` 3 个 moderate 漏洞，`pnpm check:audit` 现为 **0 漏洞**；`docs/development/doc-errata.md` #14/#15 与 `docs/releases/v0.1.0.md` 演进基线同步 tag 差异口径（不把 main 能力追认到 v0.1.0）
- **F1 真实异构 Runtime 选型**：新增 `docs/development/agent-runtime-selection.md`（推荐 OpenAI Agents SDK + LangGraph，凭据/网络/合规检查清单）；F2 待真实凭据与出网授权，不以参考 Connector 冒充真实 Runtime
- **验证**：`pnpm check` 全通过；`pnpm test:ci` **104 文件 / 480 条 / 0 failed / 0 skipped**（较 E3/E4 +5 文件 / +24 条；覆盖率 statements 92.19% / branches 83.83% / functions 97.89% / lines 93.46%）；`test:migration` 13 迁移 / 44 表 / 51 权限 / 5 角色 / 104 授权幂等；`test:arch` 10 rules / 246 源文件；`check:authz` 140 路由（9 public / 131 protected）、`check:api-docs` 140 operations、`check:api-surface` 6 包 276 导出、`check:secrets` 579 文件、`check:audit` 0 漏洞；`console-smoke` 浏览器黄金路径 + 3 处 axe-core 断言通过
- **口径**：T-13/T-14 工程证据已落地，但 `security-regression-report.md` 独立复核签署基线早于 F3/E3/E4；§12.1/§12.2 Gate 重签前不对外宣称 ACK 独立复用或异构 Agent 互操作

### ACK 最小独立 Host 与验证报告（E3/E4，ADR-0022）（2027-01-02）

- **E3 `examples/ack-host-minimal/` 最小独立 Host**：`AckServerModule.forRoot({ imports: [ItIncidentModule] })` 装配，仅依赖 ACK 公共包（`ack-core`/`ack-api`/`ack-sdk`/`ack-server`）与 `@relayforge/it-incident-pack`，不引用 Engineering Backend；含 HTTP 入口（`configureAckServerApp`、`ACK_SERVICE_NAME` 默认 `ack-host-minimal`）、通用 Worker 循环、`bootstrap:admin` CLI、`.env` 与 `_FILE` 密钥加载、示例 README
- **IT Incident Pack 包化**：`domain-packs/it-incident` 升级为 Nest-free workspace 包 `@relayforge/it-incident-pack`，导出元数据与幂等注册函数 `registerItIncidentPack()`（4 个版本化消息 Schema，`IT_INCIDENT_DOMAIN_PERMISSIONS = []` 不扩大权限）
- **通用引导迁入运行时**：`bootstrapInitialAdmin` 移至 `packages/ack-server/src/bootstrap/bootstrap-admin.ts`，Engineering Backend 保留兼容 re-export；`resolveHealthServiceName()` 支持 `ACK_SERVICE_NAME` / `OTEL_SERVICE_NAME` 覆盖，默认保持 `relayforge-engineering-backend`
- **R10 架构门禁**：`scripts/check-architecture.mjs` 9 → **10 条规则**，禁止 `examples/ack-host-minimal/**` 源码/测试/manifest 引用 `applications/**` 与 `@relayforge/engineering-*`；扫描根扩展至 `examples`、`domain-packs`
- **自动化 E2E 与单测**：`examples/ack-host-minimal/test/` Host E2E 4 条（健康身份与 Pack 注册摘要、Principal/Project/Agent + DIRECT/GROUP + exactly-once 投递、WorkItem/Artifact/Decision 权限与 409、IT Incident 端到端含审批门与 Schema 校验）+ 环境单测 3 条；测试隔离仅清空 ACK 核心表
- **E4 验证报告**：新增 `docs/development/ack-host-validation-report.md`（交付物、验证证据、覆盖矩阵、Host 仍提供能力、§12.1 Gate 评估与残余风险）；威胁模型 T-14 更新为“工程证据已落地”；文档同步 `v0.1-review-action-plan.md`、`v0.1-remaining-tasks-plan.md`、`ack-server-extraction-report.md`、`README.md`、`examples/README.md`
- **验证**：`pnpm check` 全通过；`pnpm test:ci` **99 文件 / 456 条 / 0 skipped**，覆盖率 lines **93.30%** / stmts 91.98% / funcs 97.94% / branches 83.34%（较 E2-A +2 文件 / +9 条 / +0.11pp）；`test:migration` 13 迁移 / 44 表 / 51 权限 / 5 角色 / 104 授权幂等；`test:arch` 10 rules / 242 源文件；`check:authz` 139 路由、`check:api-docs` 139 operations、`check:secrets` 567 文件；独立 Host 烟测（build → migrate → bootstrap → health/ready/dependencies/login）通过
- **口径**：§12.1 Gate 未全部满足（非实现方独立安全复核待重签、兼容矩阵/接入成本部分），**不对外宣称 ACK 独立可复用**

### v0.1 复审 Sprint 4：安全威胁模型 / 关键路径回归 / 独立复核签署（2027-01-02）

- **C1 威胁模型更新**：新增 `docs/development/threat-model-v0.1.md`，继承 T-01–T-10 与 Phase 4，补充 T-11 Pilot-D 修复面、T-12 Agent 生命周期、T-13 Capability（未实施设计约束）、T-14 ACK 独立 Host（未实施 Gate 约束）、T-15 多 Worker/SIGKILL/DB 短断、T-16 DLQ replay、T-17 Webhook 重放/乱序/allowlist；逐项给出受影响路径、不变量与正/负向用例
- **C2 安全关键路径回归补测**：新增 `tests/unit/github-allowlist.test.ts`（2 条，空 allowlist 默认拒绝、大小写/空白归一、非白名单与路径前缀注入拒绝）；`tests/integration/patches.integration.test.ts` 新增 Webhook 乱序负向用例，证明迟到的旧 `synchronize` 不会复活已失效授权、不产生 `MERGED`；其余路径（认证/刷新令牌、跨租户/ACL/human-only、工件不可变、合并授权快照、DLQ replay）由既有测试矩阵复核通过
- **C3 独立复核签署**：新增 `docs/development/security-regression-report.md`，非实现方视角逐项复核 T-01–T-17 与 10 类关键路径，Critical/High 零遗留；记录 4 项发现与处置、残余风险（T-17 严格排序、T-15 真实网络分区、镜像 libssl、E1–E7 外部条件）与再评估条件
- **验证**：`format:check` / `lint` / `typecheck` / `test:arch`（222 文件 7 规则）/ `check:secrets`（537 文件）/ `check:authz`（139 路由）/ `check:api-docs`（139 操作）/ `check:release` / `check:audit` 全部通过；`pnpm test:ci` **95 文件 / 441 条 / 0 skipped**，覆盖率 lines **93.12%** / stmts 91.77% / funcs 97.81% / branches 82.94%（较 Sprint 2 +1 文件 / +3 条）

### v0.1 复审 Sprint 2：多 Worker/Fencing / Agent 崩溃恢复 / 试点责任矩阵（2027-01-02）

- **B1/B5 多 Worker 压测与租约修复**：新增 `scripts/reliability/multi-worker-drill.mjs`（真实 API + 2/4/8 Worker 进程，混合消息/公告/Inbox 负载，精准注入 SIGKILL、SIGSTOP/CONT、`pg_terminate_backend` DB 短断）；实测抓到 `OUTBOX_DEFAULTS.leaseSeconds=60` 使 SIGKILL 后遗留 PROCESSING 租约悬挂 60.68s 的真实缺陷，修复为 15s 并支持 `WORKER_LEASE_SECONDS`（5–300，非法回落 15）；修复后 12/12 阶段 0 错误 / 0 DLQ / 0 重复 Inbox / 0 残留租约令牌，SIGKILL 恢复 1,545ms（2 Worker），最坏 DB 短断恢复 15,878ms；报告 `docs/development/reliability-closure-report.md`
- **B2 可靠性负向测试**：新增 `tests/reliability/multi-worker-fencing.reliability.test.ts`（4 条：并发 claim 独占、重投幂等、受众快照与成员变更一致性、DLQ replay 竞争），叠加既有 7 条共 11 条全通过
- **B3 Agent 生命周期协议（P1-04）**：新增 `docs/development/agent-lifecycle-protocol.md` 与纯函数 `agents/agent-lifecycle.ts`（READY/BUSY/OFFLINE/SUSPENDED 由持久化字段确定性推导）；`common/serializers.ts` 复用同一在线窗口判定；`tests/unit/agent-lifecycle.test.ts`（2）与 `tests/reliability/agent-lifecycle-contract.reliability.test.ts`（3）通过
- **B4 等待审批崩溃恢复（P0-03）**：新增 `scripts/reliability/agent-approval-crash-recovery.mjs` 与 `dev-agent-worker.mjs`，真实 SIGKILL 开发 Agent 进程并新 PID 重启；通过/拒绝/超时三路径各 16/16 检查通过（审批不丢失、不重复、不可自我批准、旧租约续约 409）
- **D1 真实试点就绪清单**：新增 `docs/development/pilot-readiness-checklist.md`，E1–E7 责任矩阵、验收标准、风险与「preflight 全绿前不启动」门禁
- **E1 ACK 抽取决策草案**：新增 `docs/decisions/ADR-0022-ack-server-extraction-scope.md`（Proposed，待批准），明确 `packages/ack-server` 白名单、单库单 Prisma 阶段一边界、Host 职责与分阶段门禁
- **验证**：`format:check` / `lint` / `typecheck` / `test:arch`（222 文件 7 规则）/ `check:secrets`（534 文件）/ `check:authz`（139 路由 = 9 公开 + 130 受保护）/ `check:api-docs`（139 操作）/ `check:release` 全部通过；`pnpm test:ci` **94 文件 / 438 条 / 0 skipped**，覆盖率 lines **93.08%** / stmts 91.73% / funcs 97.72% / branches 82.86%（较 Sprint 1 +4 文件 / +11 条）；`pnpm check:audit` 3 moderate / 0 high

### v0.1 复审 Sprint 1：可观测性 / KPI 口径 / 预检收尾 / 安全小项（2027-01-02）

- **G2 告警零值预注册**：`observability/metrics.ts` 新增 `ALERT_COUNTER_PRIMES`（7 个计数器、15 个固定系列）并在 instrument 首次创建时 `add(0, labels)`；`tests/unit/metrics-alert-priming.test.ts`（3）；新增 `deploy/observability/prometheus-alerts.test.yaml` 并用 `promtool test rules`（Prometheus v2.55.1）验证「单次未授权合并即 firing、持续、滑出 5m 窗口恢复、未预注册负对照」；真实 Collector→Prometheus 管道实测单次增量 `RelayForgeUnauthorizedMerge state=firing`
- **G1 可观测性闭环**：`deploy/observability/otel-collector.yaml` 新增 `logs` 管线（`otlphttp` 统一导出 traces+logs，metrics 仍仅 Prometheus exporter）；明确支持矩阵（metrics 仅走 Prometheus 抓取，不向 OTLP 后端转发）；新增 `tests/unit/otel-collector-config.test.ts`（3）与黑盒冒烟脚本 `scripts/observability-smoke.mjs`；真实 Collector 管道实测 `:8889` 暴露 `relayforge_*`、sink 收到 `traces=2 logs=2`、冒烟 4 passed / 0 failed；报告 `docs/development/observability-closure-report.md`
- **G3 KPI 口径修正（schema 1.1，15 项）**：`scripts/kpi-report.mjs` 平均协作耗时改秒/自适应显示（4.9 s 不再显示 0 h）；拆分 `defect_confirmation_rate`、`work_item_cancellation_rate`、`approved_fix_merge_rate`；消息成功率拆为 `message_delivery_success_rate` / `message_processing_success_rate`（仅 AGENT 收件人）/ `agent_handoff_success_rate`；报告增加单位列与样本置信声明；`tests/integration/kpi-report.integration.test.ts` 扩至 4 条（含秒级精度与结果拆分解读）；重写 `docs/development/kpi-metrics.md`，Pilot-D 复算见 `docs/development/pilot/pilot-kpi.md`
- **D2 预检工具收尾**：`scripts/pilot/preflight.mjs` + 纯函数 `scripts/pilot/preflight-core.mjs`（E1–E7，只读、TLS 严格校验、默认拒绝自签）；`tests/unit/preflight.test.ts`（8）；对本地自签 HTTPS 模拟环境 dry-run 7/7 PASS、`readyToStart=true`；文档 `docs/development/pilot-preflight.md`；不合并 WIP 的 deliveryRetry KPI 采样改造
- **C4 安全小项**：全局关闭 Express `x-powered-by`（`app.setup.ts` + 健康集成测试断言）；复核 3 个 moderate 漏洞全部位于 devDependency 链（`typescript-eslint` → `minimatch` / `@isaacs/nonrecursive-glob-match`），不进入生产运行时镜像，记录风险接受与升级路径；复核 Prisma libssl 告警来源（`node:22-bookworm-slim` 缺 `openssl` CLI 导致引擎检测回退提示）——`Dockerfile` 增加 `openssl` 方案因沙箱无法访问 deb.debian.org 构建失败已回退，记录为镜像侧后续项（功能经迁移/查询/备份恢复验证不受影响）
- **G4 文档同步**：`rf-014-opentelemetry.md`（支持矩阵、logs 管线、预注册、残余项）、`kpi-metrics.md`、`pilot-kpi.md`、`pilot-report-local.md`（口径与历史缺陷标注）、`phase7-pilot-plan.md` / `pilot-test-plan.md` / `testing-strategy.md` / `ops-runbook.md` / `docs/README.md` / `README.md` 与计划/追踪表状态更新
- **验证**：`format:check` / `lint` / `typecheck` / `test:arch`（221 文件 7 规则）/ `check:secrets`（522 文件）/ `check:authz`（139 路由 = 9 公开 + 130 受保护）/ `check:api-docs`（139 操作）/ `check:release` 全部通过；`pnpm test:ci` **90 文件 / 427 条 / 0 skipped**，覆盖率 lines **93.12%** / stmts 91.76% / funcs 97.8% / branches 82.83%（较基线 +3 文件 / +15 条）；`pnpm check:audit` 3 moderate / 0 high

### v0.1 架构复审落实（2027-01-02）

- 新增 `docs/development/v0.1-review-action-plan.md`：对《v0.1 深度复审报告》做事实校准（ACK 独立 Host 需先完成 ADR-0018 的 M9 通用运行时抽取；OTLP metrics/logs=0 的 Collector 管线根因；KPI `0 h` 与完成率混入治理终止；故障恢复率已具备 `no_data`），排定 A–H 工作流、阶段门槛、DoD 与 OLDPC→NAS 部署演练任务书
- 新增 `docs/development/audit-baseline-report.md`：在干净环境复测 `main@5eac0cc`——`pnpm check` 629s、`test:ci` **87 文件 / 412 条 / 0 skipped**（lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%）、13 迁移 / 51 权限幂等、3 moderate 0 high 审计、生产镜像 552 MB；沙箱 Docker 盘 9.8 GB 限制下 Compose 冒烟转 NAS 补证
- 新增 `docs/development/nas-deployment-smoke-report.md`：OLDPC WorkBuddy 在 fnOS NAS 隔离项目 `relayforge-smoke` 完成生产 Compose 部署验证（`main@ac23824f`，6 容器、四探针 200、TLS 1.2/1.3 + 安全头、MinIO 独立卷 + versioning Enabled；方案 A 为 S3 启用 TLS 后 `console-smoke` PASS：19 张截图、0 console/page error；备份恢复 44 表逐表 0 差异；`compose down` 保留 2 卷、既有 13 容器 / 6 卷零改动；`preflight.mjs` 按授权跳过待 D2）
- 部署文档补充“浏览器直传约束”：`S3_ENDPOINT` 必须为 HTTPS、对浏览器可达、桶 CORS 允许控制台 origin；自签证书环境 api/worker 用 `NODE_EXTRA_CA_CERTS`（禁止生产使用 `NODE_TLS_REJECT_UNAUTHORIZED=0`）
- 后续跟踪：`C4` 移除 `X-Powered-By: Express` 指纹头与 Prisma/libssl 告警复核；`D2` 收尾 `scripts/pilot/preflight.mjs`；`G1–G3` 可观测性支持矩阵与 KPI 口径修正；`B1–B4` 多 Worker 竞争与 Agent 崩溃恢复

### Phase 7 本地替代试点（Pilot-D）

- 新增 `scripts/pilot/` 本地替代试点工具链：`stack.mjs`（PostgreSQL 16 / adobe/s3mock / OTel Collector / Prometheus / nginx 生产 TLS 配置与自签证书）、`setup.mjs`（幂等创建组织/项目/人类/3 个异构 Agent/群组/频道/git 夹具/PR）、`agents/`（`python-stdlib` / `typescript-sdk` / `node-cli`）、`stubs.mjs`（GitHub REST/commit status/HMAC 签名 webhook/`__admin` 429/503 注入 + OTLP sink）、`run.mjs`（setup/baseline/probes/pilot/observability/consistency/report 七阶段）、`browser-check.py`（Playwright 15 视图与截图）
- 执行结果：7 个端到端案件全部闭环（4 合并含 1 返工 + 1 补证、1 审批拒绝、2 非缺陷/重复）；7/7 安全负向探针；Worker SIGKILL / Agent 离线 / S3 中断 / GitHub 429、503 / 告警演练全部按预期降级并恢复；11 项 KPI 对比基线（越权事件 0，人工介入 100%→41.38%）；审计 527 条 8/8 关键动作；备份恢复演练 44 表 / 13 迁移 / 1976 行一致 + 业务读写 + 工件 sha256；浏览器 15/15 视图 0 控制台错误
- 修复试点暴露的 2 个真实缺陷：(1) 3 条告警规则引用的 ObservableGauge 指标名缺少 `_ratio` 后缀（`deploy/observability/prometheus-alerts.yml`、`rf-014-opentelemetry.md`、`phase7-pilot-plan.md` 同步修正）；(2) `relayforge.inbox.pending` / `oldest_pending_age_seconds` 与 `/health/worker` 把人类收件箱计入 PENDING 导致永久 degraded/告警，且空闲 Worker 因指标懒注册不导出 gauge——限定 `recipient.kind = 'AGENT'` 并在 `ObservabilityService` 启动即注册全部指标，单测/集成测试固化过滤条件
- `scripts/backup-restore-drill.mjs` 新增可选 `DRILL_VERIFY_ARTIFACT_ID`（默认仍取最早 AVAILABLE 制品）
- 方案与证据：`docs/development/pilot-test-plan.md`、`docs/development/pilot/pilot-report-local.md`、`pilot-kpi.md/.json`、`baseline-kpi.json`、`inbox-metric-defect-evidence.json`、`docs/assets/pilot/*.png`

### Phase 7 试点就绪（P7-0）

- **OBS-02 收口**：新增 `relayforge.agent.online`、`relayforge.work_items{status}`、`relayforge.executions{status}` 三个 ObservableGauge 与 `relayforge.work_item.closures{outcome}`、`relayforge.execution.completions{outcome}` 两个 Counter；在 `work-items.service.ts`（终态转换）与 `executions.service.ts`（complete / fail / cancel / lease 过期）埋点；在线判定复用 API 的 `presence.online` 规则（`heartbeatIntervalSeconds × 2`）
- `deploy/observability/prometheus-alerts.yml` 告警规则 10 → 13：新增 Execution 失败率（30 分钟 > 20%）、无在线 Agent（15 分钟）、WorkItem 取消比例异常（24h > 50% 且至少 5 条）
- **价值度量**：`scripts/kpi-report.mjs` 新增 `--baseline <report.json>`，输出每项指标的 `baselineValue` / `baselineStatus` / `delta`，Markdown 增加「基线对比」表，stdout 增加 `Δ` 列；`no_data` 或缺失基线时为 `null`，文件不可读退出码 2
- **试点计划**：新增 `docs/development/phase7-pilot-plan.md`（范围、E1–E7 外部条件、10 步端到端场景、样本量下限、11 项 KPI 与运行时指标、成功/提前终止标准、风险与缓解、报告模板）
- 测试：`observability.integration.test.ts` 新增 OBS-02 用例（gauge 与数据库一致、计数增量、心跳过期后在线数回落），`kpi-report.integration.test.ts` 新增 `--baseline` 用例；全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**（+2 条）；覆盖率 lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%
- 文档同步：`rf-014-opentelemetry.md` 指标/告警清单、`kpi-metrics.md`、`deploy/observability/README.md`、`testing-strategy.md`、`security-hardening-implementation-record.md`、`milestone-tracker.md`（OBS-02 → ✅）、`README.md`、`docs/README.md`

### RF-020 开源 v0.1 发布门禁

- 新增机器可读发布清单 `docs/releases/v0.1.0-manifest.json`（`ack.release/v1`：版本、Apache-2.0、ACK Core/Runtime 0.1.0、2 个 Domain Pack、13 迁移分目录、镜像/SBOM/cosign 签名与 10 项门禁）
- 新增 `scripts/check-release.mjs` 与 `pnpm check:release`（纳入根 `check` 链与 CI `quality` job）：校验社区/法务文件、发布说明、release.yml OIDC/SBOM/sign/verify/Release 附件、CI 门禁及 Manifest 与磁盘契约/迁移数量一致性；`tests/unit/check-release.test.ts` 2 条（CLI + 4 类漂移负例）
- `.github/workflows/release.yml` 增加发布时 `cosign verify` 自检与 manifest 附件；`docs/releases/v0.1.0.md` 同步分目录迁移与 v0.1.0 之后 main 演进基线
- 全量 `pnpm test:ci`：**87 文件 / 410 条 / 0 skipped**（+1 / +2）；覆盖率 lines 93.07%（+0.06pp）/ stmts 91.71% / funcs 97.78% / branches 82.79%；`pnpm check:release` PASSED；记录见 `docs/development/rf-020-open-source-release-gate.md`

### RF-019 ACK Runtime 抽取与 Q-08 迁移分目录

- 新增 `@relayforge/ack-runtime`：通用 `SchemaRegistry`、策略/退避/租约纯函数、`DomainPackManifest` 校验、`DomainPackRegistry`（兼容性与契约冲突检测，ACK 通用契约可共享）、分目录迁移计划；新包 7 条单测，lines 98.48%
- 宿主真实消费：`MessageSchemaRegistry extends SchemaRegistry`、`PolicyService` 三个策略纯函数、`deliveryRetryDelaySeconds` 委托 `computeBackoffSeconds`
- 新增 `domain-packs/relayforge-engineering/domain-pack.yaml`（10 消息契约 / 4 Artifact 类型 / 2 决策类型 / 5 领域表），与 RF-018 的 `it-incident` 包共同由 Registry 注册
- 关闭 **Q-08**：3 条领域迁移（`m6_defect_case_domain`、`m7_patch_verification_merge`、`p1_runner_attestation`）物理迁入 `domain-packs/relayforge-engineering/migrations/`，核心目录保留 10 条；`scripts/migrate-all.mjs` 双向边界校验 + 全局时间序执行原生 `prisma migrate deploy`，CI、备份演练与生产镜像入口统一切换，并兼容工作区/生产镜像目录布局
- 全量 `pnpm test:ci`：**86 文件 / 408 条 / 0 skipped**（+2 / +10）；覆盖率 lines 93.01%（+0.09pp）/ stmts 91.65% / funcs 97.69% / branches 82.71%；`pnpm test:migration` 13 迁移 / 44 表 / 51 权限 + 幂等通过；记录见 `docs/development/rf-019-ack-runtime-extraction.md`

### RF-018 IT Incident Pack（Phase 5）

- 新增 `domain-packs/it-incident/`（`domain-pack.yaml`、`schemas/messages.ts`、`README.md`）：以 `ack.domain/v1` Manifest 声明 4 个版本化消息 Schema、2 个通用 Workflow、1 个通用 Decision Type、3 个 Artifact 类型；`migrations.namespace: none`，零 ACK/后端代码修改、零新增表
- 新增 `tests/eval/it-incident-pack.eval.test.ts` 5 条真实事故场景（SEV1 检测分诊与闭合 Schema 校验、诊断证据不可变、缓解执行租约 fencing、独立人类审批门、跨团队隔离与 DLQ 恢复）与 `tests/unit/it-incident-pack.test.ts` 3 条契约/边界校验
- 全量 `pnpm test:ci`：**84 文件 / 398 条 / 0 skipped**（+2 文件 / +8 条）；覆盖率维持 lines 92.92% / stmts 91.53% / funcs 97.73% / branches 82.33%；记录见 `docs/development/rf-018-incident-pack.md`

### P1-5 真实生产 Compose 部署演练

- **演练结论**：自建生产镜像 `relayforge:prod-drill`（552 MB）起真实生产栈（postgres + 一次性 migrate 13 条 + api + worker + TLS nginx + Docker secrets），完成 TLS 1.2/1.3 握手与 TLS 1.1 拒绝、HTTP→HTTPS 301、HSTS/安全头、`/health/{ready,dependencies,worker}`、控制台静态页；经 TLS 执行 `demo-seed` 与浏览器黄金路径（20 张截图、0 控制台错误）；DLQ 列表端点 200；对生产库 `backup-restore-drill` **DRILL PASSED**（44 表 / 13 迁移 / 261 行，dump 173,615 字节 / sha256 `1488c39c…6278` / tocEntries 388，恢复后逐表一致、迁移幂等、WorkItem 读写、`demo-checkout-error.log` 工件下载摘要匹配）；真实 dump 异地归档 `verified=1`。记录见 `docs/development/p1-5-production-compose-drill.md`
- **修复演练发现的部署缺陷**：
  - **F1 密文属主/权限**：Compose `file:` secrets 按宿主权限绑定，镜像以非 root `node`（uid 1000）运行，原文档 `chmod 600`（root:root）导致 `api`/`worker`/`migrate` 启动 `EACCES`；`deploy/secrets/README.md`、`production-deployment.md`、`deploy/README.md` 改为 `chown 1000:1000` + `chmod 440` 并说明原因
  - **F2 Worker 健康检查**：`worker` 继承镜像级 API `HEALTHCHECK`（探测 3000 端口）导致永远 `unhealthy`；`docker-compose.prod.yml` 为 `worker` 设置 `healthcheck: disable: true`（Worker 健康由 API `/api/v1/health/worker` 与告警覆盖）
  - **F3 冒烟工具**：`scripts/console-smoke.mjs` 支持 `SMOKE_IGNORE_HTTPS=1` 与 `SMOKE_CHROMIUM_ARGS`（opt-in，用于 TLS/沙箱演练，默认行为不变）
  - **F4 密钥扫描**：`scripts/check-secrets.mjs` 对无 `g` 标志的 `private-key` 规则在 `while (exec)` 中死循环直至 OOM（本地存在 `deploy/certs/privkey.pem` 即触发）；改为统一提升全局正则、忽略 gitignored 运行时目录，并新增 `tests/unit/check-secrets.test.ts` 4 条

### P1 运维闭环与规模/评测基线（P1-1 – P1-4）

- **P1-4 运维闭环**：
  - **DLQ 列表/重放 API**：新增 `GET /api/v1/projects/{projectId}/ops/dead-letters`（counts + outbox/delivery 死信明细，`limit` 1..200 默认 50）与 `POST .../ops/dead-letters/replay`（`Idempotency-Key` 幂等、同键异体 409、`status='DEAD_LETTER'` 更新围栏防并发双重置、逐条 `ops.dlq.replayed` 审计、跨项目 IDOR-safe `NOT_FOUND` 与非死信 `NOT_DEAD_LETTER` 进入 `skipped`）；新权限 `ack.ops.manage`（仅授 `PROJECT_ADMIN`、加入 `HUMAN_ONLY_PERMISSIONS`，Agent 调用 403 `HUMAN_REQUIRED`）；迁移 `20261231120000_p1_ops_dlq_replay`（累计 13 迁移 / 51 权限 / 5 角色 / 104 映射）；OpenAPI 139 操作 / 授权清单 139 路由（9 公开 + 130 受保护，119 跨租户）；集成测试 5 条
  - **定时备份 + 异地归档**：`deploy/backup/backup-scheduled.sh`（`BACKUP_ENV_FILE` 导出、非阻塞 `flock` 防重入、调用备份后异地归档、可选 `BACKUP_POST_HOOK`）、`deploy/backup/offsite-archive.sh`（`s3://` / `user@host:/path` / 本地路径，上传后回读校验 SHA-256，侧车缺失/不匹配 fail-closed，`OFFSITE_S3_SSE` 默认 AES256 可显式关闭）、`deploy/backup/relayforge-backup.cron`；脚本测试 3 条
  - **真实 Collector 接入**：`deploy/observability/docker-compose.observability.yml`（`otel-collector` :8889 + `prometheus` :9090 叠加生产栈）、`prometheus.yml`、`deploy/observability/README.md`（启动/验证/排障）
  - **运维文档**：新增 `docs/development/ops-runbook.md`（告警→诊断→处置、DLQ 重放、定时备份、Collector、KPI `--fail-on-violations` 巡检）；同步 `deploy/backup/README.md`、`deploy/README.md`、`production-deployment.md`、`permission-catalog.md`（补齐 M7 与 `ack.ops.manage`、51 权限 / 104 映射）、`testing-strategy.md`、`milestone-tracker.md`
- **P1-3 KPI 指标报告**：`scripts/kpi-report.mjs`（11 项只读 SQL KPI，`--project`/`--organization`/`--since`/`--until`/`--fail-on-violations`，JSON 含实际 SQL、`no_data` 语义）；`docs/development/kpi-metrics.md` 口径与局限；真实基线归档 `docs/development/kpi-baseline/20261231-{e2e-golden-path,scale-benchmark-100-agents}.{json,md}`；集成测试 2 条
- **P1-2 Agent Eval 九套（M8-04）**：`tests/eval/` 九套 pack 共 9 文件 / 18 条，对真实 Nest 应用 + PostgreSQL + Dispatcher 运行并纳入 `pnpm test:ci`；`tests/eval/README.md` 与 `testing-strategy.md` §M8 基线
- **P1-1 规模基准（M8-03）**：`scripts/scale-benchmark.mjs` 100 Agents 实测（17/17 正确性检查、12,200 投递 0 死信、排空 ~137 deliveries/s）；`docs/development/scale-benchmark.md` 与结果归档

## [0.1.0] - 2026-12-31

### Release engineering — v0.1.0（端到端 CI、RF-017 尾项、可信 Runner、发布物）

- **端到端联调纳入 CI**：`.github/workflows/ci.yml` 新增 `e2e` job（postgres + s3mock 服务容器 → migrate → build → API → seed → worker + demo agent → 无头 Chromium 运行 `scripts/console-integration.mjs` 78 条断言），并上传截图与日志作为证据；新增 `image` job 在每个 PR 上校验生产运行时镜像可构建
- **RF-017 独立审查 5 条非阻断建议全部关闭**：
  - #1 合并审批领域策略（`patches.module.ts`）改为在决策行 `FOR UPDATE` 事务内评估，并锁补丁行；`completeVerificationRun` 同步加锁，消除审批与验证完成的 TOCTOU；过期/失效路径由 `DecisionPolicyStaleError` 在事务回滚后置 `EXPIRED` 并审计（行为与既有测试一致），新增行锁回归测试
  - #2 `finalizeArtifact` 补偿删除前复核数据库状态（`AVAILABLE` 且 `storageVersionId` 匹配则跳过；读不到状态时宁留孤儿不删活对象），新增「提交成功但连接报错」回归测试
  - #3 `deploy/backup/restore-postgres.sh` 校验侧车缺失默认 fail-closed，仅 `--allow-missing-checksum` 显式放行；新增 5 条脚本测试
  - #4 合并门禁发布 success 直接使用本轮实时读取并校验的 `pr.headSha` 与白名单仓库（`patch.repository`），不再依赖多处相等推导
  - #5 `deploy/s3/lifecycle-policy.json` 的非当前版本保留/回收语义写入 `production-deployment.md` §4
- **可信 Runner（P0-2）**：新增 `scripts/trusted-runner.mjs`（`keygen` / `sign` / `run`：运行测试 → Schema 1.1 报告 → 上传不可变工件 → Ed25519 签名 → 提交验证）；`docker-compose.prod.yml` 默认 `VERIFICATION_REQUIRE_ATTESTATION=true` 并透传 `VERIFICATION_TRUSTED_RUNNERS`；新增 `tests/unit/trusted-runner.test.ts` 与 `docs/development/trusted-runner.md`
- **GitHub 集成定位（P0-4）**：新增 ADR-0021，明确 v0.1 为单租户自托管 fine-grained PAT + 仓库白名单 + 轮换流程，GitHub App 留待 v0.2；补充生产部署文档 token 轮换与安全基线
- **发布物（P0-5）**：新增 `.github/workflows/release.yml`（tag `v*` → 推送 `ghcr.io/wx4766/relayforge` 镜像 → syft SPDX SBOM → cosign keyless 签名 → GitHub Release）；新增 `docs/releases/v0.1.0.md`
- **发布结果**：tag `v0.1.0` → `2c6d236`；Release 工作流 run `52990331753` 通过（2m51s）；镜像 `ghcr.io/wx4766/relayforge:0.1.0` digest `sha256:ccd2774ed270813a91164f99b94c903e267c4765ca75c911791cfe9dc8d2b9da`；SBOM `relayforge-v0.1.0-sbom.spdx.json`（SPDX-2.3，547 包 / 4382 关系）；`cosign verify` 本地实测通过；GitHub Release：<https://github.com/wx4766/relayforge/releases/tag/v0.1.0>

### Console — industry-grade frontend rebuild

- **设计系统与双主题**：重建 `src/styles/`（`tokens.css` / `base.css` / `components.css` / `layout.css`），统一色彩层级、间距、排版、阴影与动效 tokens；支持亮/暗主题切换并持久化；引入 `AppShell`（可折叠侧栏、面包屑、顶栏、移动端抽屉）、`PageHeader`、`ErrorBoundary`、`CommandPalette`（`⌘/Ctrl+K` 跳转页面/缺陷/审批）
- **组件库与数据层**：新增 `components/ui/{Primitives,Forms,Overlays}.tsx`（Button/Badge/Card/KpiCard/Meter/Modal/Drawer/Toast/Skeleton/EmptyState/StatusDot 等）；`lib/query.ts` 提供 stale-while-revalidate 缓存、可见性感知轮询、AbortController 清理与统一变更执行器；`lib/api.ts` 增加可取消请求、401 会话刷新与治理 API；`lib/directory.ts` 将主体 ID 解析为可读名称（Demo Admin / Demo Triage Agent）
- **核心业务页彻底重构**：`OverviewPage`、`DefectsPage`、`DefectDetailPage`（状态机进度、定性、Evidence 时间线、上传/挂载、协作消息与证据请求、审计流）、`ApprovalsPage`（审批中心与合并授权同步，创建后自动选中新请求）、`ArtifactsPage`、`PatchPanel`，完整保留并增强既有业务闭环
- **补齐设计文档 §16 治理页面**：`WorkItemsPage`、`ConversationsPage`、`AnnouncementsPage`、`AgentsPage`、`AccessPage`（成员/角色/Team/ACL）、`AuditPage`（筛选/检索/详情抽屉/导出）、`HealthPage`（分层探针）、`SetupPage`（组织与项目）；全部对接真实 API
- **视觉自验与修复**：`scripts/console-smoke.mjs` 在真实 Chromium 中走通全链路并输出 **19 张截图、0 控制台错误**；基于截图修复移动端表格列溢出与长标题截断、审计动作英文残留、健康页 uptime 显示、通知与页面提示重复断言、审批创建后详情未自动切换等问题
- **测试**：新增 `lib/directory.test.ts`（3 条）并扩充 `format.test.ts`（审计动作中文映射），前端单测 5 文件 / 15 条；全量 **67 文件 / 350 条 / 0 skipped**，覆盖率 lines 92.92% / statements 91.51% / functions 97.60% / branches 82.13%；`format:check`、`lint`、`typecheck`、`build`、`test:arch`（211 文件 / 7 规则）、`check:secrets`（424 文件）、`check:authz`（137 路由）、`check:api-docs`（137 操作）全部通过

### Phase 4 — production readiness (RF-015 / RF-016 / RF-017 + deployment package)

- **健康探针与运维接口**：新增 `/health/live`、`/health/ready`（数据库 + 迁移状态，失败 503 摘流量）、`/health/dependencies`（database/objectStorage/github 分开报告，含 bucket versioning；非关键失败降级 200）、`/health/worker`（outbox/delivery 积压、DLQ、inbox 年龄、租约健康、阈值可配），保留 `/health`；OpenAPI 与授权清单同步至 **137 操作 / 102 path / 113 Schema**，**137 路由 = 9 公开 + 128 受保护（117 跨租户）**
- **工件上传恢复与生命周期**：新增 `POST /projects/{projectId}/artifacts/{artifactId}/upload-url`（仅上传者或管理员刷新 staging 预签名 URL，正式对象永不签发客户端写 URL）；Worker 清扫过期 `PENDING_UPLOAD`（`ARTIFACT_PENDING_UPLOAD_TTL_SECONDS`）：元数据 `DELETED` + best-effort 删除 staging + 审计 `artifact.upload_expired`；迁移 `20261230120000_phase4_health_indexes`（累计 12 迁移 / 50 权限 / 5 角色 / 103 映射）
- **受控密文注入与日志**：`loadFileSecrets()` 按允许名单解析 `<NAME>_FILE`（显式 env 优先、不可读失败、空文件跳过、值不落日志）；结构化单行 JSON 日志服务 + 可选 OTel Logs `/v1/logs` 导出（`OTEL_LOGS_ENABLED`）
- **RF-015 真实 S3 + 公网 Webhook**：`scripts/s3-real-smoke.mjs` 对启用 Versioning 的 S3 兼容网关验证 staging PUT / CopyObject versionId / 不可变对象防重放 / 预签名 GET；真实 GitHub dogfood PR #2 全链路（缺陷 `CONFIRMED` → 补丁 → 独立验证 → 合并授权 → `relayforge/merge-authorization=success` → merge `d3283aa` → 公网 Webhook → `MERGED` + 完整审计），详见 `docs/development/dogfood-notes.md` Round 3
- **RF-016 备份恢复与故障注入**：`deploy/backup/{backup,restore}-postgres.sh`（custom dump + SHA-256 + `pg_restore --list` 校验 + 保留策略；校验和 + 单事务恢复）；`scripts/backup-restore-drill.mjs` 端到端演练（真实 dogfood 库 44 表 / 12 迁移 / 264 行一致，恢复后业务读写 + 真实 S3 工件下载校验通过）；新增 `tests/reliability/` 覆盖 S3/GitHub/DB 故障、崩溃租约回收、SIGKILL 恢复，并纳入 `vitest.config.ts` 与 `pnpm test:ci`
- **生产部署包**：多阶段 `Dockerfile`（非 root、生产依赖 + Prisma CLI、HEALTHCHECK 调 `/health/ready`）、`docker-compose.prod.yml`（postgres + migrate 一次性任务 + api + worker + nginx + Docker secrets）、`deploy/nginx/relayforge.conf`（TLS 1.2/1.3、安全头、4 MiB 请求体、Webhook 原文透传）、`deploy/s3/lifecycle-policy.json`、`deploy/secrets/README.md`、`deploy/README.md`、`docs/development/production-deployment.md`
- **RF-017 独立审查**：`docs/development/rf-017-review-pack.md` 完成非实现方复核并签署 §5（2026-12-31，审查提交 `631c045`）：15/15 结论「通过」，无 Critical/High，附 5 条非阻断改进建议（审批策略事务内评估、Finalize 补偿前复核、restore 侧车缺失 fail-closed、sync 使用实时 PR 值、S3 历史版本保留策略）；复核重跑 `test:ci` 66 文件 / 346 条 / 0 skipped + 迁移门禁 + 全部静态门禁通过
- **测试**：全量 **66 文件 / 346 条 / 0 skipped**（+9 文件 / +27 条；`tests/reliability/` 7 条纳入 `test:ci`）；覆盖率 lines 92.99% / statements 91.57% / functions 97.70% / branches 82.21%；`pnpm test:migration` 独立空库 PASSED（12 迁移）

### Observability — RF-014 OpenTelemetry traces & metrics

- **OTel 最小闭环**：新增 `observability/`（`traceparent` 严格解析、自建 ALS span 链接的 `withSpan`/`startSpan`、指标仪器、NodeSDK 启动/关闭）；`OTEL_ENABLED=true` 时启用 OTLP/HTTP traces+metrics，支持 `OTEL_METRICS_PROMETHEUS_PORT` 额外暴露 Prometheus `/metrics`；`ObservabilityService` 在应用关闭时 flush，Worker 退出同样 flush；默认关闭、API no-op 与旧行为一致
- **Span 覆盖**：HTTP SERVER span（`traceparent` 接收/`x-trace-id` 兼容/32-hex 采纳/响应头回显/路由模板/状态码）；`message.dispatch` 与 `delivery.attempt`（Outbox 载荷持久化 `traceparent`，Worker 恢复父上下文）；`work_item.create/update`、`execution.start/renew/complete/fail/cancel`、`lease.expire`、`artifact.finalize`、`verification.start/complete`、`decision.create/resolve`、`merge.authorization.create/sync`、`github.api {operation}`、`github.webhook`
- **关联**：审计 metadata 自动 `traceId`，legacy `x-trace-id` 与 OTel trace 不同时追加 `otelTraceId`；Worker 审计获得 API 的 `traceId`；5xx 异常记入当前 span；`EngineeringClient`/`AckConnector`/参考 CLI 发送 `x-trace-id`+`traceparent`（SDK 暴露 `lastTraceId` 与 `EngineeringApiError.traceId`，CLI stderr 输出 `{"traceId"}`）
- **指标（22 个 OTel 仪器）**：HTTP 请求/时延、outbox events/backlog、delivery attempts/retries/dead_letters、execution lease_expirations/stale_completions、artifact finalize/耗时、verification runs/耗时、decision resolutions/审批延迟、github requests/rate_limited、merge unauthorized、policy denies；DB gauge：outbox backlog、inbox pending、inbox oldest age、agent heartbeat age；仅低基数标签（无 ID/载荷）
- **采集与告警**：`deploy/observability/otel-collector.yaml`、`deploy/observability/prometheus-alerts.yml`（积压、卡住、DLQ、未授权合并、inbox 年龄、心跳、Artifact 失败、验证失败、越权拒绝尖峰、GitHub 限流）；`.env.example` 补充 OTEL 变量
- **测试**：全量 **57 文件 / 319 条 / 0 skipped**（+3 文件 / +16 条）；覆盖率 lines 92.34% / statements 90.97% / functions 97.58% / branches 81.68%；新增 `observability` 单测 7、真实 SDK 启动+OTLP 桩+Prometheus 抓取 1、集成 6，SDK/Connector 各 +1；`test-db.ts` 补充清理 `github_webhook_deliveries` 修复测试隔离；无 schema 变更（11 迁移 / 42 表不变）

### Security hardening Round 2 — RF-008 closeout, Engineering SDK, SQLite outbox, runner attestation

- **RF-008 收尾**：`Session participant add/remove`、`Session close`、`Workflow signalEvent/cancel` 支持 `Idempotency-Key` 重放（状态校验移入幂等 handler；重放不重复审计）；OpenAPI 13 个写操作补 `x-ack-idempotency: idempotency-key` 与 `IdempotencyKey` 参数
- **RF-011 Engineering SDK**：新增独立包 `@relayforge/engineering-sdk`（`EngineeringClient`：patch/verification/merge/uploadArtifact + `createTestReport` + `EngineeringApiError`）；与 `@relayforge/ack-sdk` 分包，保持 R3 领域无关
- **RF-012 SQLite Connector Outbox**：`@relayforge/ack-sdk` 新增 `SqliteOutboundQueue`（`node:sqlite`，WAL/唯一幂等键/FIFO）与 `AckConnector` 的 `outbox`/`outboxPath` 选项；离线消息跨重启保留并以原幂等键重放
- **RF-013 Trusted Runner Attestation**：`runner-attestation@1.0` 闭合 Schema + 新鲜度校验；`VerificationRun` 新增 `attestation/attestation_issuer/attestation_verified_at`（迁移 `20261229110000_p1_runner_attestation`）；Ed25519 验签（`VERIFICATION_TRUSTED_RUNNERS`）与 `VERIFICATION_REQUIRE_ATTESTATION` 强制策略；合并与 Webhook 授权同样要求已验证证明；新增审计 `verification.attestation_rejected`；视图返回证明摘要；CLI 支持 `--attestation`
- **Tests**：全量 **54 文件 / 303 条 / 0 skipped**（待最终覆盖率回写）；新增 `engineering-sdk` 6 条、`outbox` 4 条、attestation 领域 2 条 + 集成 1 条、Session/Workflow 幂等 1 条

### Security hardening Round 1 — architect review P0/P1 (RF-001–RF-011)

- **RF-001 证据不可变**：Artifact 上传只签发一次性 staging key；Finalize 校验后服务端 copy 至正式 key（正式 key 无客户端写 URL），记录 `storage_version_id`；并发 Finalize 行锁、copy 失败补偿/可重试、staging 清理容错；删除与清理同时覆盖正式/staging 对象
- **RF-002/RF-005 GitHub 快照绑定与 fail-closed**：PR 读取校验 `number/state/head/base`；Base Branch 变化不追认旧审批、不修改 `targetBranch`、审计 `patch.base_branch_changed` 并失效旧授权；GitHub 读取失败 502 + `merge.sync_blocked`，绝不发布 success
- **RF-003 未授权合并**：`PatchProposalStatus` 新增 `MERGED_UNAUTHORIZED`；仅在新鲜 APPROVED 决策且快照/证据完全匹配时记 `MERGED`，否则记 `MERGED_UNAUTHORIZED` + `EXTERNAL_MERGE_DETECTED`/`patch.merged_unauthorized` 审计；多候选冲突与乱序回放测试
- **RF-004 测试报告语义**：报告 Schema `1.1` 绑定 `verificationRunId`/`suite`；PASSED 需 `passed ≥ 1`、`failed = 0`、skipped 比例 ≤ `VERIFICATION_MAX_SKIPPED_RATIO`（默认 0）
- **RF-006 租约令牌围栏**：`outbox_events`/`deliveries` 增加 `lease_token`，每次 Claim 随机生成，完成/失败条件匹配 status + token + 未过期；`locked_by` 仅观测
- **RF-007 合并审批策略**：人类 + `ack.decision.decide` + `relayforge.engineering.merge.approve` + 非请求人 + 非 Patch 作者 + 快照仍新鲜；领域策略经 `DecisionPolicyRegistry` 注册（保持 R7 边界）；新增拒绝码 `PATCH_AUTHOR_APPROVAL_FORBIDDEN`
- **RF-008 幂等补齐**：Decision approve/reject、WorkItem PATCH、Execution renew/complete/fail/cancel、Artifact download-url 支持 `Idempotency-Key`（同 key 重放返回原响应，异体 409）
- **RF-009 Inbox SQL 游标分页**：项目/会话/频道 ACL 下推 PostgreSQL，`(created_at,id)` 稳定游标、`nextCursor/hasMore`，保留 deprecated `offset`
- **RF-010 分布式限流**：新增 `rate_limit_buckets` 原子计数器；登录（账号+IP）、Agent 认证（凭证+IP）、公告（actor+channel）；`TRUST_PROXY` 默认关闭；Worker 清理过期桶
- **RF-011 Engineering CLI**：新增 `patch create/get`、`verification start/submit`、`merge request/sync`、`work start/renew/complete/fail`
- **迁移**：新增 `20261229090000_p0_evidence_immutability`、`20261229100000_p1_lease_tokens_and_rate_limit`（累计 10 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射）
- **Tests**：全量 **52 文件 / 289 条 / 0 skipped**；覆盖率 lines 91.67% / statements 90.19% / functions 97.24% / branches 80.68%；`test:migration` 干净库通过；详见 `docs/development/security-hardening-baseline.md` 与 `security-hardening-implementation-record.md`

### Added — P2.5 usability/trace patch + M7 Patch/Verification/Merge Authorization

- **控制台 P2.5**：新增 `#/setup`「组织与成员」页（新建项目、创建人类成员、加入项目并赋角色、成员列表），解决自审批死路所需的第二个真实人类；DefectCase 详情与审批中心每 5 秒静默轮询；审计时间线改为结构化键值；`description` 可清空（显式 `null`，同步关联 WorkItem）；审批列表显示发起人/缺陷或补丁摘要
- **OBS-01a**：`x-trace-id`/`x-request-id` 中间件与 `AsyncLocalStorage` 上下文；审计 metadata 自动补 `traceId`（仅对象 metadata）；Outbox `message.dispatch` 载荷携带 Enqueue 时 `traceId` 并由 Delivery 解析
- **M7 领域层**：`patch_proposals` / `verification_runs` / `github_webhook_deliveries` 迁移（累计 41 表 / 50 权限 / 5 角色 / 103 映射 / 8 迁移）；`ENGINEERING_PATCH_PERMISSIONS`（7 项，D-07 获批）、4 个 `relayforge.engineering.patch.*@1.0` 消息 Schema、`validateTestReport` 闭合报告 Schema 校验、`MergeSnapshot` 确定性哈希
- **M7 后端**：PatchProposal（仅 CONFIRMED DefectCase、可读 patch Artifact、`Idempotency-Key`、替代链/旧授权过期）；独立 VerificationRun（作者禁止自验、验证者本人提交、headSha 绑定、PASSED/FAILED 强制服务端解析校验 JSON 测试报告、失败回流后最新非 PASSED 阻止合并）；Merge Authorization（快照绑定 Decision、自批禁止、过期/快照变化自动失效）；GitHub 集成（仓库白名单、PR head/base 校验、`relayforge/merge-authorization` commit status、HMAC Webhook 验签 + delivery 去重、PR synchronize/merged/closed 事件）
- **M7 API/契约**：新增 7 个受保护操作 + 1 个公开 Webhook（累计 132 操作 / 97 path / 107 Schema；授权清单 127 受保护 / 116 跨租户）；控制台 DefectCase 详情新增补丁提案、验证报告上传、合并授权申请与 GitHub 门禁同步面板
- **Tests**：`patch.test.ts` 14 条、`patches.integration.test.ts` 6 条（含 GitHub HTTP 桩与签名 Webhook）、`p25-observability.integration.test.ts` 2 条、对象存储有界读取边界测试；全量 `pnpm test:ci` 通过（详见 `docs/development/p25-m7-implementation-record.md`）
- **Dogfood**：真实 GitHub 沙箱 `wx4766/relayforge-dogfood` PR #1 走通「审批前 merge 被分支保护拦截（HTTP 405）→ 人类批准 → commit status success → GitHub merge（`7060ba9b`）→ 签名 webhook → 补丁 MERGED」（见 `docs/development/dogfood-notes.md` Round 2）

### Added — Phase 2 minimal console & demo (D-03)

- **Console**（React 19 + Vite 7，`applications/relayforge-engineering/frontend`，~2.1k 行）：hash 路由 + `sessionStorage` 会话 + 单飞刷新令牌；登录页；项目工作台（统计、状态筛选、新建疑似缺陷、Agent 在线状态、待决审批）；DefectCase 详情（状态流转、编辑、证据集 + 浏览器预签名直传/挂载/下载、协作消息 + `evidence.request` 发送、定性表单含根因与证据勾选、审计时间线）；人工审批中心（待决/全部、通过/拒绝、发起合并授权、发起人自审禁用提示）
- **Backend additive**：审计事件支持 `resourceType`/`resourceId` 过滤（OpenAPI 参数 + 集成测试，仍为 124 操作）；`FRONTEND_DIST_DIR` 可选同源托管控制台构建产物（`main.ts`）
- **One-command demo**：`pnpm demo:up`（compose Postgres + s3mock → 迁移 → 构建 → 后端 → seed → worker + demo Agent）；`pnpm demo:seed`（走真实 HTTP，幂等；待决合并授权由 Agent 发起）；`pnpm demo:agent`；`pnpm demo:down`；Connector CLI 新增 `upload <projectId> <file>` 与 `serve`（收到 `evidence.request` 自动上传合成日志并回复 `evidence.submitted` + `artifactRefs`）
- **Verification**：`scripts/console-smoke.mjs` 用真实 Chromium 走通登录→工作台→新建缺陷→证据请求→Agent 自动回复→挂载→浏览器直传（含 CORS 预检）→定性（根因+证据）→审批→工作台确认；0 控制台错误，12 张截图（关键 3 张入 `docs/assets/console/`）
- **Tests**：前端纯逻辑单测 4 文件 / 11 条（format / transitions / router / sha256）；全量 **44 文件 / 238 条 / 0 skipped**，覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.52%；`pnpm check` 无 DB 110 passed / 128 skipped
- **Docs**：`docs/development/console-demo-plan.md`（WBS/设计/验收/结果）、`docs/development/dogfood-notes.md`（首轮 9 条真实摩擦点，M7 输入）、README 一键演示与截图、testing-strategy Phase 2 基线、推进表 §4.6 完成
- **Fixed during build**：单管理员演示的自审批死路（种子改为 Agent 发起审批；控制台对发起人禁用通过/拒绝并提示 `SELF_APPROVAL_FORBIDDEN`）；移动端缺陷表格隐藏次要列以保持可读；登录页内联代码不再折行
- **Cloud CI（P1-01 / Q-07）**：私有远端仓库 `https://github.com/wx4766/relayforge` 建立并推送 `main`；首次 GitHub Actions 运行（run `52229065773`）暴露 2 个 CI 专属问题，修复后 PR #1 CI run `52231496769` 4/4 通过（Quality gates / Migration / Authorization & cross-tenant / Audit）
- **Fixed during first cloud CI run**：Authorization job 补 `prisma:generate` 与 `build:libs`（干净 runner 上 `@prisma/client` 未生成、worker 进程级测试 `tsc` 缺库产物）；`durable-work` 状态迁移与 `defects` 并发定性测试改为时序无关不变量（慢 runner 上幂等 no-op 200 与顺序合法 200 不再误判）；`worker-process` 测试 `afterAll` 容错

### Added — M6 DefectCase (Engineering Pack thin slice)

- **M6-01 DefectCase**
  - 迁移 `20261227060000_m6_defect_case_domain`：领域表 `defect_cases`、`defect_case_evidence`、枚举 `DefectCaseStatus`（7 态）；领域权限 4 项与 9 条角色映射种子（累计 43 权限 / 5 角色 / 87 映射）
  - 创建疑似缺陷（默认 `SUSPECTED`）并在同一事务创建关联 ACK WorkItem（`workItem.domainRef = { type: 'relayforge.engineering.defect-case', id }`）；支持 `Idempotency-Key`
  - M6 调查状态机 `SUSPECTED→EVIDENCE_COLLECTION→INVESTIGATING⇄NEED_MORE_EVIDENCE`，非法转换 409，条件更新防并发；分类态仅经 `classify` 进入
  - 领域权限定义于 `@relayforge/engineering-domain`（ACK 包零领域词）；架构门禁新增 R7（后端 ACK 模块不得 import 领域包）
- **M6-02 Evidence Collaboration**
  - 6 个领域消息 Schema 在启动时注册：`relayforge.engineering.defect.{suspected,evidence.request,evidence.submitted,challenge,clarification,verdict.proposed}@1.0`（ADR-0020 命名）；经既有消息管道校验、持久化并支持 `artifactRefs`
  - 证据集 `POST /defect-cases/{id}/evidence`：仅接受同项目、`AVAILABLE`、调用者 ACL 可读的 Artifact；唯一 `(defect_case_id, artifact_id)` 去重；记录提交人与时间
- **M6-03 Defect Classification**
  - `POST /defect-cases/{id}/classify`：仅 `INVESTIGATING`/`NEED_MORE_EVIDENCE` 可定性；`CONFIRMED/NOT_A_DEFECT/DUPLICATE` 强制 `rationale` + 至少一个本案证据集内且当前仍 `AVAILABLE`、ACL 可读的 Artifact 引用；可选 `rootCauseAnalysis`（根因分析记录）；`NEED_MORE_EVIDENCE` 可无证据；终态不可再改；审计 `relayforge.engineering.defect.classified`
- **API 与契约**：7 个新操作（OpenAPI 124 操作 / 90 path / 96 Schema）；授权清单 124 路由（4 公开 / 120 受保护 / 109 跨租户）；跨租户快照新增 2 张领域表
- **E2E 黄金路径**：`tests/e2e/defect-case-flow.e2e.test.ts`（人工 + Worker + Agent Connector SDK：证据请求消息→投递→收件箱回执→预签名 Artifact 上传→证据提交→挂载→定性→审计还原）
- **测试与文档**：40 文件 / 227 条 / 0 skipped；覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.44%（`domain/src/**` 94/94/98/90 与 `defects/**` 97/97/98/86 阈值）；迁移门禁 38 表/43-5-87/7 条；`m6-implementation-record.md`、`m6-review.md`、权限目录/迁移策略/测试策略/推进表/README

### Fixed — M6 pre-merge expert review (R6-07–R6-13)

- **R6-07**：`classify` 重校引用证据——软删或对定性人 ACL `DENY` 的 Artifact 不再能支撑结论（400 `details.artifactIds`）
- **R6-08**：DefectCase 详情的 `evidence[].artifact` 按读者 `ack.artifact.read` ACL 过滤（无读权时 `null`），Artifact 查询限定 `projectId`
- **R6-09**：补齐 06 M6-03“根因分析记录”——`rootCauseAnalysis` 写入 `defect_cases.root_cause_analysis`、API 视图、审计 metadata 与 `verdict.proposed` 消息 Schema
- **R6-10**：`verdict.proposed` 消息 Schema 与 `classify` 规则对齐，确定性 verdict 强制 `evidenceArtifactIds`
- **R6-11**：可定性状态收紧为 `INVESTIGATING` / `NEED_MORE_EVIDENCE`（`EVIDENCE_COLLECTION` 不可直接定性）
- **R6-12**：DefectCase `PATCH` 同事务同步关联 WorkItem 的 `title`/`description`；审计记录 `workItemSynced`
- **R6-13**：创建审计动作对齐 05 Manifest 为 `relayforge.engineering.defect.created`；OpenAPI `classification.verdict` 收紧为枚举并加入 `rootCauseAnalysis`
- 测试增至 40 文件 / 227 条（新增 3 条集成用例），覆盖率阈值上调（domain 94/94/98/90、defects 97/97/98/86）

### Added — Pre-M6 closeout (2026-12-27)

- **ADR-0018**：明确 Phase 1–4 ACK 形态为“契约包（`packages/ack-*`）+ 单体内核模块（RelayForge backend 内领域无关模块）”，M9 抽取为准入条件；架构门禁新增 **R7**（内核模块不得 import 领域包）
- **ADR-0019**：本地对象存储改用 `adobe/s3mock`（仅本地/冒烟，替代 ADR-0009 本地 MinIO 条款）；生产仍为任意 S3 兼容存储
- **ADR-0020（D-02 裁决）**：消息信封 canonical = `schema` + `schemaVersion`；Manifest 中 `relayforge.<domain>.<thing>.vN` 等价于 `schemaVersion = N.0`；主版本兼容策略与事件命名规则固定
- **D-03 裁决**：与 M6/M7 并行交付 3 页面最小控制台（项目工作台、DefectCase 详情与证据时间线、人工审批中心）
- **D-05（M5 权限扩展）获批**：`feat/m5-evidence` 合入 `main`（`788a2c2`）
- **M3 收口**：`AckConnector.uploadArtifact` / `getArtifactDownloadUrl`（预签名 PUT + finalize，仅用票据头不带 Bearer），SDK 单测与真实 HTTP 集成测试；新增跨项目 Artifact 消息引用用例
- **幂等键补齐（创建/启动类写接口）**：`createWorkItem`、`startExecution`、`createSession`、`createWorkflowInstance`、`createDecision`、`createArtifact` 接入 `Idempotency-Key`（与业务同事务；请求体不同 409；重放返回原响应）；OpenAPI `x-ack-idempotency` 与参数同步
- 计划增补：OBS-01/OBS-02（OTel trace/metrics，M8 前置）、Q-01..Q-07 待清欠账记入推进表 §4.4；文档勘误追加 #7–#12

### Added — M5 Evidence (thin slice)

- **M5-01 Artifact Metadata**
  - 迁移 `20261226050000_m5_evidence`：`artifacts` 表 + `ArtifactStatus` 枚举 + `message_artifacts.artifact_id` 外键；39 权限 / 5 角色 / 78 角色映射种子
  - 元数据：名称、类型、MIME、大小、SHA-256、版本（`supersedesArtifactId` 递增）、Provenance（来源主体、工作项/执行关联，执行自动派生工作项）、保留窗口、软删除
  - 权限 `ack.artifact.read` / `ack.artifact.create` / `ack.artifact.manage`（均非人类专属）；拒绝码 `ARTIFACT_OWNER_REQUIRED`；5 个审计动作；资源 ACL 新增 `artifact` 类型（`ack.artifact.read` 可控）
  - 6 个 OpenAPI 操作（117 操作 / 85 path / 88 Schema）：创建上传请求、列表、元数据、Finalize、下载 URL、删除
- **M5-02 Object Storage Adapter**
  - `ObjectStorage` 接口 + `S3ObjectStorage`（AWS SDK v3：预签名 PUT/GET、HEAD、流式 SHA-256、删除、Content-Type 签入签名头、禁用预签名请求体校验和、`S3_AUTO_CREATE_BUCKET` 首次自动建桶）+ `InMemoryObjectStorage`
  - Finalize 服务端先 HEAD 再流式校验大小与 SHA-256；不一致 → `REJECTED` + 删除对象 + 审计；对象缺失 409 保持 `PENDING_UPLOAD`；幂等 finalize
  - 下载 URL 300s、附件 disposition（UTF-8 `filename*`）、每次签发审计；删除需 `ack.artifact.manage`，保留窗口内 409，对象尽力删除
  - 消息 `artifactRefs` 接入真实 Artifact（同事务校验存在/同项目/`AVAILABLE`/发送者 ACL 可读），失败 400 无副作用
  - 本地编排：MinIO 社区镜像不可从 Docker Hub 拉取，`docker-compose.yml` 本地对象存储改用 `adobe/s3mock`（端口 9000→9090），`pnpm db:up` 同步
  - 测试：36 文件 203 条（M5 新增集成 7 / 契约 1 / 单元 13）；覆盖率 lines 92.26%、statements 90.86%、functions 96.96%、branches 80.49%（新增 `artifacts/**` 阈值）；迁移门禁 36 表/39/5/78/6 条 + 外键
  - 文档：`docs/development/m5-implementation-record.md`、`m5-review.md`、权限目录/迁移策略/测试策略/推进表/README

### Fixed — M5 review

- 预签名上传 URL 使用 `signableHeaders: content-type`，PUT 必须携带声明 MIME（原先仅 `host` 被签名）
- S3Client `requestChecksumCalculation`/`responseChecksumValidation` 设为 `WHEN_REQUIRED`，避免 `x-amz-checksum-crc32` 写入预签名 URL 导致真实上传校验失败
- Finalize 先 HEAD 校验大小上限再流式摘要，拒绝超大对象前不读取内容
- 本地首上传自动建桶（`S3_AUTO_CREATE_BUCKET`）；文件名模式改为 `[^\p{Cc}]` Unicode 类别（ESLint `no-control-regex` 且覆盖 C1 控制字符）
- Finalize 失败审计记录实际调用者而非来源主体

### Added — M1 ACK Foundation

- **M1-01 Principal 与认证（ADR-0007）**
  - `principals`、`credentials`、`agent_registrations` 数据模型与迁移 `20261226010000_m1_ack_foundation`
  - Argon2id 密码哈希、HS256 短期 JWT 访问令牌（`jose`）、不透明刷新令牌（库中仅存 SHA-256）与轮换/重用检测
  - Human 登录/刷新/登出、Agent 一次性密钥换取令牌与凭证轮换；`tokenVersion` 实现登出与撤销即时生效
  - 登录失败内存限流（429）、全局 `AuthGuard`、每次拒绝写入 `audit_events`、统一错误信封
  - 管理员引导 CLI：`pnpm bootstrap:admin`
- **M1-02 Organization / Project / Team**
  - 组织、项目、团队 CRUD 与禁用；创建者自动成为 `ORG_ADMIN` / `PROJECT_ADMIN`
  - 所有项目级资源（团队、成员关系、ACL、审计事件）显式绑定 `project_id`
  - 列表按调用者活跃成员关系过滤；跨组织 Principal 引用按 404 + `RESOURCE_OUT_OF_SCOPE` 审计处理
- **M1-03 Membership / RBAC / Resource ACL（ADR-0008）**
  - 16 项权限、5 个系统角色、25 条角色权限种子；六步授权链统一收敛到 `PolicyService`
  - 默认拒绝并记录 `authz.denied`（含稳定 reason 码）；撤权与角色变更下一次请求立即生效
  - 最后管理员保护（组织与项目）；`HUMAN_ONLY_PERMISSIONS` 阻止 Agent 执行治理类操作
  - 资源 ACL：存在条目即受限、DENY 优先、需显式 ALLOW；ACL 管理仅限项目内有效资源与活跃成员
- **M1-04 跨项目越权测试基线**
  - 双租户/双项目夹具（`tests/security/fixtures.ts`）与 37 条受保护路由授权清单（`tests/security/authorization-manifest.json`）
  - `scripts/check-authz-coverage.mjs` 双向校验控制器路由与清单；`pnpm check:authz`
  - `tests/security/cross-tenant.security.test.ts`：逐路由未认证 401、跨租户拒绝、伪造 `project_id`、跨租户 principal 引用与状态零变更断言
  - CI 新增 `authorization` 必需门禁任务
- **契约与测试**
  - `packages/ack-api/openapi/openapi.yaml` 覆盖全部 41 条路由（4 公开 + 37 受保护）与 M1 Schema
  - 契约测试校验文档覆盖、公共/受保护安全声明与真实响应（含错误信封）
  - 集成测试：认证 17 条、工作区 9 条、授权 9 条；单元测试覆盖 ACL 评估、令牌、密码策略与限流窗口
  - 本地 `.env` 自动加载（`src/env.ts`）；`.env.example` 增加 `AUTH_*` 变量

### Fixed / Security — M1 review

  - 团队级 `ack.team.read` / `ack.team.manage` 资源 ACL 现覆盖禁用、成员列表与增删，并过滤 `GET /teams` 受限团队（R-01）
  - 刷新令牌轮换改为事务内条件更新，并发重放与顺序重放同样触发全家撤销与 `tokenVersion++`（R-02）
  - 最后管理员保护只统计活跃主体；禁用主体在同一事务撤销组织/项目成员关系、团队席位与 ACL，并保护其作为最后管理员的活跃组织/项目（R-03）
  - 登出改为主体级：撤销该主体全部刷新令牌并失效全部访问令牌；OpenAPI 描述同步（R-04）
  - Principal 管理接口区分 `ORGANIZATION_MEMBERSHIP_MISSING` / `ROLE_PERMISSION_MISSING` / `HUMAN_REQUIRED`，审计作用域不再写入目标组织（R-05）
  - 移除组织/项目成员级联撤销项目成员关系、团队席位与 ACL，重新加入不会恢复旧权限（R-06）
  - ACL 写入改为自然键原子 `upsert`；可 ACL 控制权限集合改为复用 `ack-core` 定义（R-07、R-08）
  - `AUTH_JWT_SECRET` 拒绝示例占位值；登录限流跟踪 key 数设置上限（R-09、R-10）
  - 授权清单脚本补充 `permission` 字段校验；跨租户快照纳入 `team_memberships`；修正实施记录中的多组织规则描述（R-11、R-13、R-12）
  - 新增评审记录：`docs/development/m1-review.md`

### Added — M2 Collaboration

- **M2-01 Agent Registry**
  - `agent_registrations` 扩展运行时元数据（`runtime_type`、`runtime_version`、`version`、`capabilities`、`heartbeat_interval_seconds`、`last_heartbeat_at`、`suspended_at`）
  - 生命周期（`ACTIVE`/`SUSPENDED`/`REVOKED`）与计算值 `presence.online` 分离（`lastHeartbeatAt` + `interval × 2` 窗口，不落库）
  - Agent 自服务（读取/更新注册表、心跳）、人类管理（列表/详情、suspend/resume/revoke）；`suspend` 递增 `tokenVersion`、`revoke` 撤销全部凭证；Agent 不可管理注册表（`HUMAN_ONLY_PERMISSIONS`）
- **M2-02 Conversation**
  - `DIRECT`（每对主体唯一、无标题、成员不可变）与 `GROUP`（标题、创建者 `OWNER`、owner 专属成员管理）
  - 仅 ACTIVE 成员可读写；`joinedAt` 历史可见性（加入前消息不可见，重新加入不回放，`HISTORY_NOT_VISIBLE`）
- **M2-03 Channel / Announcement**
  - 频道类型 `PROJECT_PUBLIC` / `PROJECT_PRIVATE` / `ANNOUNCEMENT`，管理权与内容读分离；禁用即全面拒绝（`CHANNEL_DISABLED`）
  - 频道成员与幂等订阅（`PUT/DELETE .../subscriptions/me`），移除成员清理其订阅
  - 公告受众快照（`PROJECT_MEMBERS` / `TEAM` / `CHANNEL_MEMBERS`）冻结与更正重解析（`correctsMessageId` 新消息）
- **M2-04 Message / Thread**
  - 统一消息信封、artifact 逻辑引用、`correlationId`/`causationId`；数据库触发器 `messages_immutable` 强制 append-only
  - `MessageSchemaRegistry` 内置 `ack.message.text@1.0`；未知 Schema 默认 `STORE_OPAQUE`（`schemaRegistered=false` 并审计），`MESSAGE_UNKNOWN_SCHEMA_POLICY=REJECT` 可拒绝
  - 线程：每个根消息唯一线程、禁止嵌套回复、公告消息不可回复、时间线仅列根消息与分页
- **权限、契约与测试**
  - 权限目录扩展至 25 项、系统角色 5 个共 46 条角色权限；新增 6 个稳定拒绝 reason 与 20 个审计动作
  - 迁移 `20261226020000_m2_collaboration`：10 张新表、CHECK 约束、immutable 触发器、幂等种子
  - OpenAPI 扩展至 77 条操作（59 个 Schema）；跨租户授权清单 73 条受保护路由（65 条 `crossTenant`）
  - 集成测试：Agent Registry 6、会话 5、频道与公告 6、消息与线程 5；单元测试 9；契约测试 4；全量 22 个文件 136 条通过
  - 实施记录：`docs/development/m2-implementation-record.md`

### Fixed / Security — M2 deep review

  - Agent 生命周期管理仅将被管理 Agent 的 ACTIVE 成员关系计为共享组织，并在多个共享活跃组织中按实际 `ack.agent.manage` 授权判定（R2-01）
  - 全部 DTO 的可选字段改为仅 `undefined` 跳过校验（`SkipIfUndefined`），显式 JSON `null` 统一 400；公告 `audience` 缺失或为 null 不再触发 500（R2-02）
  - Agent suspend/resume/revoke 在事务内按源状态条件更新，并发 suspend+revoke 也不会绕过 revoke 终态（R2-03）
  - 协作成员准入与公告受众排除注册状态非 ACTIVE 的 Agent（SUSPENDED/REVOKED），受众快照只包含活跃协作者（R2-04）
  - 频道订阅首次并发 PUT 保持幂等并仅记录一次创建审计（R2-05）
  - 空白 `schema` / `schemaVersion` 返回 400，不再持久化空 Schema 的 opaque 消息（R2-06）
  - 频道空 PATCH 变为无操作（不写库、不写审计）；Agent 列表增加稳定次序；跨租户状态快照覆盖全部 M2 子表；`.env.example` 补充 `MESSAGE_UNKNOWN_SCHEMA_POLICY`（R2-07 – R2-10）
  - 新增评审记录：`docs/development/m2-review.md`；全量测试 136 → 141 条

### Added — Test hardening (post-M4)

- **覆盖率门禁**：接入 `@vitest/coverage-v8`（`pnpm test:coverage` / `pnpm test:ci`），覆盖 `packages/*/src` 与 `applications/*/{backend,domain,integrations}/src`；全局阈值 lines 90 / statements 89 / functions 95 / branches 78，并为 `ack-core`、`work`、`policy`、`messaging`、`delivery` 设置目录阈值。全量基线：lines 92.32%、statements 91.04%、functions 97.04%、branches 80.73%
- **防跳过门禁**：`scripts/check-test-results.mjs` 解析 Vitest JSON 报告，存在 skipped 或 failed 即失败；本地部分运行需显式 `ALLOW_SKIPPED_TESTS=1`；`pnpm test:ci` 串联覆盖率与防跳过
- **Worker 进程级测试**：`tests/integration/worker-process.integration.test.ts` 编译并启动真实 `dist/worker.js`，覆盖 outbox 排空、SIGTERM 优雅退出、双 worker 并发零重复投递
- **并发强化**：refresh 轮换 10 并发、频道订阅 12 并发、幂等键 12 并发；新增租约启动 10 并发、工作项状态转换 10 并发、决策审批 10 并发（仅 1 成功且审计 1 条）
- CI `quality` job 增加 PostgreSQL 服务并执行 `pnpm test:ci`；新增 `docs/development/test-hardening.md`，同步 `testing-strategy.md` 与 `milestone-tracker.md`

### Fixed — Test hardening

- **F-01**：`pnpm dev:backend` / `pnpm dev:worker` 以 `tsx` 启动时无法解析 Nest 依赖注入（esbuild 不发射 `emitDecoratorMetadata`）。按 ADR-0001 改为 `tsc -p tsconfig.json && node dist/main.js` / `node dist/worker.js`

### Added — M4 Durable Work (thin slice)

- **M4-01 WorkItem**
  - 迁移 `20261226040000_m4_durable_work`：7 张表、9 个枚举、部分唯一活跃租约索引、36/72 权限与角色映射种子
  - 通用工作项 CRUD、负责人校验、状态机（终态保护/条件更新）、优先级、`domainRef` 不透明引用（≤16KB）、审计事件历史
- **M4-02 Execution / Lease / Fencing**
  - Agent 执行启动（单活跃租约：行锁 + `leases_single_active_per_work_item`）、单调 `fencingToken`、租约续租（条件更新含 `expires_at`）、完成/失败/取消、过期惰性 + Worker 批量结算
  - 执行取消仅限所属 Agent 或人类 `PROJECT_ADMIN`；执行历史按 attempt 升序可追踪
- **M4-03 Collaboration Session**
  - Session 绑定专属 GROUP Conversation（D-01 默认方案）；独立 Session ACL（仅 ACTIVE 参与者）；facilitator 专属成员管理与关闭；会话/对话成员同步、重加后历史隐藏、关闭后拒绝消息与成员变更、专属 conversation 成员受保护
- **M4-04 Workflow / Decision**
  - 代码注册受控工作流定义（`ack.workflow.approval-gate@1.0`、`ack.workflow.event-gate@1.0`）；实例持久化与版本递增；事件信号与取消；等待状态释放创建者自身执行租约
  - 一等决策对象（绑定资源类型/ID 与动作）、人类专属审批（`ack.decision.decide`）、禁止自批、过期惰性/Worker 结算、与工作流状态联动
- **权限与契约**
  - 提案新增 11 项权限、26 条角色映射（36 权限 / 72 映射）、`ack.decision.decide` 人类专属、5 个拒绝原因、24 个审计动作（待人类批准合并）
  - OpenAPI 111 操作 / 84 Schema；授权清单 107 条受保护路由（96 跨租户）；全部新操作带 `x-ack-*` 元数据
- **测试与文档**
  - 全量测试 178 条（32 个文件）：新增 Durable Work 集成 3、Workflow/Decision 集成 2、M4 单元 6、M4 契约 1
  - 迁移门禁 35 张表、36/5/72 种子、5 条迁移记录；实施记录、评审记录（R4-01–R4-06）、权限目录、迁移/测试策略与推进表更新

### Added — M3 Reliable Delivery (thin slice)

- **M3-01 Outbox / Inbox / Dispatcher / Idempotency**
  - 迁移 `20261226030000_m3_reliable_delivery`：`outbox_events`、`deliveries`、`inbox_entries`、`idempotency_records` 及关键索引
  - 5 个消息/公告写接口在同一事务写入业务数据、审计与 Outbox 事件；`Idempotency-Key` 支持（顺序/并发重放、请求体冲突 409、非法 key 400）
  - `SELECT ... FOR UPDATE SKIP LOCKED` 认领 + 60s 租约回收；`worker.ts` Dispatcher 进程与 `WORKER_POLL_INTERVAL_MS` / `WORKER_ID`
- **M3-02 Delivery / Receipt**
  - 每接收方 `PENDING → DISPATCHING → DELIVERED → ACKNOWLEDGED → PROCESSED` 状态机；失败 `RETRY`（指数退避 5s–300s，上限 5 次） / `DEAD_LETTER`（审计与失败原因）
  - `GET /projects/:projectId/messages/:messageId/deliveries`；Agent 回执接口 `GET /agents/me/inbox`、`POST .../acknowledge`、`POST .../process`
  - 收件箱按当前会话/频道访问权过滤；撤权后列表隐藏、回执 403；跨 Agent entryId 404
- **M3-03 Agent Connector SDK 与参考 CLI**
  - `@relayforge/ack-sdk` 新增 `AckConnector`：凭证换取、401 自动重认证、Inbox 轮询/ack/process、带幂等键的发送/回复、心跳、有界离线缓冲与同 key 重放
  - `examples/connector-cli/relayforge-agent.mjs` 参考 CLI（仅出站 HTTP）
- **M3-04 公告异步 Fan-out**
  - 公告/更正仅在同一事务写消息、快照与 Outbox；Dispatcher 按冻结快照异步批量创建 Delivery，调度时二次校验授权
- **M2.5 收口与契约治理**
  - OpenAPI 81 个操作全部补齐 `x-ack-actor/permission/scope/idempotency/agent-callable/audit` 元数据；`docs/api/endpoint-catalog.md` 自动生成并纳入 `pnpm check`
  - `scripts/check-authz-coverage.mjs` 支持同文件多个控制器解析
  - 新增权限目录文档 `docs/development/permission-catalog.md`、文档索引与前端过期文案修正
- **测试与契约**
  - 全量测试 166 条（28 个文件）：新增 M3 集成 9、SDK 单元 7、M3 单元 4、端点治理契约 4、M3 契约 1
  - 授权清单 81 条路由（4 公开 + 77 受保护，66 条跨租户）；迁移门禁 28 张表、4 条迁移记录
  - 实施与评审记录：`docs/development/m3-implementation-record.md`、`docs/development/m3-review.md`、`docs/development/milestone-tracker.md`

### Fixed / Security — M3 deep review

  - 租约栅栏：`deliveries` 增加 `locked_by`，认领、完成与失败登记均按 `(status, locked_by=workerId)` 条件更新；失去租约的慢 Worker 迟到失败不再覆盖已完成的 Outbox/Delivery 状态（R3-03）
  - 公告幂等重放将受众解析移入幂等事务，团队后续被禁用/成员变化不会导致同 key 重放失败（R3-04）
  - 过期幂等键惰性失效并可复用；稳定序列化改为确定性排序；陈旧认领兼容空 `locked_at`（R3-05）
  - 新增租约接管/迟到失败、团队禁用重放、过期 key 复用回归测试；测试 165 → 166 条

## [0.1.0] - 2026-12-26

### Added

- **M0 工程基线**
  - pnpm workspace 单仓（`packages/ack-*`、`applications/relayforge-engineering/*`、`tests/*`）
  - TypeScript strict、ESLint 9、Prettier 3、EditorConfig
  - `AGENTS.md` 工程规则与 `.github` PR / Issue 模板、CODEOWNERS、CI 工作流
  - 17 份架构决策记录（`docs/decisions/ADR-0001` – `ADR-0017`）
  - 首批设计文档归档与 6 处文档勘误（`docs/development/doc-errata.md`）
  - 架构边界门禁脚本（6 条规则）与密钥扫描脚本
  - Vitest 单元测试、OpenAPI 契约测试（`/api/v1/health`）、PostgreSQL 集成测试基础设施
  - Prisma baseline migration 与 Docker 迁移测试脚本
  - NestJS 后端骨架（`/api/v1/health`、请求追踪 ID）与 React + Vite 控制台骨架
  - Docker Compose 本地依赖（PostgreSQL 16、MinIO）
