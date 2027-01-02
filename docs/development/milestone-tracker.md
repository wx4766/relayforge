# RelayForge 里程碑推进表

> **更新日期**：2027-01-02
> **当前分支**：`main`（PR #9–#22 均已合入；最新 PR #22 Phase 7 本地替代试点 Pilot-D 合入 `7688594`，云端 CI run `53129790161` 6/6 通过；**架构复审落实计划与 P0-01 基线复测完成（2027-01-02，基线提交 `5eac0cc`）：全量 87 文件 / 412 条 / 0 skipped、lines 93.11%、13 迁移、镜像 552 MB；计划见 `docs/development/v0.1-review-action-plan.md`，报告见 `docs/development/audit-baseline-report.md`；NAS 隔离生产 Compose 部署验证通过（D3），见 `docs/development/nas-deployment-smoke-report.md`；v0.1 复审 Sprint 1–2 完成（G1/G2 可观测性与告警、G3 KPI 1.1、D2 preflight、C4 安全小项；B1–B5 多 Worker/Fencing 与 Agent 崩溃恢复、D1 责任矩阵、E1 ADR-0022 草案），见 `observability-closure-report.md`、`reliability-closure-report.md`、`pilot-preflight.md`、`pilot-readiness-checklist.md`**）
> **当前阶段**：M5 与收口 → M6 DefectCase（`ff86fd6`）→ **Phase 2 最小控制台与一键演示完成（D-03：3 页面控制台、`pnpm demo:up`、浏览器黄金路径冒烟、首轮 dogfood 记录；`docs/development/console-demo-plan.md`）** → 远端仓库 `wx4766/relayforge` 与 GitHub Actions CI 首次真实运行通过（P1-01）→ **P2.5 可用性/trace 补丁 + M7 核心闭环（Patch / Verification / Merge Authorization，见 `p25-m7-implementation-record.md`）** → **M7 真实 GitHub dogfood 通过（`dogfood-notes.md` Round 2/3）** → **架构师审视整改 Round 1（Phase 0 基线/威胁模型 + Phase 1 全部 P0 + Phase 2 核心 P1；见 `security-hardening-baseline.md` / `security-hardening-implementation-record.md`）** → **安全加固 Round 2（RF-008 收尾 + RF-011 Engineering SDK + RF-012 SQLite Outbox + RF-013 Runner Attestation；见 `security-hardening-round2.md`）** → **RF-014 OpenTelemetry traces/metrics（Span/指标/采集告警，见 `rf-014-opentelemetry.md`）** → **Phase 4 生产就绪（RF-015 真实 S3/公网 Webhook、RF-016 备份恢复与故障注入、部署打包；见 `phase4-production-readiness.md` / `production-deployment.md`）** → **RF-017 非实现方独立安全复核签署（15/15 通过；PR #8）** → **前端行业级重构（设计系统/双主题/组件库/命令面板/§16 全部治理页面/19 张截图）** → **前后端联调与 BUG 修复（PR #12，78 条断言）** → **v0.1.0 发布准备（P0：端到端联调进 CI、RF-017 五条尾项、可信 Runner + 强制 Attestation、ADR-0021、发布工作流/镜像/SBOM/签名）** → **PR #13 合入 `a9cefab`，云端 CI run `52989226283` 6/6 通过（`quality`/`migration`/`authorization`/`e2e`/`image`/`audit`），`v0.1.0` 已发布（tag `v0.1.0`，Release run `52990331753`）** → **P1-1 规模基准（100 Agents 实测）完成** → **P1-2 Agent Eval 九套（M8-04）完成；PR #14 合入 `5dbe563`，云端 CI run `52994385819` 6/6 通过** → **P1-3 KPI 指标报告（11 项，只读 SQL + 基线归档）完成；PR #15 合入 `5dc6540`，云端 CI run `52996752016` 6/6 通过** → **P1-4 运维闭环（DLQ 重放 + 定时备份/异地归档 + Collector overlay + 运维手册）完成；PR #16 合入 `f539e27`，云端 CI run `53000340620` 6/6 通过** → **P1-5 真实生产 Compose 部署演练完成（修复 F1/F2/F4 三处缺陷）；PR #17 合入 `a39e56a`，云端 CI run `53098679956` 6/6 通过** → **RF-018 IT Incident Pack（Phase 5）完成（第二领域验证 ACK 通用性，零核心改动）；PR #18 合入 `7b0348f`，云端 CI run `53101119217` 6/6 通过** → **RF-020 开源 v0.1 发布门禁（Phase 6）完成；PR #20 合入 `dd11a0f`，云端 CI run `53106322469` 6/6 通过；RF-001–RF-020 全部关闭** → **Phase 7 试点就绪（P7-0：OBS-02 收口、KPI 基线对比、试点计划）；PR #21 合入 `32a7287`，云端 CI run `53114087105` 6/6 通过；试点启动待 E1–E7 外部条件** → **Phase 7 本地替代试点 Pilot-D（E1–E7 本地映射：生产 nginx TLS/s3mock/GitHub 桩/合成 git 夹具/3 人类+3 异构 Agent/独立库/仅出站轮询）完成：7 案件闭环、7/7 安全探针、6 类故障注入、13 条告警、审计 527 条、备份恢复演练、浏览器 15/15、修复 2 个真实缺陷；PR #22 合入 `7688594`，云端 CI run `53129790161` 6/6 通过**
> **维护规则**：每轮迭代结束更新本表；未验证的能力一律不得标 ✅。

## 状态图例

| 符号 | 含义 |
|---|---|
| ✅ | 已完成并有可复现的验证证据（命令输出 / 测试计数） |
| 🟡 | 进行中（有已落地部分，未全部验收） |
| ⬜ | 未开始 |
| ⛔ | 等待人类决策后才能继续 |

## 1. 总览

