# Phase 7 本地替代试点测试方案（Pilot-D）

**关联**：`docs/development/phase7-pilot-plan.md`（真实试点计划与 E1–E7 外部条件）；`docs/development/pilot/pilot-report-local.md`（本轮执行报告）；`scripts/pilot/`（可复跑实现）。

**定位**：真实试点被 E1–E7（部署主机/TLS、真实 S3、GitHub 凭据与公网 Webhook、受控沙箱仓库、2–5 名人类 + 2–4 个异构 Agent、合规确认、Agent 运行环境）阻塞时，用**当前可掌握的全部本地资源**构建一个尽可能充分的替代试点：不 mock 产品逻辑，只替换外部依赖；对真实生产构建产物、真实 TLS 入口、真实 PostgreSQL、真实 OTel/Prometheus 告警栈、真实浏览器做端到端验证，并把「降级/故障/越权/一致性」作为一等验收对象。

---

## 1. 目标与判定原则

1. **最大化等价覆盖**：E1–E7 每一项都用本地方案给出等价物与证据，只承认无法等价的部分（§8）。
2. **验证真实制品**：运行 `dist/main.js`、`dist/worker.js` 与 `frontend/dist` 生产构建，经生产 nginx TLS 配置（自签证书，`NODE_EXTRA_CA_CERTS`）访问，不绕过鉴权/审计/策略层。
3. **带对照组**：同一套 KPI 报告在独立「人工基线项目」（`pilot-baseline`，仅人类两步定性）与「试点项目」（`pilot-checkout`，7 个端到端案件）分别计算后对比；安全探针在独立 `pilot-probes` 项目执行，避免污染试点 KPI 的越权计数。
4. **负向与故障优先**：越权、非法签名/仓库 webhook、GitHub 429/503 fail-closed、Worker SIGKILL、Agent 离线、S3 中断与恢复、备份恢复必须实际注入并断言恢复后状态。
5. **可审计、可复跑**：每个阶段落盘 JSON/截图证据；脚本幂等（重复执行不产生重复主体与案件）；全部数据为合成数据。

---

## 2. 本地环境拓扑与 E1–E7 映射

| 外部条件 | 本地等价实现 | 端点 / 位置 | 证据形态 |
|---|---|---|---|
| E1 部署主机 + 域名 + TLS | 生产 nginx 配置（`deploy/nginx/`）改写端口 5443 + 自签证书 `deploy/certs/` | `https://127.0.0.1:5443/api/v1` | 全流程请求均走该 HTTPS 入口；浏览器验证 `ignoreHTTPSErrors` |
| E2 真实 S3 | `adobe/s3mock:latest`（显式开启 Versioning，预签名上传/下载） | `http://127.0.0.1:59000`，桶 `relayforge-artifacts` | `/health/dependencies` objectStorage=ok、versioning=Enabled；S3 中断与恢复演练 |
| E3 GitHub 凭据 + Webhook | `scripts/pilot/stubs.mjs`：PR REST、commit status、HMAC-SHA256 签名 webhook、`__admin` 故障注入（429/503）与 OTLP sink | `http://127.0.0.1:58001`；OTLP sink `54318` | PR 注册/同步/合并事件、429/503 注入下的 fail-closed 断言 |
| E4 受控沙箱仓库 | `scripts/pilot/lib/fixture.mjs`：本地生成 6 个真实 git 仓库（`main` 含缺陷 + `fix`/`fix-bad` 分支） | `.demo/pilot/fixture/` | 验证 Agent 实际 `git apply`、`node --test` 与独立回归 |
| E5 人类 + 异构 Agent | 3 名人类（lead=ORG_ADMIN+PROJECT_ADMIN、reviewer=ORG_ADMIN+PROJECT_ADMIN、auditor=ORG_ADMIN+PROJECT_VIEWER）+ 3 个异构 Agent（`python-stdlib` / `typescript-sdk` / `node-cli`，`scripts/pilot/agents/`） | `POST /projects/:id/agents` presence；`.demo/pilot/logs/agent-*.log` | 在线 presence 3/3、Inbox ACK/PROCESSED 审计、离线恢复 |
| E6 数据合规 | 全部合成数据；独立数据库 `relayforge_pilot`、独立组织 `pilot-sandbox`、3 个独立项目（基线/试点/探针） | `.demo/pilot/workspace.json` | KPI 按项目隔离；无真实客户/生产数据 |
| E7 Agent 运行环境 | 3 个 Agent 进程均仅做出站 HTTPS 轮询（无监听端口），通过正式 Agent 凭据 + 心跳 | `scripts/pilot/agents-cli.mjs` | 进程 PID、心跳在线、Inbox 拉取/确认/处理审计 |

