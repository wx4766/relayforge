# RelayForge 内网受控试点指导文档

> 版本：v1.0（2027-01-02）｜适用项目：RelayForge v0.1.0（Apache-2.0）｜面向：内网 AI / 平台团队与试点相关责任人
> 定位：一份可独立阅读、直接用于启动决策与执行的指导文档；配套附件见 §12。
> 表述纪律：本文所有「已验证」均指发生在沙箱或隔离环境的验证，**不代表已完成内网现场验证**；现场条件以实际执行的预检 `preflight.json` 为准。

---

## 1. 一页结论（TL;DR）

- **做什么**：在贵方指定的内网主机上，部署 RelayForge 生产 Compose 栈，由 2–5 名真实人类与 2–4 个异构 Agent 参与一次 Phase 7 受控试点。
- **范围**：1 个项目、1 类缺陷、1 个受控沙箱仓库，周期约 2 周；不接生产库、不接生产仓库。
- **数据**：仅使用合成或脱敏缺陷，不引入生产数据、真实客户信息或真实业务日志，由合规责任人书面确认。
- **控制权**：主机、网络、数据、人员与终止权全部在贵方；预检 `readyToStart=true` 才开工；任何阶段可单方面终止。
- **退出**：`docker compose -p relayforge-pilot down`（不带 `-v`）即停容器，数据卷按贵方要求保留或销毁。
- **授权**：Apache License 2.0（允许商用、修改、私有部署、再分发；非 copyleft；含专利授权；需保留版权与许可声明、不授予商标权）；项目由作者本人原创并持有版权，可出具书面授权确认。

---

## 2. 项目是什么

RelayForge 是一个「受治理的人机协作平台」：连接异构 Agent 与人类成员，提供受治理的通信、任务协作、证据交接、执行追踪与人类决策。首发领域包为缺陷协同处理（DefectCase：提出 → 定性 → 根因 → 补丁 → 独立验证 → 审批 → 合并授权），并附带 IT Incident 领域包与最小独立 Host 示例。

- 技术栈：TypeScript / NestJS / PostgreSQL / S3 兼容对象存储 / Docker Compose / Prometheus + OpenTelemetry。
- 仓库：<https://github.com/wx4766/relayforge>（public）；版本 v0.1.0；协议 Apache-2.0。

---

## 3. 试点的范围、目标与成功标准

### 3.1 范围

| 项 | 约定 |
|---|---|
| 项目数 | 1 个 |
| 缺陷类型 | 1 类（建议选取低风险、易复现的合成缺陷） |
| 代码仓库 | 1 个受控沙箱仓库（不得指向生产仓库） |
| 人类成员 | 2–5 名（至少 1 名 PROJECT_ADMIN、1 名审批人） |
| Agent | 2–4 个，`runtimeType` 至少 2 种（`presence.online=true`） |
| 周期 | 约 2 周（P7-1 基线 → P7-2 日常执行 → P7-3 收尾） |
| 部署环境 | 贵方内网主机，Docker Compose 全栈，HTTPS 入口 |

### 3.2 目标

1. 验证「人类 + 多 Agent 协作处理缺陷」能否在**有审批、有证据链、有审计**的前提下端到端跑通。
2. 产出可复用的 Agent 接入与协作规范草案（供贵方后续自用）。
3. 用统一 KPI 口径（15 项）给出一次基线，作为是否扩大范围的依据。

### 3.3 成功标准（试点结束评审）

- 核心流程在 2 周内跑通至少 3 个缺陷案件（含 1 个完整闭环：定性 → 补丁 → 验证 → 审批）。
- 预检 `preflight.json` 的 `fail=0`、`manual=0`、`readyToStart=true`，且过程未出现权限越界（越权计数为 0）。
- 审计记录完整可追溯（关键动作无缺失）。
- 无生产数据、无生产仓库、无未授权外部连接。
- 试点期不出现 Critical/High 安全事件。

### 3.4 不做什么（明确排除）

- 不替换贵方现有平台，不接入生产系统、生产数据库、生产代码仓库。
- 不引入真实客户数据、真实员工个人信息或真实业务日志。
- 不做性能 SLA 承诺（KPI 分母多为个位数，只作试点信号）。
- 不使用「自动合并闭环」「异构 Agent 互操作已全面验证」等对外表述（见 §10 边界）。

