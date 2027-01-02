# RelayForge v0.1 安全专项回归与独立复核报告（当前基线重签）

> 日期：2027-01-02（当前重签）｜复核基线：`main` @ `4ee2f40`（H1 / F3 / H2 / H3 / F1）+ 本轮 `scripts/pilot/*`、`tests/unit/preflight.test.ts`、`docs/**` 变更（无生产运行时源码改动）
> 复核方式：**非实现方独立复核**——以只读方式核对威胁模型、鉴权/审计源码路径、安全关键路径正负向测试、门禁输出与自动化证据，不采信无证据的主观结论；Critical / High 零遗留。
> 关联：`threat-model-v0.1.md`、`intranet-pilot-start-standard.md`、`pilot-preflight.md`、`ack-host-validation-report.md`、`capability-schema.md`、`security-hardening-baseline.md`、`rf-017-review-pack.md`、`reliability-closure-report.md`

## 1. 当前重签结论（2027-01-02）

| 项 | 结论 |
|---|---|
| Critical / High 未关闭问题 | **0** |
| npm 依赖漏洞 | **0**（H3 已通过 `pnpm-workspace.yaml` 精确 overrides 修复原先 3 个 moderate；`pnpm check:audit` 0 漏洞） |
| 威胁模型覆盖 | T-01–T-10 + Phase 4 + T-11–T-17 共 17 条；**T-13（Capability）与 T-14（ACK 独立 Host）已在本轮按当前基线复核并重签** |
| 相对上次签署（`33ae078`）的新增面 | E2-A 抽取（`packages/ack-server`、R8/R9）✅；E3/E4 独立 Host（R10、Host E2E、权限不扩大）✅；F3 Capability（human-only 选择端点、无提权、逐次审计）✅；H1/H2/H3 工程门禁 ✅；本轮 preflight intranet profile（只读工具，`standard` 仍拒绝自签与未确认的 GitHub disabled）✅ |
| fail-closed 关键路径 | 认证/刷新令牌、跨租户/ACL/human-only、工件不可变、合并授权快照、Webhook 签名/重放/乱序/allowlist、DLQ replay、Agent 生命周期与租约 **全部通过** |
| 声明边界 | §12.1 未全部满足（兼容矩阵/接入成本部分、E2-B 条件触发未执行）→ **不宣称「ACK 已全面独立可复用」**；§12.2 需 F2 真实 Runtime 证据 → **不宣称异构 Agent 互操作**；现场 S1–S6 / E1–E7 未执行 → **不宣称真实（内网）试点已启动** |
| 签署判定 | **PASS（工程侧可进入内网试点现场执行阶段；现场门槛由人类责任人按 `intranet-pilot-start-standard.md` §3 逐项落实并由 `preflight.json` 判定）** |

## 2. 新增面独立复核（相对上次签署 `33ae078`）

| 面 | 复核点 | 证据 | 结论 |
|---|---|---|---|
| **E2-A 抽取** | 19 个通用模块物理迁入 `packages/ack-server`；Engineering Backend 经 re-export 保持鉴权与行为；R8/R9 架构规则约束跨边界引用 | `test:arch` 10 rules / 246 源文件；`ack-server-extraction-report.md` | ✅ |
| **E3/E4 独立 Host** | `examples/ack-host-minimal` 不 import `applications/**` 或 `@relayforge/engineering-*`；Host 不新增权限/角色；bootstrap 与健康名迁移不改变鉴权语义 | R10 门禁；Host E2E 4 条（含 401/403 越权负向）；`check:authz` 140 路由（E3/E4 基线 139 零变化，F3 新增 1 条 human-only） | ✅ |
| **F3 Capability** | `POST /projects/:projectId/agents/select`：先 `policy.requireProject(actor, projectId, AGENT_READ)`；`actor.kind !== 'HUMAN'` 时 `policy.deny(..., reason: 'HUMAN_REQUIRED')`；所选 principal 必须在 `selectAgentsForCapability` 的 eligible 集合内（否则 400 并返回排除原因）；成功选择写 `agent.capability.selected` 审计（含 `eligibleCount` / `excludedReasons`，无敏感载荷）；声明规范化仅存白名单字段、不推断、不授予任何权限 | `packages/ack-server/src/agents/{project-agents.controller.ts,agents.service.ts}`、`packages/ack-core/src/capability.ts`；`capability-schema.test.ts`（6）、`capability-selection.integration.test.ts`（3，含 `HUMAN_REQUIRED` 与 `TRUSTED` 不提权负向）；`cross-tenant.security.test.ts` 对 131 条受保护路由全量 401/跨租户拒绝 | ✅ |
| **H1 导出面** | 公开包导出与类型签名纳入门禁，防止意外扩大 SDK/API 面 | `check:api-surface` 6 包 276 导出 | ✅ |
| **H2 前端** | a11y 与权限态：非成员、自申请职责分离、审批按钮禁用；无新增后端授权面 | `frontend-a11y.test.tsx`（5）、`approvals-permissions.test.tsx`（5）、`console-smoke` axe 断言 | ✅ |
| **H3 依赖** | 原 3 个 moderate 修复后无已知漏洞 | `check:audit` 0 漏洞 | ✅ |
| **本轮试点工具** | `preflight.mjs` 只读、不打印密文；`--profile intranet` 仅允许两类显式 ack，`standard` 下传 ack 退出码 2；E3 在 ack 但部署非 `github=disabled` 时 FAIL；`run.mjs` 的 `deliveryRetryFaultDrill` 仅面向本地试点数据库、UUID 校验、`finally` 清理触发器/函数，不进入生产镜像/运行时 | `preflight.mjs` / `preflight-core.mjs`；`tests/unit/preflight.test.ts` 9 条；`pilot/intranet-preflight-rehearsal.json` 7/7 与两项负向对照（`pilot-preflight.md` §3.1） | ✅ |

