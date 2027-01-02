# RF-014 OpenTelemetry traces & metrics 实施记录

> **日期**：2026-12-29（**2027-01-02 更新：G1/G2 闭环**）
> **分支**：`feat/rf-014-otel` → `main`
> **前序**：`security-hardening-baseline.md`、`security-hardening-round2.md`（Phase 0–3）
> **依据**：`RelayForge_顶级架构审视与实施路线图_v1.0.md`（§8.2 可观测性、Phase 4 / RF-014）与 `ADR-0013`
> **目标**：OTel 最小闭环——API / Worker / Agent / Artifact / Decision 在同一条 trace 上可关联，并输出可告警的核心指标。
> **G1/G2 更新（2027-01-02）**：Collector 增加 `logs` 管线并实测转发到 OTLP 后端；告警计数器增加零值预注册（`ALERT_COUNTER_PRIMES`，单次事件即 firing）；支持矩阵（metrics 仅走 Prometheus，traces/logs 转发 OTLP）与完整实测证据见 `docs/development/observability-closure-report.md`。

---

## 1. 完成状态

| 能力 | 状态 | 交付 | 验证 |
|---|---|---|---|
| OTel SDK 启动/关闭 | ✅ | `observability/telemetry.ts`：`OTEL_ENABLED=true` 才启动；OTLP/HTTP traces + metrics；可选 Prometheus 抓取端口；`ObservabilityService` 在应用关闭时 flush/shutdown；Worker 退出时同样 flush | `telemetry-bootstrap.integration.test.ts`：真实 SDK → 本地 OTLP 桩收到 `/v1/traces` 与 `/v1/metrics`，Prometheus `/metrics` 返回 `relayforge_selftest_events_total` 与 `service_name` |
| HTTP 入口 span 与传播 | ✅ | `request-id.middleware.ts`：SERVER span，接受 W3C `traceparent`（或 32-hex `x-trace-id` 作为父 trace）；响应头回显 `x-request-id` / `x-trace-id` / `traceparent`；`http.route` 用路由模板（低基数）；5xx 标记 ERROR；`finish`/`close` 单次结束并记录 HTTP 指标 | `observability.integration.test.ts` 用例 1（traceparent 父子关系、legacy x-trace-id 双写审计 `traceId`+`otelTraceId`、HTTP 指标增量） |
| API → Outbox → Worker 关联 | ✅ | Outbox 载荷写 `traceId` + `traceparent`；Worker 从载荷恢复父上下文，创建 `message.dispatch`，交付尝试创建 `delivery.attempt`；Worker 审计自动带 `traceId` | 用例 2（dispatch/attempt 与 API trace 同 traceId、parentSpanId=API span、Worker 指标）；用例 3（死信审计 `metadata.traceId` 与 `message.dispatch` ERROR span） |
| Artifact / Verification / Decision | ✅ | `artifact.finalize`、`verification.start/complete`、`decision.create/resolve`、`merge.authorization.create/sync` spans；对应计数/时延指标；`policy.denies` 计数 | 用例 4（AVAILABLE/REJECTED finalize、决策创建/审批、viewer 越权拒绝）；用例 5（验证启动/ERROR 完成） |
| WorkItem / Execution / Lease | ✅ | `work_item.create/update`、`execution.start/renew/complete/fail/cancel`、`lease.expire` spans；租约过期与过期 fencing token 指标 | 用例 6（start/renew/complete、stale token 409 ERROR span + 指标、`expireDueLeases` 过期 span + 指标） |
| GitHub API / Webhook | ✅ | `github.api {operation}` CLIENT span（operation/path/status/耗时/限流标记）；`github.webhook` span（event/action/delivery/result）；`github.requests`、`github.rate_limited`、`merge.unauthorized` 指标 | 用例 5（本地 GitHub 桩 200/429、签名路径外的 service 层、未授权合并 → `MERGED_UNAUTHORIZED` + 指标） |
| DB 观测 gauge | ✅ | `outbox.backlog{status}`、`inbox.pending`、`inbox.oldest_pending_age_seconds`、`agent.heartbeat_age_seconds`（回调绑定 `ObservabilityService` 的 Prisma 客户端，失败静默不阻断采集） | 用例 2/3（派发后 backlog=0；积压=1；inbox 年龄≥2h；心跳年龄≥1h） |
| Agent 侧传播 | ✅ | `@relayforge/engineering-sdk`：`traceId` 选项/每请求生成 32-hex trace，发送 `x-trace-id`+`traceparent`，`lastTraceId` 与 `EngineeringApiError.traceId`；`@relayforge/ack-sdk` 的 `AckConnector`：可选 `traceId` 同法传播；CLI：每次调用发送 trace 头、stderr 输出 `{"traceId"}`、失败信息带 traceId | `client.test.ts` 新增传播用例、`connector.test.ts` 新增 trace 用例、既有 CLI 集成测试通过 |
| 采集与告警配置 | ✅ | `deploy/observability/otel-collector.yaml`（OTLP 接收 → 批量 → Prometheus 导出 + trace 后端）；`deploy/observability/prometheus-alerts.yml`（积压、卡住、DLQ、未授权合并、inbox 年龄、心跳、Artifact 失败、验证失败、越权拒绝尖峰、GitHub 限流） | 配置随仓库交付；指标名已按 Prometheus 归一化规则核对（见 §2.4） |
| 安全与脱敏 | ✅ | 指标仅低基数标签；Span 不含 token、密码、消息/报告载荷、Artifact 字节；`traceparent` 严格校验（版本 `00`、32/16 位小写十六进制、非全零） | 代码审查 + 用例 1（非法 traceparent 回落）；`check:secrets` 通过 |
| 日志导出与 Collector logs 管线（G1，2027-01-02） | ✅ | 结构化日志经 OTel Logs API 发出（`OTEL_LOGS_ENABLED` 默认开，`BatchLogRecordProcessor` + `OTLPLogExporter`；stdout JSON 行保留）；`otel-collector.yaml` 新增 `logs` pipeline，`otlphttp` exporter 按信号路径转发 `/v1/traces` 与 `/v1/logs` | `telemetry-bootstrap.integration.test.ts` 断言 stub 收到 `/v1/logs`；`otel-collector-config.test.ts`（3）；真实 Collector→sink 实测 `logs=2`（见 `observability-closure-report.md` §4） |
| 告警零值预注册（G2，2027-01-02） | ✅ | `ALERT_COUNTER_PRIMES`（15 个固定系列，7 个计数器）在首次创建 instrument 时 `add(0, labels)`，使 `increase(...) > 0` 在首次增量即成立 | `metrics-alert-priming.test.ts`（3）；`prometheus-alerts.test.yaml` + `promtool test rules`（单次 firing / 持续 / 恢复 / 未预注册负对照）；真实 Collector→Prometheus 端到端 firing |

