# RelayForge KPI 报告（2027-01-01T10:38:22.936Z）

> **口径版本说明（2027-01-02，G3）**：本文件上半部分为 Pilot-D 实测的 **schema 1.0** 原始报告（11 项，`pilot-kpi.json` / `baseline-kpi.json` 同步保留），其中「平均协作耗时 0 h」与「任务完成率 4/7 混入治理终止」是 schema 1.0 的已知口径缺陷。schema 1.1（15 项，秒级耗时、完成/取消/确认/合入拆分、投递/处理/交接分离）的口径与复算见本文件末尾「schema 1.1 口径复算（Pilot-D）」；原库上精确重跑命令：
>
> ```bash
> node scripts/kpi-report.mjs --database-url <pilot-db-url> --project 35296912-1b57-4759-85cf-6c05de868335 \
>   --since 2027-01-01T10:18:07.350Z --until 2027-01-01T10:18:38.920Z --out-dir docs/development/pilot/v1.1
> ```

## 原始报告（schema 1.0，11 项，保留作历史证据）

- 统计窗口（UTC）：`2027-01-01T10:18:07.350Z` → `2027-01-01T10:18:38.920Z`
- 作用域：project `35296912-1b57-4759-85cf-6c05de868335`
- 数据库：`127.0.0.1:55432/relayforge_pilot`
- 指标口径：见 `docs/development/kpi-metrics.md`（报告 JSON 含每条指标实际执行的 SQL）
- 基线报告：`/workspace/RelayForge/docs/development/pilot/baseline-kpi.json`（生成于 2027-01-01T10:18:06.907Z；窗口 2027-01-01T10:18:04.392Z → 2027-01-01T10:18:06.806Z）

| 指标 | 读数 | 分子 / 分母 | 状态 | 口径 |
|---|---|---|---|---|
| 缺陷定性准确率 | 100% | 7 / 7 | 正常 | 窗口内到达终态定性（CONFIRMED / NOT_A_DEFECT / DUPLICATE）的缺陷案中，引用了至少一个证据且全部引用证据都属于该案证据集、对应工件仍为 AVAILABLE 未删除的占比。系统无外部真值标注，以“证据可验证的定性”作为准确率的可审计代理口径。 |
| 证据溯源率 | 100% | 15 / 15 | 正常 | 窗口内挂载到缺陷案的证据记录中，指向的工件仍为 AVAILABLE、未删除、具备 64 位 SHA-256 与最终 storage key、且来源主体存在的占比；满足即证据可由结论回溯到不可变字节与提交者。 |
| Agent 交接成功率 | 100% | 7 / 7 | 正常 | 窗口内由 Agent 发出、且至少有一名 Agent 收件人的 HANDOFF 消息中，全部 Agent 收件人的 Inbox 条目均已 PROCESSED 且无 DEAD_LETTER 投递的占比；另附在线程中收到回复的交接数量。 |
| 任务完成率 | 57.14% | 4 / 7 | 正常 | 窗口内关闭（closed_at 落在窗口）的 WorkItem 中状态为 DONE 的占比（分母为 DONE + CANCELLED）；另附窗口内创建任务的积压与完成计数。 |
| 平均协作耗时 | 0 h | 分母 7 | 正常 | 窗口内完成终态定性的缺陷案从创建到定性的平均耗时（小时，含 p50/p95）；若无定性样本则退化为窗口内关闭 WorkItem 从创建到关闭的平均耗时，并在 detail.basis 标明口径；两类样本均为 0 时报 no_data。 |
| 人工介入比例 | 41.38% | 12 / 29 | 正常 | 窗口内关键治理动作（决策批准/拒绝、缺陷定性、缺陷状态推进）中由 HUMAN 主体执行的占比；另附人类发送消息占全部消息的比例作为协作侧参考。 |
| 消息投递/处理成功率 | 100% | 335 / 335 | 正常 | 主读数：窗口内创建的 Delivery 中已送达（delivered_at 非空）的占比；detail 同时给出 Inbox 条目 PROCESSED 占比（处理成功率）与 Outbox 事件 DONE/DEAD_LETTER 计数。窗口边缘尚未投递/处理的记录按未成功计入分母。 |
| 广播受众正确率 | 100% | 1 / 1 | 正常 | 窗口内解析的公告受众快照中，member_count 与快照成员数一致、发布者即受众解析人、投递集合恰好等于快照成员（排除发布者）而无额外或缺失投递的占比。 |
| 故障恢复率 | 无数据 | 0 / 0 | 无数据 | 窗口内经历过重试的事件中最终恢复成功的占比：Outbox 以 attempts > 0 为重试样本（成功首投 attempts 保持 0），Delivery 以 attempt_count > 1 为至少一次失败后重试成功的样本（attempt_count 为总尝试次数）；优先以 Outbox 重试样本为读数，无样本时退化到 Delivery 重试样本，二者均为 0 时报 no_data。 |
| 审计覆盖率 | 100% | 127 / 127 | 正常 | 窗口内创建的核心资源（message / defect_case / decision / work_item / artifact / patch_proposal / verification_run）中，存在至少一条 resource_type + resource_id 精确匹配的审计事件的占比。 |
| 跨项目越权事件 | 0 次 | —（0） | 正常 | 窗口内审计为 authz.denied 且 reason 属于项目/租户/会话/频道/ACL 越界族的事件数（target = 0）。被拒绝的越权尝试如实计入；成功越权由授权测试基线与硬性安全门禁保证为 0，无法仅凭审计事件计数。 |