---

## 4. 三个核心顾虑的回答

### 4.1 「项目太新、没被真实验证过」

事实：项目为 v0.1.0，此前的验证发生在沙箱/隔离环境，尚未在真实内网运行。以下为**已经发生的真实验证**（可复现、材料可发）：

| 验证项 | 结果 |
|---|---|
| 真实组件 | PostgreSQL 16、真实 S3 兼容存储（Versioning=Enabled）、真实 GitHub API 与公网 Webhook、真实 Chromium 端到端 |
| 真实负载 | 100 个 Agent 并发，12,200 次投递，0 死信，17/17 正确性检查通过 |
| 真实故障注入 | Worker SIGKILL、Agent 离线、S3 中断、GitHub 429/503、瞬时 Inbox 写入失败，均按预期降级/恢复并留痕 |
| 真实部署与恢复 | 生产镜像 552 MB + TLS（1.2/1.3）+ 备份→恢复→逐表校验，44 表 0 差异 |
| 质量基线 | 104 个测试文件 / 481 条测试，0 失败 0 跳过，行覆盖 93.52%；依赖漏洞 0；140 条 API 路由中 131 条受保护；GitHub Actions 6 个 job 真实运行 |
| 发布物 | v0.1.0 含镜像、SBOM 与 cosign 签名 |
| 安全复核 | 由未参与实现的审查方签署，Critical/High 0（审查方为 AI 审查代理，非第三方审计机构，如实说明） |

**尚未验证**：真实内网主机与网络策略、真实人员长期使用、多组织并发、异构 Agent 互操作（F2 未完成）、真实云厂商 S3（仅验证了 S3 兼容网关）。缺口恰好是「贵方的内网现场」，只能靠一次最小试点补齐。

### 4.2 「只有一个开发者」

这是事实，不作辩解。提供的是「可退出、可接管」兜底：

- 协议与栈：Apache-2.0，标准 PostgreSQL / S3 / Docker，无私有云依赖、无厂商锁定。
- 可自持：代码、迁移脚本、部署文件、执行手册、运维手册、备份恢复脚本齐全；即使作者停止维护，贵方可 fork 自行维护，不存在「必须找作者」的环节。
- 风险敞口被范围锁死：2 周、沙箱仓库、不接生产；最坏结果是 `docker compose -p relayforge-pilot down`，容器即停。
- 决定权在贵方：试点结束评审，继续或停止由贵方决定。

### 4.3 「开源协议影响商用」

- 仓库根目录 `LICENSE` 为 Apache License 2.0；`package.json` 与 README 均标注 Apache-2.0。
- Apache-2.0 允许商用、修改、私有部署与再分发，含明确的专利授权条款；非 copyleft，不要求贵方开源自有代码，不传染专有系统。
- 义务：保留版权与许可声明、对修改文件作标注；不授予商标使用权。
- 项目由作者本人原创并持有版权。如贵方法务需要，可出具《版权归属与授权确认》书面说明，并配合审阅 LICENSE、依赖清单与 SBOM；建议先过法务再决定。

---

## 5. 角色与责任

| 角色 | 责任 | 由谁承担 |
|---|---|---|
| 试点批准人 | 批准试点范围、资源与终止；决定是否继续 | 贵方内网 AI / 平台负责人 |
| IT / 平台 | 主机、DNS、TLS、S3、网络策略、凭据发放与回收 | 贵方 IT / 平台团队 |
| 合规 / 安全 | 数据合规确认（`--compliance-ack`）、协议与授权审阅 | 贵方合规 / 安全责任人 |
| 试点负责人 | 组织执行、预检、KPI 采集、证据归档、周报 | 贵方指定（1 名） |
| 项目方（作者） | 部署支持、答疑、缺陷修复；不接触贵方生产数据 | RelayForge 作者 |

---

## 6. 部署架构、网络与数据边界

### 6.1 组件

PostgreSQL 16 / S3 兼容对象存储（启用 Versioning）/ API / Worker / TLS 入口（nginx）/ 可选 Prometheus + OTLP Collector。全部以 Docker Compose 运行，单机可承载试点规模。

### 6.2 网络边界