**不做/保留**：OTLP metrics 向 OTLP 后端转发（架构决定：metrics 仅经 Collector `:8889` → Prometheus 抓取与告警，见 `observability-closure-report.md` §1.1）；自动埋点（HTTP/PG/undici 自动 instrumentation）；真实 Tempo/Loki/厂商后端的生产联调与 SLO 面板。

---

## 2. 设计

### 2.1 依赖与启动方式

- 后端新增依赖：`@opentelemetry/api@1.10.0`、`@opentelemetry/sdk-node@0.303.0`、`@opentelemetry/sdk-metrics@3.2.0`、`@opentelemetry/exporter-trace-otlp-http@0.303.0`、`@opentelemetry/exporter-metrics-otlp-http@0.303.0`、`@opentelemetry/exporter-prometheus@0.303.0`、`@opentelemetry/resources@3.2.0`、`@opentelemetry/core@3.2.0`、`@opentelemetry/semantic-conventions@1.40.0`。
- 测试根新增 devDependencies：`@opentelemetry/api`、`@opentelemetry/sdk-trace`、`@opentelemetry/sdk-metrics`、`@opentelemetry/resources`（与后端同版本，pnpm 解析到同一实例）。
- **默认关闭**：`resolveTelemetryConfig()` 仅在 `OTEL_ENABLED=true|1` 且 `OTEL_SDK_DISABLED!=='true'` 时返回配置；未启用时 API 走 OTel no-op，行为与接入前一致（含 `x-trace-id` 回退 requestId 的旧语义）。
- 启动位置：`main.ts`（默认 `service.name=relayforge-engineering-backend`）与 `worker.ts`（默认 `relayforge-engineering-worker`）在 `loadLocalEnv()` 之后、Nest 启动之前调用 `startTelemetry()`；`ObservabilityService.onApplicationShutdown` 与 Worker `finally` 调用 `shutdownTelemetry()`，确保待发送 span/metrics 被 flush。
- 导出：`OTLPTraceExporter` / `OTLPMetricExporter` 直接沿用标准环境变量（`OTEL_EXPORTER_OTLP_ENDPOINT`、`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`、`OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`、headers/timeout 等），未配置端点时使用 OTLP 默认 `http://localhost:4318`。`OTEL_METRIC_EXPORT_INTERVAL`（毫秒，下限 1000，默认 60000）控制周期导出。
- **Prometheus 抓取（可选）**：`OTEL_METRICS_PROMETHEUS_PORT` 设置后额外挂载 `PrometheusExporter`（host 默认 `0.0.0.0`，endpoint 默认 `/metrics`），与 OTLP 推送并存，便于本地/小规模部署直接用 Prometheus 抓取。
- **资源属性**：仅显式设置 `service.name`、`service.version`、`deployment.environment.name`（`DEPLOYMENT_ENVIRONMENT` → `NODE_ENV` → `development`），关闭自动主机/进程检测以避免不可控标签。

