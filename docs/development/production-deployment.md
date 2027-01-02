# RelayForge 生产部署与运维手册（Phase 4）

> **适用版本**：主分支 `main`（Phase 4 生产就绪包，RF-015 / RF-016 / RF-017）
> **交付物**：根 `Dockerfile`、`.dockerignore`、`docker-compose.prod.yml`、`deploy/`（nginx / secrets / s3 / backup / observability）
> **配套文档**：`deploy/README.md`（包结构说明）、`deploy/secrets/README.md`（密文清单）、`deploy/backup/README.md`（备份恢复）、`docs/development/ops-runbook.md`（运维闭环：DLQ 重放 / 定时备份 / Collector / KPI 巡检）、`docs/development/phase4-production-readiness.md`（实施与验证记录）、`docs/development/p1-5-production-compose-drill.md`（P1-5 真实生产 Compose 部署演练记录）

---

## 1. 部署前检查清单

| 项 | 要求 | 验证方式 |
|---|---|---|
| 主机 | Linux x86_64/arm64，Docker Engine ≥ 24 + Compose v2，开放 80/443 | `docker compose version` |
| 域名与证书 | 解析到部署主机；`deploy/certs/fullchain.pem` 与 `privkey.pem` 就位 | `openssl x509 -in deploy/certs/fullchain.pem -noout -dates` |
| PostgreSQL | 容器内 `postgres:16-alpine`（compose 自带，数据卷 `relayforge_pgdata`） | `docker compose ps` 中 healthy |
| S3 兼容存储 | 已启用 **Bucket Versioning**；桶策略最小权限（Get/Put/Delete/List/GetBucketVersioning/GetBucketLocation）；已应用 `deploy/s3/lifecycle-policy.json` | 部署后 `GET /api/v1/health/dependencies` 显示 `objectStorage.versioning = "Enabled"` |
| 密文文件 | 按 `deploy/secrets/README.md` 写入 `deploy/secrets/*`（gitignored；**`chown 1000:1000` + `chmod 440`**——容器以非 root `node`（uid 1000）运行，Compose `file:` secrets 按宿主属主/权限绑定，`root:root 0600` 会在容器内 `EACCES` 阻止启动） | 文件存在且非空；`ls -ln deploy/secrets` 显示 `1000 1000`；数据库 URL 中的密码与 `postgres_password` 一致 |
| 环境变量 | 主机 `.env` 或编排平台提供 `S3_ENDPOINT`、`S3_BUCKET`、`CONSOLE_BASE_URL`、`GITHUB_ALLOWED_REPOSITORIES` 等（见 `docker-compose.prod.yml`） | `docker compose config` 无未解析变量 |
| 出站网络 | API/Worker 可访问 GitHub API（若启用 GitHub 集成）与 OTLP 端点（若启用 OTel） | `/health/dependencies` 的 `github.status = "ok"` |

> 镜像不包含任何密文：`Dockerfile` 只构建代码与依赖，配置全部在运行时注入。

---

## 2. 首次部署

```bash
# 1) 准备密文（不要提交到 git）
mkdir -p deploy/secrets deploy/certs
# 按 deploy/secrets/README.md 逐个写入：
#   postgres_password, database_url, auth_jwt_secret,
#   s3_access_key, s3_secret_key, github_token, github_webhook_secret
chown 1000:1000 deploy/secrets/*
chmod 440 deploy/secrets/*   # 只读 440：容器内以 uid/gid 1000 读取

# 2) 放置 TLS 证书
#   deploy/certs/fullchain.pem, deploy/certs/privkey.pem

# 3) 设置非密文变量（示例写入 .env）
cat > .env <<'EOF'
S3_ENDPOINT=https://s3.example.com
S3_REGION=us-east-1
S3_BUCKET=relayforge-artifacts
S3_FORCE_PATH_STYLE=true
CONSOLE_BASE_URL=https://relayforge.example.com
GITHUB_ALLOWED_REPOSITORIES=my-org/my-repo
DEPLOYMENT_ENVIRONMENT=production
# 可选：OTEL_ENABLED=true
# OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
EOF

# 4) 构建并启动（migrate 一次性任务先运行，API/Worker 依赖其成功）
docker compose -f docker-compose.prod.yml up -d --build

# 5) 查看状态与日志
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f migrate api worker nginx
```

