# RelayForge 运维 Runbook（P1-4 运维闭环）

> **适用版本**：`main`（P1-4 运维闭环：DLQ 列表/重放 API、定时备份 + 异地归档、真实 Collector/Prometheus overlay、KPI 巡检）
> **配套文档**：`docs/development/production-deployment.md`（部署与配置）、`deploy/backup/README.md`（备份脚本细节）、`deploy/observability/README.md`（Collector overlay）、`docs/development/kpi-metrics.md`（KPI 口径）

本手册回答四件事：**出问题看哪里、怎么处置、怎么验证恢复、怎么留下证据**。所有命令均假定已按 `production-deployment.md` 完成部署并设置 `BASE=https://<域名>`。

---

## 1. 告警 → 诊断 → 处置对照

| 告警 / 症状 | 第一现场 | 诊断命令 | 处置 |
|---|---|---|---|
| Outbox 积压 / `PROCESSING` 卡住 | `GET /api/v1/health/worker` | `curl -fsS $BASE/api/v1/health/worker` | 检查 worker 容器与日志；确认 DB 可达；卡住超过租约会由 worker 回收；必要时重启 worker |
| Outbox / Delivery 进入 DLQ | 同上 `deadLetter` 计数；审计 `outbox.event_dead_lettered` / `delivery.dead_lettered` | `GET /api/v1/projects/{projectId}/ops/dead-letters` | 修复根因（S3、外部依赖、数据）后按 §2 重放 |
| Inbox 最老待处理年龄超阈值 | `/health/worker` 的 `inbox` 字段 | 同上 | 检查接收 Agent 是否在线/心跳；Agent 侧恢复后重新拉取 |
| 越权拒绝尖峰（`authz.denied`） | KPI 报告 `cross_project_unauthorized_events`；审计 `authz.denied` | `pnpm kpi:report -- --fail-on-violations`（§5） | 确认是否为攻击/配置错误；按 `reason` 码区分 `ORGANIZATION_MEMBERSHIP_MISSING` / `RESOURCE_OUT_OF_SCOPE` 等 |
| 未授权合并 | 审计 `patch.merged_unauthorized` | 控制台审批页 / 审计页按 `action` 过滤 | 立即核查分支保护是否仍要求 `relayforge/merge-authorization`；撤销异常凭证 |
| 备份失败 | cron 日志 `/var/log/relayforge-backup.log` | `tail -100 /var/log/relayforge-backup.log` | 检查 `DATABASE_URL`、`OFFSITE_DEST`、磁盘与远端凭据；`flock` 冲突只会跳过不会失败（见 §3） |
| 无 `relayforge_*` 指标 | Collector 日志 `docker compose logs otel-collector` | `curl -fsS http://127.0.0.1:8889/metrics \| head` | 按 `deploy/observability/README.md` §4 排查（§4） |
| 就绪探针 503 | `GET /api/v1/health/ready` | 查看 `checks.database` / `checks.migrations` | 恢复 DB 或修复失败迁移后重跑 `migrate` |

---

## 2. 死信队列（DLQ）检查与重放

死信（`status = DEAD_LETTER`）是**终态**：worker 不会自动再试，必须由人类运维显式重放。权限 `ack.ops.manage` 仅授予 `PROJECT_ADMIN` 且属于 `HUMAN_ONLY_PERMISSIONS`——Agent 调用返回 403 `HUMAN_REQUIRED` 并写 `authz.denied` 审计。

### 2.1 查看死信

```bash
# 登录获取 access token（人类 PROJECT_ADMIN）
TOKEN=$(curl -fsS -X POST $BASE/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"<password>"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).accessToken')

# 列出某项目死信（limit 默认 50，范围 1..200）
curl -fsS "$BASE/api/v1/projects/$PROJECT_ID/ops/dead-letters?limit=50" \
  -H "authorization: Bearer $TOKEN"
```

响应包含 `counts.outboxEvents` / `counts.deliveries`（全量计数，不受 `limit` 影响）与两队列明细：