### 2.2 关联模型（trace / correlation 语义）

1. **业务 trace id（`x-trace-id`）**
   - 合法 `x-trace-id`（`[A-Za-z0-9._:-]{8,128}`）沿用并回显，保持 OBS-01a 兼容；
   - 否则取 W3C `traceparent` 的 trace id；
   - 否则在 tracing 启用时取 HTTP span 的 OTel trace id；
   - 都不可用时回退为 `x-request-id`（未启用 tracing 时的旧行为）。
2. **HTTP span 父上下文**：优先解析 `traceparent`（严格 `00-<32hex>-<16hex>-<2hex>`，拒绝全零/大写/未知版本）；无 `traceparent` 但 `x-trace-id` 是 32-hex 时，以该 trace id 作为父 trace（随机 parent span id），实现旧客户端平滑升级。
3. **父子关系不依赖全局 ContextManager/Propagator**：`observability/tracing.ts` 自建 `SpanLinkContext` 并通过既有 `AsyncLocalStorage`（`common/trace-context.ts`）随异步链传递；`startSpan` 显式把父 SpanContext 传给 `Tracer.startSpan`。这样：
   - 测试仅注册内存 `TracerProvider` 即可得到完整父子树（无需注册 context manager）；
   - 未启用 SDK 时为 no-op 且不创建额外 ALS store；
   - 嵌套 `withSpan` 失败自动 `recordException` + `setStatus(ERROR)` + `end()`，并恢复上层上下文。
4. **跨进程传播**：`OutboxService` 在入队事务写入 `traceId` + `traceparent`（当前 HTTP span）；Worker 的 `DeliveryService` 用 `parseTraceparent` 还原父上下文，在 `runWithTraceContext` 中创建 `message.dispatch`（父=API span），并用同一 `traceparent` 创建每个 `delivery.attempt`（与 dispatch 同级、同 trace；属性 `messaging.message.id`/`relayforge.delivery_id` 可关联）。Worker 内审计事件因此获得 `metadata.traceId`。
5. **审计与 span 双写**：`AuditService` 在对象 metadata 上自动补 `traceId`；当业务 trace id 与 Span trace id 不同（例如调用方传了非 32-hex 的旧 `x-trace-id`）时再补 `otelTraceId`，保证审计行 ↔ Span 双向可查。`AllExceptionsFilter` 在 5xx 时把异常记录到当前 span，错误日志附带 `trace=...`。
6. **Agent 侧**：`@relayforge/engineering-sdk` 的 `EngineeringClient` 每个请求（非匿名，预签名 PUT 不携带）发送 `x-trace-id` + `traceparent`；支持构造参数 `traceId` 固定同一 trace；`lastTraceId` 暴露服务端回显；`EngineeringApiError.traceId` 在错误时给出（响应头优先、其次发送值）。`AckConnector` 支持可选 `traceId`，认证与 API 调用均带同样的头。参考 CLI 每次运行生成/沿用 `RELAYFORGE_TRACE_ID`，向 stderr 打印 `{"traceId":"..."}`，失败信息包含 traceId。

### 2.3 Span 目录

