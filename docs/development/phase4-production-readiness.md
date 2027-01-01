# Phase 4 生产就绪实施记录（RF-015 / RF-016 / RF-017 + 部署打包）

> **日期**：2026-12-30
> **分支**：`feat/phase4-production-readiness` → `main`
> **前序**：`security-hardening-round2.md`、`rf-014-opentelemetry.md`
> **依据**：`RelayForge_顶级架构审视与实施路线图_v1.0.md`（Phase 4：生产就绪与独立验证）与 `docs/development/production-deployment.md`
> **目标**：完成 RF-015 真实 S3 + 公网 Webhook、RF-016 备份恢复与故障注入、RF-017 独立审查准备，并交付可自托管的生产部署包（镜像 / Compose / TLS / 密文 / 备份 / 监控）。

---

## 1. 完成状态

| 项 | 状态 | 交付 | 验证 |
|---|---|---|---|
| **RF-015a 真实 S3 语义** | ✅ | `scripts/s3-real-smoke.mjs`：对支持 Versioning 的 S3 兼容网关真实执行「预签名 staging PUT → Head/Digest → 服务端 CopyObject（带 versionId）→ 不可变对象防 staging 重放 → 预签名 GET（Content-Disposition）→ 清理」 | VersityGW v1.12.0：**PASSED**（见 §3.1）；dogfood 中 `fix.patch` / `test-report.json` / 证据日志全部真实 S3 对象且 `storage_version_id` 非空 |
| **RF-015b 真实 GitHub + 公网 Webhook** | ✅ | dogfood 流程（PR #2）覆盖：缺陷确认 → 补丁提案 → 独立验证 → 合并授权 → GitHub commit status → 合并 → 公网 Webhook → `MERGED` + 审计 | 见 §3.2：GitHub 投递 200、验签通过、delivery 去重、merge commit `d3283aa`、审计含 `mergeCommitSha` / `approvedDecisionId` / `deliveryId` / `traceId` |
| **RF-016a 备份恢复演练** | ✅ | `deploy/backup/backup-postgres.sh`（custom dump + SHA-256 + `pg_restore --list` 校验 + 天数/份数保留）、`restore-postgres.sh`（校验和 + 单事务恢复）、`scripts/backup-restore-drill.mjs`（自动建新库 → 对比逐表行数 → 启动构建后 API → 业务读写 + 真实 S3 工件下载 → 清理） | 对真实 dogfood 库执行 **DRILL PASSED**（见 §3.3）：44 表 / 12 迁移 / 264 行完全一致；恢复后 API 就绪、WorkItem 读写成功、S3 工件下载摘要匹配 |
| **RF-016b 故障注入** | ✅ | `tests/reliability/dependency-faults.reliability.test.ts`（S3 持续故障、GitHub PR 读取失败）、`database-disconnect.reliability.test.ts`（DB 拒绝连接与恢复、Worker 崩溃租约回收 exactly-once、Execution 租约过期与 fencing token 递增）、`process-recovery.reliability.test.ts`（SIGKILL 后状态一致与重启服务） | 7 条可靠性用例全过；`vitest.config.ts` 纳入 `tests/reliability/**`（`pnpm test:ci` 执行） |
| **RF-017 独立审查** | ✅ | `docs/development/rf-017-review-pack.md`：范围、威胁模型不变量、复现命令、15 条审查问题、签署页 | **已完成非实现方独立复核（2026-12-31，提交 `631c045`）**：15/15 通过，无 Critical/High，结论「通过」并附 5 条非阻断改进建议（见审查包 §5）；复核重跑 `test:ci` 66 文件 / 346 条 / 0 skipped，迁移门禁与全部静态门禁通过 |
| **健康探针** | ✅ | `health/types|service|controller|module`：`/health`（兼容保留）+ `/health/live`、`/health/ready`（DB + 迁移完成且无失败）、`/health/dependencies`（database/objectStorage/github 分开、失败降级不摘流量）、`/health/worker`（outbox/delivery/inbox/lease 计数、DLQ、最老积压、最后成功时间、阈值可配） | 单测 7 条、集成 2 条（含 503/降级/DLQ 场景）；OpenAPI 与授权清单纳入（公开只读） |
| **工件生命周期** | ✅ | `POST /projects/:projectId/artifacts/:artifactId/upload-url`（仅上传者/管理员，刷新 staging 预签名 URL，不产生正式对象写 URL）；Worker 清扫过期 `PENDING_UPLOAD`（`ARTIFACT_PENDING_UPLOAD_TTL_SECONDS`）：元数据 `DELETED` + best-effort 删除 staging 对象 + 审计 `artifact.upload_expired`；迁移 `20261230120000_phase4_health_indexes`（inbox/artifacts 状态索引） | 集成测试 2 条（票据刷新权限边界、过期清扫与审计）+ 单测 1 条（TTL 解析与钳制） |
| **受控密文注入** | ✅ | `env.ts` 的 `loadFileSecrets`：允许名单变量 `<NAME>_FILE` → `<NAME>`（显式环境变量优先、不可读文件快速失败、空文件跳过、值不落日志）；allowlist：`DATABASE_URL`、`AUTH_JWT_SECRET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`、`GITHUB_TOKEN`、`GITHUB_WEBHOOK_SECRET`、`VERIFICATION_TRUSTED_RUNNERS`、`POSTGRES_PASSWORD` | 单测 3 条（正常/优先级/空文件/不可读/非 allowlist 忽略） |
| **结构化日志 + OTel Logs** | ✅ | `observability/logger.ts`：Nest `ConsoleLoggerService` 替换为单行 JSON（`timestamp/level/service/context/message` + `traceId`/`params`/`stack` 安全序列化），并按 `OTEL_LOGS_ENABLED` 经 OTel Logs SDK 导出 `/v1/logs` | `logger.test.ts` 3 条；`telemetry-bootstrap.integration.test.ts` 真实 SDK 收到 `/v1/logs` 非空 body |
| **生产部署包** | ✅ | 多阶段 `Dockerfile`（build：lockfile 安装 + 全量构建 + `pnpm deploy --prod`；runtime：非 root `node` 用户、仅生产依赖 + Prisma CLI、HEALTHCHECK 调 `/health/ready`）；`docker-compose.prod.yml`（postgres + migrate 一次性任务 + api + worker + nginx，密文走 Docker secrets）；`deploy/nginx/relayforge.conf`（TLS 1.2/1.3、安全头、4 MiB 请求体上限、Webhook 原文透传、80→443）；`deploy/s3/lifecycle-policy.json`；`deploy/secrets/README.md`；`deploy/README.md`；`docs/development/production-deployment.md`（运维手册） | 见 §3.4：镜像构建与容器冒烟、nginx 配置校验；compose 配置与运维步骤评审 |
| **安全基线与契约同步** | ✅ | 新增 5 个公开健康路由 + 1 个受保护 `upload-url` 路由：OpenAPI **137 操作 / 102 path / 113 Schema**；授权清单 **137 路由 = 9 公开 + 128 受保护（117 跨租户）**；`.env.example`、`docs/api/endpoint-catalog.md` 同步 | `check:authz`、`check:api-docs`、契约测试通过 |