**网络与端口一览**：PostgreSQL `55432`、s3mock `59000`、GitHub 桩 `58001`、OTLP sink `54318`、OTel Collector OTLP `4318` / Prometheus exporter `8889`、Prometheus `59090`、API（直连）`53000`、API（经 nginx TLS）`5443`。

**可复跑组件**：`scripts/pilot/stack.mjs`（起停 5 个容器 + 桩 + API + Worker）、`setup.mjs`（幂等建组织/项目/成员/Agent/会话/频道/夹具/PR）、`agents-cli.mjs`（启停 3 个 Agent）、`run.mjs`（7 个阶段主驱动）、`browser-check.py`（Playwright 浏览器验证）、`scripts/kpi-report.mjs`（15 项 KPI，schema 1.1）、`scripts/backup-restore-drill.mjs`（备份恢复）。

---

## 3. 测试数据与案件矩阵

**试点项目（`pilot-checkout`）7 个案件**（triage Agent 由 lead 在群组会话中发送指令驱动，全部为合成缺陷）：

| 案件 | 夹具缺陷 | 期望路径 | 关键断言 |
|---|---|---|---|
| P-01 | `checkout-null-order` | 确认 → 修复 → 验证通过 → 批准 → 合并 | 补丁 PASSED→APPROVED→MERGED；GitHub 429 注入下 sync 502 且不发布 success，恢复后成功 |
| P-02 | `timezone-format` | 同上（叠加 Worker SIGKILL 故障） | Worker 被杀期间指令不丢；重启后恢复；GitHub 503（PR 读取）注入 fail-closed |
| P-03 | `discount-rounding` | 确认 → v1 坏修复验证 FAILED → v2 返工 PASSED → 批准 → 合并 | 2 个补丁；v1 FAILED/SUPERSEDED，v2 PASSED/MERGED；PR synchronize 更新 head |
| P-04 | `stock-overflow` | 确认 → 开发 Agent 请求补充证据（`NEED_MORE_EVIDENCE`）→ 补证 → 确认 → 合并 | 证据 ≥3，状态回到 INVESTIGATING 并可继续；最终 MERGED |
| P-05 | `currency-symbol` | 确认 → 验证通过 → reviewer 拒绝审批 | 决策 REJECTED、工作项 CANCELLED、补丁未合并 |
| P-06 | `pagination-offbyone` | 定性 NOT_A_DEFECT（叠加 triage Agent 离线故障） | 离线期间不创建缺陷；presence 离线判定；重启后补处理；工作项 CANCELLED |
| P-07 | `checkout-null-order`（重复报告） | 定性 DUPLICATE | 不允许建补丁；工作项 CANCELLED |

**基线项目（`pilot-baseline`）**：仅由人类完成 2 个缺陷（B-01 CONFIRMED、B-02 NOT_A_DEFECT）的建案-取证-定性-关单，用于产生 KPI 对照基线。**探针项目（`pilot-probes`）**：承载跨项目越权探针，确保 `cross_project_unauthorized_events` 试点口径为 0。

---

## 4. 测试矩阵

### 4.1 端到端流程（7 案件）

- 每个案件覆盖：指令 → 缺陷创建 → 证据上传（预签名 S3）→ 挂载证据 → 状态机推进（`SUSPECTED→EVIDENCE_COLLECTION→INVESTIGATING→CONFIRMED/…`）→ Agent 交接（HANDOFF，Agent 收件 Inbox 均 PROCESSED）→ 补丁提案 → 独立验证（结构化 test-report + 可信 Runner 证明校验）→ 人类审批（`ack.decision.decide` 仅 HUMAN）→ status 同步 → 合并 webhook → 工作项终态。
- 断言以数据库/API 读回、审计事件、桩状态、验证报告与 WorkItem 状态为准，不以 Agent 日志自述为准。

### 4.2 受控故障与恢复