| Span 名称 | Kind | 产生位置 | 关键属性（除 HTTP 语义外） |
|---|---|---|---|
| `HTTP {METHOD} {route}`（未匹配路由时为 `HTTP {METHOD}`） | SERVER | `request-id.middleware.ts` | `http.request.method`、`http.route`、`http.response.status_code`、`relayforge.request_id`、`relayforge.trace_id`、`relayforge.http.aborted` |
| `message.dispatch` | CONSUMER | `DeliveryService.processOutboxEvent` 外层 | `messaging.system=relayforge`、`messaging.operation.type=process`、`messaging.message.id`、`relayforge.outbox_event_id`、`relayforge.event_type`、`relayforge.project_id`、`relayforge.outcome` |
| `delivery.attempt` | CONSUMER | `DeliveryService.attemptDelivery` | 同上 messaging 属性、`relayforge.delivery_id`、`relayforge.recipient_principal_id`、`relayforge.attempt_number`、`relayforge.project_id`、`relayforge.outcome` |
| `work_item.create` / `work_item.update` | INTERNAL | `WorkItemsService` | `relayforge.project_id`、`relayforge.work_item_id`、`relayforge.outcome`（状态） |
| `execution.start` / `.renew` / `.complete` / `.fail` / `.cancel` | INTERNAL | `ExecutionsService` | `relayforge.project_id`、`relayforge.work_item_id`、`relayforge.execution_id`、`relayforge.outcome`（执行状态） |
| `lease.expire` | INTERNAL | `ExecutionsService.expireLeaseById` | `relayforge.lease_id`、`relayforge.project_id`、`relayforge.work_item_id`、`relayforge.outcome=expired/skipped` |
| `artifact.finalize` | INTERNAL | `ArtifactsService.finalize` | `relayforge.project_id`、`relayforge.artifact_id`、`relayforge.artifact_status`、`relayforge.work_item_id`/`execution_id`、`relayforge.outcome=available/rejected/failed`、`relayforge.finalize_reason` |
| `verification.start` | INTERNAL | `PatchesService.createVerification` | `relayforge.project_id`、`relayforge.patch_proposal_id`、`relayforge.verification_run_id`、`relayforge.outcome=PENDING` |
| `verification.complete` | INTERNAL | `PatchesService.completeVerification` | 同上 + `relayforge.verification_status`、`relayforge.outcome`、`relayforge.verification_duration_seconds` |
| `decision.create` | INTERNAL | `DecisionsService.create` | `relayforge.project_id`、`relayforge.decision_id`、`relayforge.decision_type`、`relayforge.resource_type`、`relayforge.resource_id`、`relayforge.work_item_id`、`relayforge.outcome` |
| `decision.resolve` | INTERNAL | `DecisionsService.resolveDecision` | 同上 + `relayforge.decision_outcome`、`relayforge.resolution_latency_seconds` |
| `merge.authorization.create` | INTERNAL | `MergeAuthorizationService.create` | `relayforge.project_id`、`relayforge.patch_proposal_id`、`relayforge.decision_id`、`relayforge.snapshot_hash`、`relayforge.outcome=requested` |
| `merge.authorization.sync` | INTERNAL | `MergeAuthorizationService.sync` | 同上 + `relayforge.outcome`（applied）、`relayforge.github_status`、`relayforge.decision_status` |
| `github.api {operation}`（`pull_request.get` / `commit_status.create`） | CLIENT | `GitHubService.request` | `http.request.method`、`http.response.status_code`、`relayforge.github_operation`、`relayforge.github_path`、`relayforge.outcome`、`relayforge.github_duration_seconds`、`relayforge.github_rate_limited` |
| `github.webhook` | INTERNAL | `GithubWebhookService.process` | `relayforge.github_event`、`relayforge.github_action`、`relayforge.github_delivery_id`、`relayforge.webhook_result`、`relayforge.patches_touched` |

**禁止入 Span**：Bearer Token、密码/凭证、Webhook Secret、消息/测试报告正文、Artifact 字节、用户邮箱。高基数 ID（`project_id`/`work_item_id`/`execution_id`/`artifact_id`/`decision_id`/`delivery_id` 等）只进入 Span 属性与审计 metadata，**不作为指标标签**。

### 2.4 指标目录

Prometheus 名称规则（`@opentelemetry/exporter-prometheus`）：`.` → `_`；单调 Counter 追加 `_total`；Histogram 产出 `_bucket`/`_sum`/`_count`；Gauge 名称不变。

