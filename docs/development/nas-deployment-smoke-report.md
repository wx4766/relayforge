# RelayForge v0.1 隔离生产 Compose 部署验证报告（NAS / D3）

> **日期**：2027-01-02
> **执行方式**：OLDPC 上的 WorkBuddy 经 SSH 操作 fnOS NAS；先只读盘点，确认后执行隔离部署
> **验证对象**：`main` @ `ac23824f7eb718cf167115f33fc2b5a67865d9b3`（`git rev-parse HEAD` 实测）
> **隔离项目 / 目录**：Compose project `relayforge-smoke`；`/vol2/1000/docker/relayforge-smoke/`
> **对应复审项**：`P0-01` 部署段（A2）与 `P0-04` 外部条件（D3 / 局域网部署验证）
> **原始证据**：OLDPC `H:\WorkBuddy\2027-01-02-11-36-31\relayforge-smoke-evidence\`（`step1-inventory/`、`step2-deploy/`、`screenshots-tls-run/`、`screenshots-http-run/`）；NAS `/vol2/1000/docker/relayforge-smoke/{repo,evidence,backups,logs}`

---

## 1. 结论

**隔离生产 Compose 部署验证通过。** 在 NAS 上一次部署成功：6 个容器就绪（`migrate` 退出 0、`postgres`/`api` healthy、`worker`/`nginx`/`minio` Up）；四个公开探针经 TLS 入口全部 200；MinIO 独立部署且 bucket versioning 为 `Enabled`；按方案 A 为 S3 启用 TLS 后，`console-smoke.mjs` 全流程 **PASS（rc=0，19 张截图，0 console error / 0 page error）**；备份恢复抽样 **44 张表逐表 0 差异**，临时校验库已删除；清理按授权执行 `compose down`（未加 `-v`），保留 2 个命名卷与证据目录；既有 13 个容器、6 个卷全程零改动。

| 验收项 | 结果 | 关键证据 |
|---|---|---|
| 隔离栈部署与健康 | ✅ | 6 个容器就绪；`/health/live`、`/ready`、`/dependencies`、`/worker` 均 200 |
| TLS / 协议 / 安全头 | ✅ | TLS 1.2 `ECDHE-RSA-AES256-GCM-SHA384` 与 TLS 1.3 `TLS_AES_256_GCM_SHA384` verify=0，HTTP/2；TLS 1.1 被拒（alert 70）；HSTS、`nosniff`、`DENY`、`no-referrer`、`Permissions-Policy` 齐全 |
| 对象存储与版本化 | ✅ | 独立 MinIO 容器 + 独立卷；`/health/dependencies` 显示 `objectStorage.status=ok`、`versioning="Enabled"`；桶内对象版本 12 → 21 条 |
| 方案 A：S3 over TLS | ✅ | NAS / 容器 / OLDPC 三方 HTTPS 200（CA 校验通过，无 TLS 绕过）；HTTPS 预签名 PUT 200 + finalize `AVAILABLE` |
| `console-smoke.mjs` | ✅ PASS | rc=0，输出 `PASS — golden path completed without console errors`，19 张截图，0 console/page error；浏览器直传 `console-evidence.txt`（52 B）成功 |
| 备份恢复抽样 | ✅ | `pg_dump -Fc` 177,069 B（sha256 `b643c396…3b324`，toc 371）；恢复至同容器临时库后源/恢复库均 44 表逐表 `count(*)` 0 差异；临时库已删除，主库 `/ready` 仍 200 |
| 清理与既有资源保护 | ✅ | 6 个 `relayforge-*` 容器与网络已移除；2 个命名卷与目录保留；既有 13 容器、6 卷与盘点一致 |
| `scripts/pilot/preflight.mjs` | ⏭️ 未执行 | 按授权跳过（脚本仅在本地 WIP 分支、未发布，待任务 `D2`）；以四探针、versioning、`compose ps -a`、TLS/安全头、控制台 HTML 200 替代留证 |

> **边界说明**：本次是局域网内的**隔离部署演练**（自签证书 + 局域网 IP `192.168.123.26`），验证了生产镜像、Compose 编排、迁移、TLS、健康探针、对象存储版本化、浏览器端到端与备份恢复；**不等同于真实企业试点**。真实试点 E1 的域名/受信证书、E2 的云 S3 加密/生命周期语义、E3 的真实 GitHub App 与公网 Webhook、E5 的真实人类参与者、E6 合规确认仍需单独完成（见 `docs/development/phase7-pilot-plan.md` §3）。

---

## 2. 环境与隔离方案

| 项 | 实测值 |
|---|---|
| 主机 / 系统 | `NAS`（fnOS），Debian 12，内核 `6.18.18.c1274-trim` x86_64 |
| 资源 | 2 vCPU / 7.667 GiB 内存（可用约 5.0 GiB）/ Swap 2 GiB |
| Docker / Compose | Engine 28.5.2（overlay2，Root Dir `/vol2/docker`）；Compose v2.40.3 |
| 磁盘 | `/` 15G 剩 1.9G（全程不写根分区）；`/vol2` 剩余 35G → 验证后 34G |
| 目录 | `/vol2/1000/docker/relayforge-smoke/`（约 17 MB，含 repo/evidence/backups/logs） |
| 端口映射 | nginx `0.0.0.0:18443→443`、`127.0.0.1:18080→80`；MinIO `0.0.0.0:19000→9000`；postgres/api/worker 不发布宿主端口（避开宿主 5432） |
| 端口冲突 | 宿主 80/443（fnOS nginx）、5432（既有 postgres）等均未抢占；override 用 `!override` 替换 nginx 端口 |
| 已有资源 | 13 个既有容器（bili-music-web、nav-site、xijing 等）与 6 个哈希名卷全部只读记录、未触碰 |
| 代码来源 | 公开仓库 `wx4766/relayforge`，`main` = `ac23824f…`；未用 tag `v0.1.0`（其文档/compose 较旧） |
| 镜像源 | NAS 不通 Docker Hub；经 `docker.fnnas.com` 拉取并打标签 |
| 证书 | 自签证书 `CN=localhost`，SAN `DNS:localhost` + `IP:192.168.123.26`，`CA:TRUE`，有效期至 2027-02-01，sha256 `ab22c293…79a` |
| 密文 | 7 个 secret 文件在 NAS 本机生成，`chown 1000:1000` + `chmod 440`；`github_token` / `github_webhook_secret` 留空（GitHub disabled） |

### 镜像摘要

| 镜像 | 摘要 |
|---|---|
| `relayforge:smoke`（本地构建，552 MB，7m31s） | 镜像 ID `sha256:85936f58e1789ec787d8889599360e39b9f441eeaabbe61c75500106c91c19af`（本地构建无 RepoDigest） |
| `postgres:16-alpine` | `sha256:f67ed0fd…c729`；`docker.fnnas.com/library/postgres@sha256:e7642ac3…2c93` |
| `nginx:1.27-alpine` | `sha256:6769dc3a…50ea`；`docker.fnnas.com/library/nginx@sha256:65645c7b…a10` |
| `minio/minio:RELEASE.2025-04-22T22-12-26Z` | `sha256:9d668e47…c880`；`docker.fnnas.com/minio/minio@sha256:e85aae00…0686` |
| `minio/mc:latest`（仅建桶用） | `sha256:c2ad7742…2872`；`docker.fnnas.com/minio/mc@sha256:ca77c2ed…ed83` |

> 偏差说明：`docker.fnnas.com` 镜像源无 `minio/minio:latest` tag（`artifact not found`），改用同源官方固定 tag `RELEASE.2025-04-22T22-12-26Z`，属同一官方镜像的固定版本，不是替代/降级。

---

## 3. 部署、健康探针与 TLS

### 3.1 容器与迁移

- `docker compose ps -a`：`migrate` **Exited (0)**（13 条迁移全部应用）、`postgres` healthy、`api` healthy、`worker` Up、`nginx` Up、`minio` Up。
- 无同名容器冲突；`docker volume ls` 新增仅本次两个卷。

### 3.2 四个公开探针（`https://192.168.123.26:18443`）

