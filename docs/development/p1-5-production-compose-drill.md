# P1-5 真实生产 Compose 部署演练记录

> **日期**：2027-01-01
> **范围**：`Dockerfile` 生产镜像构建 → `docker-compose.prod.yml`（PostgreSQL、一次性迁移、API、Worker、TLS nginx、Docker secrets）→ TLS / 安全头 / 健康探针 → dogfood 种子与浏览器黄金路径 → DLQ 端点 → 备份恢复与异地归档
> **相关文档**：`docs/development/production-deployment.md`、`deploy/secrets/README.md`、`deploy/README.md`、`docs/development/ops-runbook.md`
> **目标**：不只校验配置渲染，而是用真实构建的镜像把生产栈完整跑起来，并以「数据写入 → 浏览器走查 → 备份 → 恢复到新库 → 恢复后业务读写与工件下载」闭环留证。

---

## 1. 结论

| 演练项 | 结果 | 关键证据 |
|---|---|---|
| 生产镜像构建 | ✅ | `docker build --target runtime -t relayforge:prod-drill .` 成功，**552 MB**；镜像内 `migrate deploy` 可用 |
| 生产 Compose 编排 | ✅ | `docker compose -f docker-compose.prod.yml up -d`（+ 演练 override）后 5 个服务：`postgres` healthy、`migrate` 退出码 0（13 条迁移全部应用）、`api` healthy、`worker` Up、`nginx` Up；合并配置校验 `docker compose config -q` 退出码 0 |
| TLS 终止与安全头 | ✅ | 80 → 301 `https://…`；TLS 1.2 `ECDHE-RSA-AES256-GCM-SHA384` / TLS 1.3 `TLS_AES_256_GCM_SHA384` 均握手且证书校验通过（自签 CA:TRUE 证书 `CN=localhost`）；TLS 1.1 被拒（`tlsv1 alert protocol version`，alert 70）；响应含 HSTS（`max-age=31536000; includeSubDomains`）、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy` |
| 健康探针 | ✅ | `/api/v1/health/ready` 200（`database=ok`、`migrations=ok`）；`/health/dependencies` 200（`database=ok`、`objectStorage={ok, versioning:"Enabled"}`、`github=disabled`）；`/health/worker` 200（`status=ok`，含 outbox/delivery/inbox 计数与 `lastSuccessAt`、`lastDeliveredAt`）；控制台 `/` 200 `text/html`、`<title>RelayForge Console</title>` |
| dogfood 种子（经 TLS） | ✅ | `DEMO_BASE_URL=https://localhost/api/v1 node scripts/demo-seed.mjs`：管理员登录 → 创建组织/项目 `Demo · Checkout` → Agent 主体与凭据 → GROUP 会话 → 预签名 PUT 上传 `demo-checkout-error.log` → finalize（服务端 CopyObject + versionId）→ DefectCase + 证据 → ANNOUNCEMENT 频道 → Agent 发起待审批 Decision 全部成功；`audit_events` 写入 15 条（后续浏览器流程累计 37 条） |
| 浏览器黄金路径（经 TLS） | ✅ | `scripts/console-smoke.mjs` 走完 登录 → 工作台 → 新建疑似缺陷 → 请求证据 → Demo Agent 自动回复 → 挂载 Agent 工件 → 浏览器直传证据（预签名 PUT + finalize）→ 调查中 → CONFIRMED 定性（根因 + 证据）→ 审批（含自审批拒绝提示）→ 治理页（Agent/权限/审计/公告/健康）→ 亮色主题 → 命令面板 → 390px 移动端；**`PASS — golden path completed without console errors`**，输出 **20 张截图**（`.demo/screenshots/p1-5-tls/`，gitignored） |
| P1-4 运维端点在真实栈上可用 | ✅ | 人类管理员经 TLS 调 `GET /api/v1/projects/{projectId}/ops/dead-letters` 返回 200：`{ counts: { outboxEvents: 0, deliveries: 0 }, limit: 50, outboxEvents: [], deliveries: [] }`；`/health/worker` 显示 Worker 已投递（`lastDeliveredAt` 非空） |
| 备份 → 恢复 → 校验闭环 | ✅ | 对生产库执行 `scripts/backup-restore-drill.mjs`：源库 **44 表 / 13 迁移 / 261 行**；dump **173,615 字节**、`sha256=1488c39c…6278`、`tocEntries=388`；新库恢复后逐表行数/迁移/表数完全一致；对恢复库 `prisma migrate deploy` 无待应用迁移（幂等）；构建产物 API 连恢复库就绪（`db=ok, migrations=ok`）；WorkItem 写入+回读一致；最早可用工件 `demo-checkout-error.log`（229 字节）经恢复环境预签名 GET 下载、`sha256=02916fd7…` 匹配；临时恢复库已删除 |
| 异地归档（真实 dump） | ✅ | `OFFSITE_DEST=/tmp/rf-p1-5-offsite OFFSITE_VERIFY=1 deploy/backup/offsite-archive.sh <drill.dump>` 输出 `offsite=… sha256=1488c39c…6278 bytes=173615 verified=1`，远端副本与 `.sha256` sidecar 均落盘且摘要一致 |

