# Phase 7 — 小范围真实试点与价值度量计划

**依据**：`docs/vision/01-relayforge-product-overview-and-roadmap.md` §10（MVP 范围）、§11（产品成功指标）、§14（产品验收原则：以端到端真实场景为准）；`docs/development/security-hardening-implementation-record.md` §5（Phase 7：1 项目 / 2–5 人类 / 2–4 Agent / 1 缺陷类型 / 1 受控沙箱仓库）。

**状态**：计划已定，就绪项已落地（见 §2）；**本地替代试点 Pilot-D 已执行**（见 §2.1，2027-01-01）；真实试点启动仍等待 §3 的外部条件。

**当前进度定位（2027-01-01）**：RF-001–RF-020 全部关闭；M0–M9 全部完成；`v0.1.0` 已发布；生产 Compose 栈（TLS / 密文 / 健康探针 / 备份恢复 / 异地归档）已真实演练。剩余工作就是本计划的真实试点，而它需要人类与外部环境（真实 S3、GitHub 凭据与公网入口、试点仓库、参与者）。

---

## 1. 试点目标

用一次受控的真实运行回答三个问题：

1. **产品价值**：从「疑似问题」到「人类审核合入」的端到端流程，是否真的缩短了定性/修复周期、提高了证据溯源与审计覆盖，且不引入越权事件。
2. **可用性**：非开发者的测试/开发同学与异构 Agent 能否在无人指导的情况下完成接入与协作；控制台能否支撑日常操作与审批。
3. **稳定性**：在真实网络、真实对象存储、真实 GitHub Webhook 条件下，消息投递、租约、审批与恢复链路是否保持设计语义。

**验收口径**：按 01 §14，以完整端到端场景与 15 项 KPI（schema 1.1）的基线/终期对比为准，不以页面完成度或单次 Patch 成功为准。

---

## 2. 已就绪的试点支撑（无需外部条件）

| 能力 | 证据 / 入口 |
|---|---|
| 生产部署（镜像、Compose、TLS、密文、健康探针） | `docs/development/production-deployment.md`、`docs/development/p1-5-production-compose-drill.md`（真实演练通过） |
| 备份 / 恢复 / 异地归档 | `deploy/backup/`、`scripts/backup-restore-drill.mjs`（DRILL PASSED）、`docs/development/ops-runbook.md` |
| 可观测（Trace / Metrics / Logs）与告警 | `deploy/observability/`（Collector + Prometheus，13 条告警规则）；OBS-02 指标已补齐（见下） |
| 15 项 KPI（schema 1.1）只读报告 + 基线对比 | `pnpm kpi:report`、`--baseline <report.json>`、`docs/development/kpi-metrics.md` |
| 运维闭环（DLQ 查看/重放、定时备份、KPI 巡检） | `GET/POST /api/v1/projects/:projectId/ops/dead-letters[/replay]`、`docs/development/ops-runbook.md` |
| 浏览器黄金路径与联调证据 | `scripts/console-smoke.mjs`（20 张截图、0 控制台错误）、`scripts/console-integration.mjs`（78 断言） |
| 异构 Agent 接入（Outbound Connector） | `examples/connector-cli/`、`packages/ack-sdk`、`packages/engineering-sdk` |
| 发布门禁与供应链 | `pnpm check:release`、`docs/releases/v0.1.0-manifest.json`、SBOM + cosign keyless 验签 |

**本轮为试点补齐的两项**（2027-01-01）：

1. **OBS-02 剩余指标**（关闭 OBS-02）：`relayforge.agent.online`、`relayforge.work_items{status}`、`relayforge.executions{status}` 三个 gauge，`relayforge.work_item.closures{outcome}`、`relayforge.execution.completions{outcome}` 两个计数；配套 3 条告警（Execution 失败率、无在线 Agent、WorkItem 取消率异常）。
2. **价值度量对比**：`kpi-report.mjs --baseline` 读取基线 JSON，输出每项指标的基线值、当前值与变化（`pp` / `h` / `次`），Markdown/JSON/stdout 三处一致。