| 探针 | HTTP | 关键字段 |
|---|---|---|
| `/api/v1/health/live` | 200 | `status=ok`、`version=0.1.0`、`uptimeSeconds` |
| `/api/v1/health/ready` | 200 | `database=ok`、`migrations=ok` |
| `/api/v1/health/dependencies` | 200 | `database=ok`；`objectStorage={status:ok, versioning:"Enabled"}`；`github=disabled` |
| `/api/v1/health/worker` | 200 | `status=ok`；`lastProcessedAt` 与 `lastDeliveredAt` 均有值（Worker 实际投递） |

### 3.3 TLS、协议与安全头

- `curl --cacert` 验证：四探针与 `/` 均 `http=200`、`ssl_verify=0`、HTTP/2；TLS 1.2 `ECDHE-RSA-AES256-GCM-SHA384` 与 TLS 1.3 `TLS_AES_256_GCM_SHA384` 的 `Verify return code: 0`；TLS 1.1 被拒（alert 70）。
- 安全头齐全：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy`。
- 控制台 `/` 返回 `200 text/html`，`<title>RelayForge Console</title>`。
- `http://127.0.0.1:18080/` 返回 `301 → https://127.0.0.1/`（非标准端口下 `$host` 丢端口属映射预期；验证统一访问 18443，未改 nginx 配置）。

