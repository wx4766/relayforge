# Phase 7 本地替代试点报告（Pilot-D）

生成时间：2027-01-01T10:38:22.946Z

## 1. 结论

- 7 个端到端案件全部闭环：4 个合并、1 个审批拒绝、2 个非缺陷/重复；返工路径（P-03）观察到 2 个补丁提案并最终合并。
- 安全探针 7/7 通过；跨项目越权事件 0 次（目标 0）。
- 受控故障：Worker SIGKILL、Agent 离线、S3 中断、GitHub 429/503 均按预期降级/恢复：S3 中断期间上传被拒绝=true，Worker 故障恢复耗时=4635ms，Agent 离线恢复耗时=10004ms。
- 可观测性：Prometheus 加载 13 条告警规则，观测到活动告警 RelayForgeGitHubRateLimited；OTLP sink 收到 traces=234（2579187 字节）metrics=0 logs=0。
- 备份恢复演练退出码 0；审计抽查关键动作齐备：8/8。
- 试点暴露并修复 2 项真实实现缺陷：3 条告警规则的 ObservableGauge 指标名缺少 `_ratio` 后缀；Inbox 指标与 `/health/worker` 将人类收件箱计入 PENDING 导致永久 degraded 与告警（证据：`docs/development/pilot/inbox-metric-defect-evidence.json`）。

## 2. 环境映射（E1–E7）

| 外部条件 | 本地替代实现 | 证据 |
|---|---|---|
| E1 主机/域名/TLS | 生产 nginx 配置（端口 5443，自签证书 deploy/certs）| 全流程经 HTTPS https://127.0.0.1:5443/api/v1 |
| E2 真实 S3 | adobe/s3mock（端口 59000），已开启 Versioning 并走预签名上传/下载 | /health/dependencies objectStorage=ok versioning=Enabled；S3 中断演练 |
| E3 GitHub | scripts/pilot/stubs.mjs 模拟 REST + 签名 webhook + __admin 故障注入 | PR 注册/同步/合并事件与 429/503 注入 |
| E4 沙箱仓库 | scripts/pilot/lib/fixture.mjs 生成 6 个真实 git 仓库（main 缺陷 + fix/fix-bad）| 验证 Agent 实际 git apply + node --test |
| E5 参与者 | 3 名人类（lead/reviewer/auditor）+ 3 个异构 Agent（python-stdlib / typescript-sdk / node-cli）| /projects/:id/agents presence、各 Agent 日志 |
| E6 数据合规 | 全部合成数据；独立数据库 relayforge_pilot；独立组织 pilot-sandbox | baseline/probe 项目隔离 KPI 口径 |
| E7 Agent 出站 | 3 个 Agent 均只做出站 HTTPS 轮询，无监听端口 | 仅轮询 inbox/heartbeat |

## 3. 案件执行结果

| 案件 | 模式 | 缺陷 | 补丁/验证 | 治理结果 | 耗时(s) | 结果 |
|---|---|---|---|---|---|---|
| P-01 | CONFIRMED | 8a97826d | PASSED | APPROVED | 10.1 | MERGED · 工作项 DONE |
| P-02 | CONFIRMED | c919147f | PASSED | APPROVED | 6.1 | MERGED · 工作项 DONE |
| P-03 | CONFIRMED-REWORK | b832413a | PASSED（2 个补丁：v1 FAILED→SUPERSEDED，v2 PASSED） | APPROVED | 9.3 | MERGED · 工作项 DONE |
| P-04 | CONFIRMED | 5778ff76 | PASSED | APPROVED | 9.8 | MERGED · 工作项 DONE |
| P-05 | CONFIRMED | 5db73fd7 | PASSED | REJECTED | 7.7 | 审批拒绝 · 工作项 CANCELLED |
| P-06 | NOT_A_DEFECT | c26ffc0c | 不适用 | NOT_A_DEFECT | 6.2 | NOT_A_DEFECT · 已定性，工作项 CANCELLED |
| P-07 | DUPLICATE | c26ed3de | 不适用 | DUPLICATE | 4.9 | DUPLICATE · 已定性，工作项 CANCELLED |

## 4. 受控故障与恢复

