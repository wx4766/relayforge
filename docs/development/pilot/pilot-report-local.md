# Phase 7 本地替代试点报告（Pilot-D）

生成时间：2027-01-02T11:44:26.031Z

## 1. 结论

- 7 个端到端案件全部闭环：4 个合并、1 个审批拒绝、2 个非缺陷/重复；返工路径（P-03）观察到 2 个补丁提案并最终合并。
- 安全探针 7/7 通过；跨项目越权事件 0 次（目标 0）。
- 受控故障：Worker SIGKILL、Agent 离线、S3 中断、GitHub 429/503 均按预期降级/恢复：S3 中断期间上传被拒绝=true，Worker 故障恢复耗时=4647ms，Agent 离线恢复耗时=9987ms。
- 投递重试演练：注入一次瞬时 Inbox 写入失败后，Delivery 第 1 次尝试失败并进入退避重试，恢复后送达成功（attempt_count=2，无死信=true），产生故障恢复率真实样本。
- 可观测性：Prometheus 加载 13 条告警规则，观测到活动告警 RelayForgeVerificationFailures、RelayForgeGitHubRateLimited、RelayForgeGitHubRateLimited；OTLP sink 收到 traces=16（269191 字节）metrics=0 logs=8。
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
| P-01 | CONFIRMED | 26f7ecbe | PASSED | APPROVED | 10.5 | MERGED · 工作项 DONE |
| P-02 | CONFIRMED | 62e69446 | PASSED | APPROVED | 6.5 | MERGED · 工作项 DONE |
| P-03 | CONFIRMED-REWORK | 52d7ea40 | PASSED（2 个补丁：v1 FAILED→SUPERSEDED，v2 PASSED） | APPROVED | 10.0 | MERGED · 工作项 DONE |
| P-04 | CONFIRMED | 451e251a | PASSED | APPROVED | 10.5 | MERGED · 工作项 DONE |
| P-05 | CONFIRMED | ea0220e4 | PASSED | REJECTED | 7.8 | 审批拒绝 · 工作项 CANCELLED |
| P-06 | NOT_A_DEFECT | 747aa164 | 不适用 | NOT_A_DEFECT | 6.8 | NOT_A_DEFECT · 已定性，工作项 CANCELLED |
| P-07 | DUPLICATE | ea38d7d3 | 不适用 | DUPLICATE | 4.5 | DUPLICATE · 已定性，工作项 CANCELLED |

## 4. 受控故障与恢复

| 故障 | 注入 | 观测 | 结果 |
|---|---|---|---|
| Worker SIGKILL | kill -9 worker 后发送 P-02 指令 | 台账创建=false，恢复耗时 4647ms | ✅ 重启后恢复 |
| Agent 离线 | 停 triage Agent 后发送 P-06 指令 | 离线期间创建=false，presence 离线判定 7657ms，恢复 9987ms | ✅ 重启后补处理 |
| S3 中断 | 停止 pilot-s3 容器 | 依赖状态=error，上传被拒=true | ✅ 恢复后上传/下载哈希一致=true |
| 瞬时 Inbox 写入失败（重试演练） | PostgreSQL BEFORE INSERT 触发器仅对 triage Agent 注入一次失败 | 首次 status=RETRY attempt_count=1，恢复后 attempt_count=2，outbox=DONE | ✅ 退避后送达、无死信=true |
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
| 缺陷确认率 | 50% (1/2) | 71.43% (5/7) | +21.43 |
| Agent 交接成功率 | 无数据 | 100% (7/7) | — |
| 目标任务完成率（DONE） | 50% (1/2) | 57.14% (4/7) | +7.14 |
| 工作项取消率（治理/异常终止） | 50% (1/2) | 42.86% (3/7) | -7.14 |
| 平均协作耗时 | 0.41 s | 1.96 s | +1.55 |
| 人工介入比例 | 100% (6/6) | 41.38% (12/29) | -58.62 |
| 消息投递成功率 | 100% (1/1) | 100% (340/340) | 0 |
| 消息处理成功率（Agent 收件人） | 无数据 | 100% (145/145) | — |
| 广播受众正确率 | 100% (1/1) | 100% (1/1) | 0 |
| 已批准修复合入率 | 无数据 | 100% (4/4) | — |
| 故障恢复率 | 无数据 | 100% (1/1) | — |
| 审计覆盖率 | 100% (7/7) | 100% (128/128) | 0 |
| 跨项目越权事件 | 0 次 | 0 次 | 0 |

