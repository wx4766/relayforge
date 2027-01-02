# RelayForge 内网试点执行手册（Pilot Execution Handbook）

> 日期：2027-01-02｜适用：公司内网/局域网部署的 Phase 7 受控试点
> 关联：`intranet-pilot-start-standard.md`（启动标准）、`phase7-pilot-plan.md`（目标与成功标准）、`pilot-readiness-checklist.md`（E1–E7 责任矩阵）、`pilot-preflight.md`（预检工具）、`production-deployment.md`、`ops-runbook.md`、`kpi-metrics.md`
> 读者：试点负责人、平台/IT 执行人、安全/合规责任人、Agent 接入人、工程观察人

本手册把「内网试点启动 → 基线采集 → 10 个工作日运行 → 收尾评估」拆成可直接照做的步骤与证据模板。**任何步骤缺失或预检未过，不得启动；不得用本地替代试点（Pilot-D）结果替代现场记录。**

---

## 0. 角色与前置

| 角色 | 职责 | 输出 |
|---|---|---|
| 试点负责人（人类，PROJECT_ADMIN） | 建项目/成员、排期、案件与审批、每日巡检、终期报告 | 名单、案件台账、试点报告 |
| 平台/IT 执行人 | 主机、TLS/域名、S3、Agent 出站网络、备份 | 资源记录、健康探针、备份演练 |
| 安全负责人 | 复核安全口径、确认无越权/数据边界、审查事件 | 安全确认签字 |
| 合规责任人 | E6 数据合规确认与留存/清理 | 合规签字 |
| Agent 接入人 | 2–4 个 Agent（≥2 种 runtime）注册、凭据、心跳与恢复 | Agent 清单、接入耗时记录 |
| 工程观察人 | 答疑、采集证据、不代替参与者操作 | 观察日志 / 问题清单 |

试点范围固定：1 个组织、1 个独立项目、1 类缺陷、1 个受控沙箱仓库；参与者 2–5 名人类 + 2–4 个 Agent；周期为基线采集 3 天 → 运行 10 个工作日 → 收尾 2 天。

---

## 1. T-72h：现场条件与资源配置

逐项在 `pilot-readiness-checklist.md` 责任人栏填写并留痕：

- [ ] **E1 主机/域名/TLS**：确认内网主机与端口；内部 CA 签发证书（或书面确认自签并计划传 `--tls-self-signed-ack`）；DNS 记录；Nginx/网关 TLS 1.2/1.3 与 HSTS。
- [ ] **E2 对象存储**：准备持久化 S3 兼容存储（MinIO/Ceph RGW 等，禁止内存 mock）；独立桶（如 `relayforge-intranet-pilot`）；启用 Versioning；生成隔离 access key；确认浏览器可访问的 HTTPS S3 端点与桶 CORS（允许控制台 origin 的 GET/PUT/HEAD）。
- [ ] **E3/E4 GitHub 与沙箱仓库**（二选一并在签字页标注）：
  - **enabled**：最小权限 GitHub App / fine-grained PAT、webhook secret、allowlist 仅含受控沙箱仓库；沙箱仓库与生产物理隔离并开启分支保护；确认公网可达 webhook 入口或受控反向通道。
  - **disabled**：部署环境不配置 `GITHUB_TOKEN` / `GITHUB_ALLOWED_REPOSITORIES`，`/health/dependencies` 报告 `github=disabled`；确认「人工合并 + 证据留痕」流程与责任人。
- [ ] **E5 人员与 Agent**：确定 2–5 名人类账号及角色（至少 1 名 PROJECT_ADMIN、1 名审批人）；确定 2–4 个 Agent，**至少 2 种 `runtimeType`**（如 python-stdlib / typescript-sdk / 其他真实 Runtime）。
- [ ] **E6 合规**：签署「仅受控沙箱仓库 + 合成/脱敏缺陷，不引入生产数据与真实客户信息」；确定数据留存与清理约定。
- [ ] **E7 出站网络**：每个 Agent 主机验证到部署域名的 HTTPS 出站连通（`curl`/健康检查），确认 Agent 仅出站轮询、无入站监听端口；发放正式 Agent 凭据。

### 1.1 生成密文（在部署主机本机执行）

参考 `deploy/secrets/README.md` 与 `production-deployment.md`：在部署主机用 `openssl rand` 生成 `postgres_password`、`database_url`、`auth_jwt_secret`、`s3_access_key`、`s3_secret_key`、`github_token`、`github_webhook_secret`，写入 `deploy/secrets/*`，`chown 1000:1000 && chmod 440`；不要写入仓库、聊天记录或报告。内网自签证书放 `deploy/certs/fullchain.pem` 与 `privkey.pem`。