| 故障 | 注入 | 观测 | 结果 |
|---|---|---|---|
| Worker SIGKILL | kill -9 worker 后发送 P-02 指令 | 台账创建=false，恢复耗时 4635ms | ✅ 重启后恢复 |
| Agent 离线 | 停 triage Agent 后发送 P-06 指令 | 离线期间创建=false，presence 离线判定 7675ms，恢复 10004ms | ✅ 重启后补处理 |
| S3 中断 | 停止 pilot-s3 容器 | 依赖状态=error，上传被拒=true | ✅ 恢复后上传/下载哈希一致=true |
| GitHub 429 rate limit during status publication | 注入后 sync | 故障 HTTP 502；期间未发布成功状态=是 | ✅ 解除后 sync 成功=是 |
| GitHub 503 during pull request read | 注入后 sync | 故障 HTTP 502；期间未发布成功状态=是 | ✅ 解除后 sync 成功=是 |

## 5. 安全负向探针

| 探针 | 期望 | 实测 | 结果 |
|---|---|---|---|
| unauthenticated project defect read rejected | 401 | 401 | ✅ |
| auditor with PROJECT_VIEWER cannot create a defect (role missing) | 403 | 403 | ✅ |
| auditor cannot read a project they are not a member of (IDOR probe project) | 403/404 | 403 | ✅ |
| Agent token cannot invoke human-only decision approval | 403 | 403 | ✅ |
| GitHub webhook with invalid signature rejected | 401 | 401 | ✅ |
| Signed webhook for a disallowed repository touches no pilot patch | 200 | 200 | ✅ |
| auditor cannot approve a real merge authorization decision | 403 | 403 | ✅ |

## 6. KPI 对比（人工基线项目 vs 本地试点项目）

| 指标 | 人工基线 | 本地试点 | 变化 |
|---|---|---|---|
| 缺陷定性准确率 | 100% (2/2) | 100% (7/7) | 0 |
| 证据溯源率 | 100% (2/2) | 100% (15/15) | 0 |
| Agent 交接成功率 | 无数据 | 100% (7/7) | — |
| 任务完成率 | 50% (1/2) | 57.14% (4/7) | +7.14 |
| 平均协作耗时 | 0 h | 0 h | 0 |
| 人工介入比例 | 100% (6/6) | 41.38% (12/29) | -58.62 |
| 消息投递/处理成功率 | 100% (1/1) | 100% (335/335) | 0 |
| 广播受众正确率 | 100% (1/1) | 100% (1/1) | 0 |
| 故障恢复率 | 无数据 | 无数据 | — |
| 审计覆盖率 | 100% (7/7) | 100% (127/127) | 0 |
| 跨项目越权事件 | 0 次 | 0 次 | 0 |

- 基线窗口：2027-01-01T10:18:04.392Z → 2027-01-01T10:18:06.806Z
- 试点窗口：2027-01-01T10:18:07.350Z → 2027-01-01T10:18:38.920Z
- 越权事件（目标 0）：0
- 完整指标 JSON：`docs/development/pilot/pilot-kpi.json`，基线：`docs/development/pilot/baseline-kpi.json`（**均为 schema 1.0**；1.1 口径复算见 `pilot-kpi.md` 末尾，精确值需在原库重跑新脚本）
- 口径说明（2027-01-02 G3 更新）：原表为 schema 1.0 读数。schema 1.1 将任务完成率拆为**目标任务完成率 57.14%（4/7，DONE）**与**工作项取消率 42.86%（3/7）**，并新增**缺陷确认率 71.43%（5/7，CONFIRMED；P-06 NOT_A_DEFECT、P-07 DUPLICATE 为合理治理终止）**与**已批准修复合入率 100%（4/4）**；3 个 CANCELLED 仍为治理结果（审批拒绝/非缺陷/重复），不是异常失败。
- 口径说明（2027-01-02 G3 更新）：平均协作耗时在 schema 1.1 以**秒**计（保留 2 位小数，<0.01 s 显示 `<0.01 s`），修复旧版「4.9–10.1 秒显示为 0 h」的四舍五入缺陷；Pilot-D 原库重跑新脚本即可得到秒级读数（本报告的 0 h 属 schema 1.0 历史读数）。
- 口径说明（2027-01-02 G3 更新）：旧版「消息投递/处理成功率 100%（335/335）」在 1.1 拆为**消息投递成功率 100%（335/335）**与**消息处理成功率（仅 AGENT 收件人）100%（142/142）**；旧版 42.39% 的 Inbox 处理率包含 193 条人类只读收件箱的永久 PENDING，已按设计排除。
- 口径说明：故障恢复率无数据——窗口内 Outbox 重试（attempts>0）与 Delivery 重试（attempt_count>1）均无样本；本次注入的进程/容器级故障经重启与 Inbox 重投恢复，不落在该指标的样本口径内。