- 仅暴露 HTTPS 入口（443）；数据库、对象存储、内部服务不出主机。
- Agent **只做 HTTPS 出站轮询，不开放任何入站端口**。
- 内网无受信 CA 时，可显式确认使用自签证书（`--tls-self-signed-ack`），但仍强制 HTTPS + HSTS + `/health/ready` 返回 200。
- 默认**不访问 GitHub**：使用禁用模式（`--profile intranet --github-disabled-ack`）时，不发布 commit status、不自动合并、不连 GitHub；补丁合并在受控沙箱仓库由人执行并留痕。

### 6.3 数据边界

- 仅合成/脱敏缺陷，不引入生产数据、真实客户信息、真实业务日志。
- 数据留在贵方内网主机与贵方 S3；备份与归档位置由贵方指定。
- 未经贵方同意，不向任何外部端点发送业务数据或日志（OTLP/Prometheus 均为内网部署）。
- 合规确认以书面签字 + `--compliance-ack` 留痕。

### 6.4 安全与权限

- 所有 Agent 均为受治理身份，写操作、合并、审批必须人类审批；权限由平台策略统一判定，Agent 不能自提权；能力选择端点仅人类可用。
- 审计覆盖关键动作，试点复跑中审计覆盖 128/128、越权 0。
- 凭据按最小权限发放，试点结束统一回收/轮换。

---

## 7. 启动前准备清单

### 7.1 T-72h（资源与合规）

- [ ] 确定内网主机（CPU/内存/磁盘与备份空间）、域名与 DNS。
- [ ] 确认 TLS 方案：受信 CA 或自签（勾选自签则需 `--tls-self-signed-ack`）。
- [ ] 准备 S3 兼容存储：独立桶、持久化、Versioning=Enabled、隔离凭据与 CORS。
- [ ] 确定 GitHub 模式：启用（最小权限凭据 + webhook secret + 受控沙箱仓库）或禁用（`--github-disabled-ack`）。
- [ ] 确定参与者名单与角色：2–5 名人类（含 PROJECT_ADMIN 与审批人）、2–4 个 Agent（≥2 种 runtime）。
- [ ] 合规责任人签署数据合规确认。
- [ ] 生成部署所需密文/密钥（数据库、S3、会话、Webhook 等，按手册生成，不入库、不入聊天）。

### 7.2 T-48h（部署与基础验证）

- [ ] 按《试点执行手册》§2 与 `production-deployment.md` 启动 Compose 栈（`docker compose -p relayforge-pilot ... up -d`）。
- [ ] 执行数据库迁移（幂等），引导管理员账号与试点项目/成员。
- [ ] 验证四探针：`/health/ready`、`/health/dependencies`、依赖项状态（`objectStorage.status=ok`、`versioning=Enabled`；GitHub 模式对应 `ok` 或 `disabled`）。
- [ ] 浏览器访问控制台，确认无 Mixed Content、无控制台报错。
- [ ] 核对：Agent 仅出站、无入站监听端口。

### 7.3 T-24h（预检与门禁）

- [ ] 运行预检（命令见 §8.1），导出 `preflight.json`。
- [ ] 确认 `summary`：`fail=0`、`manual=0`、`readyToStart=true`（schema 1.1，含 `profile` 与 `tlsPolicy`）。
- [ ] 确认 §8.2 的 S1–S6 证据齐备、责任人签字。
- [ ] 确认终止/回滚负责人已指定、联络方式已互换。

---

## 8. 启动判定

### 8.1 预检命令

