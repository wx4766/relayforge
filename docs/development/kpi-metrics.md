# KPI 指标口径与报告（P1-3）

依据 `docs/vision/01-relayforge-product-overview-and-roadmap.md` §11 的产品成功指标，`scripts/kpi-report.mjs` 以**只读 SQL** 直接从 PostgreSQL 的领域表与审计表计算 11 项 KPI，输出 Markdown 与 JSON 报告。每条指标都有明确的分子/分母、统计窗口与作用域；**分母为 0 时输出 `no_data`，不虚构数值**。JSON 报告包含每条指标实际执行的 SQL，可作为复算依据。

## 运行方式

```bash
# 全库、最近 30 天
KPI_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge \
  node scripts/kpi-report.mjs

# 指定时间窗口（UTC）与项目
node scripts/kpi-report.mjs \
  --database-url postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge \
  --project <project-uuid> \
  --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z

# 或使用 pnpm 脚本（等价，参数需通过 -- 传递）
KPI_DATABASE_URL=… pnpm kpi:report -- --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z

# 与基线对比（价值度量：基线 / 当前 / 变化）
node scripts/kpi-report.mjs \
  --database-url <url> --project <project-uuid> \
  --since 2027-01-15T00:00:00Z --until 2027-01-29T00:00:00Z \
  --baseline docs/development/pilot/baseline/kpi-report-<stamp>.json \
  --out-dir docs/development/pilot/endline
```

| 参数 | 说明 |
|---|---|
| `--database-url <url>` | PostgreSQL 连接串；回退 `KPI_DATABASE_URL`、`DATABASE_URL` |
| `--project <uuid>` / `--organization <uuid>` | 限定单一项目或组织（二选一） |
| `--since <iso>` / `--until <iso>` | 统计窗口，UTC；默认 `until = now`、`since = until - 30 天` |
| `--out-dir <dir>` | 报告输出目录，默认 `.demo/kpi/`，文件名 `kpi-report-<UTC 时间戳>.{json,md}` |
| `--fail-on-violations` | 跨项目越权拒绝事件 > 0 时退出码为 1（可用于定时巡检） |
| `--baseline <path>` | 读取此前的 KPI JSON 报告（保留基线窗口与作用域元数据），为每条指标输出 `baselineValue` / `baselineStatus` / `delta`；Markdown 增加「基线对比」表，stdout 增加 `Δ` 列 |

脚本在 `BEGIN TRANSACTION READ ONLY` 中执行，设置本地 `statement_timeout = 60s`，不写入任何业务数据；审计过滤参数全部参数化，作用域通过 `$3`/`$4` 注入。

## 基线对比（`--baseline`）

试点或迭代前后各运行一次报告，把**基线报告的 JSON 文件**传给终期报告的 `--baseline`：

- 仅当基线与当前该指标的 `status` 均为 `ok` 时计算 `delta = round2(current - baseline)`；任一为 `no_data` 时 `delta = null`，不虚构变化。
- 变化单位跟随指标：百分比为百分点（`pp`），耗时为小时（`h`），事件数为 `次`。
- JSON 保留 `baseline: { path, generatedAt, window, scope, database }`，每条指标新增 `baselineValue` / `baselineStatus` / `delta`；Markdown 与 stdout 呈现同一组数值。
- 报告生成时间与基线窗口必须分别记录在试点报告中，不能只引用 `delta` 而省略窗口。

## 11 项指标口径