启动顺序由 Compose 保证：`postgres`（healthy）→ `migrate`（`node scripts/migrate-all.mjs`，分目录边界校验 + 全局时间序调用原生 `prisma migrate deploy`，退出码 0）→ `api` / `worker`（`worker` 不监听端口，Compose 已 `healthcheck: disable`，镜像继承的 3000 端口探测不适用于它；Worker 健康通过 API 的 `/api/v1/health/worker` 观测）→ `nginx` 在 `api` healthy 后启动。

### 2.1 初始化首个管理员

```bash
docker compose -f docker-compose.prod.yml run --rm api \
  node dist/cli/bootstrap.js \
  --email admin@example.com --password '<强密码>' \
  --org-name 'My Org' --org-slug my-org
```

引导脚本是幂等的：组织已存在时退出 0 且不覆盖。之后通过控制台（`https://<域名>/`）或 API 创建项目、成员与 Agent。

### 2.2 部署后验证

```bash
# 活体（进程存活，不做依赖检查）
curl -fsS https://relayforge.example.com/api/v1/health/live
# 就绪（数据库 + 迁移状态；200 才可接入流量）
curl -fsS https://relayforge.example.com/api/v1/health/ready
# 依赖诊断（database / objectStorage / github 分开报告）
curl -fsS https://relayforge.example.com/api/v1/health/dependencies
# Worker 队列健康（积压、DLQ、inbox 年龄、租约）
curl -fsS https://relayforge.example.com/api/v1/health/worker
```

预期：

| 探针 | 正常返回 | 失败语义 |
|---|---|---|
| `/health/live` | 200，`status=ok`，含 `uptimeSeconds` | 进程死亡时无响应（容器重启） |
| `/health/ready` | 200，`database.status=ok` 且 `migrations.status=ok` | 503（DB 不可达或有未完成/失败的迁移），负载均衡摘除 |
| `/health/dependencies` | 200，`status=ok`；单项错误时 `status=degraded`（200） | 仅用于诊断与非关键依赖告警；`objectStorage.versioning` 必须为 `Enabled` |
| `/health/worker` | 200，`status=ok` 或 `degraded`（超过阈值）；DB 不可达时 503 | `degraded` 不摘流量，但应触发告警（见 §5） |

四个探针均为公开只读端点（已纳入 OpenAPI 与授权清单：9 个公开路由之一），不返回任何密文或业务载荷。

---

## 3. 配置参考（环境变量）

### 3.1 核心

| 变量 | 默认 | 说明 |
|---|---|---|
| `NODE_ENV` | `production`（compose 设置） | 运行模式 |
| `DEPLOYMENT_ENVIRONMENT` | `production` | OTel `deployment.environment.name` |
| `PORT` | `3000` | API 监听端口（容器内） |
| `FRONTEND_DIST_DIR` | `/app/frontend-dist` | 控制台静态资源目录 |
| `TRUST_PROXY` | compose 设为 `1` | 仅信任 nginx 一跳的 `X-Forwarded-For`（限流按真实 IP 计） |
| `AUTH_ACCESS_TOKEN_TTL_SECONDS` | `900` | Access Token 有效期 |
| `AUTH_REFRESH_TOKEN_TTL_SECONDS` | `2592000` | Refresh Token 有效期 |
| `AUTH_LOGIN_MAX_FAILURES` / `AUTH_LOGIN_LOCK_SECONDS` | `5` / `900` | 登录失败限流（数据库后端，跨实例生效） |

### 3.2 对象存储与工件生命周期

| 变量 | 默认 | 说明 |
|---|---|---|
| `ARTIFACT_STORAGE_DRIVER` | `s3`（生产） | `s3` 或 `memory`（仅测试/演示） |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_FORCE_PATH_STYLE` | — | 生产必须预创建桶并启用版本控制；`S3_AUTO_CREATE_BUCKET=false` |
| `ARTIFACT_PENDING_UPLOAD_TTL_SECONDS` | `86400` | `PENDING_UPLOAD` 超过该 TTL 由 Worker 清扫：元数据置 `DELETED` + best-effort 删除 staging 对象 + 审计 `artifact.upload_expired` |
| `HEALTH_CHECK_TIMEOUT_MS` | `2000` | `/health/ready` 与 `/health/dependencies` 单项探测超时 |
| `WORKER_HEALTH_MAX_BACKLOG` | `100` | `/health/worker` 判定 `degraded` 的 outbox 积压阈值 |
| `WORKER_HEALTH_MAX_INBOX_AGE_SECONDS` | `300` | `/health/worker` 判定 `degraded` 的最老 inbox 年龄阈值 |
| `WORKER_LEASE_SECONDS` | `15` | outbox/delivery 租约有效期（整数 5–300，越界或非法值回落 15）；决定 Worker 被 SIGKILL 后遗留 `PROCESSING` 行的最坏恢复延迟 |

> **浏览器直传约束（2027-01-02 NAS 隔离部署演练发现）**：`S3_ENDPOINT` 必须同时满足：
>
> 1. **使用 HTTPS**——HTTPS 控制台向 `http://` 预签名 URL 发起 PUT 会被浏览器以 Mixed Content 拦截（`ARTIFACT_UPLOAD_FAILED`）；仅服务端可达不够。
> 2. **浏览器/最终用户可达**——不能配置为容器内部主机名（如 `http://minio:9000`），预签名 URL 会原样返回该地址。
> 3. **桶 CORS 允许控制台 origin**（例如 MinIO 设置 `MINIO_API_CORS_ALLOW_ORIGIN=https://<console-host>`）。
> 4. 若对象存储使用自签证书，api/worker 需挂载 CA 证书并设置 `NODE_EXTRA_CA_CERTS`；禁止在生产以 `NODE_TLS_REJECT_UNAUTHORIZED=0` 绕过校验。