---

## 2. 演练中发现并修复的问题

### F1（高）密文文件属主/权限与容器非 root 用户不匹配

- **现象**：按旧文档 `chmod 600 deploy/secrets/*`（root:root）后启动生产栈，`migrate`/`api`/`worker` 全部启动失败：
  - `api`/`worker`：`Error: Secret file for DATABASE_URL_FILE could not be read at /run/secrets/database_url: EACCES: permission denied`
  - `migrate`：`cat: can't open '/run/secrets/database_url': Permission denied` → `prisma migrate deploy` 因 `DATABASE_URL` 为空报 `P1012`。
- **根因**：Compose 顶层 `secrets: - file:` 以 **bind mount** 方式把宿主机文件按原属主/权限挂进容器；生产镜像以非 root `node`（uid/gid 1000）运行。root:root 0600 的文件容器内 uid 1000 无法读取。原文档只写了「owner-readable only, chmod 600」，在非 root 容器镜像下必然触发。
- **修复**：
  - `deploy/secrets/README.md`：新增「Ownership matters」说明，创建命令改为 `chown 1000:1000 deploy/secrets/*` + `chmod 440 deploy/secrets/*`，并给出 `ls -ln` 验证方式；
  - `docs/development/production-deployment.md` §1 前置条件与 §2 首次部署命令同步为 `chown 1000:1000` + `chmod 440`；
  - `deploy/README.md` 首次部署与 Secrets & TLS 段落同步。
- **复验**：`chown 1000:1000` + `chmod 440` 后，`migrate` 成功应用 13 条迁移，`api` 健康、`worker` 正常运行、种子与浏览器流程全部通过。

### F2（中）Worker 继承了镜像级 API 健康检查，永远显示 unhealthy

- **现象**：`relayforge-worker` 容器 8 次连续 `unhealthy`，健康检查输出为空、退出码 1。
- **根因**：`Dockerfile` 的 `HEALTHCHECK` 探测 `http://127.0.0.1:3000/api/v1/health/ready`（面向 API 进程），`docker-compose.prod.yml` 的 `worker` 复用同一镜像但运行 `node dist/worker.js`，不监听 HTTP 端口，因此继承的检查必然失败；`docker compose up --wait` 或依赖健康状态的外部编排会因此误判。
- **修复**：
  - `docker-compose.prod.yml` 的 `worker` 服务增加 `healthcheck: disable: true` 并注释原因；Worker 健康继续由 API 的 `/api/v1/health/worker`（outbox/delivery/inbox/lease 指标与阈值）及 `prometheus-alerts.yml` 覆盖；
  - `docs/development/production-deployment.md`、`deploy/README.md` 同步说明。
- **复验**：重建 worker 容器后 `docker ps` 显示 `Up`、`State.Health = null`；`/health/worker` 仍返回 `status=ok` 且 `lastDeliveredAt` 持续更新。

### F3（测试工具）浏览器冒烟支持 TLS 部署演练