## 基线对比

| 指标 | 基线 | 当前 | 变化 |
|---|---|---|---|
| 缺陷定性准确率 | 100% | 100% | 0 pp |
| 证据溯源率 | 100% | 100% | 0 pp |
| Agent 交接成功率 | 无数据 | 100% | — |
| 任务完成率 | 50% | 57.14% | +7.14 pp |
| 平均协作耗时 | 0 h | 0 h | 0 h |
| 人工介入比例 | 100% | 41.38% | -58.62 pp |
| 消息投递/处理成功率 | 100% | 100% | 0 pp |
| 广播受众正确率 | 100% | 100% | 0 pp |
| 故障恢复率 | 无数据 | 无数据 | — |
| 审计覆盖率 | 100% | 100% | 0 pp |
| 跨项目越权事件 | 0 次 | 0 次 | 0 次 |

## 指标明细

### 缺陷定性准确率（`defect_classification_accuracy`）

- 读数：100%（7 / 7，status=ok）

### 证据溯源率（`evidence_traceability`）

- 读数：100%（15 / 15，status=ok）
- untraceable：0

### Agent 交接成功率（`agent_handoff_success_rate`）

- 读数：100%（7 / 7，status=ok）
- handoffsWithThreadReply：7

### 任务完成率（`work_item_completion_rate`）

- 读数：57.14%（4 / 7，status=ok）
- openBacklogCreatedInWindow：0
- doneCreatedInWindow：4
- totalCreatedInWindow：7

### 平均协作耗时（`average_collaboration_time`）

- 读数：0 h（分母 7，status=ok）
- basis：defect_classification
- defectClassification：`{"count":7,"avgHours":0,"p50Hours":0,"p95Hours":0}`
- workItemResolution：`{"count":7,"avgHours":0,"p50Hours":0,"p95Hours":0}`

### 人工介入比例（`human_intervention_ratio`）

- 读数：41.38%（12 / 29，status=ok）
- breakdown：`{"decision.approved|HUMAN":4,"decision.rejected|HUMAN":1,"relayforge.engineering.defect.classified|HUMAN":7,"relayforge.engineering.defect.status_changed|AGENT":17}`
- humanMessageShare：`{"numerator":8,"denominator":67,"valuePercent":11.94}`

### 消息投递/处理成功率（`delivery_processing_success_rate`）

- 读数：100%（335 / 335，status=ok）
- delivery：`{"total":335,"delivered":335,"deadLettered":0,"successRatePercent":100}`
- inbox：`{"total":335,"processed":142,"acknowledged":0,"pending":193,"processingRatePercent":42.39}`
- outbox：`{"total":67,"done":67,"deadLettered":0}`

### 广播受众正确率（`broadcast_audience_accuracy`）

- 读数：100%（1 / 1，status=ok）
- memberCountMismatch：0
- resolvedByMismatch：0
- extraDeliveries：0
- missingDeliveries：0
- accurateSnapshots：1
- totalSnapshots：1

### 故障恢复率（`fault_recovery_rate`）

- 读数：无数据（0 / 0，status=no_data）
- basis：none
- outboxRetried：`{"total":0,"recovered":0,"deadLettered":0}`
- deliveryRetried：`{"total":0,"recovered":0,"deadLettered":0}`
- deliveryRetriedBasis：attempt_count > 1 (at least one failed attempt before success)

### 审计覆盖率（`audit_coverage`）