---

## 2. T-48h：部署生产栈

按 `production-deployment.md` 执行（隔离目录、独立 Compose project 名、独立卷与端口）：

```bash
docker compose -f docker-compose.prod.yml -p relayforge-pilot up -d --build
```

验证四探针与入口：

```bash
curl -fsS https://<pilot-host>/api/v1/health/live
curl -fsS https://<pilot-host>/api/v1/health/ready
curl -fsS https://<pilot-host>/api/v1/health/dependencies
curl -fsS https://<pilot-host>/api/v1/health/worker
```

期望：`ready` 200（`database=ok`、`migrations=ok`）；`dependencies` 中 `objectStorage={status:"ok", versioning:"Enabled"}`，GitHub 按所选模式为 `ok` 或 `disabled`；控制台 `/` 返回 HTML。

初始化管理员（只做一次，输出不要进入日志/报告）：

```bash
docker compose -f docker-compose.prod.yml -p relayforge-pilot exec api \
  node dist/cli/bootstrap.js --email <admin-email> --password <strong-password> \
  --name "<display>" --org-name "<organization>" --org-slug <org-slug>
```

创建试点组织下的项目（建议 slug `pilot-<team>`）、项目成员与 Agent（在控制台或 API 完成）；角色至少包含 `PROJECT_ADMIN`、审批/审核角色与观察角色。**不要**把试点项目与生产项目混用。

配置可观测性（`deploy/observability/`）：Prometheus 加载 13 条告警规则，确认全部 `health=ok`、目标 `relayforge-collector=up`；确认告警接受人或值班渠道已接通（`ops-runbook.md`）。

---

## 3. T-24h：预检与启动判定

```bash
# 标准 profile（严格 TLS；适用于有受信证书的部署）
node scripts/pilot/preflight.mjs \
  --base-url https://<pilot-host>/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <sandbox-org>/<sandbox-repo> \
  --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --out docs/development/pilot/preflight.json

# 内网 profile（自签证书和/或禁用 GitHub 时必须显式 ack）
GITHUB_TOKEN=... GITHUB_WEBHOOK_SECRET=... PILOT_REPO=<sandbox-org>/<sandbox-repo> \
CONSOLE_BASE_URL=https://<pilot-host> \
node scripts/pilot/preflight.mjs --profile intranet \
  --base-url https://<pilot-host>/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <sandbox-org>/<sandbox-repo> \
  --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --tls-self-signed-ack [--github-disabled-ack] \
  --out docs/development/pilot/preflight.json
```

要求：退出码 0、`summary.fail=0`、`summary.manual=0`、`summary.readyToStart=true`。存在 FAIL 或 MANUAL 时按 `pilot-preflight.md` 处理；`gitHub-disabled` 模式下 E3 必须为 PASS（含 `manualMergeAcknowledged=true`）。

**启动门禁检查（全部为「是」才能进入 §4）**：

- [ ] `preflight.json` 为上述 profile 且 `readyToStart=true`
- [ ] `intranet-pilot-start-standard.md` §3 责任人签字齐备（S1–S6）
- [ ] 合规签字与数据清理约定已归档
- [ ] 安全复核报告与威胁模型已覆盖当前基线（见 `security-regression-report.md`）
- [ ] 备份恢复演练在当前部署主机通过：`node scripts/backup-restore-drill.mjs`（或按 `ops-runbook.md` 的 `pg_dump` 恢复校验）
- [ ] 试点窗口、案件样本量（≥5 个 DefectCase，其中 ≥2 个 CONFIRMED 并走完修复-验证-审批-合并/留痕）与每日值班人已确定

---

## 4. P7-1：基线采集（3 天）

1. 记录试点开始时刻 `PILOT_START`（UTC 时间戳，精确到秒）与部署提交 SHA、环境版本（Node/pnpm/PG/S3/Agent Runtime）。
2. 在**不产生试点案件**的前提下，用试点项目生成基线 KPI 报告（窗口取试点开始前 30 天或项目创建以来）：

```bash
KPI_DATABASE_URL="postgresql://<user>:<pass>@<host>:5432/<db>" \
pnpm kpi:report -- \
  --project <project-uuid> \
  --since <PILOT_START-30d> --until "$PILOT_START" \
  --out-dir docs/development/pilot/baseline
```