### 3.3 密文注入（`<NAME>_FILE` 约定）

Compose 将 Docker secrets 挂载为 `/run/secrets/<name>` 并把路径写入 `<NAME>_FILE`。后端启动时按**允许名单**解析（显式环境变量优先；不可读文件启动失败；空文件视为未配置；密文值永不写日志）：

`DATABASE_URL`、`AUTH_JWT_SECRET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`、`GITHUB_TOKEN`、`GITHUB_WEBHOOK_SECRET`、`VERIFICATION_TRUSTED_RUNNERS`、`POSTGRES_PASSWORD`

非允许名单的 `*_FILE` 变量不会被读取（避免把 IDE/运行时变量误当密文路径）。

### 3.4 可观测性

| 变量 | 默认 | 说明 |
|---|---|---|
| `OTEL_ENABLED` | `false` | 启动 OTel SDK（traces / metrics / logs） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP/HTTP 端点 |
| `OTEL_LOGS_ENABLED` | `true`（启用 OTel 时） | 结构化 JSON 日志同时经 OTLP `/v1/logs` 导出；设 `false` 仅保留 stdout JSON |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000` | 指标导出周期（ms） |
| `OTEL_METRICS_PROMETHEUS_PORT` | 未设置 | 设置后额外暴露 Prometheus `/metrics` 抓取端口 |
| `OTEL_SERVICE_NAME` | 后端/Worker 默认名 | 覆盖 `service.name` |

日志统一为单行 JSON（`timestamp`、`level`、`service`、`context`、`message`，以及存在时的 `traceId` / `params` / `stack`），可直接被 Docker/ Loki / ELK 采集。审计事件在 `metadata.traceId` 中携带关联 ID。

### 3.5 验证策略与可信 Runner

| 变量 | 默认 | 说明 |
|---|---|---|
| `VERIFICATION_REQUIRE_ATTESTATION` | **`true`**（生产 compose） | 强制 PASSED/FAILED 结果携带已验证的可信 Runner 证明；无证明或签名无效一律 400 |
| `VERIFICATION_TRUSTED_RUNNERS` | 空（fail-closed） | `{"<issuer>":"<base64 DER SPKI Ed25519 公钥>"}`；未配置任何公钥时不信任任何签发者 |
| `VERIFICATION_MAX_SKIPPED_RATIO` | `0` | PASSED 报告允许的最大 skipped 比例 |

使用 `scripts/trusted-runner.mjs` 生成密钥、执行测试、生成 Schema 1.1 报告、签名并提交，完整步骤见 `docs/development/trusted-runner.md`。要点：

- 私钥只保存在 Runner 主机/CI secret（`runner-private.pem`，0600）；API 只配置公钥。
- 生产升级前必须完成 `keygen` 并把 `VERIFICATION_TRUSTED_RUNNERS` 写入环境，否则独立验证会被拒绝（这是预期的 fail-closed 行为）。
- 证明绑定 `verificationRunId`、`headSha`、`reportSha256`、`repository`，默认 24h 内有效。

---

## 4. 备份与恢复

完整操作见 `deploy/backup/README.md`。要点：

1. **两个有状态资产都要备份**：PostgreSQL（唯一事实源）与 S3 桶（不可变工件字节 + 版本）。
2. **PostgreSQL**：
   ```bash
   DATABASE_URL=postgresql://relayforge:PASS@db:5432/relayforge BACKUP_DIR=/var/backups/relayforge \
     ./deploy/backup/backup-postgres.sh
   ```
   产出 custom-format dump + `.sha256`，脚本会用 `pg_restore --list` 验证可读后再做保留策略（默认 14 天 / 30 份）。
3. **恢复**：
   ```bash
   ./deploy/backup/restore-postgres.sh <dump> postgresql://relayforge:PASS@new-db:5432/relayforge_restore
   DATABASE_URL=postgresql://relayforge:PASS@new-db:5432/relayforge_restore \
     node scripts/migrate-all.mjs
   ```
   `restore-postgres.sh` 先校验 `.sha256`，再以 `--clean --if-exists --single-transaction` 恢复。校验侧车缺失默认**拒绝恢复**（fail-closed）；仅当明确处理无侧车的历史备份时才加 `--allow-missing-checksum`。
4. **S3**：启用版本控制 + 跨桶/跨区域复制；在应用生命周期策略前先备份；恢复后抽查 AVAILABLE 工件对象存在且 SHA-256 匹配。注意 `deploy/s3/lifecycle-policy.json` 只保留最近 3 个非当前版本、90 天后回收非当前版本——当前对象不可变不受影响，但**超期历史版本不可再取**；若合规要求长期留存历史版本，需调整规则并单独归档。
5. **演练**：`node scripts/backup-restore-drill.mjs` 自动完成「备份 → 恢复到新库 → 对比每表行数 → 启动构建后的 API → 业务读写 + 工件（真实 S3）下载校验 → 清理」。建议每月至少执行一次并归档输出（见 `phase4-production-readiness.md` §3 的实测记录）。
6. **定时备份 + 异地归档**：安装 `deploy/backup/relayforge-backup.cron` 到 `/etc/cron.d/relayforge-backup`，在 `/etc/relayforge/backup.env` 配置 `DATABASE_URL`、`BACKUP_DIR`、`OFFSITE_DEST`（`s3://bucket/prefix` / `user@host:/path` / 本地路径）等。`backup-scheduled.sh` 以非阻塞 `flock` 防重入，先 `backup-postgres.sh` 再 `offsite-archive.sh`（上传后回读校验 SHA-256，`OFFSITE_VERIFY=1` 默认开启；失败非 0 退出），详见 `deploy/backup/README.md` §4 与 `ops-runbook.md` §3。