- `scripts/console-smoke.mjs` 新增两个可选环境变量：
  - `SMOKE_IGNORE_HTTPS=1`：Playwright 上下文 `ignoreHTTPSErrors`（用于自签证书演练环境）；
  - `SMOKE_CHROMIUM_ARGS`：附加 Chromium 启动参数（如沙箱内 `--disable-http2`，见 §3 环境说明）。
- 两个变量均为 opt-in，默认行为与既有 CI / 本地 HTTP 演示完全一致。

### F4（中，附带修复）密钥扫描脚本对非全局正则死循环导致 OOM

- **现象**：本地存在 `deploy/certs/privkey.pem` 后执行 `pnpm check:secrets`，运行约 58 秒后 Node 以 exit 134（OOM abort）退出。
- **根因**：`scripts/check-secrets.mjs` 用 `while ((match = rule.pattern.exec(content)) !== null)` 遍历匹配，而 `private-key` 规则未带 `g` 标志——`exec` 永远返回同一匹配且不推进 `lastIndex`，findings 无限增长直至内存耗尽。此前 CI 干净检出中不存在私钥文件，因此从未触发。此外脚本未忽略 `.demo/`、`test-results/`、`deploy/certs/`、`deploy/secrets/` 等 gitignored 运行时目录。
- **修复**：扫描时把所有规则提升为独立的全局正则（零长度匹配时手动推进 `lastIndex`）；忽略 gitignored 运行时目录；测试/夹具路径跳过 `private-key` 规则；导出 `scanContent`/`isIgnoredPath` 并新增 `tests/unit/check-secrets.test.ts` 4 条（含多私钥终止性、通用密钥字面量、忽略规则、CLI 正常退出）。
- **复验**：`pnpm check:secrets` → `scanned 466 files, 5 rules ... PASSED`；`pnpm test:ci` **82 文件 / 390 条 / 0 skipped**。

---

## 3. 演练环境与沙箱限制说明（非产品缺陷）

本次演练在隔离沙箱中完成，沙箱自身有三项与产品无关的限制，记录如下以便复现时区分：

1. **Docker 数据盘仅 9.8 GB 且使用 `vfs` 存储驱动**（每层为完整 rootfs 副本）。同时容纳 `postgres` + `api` + `worker` + `nginx` + `adobe/s3mock` 超出容量，因此：
   - 演练改为**逐服务启动**（先 `postgres` → `docker compose run --rm --no-deps migrate` → `up -d --no-deps api worker nginx`），并在构建后清理 buildx 缓存与构建阶段基础镜像；
   - S3 端使用宿主侧最小 S3 兼容桩（实现 HeadBucket/CreateBucket/GetBucketVersioning/PutObject/CopyObject/HeadObject/GetObject/DeleteObject/ListObjectsV2 与浏览器直传所需 CORS/OPTIONS），监听 `0.0.0.0:9000` 并预建桶 `relayforge-artifacts`。产品代码与 Compose 仍按真实 S3 端点配置（`S3_ENDPOINT=http://host.docker.internal:9000`、`S3_AUTO_CREATE_BUCKET=false`），未做任何改动。
2. **沙箱出口透明 TLS 代理会劫持携带 ALPN `h2` 的 ClientHello**（包括回环地址，返回 `server: Pingora` 502）。因此：
   - 命令行用 `curl --no-alpn --cacert deploy/certs/fullchain.pem https://localhost/...` 验证；
   - 浏览器冒烟经宿主侧 HTTP/1.1 → 生产 nginx:443 的 TLS 转发桥运行（浏览器 → `http://127.0.0.1:8888` → `https://127.0.0.1:8443` → nginx），TLS 终止、安全头与代理转发仍由生产 nginx 容器完成；
   - 生产 `deploy/nginx/relayforge.conf` 保留 `http2 on;` 未改。
3. **宿主机未安装 `pg_dump`/`psql`**：备份恢复演练使用 `scripts/backup-restore-drill.mjs` 的 `DRILL_PG_CONTAINER=relayforge-postgres` 模式，在数据库容器内执行 `pg_dump`/`pg_restore`，与 `deploy/backup/*.sh` 集成测试（桩工具）互补。

---

## 4. 复现步骤（真实部署主机）