| OTel 指标 | 类型 | 单位 | 标签（低基数） | Prometheus 名称 | 用途 |
|---|---|---|---|---|---|
| `relayforge.http.server.requests` | Counter | 1 | `http.request.method`、`http.route`、`http.response.status_code` | `relayforge_http_server_requests_total` | 请求量/错误率 |
| `relayforge.http.server.duration` | Histogram | s | 同上 | `relayforge_http_server_duration_*` | 延迟分位 |
| `relayforge.outbox.events` | Counter | 1 | `event_type`、`outcome=processed/failed/dead_letter` | `relayforge_outbox_events_total` | 事件处理结果 |
| `relayforge.delivery.attempts` | Counter | 1 | `outcome=success/failure` | `relayforge_delivery_attempts_total` | 投递成功率 |
| `relayforge.delivery.retries` | Counter | 1 | — | `relayforge_delivery_retries_total` | 重试次数 |
| `relayforge.delivery.dead_letters` | Counter | 1 | — | `relayforge_delivery_dead_letters_total` | DLQ 告警 |
| `relayforge.execution.lease_expirations` | Counter | 1 | — | `relayforge_execution_lease_expirations_total` | 租约过期 |
| `relayforge.execution.stale_completions` | Counter | 1 | — | `relayforge_execution_stale_completions_total` | 过期 fencing token 写入 |
| `relayforge.artifact.finalize` | Counter | 1 | `outcome=available/rejected/failed` | `relayforge_artifact_finalize_total` | Artifact Finalize 失败 |
| `relayforge.artifact.finalize.duration` | Histogram | s | 同上 | `relayforge_artifact_finalize_duration_*` | Finalize 耗时 |
| `relayforge.verification.runs` | Counter | 1 | `status=PASSED/FAILED/ERROR` | `relayforge_verification_runs_total` | 验证失败/错误 |
| `relayforge.verification.duration` | Histogram | s | 同上 | `relayforge_verification_duration_*` | 验证耗时 |
| `relayforge.decision.resolutions` | Counter | 1 | `outcome=APPROVED/REJECTED` | `relayforge_decision_resolutions_total` | 审批结果 |
| `relayforge.decision.approval_latency` | Histogram | s | `outcome` | `relayforge_decision_approval_latency_*` | 审批延迟 |
| `relayforge.github.requests` | Counter | 1 | `operation`、`outcome=success/error`、`status_class=2xx/4xx/5xx/network` | `relayforge_github_requests_total` | GitHub API 质量 |
| `relayforge.github.rate_limited` | Counter | 1 | `operation` | `relayforge_github_rate_limited_total` | GitHub 限流 |
| `relayforge.merge.unauthorized` | Counter | 1 | — | `relayforge_merge_unauthorized_total` | **未授权合并告警** |
| `relayforge.policy.denies` | Counter | 1 | `permission`、`reason` | `relayforge_policy_denies_total` | 越权拒绝尖峰 |
| `relayforge.outbox.backlog` | ObservableGauge | 1 | `status=PENDING/RETRY/PROCESSING` | `relayforge_outbox_backlog_ratio` | **队列积压告警** |
| `relayforge.inbox.pending` | ObservableGauge | 1 | — | `relayforge_inbox_pending` | 未处理收件量（仅 AGENT 收件人） |
| `relayforge.inbox.oldest_pending_age_seconds` | ObservableGauge | s | — | `relayforge_inbox_oldest_pending_age_seconds` | **Inbox 年龄告警**（仅 AGENT 收件人） |
| `relayforge.agent.heartbeat_age_seconds` | ObservableGauge | s | — | `relayforge_agent_heartbeat_age_seconds` | **Agent 心跳过期告警** |
| `relayforge.agent.online` | ObservableGauge | 1 | — | `relayforge_agent_online_ratio` | **无在线 Agent 告警**（OBS-02 收尾） |
| `relayforge.work_items` | ObservableGauge | 1 | `status=OPEN/IN_PROGRESS/WAITING/DONE/CANCELLED` | `relayforge_work_items_ratio` | WorkItem 积压与完成率（OBS-02 收尾） |
| `relayforge.executions` | ObservableGauge | 1 | `status=RUNNING/WAITING/SUCCEEDED/FAILED/CANCELLED/EXPIRED` | `relayforge_executions_ratio` | Execution 失败率（OBS-02 收尾） |
| `relayforge.work_item.closures` | Counter | 1 | `outcome=done/cancelled` | `relayforge_work_item_closures_total` | 任务完成/取消速率（OBS-02 收尾） |
| `relayforge.execution.completions` | Counter | 1 | `outcome=succeeded/failed/cancelled/expired` | `relayforge_execution_completions_total` | **Execution 失败率告警**（OBS-02 收尾） |