| 里程碑 | 目标 | 状态 | 可验证证据 | 下一步 |
|---|---|---|---|---|
| **M0 工程基线** | Monorepo、CI、AGENTS.md、ADR-0001~0020、测试/迁移/安全检查设施 | ✅ | `pnpm check`、`pnpm build` | — |
| **M1 ACK Foundation** | 身份认证、组织/项目/团队、成员与 RBAC/ACL、跨租户越权基线 | ✅ | 提交 `696ae87` + `6a39816`；全量 101 条测试（当时） | — |
| **M2 ACK Collaboration** | Agent Registry、会话、频道/公告、消息/线程 | ✅ | 提交 `7f66333` + `8d7074e`；合入 `main` `2dab08d`；全量 141 条测试 | — |
| **M2.5 收口** | 审计发现的契约/文档/门禁缺口 | ✅ | 81 操作 `x-ack-*` 元数据 + 端点目录；授权脚本支持多控制器；权限目录/索引/前端文案修正 | — |
| **M3 Reliable Delivery** | Outbox/Inbox、Delivery/Receipt、重试/DLQ、幂等键、Connector SDK、公告异步 Fan-out | ✅ | 28 文件 166 条测试；迁移 4 条/28 表；OpenAPI 81 操作；Connector CLI 实跑；合入 `main` `fcb60ff` | 补全项见 §4 |
| **M4 Durable Work** | WorkItem、Execution/Lease/Fencing、Collaboration Session、Workflow/Decision | ✅ | 33 文件 182 条测试（含加固）；迁移 5 条/35 表；OpenAPI 111 操作；权限扩展获批；合入 `main` `f835c8d` | — |
| **测试加固（M4 后）** | 覆盖率门禁、防跳过门禁、worker 进程级测试、10–12 并发强化、修复 dev/worker 启动脚本 | ✅ | 33 文件 182 条；覆盖率 lines 92.32% / statements 91.04% / functions 97.04% / branches 80.73%；`pnpm test:ci` 0 skipped；合入 `main` `9290025` | — |
| **M5 Evidence** | Artifact 元数据/ACL/Provenance、对象存储、短期访问 URL、消息真实引用 | ✅ | 36 文件 203 条（0 skipped）；117 操作 / 85 path / 88 Schema；迁移 6 条/36 表/39 权限/78 映射；ACL 资源类型 `artifact`；真实 S3 兼容冒烟通过；权限扩展获批；合入 `main` `788a2c2` | — |
| **M6 Engineering Pack** | DefectCase 状态机、证据协作、定性、根因分析 | ✅ | 40 文件 227 条（0 skipped）；124 操作 / 90 path / 96 Schema；迁移 7 条/38 表/43 权限/87 映射；6 个领域消息 Schema；E2E 黄金路径通过；专家自审 R6-07–R6-13；D-06 获批；合入 `main` `ff86fd6` | — |
| **Phase 2 控制台与演示（D-03）** | 3 页面控制台（工作台/DefectCase 详情/审批中心）、一键 demo、浏览器黄金路径、自用记录 | ✅ | 44 文件 238 条（+11 前端单测，0 skipped）；`pnpm demo:up` 全新数据卷实跑；`console-smoke.mjs` 真实 Chromium 走通并 12 张截图零控制台错误；`console-demo-plan.md` / `dogfood-notes.md`；`github.com/wx4766/relayforge`（private）建仓，PR #1 CI 4/4 通过 | M7 按 dogfood 输入启动 |
| **前端行业级重构（Console Rebuild）** | 设计系统与亮/暗双主题、组件库、命令面板、错误边界、响应式、可读主体名、§16 全部治理页面 | ✅ | 15 页面 / `styles/` 4 层 tokens / `components/ui/` 组件库 / `useAsyncData` 缓存轮询 / `usePrincipalDirectory`；`demo:smoke` 真实 Chromium 全链路 **19 张截图、0 控制台错误**；前端单测 5 文件 / 15 条；全量 **67 文件 / 350 条 / 0 skipped**，覆盖率 lines 92.92% / stmts 91.51% / funcs 97.60% / branches 82.13% | 生产环境 SSE 推送（可选增强） |
| **P2.5 可用性补丁** | 组织与成员入口、审批/详情轮询、结构化审计、描述清空、trace_id 透传 | ✅ | 控制台 `#/setup`；`p25-observability` 2 条集成测试；`test:ci` 全量通过 | — |
| **M7 End-to-End（核心闭环）** | PatchProposal、独立 VerificationRun（结构化测试报告）、Merge Authorization 快照 + GitHub required commit status + Webhook | ✅ 实施 + 真实 GitHub dogfood 通过 | 领域 `patch.ts` + 14 条单测；`patches.integration.test.ts` 6 条；全量 47 文件/263 条/0 skipped，覆盖率 lines 91.84%；迁移 8 条/41 表/50 权限/103 映射；OpenAPI 132 操作；控制台补丁面板；**真实 dogfood**：`wx4766/relayforge-dogfood` PR #1，审批前 merge HTTP 405 / PR blocked，批准后 commit status success → merge `7060ba9b` → 签名 webhook → `MERGED`（见 `dogfood-notes.md` Round 2） | M8 生产化（真实 S3/部署/可观测/安全） |
| **安全加固 Phase 0–2（架构师审视 Round 1）** | 证据不可变、GitHub PR 快照绑定、未授权合并分离、测试报告语义、租约令牌围栏、双权限审批、关键命令幂等、Inbox SQL 游标、分布式限流、工程 CLI | ✅ P0 全部 + P1 核心 | **52 文件 / 289 条 / 0 skipped**（+26 条）；覆盖率 lines 91.67% / stmts 90.19% / funcs 97.24% / branches 80.68%；迁移 10 条/42 表/50 权限/5 角色/103 映射；`test:migration` 干净库通过；`build`、`format`、`lint`、`typecheck`、`test:arch`、`check:secrets`、`check:authz`、`check:api-docs` 通过；详见 `security-hardening-implementation-record.md` | Phase 3–4：SQLite outbox、Attestation、OTel、真实 S3/公网 Webhook、备份恢复、独立审查 |
| **安全加固 Round 2（RF-008/011/012/013）** | Session/Workflow 幂等收尾、`@relayforge/engineering-sdk`、ACK SQLite 持久化 Outbox、Trusted Runner Attestation | ✅ | **54 文件 / 303 条 / 0 skipped**；覆盖率 lines 91.77% / stmts 90.35% / funcs 97.36% / branches 80.77%；迁移 11 条/42 表/50 权限/5 角色/103 映射；`docs/development/security-hardening-round2.md` | Phase 4：真实 S3/公网 Webhook、备份恢复、Docker 部署、独立审查 |
| **RF-014 OpenTelemetry traces/metrics** | OTel 最小闭环：HTTP/消息/投递/WorkItem/Execution/Artifact/Verification/Decision/GitHub 的 Span 与核心指标；API↔Worker↔Agent 关联；Collector 与告警规则 | ✅ | **57 文件 / 319 条 / 0 skipped**（+3 文件 / +16 条）；覆盖率 lines 92.34% / stmts 90.97% / funcs 97.58% / branches 81.68%；`docs/development/rf-014-opentelemetry.md`；`deploy/observability/*` | — |
| **Phase 4 生产就绪（RF-015/016 + 部署打包）** | 真实 S3（Versioning/Copy）+ 真实 GitHub/公网 Webhook dogfood、健康探针、工件上传恢复与过期清扫、受控密文与结构化日志、备份恢复演练与故障注入、Docker/Compose/TLS 部署包 | ✅ | 真实 S3 `s3-real-smoke.mjs` PASSED；dogfood Round 3（PR #2 → `MERGED` + Webhook 审计完整）；恢复演练 44 表/12 迁移/264 行一致 + 真实 S3 工件下载；12 迁移 / 137 路由 / 137 操作；`docs/development/phase4-production-readiness.md`、`production-deployment.md` | Phase 5（RF-018 Incident Pack） |
| **前后端联调与 BUG 修复（PR #12）** | 真实 Chromium + REST 联调套件，修复页面/接口/枚举/权限提示/排序/Agent 续期等真实 BUG | ✅ | `scripts/console-integration.mjs` 15 步 / 78 条断言全过；`demo:smoke` 19 张截图 0 控制台错误；全量 67 文件 / 350 条 / 0 skipped；PR #12 合入 `d65d964` | 联调纳入 CI |
| **v0.1.0 发布准备（P0）** | 端到端联调进 CI、RF-017 五条尾项、可信 Runner 与强制 Attestation、GitHub PAT 单租户 ADR、镜像/SBOM/签名/Release 工作流 | ✅ 已合入并发布 | PR #13 合入 `a9cefab`；云端 CI run `52989226283` **6/6 通过**（`e2e` 78 断言真实 Chromium、`image` 生产镜像构建 2m9s 通过）；本地 `test:ci` 69 文件 / 358 条 / 0 skipped（lines 92.90% / stmts 91.48% / funcs 97.61% / branches 82.20%）；`test:arch` 211 文件 / 7 规则；`check:secrets` 452 文件；`test:migration` 独立空库 PASSED；**`v0.1.0` tag 发布**：Release 工作流 run `52990331753` 通过（2m51s），镜像 `ghcr.io/wx4766/relayforge@sha256:ccd2774ed270813a91164f99b94c903e267c4765ca75c911791cfe9dc8d2b9da`、SPDX SBOM（547 包 / 4382 关系）、cosign keyless 验签实测通过、GitHub Release 已生成 | 进入 P1（规模基准 / Agent Eval / 运维闭环 / 真实主机演练）与 P2（Incident Pack / ACK 抽取 / 开源门禁） |
| **规模基准（M8-03）** | 几十至数百 Agent 第一阶段规模验证：在线/心跳、Inbox 拉取、消息分页、公告 Fan-out、Dispatcher 并发、DB 连接池、权限检查开销 | ✅ 100 Agents 实测 | 17/17 正确性检查通过、12,200 投递 0 死信；心跳全量 100 并发 p50 52–55ms（1,031–1,413 req/s）；Agent Inbox 全量并发拉取 200 请求 p95 433ms、0 错误；单会话 10,000 投递排空 73.0s（~137 deliveries/s，瓶颈为单 Worker 顺序消费）；公告受众快照 101 人、投递排除发布者（Inbox 增量 200）；DB 连接峰值 14/100；`scripts/scale-benchmark.mjs`、`docs/development/scale-benchmark.md`、`docs/development/scale-benchmark-results/20261231-100-agents.{md,json}` | 多 Worker/大群扇出优化按触发条件实施（见文档 §6） |
| **Agent Eval 九套（M8-04）** | `collaboration` / `handoff` / `evidence` / `decision` / `reliability` / `security` / `multi-agent-isolation` / `delivery` / `broadcast-audience` 对真实 Nest 应用 + PostgreSQL + Dispatcher 运行 | ✅ 9 文件 / 18 条全绿 | `tests/eval/` 九套 pack（`support.ts` 含 `establishCleanDeliveryBaseline` 零投递基线与真实工件上传辅助）；`vitest.config.ts` 纳入 `tests/eval/**/*.test.ts`；全量 `pnpm test:ci` **78 文件 / 376 条 / 0 skipped**，覆盖率 lines 92.96% / stmts 91.56% / funcs 97.71% / branches 82.31%；静态门禁全过（`format:check`、`lint`、`typecheck`、`test:arch` 211 文件、`check:secrets` 470 文件、`check:authz` 137 路由、`check:api-docs` 137 操作、`build`）；**PR #14 合入 `5dbe563`，云端 CI run `52994385819` 6/6 通过**（`quality` 5m32s、`authorization` 3m05s、`e2e` 2m06s、`image` 2m23s、`migration` 37s、`audit` 29s）；`tests/eval/README.md`、`testing-strategy.md` §M8 基线 | 进入 P1-3 KPI 指标与 P1-4 运维闭环 |
| **KPI 指标报告（P1-3）** | 愿景 §11 的 11 项产品成功指标：只读 SQL 口径、分子/分母、`no_data` 语义、Markdown/JSON 报告与基线归档 | ✅ 11 项 + 集成测试 2 条 | `scripts/kpi-report.mjs`（`BEGIN TRANSACTION READ ONLY`，`--project`/`--organization`/`--since`/`--until`/`--fail-on-violations`）；`package.json` 新增 `kpi:report`；`docs/development/kpi-metrics.md` 口径与局限；基线归档 `docs/development/kpi-baseline/20261231-{e2e-golden-path,scale-benchmark-100-agents}.{json,md}`（E2E：审计覆盖 21/21、投递 2/2、广播 1/1；100 Agents：投递 12,350/12,350、审计 321/321、广播 3/3）；`tests/integration/kpi-report.integration.test.ts` 2 条验证 11 项 key/SQL、`no_data`、未审计夹具工件识别、越权拒绝 target 0 与 exit 1；全量 `pnpm test:ci` **79 文件 / 378 条 / 0 skipped**，覆盖率 lines 92.96% / stmts 91.56% / funcs 97.71% / branches 82.31%；**PR #15 合入 `5dc6540`，云端 CI run `52996752016` 6/6 通过**（`quality` 4m39s、`authorization` 2m59s、`e2e` 1m59s、`image` 2m27s、`migration` 44s、`audit` 24s） | 进入 P1-4 运维闭环 |
| **运维闭环（P1-4）** | DLQ 列表/重放 API（人类专属 `ack.ops.manage`）、定时备份 + 异地归档、真实 Collector/Prometheus 生产 overlay、运维手册与 KPI 巡检 | ✅ PR #16 + 云端 CI 6/6 | `applications/.../ops/*`（`GET/POST /projects/:projectId/ops/dead-letters[/replay]`，`Idempotency-Key`、`status='DEAD_LETTER'` 围栏、逐条 `ops.dlq.replayed` 审计、`skipped` 原因）；`packages/ack-core` 新增 `ack.ops.manage`（`PROJECT_ADMIN` + `HUMAN_ONLY`）；迁移 `20261231120000_p1_ops_dlq_replay`（13 迁移 / 51 权限 / 5 角色 / 104 映射）；OpenAPI **139 操作**（2 路径 + 6 Schema），授权清单 **139 路由 = 9 公开 + 130 受保护（119 跨租户）**，端点目录同步；`tests/integration/ops-dlq.integration.test.ts` 5 条、`tests/integration/ops-scripts.test.ts` 3 条全绿；`deploy/backup/{backup-scheduled.sh,offsite-archive.sh,relayforge-backup.cron}`；`deploy/observability/{docker-compose.observability.yml,prometheus.yml,README.md}`（compose 合并校验通过）；`docs/development/ops-runbook.md`；全量 `pnpm test:ci` **81 文件 / 386 条 / 0 skipped**，覆盖率 lines 92.86% / stmts 91.48% / funcs 97.63% / branches 82.25%；`test:migration` 空库 PASSED（13 迁移 / 51 权限 / 5 角色 / 104 映射）；静态门禁全过（`format:check`、`lint`、`typecheck`、`test:arch` 215 文件、`check:secrets` 491 文件、`check:authz` 139 路由、`check:api-docs` 139 操作、`build`）；**PR #16 合入 `f539e27`，云端 CI run `53000340620` 6/6 通过**（`quality` 5m8s、`authorization` 2m51s、`image` 2m17s、`e2e` 2m13s、`migration` 36s、`audit` 21s） | P1-5 真实部署演练 → P2（RF-018 Incident Pack / RF-019 ACK 抽取 / RF-020 开源门禁） |
| **生产部署演练（P1-5）** | 真实构建生产镜像并启动生产 Compose 栈（TLS、Docker secrets、健康探针、dogfood 种子 + 浏览器黄金路径、DLQ 端点、备份→恢复→工件校验、异地归档）端到端演练与留证 | ✅ PR #17 + 云端 CI 6/6 | 镜像 `relayforge:prod-drill` 552 MB；栈 `postgres healthy / migrate exit 0（13 迁移）/ api healthy / worker Up / nginx Up`；TLS 1.2/1.3 + TLS 1.1 拒绝 + HSTS/安全头；`/health/ready`、`/health/dependencies`（`objectStorage.versioning=Enabled`）、`/health/worker` 均 ok；`demo-seed` 经 TLS 建 项目/Agent/会话/工件/Case/Decision（审计 15 条，浏览器流程后 37 条）；浏览器黄金路径 `PASS`（20 截图）；`GET .../ops/dead-letters` 200；`backup-restore-drill` **DRILL PASSED**（44 表 / 13 迁移 / 261 行；dump 173,615 B / sha256 `1488c39c…6278` / tocEntries 388；恢复一致、迁移幂等、WorkItem 读写、工件 `demo-checkout-error.log` 229 B 摘要匹配）；异地归档 `verified=1`；修复 **F1** 密文属主/权限（`chown 1000:1000` + `chmod 440`）、**F2** worker 健康检查（`healthcheck: disable`）与 **F4** 密钥扫描非全局正则死循环 OOM（`scripts/check-secrets.mjs` + 单测 4 条），`console-smoke.mjs` 增加 `SMOKE_IGNORE_HTTPS`/`SMOKE_CHROMIUM_ARGS`；全量 `pnpm test:ci` **82 文件 / 390 条 / 0 skipped**，覆盖率 lines 92.92% / stmts 91.53% / funcs 97.73% / branches 82.33%；`check:secrets` 466 文件通过；记录 `docs/development/p1-5-production-compose-drill.md`；**PR #17 合入 `a39e56a`，云端 CI run `53098679956` 6/6 通过**（`quality` 4m7s、`authorization` 3m23s、`image` 2m19s、`e2e` 2m15s、`migration` 38s、`audit` 16s） | P2（RF-018 Incident Pack → RF-019 ACK 运行时抽取 → RF-020 开源门禁） |
| **RF-018 IT Incident Pack（Phase 5）** | 用轻量 IT 事故领域包（不改 ACK 核心、零新增表）验证 ACK 原语通用性 | ✅ PR #18 + 云端 CI 6/6 | `domain-packs/it-incident/`（`domain-pack.yaml` 4 个消息契约 / 2 个通用 Workflow / 1 个通用 Decision / 3 个 Artifact 类型、`migrations.namespace: none`、`extensibility` 三项 0；`schemas/messages.ts` 4 个闭合校验器）；5 条真实事故 Eval（检测分诊与 Schema Registry、证据不可变 T-01、租约 fencing、独立人类审批门、跨团队隔离与 DLQ 恢复）+ 3 条契约/边界单测；全量 `pnpm test:ci` **84 文件 / 398 条 / 0 skipped**（+2 / +8），覆盖率 lines 92.92% / stmts 91.53% / funcs 97.73% / branches 82.33%；记录 `docs/development/rf-018-incident-pack.md`；**PR #18 合入 `7b0348f`，云端 CI run `53101119217` 6/6 通过**（`quality` 5m40s、`authorization` 3m19s、`image` 2m3s、`e2e` 1m52s、`migration` 38s、`audit` 26s） | RF-019 ACK 运行时抽取 → RF-020 开源 v0.1 门禁 |
| **RF-019 ACK Runtime 抽取 + Q-08 分目录（Phase 6）** | 独立可复用 ACK 运行时包、Domain Pack Manifest/Registry、核心与领域迁移分目录 | ✅ PR #19 + 云端 CI 6/6 | `@relayforge/ack-runtime`（`primitives`/`manifest`/`registry`/`migrations`，7 条单测 lines 98.48%）；宿主 3 处真实消费（SchemaRegistry / PolicyService / backoff）；2 个 Pack Manifest 注册与契约对齐；13 迁移拆为核心 10 + 工程领域 3（含 `p1_runner_attestation` 跨边界归位），`scripts/migrate-all.mjs` 双向边界校验 + 全局时间序 + 工作区/生产镜像双布局兼容；`test:migration` 13 迁移 / 44 表 / 51 权限 + 幂等，类生产镜像迁移 13/44 幂等；全量 `pnpm test:ci` **86 文件 / 408 条 / 0 skipped**（+2 / +10），lines 93.01% / stmts 91.65% / funcs 97.69% / branches 82.71%；`docs/development/rf-019-ack-runtime-extraction.md`；**PR #19 合入 `b5ee029`，云端 CI run `53104478231` 6/6 通过**（`quality` 4m11s、`authorization` 3m23s、`image` 2m10s、`e2e` 1m49s、`migration` 34s、`audit` 19s） | RF-020 开源 v0.1 门禁 |
| **Phase 7 试点就绪（P7-0）** | 试点前补齐可观测缺口、价值度量对比能力与可执行试点计划 | ✅ PR #21 + 云端 CI 6/6 | OBS-02 收口：`relayforge.agent.online` / `relayforge.work_items{status}` / `relayforge.executions{status}` 三个 gauge 与 `relayforge.work_item.closures{outcome}` / `relayforge.execution.completions{outcome}` 两个计数（work-items / executions 服务埋点），告警规则 10→13；KPI 报告新增 `--baseline` 基线对比（JSON/Markdown/stdout 的 `baselineValue` / `delta`）；`docs/development/phase7-pilot-plan.md` 明确试点范围、E1–E7 外部条件、10 步场景、KPI 成功/终止标准与报告模板；全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**，lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%；`check:secrets` 489 文件、`test:arch` 221 文件、`check:authz` 139、`check:api-docs` 139、`check:release` 全过；**PR #21 合入 `32a7287`，云端 CI run `53114087105` 6/6 通过**（`quality` 5m42s、`authorization` 3m18s、`image` 2m41s、`e2e` 2m9s、`migration` 36s、`audit` 28s） | 启动 Phase 7 需人类确认 E1–E7 外部条件（`docs/development/phase7-pilot-plan.md` §3）；确认后按 P7-0 桌面演练 → P7-1 基线 → P7-2 运行 → P7-3 评估执行 |
| **Phase 7 本地替代试点（Pilot-D）** | 在 E1–E7 外部条件未就绪时，用本地可掌握资源完整演练试点：7 类缺陷案件、故障注入、安全探针、可观测性、一致性/备份恢复、浏览器端到端与 KPI 对比 | ✅ PR #22 + 云端 CI 6/6 | `docs/development/pilot-test-plan.md`（方案）、`docs/development/pilot/pilot-report-local.md`（报告）、`docs/development/pilot/pilot-kpi.{json,md}` + `baseline-kpi.json`、`docs/development/pilot/inbox-metric-defect-evidence.json`、`scripts/pilot/`（`stack.mjs`/`setup.mjs`/`run.mjs`/`stubs.mjs`/`browser-check.py` + 3 异构 Agent）、`docs/assets/pilot/*.png` 15 张截图；7 案件全部闭环（P-01/02/03/04 MERGED、P-05 审批 REJECTED 工作项 CANCELLED、P-06 NOT_A_DEFECT、P-07 DUPLICATE；P-03 v1 FAILED→SUPERSEDED→v2 PASSED）；安全探针 7/7、跨项目越权 0（KPI `cross_project_unauthorized_events=0`）；故障：Worker SIGKILL 恢复 4635ms、Agent 离线判定 7675ms/恢复 10004ms、S3 中断上传被拒恢复 60ms、GitHub 429/503 均 502 fail-closed 后恢复；13 条告警规则加载、活动告警 `RelayForgeGitHubRateLimited(firing)`、OTLP traces 234 次/2,579,187 B、Inbox gauge 0；审计 527 条/31 类动作/关键动作 8/8；备份恢复 exit 0（44 表/13 迁移/1976 行，`pilot-s3-recovery.log` 49 B sha256 校验，`DRILL_VERIFY_ARTIFACT_ID`）；浏览器 15 视图 15/15、0 console/page error；KPI：分类准确率 100% (7/7)、证据可追溯 100% (15/15)、Agent 交接 100% (7/7)、完成率 57.14% (4/7)、人工干预比 41.38% (12/29，基线 100%)、投递成功 100% (335/335)、审计覆盖 100% (127/127)；**修复 2 个真实缺陷**：① 3 条告警规则引用 ObservableGauge 缺 `_ratio` 后缀；② Inbox 指标与 `/health/worker` 将人类收件箱计入 PENDING（只读 ack/process 仅 AGENT），改为仅 `recipient.kind=AGENT` 并在 `ObservabilityService` 构造时注册指标；全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**，lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%；`check:secrets` 508 文件、`test:arch` 221 文件、`check:authz` 139、`check:api-docs` 139、`check:release` 全过；**PR #22 合入 `7688594`，云端 CI run `53129790161` 6/6 通过**（`quality` 5m26s、`authorization` 2m34s、`e2e` 2m10s、`image` 1m35s、`migration` 43s、`audit` 19s） | 真实试点仍待人类确认 E1–E7 外部条件（`docs/development/phase7-pilot-plan.md` §3）；Pilot-D 暴露的 s3mock 内存存储与 `increase()` 首次增量语义局限见报告 §8 |
| **内网试点启动标准与剩余任务收口（#48/#49/#50，2027-01-02）** | 关闭告警首次增量漏报、故障恢复率 KPI 真实样本、产出内网试点启动标准与执行包（含 preflight intranet profile） | ✅ 工程侧 IS-1–IS-7 达成；现场 S1–S6 ⬜ 待填 | 告警零值预注册覆盖全部 `increase()` 计数（`metrics-alert-priming.test.ts` 3 条 + `promtool` 规则测试），Pilot-D 复跑中 `RelayForgeGitHubRateLimited` / `RelayForgeVerificationFailures` 首次增量即 firing；`run.mjs` 新增 `deliveryRetryFaultDrill`（PostgreSQL `BEFORE INSERT` 触发器注入一次瞬时 `inbox_entries` 写入失败，先 `RETRY` 后重试送达、无死信），`fault_recovery_rate=100% (1/1, basis=delivery)`；复跑 7 案件 / 15 项 KPI（平均协作耗时 1.96 s）/ 审计 535 条 / 备份恢复 1970 行 / 浏览器 15/15；`preflight.mjs` 支持 `--profile intranet` + `--tls-self-signed-ack` / `--github-disabled-ack`（`preflight.json` schema 1.1，单测 9 条，本地等价演练 7/7 PASS + 2 项负向对照）；`docs/development/intranet-pilot-start-standard.md`、`docs/development/pilot-execution-handbook.md`、`docs/development/pilot/intranet-preflight-rehearsal.json`；当前全量验证数字见 `intranet-pilot-start-standard.md` §2 IS-1 | 现场门槛 S1–S6 / E1–E7 由内网责任人执行并以 `preflight.json` 判定（当前 ⬜ 待现场填写）；F2 仍阻塞于真实 Runtime 凭据与出网授权 |
| **RF-020 开源 v0.1 发布门禁（Phase 6）** | 发布清单 + 社区/法务/SBOM/签名自动化门禁，纳入 CI 与 `check` 链 | ✅ PR #20 + 云端 CI 6/6 | `docs/releases/v0.1.0-manifest.json`、`scripts/check-release.mjs`（`pnpm check:release` 纳入 `check` 与 CI quality）、`tests/unit/check-release.test.ts` 2 条（CLI + 4 类漂移负例）、`release.yml` 增加 `cosign verify` 自检与清单附件、`docs/releases/v0.1.0.md` 同步演进基线；发布基线 tag `v0.1.0` / Release run `52990331753`（SBOM 547 包 + cosign keyless 实测通过）；全量 `pnpm test:ci` **87 文件 / 410 条 / 0 skipped**（+1 / +2），lines 93.07% / stmts 91.71% / funcs 97.78% / branches 82.79%；`docs/development/rf-020-open-source-release-gate.md`；**PR #20 合入 `dd11a0f`，云端 CI run `53106322469` 6/6 通过**（`quality` 5m9s、`authorization` 2m31s、`image` 1m56s、`e2e` 1m40s、`migration` 39s、`audit` 18s） | 路线图 RF-001–RF-020 收口完成；后续 Phase 7 小范围真实试点与价值度量 |
| **RF-017 独立安全审查** | 非实现方对照威胁模型与不变量复核 RF-001–RF-016 与部署包 | ✅ | **结论「通过」（15/15，无 Critical/High）**；审查提交 `631c045`，2026-12-31 由未参与实现的独立复核人签署 `docs/development/rf-017-review-pack.md` §5；复核重跑 `test:ci` 66 文件 / 346 条 / 0 skipped、`test:migration` 独立空库 PASSED、全部静态门禁通过；附 5 条非阻断改进建议（审批策略 TOCTOU、finalize 补偿复核、restore 侧车缺失 fail-closed、sync 发布使用实时 PR 值、S3 历史版本保留策略） | 将上述建议纳入后续加固 |
| **v0.1 架构复审与 P0-01 基线复测（2027-01-02）** | 对复审报告做事实校准并排定落实计划；在干净环境复测 v0.1 基线 | 🟡 计划完成 + P0-01 基线通过（87/412/0 skipped）；B–H 待推进 | `docs/development/v0.1-review-action-plan.md`（A–H 工作流、Gate、NAS 任务书）、`docs/development/audit-baseline-report.md`（`pnpm check` 629s、`test:ci` 606s、87 文件 / 412 条 / 0 skipped、lines 93.11%、13 迁移 / 51 权限幂等、镜像 552 MB `sha256:4e949520…`；Compose 冒烟受沙箱 9.8 GB Docker 盘限制转 NAS 演练） | ① G2/G1/G3（告警零值预注册、可观测性支持矩阵、KPI 口径修正）；② B1/B2 多 Worker/Fencing；③ OLDPC WorkBuddy 执行 D3 NAS 部署演练；④ 后续 B3/C/E/F |
| **NAS 隔离生产 Compose 部署验证（D3）** | 在 fnOS NAS 以隔离项目 `relayforge-smoke` 验证生产镜像、Compose 编排、迁移、TLS、健康探针、对象存储版本化、浏览器端到端与备份恢复，不触碰既有资源 | ✅ 通过（局域网自签证书演练；非真实试点） | `docs/development/nas-deployment-smoke-report.md`：`main@ac23824f`；6 容器（migrate Exited 0、postgres/api healthy、worker/nginx/minio Up）；四探针 200；TLS 1.2/1.3 + 安全头 + TLS 1.1 拒绝；MinIO 独立 + versioning Enabled，方案 A（S3 over TLS）后 `console-smoke` PASS（rc=0，19 截图，0 console/page error）；备份恢复 44 表逐表 0 差异；`down` 保留 2 卷与证据目录；已记录 S3 端点须 HTTPS + 浏览器可达并补部署文档；`preflight.mjs` 待 D2 | 真实试点 E1–E7 仍待确认；D2 preflight 收尾；C4 安全加固（移除 `X-Powered-By`） |
| **v0.1 复审 Sprint 4（C1–C3 安全专项，2027-01-02）** | 威胁模型更新、安全关键路径正/负向回归、非实现方独立复核签署 | ✅ 完成（L1 工程门槛全关闭） | `docs/development/threat-model-v0.1.md`（T-01–T-17）；`security-regression-report.md`（Critical/High 0，签署）；新增 `tests/unit/github-allowlist.test.ts`（2）与 `patches.integration.test.ts` Webhook 乱序负向用例；全量 `test:ci` **95 文件 / 441 条 / 0 skipped**（lines 93.12%） | S5：E2–E4 ACK Host（ADR-0022 待批准）、F1–F3 异构 Runtime/Capability；S6：E1–E7 外部条件就绪后真实试点 |
| **v0.1 复审 Sprint 2（B1–B5/D1/E1，2027-01-02）** | 2/4/8 Worker 压测与 Fencing 负向测试、Agent 生命周期协议、等待审批崩溃恢复三路径、E1–E7 责任矩阵、ACK 抽取 ADR 草案 | ✅ 完成（C1–C3/E2–E4/F/H 待推进） | `docs/development/reliability-closure-report.md`（12/12 阶段 0 DLQ/0 重复 Inbox；SIGKILL 恢复 60,684ms→1,545ms；DB 短断最坏 15,878ms；DB 峰值连接 14/17/26）；`tests/reliability/multi-worker-fencing.reliability.test.ts`（4）与 `agent-lifecycle-contract.reliability.test.ts`（3）；`agent-approval-crash-recovery.mjs` 三路径各 16/16；`pilot-readiness-checklist.md`；`ADR-0022-ack-server-extraction-scope.md`（Proposed）；全量 `test:ci` **94 文件 / 438 条 / 0 skipped**（lines 93.08%） | S4：C1–C3 安全回归与独立签署；E2 抽取待 ADR 批准 |
| **v0.1 复审 Sprint 1（G1/G2/G3/D2/C4，2027-01-02）** | 可观测性闭环与支持矩阵、告警零值预注册、KPI 口径修正（schema 1.1，15 项）、预检脚本收尾、安全小项 | ✅ 完成（B/C/E/F/H 待推进） | `docs/development/observability-closure-report.md`（Collector logs 管线、`promtool` 单次/持续/恢复、真实管道 sink `traces=2 logs=2`、单次未授权合并 firing、smoke 4/0、高基数审计无 ID/PII）；`scripts/kpi-report.mjs` 15 项秒级/拆分（集成测试 4 条）；`scripts/pilot/preflight.mjs` + 8 单测 + 模拟 HTTPS dry-run 7/7 PASS（`pilot-preflight.md`）；`x-powered-by` 关闭 + 依赖/Prisma 告警复核（`c4-hardening-notes.md`）；全量 `test:ci` **90 文件 / 427 条 / 0 skipped**（lines 93.12%） | M8 后续：B1–B5 多 Worker/Agent 恢复；C1–C3 安全复核签署 |
| **M8 Hardening** | 安全/可靠性/规模测试、Agent Eval、RLS、OTel | 🟡 已推进（Round 1–2 + RF-014 + Phase 4 生产化/故障注入 + RF-017 独立复核 + 规模基准 100 Agents + Agent Eval 九套） | 见上行 | Phase 5（Incident Pack / 运维闭环 / 开源门禁） |
| **M9 Extraction** | Domain Pack Manifest、Contract Registry、第二领域验证、发布 | ✅ RF-018/019/020 已合入 | `@relayforge/ack-runtime` + 2 个 Domain Pack Manifest + Q-08 分目录 + `pnpm check:release` + `docs/development/rf-020-open-source-release-gate.md` |