**不做/保留**：生产 Docker 镜像推送与镜像签名/SBOM（RF-020 开源门禁）；Kubernetes Helm chart（Compose 交付已满足单机自托管）；真实 Collector 后端联调（配置已交付）；RF-017 独立审查已由非实现方于 2026-12-31 按审查包完成并签署（结论通过）。

---

## 2. 设计与实现要点

### 2.1 健康探针语义

| 端点 | 语义 | HTTP 状态 | 依赖检查 |
|---|---|---|---|
| `/api/v1/health` | 兼容旧版存活响应（`status/service/version/timestamp/requestId`） | 200 | 无 |
| `/api/v1/health/live` | 进程存活，增加 `uptimeSeconds`，不做任何 IO | 200 | 无 |
| `/api/v1/health/ready` | 数据库 `SELECT 1` + `_prisma_migrations` 无未完成/失败迁移 | 200 / 503 | 单个探测超时 `HEALTH_CHECK_TIMEOUT_MS`（默认 2000ms） |
| `/api/v1/health/dependencies` | 分别报告 database / objectStorage（含 `versioning`）/ github；非关键依赖失败 → `degraded`（仍 200） | 200 | GitHub 探测结果缓存 30s，避免被当作放大器 |
| `/api/v1/health/worker` | outbox 各状态计数、最老积压年龄、delivery 计数、inbox pending 与最老年龄、lease active/overdue、最后成功时间；超阈值 → `degraded`；DB 不可达 → `unavailable` 503 | 200 / 503 | 只读聚合查询，全部走新索引 |

健康端点在 OpenAPI 中固定 `security: []`（公开），响应为闭合 Schema，不包含连接串、密文、堆栈或业务载荷。

### 2.2 工件上传恢复与过期清扫

