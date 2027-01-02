# RelayForge 内网试点启动标准（Intranet Pilot Start Standard）

> 日期：2027-01-02｜适用基线：`main` @ 本轮交付提交（见文末签署与 `CHANGELOG.md`）
> 定位：在**公司自有内网/局域网主机**上部署 RelayForge 生产 Compose 栈，由 2–5 名真实人类成员与 2–4 个异构 Agent 参与 Phase 7 受控试点（1 个项目 / 1 类缺陷 / 1 个受控沙箱仓库）。
> 关联：`phase7-pilot-plan.md`、`pilot-readiness-checklist.md`、`pilot-execution-handbook.md`、`pilot-preflight.md`、`security-regression-report.md`、`production-deployment.md`。
> **表述纪律**：本文件定义「内网试点可启动」的判定标准。工程侧门槛（§2）已全部有自动化证据；现场门槛（§3）必须由内网责任人在目标环境执行并由 `preflight.json` 判定，**不得用本地替代试点（Pilot-D）或本地内网等价演练冒充现场条件已满足**。

---

## 1. 标准定义

内网试点启动 = **工程侧门槛（A）全部达成 + 现场门槛（B）全部 PASS/确认 + 预检 `readyToStart=true`**。缺任一项只能做桌面演练或本地替代演练，不启动真实内网试点。

**安全底线不降级**：HTTPS 必须启用且校验证书（内部受信 CA 优先），HSTS 必须存在；S3 兼容存储必须持久化并启用 Versioning；权限、人工审批、审计、不可变工件与 fail-closed 语义不放宽。内网环境只允许以下两类**显式且留痕**的差异：

| 差异 | 适用条件 | 显式确认 | 影响与边界 |
|---|---|---|---|
| 内网自签证书 | 内网无受信 CA 可用 | `--profile intranet --tls-self-signed-ack` | 仍要求 HTTPS + HSTS + `/health/ready` 200；`strict` 默认行为不变；`preflight.json` 记录 `tlsPolicy` 与 ack 标记 |
| 禁用 GitHub 集成 | 内网无法访问 GitHub API / 无公网 Webhook 入口 | `--profile intranet --github-disabled-ack`，且部署 `/health/dependencies` 必须报告 `github=disabled` | 平台内审批与合并授权仍成立，但不发布 commit status、不自动合并；补丁合并须在受控沙箱仓库人工执行并留存证据。**该模式不得宣称「自动合并闭环」** |

---

## 2. 工程侧门槛（自动复核，当前全部达成 ✅）

