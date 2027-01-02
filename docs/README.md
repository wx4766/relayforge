# 设计文档索引

| 目录 | 文档 | 版本 | 说明 |
|---|---|---|---|
| `vision/` | `01-relayforge-product-overview-and-roadmap.md` | V0.4 | 产品定位、首发场景、MVP、成功指标、路线图 |
| `architecture/` | `02-ack-kernel-architecture.md` | V0.3 | ACK 内核分层、领域对象、可靠投递、红线 |
| `architecture/` | `04-relayforge-technical-architecture.md` | V0.2 | 技术选型、数据模型、API、安全、测试、ADR 清单 |
| `architecture/` | `05-ack-domain-pack-extension-spec.md` | V0.2 | Domain Pack 扩展契约、Manifest、版本兼容 |
| `development/` | `03-agent-native-engineering.md` | V0.2 | Agent-Native 研发体系、角色、门禁、Eval |
| `development/` | `milestone-tracker.md` | — | 里程碑推进表（当前状态、下一步、待决事项） |
| `development/` | `migration-policy.md` | — | 数据库迁移与回滚规则 |
| `development/` | `testing-strategy.md` | — | 测试分层与门禁 |
| `development/` | `kpi-metrics.md` | — | 产品成功指标（15 项 KPI，schema 1.1）口径、只读 SQL 报告脚本与基线读数 |
| `development/` | `ops-runbook.md` | — | 运维手册（P1-4 运维闭环：DLQ 检查与重放、定时备份与异地归档、Collector overlay、KPI 巡检、告警处置对照） |
| `development/` | `permission-catalog.md` | — | 权限目录、角色映射与变更流程 |
| `development/` | `m1-implementation-record.md` / `m1-review.md` | — | M1 实施记录与评审记录 |
| `development/` | `m2-implementation-record.md` / `m2-review.md` | — | M2 实施记录与评审记录 |
| `development/` | `m3-implementation-record.md` / `m3-review.md` | — | M3 可靠投递实施记录与评审记录 |
| `development/` | `m4-implementation-record.md` / `m4-review.md` | — | M4 持久工作实施记录与评审记录 |
| `development/` | `m5-implementation-record.md` / `m5-review.md` | — | M5 Evidence（Artifact/对象存储）实施记录与评审记录 |
| `development/` | `m6-implementation-record.md` / `m6-review.md` | — | M6 DefectCase（Engineering Pack 首个领域）实施记录与评审记录 |
| `development/` | `console-demo-plan.md` | — | Phase 2 最小控制台与可演示闭环（D-03）详细计划 |
| `development/` | `dogfood-notes.md` | — | Dogfood 记录模板与首轮真实摩擦点（M7 输入） |
| `development/` | `p25-m7-implementation-record.md` | — | P2.5 可用性/trace 补丁与 M7 Patch / Verification / Merge Authorization 实施记录 |
| `development/` | `security-hardening-baseline.md` | — | 架构师审视整改 Phase 0：基线、威胁模型 v1、不变量、RF-001–RF-020 风险登记 |
| `development/` | `security-hardening-implementation-record.md` | — | 安全加固 Phase 1 P0 + Phase 2 核心（证据不可变、PR 快照、未授权合并、报告语义、租约围栏、双权限、幂等、Inbox 游标、分布式限流）实施记录 |
| `development/` | `security-hardening-round2.md` | — | 安全加固 Round 2（RF-008 收尾、Engineering SDK、ACK SQLite Outbox、Trusted Runner Attestation）实施记录 |
| `development/` | `rf-014-opentelemetry.md` | — | RF-014 OpenTelemetry traces/metrics 实施记录（Span/指标目录、采集配置、告警规则、测试证据） |
| `development/` | `production-deployment.md` | — | 生产部署与运维手册（镜像、Compose、TLS、密文、健康探针、备份、监控、升级与故障处置） |
| `development/` | `p1-5-production-compose-drill.md` | — | P1-5 真实生产 Compose 部署演练记录（镜像构建、TLS/安全头、dogfood 浏览器黄金路径、备份恢复与异地归档留证、F1/F2 部署缺陷修复） |
| `development/` | `rf-018-incident-pack.md` | — | RF-018 轻量 IT Incident Pack：第二领域验证 ACK 通用性（Manifest、领域 Schema、5 条事故 Eval、零核心改动） |
| `development/` | `rf-019-ack-runtime-extraction.md` | — | RF-019 ACK Runtime 独立包、Domain Pack Registry 与 Q-08 迁移分目录（含生产镜像验证） |
| `development/` | `rf-020-open-source-release-gate.md` | — | RF-020 开源 v0.1 发布门禁（发布清单、SBOM/cosign 工作流、社区文件与一致性门禁） |
| `development/` | `phase4-production-readiness.md` | — | Phase 4 生产就绪实施与验证记录（RF-015/016/017、真实 S3/公网 Webhook、备份恢复演练、故障注入、部署包） |
| `development/` | `phase7-pilot-plan.md` | — | Phase 7 小范围真实试点与价值度量计划（OBS-02 收口、KPI `--baseline` 基线对比、外部条件 E1–E7、成功/终止标准与报告模板） |
| `development/` | `pilot-test-plan.md` | — | Phase 7 本地替代试点测试方案（Pilot-D：E1–E7 本地映射、7 案件、受控故障、安全探针、可观测性、一致性、浏览器端到端与复跑步骤） |
| `development/` | `pilot/pilot-report-local.md` | — | Pilot-D 执行报告与证据（案件/故障/探针/KPI/可观测性/一致性/浏览器截图 `docs/assets/pilot/`） |
| `development/` | `v0.1-review-action-plan.md` | — | v0.1 架构复审落实计划（事实校准、A–H 工作流、阶段门槛、DoD、OLDPC→NAS 部署演练任务书） |
| `development/` | `audit-baseline-report.md` | — | v0.1 基线复测报告（P0-01：全量门禁/测试/覆盖率/迁移/镜像构建与证据校准） |
| `development/` | `nas-deployment-smoke-report.md` | — | NAS 隔离生产 Compose 部署验证报告（D3：6 容器、四探针、TLS、S3 over TLS、console-smoke PASS、备份恢复 44 表 0 差异与清理留存） |
| `development/` | `observability-closure-report.md` | — | 可观测性闭环与告警验证报告（G1/G2：支持矩阵、Collector logs 管线、告警零值预注册、promtool 与真实管道实测、高基数审计） |
| `development/` | `pilot-preflight.md` | — | 真实试点预检工具说明（D2：`scripts/pilot/preflight.mjs` E1–E7 判定、字段/权限边界、模拟环境 dry-run 与使用要求） |
| `development/` | `c4-hardening-notes.md` | — | C4 安全小项与依赖审计复核（移除 `X-Powered-By`、3 个 moderate 漏洞评估与风险接受、Prisma libssl 告警来源与后续） |
| `development/` | `reliability-closure-report.md` | — | B1–B5 多 Worker/Fencing/Agent 崩溃恢复闭环报告（2/4/8 Worker 矩阵、60s→15s 租约修复前后对照、三路径 SIGKILL 恢复） |
| `development/` | `agent-lifecycle-protocol.md` | — | P1-04/P0-03 Agent 生命周期协议（READY/BUSY/OFFLINE/SUSPENDED 持久化推导、检查点与幂等边界） |
| `development/` | `pilot-readiness-checklist.md` | — | D1 真实试点 E1–E7 责任矩阵、验收标准与启动门禁 |
| `development/` | `intranet-pilot-start-standard.md` | — | 内网试点启动标准（工程侧 IS-1–IS-7 与现场 S1–S6 / E1–E7 两层门槛、两类内网差异留痕、判定命令与签署页） |
| `development/` | `intranet-pilot-guide.md` | — | 内网试点完整指导文档（可独立转发：范围/角色/预检/KPI/退出/FAQ/签署页） |
| `development/` | `good-first-issues.md` | — | 首次贡献任务清单 |
| `./` | `status.md` | — | 当前状态、v0.2.0 发布验证快照与边界（由 README 迁出） |
| `development/` | `pilot-execution-handbook.md` | — | 内网试点执行手册（T-72h→T-24h 部署与预检、P7-1 基线、P7-2 日常检查/故障演练、P7-3 收尾、终止回滚与证据归档） |
| `development/` | `pilot/intranet-preflight-rehearsal.json` | — | 内网 profile 本地等价演练输出（schema 1.1，7/7 PASS；不代表现场 S1–S6） |
| `development/` | `threat-model-v0.1.md` | — | C1 威胁模型与不变量清单（T-01–T-17，含新增 Pilot-D/Agent/多 Worker/DLQ/Webhook 乱序与 allowlist） |
| `development/` | `security-regression-report.md` | — | C3 安全关键路径回归与独立复核签署报告（2027-01-02 已按当前基线重签：Critical/High 0、F3/ACK Host 新增面复核、残余风险与再评估条件） |
| `development/` | `ack-server-extraction-report.md` | — | E2-A ACK 通用运行时抽取交付报告（19 模块迁移至 `packages/ack-server`、R8/R9 门禁、迁移清单分治） |
| `development/` | `ack-host-validation-report.md` | — | E3/E4 最小独立 ACK Host 验证报告（`examples/ack-host-minimal`、IT Incident 闭环、R10 门禁、§12.1 Gate 评估与对外口径） |
| `development/` | `api-sdk-compatibility-policy.md` | — | H1 公开 API/SDK 导出面兼容策略与门禁（`scripts/check-api-surface.mjs`、快照 `docs/releases/api-surface-v0.1.json`） |
| `development/` | `capability-schema.md` | — | F3 Capability Schema 最小版（P1-03 / T-13：有界声明、确定性过滤、人类选择与审计） |
| `development/` | `agent-runtime-selection.md` | — | F1 真实异构 Runtime 选型与凭据/网络检查清单（OpenAI Agents SDK + LangGraph；F2 前置） |
| `decisions/` | `ADR-0022-ack-server-extraction-scope.md` | — | E1 ACK 通用运行时抽取范围与独立 Host 边界（Accepted） |
| `development/` | `v0.1-remaining-tasks-plan.md` | — | v0.1 剩余任务总览与 Sprint 执行计划（两条完成线、P0/P1 清单、关键路径） |
| `development/` | `v0.1-remaining-tasks-plan.md` | — | v0.1 剩余任务总览与执行计划（整体复审：已完成资产、P0/P1 全量清单、Sprint 排期、两条完成线、外部依赖与风险） |
| `development/` | `rf-017-review-pack.md` | — | RF-017 非实现方独立安全审查包（威胁模型不变量、复现命令、15 条审查问题、签署页；2026-12-31 已完成复核并签署 §5） |
| `development/` | `test-hardening.md` | — | 测试加固记录（覆盖率门禁、防跳过、worker 进程测试、并发强化） |
| `development/` | `doc-errata.md` | — | M0 文档勘误记录（6 项） |
| `roadmap/` | `06-implementation-plan-and-engineering-backlog.md` | V0.2 | M0–M9 里程碑与工程任务 |
| `decisions/` | `ADR-0001` – `ADR-0017` | — | 架构决策记录（见 `decisions/README.md`） |
| `specifications/` | — | — | 里程碑级接口/领域规格（随 M1+ 补充） |
| `api/` | `endpoint-catalog.md` | — | 端点治理目录（主体/权限/范围/幂等/审计/Agent 可用性） |