- `outboxEvents[]`：`id`、`eventType`、`aggregateType`、`aggregateId`、`attempts`、`maxAttempts`、`lastError`、`availableAt`、`createdAt`、`updatedAt`
- `deliveries[]`：`id`、`messageId`、`recipientPrincipalId`、`attemptCount`、`maxAttempts`、`lastError`、`availableAt`、`deadLetteredAt` 等

### 2.2 重放

```bash
curl -fsS -X POST "$BASE/api/v1/projects/$PROJECT_ID/ops/dead-letters/replay" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H "idempotency-key: $(uuidgen)" \
  -d '{"outboxEventIds":["<uuid>"],"deliveryIds":["<uuid>"]}'
```

规则与语义：

- 请求体至少包含 `outboxEventIds` 或 `deliveryIds` 之一，每个数组最多 100 个 UUID；否则 400 `VALIDATION_ERROR`。
- **必须修复根因后再重放**（例如 S3 连通性、远端限流、数据约束），否则会再次进入死信并消耗尝试次数。
- 重放成功：Outbox 事件重置为 `PENDING`（`attempts=0`、`availableAt=now`、清空 `lockedBy`/`leaseToken`/`lastError`/`processedAt`）；Delivery 重置为 `PENDING`（`attemptCount=0`、`deadLetteredAt=null`、清空租约与错误）。下一次 worker 轮询即重新调度。
- 围栏：更新条件带 `status = 'DEAD_LETTER'`，并发两次重放只有一次真正重置，另一次进入 `skipped`。
- `skipped[]` 原因：`NOT_FOUND`（ID 不存在或属于其他项目——跨项目 IDOR-safe，不泄漏存在性）、`NOT_DEAD_LETTER`（当前不是死信，例如已被其他请求重放）。`skipped` 不计入重放数，也不写审计。
- 幂等：带 `Idempotency-Key` 时同键重放返回首次响应，不重复重置；同键不同请求体返回 409 `CONFLICT`。建议每次处置生成新 key，重试时复用同一个 key。
- 审计：每条真正重放的记录写一条 `ops.dlq.replayed`（`resourceType` 为 `outbox_event` 或 `delivery`，metadata 含 `kind`、重放前 `previousAttempts`/`previousLastError`）。响应的 `replayedOutboxEvents` / `replayedDeliveries` 为实际重置条数。

### 2.3 验证恢复

```bash
# 等待一个 worker 轮询周期后复查队列健康与死信计数
curl -fsS $BASE/api/v1/health/worker
curl -fsS "$BASE/api/v1/projects/$PROJECT_ID/ops/dead-letters" -H "authorization: Bearer $TOKEN"
# 审计留痕
curl -fsS "$BASE/api/v1/audit-events?projectId=$PROJECT_ID&resourceType=outbox_event" \
  -H "authorization: Bearer $TOKEN"
```

---

## 3. 定时备份与异地归档

脚本：`deploy/backup/backup-scheduled.sh`（封装备份 + 异地归档，cron 安全）、`deploy/backup/offsite-archive.sh`（异地归档与校验）。安装方式见 `deploy/backup/relayforge-backup.cron`：

```bash
sudo cp deploy/backup/relayforge-backup.cron /etc/cron.d/relayforge-backup
sudo install -m 600 /dev/null /etc/relayforge/backup.env
sudo nano /etc/relayforge/backup.env
sudo systemctl reload cron
```

`/etc/relayforge/backup.env`（`BACKUP_ENV_FILE` 可覆盖路径，脚本会 `set -a; source; set +a` 导出给子脚本）：

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | 是 | 传给 `backup-postgres.sh` |
| `BACKUP_DIR` | 否 | 本地 dump 目录（默认 `./backups`，生产建议 `/var/backups/relayforge`） |
| `BACKUP_RETENTION_DAYS` / `BACKUP_RETENTION_COUNT` | 否 | 默认 14 天 / 30 份 |
| `OFFSITE_DEST` | 是 | `s3://bucket/prefix`（`aws s3 cp`）、`user@host:/path`（rsync over SSH）、`/absolute/path` 或 `file:///path`（本地/挂载盘） |
| `OFFSITE_VERIFY` | 否 | 默认 `1`，上传后回读校验 SHA-256；`0` 跳过（不建议） |
| `OFFSITE_S3_SSE` | 否 | S3 服务端加密，默认 `AES256`；显式设为空值可关闭 |
| `OFFSITE_S3_STORAGE_CLASS` | 否 | 可选存储类（如 `STANDARD_IA`） |
| `BACKUP_LOCK_FILE` | 否 | 默认 `/var/lock/relayforge-backup.lock` |
| `BACKUP_POST_HOOK` | 否 | 成功后执行的命令（如推送通知） |