- 基线窗口：2027-01-02T11:42:17.221Z → 2027-01-02T11:42:19.738Z
- 试点窗口：2027-01-02T11:42:20.291Z → 2027-01-02T11:42:58.995Z
- 越权事件（目标 0）：0
- 完整指标 JSON：`docs/development/pilot/pilot-kpi.json`，基线：`docs/development/pilot/baseline-kpi.json`
- 口径说明：任务完成率分母为 DONE + CANCELLED；CANCELLED 中的审批拒绝（P-05）、NOT_A_DEFECT（P-06）与 DUPLICATE（P-07）均为治理终止，不是异常失败；缺陷确认率与已批准修复合入率分别度量定性与合并结果。
- 口径说明：平均协作耗时以秒计（保留 2 位小数，<0.01 s 显示 `<0.01 s`），避免秒级样本被四舍五入为 0 h。
- 口径说明：故障恢复率 100%（1/1，basis=delivery）——样本来自本轮受控瞬时投递失败演练（Delivery attempt_count > 1 且最终送达，Outbox attempts=0，Delivery 重试=1，死信=0）。

## 7. 可观测性与一致性

- Prometheus 目标：relayforge-collector=up
- 告警规则：13 条（health=ok 13 条）；当时活动告警：RelayForgeVerificationFailures(firing, value=1.0592615384615385e+00)、RelayForgeGitHubRateLimited(firing, value=1.0592615384615385e+00)、RelayForgeGitHubRateLimited(firing, value=1.0592615384615385e+00)
- 告警命中：RelayForgeGitHubRateLimited=已触发、RelayForgeVerificationFailures=已触发
- 告警演练：对已拒绝的 P-05 补丁在注入 429 后调用合并授权（只读 PR 快照），接口返回 502，决策数 1→1（未新建决策=true）。
- 告警触发说明：所有 `increase()` 告警引用的 counter/label 组合已在启动时预注册 0 值基线（ALERT_COUNTER_PRIMES），Prometheus 首次真实增量即可计算 increase。本次验收告警命中：RelayForgeGitHubRateLimited=已触发、RelayForgeVerificationFailures=已触发；对应 increase 读数 GitHubRateLimited=commit_status.create=1.0349142857142857、pull_request.get=1.0349142857142857、rate_limit.get=0、commit_status.create=0、pull_request.get=0、rate_limit.get=0、VerificationFailures=ERROR=0、FAILED=1.0349857142857142、ERROR=0、FAILED=0。告警窗口/持续时间与抑制策略仍需在真实试点中按噪声水平校准。
- 本轮修复的真实缺陷：ObservableGauge 指标在 Prometheus 导出时带 `_ratio` 后缀（`relayforge_outbox_backlog_ratio`、`relayforge_agent_online_ratio`、`relayforge_work_items_ratio`、`relayforge_executions_ratio`），原告警规则与文档缺少后缀，导致 3 条规则（Outbox 积压 2 条、Agent 在线 1 条）永远无数据；已修正 `deploy/observability/prometheus-alerts.yml`、`docs/development/rf-014-opentelemetry.md` 与 `docs/development/phase7-pilot-plan.md` 并重载验证。
- Inbox 指标健康口径修复：试点中观测到 194 条 PENDING 收件条目全部属于人类成员（Agent 收件 142 条均已 PROCESSED），`/health/worker` 显示 `degraded`（inbox.pending=194，oldestPendingAgeSeconds 持续增长）且 `RelayForgeInboxPendingAgeHigh` 永久 firing；已将所有统计限定为 `recipient.kind = AGENT`，并让 `ObservabilityService` 启动即注册全部指标（此前空闲 Worker 仅在首次记录指标后才导出 gauge）。修复后 `/health/worker` 为 ok、inbox.pending=0、告警恢复。
- OTLP 接收统计：{"traces":{"requests":16,"bytes":269191,"lastAt":"2027-01-02T11:43:34.361Z"},"metrics":{"requests":0,"bytes":0,"lastAt":null},"logs":{"requests":8,"bytes":8637,"lastAt":"2027-01-02T11:43:20.573Z"},"other":{"requests":0,"bytes":0,"lastAt":null}}
- 审计抽查：样本 535 条；动作分布：delivery.processed=145、delivery.acknowledged=145、message.sent=67、work_item.status_changed=7、execution.completed=4、relayforge.engineering.patch.merged=4、relayforge.engineering.merge.authorization_synced=4、decision.approved=4、relayforge.engineering.merge.requested=5、relayforge.engineering.verification.completed=6、artifact.available=28、artifact.upload_requested=29、artifact.download_url_issued=7、relayforge.engineering.verification.requested=6、execution.failed=1、decision.rejected=1、relayforge.engineering.merge.sync_blocked=1、relayforge.engineering.patch.proposed=6、execution.started=5、relayforge.engineering.patch.superseded=1、relayforge.engineering.defect.classified=7、relayforge.engineering.defect.status_changed=17、relayforge.engineering.defect.evidence_added=8、authz.denied=3、relayforge.engineering.defect.created=7、work_item.created=7、delivery.retry_scheduled=1、announcement.published=1、channel.created=1、conversation.created=1、project.membership.granted=5、project.created=1
- 备份恢复演练：exit=0
  - 摘要：[drill] starting built API against the restored database / [drill] restored API ready (db=ok, migrations=ok) / [drill] business read/write on restored API: write+read ok (workItem=028b2af6-1b8e-4373-b68f-c416a7c0c23f) / [drill] artifact byte check ok (pilot-s3-recovery.log, 49 bytes, sha256=75ae3cfa5e8bf2f5…) / [drill] DRILL PASSED {"ok":true,"backupFile":"/workspace/RelayForge/.demo/pilot/backup-drill/relayforge-drill-20270102114337.dump","backupSha256":"0285089f2a105dd630e1c6b403dca8b58afe753e0a9036cba6de8d048b1516a1","dumpBytes":342765,"source":{"tables":44,"migrations":13,"rows":1970},"restored":{"database":"relayforge_restore_20270102114337_7a9e","tables":44,"migrations":13,"rows":1970},"apiVerification":"write+read ok (workItem=028b2af6-1b8e-4373-b68f-c416a7c0c23f); artifact download ok (pilot-s3-recovery.log)","keptDatabase":null} / [drill] dropped target database relayforge_restore_20270102114337_7a9e