**全局门禁基线（2026-12-27 Phase 2 实跑）**：`pnpm check` 通过（无 DB：110 passed / 128 skipped；22 文件通过 / 22 跳过）；全量 `pnpm test:ci` 通过（`44 files / 238 tests passed`，0 skipped；覆盖率 lines 92.62%、statements 91.33%、functions 97.06%、branches 81.52%，阈值与 `scripts/check-test-results.mjs` 均通过）；`pnpm test:migration` PASSED（38 表、43/5/87 种子、7 条迁移记录、幂等重跑）；`pnpm build`、`pnpm check:audit`、`pnpm check:authz`（124 路由）、`pnpm check:api-docs`（124 操作）通过；`pnpm demo:up` + `scripts/console-smoke.mjs` 浏览器黄金路径通过（0 控制台错误，12 张截图）。**云端 CI 实跑（2026-12-28）**：首次 push 触发 run `52229065773` 暴露 2 个 CI 专属问题（Authorization job 缺 Prisma client；并发测试假设时序）并修复；PR #1 CI run `52231496769` 4/4 job 通过（Quality gates、Migration test、Authorization & cross-tenant security、Dependency vulnerability scan）。 **P2.5 + M7 本地门禁（2026-12-28）**：`pnpm test:ci` **47 文件 / 263 条 / 0 skipped**，覆盖率 lines 91.84% / statements 90.16% / functions 96.79% / branches 80.45%；`pnpm test:migration` PASSED（41 表 / 50 权限 / 5 角色 / 103 映射 / 8 迁移，幂等重跑）；`pnpm build`、`pnpm format:check`、`pnpm lint`、`pnpm check:authz`（132 路由）、`pnpm check:api-docs`（132 操作）通过。 **安全加固 Round 1（2026-12-29）**：`pnpm test:ci` **52 文件 / 289 条 / 0 skipped**，覆盖率 lines 91.67% / statements 90.19% / functions 97.24% / branches 80.68%；`pnpm test:migration` 在全新库 PASSED（10 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射，幂等重跑）；`pnpm build`、`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test:arch`、`pnpm check:secrets`、`pnpm check:authz`、`pnpm check:api-docs` 全部通过；PR #4 云端 CI run `52339204373` 4/4 通过（Quality gates / Migration test / Authorization & cross-tenant security / Audit）。 **安全加固 Round 2（2026-12-29）**：`pnpm test:ci` **54 文件 / 303 条 / 0 skipped**，覆盖率 lines 91.77% / statements 90.35% / functions 97.36% / branches 80.77%；`pnpm test:migration` 全新库 PASSED（11 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射）；`build`/`format:check`/`lint`/`typecheck`/`test:arch`/`check:secrets`/`check:authz`/`check:api-docs` 通过；PR #5 云端 CI run `52447278577` 4/4 通过。 **RF-014（2026-12-29）**：`pnpm test:ci` **57 文件 / 319 条 / 0 skipped**，覆盖率 lines 92.34% / statements 90.97% / functions 97.58% / branches 81.68%；`build`/`format:check`/`lint`/`typecheck`/`test:arch`/`check:secrets`/`check:authz`/`check:api-docs` 通过；无 schema 变更（11 迁移不变）；PR #6 云端 CI run `52554844166` **4/4 通过**。 **Phase 4（2026-12-30）**：`pnpm test:ci` **66 文件 / 346 条 / 0 skipped**（+9 文件 / +27 条），覆盖率 lines 92.99% / statements 91.57% / functions 97.70% / branches 82.21%；`pnpm test:migration` 独立空库 PASSED（12 迁移 / 50 权限 / 5 角色 / 103 映射）；`format:check`/`lint`/`typecheck`/`build`/`test:arch`（189 文件 / 7 规则）/`check:secrets`（397 文件）/`check:authz`（137 路由）/`check:api-docs`（137 操作）通过；生产镜像构建与容器冒烟通过（552MB、healthy、`/health/dependencies` ok）；nginx `-t` 通过；真实 S3 烟测与备份恢复演练 PASSED；PR #7 云端 CI run `52694776080` **4/4 通过**。 **RF-017 独立复核（2026-12-31）**：非实现方按审查包复核提交 `631c045`，重跑 `pnpm test:ci` **66 文件 / 346 条 / 0 skipped**（lines 92.92% / stmts 91.51% / funcs 97.60% / branches 82.13%）、`pnpm test:migration` 独立空库 PASSED（12 迁移、幂等重跑）、`format:check`/`lint`/`typecheck`/`test:arch`（189 文件 / 7 规则）/`check:secrets`（396 文件）/`check:authz`（137 路由）/`check:api-docs`（137 操作）全部通过；结论「通过」，见 `rf-017-review-pack.md` §5。 **前端行业级重构（2026-12-31）**：`pnpm test:ci` **67 文件 / 350 条 / 0 skipped**（+1 文件 / +4 条），覆盖率 lines 92.92% / stmts 91.51% / funcs 97.60% / branches 82.13%；`format:check`/`lint`/`typecheck`/`build`/`test:arch`（211 文件 / 7 规则）/`check:secrets`（424 文件）/`check:authz`（137 路由）/`check:api-docs`（137 操作）全部通过；`pnpm demo:up` + `pnpm demo:smoke` 真实 Chromium 走通全链路，19 张截图、0 控制台错误；无 schema 变更（12 迁移不变）。 **前后端联调（2026-12-31，PR #12 合入 `d65d964`）**：`scripts/console-integration.mjs` 15 步 / 78 条断言全过（本地复现 78/78），修复 10 类真实 BUG；`demo:smoke` 19 张截图 0 控制台错误；全量 67 文件 / 350 条 / 0 skipped。 **v0.1.0 发布准备（2026-12-31，PR #13 合入 `a9cefab`）**：`pnpm test:ci` **69 文件 / 358 条 / 0 skipped**（lines 92.90% / stmts 91.48% / funcs 97.61% / branches 82.20%）；`test:migration` 独立空库 PASSED（12 迁移、幂等重跑）；`format:check`/`lint`/`typecheck`/`build`/`test:arch`（211 文件 / 7 规则）/`check:secrets`（452 文件）/`check:authz`（137 路由）/`check:api-docs`（137 操作）通过；PR #13 云端 CI run `52989226283` **6/6 通过**（`quality`、`migration`、`authorization`、`e2e` 78 断言真实 Chromium + 证据 artifact 上传、`image` 生产镜像构建 2m9s、`audit`）。 **v0.1.0 发布（2026-12-31）**：tag `v0.1.0` → `2c6d236`；Release 工作流 run `52990331753` 通过（2m51s）；镜像 `ghcr.io/wx4766/relayforge:0.1.0` digest `sha256:ccd2774ed270813a91164f99b94c903e267c4765ca75c911791cfe9dc8d2b9da`；SBOM `relayforge-v0.1.0-sbom.spdx.json`（SPDX-2.3，547 包 / 4382 关系）；`cosign verify` 实测通过（keyless OIDC，Rekor 透明日志校验通过）；GitHub Release <https://github.com/wx4766/relayforge/releases/tag/v0.1.0>。 **规模基准（2026-12-31，M8-03）**：100 Agents 单机栈（5 vCPU / Node 22 / 单 API + 单 Worker + PG16），`scripts/scale-benchmark.mjs --agents 100` 17/17 正确性检查通过；12,200 次投递 0 死信；心跳全量 100 并发 1,031–1,413 req/s（p50 52–55ms）；Agent Inbox 全量并发拉取 200 请求 p95 433ms；单会话 100 条消息 → 10,000 投递排空 73.0s（~137 deliveries/s，单 Worker 瓶颈）；公告受众 101 人、Inbox 增量 200（排除发布者）；DB 峰值连接 14/100；`docs/development/scale-benchmark.md`。 **Agent Eval（2026-12-31，M8-04）**：`tests/eval/` 九套 pack **9 文件 / 18 条全绿**（真实 Nest 应用 + PostgreSQL + `DeliveryService.runOnce`）；全量 `pnpm test:ci` **78 文件 / 376 条 / 0 skipped**，覆盖率 lines 92.96% / statements 91.56% / functions 97.71% / branches 82.31%；`format:check`/`lint`/`typecheck`/`test:arch`（211 文件 / 7 规则）/`check:secrets`（470 文件）/`check:authz`（137 路由）/`check:api-docs`（137 操作）/`build` 全部通过；`tests/eval/README.md` 与 `testing-strategy.md` §M8 已更新；PR #14 合入 `5dbe563`，云端 CI run `52994385819` **6/6 通过**。 **KPI 指标报告（2026-12-31，P1-3）**：新增 `scripts/kpi-report.mjs`（11 项只读 SQL KPI，JSON 含实际 SQL、`no_data` 语义、`--fail-on-violations`）；`tests/integration/kpi-report.integration.test.ts` 2 条；基线报告归档 `docs/development/kpi-baseline/`（`relayforge_e2e` 黄金路径库：投递 2/2、广播 1/1、审计 21/21；`relayforge_bench` 100 Agents 库：投递 12,350/12,350、广播 3/3、审计 321/321，240 次越权拒绝均为压测故意探测）；全量 `pnpm test:ci` **79 文件 / 378 条 / 0 skipped**，覆盖率 lines 92.96% / statements 91.56% / functions 97.71% / branches 82.31%；`format:check`/`lint`/`typecheck` 通过；PR #15 合入 `5dc6540`，云端 CI run `52996752016` **6/6 通过**。


