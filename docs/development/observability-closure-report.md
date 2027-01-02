# 可观测性闭环与告警验证报告（G1 / G2，2027-01-02）

对应 `docs/development/v0.1-review-action-plan.md` 任务 G1（可观测性闭环）与 G2（告警零值预注册），回应 v0.1 架构复审的两条发现：

- Pilot-D 实测 OTLP sink 只收到 `traces=234`，`metrics=0`、`logs=0`，且「全链路可观测」缺少支持范围声明；
- 告警规则依赖 `increase(...) > 0`，计数器首次增量只有一个样点时 `increase()` 为 0，一次性严重事件（如未授权合并）首次发生不会告警。

**结论：G1 与 G2 均已完成验证。** 信号支持范围已明确（metrics 仅走 Prometheus 抓取，traces/logs 经 Collector 转发到 OTLP/HTTP 后端）；Collector 已增加 `logs` 管线并实测转发；告警计数器预注册 15 个系列零基线，`promtool` 规则单测与真实 Collector→Prometheus 端到端均验证「单次即 firing、持续 firing、窗口滑出后恢复」；新增黑盒冒烟脚本 `scripts/observability-smoke.mjs`。

---

## 1. 信号支持矩阵（产品支持范围）

| 信号 | 应用出口 | Collector 路径 | 查询/告警 | 支持级别 | 验证证据 |
|---|---|---|---|---|---|
| **Prometheus `/metrics`** | API/Worker 内 `PrometheusExporter`（`OTEL_METRICS_PROMETHEUS_PORT`，可选） | 不经 Collector（或部署时改为 Collector `:8889`） | Prometheus 直接抓取进程端口 | ✅ 支持（可选直抓，适合单机/调试） | `tests/integration/telemetry-bootstrap.integration.test.ts`（真实 SDK + 抓取断言） |
| **OTLP traces** | OTel Node SDK → OTLP/HTTP `/v1/traces` | `otlp` receiver → `memory_limiter` → `batch` → `otlphttp`（`TRACE_BACKEND_ENDPOINT`） | 任意 OTLP/HTTP 后端（Tempo/Jaeger/厂商） | ✅ 支持（主路径） | `telemetry-bootstrap`（stub 收到 `/v1/traces`）；本报告 §4 真实 Collector→sink `traces=2` |
| **OTLP metrics** | OTel Node SDK → OTLP/HTTP `/v1/metrics` | `otlp` receiver → `memory_limiter` → `batch` → **`prometheus` exporter `:8889`** | Prometheus 抓取 Collector `:8889`，加载 13 条告警规则 | ✅ 支持（**决定：metrics 仅经 Prometheus 暴露，不向 `TRACE_BACKEND_ENDPOINT` 转发**，见 §1.1） | 本报告 §4：OTLP 写入 `relayforge.merge.unauthorized` 后 `:8889` 出现指标、Prometheus 查询到值并触发告警 |
| **OTLP logs** | 结构化 JSON 日志同时经 OTel Logs API 发出（`OTEL_LOGS_ENABLED` 默认开）→ OTLP/HTTP `/v1/logs`；stdout JSON 行保留 | `otlp` receiver → `memory_limiter` → `batch` → `otlphttp`（同 `TRACE_BACKEND_ENDPOINT`，`/v1/logs`） | 任意 OTLP/HTTP 日志后端（Loki OTLP gateway/厂商） | ✅ 支持（**本次新增日志管线**） | `telemetry-bootstrap`（stub 收到 `/v1/logs`）；本报告 §4 真实 Collector→sink `logs=2` |

### 1.1 关于 OTLP metrics 是否转发到 OTLP 后端的决定

**决定：不向 OTLP 后端转发 metrics，metrics 的生产路径固定为 Collector `:8889` → Prometheus 抓取；`OTLP metrics 到 OTLP 后端` 不在 v0.1 支持范围。**

理由：