Histogram 使用秒级桶：`0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60`（而非 SDK 默认毫秒桶）。Gauge 回调在采集时查询 PostgreSQL（`outbox_events` 非终态分组计数、`inbox_entries` 中 AGENT 收件人 PENDING 计数/最老 `created_at`（人类收件箱不参与 ack/process 生命周期，故不计入）、`agent_registrations` ACTIVE 最老心跳与在线数、`work_items` / `executions` 按状态分组计数），异常吞掉不中断采集；没有数据时返回 0。在线 Agent 判定复用 API 的 `presence.online` 规则（`heartbeatIntervalSeconds × AGENT_ONLINE_WINDOW_MULTIPLIER`，且 `status=ACTIVE`）。

### 2.5 采集与告警

- `deploy/observability/otel-collector.yaml`：接收 `otlp`（4318/4317）→ `memory_limiter` + `batch` → traces、logs 经 `otlphttp` 发到 `TRACE_BACKEND_ENDPOINT`（同一端点按 `/v1/traces`、`/v1/logs` 区分信号），metrics 经 `prometheus` exporter（`:8889/metrics` 供抓取）。**metrics 不转发到 OTLP 后端**（见 `observability-closure-report.md` §1.1）；日志经 `OTEL_LOGS_ENABLED=false` 可关闭 OTLP 导出而不影响 stdout JSON。
- `deploy/observability/prometheus-alerts.yml`：`RelayForgeOutboxBacklogHigh`、`RelayForgeOutboxProcessingStuck`、`RelayForgeDeliveryDeadLetters`、`RelayForgeUnauthorizedMerge`、`RelayForgeInboxPendingAgeHigh`、`RelayForgeAgentHeartbeatStale`、`RelayForgeArtifactFinalizeFailures`、`RelayForgeVerificationFailures`、`RelayForgePolicyDeniesSpike`、`RelayForgeGitHubRateLimited`、`RelayForgeExecutionFailureRateHigh`、`RelayForgeNoAgentsOnline`、`RelayForgeWorkItemCompletionDegraded`（后三条为 OBS-02 收尾新增）。
- **告警零值预注册（G2，2027-01-02）**：`increase(...) > 0` 需要窗口内两个样点，首次增量只有一个样点时不会触发。`metrics.ts` 的 `ALERT_COUNTER_PRIMES` 在 instrument 创建时对 15 个固定系列（`deliveryDeadLetters`、`unauthorizedMerges`、`artifactFinalize{outcome=rejected|failed}`、`verificationRuns{status=FAILED|ERROR}`、`githubRateLimited{operation=pull_request.get|commit_status.create|rate_limit.get}`、`executionCompletions{outcome=...}`、`workItemClosures{outcome=done|cancelled}`）写入 0 基线；`deploy/observability/prometheus-alerts.test.yaml` 用 `promtool test rules` 验证单次 firing、持续、恢复以及未预注册的负对照。
- 也可不部署 Collector：直接设置 `OTEL_METRICS_PROMETHEUS_PORT` 由 Prometheus 抓取进程暴露的 `/metrics`，同时用 OTLP trace/log 端点或仅在本地调试。
- 黑盒冒烟：`scripts/observability-smoke.mjs` 检查 `/health/*`（可选）、Collector `:8889/metrics` 的 `relayforge_*` 系列、Prometheus 13 条规则 `health=ok` 与抓取目标 up、（可选）OTLP sink 的 traces/logs 计数。

> **OBS-02 收尾（2027-01-01）**：补齐在线 Agent、WorkItem 完成率/积压、Execution 失败率所需的 3 个 gauge 与 2 个计数，并在 `work-items.service.ts`（终态转换）与 `executions.service.ts`（complete / fail / cancel / lease 过期）埋点；集成测试 `observability.integration.test.ts` 第 7 条断言 gauge 与数据库一致、计数增量与心跳过期后在线数回落；告警规则增至 13 条。至此 OBS-02 关闭。
>
> **Pilot-D 修复（2027-01-01）**：`relayforge.inbox.pending`、`relayforge.inbox.oldest_pending_age_seconds` 与 `/health/worker` 的 `worker.inbox` 原先统计全部 `PENDING` 收件条目，但 ack/process 仅允许 AGENT 主体，人类收件条目永久保持 `PENDING`，导致试点中任何群组消息投递给人类成员 5 分钟后 `/health/worker` 永久 `degraded`、`RelayForgeInboxPendingAgeHigh` 永久告警。现统一限定 `recipient.kind = 'AGENT'`，并在单测与集成测试中固化该过滤条件。

---

## 3. 变更清单