**P1-4 运维闭环本地基线（2026-12-31）**：`pnpm test:ci` **81 文件 / 386 条 / 0 skipped**；覆盖率 lines 92.86%（4422/4762）、statements 91.48%（4628/5059）、functions 97.63%（990/1014）、branches 82.25%（3026/3679）；`pnpm test:migration` 独立空库 PASSED（13 迁移 / 51 权限 / 5 角色 / 104 映射，幂等重跑）；`pnpm check:authz`（139 路由 = 9 公开 + 130 受保护）、`pnpm check:api-docs`（139 操作）、`pnpm test:arch`、`pnpm check:secrets`、`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm build` 全部通过；`docker compose -f docker-compose.prod.yml -f deploy/observability/docker-compose.observability.yml config` 合并校验通过。**云端 CI（2026-12-31）**：PR #16 run `53000340620` 6/6 通过（`quality` 5m8s、`authorization` 2m51s、`image` 2m17s、`e2e` 2m13s、`migration` 36s、`audit` 21s），PR 合并提交 `f539e27`。


**P7-0 基线（2027-01-01）**：全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**（+2 条：OBS-02 gauge/计数集成 + KPI `--baseline` 集成）；覆盖率 lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%；`check:secrets` 489 文件 / 5 规则；`test:arch` 221 文件 / 7 规则；`check:authz` 139 路由；`check:api-docs` 139 操作；`check:release` PASSED；告警规则 13 条（`deploy/observability/prometheus-alerts.yml`）；KPI 报告 `--baseline` 对比；试点计划见 `docs/development/phase7-pilot-plan.md`。

**Pilot-D 基线（2027-01-01）**：全量 `pnpm test:ci` **87 文件 / 412 条 / 0 skipped**；覆盖率 lines 93.11% / stmts 91.75% / funcs 97.8% / branches 82.84%；`check:secrets` 508 文件、`test:arch` 221 文件、`check:authz` 139 路由、`check:api-docs` 139 操作、`check:release` PASSED；本地试点栈（nginx TLS 5443 / s3mock 59000 / GitHub 桩 58001 / OTel Collector / Prometheus 59090 / PostgreSQL `relayforge_pilot`）实跑证据见 `docs/development/pilot/pilot-report-local.md` 与方案 `docs/development/pilot-test-plan.md`；修复 2 项真实缺陷（告警指标 `_ratio` 后缀、Inbox 人类收件箱过滤与启动注册指标）。

