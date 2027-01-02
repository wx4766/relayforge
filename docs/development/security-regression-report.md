# RelayForge v0.1 安全专项回归与独立复核报告（C1–C3，P0-05）

> 日期：2027-01-02｜复核基线：`main` @ `33ae078`（Sprint 2）+ 本轮 C1–C3 变更
> 复核方式：**非实现方独立复核**——以只读方式核对威胁模型、安全关键路径正负向测试、门禁输出与自动化证据，不采信无证据的主观结论；Critical / High 零遗留。
> 关联：`threat-model-v0.1.md`、`security-hardening-baseline.md`、`rf-017-review-pack.md`、`reliability-closure-report.md`

## 1. 复核结论（签署）

| 项 | 结论 |
|---|---|
| Critical / High 未关闭问题 | **0** |
| 3 个 moderate npm 依赖漏洞 | 均在 devDependency 链（`typescript-eslint` → `minimatch` / `@isaacs/nonrecursive-glob-match`），不进入生产运行时镜像；记录风险接受与升级路径（详见 `c4-hardening-notes.md`） |
| 威胁模型覆盖 | T-01–T-10 + Phase 4 + 新增 T-11–T-17 共 17 条，全部有受影响路径、不变量与正/负向用例 |
| fail-closed 关键路径 | 认证/刷新令牌、跨租户/ACL/human-only、工件不可变、合并授权快照、Webhook 签名/重放/乱序/allowlist、DLQ replay、Agent 生命周期与租约 **全部通过** |
| 未实施声明边界 | Capability Schema（T-13）与 ACK 独立 Host（T-14）仍属 L2 长线，**未过 Gate 前不得对外宣称** |
| 签署判定 | **PASS（允许进入真实试点准备阶段，外部条件 E1–E7 仍需逐项落实）** |

## 2. C2 安全关键路径回归矩阵

| 要求路径 | 正向 / 负向测试证据 | 复核结果 |
|---|---|---|
| 认证：Refresh Token rotation / replay / 撤销 / 过期 | `tests/integration/auth.integration.test.ts`：`rotates refresh tokens and detects reuse by revoking the whole session family`、`rejects concurrent replay of one refresh token`、`revokes refresh tokens from every session of the principal on logout`、`invalidates the access token immediately on logout` | ✅ |
| 跨租户 / ACL / Agent human-only | `tests/security/cross-tenant.security.test.ts`（8 条，覆盖 139 受保护路由全量 401/跨租户拒绝/伪造 ID/列表隔离/同租户正对照/状态零变更）；`tests/integration/authorization.integration.test.ts`；`check:authz`（139 路由 = 9 公开 + 130 受保护） | ✅ |
| Artifact staging / finalize / 下载 URL | `tests/integration/artifacts.integration.test.ts`、`artifact-lifecycle.integration.test.ts`（T-01：AVAILABLE 后旧 PUT 失效、下载 URL 审计、过期 PENDING_UPLOAD 清扫） | ✅ |
| Merge Authorization 快照与职责分离 | `tests/integration/patches.integration.test.ts`（T-02/T-03/T-06/T-10：head/base 快照、外部合并 `MERGED_UNAUTHORIZED`、作者自批拒绝、可信 Runner Attestation、十并发决策仅一次生效） | ✅ |
| Webhook 签名 / 重放 / 乱序 / allowlist | `tests/security/phase4-security.security.test.ts`（HMAC、非法头/载荷、dedupe、SSRF）；`tests/unit/github-allowlist.test.ts`（C2 新增，空 allowlist 默认拒绝 + 大小写/空白归一）；`patches.integration.test.ts` 新增 `fails closed on out-of-order webhook deliveries without reviving stale approvals (C2)` | ✅ |
| DLQ replay / 运维权限 / 审计 | `tests/integration/ops-dlq.integration.test.ts`（5 条：`ack.ops.manage` human-only、Idempotency-Key 复用/冲突、跨项目隔离、并发重放 fence、逐行审计）；`multi-worker-fencing.reliability.test.ts`（重放竞争仅 1 条 Inbox） | ✅ |
| Agent 生命周期与审批不可绕过 | `tests/unit/agent-lifecycle.test.ts`、`tests/reliability/agent-lifecycle-contract.reliability.test.ts`、`scripts/reliability/agent-approval-crash-recovery.mjs`（三路径各 16/16） | ✅ |
| 多 Worker Fencing / 过期租约 | `tests/integration/delivery-fencing.integration.test.ts`、`tests/reliability/multi-worker-fencing.reliability.test.ts`、`tests/unit/worker-lease.test.ts`、`scripts/reliability/multi-worker-drill.mjs` | ✅ |
| 可观测性 / 告警 fail-closed | `tests/unit/metrics-alert-priming.test.ts`、`deploy/observability/prometheus-alerts.test.yaml`（promtool 单次 firing / 持续 / 恢复 / 未预注册负对照）、`tests/unit/otel-collector-config.test.ts` | ✅ |
| 密钥与敏感信息泄露 | `check:secrets`（534 文件 5 规则）、`phase4-security.security.test.ts` 的 `does not leak tokens, passwords or secrets into errors, audit metadata or health output` | ✅ |