---

## 5. 监控与告警

1. 部署 OTel Collector（`deploy/observability/otel-collector.yaml`），API/Worker 设置 `OTEL_ENABLED=true`、`OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318`。
   生产栈可直接叠加 `deploy/observability/docker-compose.observability.yml`（`otel-collector` + `prometheus`，需 `TRACE_BACKEND_ENDPOINT`，可选 `TRACE_BACKEND_AUTH_HEADER`），验证步骤与排障见 `deploy/observability/README.md`。
2. 加载 `deploy/observability/prometheus-alerts.yml`（10 条规则）：outbox 积压、PROCESSING 卡住、DLQ 增长、未授权合并、inbox 年龄、Agent 心跳过期、Artifact finalize 失败、Verification 失败、越权拒绝尖峰、GitHub 限流。
3. 健康探针接入编排：
   - Kubernetes：`livenessProbe=/api/v1/health/live`，`readinessProbe=/api/v1/health/ready`（失败摘流量），`/health/worker` 仅告警。
   - Compose：已内置 API healthcheck（`node -e fetch(.../health/ready)`），避免依赖镜像内的 curl；`worker` 服务显式 `healthcheck: disable`（镜像级 `HEALTHCHECK` 探测的是 API 的 3000 端口，Worker 不监听 HTTP），其健康由 `/api/v1/health/worker` 与告警覆盖。
4. 日志中 `traceId` 与 OTel span、审计 `metadata.traceId` 可双向定位（请求 → outbox → worker → GitHub）。

---

## 6. 升级与回滚

### 6.1 零停机升级（单实例建议短暂维护窗口）

```bash
git pull            # 或更新镜像 tag
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d migrate   # 先迁移，检查退出码 0
docker compose -f docker-compose.prod.yml up -d api worker nginx
docker compose -f docker-compose.prod.yml ps
```

- 迁移策略见 `docs/development/migration-policy.md`：仅向前修复（forward-fix），不写破坏性 down 迁移；新增迁移必须可重复部署（`migrate deploy` 幂等）。
- 升级前先做一次 PostgreSQL 备份与 S3 快照/版本确认。
- 回滚应用镜像到上一版本时，数据库保持新 schema（向前兼容的新增列/索引）；若迁移含破坏性变更，必须走新迁移修复而不是回退 schema。