**v0.1 复审基线（2027-01-02，`5eac0cc`）**：`pnpm check` 629s、`pnpm build` 13s、`pnpm test:ci` 606s、`pnpm test:migration` 5s、`pnpm check:audit` 1s 全部退出 0；全量 **87 文件 / 412 条 / 0 skipped**；覆盖率 lines 93.11%（4588/4927）/ stmts 91.75%（4819/5252）/ funcs 97.8%（1025/1048）/ branches 82.84%（3163/3818）；`test:arch` 221 文件 / 7 规则、`check:secrets` 509 文件 / 5 规则、`check:authz` 139 路由（9 公开 / 130 受保护）、`check:api-docs` 139 操作、`check:release` PASSED；`test:migration` 13 迁移 / 51 权限 / 5 角色 / 104 授权幂等重跑；`check:audit` 3 moderate / 0 high；生产运行时镜像 `relayforge:baseline-5eac0cc` 552 MB（`sha256:4e949520…`）；Compose 冒烟因沙箱 Docker 数据盘（9.8 GB vfs）写满未能完成，转 `D3` NAS 演练；详见 `docs/development/audit-baseline-report.md`。

**NAS 隔离部署验证（2027-01-02，D3）**：OLDPC WorkBuddy 经 SSH 在 fnOS NAS 的隔离项目 `relayforge-smoke`（`/vol2/1000/docker/relayforge-smoke/`）完成生产 Compose 部署：`main@ac23824f`；6 容器（`migrate` Exited 0 / 13 迁移、`postgres`/`api` healthy、`worker`/`nginx`/`minio` Up）；四探针 200；TLS 1.2/1.3 verify=0 + HTTP/2 + 安全头 + TLS 1.1 拒绝；MinIO 独立卷 + versioning Enabled（21 条对象版本）；方案 A（S3 over TLS，仅 override 与 `.env`，未改产品代码）后 `console-smoke` PASS（rc=0，19 张截图，0 console/page error）；备份恢复 44 表逐表 `count(*)` 0 差异；清理 `compose down`（未加 `-v`）保留 2 个命名卷与目录，既有 13 容器/6 卷零改动；`preflight.mjs` 按授权跳过（待 D2）。详见 `docs/development/nas-deployment-smoke-report.md`。

**RF-020 基线（2027-01-01）**：全量 `pnpm test:ci` **87 文件 / 410 条 / 0 skipped**；覆盖率 lines 93.07% / stmts 91.71% / funcs 97.78% / branches 82.79%；`pnpm check:release` PASSED（v0.1.0 / 2 packs / 13 migrations / 7 community files）。

**RF-019 基线（2027-01-01）**：全量 `pnpm test:ci` **86 文件 / 408 条 / 0 skipped**；覆盖率 lines 93.01% / stmts 91.65% / funcs 97.69% / branches 82.71%；`test:migration` 13 迁移 / 44 表 / 51 权限；`check:secrets` 483 文件 / 5 规则；`test:arch` 221 文件 / 7 规则；`check:authz` 139 路由；`check:api-docs` 139 操作。

**RF-018 基线（2027-01-01）**：全量 `pnpm test:ci` **84 文件 / 398 条 / 0 skipped**；`check:secrets` 472 文件 / 5 规则；`test:arch` 215 文件 / 7 规则；`check:authz` 139 路由；`check:api-docs` 139 操作。

**P1-5 生产部署演练基线（2027-01-01）**：全量 `pnpm test:ci` **82 文件 / 390 条 / 0 skipped**；覆盖率 lines 92.92%（4425/4762）、statements 91.53%（4631/5059）、functions 97.73%（991/1014）、branches 82.33%（3029/3679）；`pnpm check:secrets` 466 文件 / 5 规则通过（忽略 gitignored 运行时目录）；`pnpm test:arch` 215 文件 / 7 规则；真实生产 Compose 演练证据见 `docs/development/p1-5-production-compose-drill.md`。

## 2. 现在盯这一屏（当前迭代清单）

| # | 事项 | 状态 | 验收标准 |
|---|---|---|---|
| A1 | OpenAPI 81 个操作补齐端点治理元数据（主体/权限/范围/幂等/审计/是否允许 Agent） | ✅ | 每个 operation 都有 `x-ack-*` 字段；端点治理契约测试与 `pnpm check:api-docs` 通过 |
| A2 | 授权覆盖脚本支持多控制器解析并验证 | ✅ | 同文件两个 `@Controller` 时正确解析并报缺失；`pnpm check:authz` 81 路由通过 |
| A3 | 文档索引、README、前端 M0 过期文案修正 | ✅ | `docs/README.md` 收录 M1/M2/M3 记录；前端文案改为 Phase 1 |
| A4 | 权限目录变更记录（M2 扩展留痕 + 后续变更需批准） | ✅ | `docs/development/permission-catalog.md` 记录 25 权限/5 角色/46 映射与变更流程 |
| A5 | 待决设计问题收敛（见 §6） | ⛔ | 需要老汪确认的项在 §6 标出 |
| B1 | M3 最小送达闭环（Outbox→Delivery→Inbox→Receipt） | ✅ | 消息与 Outbox 同事务；Dispatcher 租约可恢复；重复/回放事件不重复投递 |
| B2 | Idempotency-Key 幂等键 | ✅ | 消息/公告 5 个写接口支持；顺序/并发重放、请求体冲突 409；其余写接口待扩展 |
| B3 | 公告异步 Fan-out（按 AudienceSnapshot） | ✅ | 请求线程不等待受众；调度时二次校验；撤权主体不产生 Delivery |
| B4 | Reference Connector CLI 与金色路径 E2E | ✅ | 真实 HTTP 下完成 认证→轮询 Inbox→ack→process→发消息→心跳；CLI 子进程验证；离线缓冲与本地重放由 SDK 单测覆盖 |
| C1 | M4 Durable Work 核心薄切（WorkItem / Execution-Lease / Session / Workflow-Decision） | ✅ | 111 操作、35 表、36/5/72；深度评审 R4-01–R4-06 修复；M4 集成 7 / 契约 1 / 单元 6 |
| C2 | 测试加固（覆盖率、防跳过、worker 进程级、并发强化） | ✅ | `pnpm test:ci`：33 文件 182 条、0 skipped、覆盖率达标；修复 F-01 `dev`/`worker` 启动脚本；详见 `docs/development/test-hardening.md` |
| C3 | M5 Evidence 核心薄切（Artifact 元数据/ACL/Provenance、对象存储适配器、上传/下载/删除、消息真实引用） | ✅ | 117 操作；36 文件 203 条；迁移 36 表/39 权限/78 映射；S3 兼容端到端冒烟通过；评审 R5-01–R5-08 处理；详见 `docs/development/m5-implementation-record.md` |
| C4 | M5 后复盘收口：ADR-0018/0019/0020、勘误 #7–#12、D-02/D-03 关闭、SDK Artifact 上传、6 个创建类写接口幂等、跨项目 Artifact 引用用例、OBS 增补 | ✅ | 36 文件 208 条 0 skipped；一致性规则 R7；`pnpm check`（无 DB 91 passed / 117 skipped）、`test:ci`、`build`、`audit`、`migration` 通过（见提交） |
| C5 | M6 DefectCase 领域薄切（领域表/状态机/证据集/定性/6 领域消息 Schema/E2E 黄金路径） | ✅ | 40 文件 227 条 0 skipped；124 操作；38 表/43 权限/87 映射/7 迁移；`tests/e2e/defect-case-flow.e2e.test.ts` 通过；合并前专家自审 R6-07–R6-13；D-06 获批并合入 `main` |

## 3. M0–M2 已完成清单（验收留痕）

### M0 工程基线 ✅

- [x] pnpm workspace、TS strict、ESLint、Prettier、Docker Compose（PostgreSQL 16 + MinIO）
- [x] 目录：`packages/ack-{core,api,sdk,adapters}`、`applications/relayforge-engineering/{backend,frontend,domain,integrations}`、`tests/*`、`scripts/*`
- [x] `AGENTS.md`、`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`、`CODEOWNERS`、Issue/PR 模板、CI 四个 job
- [x] ADR-0001~0017 基线；架构边界 6 条规则、密钥扫描、契约/迁移/授权覆盖门禁

### M1 ACK Foundation ✅

- [x] M1-01 身份：Argon2id、HS256 JWT、刷新令牌轮换/重用检测、`tokenVersion` 即时撤销、Agent 一次性密钥
- [x] M1-02 工作区：Organization / Project / Team、成员关系、禁用、多组织规则
- [x] M1-03 授权：16 权限基线、5 系统角色、RBAC + 资源 ACL（默认拒绝/六步授权链/最后管理员保护）
- [x] M1-04 越权基线：双租户夹具、授权清单、逐路由 401/跨租户拒绝、状态零变更、CI `authorization` job
- [x] 评审 R-01~R-13 全部修复（`docs/development/m1-review.md`）

### M2 ACK Collaboration ✅

- [x] M2-01 Agent Registry：生命周期与 `presence.online` 分离、心跳、暂停/恢复/撤销
- [x] M2-02 Conversation：DIRECT/GROUP、成员管理、`joinedAt` 历史可见性
- [x] M2-03 Channel/Announcement：三种频道、成员与幂等订阅、受众快照冻结、更正重解析
- [x] M2-04 Message/Thread：统一信封、Schema Registry、未知 Schema 策略、append-only 触发器、单层线程、分页
- [x] 权限扩至 25 项 / 46 条映射；OpenAPI 77 操作 / 59 Schema；授权清单 73 受保护路由（65 跨租户）
- [x] 评审 R2-01~R2-10 全部修复（`docs/development/m2-review.md`）

## 4. M3 Reliable Delivery（进行中）

**设计约束**：ADR-0005（PostgreSQL Transactional Outbox、`SKIP LOCKED` Dispatcher、At-least-once、DLQ）、ADR-0006（Outbound-first Connector）、ADR-0010（`Idempotency-Key`）、ADR-0011（轮询必需 / SSE 可选 / WebSocket 延后）、ADR-0016（At-least-once + 幂等）。

**执行方式**：先薄切穿通，再补全。每个子项完成即更新状态。

| EPIC | 能力 | 薄切范围（先做） | 后补（不阻塞闭环） | 状态 |
|---|---|---|---|---|
| M3-01 | Outbox / Inbox / Dispatcher / 幂等 | ✅ 同事务 Outbox、`SKIP LOCKED`、Inbox、5 个消息/公告写接口幂等键；租约回收 | 🟡 其余写接口幂等、幂等记录清理、DLQ 运营重放 | 🟡 |
| M3-02 | Delivery / Receipt | ✅ 每接收方 Delivery、七态状态机、尝试计数、指数退避、DLQ、Delivery 查询与 Inbox 回执 | 更细粒度读取回执 | ✅ |
| M3-03 | Connector SDK | ✅ 认证/401 重认证、轮询、ack/process、发消息/回复（幂等键）、心跳、本地有限缓冲（Linux 验证） | Artifact 上传（M5 依赖）、多语言/打包分发 | 🟡 |
| M3-04 | 公告异步 Fan-out | ✅ 冻结快照异步 Fan-out、分块创建、调度时二次授权校验 | 速率限制、运营重放界面、进度聚合 | 🟡 |
| M3-05 | 参考 Connector CLI | ✅ CLI 真实进程 + 金色路径 E2E（真实 HTTP） | SSE 可选通知（ADR-0011 可选项） | ✅ |

**M3 验收要点**：消息与 Outbox 同事务；Dispatcher 崩溃可恢复；重复事件不重复创建业务副作用；投递/接收/处理状态分别可见；超限进 DLQ；不能向未授权主体创建 Delivery；请求线程不等待全部受众；Connector 无需平台入站访问。

## 4.1 M4 Durable Work（已完成并合入 `main` `f835c8d`）

**设计决定**：D-01 采用默认方案（Session 绑定专属 GROUP Conversation）；权限扩展提案 11 项权限 / 26 条角色映射 / `ack.decision.decide` 人类专属（待批准）。

| EPIC | 能力 | 已落地 | 后续/说明 | 状态 |
|---|---|---|---|---|
| M4-01 | WorkItem | 通用字段/优先级/负责人/`domainRef`（不透明 JSON）/状态机（终态保护、条件更新）/审计历史/过滤列表 | 列表分页、`Idempotency-Key` | ✅ |
| M4-02 | Execution / Lease / Fencing | 仅 Agent 启动、单活跃租约（行锁 + 部分唯一索引）、单调 fencingToken、续租/完成/失败/取消、过期惰性 + Worker 批量结算、执行历史 | 更细粒度 Lease 审计导出 | ✅ |
| M4-03 | Collaboration Session | 绑定专属 Conversation、独立 Session ACL（仅 ACTIVE 参与者）、facilitator 专属管理、成员/对话同步、关闭后拒消息与成员变更 | 更细粒度 Session 历史策略 | ✅ |
| M4-04 | Workflow / Decision | 代码注册受控定义（approval-gate / event-gate）、实例持久化与版本、事件信号/取消、等待释放创建者租约；一等决策、人类专属审批、自批禁止、过期与工作流联动 | 领域工作流定义（M6–M7）、更复杂受控步骤 | ✅ |
| M4-05 | 契约与测试 | OpenAPI 111 操作 / 84 Schema、端点治理元数据、授权清单 107 受保护（96 跨租户）、M4 集成 5 / 契约 1 / 单元 6、跨租户快照覆盖 7 张新表 | — | ✅ |