## 3. 独立复核发现与处置

| # | 发现 | 严重度 | 处置 |
|---|---|---|---|
| 1 | `GITHUB_ALLOWED_REPOSITORIES` 的解析/判定函数缺少独立负向单测 | Low | C2 新增 `tests/unit/github-allowlist.test.ts`（2 条），覆盖空 allowlist 默认拒绝、大小写与空白归一、非白名单与路径前缀注入拒绝 |
| 2 | Webhook 不解析事件序号/时间戳，旧 `synchronize` 晚到理论上可把 `headSha` 回退 | Medium（可用性侧；安全侧 fail-closed） | C2 新增乱序负向用例证明已失效授权不会复活、不产生 `MERGED`；接受「乱序可导致可用性回退」作为残余风险，写入 `threat-model-v0.1.md` §3；严格排序留作后续 |
| 3 | `node:22-bookworm-slim` 缺 `openssl` CLI 引发 Prisma libssl 检测警告；加装 `openssl` 因构建网络无法访问 deb.debian.org 已回退 | Low（功能不受影响） | 记录于 `c4-hardening-notes.md`，需在可访问 Debian 源的构建环境验证镜像改动后合入 |
| 4 | nginx 曾透传 `X-Powered-By: Express` | Low（信息指纹） | C4 已关闭并加健康集成测试断言 |

## 4. 残余风险与再评估条件

1. **T-13 / T-14 未实施**：Capability Schema 与 ACK 独立 Host 的有效威胁面尚未出现；E2–E4 落地后必须重跑本复核并更新签署。
2. **T-17 严格事件顺序**：若公司内网 GitHub Webhook 存在显著重排，应引入单调递增事件时间戳或改为轮询 Pull Request 状态后重签。
3. **T-15 网络分区**：当前用 SIGSTOP / `pg_terminate_backend` 等价注入；真实网络分区需在试点环境补证。
4. **外部条件 E1–E7 未就绪**：本报告证明的是工程与部署安全基线，不等同于真实企业试点合规通过；合规签署由人类责任人完成（见 `pilot-readiness-checklist.md`）。

## 5. 全量验证证据

- `format:check` / `lint` / `typecheck` / `test:arch`（222 文件 7 规则）/ `check:secrets`（537 文件 5 规则）/ `check:authz`（139 路由 = 9 公开 + 130 受保护）/ `check:api-docs`（139 操作）/ `check:release` / `check:audit`（3 moderate / 0 high）全部通过
- `pnpm test:ci`：**95 文件 / 441 条 / 0 skipped / 0 failed**；覆盖率 lines **93.12%** / stmts 91.77% / funcs 97.81% / branches 82.94%（较 Sprint 2 +1 文件 / +3 条）
- `promtool test rules`（`deploy/observability/prometheus-alerts.test.yaml`）：SUCCESS（单次 firing / 持续 / 恢复 / 未预注册负对照）
- 进程级实测：`multi-worker-drill.mjs` 12/12 阶段一致性 PASS、`agent-approval-crash-recovery.mjs` 三路径各 16/16 PASS
- 签署提交 SHA：`14fceb0485a176cc4ca78019e56e60f5f6ede859`（L1 工程门槛关闭；前序 Sprint 1 `f8400d9`、Sprint 2 `33ae078`）