### 2.1 本地替代试点 Pilot-D（2027-01-01 首轮；2027-01-02 复跑更新）

外部条件 E1–E7 尚未到位期间，用当前可掌握的全部本地资源（PostgreSQL 16、adobe/s3mock、GitHub 桩、OTel Collector + Prometheus 13 条告警、生产 nginx TLS 配置、生产构建 `dist/`、3 个异构 Agent、Playwright 浏览器）执行了等价替代试点，方案见 `docs/development/pilot-test-plan.md`，结果见 `docs/development/pilot/pilot-report-local.md`（2027-01-02 复跑为当前口径）：

- 7 个端到端案件闭环（4 合并、1 审批拒绝、2 非缺陷/重复，含 1 例返工与 1 例补证）；7/7 安全探针；Worker SIGKILL / Agent 离线 / S3 中断 / GitHub 429、503 全部按预期降级并恢复；新增受控瞬时 Inbox 写入失败演练，产生真实 Delivery 重试样本（`attempt_count` 1→2，退避后送达、无死信）。
- 13 条告警规则 `health=ok`；零值预注册生效后 `RelayForgeGitHubRateLimited` 与 `RelayForgeVerificationFailures` 均在首次真实增量后进入 firing；审计 535 条（关键动作 8/8）；备份恢复演练 44 表 / 13 迁移 / 1970 行一致并完成业务读写与工件 sha256 校验；浏览器 15/15 视图通过、0 控制台错误（15 张截图 `docs/assets/pilot/`）。
- KPI schema 1.1（15 项）与人工基线对比：缺陷定性准确率 100%（7/7）、证据溯源 100%（15/15）、缺陷确认率 71.43%（5/7）、目标任务完成率 57.14%（4/7，3 个 CANCELLED 均为治理终止）、平均协作耗时 1.96 s（基线 0.41 s）、人工介入比例 41.38%（12/29，基线 100%）、消息投递成功率 100%（340/340）、消息处理成功率（AGENT 收件人）100%（145/145）、广播受众 100%（1/1）、已批准修复合入率 100%（4/4）、故障恢复率 100%（1/1）、审计覆盖 100%（128/128）、越权事件 0。
- 试点暴露并修复 2 个真实缺陷：(1) 3 条告警规则引用的 ObservableGauge 缺少 `_ratio` 后缀永不触发；(2) Inbox 指标与 `/health/worker` 计入人类收件箱 PENDING 导致永久 degraded/告警（修复前后证据 `docs/development/pilot/inbox-metric-defect-evidence.json`）。
- 执行结论：替代试点证明产品主链路、治理边界、故障恢复、可观测与备份恢复在真实构建与 TLS 入口下成立；真实试点仍需按 §3 补齐 E1–E7 后复跑本方案并采集真实团队与时间尺度数据。内网部署的适配与执行步骤见 `intranet-pilot-start-standard.md`、`pilot-execution-handbook.md`。

---

## 3. 外部条件清单（进入试点的前置，需人类拍板）

| # | 条件 | 用途 | 状态 | 责任方 |
|---|---|---|---|---|
| E1 | 试点部署主机（或复用现有 NAS / 服务器）与域名 + TLS 证书 | 运行生产 Compose 栈；GitHub Webhook 回调需公网 HTTPS | ⬜ 待定 | 人类 |
| E2 | 真实 S3 兼容对象存储（含 Versioning / 生命周期规则） | 工件存储与不可变语义在真实后端上的验证 | ⬜ 待定 | 人类 |
| E3 | GitHub 接入凭据：GitHub App 或 fine-grained PAT（单租户，ADR-0021）+ 公网 Webhook 入口 | 合并授权与 commit status 真实闭环 | ⬜ 待定 | 人类 |
| E4 | 受控沙箱仓库（独立于生产代码，开启分支保护，仅限试点参与者） | 避免实验性提交影响正式仓库 | ⬜ 待定 | 人类 |
| E5 | 试点参与者：2–5 名人类（1 名项目管理员、1 名测试/开发审核人、1 名安全/架构观察人）+ 2–4 个 Agent（至少 2 种 Runtime） | 真实协作与异构接入 | ⬜ 待定 | 人类 |
| E6 | 数据合规确认：仅使用沙箱仓库与合成/脱敏缺陷，不引入生产数据与真实客户信息 | 合规边界 | ⬜ 待定 | 人类 |
| E7 | 本机/内网部署的 Agent 运行环境（可出站访问部署域名） | Agent 在线、心跳与 Inbox 投递 | ⬜ 待定 | 人类 |