```bash
# 1) 密文与证书（注意属主/权限，见 F1）
mkdir -p deploy/secrets deploy/certs
# 按 deploy/secrets/README.md 写入 7 个文件后：
chown 1000:1000 deploy/secrets/*
chmod 440 deploy/secrets/*
# 放置 fullchain.pem / privkey.pem 于 deploy/certs/

# 2) 非密文环境变量（示例）
export S3_ENDPOINT=https://s3.example.com S3_BUCKET=relayforge-artifacts \
       CONSOLE_BASE_URL=https://relay.example.com GITHUB_ALLOWED_REPOSITORIES=

# 3) 启动完整栈（含构建与一次性迁移）
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps -a
#   postgres healthy / migrate exited(0) / api healthy / worker Up / nginx Up

# 4) 基础验证
curl -fsS --cacert deploy/certs/fullchain.pem https://relay.example.com/api/v1/health/ready
curl -fsS --cacert deploy/certs/fullchain.pem https://relay.example.com/api/v1/health/dependencies
curl -fsS --cacert deploy/certs/fullchain.pem https://relay.example.com/api/v1/health/worker
curl -sI http://relay.example.com/ | grep -i '^location:'   # 301 -> https

# 5) dogfood 种子 + 可选浏览器冒烟
DEMO_BASE_URL=https://relay.example.com/api/v1 \
  DATABASE_URL="$(cat deploy/secrets/database_url)" \
  node scripts/demo-seed.mjs
SMOKE_SKIP_SEED=1 SMOKE_IGNORE_HTTPS=1 CONSOLE_URL=https://relay.example.com \
  node scripts/console-smoke.mjs

# 6) 备份 → 恢复 → 校验（生产主机已安装 pg_dump/pg_restore 时无需 DRILL_PG_CONTAINER）
DRILL_SOURCE_DATABASE_URL="$(cat deploy/secrets/database_url 主机可达版本)" \
DRILL_VERIFY_EMAIL=demo@relayforge.local DRILL_VERIFY_PASSWORD=RelayForge-demo-2026 \
AUTH_JWT_SECRET="$(cat deploy/secrets/auth_jwt_secret)" \
ARTIFACT_STORAGE_DRIVER=s3 S3_ENDPOINT=... S3_BUCKET=... S3_ACCESS_KEY=... S3_SECRET_KEY=... \
  node scripts/backup-restore-drill.mjs

# 7) 异地归档
OFFSITE_DEST=s3://my-backup-bucket/relayforge/db OFFSITE_VERIFY=1 \
  deploy/backup/offsite-archive.sh <备份目录>/relayforge-<stamp>.dump
```

> 若主机为单机 Compose、无 root 权限执行 `chown`，也可把密文文件设为 `0644` 并保持目录 `0700`/`0750`（容器内非 root 用户可读）；推荐 `1000:1000 0440` 的最小可读方案。

---

## 5. 残余项

| 项 | 说明 | 建议 |
|---|---|---|
| 运行时镜像 Prisma OpenSSL 提示 | 日志出现 `prisma:warn Prisma failed to detect the libssl/openssl version to use ... Defaulting to "openssl-1.1.x"`；本轮所有 Prisma 查询（迁移、读写、审计、恢复演练）均正常 | 后续在 `Dockerfile` runtime 阶段安装 `openssl` 或切换带 OpenSSL 3 的 Node 基础镜像以消除告警并固定引擎选择 |
| 真实云厂商 S3 演练 | 本轮 S3 端为沙箱内的最小兼容实现；Versioning/Copy 语义已在 RF-015a 用 VersityGW 实测 | 生产首次上线时按 §4 步骤对真实桶复跑一次 `demo-seed.mjs` 与恢复演练工件下载校验 |
| 公网域名 + 真实证书 | 本轮 TLS 使用自签 `CN=localhost` 证书验证握手/协议/安全头 | 生产按 `deploy/certs/README`（certbot/ACME）签发后无需改代码 |
| 多阶段 / CI 镜像 | 本地构建 552 MB 已通过；镜像发布、SBOM、签名由 RF-020 发布门禁覆盖 | 归入 P2（RF-020） |