- 上传中断（网络断开/浏览器关闭/预签名过期）时，`upload-url` 为 `PENDING_UPLOAD` 工件重新签发一次性 staging PUT URL；只有原上传者或人类项目管理员可刷新；正式 key 永远不签发客户端写 URL。
- Worker 周期任务 `sweepExpiredPendingUploads()`：找出 `status=PENDING_UPLOAD` 且 `createdAt < now - TTL` 的工件，在事务内改为 `DELETED`，best-effort 删除 staging 对象（正式对象不存在），写审计 `artifact.upload_expired`（含 `ageSeconds`、staging 删除结果）。TTL 解析钳制在 `[60, 7d]`，默认 86400。
- 迁移只新增两个非唯一索引（`inbox_entries(status, created_at)`、`artifacts(status, created_at)`），可在线创建、无破坏性变更。

### 2.3 密文与部署安全

- 后端从 `loadLocalEnv()` 后立即调用 `loadFileSecrets()`；允许名单防止把无关 `*_FILE` 环境变量（如 IDE 注入）误读为密文；不可读文件抛错阻止启动，空文件视为未配置（可选密文如 `GITHUB_TOKEN` 保持禁用，必需项由各配置校验拒绝启动）。
- `Dockerfile` 运行时阶段以 `USER node` 运行，不安装 curl/git/编译工具；健康检查用内置 `node -e fetch(...)`。
- `docker-compose.prod.yml`：`migrate` 以 `service_completed_successfully` 卡住 api/worker；Postgres 只在内网；只有 nginx 暴露 80/443；密文仅通过 `/run/secrets/*` 文件挂载，不写入镜像层或 Compose 环境。
- `deploy/nginx/relayforge.conf`：Webhook 路由保留原始请求体与 `X-Hub-Signature-256`、不缓冲重写；4 MiB 限制（大字节走 S3 预签名直传）；安全响应头；HTTP→HTTPS 跳转。

### 2.4 可观测性补全（日志）

- `ObservabilityModule` 用 `StructuredLoggerService` 替换 Nest 默认日志：每行一个 JSON 对象，包含 `timestamp`（ISO）、`level`、`service`、可选 `context`、`message`、当前 trace 上下文 `traceId`、安全的 `params`（循环引用/错误对象归一化为字符串）与 `stack`（错误对象）。
- 同一记录在 `OTEL_ENABLED=true` 且 `OTEL_LOGS_ENABLED!==false` 时经 `@opentelemetry/sdk-logs` + `BatchLogRecordProcessor` + `OTLPLogExporter` 发往 OTLP `/v1/logs`，属性 `log.level`、`relayforge.service`、`log.context`、`relayforge.trace_id`；关闭 SDK / 未启用时仅 stdout JSON。
- 不记录请求体、密码、token、工件字节或报告载荷。

---

## 3. 验证结果

### 3.1 真实 S3 语义（RF-015a）

命令：`S3_ENDPOINT=http://127.0.0.1:9000 S3_ACCESS_KEY=... S3_SECRET_KEY=... S3_AUTO_CREATE_BUCKET=true node scripts/s3-real-smoke.mjs`
环境：VersityGW v1.12.0（S3 兼容，POSIX 后端 + 版本控制目录），桶 Versioning=Enabled。

结果：**PASSED**（全部 14 项）——`bucket reachable`、`versioning Enabled`、`presigned PUT staging`、`headObject`、`digestObject`、`copyObject versionId=01MB...`、`final object content matches`、`replayed staging PUT accepted (staging only)`、`staging overwritten by replay`、`immutable final object unchanged`、`presigned GET`、`Content-Disposition attachment + UTF-8 filename`、`downloaded bytes match`、`staging/final deleted`。输出 JSON 含 `versioning:"Enabled"`、`versionId`、`immutableReplayVerified:true`、`sha256`。

### 3.2 真实 GitHub + 真实 S3 + 公网 Webhook（RF-015b）

环境：`NODE_ENV=production` API（构建产物）+ PostgreSQL 16 + VersityGW 桶 `relayforge-dogfood-artifacts`（Versioning=Enabled）+ 真实 GitHub token + `GITHUB_WEBHOOK_SECRET`；`wx4766/relayforge-dogfood` 分支保护要求 `relayforge/merge-authorization`（`enforce_admins=true`）。