## 7. 可观测性与一致性

- Prometheus 目标：relayforge-collector=up
- 告警规则：13 条（health=ok 13 条）；当时活动告警：RelayForgeGitHubRateLimited(firing, value=1.0169491525423728e+00)
- 告警命中：RelayForgeGitHubRateLimited=已触发、RelayForgeVerificationFailures=未触发
- 告警演练：对已拒绝的 P-05 补丁在注入 429 后调用合并授权（只读 PR 快照），接口返回 502，决策数 1→1（未新建决策=true）。
- 告警触发说明（历史读数，**已由 G2 修复**）：RelayForgeGitHubRateLimited 依赖 `increase(relayforge_github_rate_limited_total[5m])`；计数器首次增量生成的序列在 Prometheus 首个样点已为 1，需第二次增量才能算出 increase，告警演练第二次注入 429 后该表达式读数为 commit_status.create=0、pull_request.get=1.0169491525423728 并进入 firing（随后随 5 分钟窗口自然恢复）。RelayForgeVerificationFailures 规则 health=ok，本次 `increase(...{status=~"FAILED|ERROR"}[10m])` 读数为 FAILED=0：`relayforge_verification_runs_total{status="FAILED"}=1`（P-03 v1 失败验证）为一次性增量，窗口内无第二次失败，属预期未触发。→ **2027-01-02 修复**：`ALERT_COUNTER_PRIMES` 在 instrument 创建时预注册零值基线，单次增量即可 firing；已用 `promtool test rules` 与真实 Collector→Prometheus 管道验证（`docs/development/observability-closure-report.md` §3）。
- 本轮修复的真实缺陷：ObservableGauge 指标在 Prometheus 导出时带 `_ratio` 后缀（`relayforge_outbox_backlog_ratio`、`relayforge_agent_online_ratio`、`relayforge_work_items_ratio`、`relayforge_executions_ratio`），原告警规则与文档缺少后缀，导致 3 条规则（Outbox 积压 2 条、Agent 在线 1 条）永远无数据；已修正 `deploy/observability/prometheus-alerts.yml`、`docs/development/rf-014-opentelemetry.md` 与 `docs/development/phase7-pilot-plan.md` 并重载验证。
- Inbox 指标健康口径修复：试点中观测到 194 条 PENDING 收件条目全部属于人类成员（Agent 收件 142 条均已 PROCESSED），`/health/worker` 显示 `degraded`（inbox.pending=194，oldestPendingAgeSeconds 持续增长）且 `RelayForgeInboxPendingAgeHigh` 永久 firing；已将所有统计限定为 `recipient.kind = AGENT`，并让 `ObservabilityService` 启动即注册全部指标（此前空闲 Worker 仅在首次记录指标后才导出 gauge）。修复后 `/health/worker` 为 ok、inbox.pending=0、告警恢复。
- OTLP 接收统计：{"traces":{"requests":234,"bytes":2579187,"lastAt":"2027-01-01T10:38:04.762Z"},"metrics":{"requests":0,"bytes":0,"lastAt":null},"logs":{"requests":0,"bytes":0,"lastAt":null},"other":{"requests":0,"bytes":0,"lastAt":null}} —— **2027-01-02 G1 解释与修复**：`metrics=0` 为架构预期（metrics 固定经 Collector Prometheus exporter `:8889` 抓取，不向 OTLP 后端转发）；`logs=0` 因当时 Collector 无 `logs` 管线（应用已发 OTLP logs 但无接收管道），现已新增 `logs` 管线并实测 sink `logs>0`（`docs/development/observability-closure-report.md` §4）。
- 审计抽查：样本 527 条；动作分布：delivery.processed=142、delivery.acknowledged=142、message.sent=66、work_item.status_changed=7、execution.completed=4、relayforge.engineering.patch.merged=4、relayforge.engineering.merge.authorization_synced=4、decision.approved=4、relayforge.engineering.merge.requested=5、relayforge.engineering.verification.completed=6、artifact.available=28、artifact.upload_requested=29、artifact.download_url_issued=7、relayforge.engineering.verification.requested=6、execution.failed=1、decision.rejected=1、relayforge.engineering.patch.proposed=6、execution.started=5、relayforge.engineering.merge.sync_blocked=1、relayforge.engineering.patch.superseded=1、relayforge.engineering.defect.classified=7、relayforge.engineering.defect.status_changed=17、relayforge.engineering.defect.evidence_added=8、authz.denied=3、relayforge.engineering.defect.created=7、work_item.created=7、announcement.published=1、channel.created=1、conversation.created=1、project.membership.granted=5、project.created=1
- 备份恢复演练：exit=0
  - 摘要：[drill] starting built API against the restored database / [drill] restored API ready (db=ok, migrations=ok) / [drill] business read/write on restored API: write+read ok (workItem=3df66e39-0fc4-4b3d-8398-ddec4607e29b) / [drill] artifact byte check ok (pilot-s3-recovery.log, 49 bytes, sha256=75a06a0b5b17d3e5…) / [drill] DRILL PASSED {"ok":true,"backupFile":"/workspace/RelayForge/.demo/pilot/backup-drill/relayforge-drill-20270101102342.dump","backupSha256":"2418265d7fce025bace0a7c180e2cc40675bcea2c10015458fadcd3eebe49dbd","dumpBytes":340849,"source":{"tables":44,"migrations":13,"rows":1976},"restored":{"database":"relayforge_restore_20270101102342_d7cf","tables":44,"migrations":13,"rows":1976},"apiVerification":"write+read ok (workItem=3df66e39-0fc4-4b3d-8398-ddec4607e29b); artifact download ok (pilot-s3-recovery.log)","keptDatabase":null} / [drill] dropped target database relayforge_restore_20270101102342_d7cf