| 注入 | 方式 | 断言 |
|---|---|---|
| Worker SIGKILL | `kill -9` Worker 后发送 P-02 指令，再经 `stack.mjs restart worker` 拉起 | 停机窗口内缺陷不创建；重启后 Outbox 保留并完成；记录恢复耗时 |
| triage Agent 离线 | 停 `pilot-test-agent` 进程后发送 P-06 指令，待 presence 离线后重启 | 离线窗口内缺陷不创建；presence 判定离线；重启后 Inbox 补处理 |
| S3 中断 | 停止 `pilot-s3` 容器 → 上传 → 重启容器并重建桶 → 重试上传/下载 | 中断期 `/health/dependencies` objectStorage=error 且上传被拒；恢复后重新上传成功、下载 sha256 一致；记录恢复耗时 |
| 瞬时 Inbox 写入失败（重试演练） | 仅对 triage Agent 临时安装 PostgreSQL `BEFORE INSERT` 触发器，投递一条合成探针消息后立即移除 | 首次投递失败进入 `RETRY`（`attempt_count=1`），退避后恢复送达（`attempt_count=2`）、Outbox `DONE`、无死信；产生 KPI #13 真实样本 |
| GitHub 429（发布 status） | 桩注入 `rateLimited:true` 后调用决策 sync | 返回 502；期间桩未收到该 head 的 success status；解除后 sync 成功并发布 success |
| GitHub 503（读取 PR） | 桩注入 `prReadStatus:503` 后调用 sync | 返回 502；不发布 success；解除后成功 |
| 告警演练 429 | 桩 `prReadStatus:429` 下对已拒绝补丁发起 merge-authorization | 返回 502、不产生新决策、决策数不变；触发 `RelayForgeGitHubRateLimited` 告警 |

### 4.3 安全负向探针（独立探针项目 + 真实审批）

| 探针 | 期望 |
|---|---|
| 未认证读取项目缺陷 | 401 |
| auditor（`PROJECT_VIEWER`）创建缺陷 | 403 `ROLE_PERMISSION_MISSING` |
| auditor 读取非成员项目（IDOR） | 403/404 |
| Agent token 调用人类专属审批 | 403 |
| 伪造 HMAC 签名的 GitHub webhook | 401 |
| 合法签名但仓库不在允许列表的 webhook | 200 `delivery processed` 且不触碰任何试点补丁（PR 快照不变） |
| auditor 对真实合并授权决策执行批准 | 403（决策状态不变） |

### 4.4 可观测性与告警

- OTLP → Collector → Prometheus 目标 `relayforge-collector=up`；13 条生产告警规则全部加载且 `health=ok`。
- 查询并落盘 11 组 PromQL：在线 Agent 比例、Inbox 待处理、Outbox 积压、执行完成/验证运行/工作项关闭/决策结果/工件 finalize/GitHub 请求与限流/策略拒绝计数。
- 告警命中验证（零值预注册后）：一次性 `increase()` 告警引用的 counter/label 组合在启动时预注册 0 基线；本轮复跑中单次 429 与 P-03 失败验证分别使 `RelayForgeGitHubRateLimited` 与 `RelayForgeVerificationFailures` 首次增量即进入 firing（见 `observability-closure-report.md` 与 `pilot-report-local.md` §7）；OTLP sink 同时验证 traces 与 logs 管线（metrics 按架构决定仅走 Prometheus）。
- OTLP sink 统计 trace 请求数与字节数；应用日志字节数；Worker `/health/worker` 状态。

### 4.5 一致性与恢复演练

- **审计抽样**：按 200/页拉取试点项目全部审计事件（2027-01-02 复跑 535 条 / 31 类动作），断言 8 个关键动作均出现（缺陷创建/定性、补丁提案、验证请求/完成、合并请求/授权同步/合并），输出动作分布。
- **S3 版本化**：`/health/dependencies` versioning=Enabled；中断恢复后 re-upload 与下载摘要一致。
- **备份恢复**：调用 `scripts/backup-restore-drill.mjs` 对 `relayforge_pilot` 做 `pg_dump` → 新建库恢复 → 断言迁移数（13）、表数（44）、逐表行数（2027-01-02 复跑 1970）完全一致 → 用恢复库启动生产构建 API → 健康检查 → 以 lead 登录执行 WorkItem 写入/读回 → 下载工件字节并校验 sha256（使用 S3 恢复后上传的 `pilot-s3-recovery.log`，通过新增的 `DRILL_VERIFY_ARTIFACT_ID` 指定）。

### 4.6 浏览器端到端（Playwright / Chromium）

- 以试点 lead 登录 `https://127.0.0.1:5443`，忽略自签证书错误，逐一访问 15 个视图/路由：登录页、项目总览、缺陷列表、缺陷详情（P-03）、缺陷详情整页（返工链 `已替代`/`已合入`/`失败`）、工作项、协作会话、公告栏、证据工件、Agent 管理、成员与权限、审计日志、运行健康、人工审批（全部页签含已拒绝）、P-05 已拒绝审批详情。
- 每页断言关键文案（如总览 `7` 个缺陷、`3 / 3` 在线 Agent；P-03 返工历史；P-05 `已拒绝`），输出 PNG 截图到 `docs/assets/pilot/`；要求 0 console error、0 page error。