1. 产品告警规则（`deploy/observability/prometheus-alerts.yml`，13 条）与运维手册（`ops-runbook.md` 告警处置对照）全部基于 Prometheus 表达式与 Prometheus 告警状态；将 metrics 再抄送一份到 trace 后端不会增加告警能力，反而带来两套读数与双写失败面。
2. 多数 trace 后端（如 Tempo）的 OTLP 入口只接收 traces，把 metrics 发到同一 `TRACE_BACKEND_ENDPOINT` 会产生持续的 404/拒绝噪声；如需 metrics 后端，应单独配置专用 `otlphttp/metrics` exporter，而不是复用 trace 端点。
3. 实测已证明 OTLP metrics（应用 → Collector）→ Prometheus exporter → Prometheus 抓取与告警整条链路可用（§4）。因此 Pilot-D 中「OTLP sink metrics=0」是**架构决定的预期结果**，不是丢数据；`metrics` 由 Prometheus 侧的读数覆盖。

若未来接入只支持 OTLP metrics 的托管后端，可在 `otel-collector.yaml` 追加独立 exporter 与 pipelines 分支，并在矩阵中升级支持级别；在此之前不宣称支持 OTLP metrics 转发。

### 1.2 Collector 配置变更与校验

- `deploy/observability/otel-collector.yaml`：原 `otlphttp/traces` 更名为 `otlphttp`（同一后端端点按信号路径接收 `/v1/traces` 与 `/v1/logs`）；`service.pipelines` 新增 `logs`（`receivers: [otlp]` / `processors: [memory_limiter, batch]` / `exporters: [otlphttp]`）；`traces` pipeline 使用 `otlphttp`；`metrics` pipeline 仍仅 `prometheus`。
- 校验命令与结果：`otelcol-contrib validate --config=/etc/otelcol-contrib/config.yaml`（镜像 `otel/opentelemetry-collector-contrib:0.115.1`，设置 `TRACE_BACKEND_ENDPOINT`/`TRACE_BACKEND_AUTH_HEADER`）→ **退出码 0，配置合法**。
- 单元测试：`tests/unit/otel-collector-config.test.ts`（3 条）断言配置文件包含 `logs` pipeline、`otlphttp` 导出器映射 `/v1/logs` 与 `/v1/traces`、`metrics` 仅导出到 `prometheus`（防止静默回退到转发 metrics 或丢掉 logs 管线）。

---

## 2. trace / correlation 验证

沿用现有实现与测试（本次未改语义，复核结果如下）：

| 链路 | 机制 | 测试证据（`tests/integration/observability.integration.test.ts`） |
|---|---|---|
| API 请求 → HTTP span / 指标 | `request-id.middleware` 解析 `traceparent`/`x-trace-id`，建立活跃 span 与 trace 上下文；`http.route` 使用路由模板 | `correlates HTTP server spans with traceparent/legacy trace ids and records HTTP metrics` |
| API → Outbox → Worker → Delivery | Outbox 持久化 `traceparent`；Worker 从 Outbox 继承 trace 上下文并创建 dispatch/attempt span，投递结果指标与同一 trace 关联 | `links message dispatch and delivery attempt spans to the API trace and records worker metrics` |
| Worker → 死信审计 / gauge | 死信审计事件的 `otelTraceId` 与 Worker span 一致；backlog/inbox/heartbeat gauge 与数据库状态一致 | `propagates worker trace context into dead-letter audit and exposes backlog/inbox/heartbeat gauges` |
| 工件 Finalize / 决策 / 验证 / GitHub / Webhook / 未授权合并 | 各自 span 携带 outcome 属性并记录对应指标（含 `relayforge.merge.unauthorized`） | `creates artifact finalize and decision spans...`、`emits verification, GitHub API and webhook spans...`、`emits work item and execution spans and lease metrics`、`exposes agent online, work item and execution status gauges and closure counters (OBS-02)` |
| Agent（SDK/CLI）→ API | SDK/CLI 传播 `x-trace-id`/`traceparent` 与 `correlationId`；服务端沿用同一 trace 生成 API span | Pilot-D 3 个异构 Agent 端到端（`docs/development/pilot/pilot-report-local.md`）；SDK/CLI 测试 `packages/engineering-sdk/src/client.test.ts`、`packages/ack-sdk/src/connector.test.ts` |

**日志关联**：`observability/logger.ts` 在活跃 trace 上下文中向 OTel Logs API 发出记录时，附带 `relayforge.trace_id`、`relayforge.request_id`、`log.context` 属性，并以当前 span 上下文作为 log record 的 context（后端可按 traceId 关联）；stdout JSON 行保留 `traceId`/`requestId`，`OTEL_LOGS_ENABLED=false` 可关闭导出而不影响 stdout。

---

## 3. 告警零值预注册（G2）

### 3.1 根因与修复

