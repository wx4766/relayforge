# RelayForge 真实试点就绪清单与 E1–E7 责任矩阵（D1）

> 日期：2027-01-02｜依据：`docs/development/phase7-pilot-plan.md` §3、`docs/development/pilot-preflight.md`
> **门禁规则**：E1–E7 全部为 `READY` 且 `scripts/pilot/preflight.mjs` 退出 0、`readyToStart=true` 之前，**不得标记真实试点启动**，也不得把 NAS 局域网演练或 Pilot-D 本地替代试点对外称为真实企业试点。
> **责任列说明**：`人类` = 由老汪/公司 IT 与安全负责人落实；`工程` = 由 AI 实现方准备脚本、文档与自动核验；双方共同项标 `人类 + 工程`。

## 1. E1–E7 责任矩阵

| 条件 | 定义（真实试点要求） | 责任 | 当前状态 | 已有等价证据（不可替代真实条件） | 启动前验收标准与证据 | 风险 / 阻断 |
|---|---|---|---|---|---|---|
| **E1** | 试点部署主机 + 受信 TLS 证书与域名；若使用公网 GitHub Webhook 则需公网可达 HTTPS 入口 | 人类 + 工程 | ⬜ 待定 | D3 NAS 隔离栈 `https://192.168.123.26:18443`（自签证书、局域网），TLS 1.2/1.3 verify=0、安全头齐全 | 主机与域名确定、受信证书链部署、`/health/ready` 与 `/health/dependencies` 200、浏览器无证书告警；若走公司内网无法暴露公网，须书面确认 GitHub 接入方案（见 E3） | 阻断 Webhook 与浏览器直传；自签证书会触发 Mixed Content/信任问题 |
| **E2** | 真实 S3 兼容对象存储：独立桶、Versioning、加密、生命周期规则、隔离凭据 | 人类 + 工程 | ⬜ 待定 | NAS MinIO 独立容器 + 独立卷，versioning=Enabled，方案 A S3 over TLS 后浏览器直传 PASS | 云/企业 S3 桶已创建并启用版本化与加密；`S3_ENDPOINT` 为浏览器可达 HTTPS；桶 CORS 允许控制台 origin；`s3-real-smoke.mjs` 实测 PUT/finalize/下载与版本记录 | 阻断工件上传与不可变审计；本地 s3mock 无持久化与真实语义 |
| **E3** | GitHub 凭据（GitHub App 或 fine-grained PAT，单租户 ADR-0021）+ 公网 Webhook 入口与签名密钥 | 人类 + 工程 | ⬜ 待定 | `scripts/pilot/stubs.mjs` HMAC-SHA256 签名桩，覆盖 PR/状态回写/429/503 fail-closed | 真实沙箱仓库的凭据已发放（最小权限）、Webhook 指向 E1 的 HTTPS 入口、签名密钥入库、`github-webhook-deliveries` 去重与真实合并回写实测 | 若公司内网无公网入口，需改用受控反向通道或明确不启用自动合并回写，不得静默降级 |
| **E4** | 受控沙箱仓库（独立于生产代码，开启分支保护，仅限试点参与者） | 人类 | ⬜ 待定 | Pilot-D 本地生成 6 个 git fixture 仓库 | 仓库与组织归属确认、分支保护与参与者名单核对、与正式代码库物理隔离 | 阻断真实补丁验证；误操作可能污染生产代码 |
| **E5** | 2–5 名真实人类（管理员/审核人/安全架构观察人）+ 2–4 个 Agent（至少 2 种 Runtime） | 人类 | ⬜ 待定 | 3 个本地账号 + 3 种异构本地 Agent（Pilot-D） | 人员名单与角色分配确认、真实协作时间窗排定、Agent Runtime 与凭据登记 | 阻断真实协作/KPI 采集；本地账号无法度量组织阻力与上手成本 |
| **E6** | 数据合规确认：仅沙箱仓库与合成/脱敏缺陷，不引入生产数据与真实客户信息 | 人类 | ⬜ 待定 | Pilot-D 全合成数据、独立库与组织 | 书面合规确认（责任人签署）、数据分类边界、日志/工件留存与清理约定 | 合规风险，最高优先级阻断 |
| **E7** | Agent 运行环境（公司内网/本机）可出站访问部署域名，心跳与 Inbox 正常 | 人类 + 工程 | ⬜ 待定 | 3 个本地 Agent 进程出站 HTTPS 轮询，心跳在线 3/3 | 每个 Agent 进程/主机到 E1 域名的出站连通性、正式 Agent 凭据、心跳在线、Inbox ACK/PROCESSED 审计与断线恢复 | 阻断消息闭环；NAT/代理会中断长连接 |

## 2. 自动预检与门禁

`scripts/pilot/preflight.mjs` 在启动前对 E1–E7 做**只读核验**（严格 TLS，默认拒绝自签；详见 `docs/development/pilot-preflight.md`）：

- E1：`/health/ready` 200 + 受信 HTTPS + HSTS；E2：`/health/dependencies` 的 `objectStorage.status=ok`、`versioning=Enabled` 与 S3 端点 HTTPS；E3：GitHub token/secret/仓库环境变量 + 依赖探测；E4：沙箱仓库与生产仓库不同且人工确认；E5：项目 ACTIVE 成员数 ≥2、ACTIVE Agent 数 ≥2 且至少 2 种 `runtimeType`；E6：人工合规确认；E7：Agent presence 在线。
- 任一条件不满足即 `readyToStart=false` 且退出码非 0；已通过本地自签 HTTPS 模拟环境 dry-run 7/7 PASS（仅验证工具本身，不代表真实条件就绪）。

## 3. 当前可以立即落实的准备项（不依赖外部资源）

| 项 | 责任 | 产出 | 状态 |
|---|---|---|---|
| 工程侧 P0 硬门槛：B1–B5、C1–C4、G1–G4、D2 | 工程 | `reliability-closure-report.md`、`observability-closure-report.md`、`pilot-preflight.md`、`c4-hardening-notes.md` | B/G/D2/C4 ✅；C1–C3 待 S4 |
| 真实试点方案、成功/退出标准与 KPI 口径 | 工程 | `phase7-pilot-plan.md`、`kpi-metrics.md`（schema 1.1，15 项） | ✅ |
| 备份恢复演练与生产部署参数 | 工程 | `nas-deployment-smoke-report.md`、`production-deployment.md` | ✅ |
| 确定试点主机/域名与证书签发途径 | 人类 | E1 资源记录 | ⬜ |
| 确定云/企业 S3 与凭据 | 人类 | E2 资源记录 | ⬜ |
| 确定 GitHub 沙箱仓库/凭据与公网 Webhook 可行性 | 人类 | E3/E4 资源记录 | ⬜ |
| 确定 2–5 名参与人与 2–4 个 Agent Runtime | 人类 | E5 名单 | ⬜ |
| 合规签署与数据边界 | 人类 | E6 签署文件 | ⬜ |

## 4. 启动判据（一句话）

**E6 合规签署 + E1/E2/E3/E4 资源到位 + E5 人员排期 + E7 出站连通 + `preflight.mjs` 全绿 + S4 安全复核签署** 同时成立时，才进入 `phase7-pilot-plan.md` 的 P7-1 基线采集；缺任一项只做桌面演练，不启动真实试点。