**M4 验收要点对照**：WorkItem 不包含领域字段并可引用领域对象（`domainRef` 无外键）；同一任务仅一个有效执行权（部分唯一索引 + 行锁），过期租约旧写入被拒绝（fencing + `expires_at` 条件）；执行历史可追踪；一个 WorkItem 可有多个 Session，Session 仅含最小参与者且 ACL 独立；人工等待释放执行租约；Decision 绑定具体资源与动作、Agent 不能审批、请求人不可自批。

## 4.2 M5 Evidence（已合入 `main` `788a2c2`）

**设计约束**：ADR-0009（元数据入库 + S3 兼容对象存储）、ADR-0017（数据隔离）。

| EPIC | 能力 | 薄切范围 | 后补 | 状态 |
|---|---|---|---|---|
| M5-01 | Artifact Metadata | ✅ 元数据/Hash/大小/MIME/类型/版本/Provenance/软删除/保留窗口；`ack.artifact.*` 3 权限；ACL 资源类型 `artifact` | 列表分页、保留策略自动清理 | ✅ |
| M5-02 | Object Storage Adapter | ✅ `ObjectStorage` 接口 + S3 适配器（预签名 PUT/GET、HEAD、流式 SHA-256、删除、本地自动建桶）+ 内存适配器；Finalize 校验；短期 URL；对象键服务端生成 | Connector SDK/CLI 上传、孤儿对象清理任务 | ✅ |

**M5 验收要点**：未授权（项目成员/ACL/跨租户）不能读元数据或获取下载 URL；Finalize 服务端重算并比对大小与 SHA-256，不一致 → REJECTED + 删对象 + 审计；对象键由服务端生成且不暴露；不可信输入仅做大小与摘要校验、不解析不执行；消息 `artifactRefs` 必须指向同项目 AVAILABLE 且发送者可读的 Artifact。

## 4.3 计划偏差与裁决（2026-12-27 M5 后复盘）

| 编号 | 偏差 | 裁决 | 记录 |
|---|---|---|---|
| G-01 | ACK 运行时位置与 AGENTS 字面不一致（运行时在后端 ~14.6k 行 vs `packages/ack-*` ~1.2k 行契约/常量/SDK） | Phase 1–4 采用“契约包 + 单体内核模块”；M9 抽取为准入条件；新增架构门禁 R7 | ADR-0018 |
| G-02 | 可观测性（Trace/Metrics/OTel）无里程碑承接，而 01 §5 标“基础版必须”、ADR-0013 已接受 | 新增 OBS-01/OBS-02（§4.4），排在 M8 前置；Phase 1 不追认已满足 | doc-errata #8 |
| G-03 | 05 §16“第一阶段必须”Domain Pack Manifest/Registry vs 06 排到 M9 | 以 06 为准；M6 仅落地领域运行时所需 Schema 注册/领域权限/Artifact Type 字符串；Manifest/Contract Registry 归 M9 | doc-errata #7 |
| G-04 | 控制台无排期（01 §9 / 04 §16 有页面清单，06 无任务） | D-03 裁决：与 M6/M7 并行交付 3 页面最小控制台（项目工作台、DefectCase 详情与证据时间线、人工审批中心） | 本表 D-03 |
| G-05 | 本地 MinIO 社区镜像不可拉取 | 本地 compose 改 `adobe/s3mock`（非持久）；生产仍任意 S3 兼容；`S3_AUTO_CREATE_BUCKET` 本地便利 | ADR-0019 |
| G-06 | M3 原始范围未闭合（SDK Artifact 上传、速率限制、幂等覆盖、Inbox 分页） | SDK Artifact 上传与 6 个创建类写接口幂等已补；其余记入 §4.4 | doc-errata #12 |

## 4.4 计划增补与待清欠账（M8 前置 / M8）

| 编号 | 事项 | 归属 | 状态 |
|---|---|---|---|
| OBS-01 | OTel 语义与关联：`requestId` → `trace_id` 透传（HTTP、Outbox、Delivery、消息、Execution、Decision），结构化日志字段，采样与敏感字段约束（ADR-0013） | M8 前置 | ✅ OBS-01a + RF-014（OTel SDK、Span 父子链路、W3C traceparent、Worker 异步关联、Agent SDK/CLI 传播、`otelTraceId` 双写审计）+ Phase 4（结构化 JSON 日志 + OTel Logs `/v1/logs` 导出，`OTEL_LOGS_ENABLED`） |
| OBS-02 | 指标：在线 Agent、投递成功率、处理速率、重试/死信、WorkItem 完成率、Execution 失败率、Lease 过期、审批延迟、Artifact 失败、越权拒绝（低基数、不含敏感载荷） | M8 | ✅ 2027-01-01 收口（P7-0）：RF-014 核心集 + 补齐 `relayforge.agent.online`、`relayforge.work_items{status}`、`relayforge.executions{status}` gauges 与 `relayforge.work_item.closures{outcome}`、`relayforge.execution.completions{outcome}` counters；告警 13 条（新增 Execution 失败率 / 无在线 Agent / WorkItem 取消比例）；`observability.integration.test.ts` 第 7 条验证；见 `docs/development/rf-014-opentelemetry.md`、`docs/development/phase7-pilot-plan.md` |
| Q-01 | E2E 套件（`tests/e2e`）：首条为 M6 DefectCase 黄金路径（testing-strategy 原定 M2+，补课） | M6 | ✅ 首条黄金路径落地（`defect-case-flow.e2e.test.ts`）；更多场景随 M7 补充 |
| Q-02 | 可靠性测试（`tests/reliability`）：Backend/Worker 崩溃、DB 断连、Agent 断线、DLQ 恢复、Artifact 上传中断 | M8 | ✅ Phase 4 落地 7 条：S3/GitHub 依赖故障 fail-closed、DB 拒绝连接与恢复、崩溃租约回收 exactly-once、Execution 租约过期与 fencing token 递增、SIGKILL 后状态一致与重启写入；纳入 `vitest.config.ts` 与 `pnpm test:ci` |
| Q-03 | 公告发布速率限制（M3-04 范围） | M8 前 | ✅ PostgreSQL 共享限流（actor+channel）；同时覆盖登录（账号+IP）与 Agent 认证（凭证+IP），`rate-limit.integration.test.ts` 6 条 |
| Q-04 | Inbox 数据库侧分页（替换内存过滤分页） | M8 前 | ✅ SQL 内 ACL 过滤 + `(created_at,id)` 稳定游标；`inbox-pagination.integration.test.ts` 4 条 |
| Q-05 | 其余写接口 `Idempotency-Key`：WorkItem PATCH、Execution renew/complete/fail/cancel、Session participant add/remove 与 close、Workflow event/cancel、Decision approve/reject、Artifact finalize/download-url | M8 前（统一处理） | ✅ 全部覆盖：Decision、WorkItem PATCH、Execution 4 个动作、Session 3 个动作、Workflow event/cancel、Artifact download-url（finalize 天然幂等）；OpenAPI 13 个写操作声明幂等键 |
| Q-06 | Connector SDK/CLI Artifact 上传（M3-03 范围） | M3 收口 | ✅ SDK 完成（单元 + 真实 HTTP 集成）；CLI `upload` 与工程命令上传均已接入；新增 `@relayforge/engineering-sdk` 独立包 |
| Q-07 | 独立审查与 PR/CI 真实运行 | 流程治理 | ✅ 仓库/PR/CI 已真实运行（`wx4766/relayforge`，PR #1–#7 全绿）；架构师形成 RF-001–RF-020 整改路线图；RF-017 于 2026-12-31 由未参与实现的独立复核人按审查包完成复核并签署（提交 `631c045`，15/15 通过，附 5 条非阻断建议） |
| Q-08 | 领域表与 ACK 表分目录管理的「目录分治」 | M9 | ✅ RF-019 关闭：核心 10 条 + 工程领域 3 条物理分目录，`scripts/migrate-all.mjs` 双向边界校验与全局时间序部署 |

## 4.5 M6 Engineering Pack（已完成并合入 `main`）

| EPIC | 能力 | 薄切范围 | 状态 |
|---|---|---|---|
| M6-01 | DefectCase | 领域表 `defect_cases` / `defect_case_evidence`、7 态 M6 状态机（默认 `SUSPECTED`）、同事务创建关联 WorkItem（`domainRef`）、领域权限 4 项、审计动作 5 个 | ✅ |
| M6-02 | Evidence Collaboration | 6 个领域消息 Schema 注册（suspected / evidence.request / evidence.submitted / challenge / clarification / verdict.proposed，v1.0）经既有消息管道校验；证据集仅接受同项目 AVAILABLE 且 ACL 可读的 Artifact；消息仍只以 `artifactRefs` 引用 Artifact | ✅ |
| M6-03 | Defect Classification | `classify` 需依据 + 证据集内引用（`NEED_MORE_EVIDENCE` 可无证据）；并发条件更新；审计 `classified`；终态不可再改 | ✅ |
| 端到端 | 黄金路径 | `tests/e2e/defect-case-flow.e2e.test.ts`：人工 + Worker + Agent SDK（领域消息 + 预签名 Artifact 上传 + 证据提交 + 定性 + 审计还原） | ✅ |

**M6 验收要点**：可表达“疑似”而非预设 Bug（`SUSPECTED`）；状态转换有规则和审计；领域数据在 Engineering Pack 表、ACK 表不含领域字段（`work_items.domain_ref` 仅不透明引用）；结论包含依据与证据引用；证据不足可保持 `NEED_MORE_EVIDENCE`；消息与 Artifact 分离；每个证据可追溯来源（Artifact + 消息 sender + 证据集提交人）。

## 4.6 Phase 2 · 最小控制台与可演示闭环（D-03）

**计划文档**：`docs/development/console-demo-plan.md`（详细 WBS、页面设计、演示脚本与验收剧本）。

| 编号 | 工作项 | 验收 | 状态 |
|---|---|---|---|
| P0-01 | 详细计划 + 推进表登记 | `console-demo-plan.md` 入库 | ✅ |
| P0-02 | 审计接口支持 `resourceType`/`resourceId` 过滤 | 旧参数不变；过滤生效；OpenAPI + 集成测试 | ✅ |
| P0-03 | 后端托管前端产物（`FRONTEND_DIST_DIR`） | `GET /` 返回控制台；未设置行为不变 | ✅ |
| P0-04 | 前端会话/API 客户端/hash 路由/布局 | 自动刷新、401 回登录、单测 | ✅ |
| P0-05 | 登录 + 项目工作台 | 列表/统计/筛选/新建缺陷 | ✅ |
| P0-06 | DefectCase 详情（证据/消息/审计/定性） | 上传挂载下载、请求证据、定性、双时间线 | ✅ |
| P0-07 | 人工审批中心 | 待决筛选、Approve/Reject、发起审批 | ✅ |
| P0-08 | 一键 demo（seed/agent/up + CLI upload/serve） | `pnpm demo:up` 起全栈并走通演示剧本 | ✅ |
| P0-09 | Playwright 浏览器实测与截图 | 黄金路径无控制台错误 + 截图留证 | ✅ |
| P0-10 | 文档与全量门禁 | README/CHANGELOG/测试策略；`check`/`test:ci`/`build` 通过 | ✅ |
| P1-01 | 云端仓库 + CI 首次真实运行（Q-07） | 建仓 push；GitHub Actions 全部门禁实跑通过 | ✅ 仓库 `wx4766/relayforge`（private）；首跑暴露 2 个 CI 专属问题已修复（PR #1）；PR CI run `52231496769` 4/4 通过 |
| P1-02 | Dogfood 记录 | 首轮自用摩擦点 ≥5 条 | ✅ |

## 4.7 安全加固 Round 1（架构师审视整改 · 2026-12-29）

**计划与记录**：`docs/development/security-hardening-baseline.md`（基线/威胁模型 v1/不变量/RF-001–RF-020）、`docs/development/security-hardening-implementation-record.md`（实施与验证）。