---

## 4. 方案 A：为 S3 启用 TLS（解决 Mixed Content）

### 4.1 现象与根因

首轮端到端冒烟中，控制台页面为 HTTPS，而 API 返回的预签名 PUT URL 为 `http://192.168.123.26:19000/...`，Chromium 以 **Mixed Content** 拦截；`console-smoke.mjs` 止于第 7 步「浏览器直传」，界面提示「对象存储上传失败（无法连接存储端点）(ARTIFACT_UPLOAD_FAILED)」。服务端与 MinIO 之间的预签名上传正常（MinIO 已有对象与版本记录），CORS 预检返回 204 且回显 `https://192.168.123.26:18443`。

**结论**：这是部署约束问题——HTTPS 控制台下，对象存储端点必须使用 HTTPS 且对浏览器可达；不是产品代码缺陷。

### 4.2 变更（仅 override 与 `.env`，未改产品代码、未重建数据卷）

| 对象 | 变更 |
|---|---|
| MinIO 证书 | 只读挂载既有自签证书：`fullchain.pem → /root/.minio/certs/public.crt`、`privkey.pem → /root/.minio/certs/private.key`（容器 uid=0 可读 0600 私钥，日志无 TLS 报错） |
| MinIO 环境 | `MINIO_SERVER_URL=https://192.168.123.26:19000`；`MINIO_API_CORS_ALLOW_ORIGIN=https://192.168.123.26:18443`；端口保持 `19000→9000`；数据卷与桶保留 |
| api / worker | 只读挂载 `fullchain.pem → /run/relayforge/s3-ca.crt`，设 `NODE_EXTRA_CA_CERTS=/run/relayforge/s3-ca.crt`；终态未使用 `NODE_TLS_REJECT_UNAUTHORIZED`（unset） |
| `.env` | `S3_ENDPOINT=https://192.168.123.26:19000` |
| 生效方式 | 仅重建 `minio`、`api`、`worker`；`migrate` 重跑退出 0；`postgres`、`nginx` 未重建 |

### 4.3 验证

- NAS 宿主、api 容器、worker 容器访问 `https://192.168.123.26:19000/minio/health/live` 均 200，CA 校验通过（TLSv1.3，`Verify return code: 0`）；OLDPC 以 `NODE_EXTRA_CA_CERTS` 验证 200，无 TLS 绕过；明文 HTTP 已不可用（400）。
- HTTPS 预签名自测：建工件 → PUT 200 → finalize `AVAILABLE`，`uploadScheme=https:`、`uploadHost=192.168.123.26:19000`。
- 桶 versioning 仍为 enabled；对象版本 12 → 21 条；`/health/dependencies` 仍显示 `versioning="Enabled"`。

---

## 5. 端到端冒烟（`console-smoke.mjs`）

| 阶段 | 结果 | 说明 |
|---|---|---|
| 修复前（HTTP S3） | 部分通过 | 6 张截图后止于第 7 步「浏览器直传」；对照存于 `screenshots-http-run/` |
| 修复后（TLS） | ✅ PASS | rc=0；输出 `PASS — golden path completed without console errors`；0 console error、0 page error；19 张截图 |

复跑条件：TLS 隔离栈 + 本地 `demo-agent` 在线 + `DEMO_BASE_URL=https://192.168.123.26:18443/api/v1` + `CONSOLE_URL=https://192.168.123.26:18443` + `SMOKE_IGNORE_HTTPS=1` + `SMOKE_SKIP_SEED=1`（种子已存在）。

验证路径：登录 → 工作台 → 新建疑似缺陷 → 请求证据 → Demo Agent 自动回复并挂载工件 → 浏览器直传 `console-evidence.txt`（52 B，人工上传，第 7 步通过）→ 定性 → 审批（含自审批拒绝）→ 治理页 / 健康页 / 亮色主题 / 命令面板 / 移动端。截图：`relayforge-smoke-evidence/screenshots-tls-run/`（`01-login.png` … `19-command-palette.png`）。

> 首轮失败原因之一是未运行仓库自带的 `demo-agent.mjs serve`；这属于演示脚本的运行条件，不是产品缺陷。