```bash
# 标准 profile（受信证书 + GitHub 可用）
node scripts/pilot/preflight.mjs \
  --base-url https://pilot.intra.example.com/api/v1 \
  --api-token "$PILOT_PREFLIGHT_TOKEN" \
  --repo <org>/<sandbox-repo> --project <project-uuid> \
  --sandbox-ack --compliance-ack \
  --out docs/development/pilot/preflight.json

# 内网 profile（自签和/或禁用 GitHub 时）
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

**启动判据（全部满足才开工）**：命令退出码 0；`preflight.json` 的 `fail=0`、`manual=0`、`readyToStart=true`；§7.3 证据与签字齐备；P7-1 基线 KPI 报告已生成并归档。外部条件（证书/域名、S3、GitHub 模式、人员、Agent 运行时）变更后必须重跑预检。

### 8.2 现场门槛（S1–S6 / E1–E7）

| ID | 条件 | 验收标准（必须逐项满足） | 责任人 | 证据 |
|---|---|---|---|---|
| S1 / E1 | 内网主机与 HTTPS 入口 | DNS 可解析、端口可达；受信 CA 签发或书面确认自签；`/api/v1/health/ready` 200 且含 `Strict-Transport-Security`；无 Mixed Content | IT / 平台 | `preflight.json` E1 PASS + 证书链/主机记录 |
| S2 / E2 | 内网 S3 兼容存储 | 独立桶、持久化（非内存 mock）、Versioning=Enabled、隔离凭据、HTTPS 端点与 CORS；`/health/dependencies` 报 `objectStorage.status=ok` 且 `versioning=Enabled` | IT / 存储 | `preflight.json` E2 PASS + 桶配置 |
| S3 / E3+E4 | GitHub 接入与受控沙箱仓库 | 二选一：enabled（最小权限凭据 + webhook secret + `github=ok` + 沙箱仓库与参与者白名单）；或 disabled（部署报 `github=disabled` + 书面确认 `--github-disabled-ack` + 人工合并流程与留痕责任人）。仓库不得指向生产仓库 | IT + 试点负责人 | `preflight.json` E3/E4 PASS + 分支保护/白名单或人工合并流程签字 |
| S4 / E5 | 参与者名单 | 项目 ACTIVE 人类成员 2–5 名（含 PROJECT_ADMIN、审批人）；ACTIVE Agent 2–4 个且 `runtimeType` ≥2 种；账号与角色已发放 | 试点负责人 | `preflight.json` E5 PASS + 名单/角色表 |
| S5 / E6 | 数据合规确认 | 书面确认仅用受控沙箱仓库与合成/脱敏缺陷，不引入生产数据、真实客户信息或真实业务日志；留存与清理约定已确认 | 合规责任人 | 合规签字页 + `--compliance-ack` + `preflight.json` E6 PASS |
| S6 / E7 | Agent 运行环境 | 各 Agent 主机可 HTTPS 出站访问部署地址（仅出站、无入站监听）；正式凭据已发放；`presence.online=true`；断线可自动恢复 | IT + Agent 接入人 | `preflight.json` E7 PASS + 出站连通测试记录 |

### 8.3 工程侧门槛（已完成，供复核）

| ID | 门槛 | 证据 |
|---|---|---|
| IS-1 | 全量基线可复现 | `pnpm check`、`build`、`test:ci`（104 文件 / 481 条 / 0 失败 0 跳过 / lines 93.52%）、`test:migration`（13 迁移 / 44 表）、`check:audit` 0 漏洞 |
| IS-2 | 安全复核覆盖当前基线 | `security-regression-report.md`（Critical/High 0；审查方为 AI 审查代理，非第三方审计） |
| IS-3 | 可靠性与故障恢复 | 可靠性收口报告（12/12 阶段）；Pilot-D 故障恢复率 100%（1/1，受控瞬时 Inbox 写入失败后重试恢复） |
| IS-4 | 可观测性与告警 | 13 条告警规则；`increase()` 告警零值预注册，首次真实增量即 firing；OTLP traces/logs 可查 |
| IS-5 | KPI 口径与样本 | 15 项 KPI（schema 1.1）；Pilot-D 复跑已产出基线读数（见 §9） |
| IS-6 | 内网部署与预检 | 生产 Compose 演练（44 表 0 差异）；`preflight.mjs` 支持 standard / intranet 两种 profile，单测 9 条，本地内网等价演练 7/7 PASS |
| IS-7 | 试点执行包 | 执行手册、准备清单、试点计划、测试计划齐备 |

---

## 9. 试点执行

### 9.1 P7-1 基线采集（启动当日）

- 生成试点窗口 KPI 基线报告并归档（命令见执行手册 §4，`kpi:report` 输出 JSON/MD）。
- 记录参与者、Agent 清单、仓库、S3 桶、证书模式、GitHub 模式。

### 9.2 P7-2 日常执行（每日约 15–30 分钟）

- 每日检查：探针状态、告警状态、待处理审批、失败投递/死信、Agent 在线状态。
- 案件台账字段：案件编号、类型、参与人/Agent、当前状态、耗时、是否人工介入、证据链接。
- 样本下限：至少 3 个完整案件；若不足 3 个，收尾时注明「样本不足，仅作信号」。
- 受控故障演练（各做 1 次，均在沙箱范围，记录结果）：Worker 重启、Agent 离线与恢复、对象存储短时不可用、GitHub 返回 429/503（启用模式）、瞬时 Inbox 写入失败（重试恢复，指标 `fault_recovery_rate`）。
- 告警验证：确认 `increase()` 告警在首次真实增量后即 firing。

### 9.3 P7-3 收尾（第 2 周末）

- 生成终期 KPI 报告并与基线对比；如需门禁可加 `--fail-on-violations`。
- 抽样复核不少于 3 个案件的审计与证据链。
- 输出试点报告（模板见执行手册 §6）：结论、KPI 读数、故障演练结果、问题清单、是否扩大范围的建议。
- 清理/保留按 §11 执行，并输出证据归档清单。

### 9.4 KPI 口径（15 项，schema 1.1）

| KPI | 口径说明 | Pilot-D 参考读数（仅供参考，非 SLA） |
|---|---|---|
| 定性准确率 | 定性结论正确的案件 / 已定性案件 | 100%（7/7） |
| 证据溯源率 | 可追溯到原始证据的断言 / 断言总数 | 100%（15/15） |
| 缺陷确认率 | 被确认的缺陷 / 提交的缺陷 | 71.43%（5/7） |
| 交接完整率 | 完整交接 / 应交接 | 100%（7/7） |
| 目标任务完成率 | DONE /（DONE + CANCELLED） | 57.14%（4/7） |
| 取消率 | CANCELLED /（DONE + CANCELLED） | 42.86%（3/7） |
| 平均协作耗时 | 闭环案件从建单到关闭，秒 | 1.96 s（p50 1.38 / p95 4.27） |
| 人工介入比例 | 需人工介入步骤 / 总步骤 | 41.38%（12/29） |
| 消息投递成功率 | 成功投递 / 总投递 | 100%（340/340） |
| 消息处理成功率 | 成功处理 / 总投递 | 100%（145/145） |
| 广播成功率 | 成功广播 / 总广播 | 100%（1/1） |
| 已批准修复合入率 | 已合入 / 已批准 | 100%（4/4） |
| 故障恢复率 | 故障后恢复 / 故障总数（按投递） | 100%（1/1） |
| 审计覆盖率 | 被审计的关键动作 / 关键动作 | 100%（128/128） |
| 越权次数 | 未授权访问成功次数 | 0 |

> 口径约束：无样本输出 `no_data`，不以 0 代替；分母多 < 5，只作试点信号，不外推 SLA。Pilot-D 为本地替代试点（7 案件：4 合入 / 1 审批拒绝 / 2 非缺陷·重复），不是内网现场数据。

---

## 10. 口径边界（明确不宣称）

- 不宣称「自动合并闭环」：禁用 GitHub 模式下不发布 commit status、不自动合并，合并在受控沙箱仓库由人执行并留痕。
- 不宣称「异构 Agent 互操作已全面验证」：F2（真实 Runtime 凭据与出网授权）未完成，§12.2 Gate 未通过。
- 不宣称「ACK 已全面独立可复用」：§12.1 兼容矩阵/接入成本仅部分满足；对外表述需另行确认。
- 不宣称「已通过第三方机构审计」：安全复核为未参与实现的审查代理签署。
- 不宣称「已在本内网验证」：现场 S1–S6 以贵方 `preflight.json` 为准。

---

## 11. 退出、终止与回滚

**立即终止条件**（任一发生）：发现接触生产数据/生产仓库；出现越权或未授权外部连接；发生数据泄露或 Critical/High 安全事件；合规责任人要求停止；试点批准人决定停止。

**暂停条件**：连续 2 个工作日核心流程不可用且 24 小时内无法定位原因；关键组件（数据库/对象存储/Worker）不可恢复。

**回滚步骤**：

1. 停止栈：`docker compose -p relayforge-pilot down`（**不带 `-v`**，保留数据卷以便核查）。
2. 撤销凭据：Agent token、API token、S3 访问密钥、Webhook secret（如启用）、预检 token。
3. 清理网络与证书：按贵方流程移除 DNS 记录、反向代理配置与证书。
4. 数据处置：按 §7.1 约定保留或销毁数据卷/备份；销毁前出清单，经贵方确认后执行，并留存处置记录。

---

## 12. 证据与交付物

| 阶段 | 交付物 |
|---|---|
| 决策前 | 本文档、《内网试点启动标准》、《安全复核报告》、《威胁模型》、《试点执行手册》、LICENSE 与 SBOM |
| 部署后 | `preflight.json`（schema 1.1）、四探针输出、证书/桶/仓库配置证据 |
| 基线 | P7-1 KPI 基线报告（JSON + MD） |
| 过程 | 案件台账、故障演练记录、告警截图/输出、周报 |
| 收尾 | 终期 KPI 报告、试点报告、审计抽样结果、清理/归档记录 |

**配套附件（仓库 `docs/development/`）**：`intranet-pilot-start-standard.md`、`pilot-execution-handbook.md`、`security-regression-report.md`、`threat-model-v0.1.md`、`pilot-preflight.md`、`pilot-readiness-checklist.md`、`phase7-pilot-plan.md`、`pilot-test-plan.md`。

---

## 13. 成本估算（供决策参考）

| 角色 | 投入（估） |
|---|---|
| 试点批准人 | 启动决策 0.5 小时 + 收尾评审 1 小时 |
| IT / 平台 | 部署与配置 0.5–1 人日；试点期间按需支持 |
| 合规 / 安全 | 审阅与签字 0.5–1 小时（如需法务审阅另计） |
| 试点负责人 | 准备与预检 0.5 人日；试点期每日 15–30 分钟 |
| 试点成员（2–5 人） | 试点期每日约 15–30 分钟 |
| 项目方（作者） | 部署支持、答疑与缺陷修复，不占用贵方人力编制 |

---

## 14. 常见问题（FAQ）

**Q1：为什么不先等它更成熟再试？**
A：它缺的正是「真实内网」这一层验证，而这一层只能由一次受控试点提供。范围已压到 2 周、1 项目、1 类缺陷、沙箱仓库，失败成本可控；不试点，双方都拿不到内网数据。

**Q2：试点会不会变成长期运维负担？**
A：不会。全容器化、标准组件，执行手册覆盖部署到回滚；试点结束可全部拆除，不锁定任何云服务。

**Q3：能否只做评审、不部署？**
A：可以，选「只评审 30 分钟」，只发文档，回复「可以 / 不可以 / 需要补什么」即可。

**Q4：内网不能连 GitHub，是否就无法试点？**
A：可以试点。使用 `--profile intranet --github-disabled-ack`，部署需报告 `github=disabled`；平台内审批与合并授权仍然成立，实际合并由人在受控沙箱仓库执行并留痕。

**Q5：内网没有受信 CA，自签证书是否允许？**
A：允许，但需显式确认（`--tls-self-signed-ack`），且仍强制 HTTPS + HSTS + `/health/ready` 200。

**Q6：Agent 跑在哪儿？需要开入站端口吗？**
A：Agent 跑在贵方指定主机，仅 HTTPS 出站轮询，不开放入站端口；凭据按最小权限发放，试点结束回收。

**Q7：数据会不会出网？**
A：不会。业务数据与日志均在贵方内网主机与 S3；默认不连 GitHub（禁用模式）；OTLP/Prometheus 为内网部署。

**Q8：只有一个开发者，万一作者不维护了怎么办？**
A：Apache-2.0 + 标准栈 + 完整代码/迁移/部署/手册，可 fork 后自持；试点范围锁死 2 周沙箱，不押生产。

**Q9：协议会不会影响商用？**
A：Apache-2.0 允许商用与私有部署，非 copyleft，不传染专有代码；作者为版权人，可出具书面授权确认，支持贵方法务审阅。

**Q10：试点结果会怎么被使用？**
A：仅用于判断是否扩大范围与沉淀 Agent 接入规范；对外表述遵守 §10 口径边界，不拿贵方数据或未验证结论做宣传。

---

## 15. 签署页

| 角色 | 姓名 / 部门 | 结论（批准/不批准/待补材料） | 日期 |
|---|---|---|---|
| 试点批准人 | | | |
| IT / 平台 | | | |
| 合规 / 安全 | | | |
| 试点负责人 | | | |
| 项目方（作者） | | | |

> 启动前须完成：`preflight.json` 达标 + 本页签字齐备 + P7-1 基线已归档。任一项缺失不得启动。