- **新增** `applications/relayforge-engineering/backend/src/observability/`：`traceparent.ts`、`tracing.ts`、`metrics.ts`、`telemetry.ts`、`observability.service.ts`、`observability.module.ts`。
- **后端接线**：
  - `common/trace-context.ts`（`SpanLinkContext`/`spanContext`/`span` 与 `currentSpanContext`/`currentSpan`）、`common/request-id.middleware.ts`（HTTP span、traceparent、响应头、HTTP 指标）、`common/http-exception.filter.ts`（5xx 记录异常到 span、日志带 trace）、`audit/audit.service.ts`（`otelTraceId` 补充）；
  - `app.module.ts` 引入全局 `ObservabilityModule`；`main.ts`/`worker.ts` 启动/关闭 SDK；
  - `delivery/outbox.service.ts`（`traceparent`）、`delivery/delivery.service.ts`（dispatch/attempt spans、worker trace 上下文、投递/Outbox 指标、失败结果枚举）；
  - `work/work-items.service.ts`、`work/executions.service.ts`、`work/decisions.service.ts`（span + 租约/审批指标）；
  - `artifacts/artifacts.service.ts`（finalize span/指标与拒绝分类）；
  - `patches/patches.service.ts`、`patches/merge-authorization.service.ts`、`patches/github-webhook.service.ts`、`patches/github/github.service.ts`（验证/合并/GitHub API/Webhook span 与指标）；
  - `policy/policy.service.ts`（`relayforge.policy.denies`）。
- **SDK / CLI**：`packages/engineering-sdk/src/{client,types}.ts`、`packages/ack-sdk/src/connector.ts`、`examples/connector-cli/relayforge-agent.mjs`。
- **测试**：`tests/unit/observability.test.ts`（7）、`tests/integration/telemetry-bootstrap.integration.test.ts`（1，真实 SDK+OTLP 桩+Prometheus 抓取）、`tests/integration/observability.integration.test.ts`（6，覆盖全部 span/指标与关联）、`tests/support/telemetry.ts`（内存 harness）、`packages/engineering-sdk/src/client.test.ts`（+1 并扩展上传断言）、`packages/ack-sdk/src/connector.test.ts`（+1）、`tests/support/test-db.ts`（清理 `github_webhook_deliveries`，修复测试隔离）。
- **配置与文档**：`.env.example`、`deploy/observability/*`、`examples/connector-cli/README.md`、`docs/README.md`、`docs/development/milestone-tracker.md`、`CHANGELOG.md`、本记录；`pnpm-workspace.yaml`（`allowBuilds.protobufjs: false`，其 postinstall 仅打印提示）。

---

## 4. 验证结果

| 门禁 | 命令 | 结果 |
|---|---|---|
| 全量测试 + 覆盖率 + 防跳过 | `pnpm test:ci`（本地 PostgreSQL 16 容器，11 条迁移） | **57 文件 / 319 条 / 0 skipped**（较 Round 2 +3 文件 / +16 条）；覆盖率 lines **92.34%** / statements **90.97%** / functions **97.58%** / branches **81.68%**；`scripts/check-test-results.mjs` 通过 |
| 可观测性专项 | `tests/integration/observability.integration.test.ts`（6）、`tests/integration/telemetry-bootstrap.integration.test.ts`（1）、`tests/unit/observability.test.ts`（7） | 全部通过：HTTP traceparent/legacy 关联与 HTTP 指标；API→Outbox→Worker→Delivery 同 trace；死信审计 traceId 与 backlog/inbox/heartbeat gauge；Artifact Finalize（AVAILABLE/REJECTED）与 Decision（创建/审批/拒绝指标）；Verification/GitHub API/Webhook/未授权合并；WorkItem/Execution/Stale lease/Lease 过期 |
| 真实 SDK 烟测 | `telemetry-bootstrap.integration.test.ts` | 本地 OTLP/HTTP 桩收到 `/v1/traces` 与 `/v1/metrics` 且 body 非空；Prometheus 抓取返回 `relayforge_selftest_events_total{kind="unit"} 2` 与 `service_name="relayforge-telemetry-selftest"`；`shutdownTelemetry()` 完成 flush 且状态归零 |
| 静态门禁 | `pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test:arch`、`pnpm check:secrets`、`pnpm check:authz`、`pnpm check:api-docs` | 全部通过（架构扫描 186 文件 / 7 规则；密钥扫描 367 文件；132 路由 = 5 公开 + 127 受保护；132 操作，OpenAPI 无破坏性变更） |
| 迁移基线 | 无 schema/迁移变更 | 11 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射（不变）；CI 的 Migration job 覆盖干净库迁移 |
| 云端 CI | GitHub Actions（PR #6，run `52554844166`） | **4/4 通过**：Quality gates（format/lint/typecheck/arch/secrets/authz/api-docs/build/全量测试+覆盖率+防跳过）、Migration test、Authorization & cross-tenant security、Dependency vulnerability scan；质量门槛 job 内全量测试同样 57 文件 / 319 条 / 0 skipped |
| G1/G2 闭环（2027-01-02） | `tests/unit/metrics-alert-priming.test.ts`（3）、`tests/unit/otel-collector-config.test.ts`（3）、`promtool test rules`、`otelcol-contrib validate`、最小 Collector→Prometheus 管道、`scripts/observability-smoke.mjs` | 全部通过：配置 validate rc=0；`promtool` SUCCESS（单次/持续/恢复/负对照）；真实 Collector `:8889` 暴露 `relayforge_*`、sink 收到 `traces=2 logs=2`、metrics 不转发（符合决定）；单次未授权合并 OTLP→Collector→Prometheus 告警 `state=firing`；冒烟 4 passed / 0 failed。详见 `docs/development/observability-closure-report.md` |