---

## 5. 通过标准（退出条件）

| 维度 | 通过标准 |
|---|---|
| 案件 | 7/7 闭环：4 合并（含 1 例返工 + 1 例补证）、1 审批拒绝、2 非缺陷/重复；无卡死/需人工兜底 |
| 安全探针 | 7/7 命中期望状态码/行为；`cross_project_unauthorized_events = 0` |
| 故障恢复 | 6 类注入全部按预期降级并在解除后恢复；无丢单、无越权成功 |
| 可观测性 | 13/13 规则加载且 health=ok；目标 up；OTLP trace 正常到达；至少一条告警经真实增量触发 |
| 一致性 | 备份恢复 `exit=0` 且迁移/表/行数一致、业务读写与工件下载校验通过；审计关键动作 8/8 |
| 浏览器 | 15/15 视图通过断言、0 console/page error、截图落盘 |
| KPI | `kpi-report --fail-on-violations` 退出码 0；越权事件 0；无 `violation` |

---

## 6. 本轮执行结果摘要

完整数据见 `docs/development/pilot/pilot-report-local.md`、`pilot-kpi.md/.json`、`baseline-kpi.json`、`inbox-metric-defect-evidence.json` 与 `docs/assets/pilot/*.png`。

| 项 | 结果（2027-01-02 复跑，schema 1.1） |
|---|---|
| KPI 窗口 | 试点 `2027-01-02T11:42:20.291Z → 11:42:58.995Z`；基线 `11:42:17.221Z → 11:42:19.738Z` |
| KPI 读数 | 缺陷定性准确率 100%（7/7）、证据溯源 100%（15/15）、缺陷确认率 71.43%（5/7）、Agent 交接 100%（7/7）、目标任务完成率 57.14%（4/7，3 个取消均为治理结果）、平均协作耗时 1.96 s（基线 0.41 s）、人工介入比例 41.38%（12/29，基线 100%）、消息投递成功率 100%（340/340）、消息处理成功率（AGENT 收件人）100%（145/145）、广播受众 100%（1/1）、已批准修复合入率 100%（4/4）、**故障恢复率 100%（1/1，basis=delivery）**、审计覆盖 100%（128/128）、越权事件 0 |
| 故障 | Worker SIGKILL 恢复 4647ms；Agent 离线判定 7657ms / 恢复 9987ms；S3 中断上传被拒、恢复 44ms；GitHub 429/503 均 502 fail-closed 后恢复；瞬时 Inbox 写入失败首次 `RETRY`（`attempt_count=1`）→ 退避后送达（`attempt_count=2`，无死信） |
| 可观测性 | 13 规则 health=ok；告警演练 502 且不建决策；零值预注册后 `RelayForgeGitHubRateLimited`、`RelayForgeVerificationFailures` 首次增量即 firing；OTLP traces 16 次 / 269,191 B、logs 8 次 |
| 一致性 | 审计 535 条 / 31 类动作 / 关键动作 8/8；备份恢复 44 表 / 13 迁移 / 1970 行一致 + 业务读写 + 工件 sha256 校验通过 |
| 浏览器 | 15/15 视图通过，0 console/page error |

> 2027-01-01 首轮（schema 1.0、11 项 KPI、无重试样本）历史读数见旧版报告记录；当前以 `docs/development/pilot/pilot-report-local.md` 与 `pilot-kpi.{json,md}` 为准。

**试点暴露并修复的产品缺陷（2 项）**：

1. **告警规则指标名与 OTel Prometheus 导出不一致**：ObservableGauge 在 Prometheus 侧带 `_ratio` 后缀（`relayforge_outbox_backlog_ratio`、`relayforge_agent_online_ratio`、`relayforge_work_items_ratio`、`relayforge_executions_ratio`），原告警规则与文档缺少后缀，导致 3 条规则（Outbox 积压 2 条、Agent 在线 1 条）永远无数据。已修复规则与文档并重载验证。
2. **Inbox 指标/worker 健康把人类收件箱计入 PENDING**：ack/process 仅允许 AGENT 主体，人类收件条目永久 `PENDING`，试点中 194 条人类 PENDING 导致任何群组消息 5 分钟后 `/health/worker` 永久 `degraded`、`RelayForgeInboxPendingAgeHigh` 永久 firing；同时指标此前仅在首次记录时懒注册，空闲 Worker 不导出 gauge。已限定 `recipient.kind = 'AGENT'` 并在启动时注册全部指标，补充单测/集成断言；修复前后证据见 `docs/development/pilot/inbox-metric-defect-evidence.json`。