### 6.2 密文轮换

| 密文 | 步骤 |
|---|---|
| `auth_jwt_secret` | 更新文件 → `docker compose up -d api worker`；旧 token 立即失效（用户需重新登录） |
| `s3_access_key` / `s3_secret_key` | 先在存储端创建新密钥 → 更新文件 → 滚动重启 API/Worker → 撤销旧密钥 |
| `github_webhook_secret` | 在 GitHub 仓库 Webhook 设置中同步更新 → 更新文件 → 重启 API（期间投递会验签失败并记录 `github.webhook.invalid_signature`） |
| `github_token` | v0.1 为单租户 fine-grained PAT（见 ADR-0021）：GitHub 端新建最小权限 token（Contents/Pull requests/Commit statuses 按需，Metadata Read）→ 更新 `github_token` secret → 滚动重启 API → 撤销旧 token；建议 ≤ 90 天轮换，人员变动或疑似泄露立即轮换 |
| `database_url` / `postgres_password` | 先在 PostgreSQL 改密 → 更新 `database_url` 与 `postgres_password` → 重启 API/Worker；或使用连接池时按变更窗口处理 |

### 6.3 故障处置速查

| 症状 | 检查 | 处置 |
|---|---|---|
| `/health/ready` 503 | `/health/ready` 的 `checks.database` / `checks.migrations` detail | DB 恢复；若有未完成迁移，查看 `migrate` 容器日志并重跑 |
| `/health/worker` degraded | `worker.outbox.deadLetter`、`oldestOpenAgeSeconds`、`inbox.oldestPendingAgeSeconds` | 查看 worker 日志与审计 `outbox.event_dead_lettered` / `delivery.dead_lettered`；修复依赖后由人类 `PROJECT_ADMIN`（`ack.ops.manage`，Agent 调用 403 `HUMAN_REQUIRED`）通过 `GET /api/v1/projects/{projectId}/ops/dead-letters` 查看、`POST .../ops/dead-letters/replay` 重放（`Idempotency-Key` 幂等、逐条 `ops.dlq.replayed` 审计，跨项目/非死信进入 `skipped`） |
| 工件 finalize 失败 | `/health/dependencies` 的 `objectStorage`；Worker 指标 `relayforge_artifact_finalize_total{outcome="failed"}` | 恢复 S3 连通/版本控制；`PENDING_UPLOAD` 工件可用 `POST .../artifacts/{id}/upload-url` 重新获取上传票据（仅上传者或管理员） |
| GitHub status 未发布 | `github.status`；审计 `relayforge.engineering.merge.authorization_synced` | 检查 token 权限（repo:status / pull_requests:write）与 `GITHUB_ALLOWED_REPOSITORIES` |
| 迁移任务失败 | `docker compose logs migrate` | 不要启动 API/Worker；按 `migration-policy.md` 修复后重新 `up -d migrate` |
| 公网 Webhook 不通 | GitHub 仓库 Webhook 的 Recent Deliveries | 确认 nginx 转发 `/api/v1/integrations/github/webhook`、证书有效、`GITHUB_WEBHOOK_SECRET` 一致（验签失败会拒绝） |

---

## 7. 安全基线

- 容器以非 root `node` 用户运行；运行时镜像只含生产依赖与 Prisma CLI；无编译工具链。
- nginx：TLS 1.2/1.3、HSTS、`X-Content-Type-Options`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`、请求体上限 4 MiB（工件字节走 S3 预签名直传，不经 API）。
- 应用：`TRUST_PROXY=1` 仅信任 nginx；登录/Agent 认证/公告均有限流；所有受保护路由强制认证与授权（139 路由 = 9 公开 + 130 受保护，含 119 跨租户防护）；Webhook 强制 HMAC 校验与 delivery 去重；分支保护要求 `relayforge/merge-authorization`。
- 审计：所有敏感操作落 `audit_events`，含 `traceId`、actor、outcome；密文不进入审计/日志/错误响应（由 `tests/security/phase4-security.security.test.ts` 覆盖）。
- 独立审查：RF-017 审查包见 `docs/development/rf-017-review-pack.md`。
- GitHub 集成：v0.1 采用单租户 fine-grained PAT + 仓库白名单 + `<NAME>_FILE` 注入，支持范围与轮换见 `docs/decisions/ADR-0021-github-integration-authentication.md`。
- 验证可信：生产默认 `VERIFICATION_REQUIRE_ATTESTATION=true`，独立验证必须由已配置公钥的可信 Runner 签名（`docs/development/trusted-runner.md`）。