- 浏览器端到端：经 nginx HTTPS 入口登录试点 lead，访问 15 个页面/视图，通过 15/15，console 错误 0，页面异常 0。
  - 截图证据：`docs/assets/pilot/`（login、workspace、defects、defect-detail、defect-rework、work-items、conversation、announcements、artifacts、agents、access、audit、health、approvals、approval-rejected）；断言覆盖总览 7 个缺陷案与 3/3 在线 Agent、P-03 返工链（已替代/已合入/失败）、审批页 P-05 已拒绝详情。

## 8. 局限与未覆盖项

- 本地替代无法验证真实 GitHub 的速率限制策略、分支保护规则实际生效与真实公网 webhook 重试；以桩的 429/503/签名机制等价验证了 fail-closed 路径。
- 人类参与者为 3 个本地账号，非真实 2–5 人团队；协作感受与组织阻力未度量。
- S3 使用 s3mock 而非真实云存储，未验证跨区域复制、生命周期与真实 KMS 加密；s3mock 为内存存储，S3 中断演练重启容器后中断前上传的对象字节不再存在（数据库记录不变），备份恢复演练因此校验的是恢复后上传的制品 `pilot-s3-recovery.log`。
- Agent 进程内任务状态为内存态；本次验证了 Inbox 持久化导致的重投/补处理（triage 离线）与 Verify 启动扫描恢复，未覆盖“开发 Agent 在等待审批期间崩溃后自动续跑”。
- 故障恢复率样本来自受控瞬时 Inbox 写入失败（一次真实失败 + 退避重试恢复），样本量小（1 条 Delivery 重试），只证明口径与恢复路径，不代表真实故障发生率。
- 告警规则依赖 `increase()`；零值预注册已消除首次增量漏报，但告警窗口、持续时间与抑制策略仍需在真实试点中按噪声水平校准。

