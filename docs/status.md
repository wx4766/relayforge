# RelayForge 状态与里程碑

> 更新：2027-01-02（v0.2.0 发布）｜本文件由 README 的详细状态表迁出，保留完整里程碑记录。
> 最新发布：**v0.2.0**（`docs/releases/v0.2.0.md`、`docs/releases/v0.2.0-manifest.json`、镜像 `ghcr.io/wx4766/relayforge:0.2.0`，SBOM + cosign keyless）。

## 里程碑状态

| 里程碑 | 状态 |
|---|---|
| M0 工程基线（Monorepo、CI、AGENTS.md、ADR、测试基础设施） | ✅ 已完成 |
| M1 ACK Foundation（Identity、Organization/Project/Team、Membership/RBAC/ACL、跨租户越权基线） | ✅ 已完成（M1-01 – M1-04） |
| M2 ACK Collaboration（Agent Registry、Conversation、Channel/Announcement、Message/Thread） | ✅ 已完成（M2-01 – M2-04） |
| M2.5 收口（契约元数据、文档与门禁缺口） | ✅ 已完成（A1–A4；待决设计事项见推进表 §6） |
| M3 Reliable Delivery（Outbox/Inbox、Delivery/Receipt、Connector SDK、公告异步 Fan-out） | ✅ 核心薄切完成（补全项见推进表） |
| M4 Durable Work（WorkItem、Execution/Lease/Fencing、Collaboration Session、Workflow/Decision） | ✅ 已完成并合入 `main` |
| 测试加固（覆盖率门禁、防跳过、worker 进程级、并发强化） | ✅ 已完成并合入 `main` |
| M5 Evidence（Artifact 元数据/ACL/Provenance、对象存储、短期访问 URL） | ✅ 已完成并合入 `main` |
| M6 Engineering Pack — DefectCase（状态机、证据协作、定性、根因分析、领域消息 Schema） | ✅ 已完成并合入 `main` |
| Phase 2 最小控制台与演示（D-03：工作台 / DefectCase 详情与证据时间线 / 人工审批中心、`pnpm demo:up`、浏览器黄金路径） | ✅ 已完成（`docs/development/console-demo-plan.md`） |
| 前端行业级重构（设计系统与双主题、组件库、命令面板、错误边界、响应式、§16 全部治理页面、可读主体名） | ✅ 已完成（15 页面 / 19 张 Playwright 截图零控制台错误；`pnpm demo:smoke`） |
| P2.5 可用性补丁（组织/成员入口、轮询刷新、结构化审计、描述清空、trace 透传） | ✅ 已完成 |
| M7 Patch / Verification / Merge Authorization（补丁提案、独立验证与报告校验、快照绑定审批、GitHub required status + Webhook） | ✅ 核心闭环 + 真实 GitHub 沙箱 dogfood 通过（`docs/development/p25-m7-implementation-record.md`、`docs/development/dogfood-notes.md` Round 2/3） |
| 安全加固 Round 1（架构师审视 P0/P1：证据不可变、PR 快照绑定、未授权合并分离、报告语义、租约令牌围栏、双权限审批、关键命令幂等、Inbox SQL 游标、分布式限流、工程 CLI） | ✅ P0 全部 + P1 核心（52 文件 / 289 条测试；10 迁移/42 表；`docs/development/security-hardening-implementation-record.md`） |
| 安全加固 Round 2（RF-008 收尾：Session/Workflow 幂等；RF-011 `@relayforge/engineering-sdk`；RF-012 ACK SQLite Outbox；RF-013 Trusted Runner Attestation） | ✅（54 文件 / 303 条测试；11 迁移/42 表；`docs/development/security-hardening-round2.md`） |
| RF-014 OpenTelemetry traces & metrics（Span/指标/API↔Worker↔Agent 关联、Collector 与告警规则） | ✅（57 文件 / 319 条测试；11 迁移/42 表不变；`docs/development/rf-014-opentelemetry.md`） |
| Phase 4 生产就绪（RF-015/016/017 + 部署打包：真实 S3/公网 Webhook、健康探针、工件生命周期、备份恢复与故障注入、Docker/Compose/TLS/密文） | ✅ RF-015/016 + 部署包完成；**RF-017 已由非实现方独立复核并签署（2026-12-31，审查提交 `631c045`，15/15 通过，附 5 条非阻断建议）**；详见 `docs/development/rf-017-review-pack.md`、`phase4-production-readiness.md` 与 `production-deployment.md` |
| 前后端联调与 BUG 修复（真实 Chromium + REST 15 步 / 78 条断言） | ✅ 修复 10 类真实 BUG（枚举错位、ACL 字段、公告 schema、审计 403 拖垮页面、职责分离提示、总览排序、Agent token 过期、合并审批角色/作者限制等）；`docs/development/testing-strategy.md` |
| v0.1.0 发布准备（P0） | ✅ 端到端联调纳入 CI（`e2e` job）与镜像构建校验（`image` job）；RF-017 五条尾项全部关闭并配回归测试；可信 Runner `scripts/trusted-runner.mjs` + 生产默认强制 Attestation；ADR-0021；发布工作流（ghcr 镜像 + SBOM + cosign 签名 + Release）；**`v0.1.0` 已发布**：<https://github.com/wx4766/relayforge/releases/tag/v0.1.0>（镜像 digest `sha256:ccd2774e…`，cosign 验签通过）；见 `docs/releases/v0.1.0.md` |
| 规模基准（M8-03） | ✅ 100 Agents 实测：17/17 正确性检查通过；12,200 投递 0 死信；排空瓶颈在单 Worker（~137 deliveries/s，10,000 条群 fan-out 73s）；读路径/鉴权/连接池均有富余；见 `docs/development/scale-benchmark.md` 与 `docs/development/scale-benchmark-results/` |
| Agent Eval 九套（M8-04） | ✅ 9 文件 / 18 条全绿：`collaboration` / `handoff` / `evidence` / `decision` / `reliability` / `security` / `multi-agent-isolation` / `delivery` / `broadcast-audience`，对真实 Nest 应用 + PostgreSQL + Dispatcher 运行；已纳入 `pnpm test:ci`（78 文件 / 376 条 / 0 skipped）；见 `tests/eval/README.md` |
| KPI 指标报告（P1-3） | ✅ `scripts/kpi-report.mjs` 只读 SQL 计算愿景 §11 的 15 项 KPI（schema 1.1：秒级耗时、完成/取消/确认/合入拆分、投递/处理/交接分离；分子/分母/`no_data` 语义/JSON 含实际 SQL）；集成测试 4 条纳入 `pnpm test:ci`；基线报告归档 `docs/development/kpi-baseline/`；口径见 `docs/development/kpi-metrics.md`（2027-01-02 G3 口径修正） |
| **Phase 7 试点就绪（P7-0）** | ✅ OBS-02 收口（在线 Agent / WorkItem / Execution 指标 + 3 条告警）；`kpi:report --baseline` 价值度量基线对比；`docs/development/phase7-pilot-plan.md` 试点计划（范围 / 外部条件 E1–E7 / 10 步场景 / 成功与终止标准）；全量 87 文件 / 412 条，lines 93.11%；见 `docs/development/phase7-pilot-plan.md` |
| **RF-020 开源 v0.1 发布门禁（Phase 6）** | ✅ `docs/releases/v0.1.0-manifest.json` + `pnpm check:release`（社区文件 / SBOM+cosign 工作流 / Manifest 与分目录迁移一致性），CI 与 `check` 链强制；release.yml 增加 `cosign verify` 自检与清单附件；全量 87 文件 / 410 条，lines 93.07%；见 `docs/development/rf-020-open-source-release-gate.md` |
| **RF-019 ACK Runtime 抽取（Phase 6 / Q-08）** | ✅ `@relayforge/ack-runtime` 独立可复用运行时（SchemaRegistry / 策略纯函数 / 退避租约 / Domain Pack Manifest & Registry / 迁移计划），宿主 3 处真实消费；13 迁移物理拆为核心 10 + 工程领域 3，`scripts/migrate-all.mjs` 边界校验 + 全局时间序；全量 86 文件 / 408 条；见 `docs/development/rf-019-ack-runtime-extraction.md` |
| **RF-018 IT Incident Pack（Phase 5）** | ✅ 第二个非工程领域验证 ACK 通用性：`domain-packs/it-incident/` 仅声明 Manifest + 4 个版本化消息 Schema + 3 个 Artifact 类型，零 ACK/后端代码改动、零新增表，5 条真实事故 Eval + 3 条边界单测通过；见 `docs/development/rf-018-incident-pack.md` |
| 真实生产 Compose 部署演练（P1-5） | ✅ 自建生产镜像（552 MB）起完整栈（postgres / 一次性 migrate / api / worker / TLS nginx / Docker secrets）：TLS 1.2/1.3 与 1.1 拒绝、安全头、健康探针、TLS 下 dogfood 种子与浏览器黄金路径（20 张截图、0 控制台错误）、DLQ 端点、备份→恢复→工件下载 `DRILL PASSED`（44 表 / 13 迁移 / 261 行，dump 173,615 字节）、异地归档校验；演练发现并修复密文属主/权限（容器 uid 1000）、Worker 继承 API 健康检查与密钥扫描脚本死循环 OOM 三处缺陷；全量 `pnpm test:ci` 82 文件 / 390 条；见 `docs/development/p1-5-production-compose-drill.md` |
| 运维闭环（P1-4） | ✅ DLQ 列表/重放 API（人类专属 `ack.ops.manage`、`Idempotency-Key`、逐条 `ops.dlq.replayed` 审计、迁移 `20261231120000_p1_ops_dlq_replay`，集成测试 5 条）；定时备份 + 异地归档脚本与 cron（`backup-scheduled.sh` / `offsite-archive.sh` / `relayforge-backup.cron`，脚本测试 3 条）；Collector + Prometheus 生产 overlay 与 `prometheus.yml`；运维手册 `docs/development/ops-runbook.md`；全量 `pnpm test:ci` 81 文件 / 386 条 |
| v0.1 架构复审落实（2027-01-02） | ✅ **L1 工程门槛全部关闭**（Sprint 1–4：G1–G4/D2/C4、B1–B5/D1、C1–C3）；**S5 长线 E1–E4 已闭环**（ADR-0022、`packages/ack-server` 抽取、`examples/ack-host-minimal` 最小独立 Host + IT Incident Pack、`ack-host-validation-report.md`）；**工程补强与 F3 已闭环**（H1 API/SDK 导出面门禁 6 包 276 导出、F3 Capability Schema 最小版与人类专属选择端点 140 路由、H2 前端 a11y/权限态 10 条 + 浏览器 axe-core 断言、H3 依赖漏洞清零 0 漏洞、F1 异构 Runtime 选型清单）；**#48/#49/#50 收口**（告警首次增量实测、故障恢复率 100% 1/1、`intranet-pilot-start-standard.md` + `pilot-execution-handbook.md`、preflight intranet profile 演练 7/7）；**独立安全复核已按当前基线重签**（Critical/High 0，含 F3/ACK Host 新增面）；全量 **104 文件 / 481 条 / 0 skipped**（lines 93.52%）；剩余 F2（需真实凭据与出网授权）、现场 S1–S6 / E1–E7（待内网责任人执行）、E2-B 条件触发项；仍不宣称 ACK 全面独立可复用（§12.1 兼容矩阵/接入成本部分满足）或异构互操作（§12.2）；见 `docs/development/v0.1-review-action-plan.md`、`intranet-pilot-start-standard.md`、`security-regression-report.md`、`ack-server-extraction-report.md`、`ack-host-validation-report.md`、`capability-schema.md`、`api-sdk-compatibility-policy.md`、`agent-runtime-selection.md` |
| M8 生产化 / M9 | M8 主体完成（Phase 4 交付就绪 + 规模基准 + Agent Eval 九套 + KPI 报告 + 运维闭环 + P1-5 真实生产 Compose 部署演练）；RF-018 IT Incident Pack 完成；RF-020 开源门禁完成；RF-001–RF-020 全部关闭；M9 完成（RF-018/019/020）；Phase 7 试点就绪（P7-0）；见 `docs/development/milestone-tracker.md` |