**环境/方案侧修正（非产品缺陷）**：s3mock 为内存存储，S3 中断重启后需重建桶（`run.mjs` 增加 `ensureS3Bucket()`）；桩 `__admin/pulls/:n/{synchronize,merge}` 路径索引越界导致 404（已修）；合成验证 Agent 报告 `environment` 含 Schema 不允许的 `timeoutMs`（已删）；`backup-restore-drill.mjs` 增加可选 `DRILL_VERIFY_ARTIFACT_ID`（默认行为不变）。

---

## 7. 复跑步骤

```bash
# 0. 构建生产产物（dist + frontend/dist）
pnpm build

# 1. 启动本地替代栈（PostgreSQL / s3mock / OTel Collector / Prometheus / nginx TLS / 桩 / API / Worker）
node scripts/pilot/stack.mjs up

# 1b. 首次运行需引导试点组织与初始管理员（密码与 scripts/pilot/lib/config.mjs 的 PILOT_USERS.lead 一致）
DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:55432/relayforge_pilot \
node applications/relayforge-engineering/backend/dist/cli/bootstrap.js \
  --email pilot-lead@relayforge.local --password 'Pilot-Lead-2027!' \
  --name 'Pilot Lead' --org-name 'Pilot Sandbox' --org-slug pilot-sandbox

# 2. 全流程执行（setup → baseline → probes → pilot → observability → consistency → report）
NODE_EXTRA_CA_CERTS=$PWD/deploy/certs/fullchain.pem node scripts/pilot/run.mjs

# 单阶段复跑示例
NODE_EXTRA_CA_CERTS=$PWD/deploy/certs/fullchain.pem node scripts/pilot/run.mjs --only consistency

# 3. 浏览器端到端截图与断言；随后重生成报告以纳入浏览器统计
python3 scripts/pilot/browser-check.py
NODE_EXTRA_CA_CERTS=$PWD/deploy/certs/fullchain.pem node scripts/pilot/run.mjs --only report

# 4. 清理（同时停止 3 个试点 Agent 进程与 5 个容器）
node scripts/pilot/stack.mjs down
```

注意：`.demo/pilot/` 为本地产物目录（已 gitignore）；重复完整运行时需删除 `.demo/pilot/workspace.json` 并重置 `relayforge_pilot` 数据库（`stack.mjs up` 会重建容器，但已建主体/案件在数据库中保留，脚本幂等处理）。

---

## 8. 局限与未覆盖项

- **真实 GitHub**：未验证真实速率限制策略、分支保护/required status 的实际拦截、公网 Webhook 重试与 GitHub App 凭据轮换；以桩的 429/503、HMAC 签名、非允许仓库与 PR 状态机等价验证 fail-closed 路径。
- **真实 S3**：未验证跨区域复制、生命周期、真实 KMS/SSE 与并发一致性；s3mock 为内存实现，重启后历史对象字节丢失（数据库记录仍为 AVAILABLE），备份恢复演练因此校验恢复后上传的制品；生产持久对象存储不存在此问题，但建议在真实试点中复跑本方案的校验路径。
- **真实人类团队**：3 个本地账号无法度量协作感受、组织阻力与非开发者上手成本；需真实试点 E5 补充。
- **时间尺度**：单次本地试点约 40 秒完成 7 案件（`average_collaboration_time` 已按秒计，复跑为 1.96 s）；真实 10 个工作日的耗时/噪声/告警阈值需真实试点校准。
- **故障恢复率样本量**：复跑通过受控瞬时 Inbox 写入失败产生 1 条真实 Delivery 重试样本（1/1=100%），只证明 KPI 口径与恢复路径，不代表真实故障发生率或大样本统计置信度。
- **告警语义**：零值预注册已消除一次性 `increase()` 告警的首次增量漏报（Pilot-D 复跑与 `promtool` 规则测试均验证首次 firing）；但告警窗口、持续时间与抑制策略仍需在真实试点中按噪声水平校准。
- **Agent 崩溃恢复**：已验证 triage Agent 离线（Inbox 持久化补处理）与 Verify Agent 启动扫描恢复，未覆盖「开发 Agent 等待审批期间崩溃后自动续跑」。
- **性能/规模**：未包含吞吐、并发与长时间浸泡测试（已有独立 `scale-benchmark` 与容量基线）。