> 上述任一项缺失时，试点不启动；可先用第 5 节的「桌面演练」验证流程与工具，桌面演练不产生对外承诺。
>
> **内网部署说明**：若试点部署在公司内网/局域网且无法提供公网 Webhook 或受信证书，使用 `--profile intranet`（自签证书 `--tls-self-signed-ack`、GitHub 显式禁用 `--github-disabled-ack` 且部署报告 `github=disabled`）；差异、判定与签字要求见 `intranet-pilot-start-standard.md`，操作步骤见 `pilot-execution-handbook.md`。

---

## 4. 试点范围与场景

| 维度 | 取值 |
|---|---|
| 组织 / 项目 | 1 个组织、1 个项目（独立于任何真实业务项目） |
| 参与者 | 2–5 名人类、2–4 个 Agent（至少两种 Runtime，例如 CLI 参考实现 + 自研 Agent） |
| 缺陷类型 | 1 类（从 `DefectCase` 支持的类型中选 1 个，例如「接口返回错误状态」） |
| 仓库 | 1 个受控沙箱仓库，开启分支保护与 required commit status |
| 周期 | 基线采集 3 天 → 运行 10 个工作日 → 收尾评估 2 天 |

**端到端场景（每个案件都必须走完）**：

1. 测试 Agent 发现疑似问题 → 创建 DefectCase 并附复现步骤、日志、截图（Artifact）。
2. 平台建 WorkItem，按最小必要参与者选择协作会话。
3. 开发 Agent 获取任务与上下文，与测试 Agent 多轮提问/补证（至少 1 轮 A2A 交互）。
4. 形成定性结论（`CONFIRMED` / `NOT_A_DEFECT` / `DUPLICATE`），结论必须关联证据。
5. 问题成立 → 开发 Agent 提交 PatchProposal 与根因说明。
6. 测试 Agent 执行独立回归验证，提交结构化验证报告。
7. 人类审核并作出合并决定（Decision，人类专属 `ack.decision.decide`）。
8. 合并授权快照发布为 GitHub commit status；批准后按授权合并。
9. 全流程可审计：每一步谁、何时、基于哪些证据、做了什么判断。
10. 至少 1 次受控故障（如 Agent 掉线或 Worker 重启）中任务不丢失、可恢复。

**试点样本量下限**：≥ 5 个 DefectCase，其中 ≥ 2 个 `CONFIRMED` 并走完修复—验证—合并；≥ 1 个 `NOT_A_DEFECT` 或 `DUPLICATE`（验证"先定性再修复"不被绕过）；≥ 1 次真实故障恢复演练。

---

## 5. 执行步骤

### P7-0 就绪（可立即执行，无需外部条件）

- 全量门禁复跑：`pnpm test:ci`、`pnpm test:migration`、`pnpm check:release`、`pnpm build`。
- 桌面演练（dry run）：用本地 `pnpm demo:up` + 参考 Connector CLI 走通 2 个案件的完整 10 步流程，记录操作步骤与阻塞点。
- 输出演练记录：`docs/development/pilot/dry-run-<date>.md`。

### P7-1 基线采集（E1–E7 就绪后 3 天）

- 按 `production-deployment.md` 部署生产栈并启用 `deploy/observability/`（Collector + Prometheus 告警）。
- 创建试点组织/项目/成员/Agent，配置 GitHub 接入与沙箱仓库分支保护。
- **试点开始前**执行一次 KPI 报告并保存为基线文件：