| 步骤 | 结果 |
|---|---|
| 健康与依赖 | `/health/ready` 200（database/migrations ok）；`/health/dependencies`：`objectStorage {ok, versioning: Enabled}`、`github {ok}` |
| 证据/补丁/报告上传 | 三个工件均走预签名 staging PUT → finalize 服务端 Copy → `AVAILABLE`，`storage_version_id` 非空 |
| 缺陷 `CONFIRMED` → 补丁提案（PR #2，head `82fda07`） | 成功；补丁 `PROPOSED` |
| 独立验证（管理员提交 Schema 1.1 报告，3/3 passed，绑定 run id + head） | `PASSED` |
| 合并授权申请（Agent）→ 管理员批准 | `APPROVED`（职责分离与双权限生效） |
| `merge sync` | GitHub status `relayforge/merge-authorization=success`（`Merge authorized by decision b8224ee5`）；之前 PR `mergeable_state=blocked` |
| GitHub merge API | 200，merge commit `d3283aab90c35b03b229d871adf106f88b09cfff` |
| 公网 Webhook | GitHub → `smee.io` 中继（携带原始头与原文转发）→ `POST /api/v1/integrations/github/webhook`：ping 与 `pull_request.closed` 均 200；交付记录写入 `github_webhook_deliveries` |
| 终态与审计 | 补丁 `MERGED`；审计 `relayforge.engineering.patch.merged` metadata：`source=github_webhook`、`mergeCommitSha=d3283aa…`、`approvedDecisionId`、`verificationId`、`snapshotHash`、`deliveryId`、`traceId` |

### 3.3 备份恢复演练（RF-016a）

命令（对真实 dogfood 库，含真实 S3 工件）：

```bash
DRILL_SOURCE_DATABASE_URL=postgresql://relayforge:...@localhost:55432/relayforge_dogfood \
DRILL_PG_CONTAINER=rf-pg DRILL_BACKUP_DIR=/tmp/rf-drill-backup \
DRILL_VERIFY_EMAIL=demo@relayforge.local DRILL_VERIFY_PASSWORD=... \
ARTIFACT_STORAGE_DRIVER=s3 S3_ENDPOINT=http://127.0.0.1:9000 S3_BUCKET=relayforge-dogfood-artifacts ... \
node scripts/backup-restore-drill.mjs
```

输出摘要：

- 源库：`tables=44 migrations=12 rows=264`
- 备份：`relayforge-drill-20261230045147.dump`，`bytes=173214`，`sha256=87d28bd9ea1aabb51187f87f18f67de4c5c98b78bfdad0ef09d8bd679a0e9c3b`，`tocEntries=386`
- 恢复：新库 `relayforge_restore_20261230045147_ade8`，`stats match`（逐表行数、迁移、表数一致）
- 恢复后业务校验：`restored API ready (db=ok, migrations=ok)`；WorkItem 写入+读取成功；真实 S3 工件下载 `demo-checkout-error.log`（229 bytes，SHA-256 匹配）
- 清理：临时恢复库已删除（`keptDatabase=null`）

### 3.4 部署包验证

| 项 | 命令/方式 | 结果 |
|---|---|---|
| 生产依赖完整性 | `pnpm --filter @relayforge/engineering-backend deploy --prod` | 产物含 `@prisma/client`、Prisma CLI 与 workspace 包，可在运行时执行 `migrate deploy` |
| 镜像构建 | `docker build --build-arg NPM_REGISTRY=... -t relayforge:phase4 .` | 见 §3.6 最终结果 |
| 容器冒烟 | 运行镜像并请求 `/health/ready`、`/health/dependencies` | 见 §3.6 最终结果 |
| nginx 配置 | `docker run --rm ... nginx:1.27-alpine nginx -t` | `syntax is ok` / `test is successful` |
| 备份脚本语法 | `bash -n deploy/backup/*.sh` | 通过 |
| 密钥扫描 | `pnpm check:secrets` | 通过（新增部署文件无密文；`deploy/secrets/*` 与 `deploy/certs/` 已 gitignore） |

### 3.5 测试与门禁

| 门禁 | 结果 |
|---|---|
| 全量测试 + 覆盖率 + 防跳过（`pnpm test:ci`） | **66 文件 / 346 条 / 0 skipped**（较 RF-014 +9 文件 / +27 条） |
| 新增用例 | `health.service.test.ts` 7、`health.integration.test.ts` 2、`artifact-lifecycle.integration.test.ts` 3、`env-secrets.test.ts` 3、`logger.test.ts` 3、`phase4-security.security.test.ts` 4、`dependency-faults` 2、`database-disconnect` 3、`process-recovery` 1；`telemetry-bootstrap` +`/v1/logs`；`m5-components` +S3 版本化/复制；契约与授权计数更新（137 路由 / 137 操作） |
| 迁移门禁（`pnpm test:migration`，独立空库） | **PASSED**：12 条迁移全部记录、50 权限 / 5 角色 / 103 映射、新增 Phase 4 索引存在、重复 `migrate deploy` 幂等 |
| 静态门禁 | `format:check`、`lint`、`typecheck`、`build`、`test:arch`、`check:secrets`、`check:authz`（137 路由）、`check:api-docs`（137 操作）全部通过 |
| 云端 CI | GitHub Actions PR #7 run `52694776080` **4/4 通过**（Quality gates / Migration test / Authorization & cross-tenant security / Dependency vulnerability scan） |