---

## 6. 备份恢复抽样（仅隔离栈 `relayforge-postgres`）

- `pg_dump -Fc`：177,069 B，sha256 `b643c396…3b324`，toc 371；dump 路径 `/vol2/1000/docker/relayforge-smoke/backups/relayforge-smoke-20270102-121954.dump`。
- 恢复到同容器临时库 `relayforge_restore_check`：源库与恢复库均为 44 表，逐表 `count(*)` **0 差异**。
- 关键行抽样：`organizations=1`、`projects=1`、`defect_cases=4`、`audit_events=51`、`prisma_migrations=13`、`artifacts=6`。
- 仅删除临时校验库 `relayforge_restore_check`；主库 `/api/v1/health/ready` 仍 200。未触碰宿主既有 postgres（5432）。

---

## 7. 清理与现场留存

清理在 `console-smoke` 通过且证据落盘后执行：

| 项 | 结果 |
|---|---|
| 已移除 | 6 个 `relayforge-*` 容器、网络 `relayforge-smoke_backend`（快照确认 `NO_RELAYFORGE_CONTAINERS` / `NO_RELAYFORGE_NETWORKS`） |
| 已保留 | 卷 `relayforge-smoke_relayforge_pgdata`、`relayforge-smoke_relayforge_minio_data`；目录 `/vol2/1000/docker/relayforge-smoke/`（repo、evidence、backups、logs） |
| 既有资源 | 13 个既有容器、6 个既有卷状态与盘点一致；未执行 `prune` / `volume rm` / `rm -rf` |
| 磁盘 | `/vol2` 剩 34G（70%）；`/` 15G 剩 1.9G（87%），测试全程未写根分区 |

---

## 8. 发现、偏差与后续动作

| 事项 | 状态与处置 | 后续 |
|---|---|---|
| HTTPS 控制台所需的 S3 端点必须为 HTTPS 且浏览器可达 | 部署约束；本次通过方案 A 解决（自签证书 + `NODE_EXTRA_CA_CERTS`）；真实生产应使用受信证书 | 已补充至 `docs/development/production-deployment.md` §1/§3.2 部署注意事项 |
| `scripts/pilot/preflight.mjs` 未执行 | 按授权跳过（脚本在 WIP 分支未发布，面向真实试点 E1–E7） | 任务 `D2` 收尾并纳入发布后，在真实试点预检中使用 |
| `minio/minio:latest` 镜像源无此 tag | 改用同源固定发布 tag `RELEASE.2025-04-22T22-12-26Z`；已记录 digest | 无（非替代镜像） |
| nginx 透传 `X-Powered-By: Express` | 安全加固建议（非本次范围） | 纳入安全专项 `C4`：关闭 Express 指纹头并回归 |
| Prisma `libssl` 警告 | 与 P1-5 演练残余项一致，全部 Prisma 操作成功 | 依赖/镜像维护项，非阻塞 |
| `http://127.0.0.1:18080` 的 301 丢端口 | nginx 使用 `$host`，非标准端口映射预期；未改配置 | 标准 80/443 部署不受影响 |
| `relayforge:smoke` 无 RepoDigest | 本地构建预期，以镜像 ID 记录 | 发布镜像走 CI registry digest |

---

## 9. 证据索引

| 位置 | 内容 |
|---|---|
| OLDPC `H:\WorkBuddy\2027-01-02-11-36-31\relayforge-smoke-evidence\step1-inventory\` | 只读盘点报告与 15 个原始输出文件 |
| OLDPC `…\relayforge-smoke-evidence\step2-deploy\` | `STEP2-REPORT.md`；`01…26` 编号原始记录（含方案 A、冒烟、快照、清理）；`nas-logs/`、`backups/`、`certs/`、`staging/` |
| OLDPC `…\relayforge-smoke-evidence\screenshots-tls-run\` | 修复后 19 张截图与 `console-evidence.txt` |
| OLDPC `…\relayforge-smoke-evidence\screenshots-http-run\` | 修复前 6 张截图 + `failure.png` 对照 |
| NAS `/vol2/1000/docker/relayforge-smoke/{repo,evidence,backups,logs}` | 部署现场、备份 dump、脱敏 compose 配置副本、日志 |

> 说明：演示管理员 `demo@relayforge.local` 的密码仅由执行者单独告知项目所有者，未写入本报告、原始证据或任何日志（种子日志中已替换为 `REDACTED`）；自签证书与演练密文仅存在于隔离目录，未提交到仓库。