- 根因：`increase(counter[5m]) > 0` 至少需要窗口内两个样点；计数器在首次事件前没有序列或只有一个样点（首次增量），`increase()` 结果为 0，一次性严重事件（`RelayForgeUnauthorizedMerge`、`RelayForgeDeliveryDeadLetters` 等）首次不会触发告警（Pilot-D 报告 §8 已记录该现象）。
- 修复：`applications/relayforge-engineering/backend/src/observability/metrics.ts` 新增 `ALERT_COUNTER_PRIMES`（15 个固定系列，覆盖 7 个计数器）并在首次创建 instrument 时 `add(0, labels)` 预注册零值基线。全部预注册标签来自固定枚举/固定操作名（见 §5 审计），不增加高基数。
- 单测：`tests/unit/metrics-alert-priming.test.ts`（3 条）验证预注册系列集合、在首次记录前即写入 0、预注册不改变真实计数。

### 3.2 规则引擎实测（`promtool test rules`，Prometheus v2.55.1）

新增 `deploy/observability/prometheus-alerts.test.yaml`，在同一目录运行：

```bash
docker run --rm --entrypoint promtool -v "$PWD":/rules prom/prometheus:v2.55.1 \
  test rules /rules/prometheus-alerts.test.yaml
# SUCCESS
```

覆盖场景（每条都锁定行为，含负对照）：

| 用例 | 输入 | 断言 |
|---|---|---|
| 单次未授权合并（预注册后） | `relayforge_merge_unauthorized_total` 在 t=0 为 0（预注册），t=1 为 1 | t=0 不告警；**t=1 立即 firing**（`severity=critical`） |
| 持续 | 同上，t=4 仍在 5m 窗口内 | t=4 仍 firing |
| 恢复 | 同上，t=7 时增量已滑出 `[5m]` 窗口 | t=7 告警消失（inactive） |
| 带固定属性的计数器 | `relayforge_artifact_finalize_total{outcome="rejected"}` 0→1 | t=1 立即触发 `RelayForgeArtifactFinalizeFailures`（warning） |
| **负对照（未预注册）** | 序列从 1 开始（无零基线） | t=1 `RelayForgeUnauthorizedMerge` 不触发（`increase` 无两样点）——证明预注册是必要修复 |

### 3.3 真实 Collector → Prometheus 端到端（单次即 firing）

在沙箱内用真实容器搭建最小管道：OTLP sink（`127.0.0.1:4319`）+ `otel/opentelemetry-collector-contrib:0.115.1`（`--network host`，加载仓库 `otel-collector.yaml`，`TRACE_BACKEND_ENDPOINT=http://127.0.0.1:4319`）+ `prom/prometheus:v2.55.1`（抓取 `127.0.0.1:8889`，2s 抓取/评估，加载仓库 `prometheus-alerts.yml`）。通过 OTLP/HTTP JSON 发送 `relayforge.merge.unauthorized` 计数 0（预注册基线）与首个增量 1 后：

- Collector `:8889/metrics` 出现 `relayforge_merge_unauthorized_total{job="relayforge-engineering-backend",service_name="relayforge-engineering-backend"} 1`；
- Prometheus 查询到该指标（query 结果 `value=1`）；
- `GET /api/v1/rules?type=alert`：`RelayForgeUnauthorizedMerge` **`state=firing`、`health=ok`**，alerts 列表包含 `severity=critical` 的 firing 实例（首次增量、无需第二次事件）；
- 13 条告警规则全部 `health=ok`；`relayforge-collector` 抓取目标 `up`。

> 说明：本沙箱验证使用 `promtool`（规则引擎）与真实 Collector/Prometheus 容器；生产环境仍应在实际 Prometheus/Alertmanager 中复核一次告警路由与通知（属部署侧配置，不在代码门禁内）。

---

## 4. 端到端信号转发实测（G1）

同一最小管道中发送 OTLP traces、logs（带 `traceId`/`spanId` 关联）与 metrics 各 1 次（`POST http://127.0.0.1:4318/v1/{traces,logs,metrics}`，均返回 200），等待批量导出（`batch` 5s）后：