## v0.2.0 发布时验证快照（2027-01-02）

| 项 | 结果 |
|---|---|
| `pnpm check` / `pnpm build` | 通过 |
| `pnpm test:ci`（隔离 PostgreSQL 16） | 104 文件 / 481 条 / 0 失败 / 0 跳过；lines 93.46% / statements 92.19% / functions 97.89% / branches 83.83% |
| `pnpm test:migration`（独立空库） | 13 迁移 / 44 表 / 51 权限（40 ACK + 11 工程）/ 5 角色 / 104 授权映射，幂等 |
| 静态门禁 | `test:arch` 10 规则 / 246 源文件；`check:authz` 140 路由（9 公开 / 131 受保护）；`check:api-docs` 140 操作；`check:api-surface` 6 包 / 276 导出；`check:release` 通过 |
| 依赖漏洞 | 0（`pnpm check:audit`） |
| 浏览器黄金路径 | `console-smoke` 15/15 断言，0 console/page error |
| Pilot-D 复跑（本地替代试点） | 7 案件闭环（4 合入 / 1 审批拒绝 / 2 非缺陷·重复）、7/7 探针、审计 535 条、备份恢复 44 表 / 1970 行一致 |

## 当前边界

- 现场 S1–S6 / E1–E7 内网试点门槛待内网责任人执行（`docs/development/intranet-pilot-start-standard.md` §3）。
- F2 异构 Runtime 互操作待真实凭据与出网授权；§12.1 兼容矩阵/接入成本仅部分满足。
- 安全复核由未参与实现的审查代理签署（非第三方审计机构）。
- 更多口径与不宣称事项见 `docs/releases/v0.2.0.md`。

## 历史记录

- 详细里程碑推进与变更记录：`docs/development/milestone-tracker.md`
- 发布版本：`docs/releases/v0.2.0.md`、`docs/releases/v0.1.0.md`