3. 把生成的 `kpi-report-<stamp>.json` / `.md` 归档到试点证据目录；确认 15 项指标齐全、无越权事件（`cross_project_unauthorized_events=0`）。若某项为 `no_data`，在报告中保留 `no_data` 并说明原因，不构造样本。
4. 记录基线期部署健康：四探针、13 条告警规则状态、DLQ=0。

---

## 5. P7-2：运行（10 个工作日）

### 5.1 每日开跑前检查（建议 10 分钟）

```bash
curl -fsS https://<pilot-host>/api/v1/health/ready
curl -fsS https://<pilot-host>/api/v1/health/dependencies
curl -fsS https://<pilot-host>/api/v1/health/worker
# Prometheus 告警状态（按部署地址替换）
curl -fsS http://<prom-host>:9090/api/v1/alerts
```

- [ ] `health/worker` 为 `ok`（`outbox.pending` / `inbox.pending` 不持续增长，`oldestPendingAge` 正常）
- [ ] 13 条规则 `health=ok`；活动告警已分派并记录处置
- [ ] DLQ 为 0，或已按 `ops-runbook.md` 处置并登记

### 5.2 案件执行与记录

每个案件按 `phase7-pilot-plan.md` §4 的 10 步端到端流程执行；在试点台账中记录：

| 字段 | 说明 |
|---|---|
| 案件 ID / 类型 | `DefectCase` ID；缺陷类型（试点只选 1 类） |
| 参与主体 | 创建/定性/修复/验证/审批的人类与 Agent（含 Runtime 类型） |
| 证据 | Artifact 数量与 SHA-256、工件 ID、时间线 |
| 定性 | `CONFIRMED` / `NOT_A_DEFECT` / `DUPLICATE` + 理由与引用证据 |
| 补丁与验证 | PatchProposal 状态、VerificationRun 结果（FAILED/SUPERSEDED/PASSED） |
| 审批与合并 | Decision 结果（APPROVED/REJECTED/EXPIRED）、合并状态；**disabled 模式记「人工合并+留痕位置/人/时间」** |
| 耗时与人工介入 | 端到端耗时；人工介入次数/原因 |
| 问题 | 阻塞点、缺陷、待办（按 P1/P2 标注） |

样本下限：≥5 个 DefectCase，其中 ≥2 个 `CONFIRMED` 并完成修复-验证-审批-合并（或 disabled 模式下的合并留痕），≥1 个 `NOT_A_DEFECT` 或 `DUPLICATE`。

### 5.3 受控故障演练（运行期内至少 1 次，建议第 5–7 天）

| 演练 | 操作 | 期望记录 |
|---|---|---|
| Worker 重启 | 重启 Worker 容器/进程（或 `kill -9` 后拉起）并让用户继续操作 | 指令/消息不丢失；`/health/worker` 恢复；恢复耗时；无重复副作用 |
| Agent 离线 | 停 1 个 Agent 进程 15–30 分钟后再启动 | presence 变为离线并恢复；Inbox 补处理；期间任务不被错误定性 |
| 对象存储瞬时失败 | 临时断开 S3 端点/停止 MinIO 后恢复 | 上传/下载被拒绝并 fail-closed；恢复后上传下载 sha256 一致；无已 AVAILABLE 工件被覆盖 |
| GitHub 限流/不可用（enabled 模式） | 阻断或限流 GitHub API 后触发 sync | 返回 502 且不发布 success；`RelayForgeGitHubRateLimited` 告警按规则触发；恢复后 sync 成功 |
| 告警首次增量 | 观察任一一次性失败/限流事件后的告警 | 零值预注册生效，首次增量即 firing；记录告警名与时间 |
| 故障恢复率样本 | 观察 Worker/Delivery 重试记录（或按平台演练流程制造一次真实短暂投递失败） | KPI #13 有真实样本（`attempt_count>1` 后恢复），死信=0；不得伪造计数 |

演练后检查审计、DLQ 与数据一致性，并把结果写入运行日志。

### 5.4 第 5 天中期回顾

检查：KPI 是否有大量 `no_data`（数据未产生而非通过）；告警是否噪声过多；参与者是否遇阻；是否需要调整阈值或补充说明。记录调整理由与时间，**不改产品口径来美化结果**。

---

## 6. P7-3：收尾评估（2 天）

1. 记录试点结束时刻 `PILOT_END`（UTC），停止产生新案件并排空队列（确认 `/health/worker` 无积压）。
2. 终期 KPI 对比：