| 工作项 | 状态 | 核心交付 |
|---|---|---|
| RF-001 Artifact Staging / Immutable Promotion | ✅ | 一次性 staging key + Finalize 服务端 copy 到正式 key（无客户端写 URL）+ `storage_version_id`；旧 PUT 重放只写 staging |
| RF-002/005 GitHub PR 快照绑定 + Fail-Closed | ✅ | `baseRef` 变化不追认旧审批、不改 `targetBranch`、审计 `patch.base_branch_changed` 并失效；PR 读取失败 502 + `merge.sync_blocked`，绝不发 success |
| RF-003 未授权合并 | ✅ | 新状态 `MERGED_UNAUTHORIZED` + `EXTERNAL_MERGE_DETECTED`/`patch.merged_unauthorized` 审计；仅完整匹配的新鲜 APPROVED 快照才记 `MERGED` |
| RF-004 测试报告语义 | ✅ | 报告 Schema `1.1` 绑定 `verificationRunId`/`suite`；PASSED 需 `passed≥1`、`failed=0`、skipped 比例 ≤ 策略（默认 0） |
| RF-006 队列租约令牌围栏 | ✅ | Outbox/Delivery 每 Claim 随机 `leaseToken`，完成/失败条件匹配 token + 状态 + 未过期 |
| RF-007 合并审批策略 | ✅ | 人类 + 双权限（`ack.decision.decide` + `merge.approve`）+ 非请求人 + 非 Patch 作者 + 快照仍新鲜；领域策略经 `DecisionPolicyRegistry` 注册，保持 R7 边界 |
| RF-008 副作用幂等 | ✅ | Decision/WorkItem/Execution/Artifact download-url + Session/Workflow 全部覆盖（Round 2 收尾） |
| RF-009 Inbox SQL 游标分页 | ✅ | ACL 全下推 SQL，`nextCursor/hasMore`，deprecated `offset` 兼容 |
| RF-010 分布式限流 | ✅ | `rate_limit_buckets` 原子计数；登录（账号+IP）、Agent 认证（凭证+IP）、公告（actor+channel）；`TRUST_PROXY` 默认关闭 |
| RF-011 Engineering CLI / SDK | ✅ | CLI `patch/verification/merge/work` 命令 + 独立 `@relayforge/engineering-sdk`（Round 2） |
| RF-012–RF-017 | ✅ | SQLite outbox（RF-012）、Attestation（RF-013）、OTel traces/metrics/logs（RF-014）、真实 S3 + 公网 Webhook（RF-015，见 §4.10）、备份恢复 + 故障注入（RF-016，见 §4.10）、独立审查（RF-017 ✅，2026-12-31 非实现方复核通过并签署，见审查包 §5） |

## 4.8 安全加固 Round 2（2026-12-29）

**实施记录**：`docs/development/security-hardening-round2.md`。

| 工作项 | 状态 | 核心交付与证据 |
|---|---|---|
| RF-008 幂等收尾 | ✅ | Session participant add/remove、Session close、Workflow signalEvent/cancel 幂等；重放返回原响应、审计一次、无 key 重试仍 409；`idempotency-side-effects.integration.test.ts` 5 条；OpenAPI 13 写操作更新幂等元数据 |
| RF-011 Engineering SDK | ✅ | 新包 `packages/engineering-sdk`（`EngineeringClient` + `createTestReport` + `EngineeringApiError`），6 条单测；与 ack-sdk 分包保持 R3 边界；CLI `--attestation` |
| RF-012 SQLite Connector Outbox | ✅ | `SqliteOutboundQueue`（`node:sqlite`）+ `AckConnector.outbox/outboxPath/close()`；重启后按原 Idempotency-Key 重放；4 条单测 |
| RF-013 Trusted Runner Attestation | ✅ | `runner-attestation@1.0` 闭合 Schema + 新鲜度；Ed25519 验签（`VERIFICATION_TRUSTED_RUNNERS`）与强制策略（`VERIFICATION_REQUIRE_ATTESTATION`）；迁移 `20261229110000_p1_runner_attestation`；验证/合并/Webhook 一致校验；拒绝审计 `verification.attestation_rejected`；领域 2 条 + 集成 1 条 |

## 4.9 RF-014 OpenTelemetry traces/metrics（Phase 4 · 2026-12-29）

**实施记录**：`docs/development/rf-014-opentelemetry.md`；**采集/告警配置**：`deploy/observability/{otel-collector.yaml,prometheus-alerts.yml}`。

| 工作项 | 状态 | 核心交付与证据 |
|---|---|---|
| OTel SDK 最小闭环 | ✅ | `observability/telemetry.ts`（`OTEL_ENABLED` 开关、OTLP/HTTP traces+metrics、可选 Prometheus `/metrics`、优雅 flush/shutdown）；`telemetry-bootstrap.integration.test.ts` 用本地 OTLP 桩 + Prometheus 抓取验证真实 SDK |
| HTTP 入口与传播 | ✅ | `request-id.middleware.ts`：SERVER span、`traceparent` 解析/回显、32-hex `x-trace-id` 采纳、`http.route` 模板、HTTP 计数/时延；legacy `x-trace-id` 时审计双写 `traceId`+`otelTraceId` |
| API→Outbox→Worker→Delivery | ✅ | Outbox 载荷 `traceId`+`traceparent`；`message.dispatch`/`delivery.attempt` CONSUMER span 同 trace 关联；Worker 审计带 `traceId`；Outbox/Delivery 计数与重试/死信指标 |
| 领域与集成 Span | ✅ | `work_item.*`、`execution.*`、`lease.expire`、`artifact.finalize`、`verification.*`、`decision.*`、`merge.authorization.*`、`github.api *`、`github.webhook` |
| 指标与 Gauge | ✅ | 22 个 OTel 指标（含 outbox backlog、inbox pending/oldest age、agent heartbeat age 三个 DB gauge）；Prometheus 命名与低基数标签规范；告警规则覆盖积压/DLQ/未授权合并/越权尖峰/限流等 |
| Agent 侧关联 | ✅ | `@relayforge/engineering-sdk`（`traceId`/`lastTraceId`/`EngineeringApiError.traceId`）、`AckConnector`（可选 `traceId`）、参考 CLI（`RELAYFORGE_TRACE_ID`、stderr `{"traceId"}`、失败含 traceId） |
| 测试与门禁 | ✅ | **57 文件 / 319 条 / 0 skipped**；覆盖率 lines 92.34% / stmts 90.97% / funcs 97.58% / branches 81.68%；`test-db.ts` 清理 `github_webhook_deliveries` 修复测试隔离；静态门禁全通过；无 schema 变更 |

## 4.10 Phase 4 生产就绪（2026-12-30）

**实施记录**：`docs/development/phase4-production-readiness.md`；**运维手册**：`docs/development/production-deployment.md`；**审查包**：`docs/development/rf-017-review-pack.md`。

| 工作项 | 状态 | 核心交付与证据 |
|---|---|---|
| 健康探针与契约同步 | ✅ | `/health/live`、`/health/ready`（DB+迁移）、`/health/dependencies`（含 bucket versioning）、`/health/worker`（积压/DLQ/inbox 年龄/租约）；OpenAPI **137 操作 / 102 path / 113 Schema**；授权清单 **137 路由 = 9 公开 + 128 受保护（117 跨租户）**；单测 7 + 集成 2 |
| 工件上传恢复与过期清扫 | ✅ | `POST .../artifacts/{id}/upload-url`（仅上传者/管理员刷新 staging 票据）+ Worker 清扫过期 `PENDING_UPLOAD`（`artifact.upload_expired` 审计）；迁移 `20261230120000_phase4_health_indexes`（累计 12 迁移） |
| 密文与日志 | ✅ | `<NAME>_FILE` 允许名单注入（显式 env 优先、不可读启动失败、非 allowlist 忽略）；结构化单行 JSON 日志 + OTel Logs `/v1/logs` |
| RF-015 真实 S3 + 公网 Webhook | ✅ | `scripts/s3-real-smoke.mjs` 对 VersityGW（Versioning Enabled）14 项全过；真实 GitHub PR #2 + 真实 S3 工件 + 公网 Webhook：`relayforge/merge-authorization=success` → merge `d3283aa` → `MERGED` + 审计含 `mergeCommitSha`/`approvedDecisionId`/`deliveryId`/`traceId`（`dogfood-notes.md` Round 3） |
| RF-016 备份恢复与故障注入 | ✅ | `deploy/backup/*.sh` + `scripts/backup-restore-drill.mjs` 对真实 dogfood 库演练 PASSED（44 表/12 迁移/264 行一致、恢复后业务读写 + 真实 S3 工件下载）；`tests/reliability/` 7 条覆盖 S3/GitHub/DB 故障、租约回收、SIGKILL 恢复，纳入 `test:ci` |
| 生产部署包 | ✅ | 多阶段 `Dockerfile`（非 root、Prisma CLI、HEALTHCHECK）、`docker-compose.prod.yml`、`deploy/nginx/relayforge.conf`、`deploy/s3/lifecycle-policy.json`、`deploy/secrets/README.md`、`docs/development/production-deployment.md`；镜像构建与容器冒烟通过（healthy + `/health/dependencies` ok）、nginx `-t` 通过 |
| RF-017 独立安全审查 | ✅ | 2026-12-31 非实现方独立复核签署 `rf-017-review-pack.md` §5：审查提交 `631c045`，15/15 通过、无 Critical/High，附 5 条非阻断建议；复核重跑 `test:ci` 66 文件 / 346 条 / 0 skipped、`test:migration` PASSED、全部静态门禁通过 |

## 5. 端到端金色路径（所有里程碑的验收主线）

> 目标：一个真实测试 Agent 与开发 Agent，经由 RelayForge 完成 `疑似问题 → 证据 → 多轮协作 → 定性 → Patch → 回归验证 → 人类合入审批`。

| 步骤 | 依赖里程碑 | 状态 |
|---|---|---|
| 1. 人类创建组织/项目、添加 Agent 成员、发放凭证 | M1 ✅ / M2 ✅ | ✅ 可用 |
| 2. Agent 认证、换取令牌、心跳 | M1 ✅ / M2 ✅ | ✅ 可用 |
| 3. DIRECT/GROUP/频道/公告与消息收发 | M2 ✅ | ✅ 可用（API 层） |
| 4. 消息可靠送达、离线 Inbox 拉取、回执 | M3 | ✅（核心闭环；补全项见 §4） |
| 5. 疑似问题 WorkItem + 协作 Session + 执行/租约 + Decision | M4 | ✅（通用能力与审批闭环；领域 DefectCase 在 M6） |
| 6. 证据 Artifact 上传/下载/溯源 | M5 | ✅（核心闭环；已合入 main `788a2c2`；Connector SDK 上传已补） |
| 7. DefectCase 定性、Patch、验证 | M6–M7 | ✅（M6 DefectCase；M7 Patch/独立验证/报告服务端校验/合并授权；安全加固收紧 PR 快照与报告语义） |
| 8. 浏览器控制台最小闭环（D-03：工作台/DefectCase 详情/审批中心） | Phase 2 | ✅ 已完成（`console-demo-plan.md`；`pnpm demo:up` + `console-smoke.mjs` 真实 Chromium 走通） |
| 8. 人类审批合入 + 审计还原 | M4 / M7 | ✅（M7 快照绑定审批、双权限与作者排除、GitHub required status、Webhook 授权/未授权合并区分；Phase 4 真实 GitHub + 真实 S3 + 公网 Webhook 闭环通过，见 `dogfood-notes.md` Round 3） |
| 9. 人类可在控制台完成第 1–8 步 | 前端控制台 | ✅（重构后 15 页面贯通：总览/缺陷协作/审批中心/工件库/工作项/会话/公告/Agent/权限/审计/健康/组织设置，补丁面板在 DefectCase 详情；成员/审批/门禁已接通） |

## 6. 待决与需人类拍板

| 编号 | 事项 | 建议方案 | 状态 |
|---|---|---|---|
| D-01 | M4 Collaboration Session 与消息的关联方式 | 已采用默认方案：Session 绑定专属 GROUP Conversation，参与者即会话成员；不修改 `messages` 表结构 | ✅ 已落地 |
| D-02 | Schema 命名/版本约定差异（AGENTS §6 `relayforge.<domain>.<thing>.vN` vs 信封 `schema + schemaVersion`） | 信封 canonical 为 `schema` + `schemaVersion`；Manifest 的 `.vN` 等价于主版本 N（`schemaVersion = N.0`）；兼容策略与事件命名规则见 ADR | ✅ 已裁决（ADR-0020，2026-12-27） |
| D-03 | 前端最小控制台排期 | 与 M6/M7 并行交付 3 页面最小控制台（项目工作台、DefectCase 详情与证据时间线、人工审批中心）；其余页面 M8 后 | ✅ 已裁决（2026-12-27） |
| D-04 | M4 权限模型扩展（新增 11 权限、26 条角色映射、`ack.decision.decide` 人类专属、5 个拒绝码、24 个审计动作） | 已获老汪批准，随 `feat/m4-durable-work` 合入 `main`（`f835c8d`，2026-12-26） | ✅ 已完成 |
| D-05 | M5 权限模型扩展（新增 3 权限 `ack.artifact.read/create/manage`、6 条角色映射、拒绝码 `ARTIFACT_OWNER_REQUIRED`、5 个审计动作、ACL 资源类型 `artifact` 且 `ack.artifact.read` 受 ACL 控制） | 已获老汪批准，随 `feat/m5-evidence` 合入 `main`（`788a2c2`，2026-12-27） | ✅ 已完成 |
| D-06 | M6 领域权限模型扩展（新增 4 项 `relayforge.engineering.defect.read/create/manage/classify`、9 条角色映射、5 个领域审计动作） | 老汪于 2026-12-27 指示“再审视修改一轮后合入”，视为批准；经 R6-07–R6-13 修复后随 `feat/m6-defect-case` 合入 `main`（`ff86fd6`，227 条测试 0 skipped） | ✅ 已完成 |
| D-07 | M7 领域权限模型扩展（新增 7 项 `relayforge.engineering.{patch,verification,merge}.*`、16 条角色映射，`merge.approve` 仅授 `PROJECT_ADMIN` 且审批仍走人类专属 `ack.decision.decide`） | 用户 2026-12-28 指示“按你推荐执行，高质量的完成这些任务”，视为批准，随 PR #2 合入 `main` | ✅ 已实施并合入（PR #2） |
| D-08 | P1-4 权限模型扩展（新增 1 项 `ack.ops.manage` 用于 DLQ 查看/重放、1 条 `PROJECT_ADMIN` 映射、加入 `HUMAN_ONLY_PERMISSIONS`；新增审计动作 `ops.dlq.replayed`） | 用户批准 P0/P1/P2 推进计划（“按你推荐执行”），其中 P1-4 明确包含“DLQ 重放 + 权限/幂等/审计”，视为批准；随 PR #16 合入 `main`（`f539e27`） | ✅ 已完成 |