---

## 5. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `OTEL_ENABLED` | `false` | `true`/`1` 启动 SDK；测试与本地默认关闭 |
| `OTEL_SDK_DISABLED` | — | `true` 时强制关闭（即使 `OTEL_ENABLED=true`） |
| `OTEL_SERVICE_NAME` | 后端/Worker 各自默认 | 覆盖 `service.name` |
| `DEPLOYMENT_ENVIRONMENT` | `NODE_ENV` → `development` | `deployment.environment.name` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` 等标准变量 | `http://localhost:4318` | OTLP/HTTP 目标与 headers/timeout，沿用 OTel 规范 |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | 指标导出间隔（ms，≥1000） |
| `OTEL_METRICS_PROMETHEUS_PORT` | 未设置 | 设置后启用 Prometheus 抓取端点 |
| `OTEL_METRICS_PROMETHEUS_HOST` | `0.0.0.0` | Prometheus 监听地址 |
| `OTEL_METRICS_PROMETHEUS_ENDPOINT` | `/metrics` | 抓取路径 |
| `OTEL_LOGS_ENABLED` | `true`（非 `false`/`0` 即开） | 是否经 OTel Logs API 导出到 OTLP 后端；关闭不影响结构化 stdout 日志 |
| `RELAYFORGE_TRACE_ID`（CLI） | 每次随机 | 32-hex，固定多次 CLI 调用为同一 trace |

---

## 6. 残余与下一步

| 项 | 说明 |
|---|---|
| OTel Logs 管道 | **已支持**（G1）：结构化日志经 OTel Logs API 导出，Collector 新增 `logs` 管线并实测转发（`logs=2`）；真实日志后端（Loki/厂商 OTLP 入口）的部署联调待生产环境配置 |
| OTLP metrics 转发 | **不支持（架构决定）**：metrics 仅经 Collector `:8889` 暴露给 Prometheus 抓取与告警；不向 trace 后端转发（避免双写与后端不兼容）。需要时另配独立 `otlphttp/metrics` exporter 并更新支持矩阵 |
| 自动 instrumentation | 刻意仅做手工埋点（HTTP 中间件、出站 GitHub、队列、领域服务），未引入 `auto-instrumentations-node` 以减少依赖面与不可控标签；DB/undici 客户端 span 后续可选加 |
| 真实 Collector/后端联调 | 配置已入库并有本地 OTLP 桩测试与最小 Collector→Prometheus 实跑（`observability-closure-report.md` §4）；真实 Tempo/Loki/Alertmanager 路由与 SLO 面板随真实试点环境配置 |
| 告警通知路由 | 规则与 firing/resolved 语义已用 `promtool` 与真实 Prometheus 实测；Alertmanager 通知接收人与路由属部署配置，需在真实试点前配置并演练 |
| SLO 仪表盘 | 告警规则已覆盖路线图要求的异常（积压、DLQ、未授权合并等）；Grafana 面板与 SLO 阈值需按部署环境加 |
| 采样策略 | 由标准 `OTEL_TRACES_SAMPLER`/`OTEL_TRACES_SAMPLER_ARG` 控制（默认 parentbased_always_on）；生产建议配置尾部采样或比率采样 |
| Agent 直连 OpenTelemetry | SDK/CLI 传播 trace 头（`x-trace-id`/`traceparent`）并由平台生成服务端 span；Agent 侧自身推理/工具 span 可在 Agent 运行时接入 OTel 后继续沿用同一 trace |