| # | key | 指标 | 读数口径（分子 / 分母） | 数据源 |
|---|---|---|---|---|
| 1 | `defect_classification_accuracy` | 缺陷定性准确率 | 窗口内到达终态定性（`CONFIRMED`/`NOT_A_DEFECT`/`DUPLICATE`）的缺陷案中，引用至少一个证据且**全部**引用证据属于该案证据集且对应工件仍为 `AVAILABLE` 未删除的占比 | `defect_cases`、`defect_case_evidence`、`artifacts` |
| 2 | `evidence_traceability` | 证据溯源率 | 窗口内挂载的 `defect_case_evidence` 中，工件 `AVAILABLE` 未删除、`sha256` 为 64 位十六进制、`storage_key` 非空、`available_at` 非空、来源主体存在的占比 | `defect_case_evidence`、`artifacts`、`principals` |
| 3 | `agent_handoff_success_rate` | Agent 交接成功率 | 由 Agent 发出且至少有一名 Agent 收件人的 `HANDOFF` 消息中，全部 Agent 收件人的 Inbox 条目均为 `PROCESSED` 且无 `DEAD_LETTER` 投递的占比；另附有线程回复的交接数 | `messages`、`deliveries`、`inbox_entries`、`principals`、`threads` |
| 4 | `work_item_completion_rate` | 任务完成率 | 窗口内关闭（`closed_at` 在窗口）的 WorkItem 中 `DONE` 占 `DONE + CANCELLED` 的比例；另附窗口内创建任务的积压/完成计数 | `work_items` |
| 5 | `average_collaboration_time` | 平均协作耗时 | 窗口内终态定性的缺陷案 `classified_at - created_at` 的平均小时数（附 p50/p95）；若无定性样本则退化为窗口内关闭 WorkItem 的 `closed_at - created_at` 平均小时数（`detail.basis` 标明口径）；均无样本时 `no_data` | `defect_cases` / `work_items` |
| 6 | `human_intervention_ratio` | 人工介入比例 | 窗口内关键治理动作（`decision.approved`、`decision.rejected`、`relayforge.engineering.defect.classified`、`relayforge.engineering.defect.status_changed`）中 `actor_kind = HUMAN` 的占比；另附按动作分布与人类消息占比 | `audit_events`、`messages`、`principals` |
| 7 | `delivery_processing_success_rate` | 消息投递/处理成功率 | 窗口内创建的 Delivery 中 `delivered_at` 非空的占比（主读数）；`detail` 同时给出 Inbox 条目 `PROCESSED` 占比、`ACKNOWLEDGED`/`PENDING` 计数、Outbox 事件 `DONE`/`DEAD_LETTER` 计数。窗口边缘未完成记录按未成功计入分母 | `deliveries`、`inbox_entries`、`outbox_events` |
| 8 | `broadcast_audience_accuracy` | 广播受众正确率 | 窗口内解析的 `audience_snapshots` 中，`member_count` 与快照成员数一致、`resolved_by_principal_id` 即消息发布者、投递集合恰为快照成员（排除发布者）且无额外/缺失投递的占比；`detail` 给出四类失配计数 | `audience_snapshots`、`audience_snapshot_members`、`messages`、`deliveries` |
| 9 | `fault_recovery_rate` | 故障恢复率 | 窗口内重试后恢复成功的占比：Outbox 以 `attempts > 0` 为重试样本（成功首投 `attempts` 保持 0），Delivery 以 `attempt_count > 1` 为重试样本（`attempt_count` 为总尝试次数）；优先取 Outbox 样本，无样本时取 Delivery 样本，均为 0 时 `no_data` | `outbox_events`、`deliveries` |
| 10 | `audit_coverage` | 审计覆盖率 | 窗口内创建的核心资源（`message`、`defect_case`、`decision`、`work_item`、`artifact`、`patch_proposal`、`verification_run`）中，存在 `resource_type + resource_id` 精确匹配审计事件的占比；`detail.byResourceType` 分类别给出 | `messages`、`defect_cases`、`decisions`、`work_items`、`artifacts`、`patch_proposals`、`verification_runs`、`audit_events` |
| 11 | `cross_project_unauthorized_events` | 跨项目越权事件 | 窗口内 `authz.denied` 且 `metadata.reason` 属于 `RESOURCE_OUT_OF_SCOPE`、`PROJECT_MEMBERSHIP_MISSING`、`ORGANIZATION_MEMBERSHIP_MISSING`、`CONVERSATION_MEMBERSHIP_MISSING`、`CHANNEL_MEMBERSHIP_MISSING`、`ACL_DENIED` 的事件数；`target = 0`，`met = (value === 0)` | `audit_events` |

### 口径说明与局限

- **缺陷定性准确率**：系统内没有外部真值标注，因此采用「证据可验证的定性」作为准确率的可审计代理口径——引用证据必须真实挂载在该案证据集且仍可用。真实世界的误报/漏判准确率需要抽样人工复核或外部标注集，不在本脚本可观测范围内。
- **Audit coverage**：只统计通过 API 创建并写入审计的资源；直接 SQL 注入的测试夹具（如 `tests/security/fixtures.ts` 的 artifact）会被如实计为未覆盖，这是有意保留的检测能力。
- **Cross-project unauthorized events**：审计只能记录被拒绝的越权尝试，无法证明“成功越权为 0”；成功越权的不变量由授权测试基线（`pnpm test:security`、137 路由清单）与 CI `authorization` job 兜底。被拒绝的探测流量（压测/联调中的故意越权请求）同样会被计入，因此测试环境读数非 0 属预期。
- **Delivery 成功率**：窗口内尚未被 Worker 排空的记录也会进入分母并计为未成功；建议在 Outbox 排空后生成报告，或按已排空的时间窗口统计。
- **`no_data`**：分母为 0 表示窗口/作用域内没有该类样本，报告 `value: null`、`status: no_data`；JSON 同时保留 `numerator: 0, denominator: 0` 便于核对。
- **报告 JSON 字段**：`schemaVersion`、`generatedAt`、`window`、`scope`、`database`（仅 host:port/db，不含凭据）、`metrics[]`（含 `key`、`name`、`status`、`value`、`unit`、`numerator`、`denominator`、`definition`、`sql`、`detail`），以及 `summary`。