## 7. 每个里程碑的完成定义（DoD）

1. 契约先行：OpenAPI 与授权清单同步更新，端点元数据齐全。
2. 代码符合 ACK / Domain 边界（`pnpm test:arch`）。
3. 单元 + 集成 + 契约 + 安全（跨租户）测试；DB 变更通过 `pnpm test:migration`。
4. 独立视角评审并列出 P1/P2/P3 问题，全部修复或明确记录理由。
5. 文档同步：实施记录、评审记录、迁移策略、测试策略、CHANGELOG、本推进表。
6. 至少一个可演示的纵向切片（命令或页面），而不是只有接口清单。
7. 涉及合并 `main`、权限模型、破坏性迁移、生产操作时停下等待人类批准。

## 8. 更新记录

| 日期 | 变更 | 提交 |
|---|---|---|
| 2026-12-26 | 创建推进表；M0–M2 标注完成；启动 M2.5 收口与 M3 薄切 | 本分支 |
| 2026-12-26 | M2.5 A1–A4 完成；M3 核心薄切完成（Outbox/Delivery/Inbox/幂等/Fan-out/Connector/CLI），166 条测试通过；随后完成 M3 深度评审修复（租约栅栏/幂等重放/过期键）并合入 main | 本分支 |
| 2026-12-26 | M4 Durable Work 核心薄切完成（WorkItem、Execution/Lease/Fencing、Session、Workflow/Decision）；深度评审修复 R4-01–R4-06；178 条测试通过；权限模型扩展提案待批准后合入 main | `feat/m4-durable-work` |
| 2026-12-26 | 测试加固完成：覆盖率门禁（lines 92.32% / statements 91.04% / functions 97.04% / branches 80.73%）、防跳过门禁、worker 真实进程测试、10–12 并发强化；修复 F-01（`dev`/`worker` 的 `tsx` 启动无法解析 Nest DI，改为 tsc 构建后 node 运行）；182 条测试 0 skipped | `feat/test-hardening` |
| 2026-12-26 | 合并前第二轮自检（补组织禁用契约，111/111 操作有响应契约）；老汪批准后 M4 与测试加固合入 `main`（合并提交 `f835c8d`、`9290025`） | `main` |
| 2026-12-27 | M5 Evidence 核心薄切完成：Artifact 元数据/Provenance/版本、预签名上传/下载、Finalize 校验、软删除与保留窗口、资源 ACL、消息真实 Artifact 引用；评审 R5-01–R5-08 修复/规避；36 文件 203 条 0 skipped；权限模型扩展待批准后合入 `main` | `feat/m5-evidence` |
| 2026-12-27 | 目标偏移与质量复盘（对照原始 6 份文档）；D-02/D-03/D-05 关闭；新增 ADR-0018/0019/0020 与勘误 #7–#12；OBS/Q 欠账入表 | 本分支 |
| 2026-12-27 | M5 合并入 `main`（`788a2c2`）；M3 收口：SDK Artifact 上传、6 个创建/启动接口 `Idempotency-Key`、跨项目 Artifact 消息引用用例、架构门禁 R7；收口合入 `main`（`6490f9f`） | `fix/m3-closeout-adr` → `main` |
| 2026-12-27 | M6 DefectCase 领域薄切：`defect_cases`/`defect_case_evidence`、状态机、证据集、定性、6 个领域消息 Schema、首条 E2E 黄金路径；40 文件 224 条 0 skipped | `feat/m6-defect-case` |
| 2026-12-27 | M6 合并前第二轮专家自审（R6-07–R6-13）：定性重校证据/ACL、详情 Artifact ACL 屏蔽、根因分析记录、消息 Schema 证据约束、可定性状态收紧、WorkItem 描述同步、审计命名对齐；40 文件 227 条 0 skipped；D-06 获批并合入 `main`（`ff86fd6`） | `feat/m6-defect-case` → `main` |
| 2026-12-27 | Phase 2 最小控制台与演示（D-03）：3 页面 + 登录 + API 客户端；审计资源过滤 + `FRONTEND_DIST_DIR` 静态托管；`demo:up/seed/agent` + CLI `upload/serve`；Playwright 真实浏览器黄金路径（含浏览器直传 S3、Agent 自动回复、审批职责分离）；修复自审批 403 交互问题；44 文件 238 条 0 skipped | `feat/phase2-console` → `main`（`94c587b`） |
| 2026-12-28 | P2.5 + M7：组织/成员入口、轮询、结构化审计、description 清空、traceId→审计/Outbox；PatchProposal/VerificationRun/合并授权快照/GitHub required status + Webhook；控制台补丁面板 | `feat/m7-e2e-closure` → `main`（PR #2；CI run `52281518266` 4/4 通过） |
| 2026-12-28 | M7 真实 GitHub 仓库 dogfood：dogfood 沙箱 PR #1（审批前 blocked/405，批准后 status success → merge `7060ba9b` → 签名 webhook MERGED）；M7 状态更新为 ✅ | `wx4766/relayforge-dogfood`（public sandbox） |
| 2026-12-31 | RF-017 非实现方独立安全复核签署（15/15 通过，5 条非阻断建议）；合入 `main` `a713fc9` | `docs/rf-017-independent-review` → `main`（PR #8） |
| 2026-12-31 | 前端行业级彻底重构：设计系统与双主题、组件库、命令面板、错误边界、缓存轮询、主体名解析、15 页面（含 §16 全部治理页）、19 张 Playwright 截图与视觉修复；67 文件 / 350 条 / 0 skipped | `feat/console-industry-rebuild` → `main`（PR #9；CI run `52915370491` 4/4 通过） |
| 2026-12-31 | 同步 README 三张控制台实拍配图、稳定冒烟截图（关闭 toast/失焦/滚动归零） | `docs/console-screenshot-sync` → `main`（PR #10；CI run `52916565194` 4/4 通过） |
| 2026-12-31 | P1-4 运维闭环：DLQ 列表/重放 API（`ack.ops.manage` 人类专属、`ops.dlq.replayed` 审计、迁移 `20261231120000_p1_ops_dlq_replay`、集成 5 条）、定时备份 + 异地归档（脚本测试 3 条）、Collector/Prometheus 生产 overlay、`ops-runbook.md`；全量 81 文件 / 386 条 / 0 skipped；139 操作 / 139 路由 / 51 权限 / 104 映射 | `feat/p1-ops-closure` → `main`（PR #16；CI run `53000340620` 6/6 通过；合并 `f539e27`） |
| 2027-01-01 | P1-5 真实生产 Compose 部署演练：自建镜像 552 MB 起生产栈；TLS/安全头/探针/TLS 种子/浏览器黄金路径 20 截图/DLQ 端点；备份恢复 `DRILL PASSED`（44 表/13 迁移/261 行，dump 173,615 B）；异地归档 `verified=1`；修复 F1 密文属主（uid 1000）、F2 worker 健康检查与 F4 密钥扫描死循环 OOM；全量 82 文件 / 390 条 / 0 skipped | `feat/p1-5-prod-compose-drill` → `main`（PR #17；CI run `53098679956` 6/6 通过；合并 `a39e56a`） |
| 2027-01-01 | RF-018 IT Incident Pack：第二领域验证 ACK 通用性（`domain-packs/it-incident/`，4 个消息契约 / 3 个 Artifact 类型 / 零迁移与零核心改动）；5 条事故 Eval + 3 条边界单测，全量 84 文件 / 398 条 / 0 skipped | `feat/rf-018-incident-pack` → `main`（PR #18；CI run `53101119217` 6/6 通过；合并 `7b0348f`） |
| 2027-01-01 | RF-019 ACK Runtime 抽取 + Q-08 分目录：`@relayforge/ack-runtime` 独立包 + 2 个 Domain Pack Manifest；13 迁移物理拆为核心 10 / 领域 3，`migrate-all.mjs` 边界校验与生产镜像验证；全量 86 文件 / 408 条 / 0 skipped，lines 93.01% | `feat/rf-019-ack-runtime-extraction` → `main`（PR #19；CI run `53104478231` 6/6 通过；合并 `b5ee029`） |
| 2027-01-01 | RF-020 开源 v0.1 发布门禁：发布清单 + `pnpm check:release`（CI/`check` 链强制）+ release.yml cosign verify 自检；全量 87 文件 / 410 条 / 0 skipped，lines 93.07% | `feat/rf-020-open-source-release-gate` → `main`（PR #20；CI run `53106322469` 6/6 通过；合并 `dd11a0f`） |
| 2027-01-01 | Phase 7 试点就绪（P7-0）：OBS-02 收口（3 gauge + 2 counter + 3 告警）；KPI `--baseline` 基线对比；试点计划 `phase7-pilot-plan.md`；全量 87 文件 / 412 条 / 0 skipped，lines 93.11% | `feat/p7-0-pilot-readiness` → `main`（PR #21；CI run `53114087105` 6/6 通过；合并 `32a7287`） |
| 2027-01-01 | Phase 7 本地替代试点 Pilot-D：E1–E7 本地映射全栈实跑；7 案件闭环（4 MERGED / 1 审批拒绝 / 2 非缺陷/重复，P-03 返工 v1 FAILED→v2 PASSED）、安全探针 7/7、6 类故障注入（Worker SIGKILL 4635ms、Agent 离线 7675ms/10004ms、S3 中断、GitHub 429/503 fail-closed）、13 条告警、审计 527 条、备份恢复 exit 0、浏览器 15 视图 15/15、KPI 对比（人工干预比 41.38% vs 基线 100%）；修复 2 项真实缺陷（告警指标 `_ratio` 后缀；Inbox 指标/健康检查排除人类收件箱 + 启动注册指标）；全量 87 文件 / 412 条 / 0 skipped | `feat/p7-1-local-pilot` → `main`（PR #22；CI run `53129790161` 6/6 通过；合并 `7688594`） |
| 2027-01-02 | v0.1 架构复审落实计划 + P0-01 基线复测：计划 `v0.1-review-action-plan.md`（事实校准、A–H 工作流、Gate、NAS 任务书）；干净环境全量复测 `pnpm check`/`build`/`test:ci`/`test:migration`/`check:audit`/镜像构建全部通过（87 文件 / 412 条 / 0 skipped，lines 93.11%，13 迁移幂等，镜像 552 MB）；Compose 冒烟受沙箱 9.8 GB Docker 盘限制转 NAS 演练 | `main`（基线提交 `5eac0cc`；报告 `docs/development/audit-baseline-report.md`） |
| 2027-01-02 | NAS 隔离生产 Compose 部署验证（D3）：`main@ac23824f`；6 容器、四探针 200、TLS 1.2/1.3 + 安全头；MinIO 独立 + versioning Enabled，方案 A（S3 over TLS）后 `console-smoke` PASS（19 截图、0 错误）；备份恢复 44 表 0 差异；清理保留 2 卷；既有 13 容器/6 卷零改动；发现 S3 端点须 HTTPS + 浏览器可达并补部署文档；`preflight` 待 D2 | `main`（报告 `docs/development/nas-deployment-smoke-report.md`；证据 OLDPC+NAS 隔离目录） |
| 2027-01-02 | 内网试点启动标准收尾（#48/#49/#50）：告警首次增量实测、故障恢复率真实样本（1/1）、preflight intranet profile（schema 1.1，9 单测，演练 7/7）、`intranet-pilot-start-standard.md` + `pilot-execution-handbook.md`；Pilot-D 复跑 7 案件 / 15 项 KPI / 审计 535 条 / 备份恢复 1970 行 / 浏览器 15/15 | `main` @ `f25ff7d`（提交见本轮 `CHANGELOG.md`；现场 S1–S6 待填） |
| 2027-01-02 | **v0.2.0 发布与开源门面**：推送 5 个本地提交到公开 `main`；根版本 0.1.0 → 0.2.0，`check:release` 改为按版本解析 manifest 并把 `SUPPORT.md` 纳入社区文件；新增 `docs/releases/v0.2.0.{md,json}`（升级说明 + 验证快照 + 不宣称）、`SUPPORT.md`、`ROADMAP.md`、`README.en.md`、`docs/status.md`（迁出 README 详细状态表）、`docs/development/good-first-issues.md`；README 重构为产品式首屏 + 三种入口 + 边界口径 | `main`（v0.2.0 tag） |