```bash
KPI_DATABASE_URL="postgresql://<user>:<pass>@<host>:5432/<db>" \
pnpm kpi:report -- \
  --project <project-uuid> \
  --since "$PILOT_START" --until "$PILOT_END" \
  --baseline docs/development/pilot/baseline/kpi-report-<stamp>.json \
  --out-dir docs/development/pilot/endline \
  --fail-on-violations
```

3. 抽样 ≥3 个案件核对：定性是否有证据、证据工件是否 AVAILABLE 且 SHA 可校验、审批是否人类专属、合并是否在授权快照之后、无重复/绕过审批。
4. 按 `phase7-pilot-plan.md` §9 模板写 `docs/development/pilot/pilot-report-<date>.md`，填写 KPI 基线/终期对比表（含分母与窗口）、故障演练、参与者反馈与未解决问题清单。
5. 按 §7 成功/退出标准逐条判定；把发现的问题排入下一迭代并归档。
6. 数据清理按合规约定执行（保留必要审计/报告证据，删除密钥与临时日志；如删除数据库须先完成备份并抽样校验——参考 `ops-runbook.md`）。

---

## 7. 终止/暂停与回滚

出现以下任一情况立即暂停试点并通知工程/安全负责人：未授权合并或成功越权访问、AVAILABLE 工件被覆盖/删除、数据丢失且恢复失败、影响试点范围以外的系统或人员、合规边界被破坏。

回滚步骤：

1. 停止新案件与 Agent（保留进程/数据库快照与日志证据）；
2. `docker compose -p relayforge-pilot down`（**不要加 `-v`**，先保留卷以便取证；是否删卷由安全/合规负责人确认并先做备份）；
3. 撤销试点 Agent 凭据与临时 token；
4. 记录事故时间线、影响范围、根因与后续动作，提交安全复核。

---

## 8. 证据归档约定

建议目录（不提交密钥）：

```text
docs/development/pilot/
  preflight.json                  # 预检输出（§3）
  baseline/                       # P7-1 基线 KPI
  endline/                        # P7-3 终期 KPI
  run-log-<date>.md               # 每日巡检与事件
  fault-drill-<date>.md           # 受控故障演练记录
  events/                         # 审计导出、告警截图、探针输出（脱敏）
  pilot-report-<date>.md          # 终期报告
```

每条证据保留：时间（UTC）、执行人、命令/操作、原始输出摘要、关联案件/决策/审计 ID、结论。不得把密钥、访问令牌、真实客户数据写入证据。

---

## 9. 常见问题速查

| 现象 | 排查 |
|---|---|
| `preflight` E1 FAIL（证书） | 是否用了 `--profile intranet --tls-self-signed-ack`；证书是否被代理/网关替换；HSTS 头是否被剥离 |
| E2 FAIL Versioning | 桶是否开启 Versioning；`/health/dependencies` 是否返回 `versioning=Enabled`；是否用了 mock 存储 |
| E3 FAIL | enabled 模式核对部署 `GITHUB_TOKEN`/`GITHUB_ALLOWED_REPOSITORIES` 与出站网络；disabled 模式核对部署确为 `github=disabled` 且传 `--github-disabled-ack` |
| E5/E7 FAIL | `--project` 是否正确、预检 token 权限是否足够（需可读项目成员与 Agent）；Agent 是否在线（心跳窗口=间隔×2） |
| `/health/worker` 长期 degraded | 查看 `inbox.pending`/`oldestPendingAge`、Agent 是否停止轮询、Worker 是否存活；参考 `ops-runbook.md` |
| 告警首次未触发 | 确认部署包含零值预注册（`ALERT_COUNTER_PRIMES`）且 `increase()` 所需 counter/label 有 0 基线样点；查看 `tests/unit/metrics-alert-priming.test.ts` 与 `observability-closure-report.md` |
| 审计/证据核对 | 用控制台「审计日志」「证据工件」或 `kpi-report` 的 audit 指标；关键动作见 `phase7-pilot-plan.md` §4 |

---

## 10. 交付物清单（试点结束时）

- [ ] `preflight.json`（`readyToStart=true`）与签字页
- [ ] 基线/终期 KPI 报告（JSON + Markdown）
- [ ] 试点报告（按模板）
- [ ] 案件台账、故障演练记录、每日巡检记录、事件与审计导出
- [ ] 参与者反馈与问题清单（P1/P2 排期）
- [ ] 结论：是否达到成功标准；是否提前终止及原因；下一迭代建议