```bash
KPI_DATABASE_URL=postgresql://… pnpm kpi:report -- \
  --project <project-uuid> \
  --since <试点前 30 天> --until <试点开始时刻> \
  --out-dir docs/development/pilot/baseline
```

### P7-2 运行（10 个工作日）

- 每天：检查 `/api/v1/health/worker`、告警状态、DLQ 队列；异常按 `ops-runbook.md` 处置并记入运行日志。
- 每完成一个案件：记录案件 ID、耗时、参与主体、证据数、是否人工介入、是否返工。
- 第 5 天做一次中期回顾：KPI 是否无数据（`no_data` 说明数据未产生）、告警是否噪声过多、参与者是否遇阻。
- 受控故障演练 1 次：重启 Worker / 让 1 个 Agent 离线 30 分钟 / 模拟 1 个对象存储瞬时失败，记录恢复时长与恢复后状态一致性。

### P7-3 评估与收尾（2 天）

- 同一 `--project` 窗口执行终期 KPI 报告，并与基线对比：

```bash
KPI_DATABASE_URL=postgresql://… pnpm kpi:report -- \
  --project <project-uuid> \
  --since <试点开始时刻> --until <试点结束时刻> \
  --baseline docs/development/pilot/baseline/kpi-report-<stamp>.json \
  --out-dir docs/development/pilot/endline
```

- 抽样 3 个案件对照审计与证据链，人工核对定性是否正确、证据是否充分。
- 产出试点报告 `docs/development/pilot/pilot-report-<date>.md`（模板见 §9）。
- 冻结发现的问题清单，按 P1/P2 排入下一迭代。

---

## 6. 价值度量

### 6.1 15 项 KPI（schema 1.1，由 `kpi-report.mjs` 直接计算，口径见 `docs/development/kpi-metrics.md`）

| # | KPI | 试点期观察点 |
|---|---|---|
| 1 | 缺陷定性准确率 | 人工抽样核对（≥ 3 个案件）作为外部真值参考；报告口径为「证据可验证的定性」代理 |
| 2 | 证据溯源率 | 目标 ≥ 95% |
| 3 | Agent 交接成功率 | 目标 ≥ 95% |
| 4 | 任务完成率 | 目标 ≥ 80%（`DONE / (DONE + CANCELLED)`） |
| 5 | 平均协作耗时 | 记录基线时长，与终期对比；报告 `--baseline` 自动给 `h` 差值 |
| 6 | 人工介入比例 | 人工只应介入定性确认与合并审批；若远超此范围说明 Agent 能力或引导不足 |
| 7 | 消息投递/处理成功率 | 目标 ≥ 99%，死信为 0（除受控故障演练外） |
| 8 | 广播受众正确率 | 目标 = 100% |
| 9 | 故障恢复率 | 受控故障后任务可继续的比例 = 100% |
| 10 | 审计覆盖率 | 目标 ≥ 99%；未审计项必须可解释 |
| 11 | 跨项目越权事件 | **目标 0**（`--fail-on-violations` 退出码为 1 即报警） |

### 6.2 运行时指标（OBS-02 补齐）

- `relayforge_agent_online_ratio`：在线 Agent 数（在线窗口 = 心跳间隔 × 2，与 API 的 `presence.online` 同规则）。
- `relayforge_work_items_ratio{status}` 与 `relayforge_work_item_closures_total{outcome}`：WorkItem 积压与完成/取消速率。
- `relayforge_executions_ratio{status}` 与 `relayforge_execution_completions_total{outcome}`：Execution 成功/失败/取消/超时速率；告警阈值：30 分钟内终态 Execution 失败率 > 20%（10 分钟内持续）。
- 既有指标：投递成功/失败/重试/死信、Inbox 积压与最老年龄、租约过期、审批延迟、工件 finalize、验证结果、GitHub API/限流、越权拒绝。

### 6.3 对比方法