- 读数：100%（127 / 127，status=ok）
- byResourceType：`{"artifact":{"total":29,"audited":29},"decision":{"total":5,"audited":5},"defect_case":{"total":7,"audited":7},"message":{"total":67,"audited":67},"patch_proposal":{"total":6,"audited":6},"verification_run":{"total":6,"audited":6},"work_item":{"total":7,"audited":7}}`

### 跨项目越权事件（`cross_project_unauthorized_events`）

- 读数：0 次（—（0），status=ok）
- 目标：0；达标：是
- byReason：`{}`

> `no_data` 表示统计窗口内分母为 0，报告不虚构数值；跨项目越权事件 target 为 0，被拒绝的越权尝试同样计入并需调查。

---

## schema 1.1 口径复算（Pilot-D）

以下为同一批 Pilot-D 实测数据（`pilot-report-local.md` §3 案件结果、§6 原始读数与 `pilot-kpi.json` 明细）按 **schema 1.1（15 项）** 口径的复算/对照。复算不是重新查询数据库；精确读数（尤其秒级平均耗时）应在原 Pilot-D 库按上方命令重跑新脚本获得。

| # | schema 1.1 指标（key） | Pilot-D 读数（1.1 口径） | 分子 / 分母 | 与 schema 1.0 的关系 |
|---|---|---|---|---|
| 1 | 缺陷定性准确率 `defect_classification_accuracy` | 100% | 7 / 7 | 不变 |
| 2 | 证据溯源率 `evidence_traceability` | 100% | 15 / 15 | 不变 |
| 3 | 缺陷确认率 `defect_confirmation_rate` | 71.43% | 5 / 7 | **新增拆分**：P-01–P-05 CONFIRMED（5），P-06 NOT_A_DEFECT、P-07 DUPLICATE；非缺陷/重复占比 28.57% 属合理治理终止 |
| 4 | Agent 交接成功率 `agent_handoff_success_rate` | 100% | 7 / 7 | 不变（7 个交接均有线程回复） |
| 5 | 目标任务完成率（DONE） `work_item_completion_rate` | 57.14% | 4 / 7 | 与旧版数值相同但口径已明确为 DONE 占比；取消 3 个单独列出 |
| 6 | 工作项取消率 `work_item_cancellation_rate` | 42.86% | 3 / 7 | **新增拆分**：取消 3 = 审批拒绝（P-05）1 + NOT_A_DEFECT（P-06）1 + DUPLICATE（P-07）1，均为治理结果而非异常失败 |
| 7 | 平均协作耗时 `average_collaboration_time`（秒） | **需重跑取精确值**；逐案端到端耗时 4.9–10.1 s，新口径不会再显示为 0 | 7 个定性样本 | 修复「0 h」缺陷：旧版 `extract(epoch)/3600` 保留 2 位小数把 4.9 s 舍成 0.00 h；1.1 改秒并对 <0.01 s 显示 `<0.01 s` |
| 8 | 人工介入比例 `human_intervention_ratio` | 41.38% | 12 / 29 | 不变 |
| 9 | 消息投递成功率 `message_delivery_success_rate` | 100% | 335 / 335 | 旧「消息投递/处理成功率」主读数，保留 |
| 10 | 消息处理成功率（Agent 收件人） `message_processing_success_rate` | 100% | 142 / 142 | **口径修复**：仅 AGENT 收件人 Inbox（旧版把 193 条人类只读收件箱 PENDING 计入分母，处理率被显示为 42.39%） |
| 11 | 广播受众正确率 `broadcast_audience_accuracy` | 100% | 1 / 1 | 不变 |
| 12 | 已批准修复合入率 `approved_fix_merge_rate` | 100% | 4 / 4 | **新增拆分**：窗口内进入合并终态的 4 个补丁全部为获批合并（P-01–P-04；P-03 的 v1 被替代、v2 合并）；`mergedUnauthorized=0` |
| 13 | 故障恢复率 `fault_recovery_rate` | 无数据（`no_data`） | 0 / 0 | 不变：注入的进程/容器级故障不落入 Outbox/Delivery 重试样本口径 |
| 14 | 审计覆盖率 `audit_coverage` | 100% | 127 / 127 | 不变 |
| 15 | 跨项目越权事件 `cross_project_unauthorized_events` | 0 次 | — | 不变（target=0，met=true） |

**说明**：`pilot-kpi.json` 与 `baseline-kpi.json` 仍为 schema 1.0（历史留存）；`--baseline` 按 key 匹配，用 1.1 报告对比时需先用新脚本重跑同一窗口的基线（`docs/development/kpi-metrics.md`「基线读数」节）。