## 基线读数（2026-12-31 实测）

两份归档报告位于 `docs/development/kpi-baseline/`：

- `20261231-e2e-golden-path.{json,md}`：在本地 `relayforge_e2e`（黄金路径联调后的数据：缺陷案、决策、补丁、工件、公告、投递）上运行，窗口 `2026-01-01T00:00:00Z` → `2027-01-01T00:00:00Z`，全作用域。
- `20261231-scale-benchmark-100-agents.{json,md}`：在 `relayforge_bench`（100 Agents 规模基准数据：321 条消息、12,350 条投递、1,139 条审计事件）上运行，同一窗口，全作用域。

| 指标 | E2E 黄金路径库 | 100 Agents 基准库 | 说明 |
|---|---|---|---|
| 缺陷定性准确率 | 100%（1 / 1） | 无数据（0 / 0） | 基准库无缺陷业务数据 |
| 证据溯源率 | 100%（2 / 2） | 无数据（0 / 0） | — |
| Agent 交接成功率 | 无数据（0 / 0） | 无数据（0 / 0） | 两份数据均无 Agent 发出的 HANDOFF |
| 任务完成率 | 无数据（0 / 0） | 无数据（0 / 0） | E2E 库 WorkItem 均未关闭 |
| 平均协作耗时 | 0 h（1 个定性样本） | 无数据 | 测试中创建与定性几乎同时发生 |
| 人工介入比例 | 100%（7 / 7） | 无数据（0 / 0） | E2E 治理动作均由测试中的管理员/成员执行 |
| 消息投递/处理成功率 | 100%（2 / 2） | 100%（12,350 / 12,350） | 基准库 Inbox 处理率见 `detail` |
| 广播受众正确率 | 100%（1 / 1） | 100%（3 / 3） | 四类失配计数均为 0 |
| 故障恢复率 | 无数据（0 / 0） | 无数据（0 / 0） | 两份数据均无重试后恢复的样本（E2E 联调失败路径在独立测试库/重置后不计入） |
| 审计覆盖率 | 100%（21 / 21） | 100%（321 / 321） | 基准库覆盖消息/投递/审计等真实路径 |
| 跨项目越权事件 | 1 次（`PROJECT_MEMBERSHIP_MISSING`） | 240 次（`PROJECT_MEMBERSHIP_MISSING`） | 均为测试/压测故意发起的非成员探测被拒绝，**成功越权为 0**；目标值 0 仅在生产真实流量下应达成 |

> 集成测试 `tests/integration/kpi-report.integration.test.ts` 在每次 `pnpm test:ci` 中真实执行脚本：断言 11 项 key 与 SQL、`no_data` 语义、审计覆盖率对未审计夹具工件的识别、投递/广播/恢复读数的分子分母、`--fail-on-violations` 在写入越权拒绝事件后退出码为 1，以及 `--baseline` 的差值/`no_data` 基线/缺失文件退出码 2。

## 复现与校验

```bash
# 生成报告
node scripts/kpi-report.mjs --database-url <url> --since <iso> --until <iso> --out-dir .demo/kpi

# 只读验证（脚本自身不写库）
node --check scripts/kpi-report.mjs

# 集成测试
TEST_DATABASE_URL=postgresql://relayforge:relayforge@127.0.0.1:5432/relayforge_ci \
  npx vitest run tests/integration/kpi-report.integration.test.ts
```

若需要与 OTel 指标（ADR-0013：投递成功率、重试/死信、任务完成率、审批延迟、越权拒绝等）联用，KPI 报告负责窗口化的数据库口径与审计证据，OTel 负责运行时趋势与告警，两者口径对应关系见 `docs/development/rf-014-opentelemetry.md`。