| ID | 门槛 | 验收标准 | 证据（2027-01-02） | 状态 |
|---|---|---|---|---|
| **IS-1** | 全量基线可复现 | 干净环境 `pnpm check`、`pnpm build`、`pnpm test:ci`（0 failed / 0 skipped）、`pnpm test:migration`、`pnpm check:audit` 全部通过；覆盖率不低于门槛 | 本轮最终验证（2027-01-02，隔离 PostgreSQL 16）：`pnpm check` 全过；`test:ci` **104 文件 / 481 条 / 0 failed / 0 skipped**（lines 93.52% / stmts 92.25% / funcs 97.99% / branches 83.90%）；`test:migration` 13 迁移 / 44 表 / 51 权限 / 5 角色 / 104 授权映射幂等；`check:audit` 0 漏洞；`test:arch` 10 rules / 246 源文件；`check:authz` 140 路由（9 公开 / 131 受保护）；`check:api-docs` 140 operations | ✅ |
| **IS-2** | 安全复核覆盖当前基线 | 非实现方独立复核当前 `main`（含 E2/E3/E4/F3/H1–H3 与本轮改动），Critical/High 零遗留；T-13/T-14 状态与对外口径在报告中重签 | `security-regression-report.md` 再复核签署节（基线提交 SHA 见签署记录）；`threat-model-v0.1.md` T-13/T-14 更新 | ✅ |
| **IS-3** | 可靠性与故障恢复 | 多 Worker/Fencing 2/4/8 矩阵通过；审批等待崩溃三路径通过；故障恢复率 KPI 有真实可验证样本 | `reliability-closure-report.md`（12/12 阶段、三路径各 16/16）；Pilot-D 复跑 `fault_recovery_rate=100% (1/1)`，样本来自受控瞬时 Inbox 写入失败后退避重试恢复 | ✅ |
| **IS-4** | 可观测性与告警 | 13 条告警规则加载且 `health=ok`；`increase()` 告警零值预注册，首次真实增量即 firing；OTLP traces/logs 与 Prometheus 可查 | `observability-closure-report.md`、`tests/unit/metrics-alert-priming.test.ts`；Pilot-D 复跑活动告警 `RelayForgeGitHubRateLimited` 与 `RelayForgeVerificationFailures` 均在首次增量后 firing | ✅ |
| **IS-5** | KPI 口径与样本 | schema 1.1 共 15 项；耗时以秒显示不再为 0 h；完成率拆分；无样本输出 `no_data`；试点窗口能产生基线/终期对比 | `kpi-metrics.md`、`tests/integration/kpi-report.integration.test.ts`；`pilot/pilot-kpi.{json,md}`（Pilot-D 复跑：15 项、故障恢复率 100% 1/1、平均协作耗时 1.96 s） | ✅ |
| **IS-6** | 内网部署与预检 | 生产 Compose + TLS + 内网 S3（Versioning）+ 备份恢复路径验证；`preflight.mjs` 支持 `standard` / `intranet` 两种 profile，含自动单测与本地内网等价演练 | `nas-deployment-smoke-report.md`（四探针 200/TLS/备份恢复 44 表 0 差异）；`pilot-preflight.md`（9 条单测、内网演练 7/7 PASS 与两项负向对照）；`pilot/intranet-preflight-rehearsal.json` | ✅ |
| **IS-7** | 试点执行包 | 提供可操作的内网试点执行手册、预检命令、KPI 基线/终期命令、故障演练清单、证据归档约定、停止/回滚条件与签字页 | `pilot-execution-handbook.md`、`pilot-readiness-checklist.md`、`phase7-pilot-plan.md`、`pilot-test-plan.md` | ✅ |

> IS-1 的数字以本轮最终 `pnpm test:ci` 为准（104 文件 / 481 条；本轮在既有 `tests/unit/preflight.test.ts` 新增 1 条，未新增测试文件）；若后续提交变更测试或实现，需重跑并更新本表。

---

## 3. 现场启动门槛（由内网责任人执行 ⬜；`preflight` 判定）

| ID | 条件 | 现场验收标准（必须逐项满足） | 责任人 | 证据 | 当前状态 |
|---|---|---|---|---|---|
| **S1 / E1** | 内网主机与 HTTPS 入口 | 内网 DNS 可解析、端口可达；TLS 由公司受信 CA 签发（或书面确认使用自签并传 `--tls-self-signed-ack`）；`/api/v1/health/ready` 200 且响应含 `Strict-Transport-Security`；浏览器无 Mixed Content | 公司 IT / 平台 | `preflight.json` E1 PASS + 证书链/主机记录 | ⬜ 现场待填 |
| **S2 / E2** | 内网 S3 兼容存储 | 独立桶、持久化存储（MinIO/Ceph RGW 等，不得用内存 mock）、Versioning=Enabled、隔离凭据、浏览器可达的 HTTPS 端点与桶 CORS；`/health/dependencies` 报告 `objectStorage.status=ok` 且 `versioning=Enabled` | 公司 IT / 存储 | `preflight.json` E2 PASS + 桶策略截图/配置 | ⬜ 现场待填 |
| **S3 / E3+E4** | GitHub 接入与受控沙箱仓库 | 二选一：**enabled**（最小权限凭据 + webhook secret + `CONSOLE_BASE_URL` + `/health/dependencies` `github=ok` + 受控沙箱仓库与参与者白名单）；或 **disabled**（部署报告 `github=disabled` + 书面确认 `--github-disabled-ack` + 人工合并流程与留痕责任人）。仓库不得指向生产仓库 `wx4766/relayforge` | 公司 IT + 试点负责人 | `preflight.json` E3/E4 PASS + 分支保护/白名单或人工合并流程签字 | ⬜ 现场待填 |
| **S4 / E5** | 参与者名单 | 项目 ACTIVE 人类成员 2–5 名（至少 1 名 PROJECT_ADMIN、1 名审批人），ACTIVE Agent 2–4 个且 `runtimeType` 至少 2 种；角色与账号已发放 | 试点负责人 | `preflight.json` E5 PASS + 名单/角色表 | ⬜ 现场待填 |
| **S5 / E6** | 数据合规确认 | 书面确认仅使用受控沙箱仓库与合成/脱敏缺陷，不引入生产数据、真实客户信息或真实业务日志；数据留存与清理约定已确认 | 合规责任人 | 合规签字页 + `--compliance-ack` + `preflight.json` E6 PASS | ⬜ 现场待填 |
| **S6 / E7** | Agent 运行环境 | 每个 Agent 主机可 HTTPS 出站访问部署地址（仅出站轮询、无入站监听端口）；正式 Agent 凭据已发放；`presence.online=true`；断线后能自动恢复轮询 | 公司 IT + Agent 接入人 | `preflight.json` E7 PASS + 出站连通测试记录 | ⬜ 现场待填 |

