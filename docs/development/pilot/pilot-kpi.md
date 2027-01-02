# RelayForge KPI 报告（2027-01-02T11:44:26.022Z）

- 统计窗口（UTC）：`2027-01-02T11:42:20.291Z` → `2027-01-02T11:42:58.995Z`
- 作用域：project `982eaa1f-277e-4e59-8624-a69da893a019`
- 数据库：`127.0.0.1:55432/relayforge_pilot`
- 指标口径：见 `docs/development/kpi-metrics.md`（报告 JSON 含每条指标实际执行的 SQL）
- 基线报告：`/workspace/RelayForge/docs/development/pilot/baseline-kpi.json`（生成于 2027-01-02T11:42:19.825Z；窗口 2027-01-02T11:42:17.221Z → 2027-01-02T11:42:19.738Z）

| 指标 | 读数 | 单位 | 分子 / 分母 | 状态 | 口径 |
|---|---|---|---|---|---|
| 缺陷定性准确率 | 100% | % | 7 / 7 | 正常 | 窗口内到达终态定性（CONFIRMED / NOT_A_DEFECT / DUPLICATE）的缺陷案中，引用了至少一个证据且全部引用证据都属于该案证据集、对应工件仍为 AVAILABLE 未删除的占比。系统无外部真值标注，以“证据可验证的定性”作为准确率的可审计代理口径。 |
| 证据溯源率 | 100% | % | 15 / 15 | 正常 | 窗口内挂载到缺陷案的证据记录中，指向的工件仍为 AVAILABLE、未删除、具备 64 位 SHA-256 与最终 storage key、且来源主体存在的占比；满足即证据可由结论回溯到不可变字节与提交者。 |
| 缺陷确认率 | 71.43% | % | 5 / 7 | 正常 | 窗口内到达终态定性的缺陷案中 CONFIRMED 的占比（分母为 CONFIRMED + NOT_A_DEFECT + DUPLICATE）；detail 单独列出非缺陷与重复等合理终止数量，避免把“非缺陷/重复”误读为失败。 |
| Agent 交接成功率 | 100% | % | 7 / 7 | 正常 | 窗口内由 Agent 发出、且至少有一名 Agent 收件人的 HANDOFF 消息中，全部 Agent 收件人的 Inbox 条目均已 PROCESSED 且无 DEAD_LETTER 投递的占比；另附在线程中收到回复的交接数量。 |
| 目标任务完成率（DONE） | 57.14% | % | 4 / 7 | 正常 | 窗口内关闭的 WorkItem 中状态为 DONE 的占比（分母为 DONE + CANCELLED）；detail 单独列出 cancelled 数量与占比，治理终止/异常失败请结合“工作项取消率”和缺陷确认率解读。 |
| 工作项取消率（治理/异常终止） | 42.86% | % | 3 / 7 | 正常 | 窗口内关闭的 WorkItem 中状态为 CANCELLED 的占比（分母为 DONE + CANCELLED）；与“目标任务完成率”互补，单列为治理/异常终止信号，不并入完成率。 |
| 平均协作耗时 | 1.96 s | s | 分母 7 | 正常 | 窗口内完成终态定性的缺陷案从创建到定性的平均耗时（单位：秒，保留 2 位小数，同时给出 p50/p95 秒数）；若无定性样本则退化为窗口内关闭 WorkItem 从创建到关闭的耗时，并在 detail.basis 标明口径；两类样本均为 0 时报 no_data。显示时按秒/分钟/小时自适应，避免小于显示精度的非零值被写成 0。 |
| 人工介入比例 | 41.38% | % | 12 / 29 | 正常 | 窗口内关键治理动作（决策批准/拒绝、缺陷定性、缺陷状态推进）中由 HUMAN 主体执行的占比；另附人类发送消息占全部消息的比例作为协作侧参考。 |
| 消息投递成功率 | 100% | % | 340 / 340 | 正常 | 窗口内创建的 Delivery 中已送达（delivered_at 非空）的占比（分母 = 全部 Delivery）；窗口边缘尚未投递的记录按未成功计入。与“消息处理成功率”“Agent 交接成功率”为三个独立指标。 |
| 消息处理成功率（Agent 收件人） | 100% | % | 145 / 145 | 正常 | 窗口内 AGENT 收件人的 Inbox 条目中状态为 PROCESSED 的占比（ack/process 仅 AGENT 主体可调用）；人类收件箱只读不参与。与“消息投递成功率”（Delivery 送达）和“Agent 交接成功率”（HANDOFF 全部收件人处理）分开统计。 |
| 广播受众正确率 | 100% | % | 1 / 1 | 正常 | 窗口内解析的公告受众快照中，member_count 与快照成员数一致、发布者即受众解析人、投递集合恰好等于快照成员（排除发布者）而无额外或缺失投递的占比。 |
| 已批准修复合入率 | 100% | % | 4 / 4 | 正常 | 窗口内进入合并终态的补丁中具备有效批准（状态 MERGED）的占比（分母 = MERGED + MERGED_UNAUTHORIZED）；与缺陷确认率、工作项完成/取消率一起区分合理治理终止与异常结果。 |
| 故障恢复率 | 100% | % | 1 / 1 | 正常 | 窗口内经历过重试的事件中最终恢复成功的占比：Outbox 以 attempts > 0 为重试样本（成功首投 attempts 保持 0），Delivery 以 attempt_count > 1 为至少一次失败后重试成功的样本（attempt_count 为总尝试次数）；优先以 Outbox 重试样本为读数，无样本时退化到 Delivery 重试样本，二者均为 0 时报 no_data。 |
| 审计覆盖率 | 100% | % | 128 / 128 | 正常 | 窗口内创建的核心资源（message / defect_case / decision / work_item / artifact / patch_proposal / verification_run）中，存在至少一条 resource_type + resource_id 精确匹配的审计事件的占比。 |
| 跨项目越权事件 | 0 次 | events | —（0） | 正常 | 窗口内审计为 authz.denied 且 reason 属于项目/租户/会话/频道/ACL 越界族的事件数（target = 0）。被拒绝的越权尝试如实计入；成功越权由授权测试基线与硬性安全门禁保证为 0，无法仅凭审计事件计数。 |