### 3.6 镜像与容器冒烟

| 项 | 结果 |
|---|---|
| 镜像构建 | `docker build --build-arg NPM_REGISTRY=https://registry.npmmirror.com/ -t relayforge:phase4 .` **成功**；镜像 `relayforge:phase4`（`51085ee3`），大小 **552 MB**。构建阶段把 `pnpm install` → `pnpm build` → `pnpm deploy --prod /out` → `pnpm store prune` 合并为单层，避免 vfs/小磁盘构建器把完整 `node_modules` 复制到多个层导致写满 |
| 镜像内 Prisma CLI | `docker exec <api> node node_modules/prisma/build/index.js migrate status --schema prisma/schema.prisma` → `12 migrations found`，`Database schema is up to date!` |
| 容器健康 | `docker ps` 显示 `(healthy)`；`GET /api/v1/health/live` 200；`GET /api/v1/health/ready` 200（`database=ok`、`migrations=ok`） |
| 容器依赖诊断 | `GET /api/v1/health/dependencies` → `status=ok`，`database=ok`、`objectStorage={ok, versioning:"Enabled"}`、`github=disabled`（未注入 GitHub 集成时为预期）；运行时未设置任何密文环境变量 |
| Nginx 配置 | `nginx -t`：`syntax is ok` / `test is successful`（挂载 `deploy/nginx/relayforge.conf` 与自签测试证书） |
| 备份脚本语法 | `bash -n deploy/backup/backup-postgres.sh deploy/backup/restore-postgres.sh` 通过 |

> 构建环境注意：镜像构建会产生数 GB 临时层，需保证 Docker 根分区有足够空间；构建完成后 `docker builder prune -af` 可释放缓存层。

---

## 4. 关键设计取舍

- **健康探针分层**：就绪只看 DB + 迁移（决定是否接流量）；对象存储/GitHub 仅在依赖诊断中报告并降级，不因非关键依赖抖动把 API 摘除；Worker 健康独立暴露给监控告警。
- **不引入新运行时依赖做健康检查**：探针超时用 `Promise.race` 实现，镜像健康检查用 `node -e fetch`，运行时镜像不必安装 curl。
- **工件过期是软删除 + 审计**：先元数据 `DELETED`，best-effort 清理 staging，保留审计与记录；正式对象不可变、只能由生命周期版本策略回收。
- **公网 Webhook 在沙箱用中继完成**：真实 GitHub 投递 + 验签 + 去重均在生产同款处理链路上执行，仅入口传输由 smee.io 中继；生产直接由 nginx 终止 TLS 转发，代码路径无差异。
- **RF-017 独立审查**：实现方只准备审查包与复现命令，不把「自审」包装成独立审查；2026-12-31 由未参与实现的独立复核人完成逐条复核并签署 §5（15/15 通过，附 5 条非阻断建议）。

---

## 5. 残余与下一步

| 项 | 说明 | 下一步 |
|---|---|---|
| **RF-017 非实现方独立安全审查** | ✅ 已完成：独立复核人按 `rf-017-review-pack.md` 逐条复核并签署 §5（提交 `631c045`，结论「通过」+ 5 条非阻断建议） | 已关闭；建议项纳入后续加固 |
| RF-018 Incident Pack | Phase 5：用事故场景验证 ACK 通用性 | 下一阶段 |
| RF-019 ACK Runtime 抽取 / RF-020 开源 v0.1 门禁 | Phase 6（M9）：ACK 运行时抽出、Manifest/Registry、SBOM/镜像签名、发布清单 | ✅ 已完成（见 `rf-019-ack-runtime-extraction.md`、`rf-020-open-source-release-gate.md`） |
| 真实云厂商 S3 复测 | 本轮用 VersityGW 验证 Versioning/Copy 语义 | 生产部署时执行 `scripts/s3-real-smoke.mjs` 并留档 |
| 真实 Collector/后端联调 | Collector 与告警配置已交付，未在集群中联调 | 部署时按 `production-deployment.md` §5 执行 |
| 备份定时任务与异地归档 | 脚本与演练完成，未配置 cron/systemd timer 与异地加密归档 | 运维接入后按 `deploy/backup/README.md` 配置 |
| 镜像签名/SBOM | ✅ v0.1.0 Release 已实测 SBOM + cosign keyless 签名验签；RF-020 新增发布时 `cosign verify` 自检与 `check:release` 门禁 | 已关闭 |