行为与失败语义：

- `flock -n` 非阻塞锁：上一次未结束时本次输出 `another backup is already running ... skipping` 并 exit 0（cron 不会误报）。
- 任一步失败（dump 失败、侧车缺失/不匹配、上传失败、远端校验不一致）脚本**非 0 退出**，由 cron 日志/监控告警；不会产生“看似成功”的备份。
- 输出行：`backup=<dump> sha256=<hex> bytes=<n> retained=<n>`、`offsite=<dest> sha256=<hex> bytes=<n> verified=1`、`backup complete: ...`。
- 恢复演练：`node scripts/backup-restore-drill.mjs`（见 `deploy/backup/README.md` §3），建议每月至少一次并归档输出。

---

## 4. 可观测性接入（Collector + Prometheus）

在标准生产栈上叠加 `deploy/observability/docker-compose.observability.yml`：

```bash
export TRACE_BACKEND_ENDPOINT=https://tempo.example/api/otlp
export TRACE_BACKEND_AUTH_HEADER="Bearer <token>"   # 无认证后端设为空值
export OTEL_ENABLED=true
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318

docker compose -f docker-compose.prod.yml \
  -f deploy/observability/docker-compose.observability.yml up -d --build
```

核对清单：

1. `curl -fsS http://127.0.0.1:8889/metrics | grep '^relayforge_'` 出现业务指标（首个导出周期默认 60s，可临时设 `OTEL_METRIC_EXPORT_INTERVAL=10000`）。
2. `curl -fsS http://127.0.0.1:9090/api/v1/targets` 中 `relayforge-collector` 为 `UP`；`/api/v1/rules` 加载 10 条 `relayforge_*` 告警。
3. `docker compose -f docker-compose.prod.yml logs --tail=20 api | grep traceId` 与审计 `metadata.traceId` 对照定位。
4. 排障见 `deploy/observability/README.md` §4。

无 overlay 时：API/Worker 设 `OTEL_METRICS_PROMETHEUS_PORT=9464` 直接暴露 `/metrics`，或使用外部 Collector；健康探针与结构化 JSON 日志始终可用。

---

## 5. KPI 巡检

```bash
# 最近 30 天全组织（默认窗口）；指定项目或时间窗
KPI_DATABASE_URL=postgresql://... pnpm kpi:report -- \
  --project <projectId> --since 2026-12-01T00:00:00Z --until 2027-01-01T00:00:00Z \
  --fail-on-violations
```

- 脚本以 `BEGIN TRANSACTION READ ONLY` 运行 15 项只读 SQL（schema 1.1），不会写入数据库；输出 JSON（含每条指标实际 SQL）与 Markdown 到 `.demo/kpi/`。
- `--fail-on-violations`：`cross_project_unauthorized_events > 0` 时退出码 1（适合接入 cron/巡检告警）；其余指标仅报告不阻断。
- 分母为 0 的指标输出 `no_data`（`value: null`），不虚构数值；口径、局限与基线读数见 `docs/development/kpi-metrics.md`。
- 建议每周归档一份报告到 `docs/development/kpi-baseline/` 或在运维侧留存，作为发布前后对比依据。

---

## 6. 例行检查清单（建议）

| 频率 | 检查项 |
|---|---|
| 每日 | `/health/ready`、`/health/worker`；`/var/log/relayforge-backup.log` 最近一条 `backup complete`；异地目标存在当日 dump + `.sha256` |
| 每周 | KPI 报告归档；`/api/v1/projects/{id}/ops/dead-letters` 计数趋势；Prometheus 告警历史 |
| 每月 | `node scripts/backup-restore-drill.mjs` 恢复演练；`pnpm test:migration` 独立空库校验；密文轮换周期核对（`production-deployment.md` §6.2） |