## 3. 安全关键路径回归矩阵（当前口径）

| 要求路径 | 正向 / 负向测试证据 | 复核结果 |
|---|---|---|
| 认证：Refresh Token rotation / replay / 撤销 / 过期 | `tests/integration/auth.integration.test.ts`：`rotates refresh tokens and detects reuse by revoking the whole session family`、`rejects concurrent replay of one refresh token`、`revokes refresh tokens from every session of the principal on logout`、`invalidates the access token immediately on logout` | ✅ |
| 跨租户 / ACL / Agent human-only | `tests/security/cross-tenant.security.test.ts`（8 条，覆盖 131 条受保护路由全量 401/跨租户拒绝/伪造 ID/列表隔离/同租户正对照/状态零变更）；`tests/integration/authorization.integration.test.ts`；`check:authz`（140 路由 = 9 公开 + 131 受保护） | ✅ |
| Artifact staging / finalize / 下载 URL | `tests/integration/artifacts.integration.test.ts`、`artifact-lifecycle.integration.test.ts`（T-01：AVAILABLE 后旧 PUT 失效、下载 URL 审计、过期 PENDING_UPLOAD 清扫） | ✅ |
| Merge Authorization 快照与职责分离 | `tests/integration/patches.integration.test.ts`（T-02/T-03/T-06/T-10：head/base 快照、外部合并 `MERGED_UNAUTHORIZED`、作者自批拒绝、可信 Runner Attestation、十并发决策仅一次生效） | ✅ |
| Webhook 签名 / 重放 / 乱序 / allowlist | `tests/security/phase4-security.security.test.ts`（HMAC、非法头/载荷、dedupe、SSRF）；`tests/unit/github-allowlist.test.ts`（空 allowlist 默认拒绝 + 大小写/空白归一）；`patches.integration.test.ts` 乱序负向用例（已失效授权不复活、不产生 `MERGED`） | ✅ |
| DLQ replay / 运维权限 / 审计 | `tests/integration/ops-dlq.integration.test.ts`（5 条：`ack.ops.manage` human-only、Idempotency-Key 复用/冲突、跨项目隔离、并发重放 fence、逐行审计）；`multi-worker-fencing.reliability.test.ts`（重放竞争仅 1 条 Inbox） | ✅ |
| Agent 生命周期与审批不可绕过 | `tests/unit/agent-lifecycle.test.ts`、`tests/reliability/agent-lifecycle-contract.reliability.test.ts`、`scripts/reliability/agent-approval-crash-recovery.mjs`（三路径各 16/16） | ✅ |
| 多 Worker Fencing / 过期租约 | `tests/integration/delivery-fencing.integration.test.ts`、`tests/reliability/multi-worker-fencing.reliability.test.ts`、`tests/unit/worker-lease.test.ts`、`scripts/reliability/multi-worker-drill.mjs` | ✅ |
| 可观测性 / 告警 fail-closed | `tests/unit/metrics-alert-priming.test.ts`（3 条）、`deploy/observability/prometheus-alerts.test.yaml`（promtool 单次 firing / 持续 / 恢复 / 未预注册负对照）、`tests/unit/otel-collector-config.test.ts`；Pilot-D 复跑中 `RelayForgeGitHubRateLimited` / `RelayForgeVerificationFailures` 首次真实增量即 firing（#48 关闭证据） | ✅ |
| 密钥与敏感信息泄露 | `check:secrets`（582 文件 5 规则）、`phase4-security.security.test.ts` 的 `does not leak tokens, passwords or secrets into errors, audit metadata or health output`、`preflight.json` 仅含 origin/状态/策略标签不含令牌 | ✅ |

## 4. 独立复核发现与处置