| 观测点 | 结果 |
|---|---|
| OTLP sink（`TRACE_BACKEND_ENDPOINT`）`/stats` | `traces.requests=2`、`logs.requests=2`、`metrics.requests=0` —— traces 与 **logs 均转发成功**；metrics 为 0 符合 §1.1 决定 |
| Collector `:8889/metrics` | 出现 `relayforge_inbox_pending_ratio`（Gauge，OTel 导出带 `_ratio` 后缀）、`relayforge_merge_unauthorized_total`（Counter）等 `relayforge_*` 序列 |
| Prometheus 抓取 | 目标 `relayforge-collector` up；`relayforge_merge_unauthorized_total` 值为 1；告警状态见 §3.3 |

黑盒冒烟脚本 `scripts/observability-smoke.mjs` 对同一管道实测：

```text
[SKIP] api.probes: no --api-base supplied
[PASS] collector.metrics: 2 relayforge_* series
[PASS] prometheus.rules: 13 alert rules, all health=ok
[INFO] prometheus.active_alerts: firing: RelayForgeUnauthorizedMerge
[PASS] prometheus.targets: 1 active targets healthy
[PASS] sink.signals: traces=2 logs=2
Summary: 4 passed, 0 failed
```

脚本用法（部署后/试点前可直接运行；`--api-base` 提供时同时验证 `/health/live|ready|dependencies`，`--allow-self-signed` 仅限本地自签环境）：

```bash
node scripts/observability-smoke.mjs \
  --api-base https://pilot.example.com/api/v1 \
  --collector-metrics-url http://127.0.0.1:8889/metrics \
  --prometheus-url http://127.0.0.1:9090 \
  --sink-stats-url http://127.0.0.1:4319/stats \
  --out observability-smoke.json
```

退出码 0 = 无 FAIL；1 = 存在 FAIL；2 = 参数错误。

---

## 5. 高基数标签与敏感信息审计

审计对象：`observability/metrics.ts` 与 `observability.service.ts` 的全部指标标签、span 属性、日志字段。

### 5.1 Metrics 标签（必须低基数）

| 指标/标签键 | 取值来源（域） | 基数评估 |
|---|---|---|
| `http.request.method` | HTTP 方法 | 固定 5–7 值 |
| `http.route` | 路由模板（`routeOf(req)`，未匹配为 `unmatched`），非原始 URL | 路由数量级（~139） |
| `http.response.status_code` | 状态码 | ≤ ~60 |
| `event_type` | Outbox 事件类型枚举 | 固定枚举 |
| `outcome` | 固定枚举（`success`/`failure`/`processed`/`failed`/`dead_letter`/`available`/`rejected` 等） | 固定小集合 |
| `status` | 领域状态枚举（验证状态、缺陷状态等） | 固定小集合 |
| `status_class` | `2xx`/`4xx`/`5xx`/`network` | 4 值 |
| `operation` | GitHub 固定操作名（`pull_request.get`、`commit_status.create`、`rate_limit.get` 等） | 固定个位数 |
| `permission` / `reason` | 权限目录与拒绝原因枚举 | 固定集合 |
| OTel `service_name` / `job`、`service.version`、`deployment.environment.name` | 资源属性 | 每进程 1 值 |

**结论：没有任何 metrics 标签包含 organization/project/user/agent/artifact/message/defect 等 UUID、邮箱、文件名或 URL 路径参数。** 代码审查确认所有 `.add()`/`.record()` 调用点仅使用上述键（`observability.service.ts` 的 gauge 回调不带标签；`recordHttpRequest` 的 route 来自路由模板）。日志与审计中的 `traceId`/`requestId` 不进入 metrics 标签。

### 5.2 Span 属性与日志字段

- Span 属性允许携带业务标识（`relayforge.project_id`、`relayforge.work_item_id`、`relayforge.execution_id`、`relayforge.decision_id`、`relayforge.verification_run_id`、`relayforge.snapshot_hash` 等）——这是 OpenTelemetry 语义允许的 trace 维度，且不导出为 metrics 标签；未发现邮箱、密码、token、请求体、Prompt/代码片段被写入 span 属性。
- 日志 JSON 行包含 `service`、`level`、`context`、`message`、`timestamp`、`traceId`/`requestId`（有上下文时）、`stack`（error）、`params`（日志调用参数，包含领域 ID 与少量业务字段）；不写入密码/令牌。`http-exception.filter.ts` 仅将 5xx 异常记入 span。
- 生产建议（沿用 `rf-014-opentelemetry.md`）：给 OTLP 后端设置保留期与访问控制；日志中如需外发需按数据分级脱敏（属部署策略，不在指标链路）。