## 基线对比

| 指标 | 基线 | 当前 | 变化 |
|---|---|---|---|
| 缺陷定性准确率 | 100% | 100% | 0 pp |
| 证据溯源率 | 100% | 100% | 0 pp |
| 缺陷确认率 | 50% | 71.43% | +21.43 pp |
| Agent 交接成功率 | 无数据 | 100% | — |
| 目标任务完成率（DONE） | 50% | 57.14% | +7.14 pp |
| 工作项取消率（治理/异常终止） | 50% | 42.86% | -7.14 pp |
| 平均协作耗时 | 0.41 s | 1.96 s | +1.55 s |
| 人工介入比例 | 100% | 41.38% | -58.62 pp |
| 消息投递成功率 | 100% | 100% | 0 pp |
| 消息处理成功率（Agent 收件人） | 无数据 | 100% | — |
| 广播受众正确率 | 100% | 100% | 0 pp |
| 已批准修复合入率 | 无数据 | 100% | — |
| 故障恢复率 | 无数据 | 100% | — |
| 审计覆盖率 | 100% | 100% | 0 pp |
| 跨项目越权事件 | 0 次 | 0 次 | 0 次 |

## 指标明细

### 缺陷定性准确率（`defect_classification_accuracy`）

- 读数：100%（7 / 7，status=ok）

### 证据溯源率（`evidence_traceability`）

- 读数：100%（15 / 15，status=ok）
- untraceable：0

### 缺陷确认率（`defect_confirmation_rate`）

- 读数：71.43%（5 / 7，status=ok）
- confirmed：5
- notADefect：1
- duplicate：1
- notDefectOrDuplicateSharePercent：28.57

### Agent 交接成功率（`agent_handoff_success_rate`）

- 读数：100%（7 / 7，status=ok）
- handoffsWithThreadReply：7

### 目标任务完成率（DONE）（`work_item_completion_rate`）