| # | 发现 | 严重度 | 处置 |
|---|---|---|---|
| 1 | `GITHUB_ALLOWED_REPOSITORIES` 的解析/判定函数缺少独立负向单测 | Low | 已新增 `tests/unit/github-allowlist.test.ts`（2 条），覆盖空 allowlist 默认拒绝、大小写/空白归一、非白名单与路径前缀注入拒绝 |
| 2 | Webhook 不解析事件序号/时间戳，旧 `synchronize` 晚到理论上可把 `headSha` 回退 | Medium（可用性侧；安全侧 fail-closed） | 已有乱序负向用例证明已失效授权不会复活、不产生 `MERGED`；接受「乱序可导致可用性回退」为残余风险，严格排序留作后续 |
| 3 | `node:22-bookworm-slim` 缺 `openssl` CLI 引发 Prisma libssl 检测警告；加装因沙箱无法访问 Debian 源已回退 | Low（功能不受影响） | 记录于 `c4-hardening-notes.md`，待在可访问 Debian 源的构建环境验证后合入 |
| 4 | nginx 曾透传 `X-Powered-By: Express` | Low（信息指纹） | 已关闭并加健康集成测试断言 |
| 5 | 本轮复核未发现新的 Critical / High / Medium 问题 | — | 观察项（Informational）：① `deliveryRetryFaultDrill` 需数据库 DDL 权限，仅限本地试点库使用（脚本已做 UUID 校验、`finally` 清理，执行手册注明不得对生产库运行）；② F3 选择端点向人类调用者返回排除原因属预期可解释性设计，不含敏感载荷 |

## 5. 残余风险与再评估条件

1. **T-13 / T-14 已复核，但边界变化需重签**：若 Capability 扩展为多版本自动路由、或 ACK Host 出现第二个独立部署 / 执行 E2-B 物理拆分，须重跑本复核并更新签署。
2. **T-17 严格事件顺序**：若公司内网 GitHub Webhook 存在显著重排，应引入单调递增事件时间戳或改为轮询 Pull Request 状态后重签。
3. **T-15 网络分区**：当前用 SIGSTOP / `pg_terminate_backend` 等价注入；真实网络分区需在试点环境补证。
4. **现场条件 S1–S6 / E1–E7 未就绪**：本报告证明的是工程与部署安全基线，不等同于真实企业试点合规通过；合规签署由人类责任人完成（`intranet-pilot-start-standard.md` §3、§6）。
5. **F2 真实异构 Runtime 未接入**：§12.2 Gate 未通过；不以参考 Connector 冒充真实 Runtime。

## 6. 全量验证证据（2027-01-02 重签）

- 静态门禁全部通过：`format:check` / `lint` / `typecheck` / `test:arch`（**10 rules / 246 源文件**）/ `check:secrets`（**582 文件 5 规则**）/ `check:authz`（**140 路由 = 9 公开 + 131 受保护**）/ `check:api-docs`（**140 operations**）/ `check:api-surface`（**6 包 276 导出**）/ `check:release` / `check:audit`（**0 漏洞**）
- `pnpm test:ci`（隔离 PostgreSQL 16）：**104 文件 / 481 条 / 0 failed / 0 skipped**；覆盖率 lines **93.52%**（4909/5249）/ statements 92.25%（5166/5600）/ functions 97.99%（1073/1095）/ branches 83.90%（3477/4144）
- `pnpm test:migration`（独立空库）：13 迁移 / 44 表 / 51 权限（40 ACK + 11 Engineering Pack）/ 5 角色 / 104 授权映射，二次 deploy 幂等、历史不变 — PASSED
- `promtool test rules`（`deploy/observability/prometheus-alerts.test.yaml`）：SUCCESS（单次 firing / 持续 / 恢复 / 未预注册负对照；本轮规则文件未变更，告警预注册由 `metrics-alert-priming.test.ts` 与 Pilot-D 实测再次覆盖）
- 进程级实测：`multi-worker-drill.mjs` 12/12 阶段一致性 PASS、`agent-approval-crash-recovery.mjs` 三路径各 16/16 PASS；Pilot-D 复跑 exit 0（7 案件、7/7 探针、审计 535 条、浏览器 15/15、0 console/page error）
- 预检内网 profile：`tests/unit/preflight.test.ts` 9/9；本地等价演练 7/7 PASS（`pilot/intranet-preflight-rehearsal.json`）与两项负向对照（`pilot-preflight.md` §3.1）
- 复核基线 SHA：`4ee2f40`（实现基线；本轮无生产运行时源码改动，仅 `scripts/pilot/*`、`tests/unit/preflight.test.ts`、`docs/**`）；签署提交 = 本报告所在提交（`CHANGELOG.md` 2027-01-02 #48/#49/#50 节）

## 7. 前次签署存档（C1–C3，2027-01-02，基线 `33ae078`）

- 前次签署将 T-13 Capability、T-14 ACK 独立 Host 标注为「未实施 / 待重签」，结论为 PASS（允许进入真实试点准备阶段），当时基线为 **95 文件 / 441 条**、**139 路由**、`check:audit` 3 moderate / 0 high、签署提交 `14fceb0485a176cc4ca78019e56e60f5f6ede859`。
- 该签署已被本次重签取代：T-13/T-14 工程证据已落地并经本轮独立复核；依赖漏洞已清零；路由数增至 140（新增 1 条 human-only 能力选择端点）。