- 浏览器端到端：经 nginx HTTPS 入口登录试点 lead，访问 15 个页面/视图，通过 15/15，console 错误 0，页面异常 0。
  - 截图证据：`docs/assets/pilot/`（login、workspace、defects、defect-detail、defect-rework、work-items、conversation、announcements、artifacts、agents、access、audit、health、approvals、approval-rejected）；断言覆盖总览 7 个缺陷案与 3/3 在线 Agent、P-03 返工链（已替代/已合入/失败）、审批页 P-05 已拒绝详情。

## 8. 局限与未覆盖项

- 本地替代无法验证真实 GitHub 的速率限制策略、分支保护规则实际生效与真实公网 webhook 重试；以桩的 429/503/签名机制等价验证了 fail-closed 路径。
- 人类参与者为 3 个本地账号，非真实 2–5 人团队；协作感受与组织阻力未度量。
- S3 使用 s3mock 而非真实云存储，未验证跨区域复制、生命周期与真实 KMS 加密；s3mock 为内存存储，S3 中断演练重启容器后中断前上传的对象字节不再存在（数据库记录不变），备份恢复演练因此校验的是恢复后上传的制品 `pilot-s3-recovery.log`。
- Agent 进程内任务状态为内存态；本次验证了 Inbox 持久化导致的重投/补处理（triage 离线）与 Verify 启动扫描恢复，未覆盖“开发 Agent 在等待审批期间崩溃后自动续跑”。
- 故障恢复率指标依赖 Outbox/Delivery 重试计数；本次故障以进程/容器停机与依赖拒绝为主，若 KPI 显示无数据，属于口径原因而非故障未恢复。
- 告警规则中 `increase()` 语义要求窗口内出现第二次增量：一次性限流/失败事件不会触发告警（Prometheus 计数器首次增量序列的首个样点即为 1）；真实生产需接受该语义或以 `> 0` 的原始计数/告警事件补充，本次仅验证了规则加载、查询与第二次增量触发的端到端路径。→ **2027-01-02 已修复（G2）**：计数器零值预注册后单次增量即 firing、持续 firing、滑出 5m 窗口后恢复，见 `docs/development/observability-closure-report.md` §3。
- 本报告为 Pilot-D（2027-01-01）历史执行记录；KPI 口径与可观测性管线的后续修正以 `docs/development/kpi-metrics.md`、`docs/development/observability-closure-report.md` 为准。