### 5.3 其余可观测性复核

- **采集器资源上限**：`memory_limiter`（`limit_mib: 512`、`check_interval: 1s`）+ `batch`（5s / 512 条）；Prometheus exporter 与 OTLP receiver 默认监听 `0.0.0.0`（compose 内网）；生产建议按部署网络限制可达性（已在 `docker-compose.observability.yml` 将 `8889`/`9090` 绑定 `127.0.0.1`）。
- **采样**：沿用标准 `OTEL_TRACES_SAMPLER`（默认 `parentbased_always_on`），生产建议改为比率/尾部采样；当前未改动默认值。
- **日志导出开关**：`OTEL_LOGS_ENABLED=false|0` 可关闭日志导出（默认开）；`OTEL_ENABLED` 未设置时 SDK 不启动，测试与本地默认无副作用。

---

## 6. 变更文件与验证命令

| 文件 | 变更 |
|---|---|
| `deploy/observability/otel-collector.yaml` | 新增 `logs` pipeline；`otlphttp/traces` → `otlphttp`（traces+logs 共用后端端点）；metrics 保持仅 Prometheus exporter |
| `deploy/observability/prometheus-alerts.test.yaml` | 新增 `promtool` 规则单测（单次/持续/恢复/预注册负对照） |
| `applications/relayforge-engineering/backend/src/observability/metrics.ts` | 新增 `ALERT_COUNTER_PRIMES` 与 `primeAlertCounters`（15 系列零值预注册） |
| `tests/unit/metrics-alert-priming.test.ts` | 新增 3 条单测 |
| `tests/unit/otel-collector-config.test.ts` | 新增 3 条配置单测 |
| `scripts/observability-smoke.mjs` | 新增黑盒冒烟脚本 |
| `docs/development/observability-closure-report.md` | 本报告 |
| `docs/development/rf-014-opentelemetry.md` | 更新支持矩阵、logs 管线、预注册与残余项 |

验证命令（2027-01-02 沙箱实测）：

```bash
npx vitest run tests/unit/metrics-alert-priming.test.ts tests/unit/otel-collector-config.test.ts
# 6 passed

docker run --rm --entrypoint promtool -v "$PWD/deploy/observability":/rules \
  prom/prometheus:v2.55.1 test rules /rules/prometheus-alerts.test.yaml
# SUCCESS

docker run --rm -e TRACE_BACKEND_ENDPOINT=https://otlp.example/api/otlp \
  -e TRACE_BACKEND_AUTH_HEADER='Bearer test' \
  -v "$PWD/deploy/observability/otel-collector.yaml:/etc/otelcol-contrib/config.yaml:ro" \
  --entrypoint /otelcol-contrib otel/opentelemetry-collector-contrib:0.115.1 \
  validate --config=/etc/otelcol-contrib/config.yaml
# rc=0

node scripts/observability-smoke.mjs \
  --collector-metrics-url http://127.0.0.1:8889/metrics \
  --prometheus-url http://127.0.0.1:19090 \
  --sink-stats-url http://127.0.0.1:4319/stats
# 4 passed, 0 failed
```

## 7. 残余与边界

| 项 | 状态 / 说明 |
|---|---|
| OTLP metrics 转发到 OTLP 后端 | **不支持（架构决定）**；metrics 仅走 Prometheus 抓取与告警；如未来接入只支持 OTLP metrics 的托管后端，需新增独立 exporter 与矩阵条目（§1.1） |
| 真实 Tempo/Loki/厂商后端联调 | 未在生产环境实测（本次以本地 OTLP sink 验证转发与协议路径） |
| 告警通知路由（Alertmanager） | 规则与 `health=ok`、firing/resolved 语义已实测；通知接收人与路由属部署配置，需在真实试点前配置并演练 |
| 自动 instrumentation | 保持手工埋点，不引入 `auto-instrumentations-node`；DB/undici 客户端 span 为可选项 |
| 日志脱敏策略 | 指标链路无敏感标签；日志经 OTLP 外发前需按组织数据分级配置脱敏与保留期（部署侧策略） |
| 真实 Pilot 的 OTLP sink stats | Pilot-D 报告中的 `metrics=0`/`logs=0` 记录为历史事实；本次已修复 logs 管线并明确 metrics 路径；重新运行试点时应出现 `logs>0`、`metrics=0`（预期） |