- 读数：57.14%（4 / 7，status=ok）
- done：4
- cancelled：3
- cancelledSharePercent：42.86
- openBacklogCreatedInWindow：0
- doneCreatedInWindow：4
- totalCreatedInWindow：7

### 工作项取消率（治理/异常终止）（`work_item_cancellation_rate`）

- 读数：42.86%（3 / 7，status=ok）
- cancelled：3
- done：4
- note：WorkItem 无独立取消原因字段；取消可能来自审批拒绝、非缺陷/重复等治理结论或异常终止，需结合缺陷/决策明细区分。

### 平均协作耗时（`average_collaboration_time`）

- 读数：1.96 s（分母 7，status=ok）
- basis：defect_classification
- defectClassification：`{"count":7,"avgSeconds":1.96,"p50Seconds":0.87,"p95Seconds":5.24}`
- workItemResolution：`{"count":7,"avgSeconds":6.32,"p50Seconds":6.43,"p95Seconds":8.98}`

### 人工介入比例（`human_intervention_ratio`）

- 读数：41.38%（12 / 29，status=ok）
- breakdown：`{"decision.approved|HUMAN":4,"decision.rejected|HUMAN":1,"relayforge.engineering.defect.classified|HUMAN":7,"relayforge.engineering.defect.status_changed|AGENT":17}`
- humanMessageShare：`{"numerator":9,"denominator":68,"valuePercent":13.24}`

### 消息投递成功率（`message_delivery_success_rate`）

- 读数：100%（340 / 340，status=ok）
- total：340
- delivered：340
- deadLettered：0
- note：仅衡量 Delivery 是否已送达（delivered_at 非空）；Agent 处理进度见“消息处理成功率”，HANDOFF 场景见“Agent 交接成功率”。

### 消息处理成功率（Agent 收件人）（`message_processing_success_rate`）

- 读数：100%（145 / 145，status=ok）
- agentInbox：`{"total":145,"processed":145,"acknowledged":0,"pending":0}`
- note：仅统计 AGENT 收件人的 Inbox 条目；人类收件箱只读且设计上永久 PENDING，不计入处理成功率。

### 广播受众正确率（`broadcast_audience_accuracy`）

- 读数：100%（1 / 1，status=ok）
- memberCountMismatch：0
- resolvedByMismatch：0
- extraDeliveries：0
- missingDeliveries：0
- accurateSnapshots：1
- totalSnapshots：1

### 已批准修复合入率（`approved_fix_merge_rate`）

- 读数：100%（4 / 4，status=ok）
- merged：4
- mergedUnauthorized：0
- note：分母为窗口内进入合并终态（MERGED + MERGED_UNAUTHORIZED）的补丁；MERGED_UNAUTHORIZED 为外部绕过授权合并，需单独告警调查。

### 故障恢复率（`fault_recovery_rate`）

- 读数：100%（1 / 1，status=ok）
- basis：delivery
- outboxRetried：`{"total":0,"recovered":0,"deadLettered":0}`
- deliveryRetried：`{"total":1,"recovered":1,"deadLettered":0}`
- deliveryRetriedBasis：attempt_count > 1 (at least one failed attempt before success)

### 审计覆盖率（`audit_coverage`）

- 读数：100%（128 / 128，status=ok）
- byResourceType：`{"artifact":{"total":29,"audited":29},"decision":{"total":5,"audited":5},"defect_case":{"total":7,"audited":7},"message":{"total":68,"audited":68},"patch_proposal":{"total":6,"audited":6},"verification_run":{"total":6,"audited":6},"work_item":{"total":7,"audited":7}}`

### 跨项目越权事件（`cross_project_unauthorized_events`）

- 读数：0 次（—（0），status=ok）
- 目标：0；达标：是
- byReason：`{}`

> `no_data` 表示统计窗口内分母为 0，报告不虚构数值；跨项目越权事件 target 为 0，被拒绝的越权尝试同样计入并需调查。
> 样本与置信：每条读数的分子/分母与统计窗口见上表；分母 < 5 的读数仅作试点信号，不具统计置信，不应外推为生产 SLA。