- 基线窗口与终期窗口分别生成 JSON 报告；终期报告通过 `--baseline <基线.json>` 输出每项指标的 `baselineValue`、`value`、`delta` 与 `baselineStatus`。
- 百分比指标的变化单位为百分点（`pp`），耗时类为小时（`h`），事件类为 `次`。
- 基线为 `no_data` 或当前为 `no_data` 时 `delta` 为 `null`，不虚构变化。
- 对比结果写入试点报告 §结果 表，**不得**只写结论不写数字。

---

## 7. 成功与退出标准

**试点判定为成功**（全部满足）：

1. 完成 ≥ 5 个 DefectCase（≥ 2 个 `CONFIRMED` 并合入沙箱仓库）。
2. 15 项 KPI 中无越权事件（#15 = 0）；消息投递成功率与消息处理成功率（AGENT 收件人）≥ 99%；Audit 覆盖率 ≥ 99%；证据溯源率 ≥ 95%。
3. 受控故障演练中恢复率 100%，无数据丢失或重复合并。
4. 参与人类与 Agent 都能在不求助实现方的情况下完成各自职责（由参与者确认）。
5. 试点报告给出可量化结论与明确的产品下一迭代项。

**提前终止 / 暂停条件**（任一出现即停，修复后重新评估）：

- 出现未授权合并或成功越权访问；
- 工件不可变语义被破坏（已 available 工件被覆盖/删除）；
- 数据丢失不可恢复，或备份恢复演练不通过；
- 影响试点范围以外的系统/人员。

---

## 8. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 外部条件不到位导致无法启动 | 进度停滞 | P7-0 桌面演练先验证流程；E1–E7 逐项确认，缺一项不启动 |
| 真实 GitHub Webhook 公网入口配置困难 | 合并状态同步失败 | 先用 `smee.io` 类中继验证链路（P1-5 已演练），生产以 nginx HTTPS 直连；`sync` fail-closed 不影响审批安全 |
| Agent 接入成本高 | 试点样本不足 | 使用 `examples/connector-cli` 与 SDK；记录接入耗时与阻塞点作为可用性数据 |
| 告警噪声 | 观察疲劳 | 告警规则按 13 条基线启用；试点中期检查阈值并记录调整理由 |
| 试点数据混入真实数据 | 合规风险 | E6 合规确认；仅沙箱仓库与合成缺陷；项目独立隔离 |
| 单 Worker 吞吐瓶颈（基准 ~137 deliveries/s） | 试点规模下人少，预计不触发 | 若消息积压持续 > 100 或排空时间 > 10 分钟，按 `scale-benchmark.md` §6 触发多 Worker / 分片优化 |

---

## 9. 试点报告模板（`docs/development/pilot/pilot-report-<date>.md`）

```markdown
# 试点报告 — <日期>

## 1. 范围与参与者
- 部署环境（主机/域名/TLS/S3/GitHub 凭据形态）：
- 参与者（人类角色 / Agent Runtime 与版本）：
- 周期与窗口：

## 2. 案件清单
| 案件 | 定性 | 是否合入 | 耗时 | 参与 Agent | 证据数 | 人工介入 | 返工 |
|---|---|---|---|---|---|---|---|

## 3. KPI 基线与终期对比
（粘贴 `kpi-report --baseline` 的「基线对比」表；注明窗口与作用域）

## 4. 受控故障演练
- 注入方式 / 持续时长 / 恢复时间 / 恢复后状态校验：

## 5. 参与者反馈（可用性）
- 人类操作与审批：
- Agent 接入与运行：
- 阻塞问题（编号 / 严重度 / 归属）：

## 6. 结论
- 是否达到 §7 成功标准（逐条对账）：
- 发现的问题与下一步排期：
```

---

## 10. 与路线图的衔接

- **完成后**：本阶段不设新的里程碑编号，直接按试点报告的问题清单迭代；若出现问题属于已知「后续增强」（01 §6.4：动态订阅、自动组队、语义路由等），仅记录触发条件，不提前实现。
- **文档口径**：`doc-errata #7`（05 §16 阶段口径）待人类决定；本计划不改变 01/02/04/05/06 基线文本。
- **成熟度**：试点期间对外仍标 `Early Preview / Internal Pilot Candidate`，不宣称 Production Ready。