> 当前仓库与沙箱无法访问公司真实内网、真实人员与真实合规签字人，因此 §3 全部保持 ⬜ 待现场填写；`pilot/intranet-preflight-rehearsal.json` 是**本地等价演练**（本地生产构建 + nginx 自签 TLS + s3mock + GitHub 桩 + 3 个本地 Agent），只证明工具与流程可用，**不代表 S1–S6 已满足**。

---

## 4. 启动判定命令

```bash
# 标准 profile（严格证书校验；适用于有受信证书与 GitHub 的部署）
node scripts/pilot/preflight.mjs \
  --base-url https://pilot.intra.example.com/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <org>/<sandbox-repo> --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --out docs/development/pilot/preflight.json

# 内网 profile（仅当需要自签 ack 和/或禁用 GitHub 时）
GITHUB_TOKEN=... GITHUB_WEBHOOK_SECRET=... PILOT_REPO=<org>/<sandbox-repo> \
CONSOLE_BASE_URL=https://pilot.intra.local \
node scripts/pilot/preflight.mjs --profile intranet \
  --base-url https://pilot.intra.local/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <org>/<sandbox-repo> --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --tls-self-signed-ack [--github-disabled-ack] \
  --out docs/development/pilot/preflight.json
```

**启动判据（与脚本退出码一致）**

1. 命令退出码 `0`；
2. `preflight.json` 的 `summary` 中 `fail=0`、`manual=0`、`readyToStart=true`（`schemaVersion: 1.1`，含 `profile` 与 `tlsPolicy`）；
3. §3 责任人签字页齐备，`--sandbox-ack`、`--compliance-ack`（以及内网差异 ack）与责任人一致；
4. P7-1 基线 KPI 报告已生成并归档（见 `pilot-execution-handbook.md` §5）。

任一条件不满足即不得启动。外部条件或参与者变更（证书/域名、S3、GitHub 模式、人员、Agent 运行时）后必须重跑预检。

---

## 5. 与「标准真实试点」的关系

- 本标准的 `standard` profile 等价于 `phase7-pilot-plan.md` 的 E1–E7 严格门禁。
- `intranet` profile 仅对 §1 两类内网差异做**显式留痕**的适配，不改变产品权限、审批、审计与数据完整性约束。
- 仍不宣称：ACK 跨领域独立复用（需 §12.1 Gate 与独立复核）、异构 Agent 互操作（需 §12.2 Gate 与 F2 真实凭据）、生产 SLA 或已通过真实企业试点。
- 无 GitHub 自动回写模式下的试点范围：可以完成缺陷定性、协作、补丁提案、独立验证、人工审批与合并授权；合并动作与结果需按人工流程留痕，终期评估报告须明确标注「未启用自动合并」。

---

## 6. 签署

| 角色 | 结论 | 签字 / 日期 |
|---|---|---|
| 工程实现方（AI） | 工程侧 IS-1–IS-7 已完成并自验；现场项不代签 | 2027-01-02（见本轮提交与 `CHANGELOG.md`） |
| 试点项目负责人（人类） | 现场 S1–S6 与启动窗口确认 | __________ |
| 平台 / IT 负责人（人类） | 主机、TLS、内网 S3、Agent 出站确认 | __________ |
| 安全负责人（人类） | 安全复核签署与口径确认 | __________ |
| 合规负责人（人类） | E6 数据边界确认 | __________ |
