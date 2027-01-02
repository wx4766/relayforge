# RelayForge v0.1 威胁模型与不变量清单（C1 更新）

> 日期：2027-01-02｜前序：`security-hardening-baseline.md` §3、`rf-017-review-pack.md` §2（T-01–T-10）
> 范围：在 T-01–T-10 基础上补齐 Pilot-D 修复面、Agent 生命周期、Capability、ACK Host、多 Worker、DLQ replay、Webhook 重放/乱序/allowlist；每项给出受影响路径与正/负向用例。
> 原则：Critical/High 零容忍；不可信输入一律 fail-closed；权限判定在服务端事务内完成，不信任客户端字段。

## 1. 继承项 T-01–T-10 与 Phase 4

完整不变量与证据见 `docs/development/rf-017-review-pack.md` §2 与 `security-hardening-baseline.md` §3，本轮未放宽任何一条：

| 编号 | 威胁 | 关键不变量（摘要） | 本轮复验入口 |
|---|---|---|---|
| T-01 | Finalize 后重放旧预签名 PUT | AVAILABLE 工件字节不可变、无客户端写 URL、CopyObject 版本 id 落库 | `artifacts.integration.test.ts`、`artifact-lifecycle.integration.test.ts` |
| T-02 | PR head/base 变更或 GitHub 读失败仍发 success | 仅精确匹配新鲜快照发 success；读失败 fail-closed | `patches.integration.test.ts` |
| T-03 | 外部直接合并记为 `MERGED` | 必记 `MERGED_UNAUTHORIZED` + 审计，仅完整新鲜授权记 `MERGED` | `patches.integration.test.ts`、`phase4-security.security.test.ts` |
| T-04 | 全 skipped 验证报告判 PASSED / 报告挪用 | PASSED 需 passed≥1、failed=0、skipped≤阈值；绑定 runId+head+摘要 | `patches.integration.test.ts` |
| T-05 | 双 Worker / 旧 Worker 复活写回 | 每次 claim 生成随机 `leaseToken`，状态条件匹配 token+未过期 `lockedAt` | `delivery-fencing.integration.test.ts`、`multi-worker-fencing.reliability.test.ts` |
| T-06 | 通用审批绕过 / Patch 作者自批 | human-only + 双权限 + 非请求人/非作者 + 事务内快照新鲜 | `patches.integration.test.ts`、`workflow-decisions.integration.test.ts` |
| T-07 | 幂等键重放产生重复状态/审计 | 同 key 返回原响应，异体 409；状态与审计只发生一次 | `idempotency-side-effects.integration.test.ts` |
| T-08 | 内存过滤漏撤权成员 / 分页漂移 | Inbox ACL 全下推 SQL；keyset 游标 | `inbox-pagination.integration.test.ts` |
| T-09 | 多副本限流失效 / XFF 伪造 | PostgreSQL 共享原子计数；`TRUST_PROXY` 默认关；限流键脱敏 | `rate-limit.integration.test.ts` |
| T-10 | Agent 伪造测试报告 | 强制策略下需可信 Runner Ed25519 证明；无公钥不信任任何签发者 | `patches.integration.test.ts` |
| Phase 4 | 悬挂上传 / 探针泄密 / 任意 `*_FILE` / SSRF | 过期 `PENDING_UPLOAD` 清扫；探针无密文；白名单 `_FILE`；仓库 allowlist | `phase4-security.security.test.ts`、`health.integration.test.ts` |

## 2. 新增威胁面 T-11–T-17（2027-01-02）

| 编号 | 攻击 / 失败场景 | 必须成立的不变量 | 受影响路径 | 正向用例 | 负向用例 |
|---|---|---|---|---|---|
| **T-11 Pilot-D 修复面** | 告警指标名缺 `_ratio` 后缀导致规则永久无数据；人类只读 Inbox 计入 Agent PENDING 导致永久 degraded/误报；计数器首次增量未触发 `increase()` | 告警规则与导出指标名一致；`/health/worker` 与 Inbox 指标仅统计 `recipient.kind=AGENT`；计数器零值预注册，单次增量即可 firing | `observability/metrics.ts`、`health/health.service.ts`、`deploy/observability/prometheus-alerts.yml` | `metrics-alert-priming.test.ts`、`prometheus-alerts.test.yaml`、`observability-smoke.mjs` | 未预注册负对照不触发；`health.integration.test.ts` |
| **T-12 Agent 生命周期** | SUSPENDED/REVOKED Agent 继续心跳/认领租约；旧 `fencingToken` 续约或完成；Agent 自我审批；进程崩溃后状态由内存重建造成绕过 | 认证层 401 fail-closed；单 WorkItem 最多 1 ACTIVE lease 且 token 单调递增；过期 lease 不可续用；决策分离人类审批 | `agents/agent-lifecycle.ts`、`work/executions.service.ts`、`work/decisions.service.ts` | `agent-lifecycle.test.ts`、`agent-lifecycle-contract.reliability.test.ts` | 同契约测试 + `agent-approval-crash-recovery.mjs` 三路径（自我审批 403、旧 token 409） |
| **T-13 Capability 声明（F3 最小版已落地，2027-01-02 独立复核已重签）** | 把 capability 当权限、由 LLM 语义路由选择 Agent、Registry 推断未声明能力、通过 `trustLevel` 提权 | `normalizeCapabilityDeclaration` 只存白名单声明不推断；`selectAgentsForCapability` 为确定性过滤（项目/状态/在线/声明/版本/运行时，六类排除码）；`POST .../agents/select` 人类专属并记录 `agent.capability.selected` 原因与排除明细；权限仍仅由 `PolicyService` 决定 | `packages/ack-core/src/capability.ts`、`packages/ack-server/src/agents/{dto/agent.dto.ts,agents.service.ts,project-agents.controller.ts}` | `capability-schema.test.ts`（6）、`capability-selection.integration.test.ts`（3，含 `HUMAN_REQUIRED` 与 `TRUSTED` 不提权负向）、`endpoint-governance.contract.test.ts` | `docs/development/capability-schema.md`；`security-regression-report.md` §2 已按当前基线重签（human-only、不授予权限、选择结果须为合格候选并逐次审计） |
| **T-14 ACK 独立 Host（E2–E4 已落地，2027-01-02 独立复核已重签）** | 独立 Host 直接 import Engineering Backend 或复用领域表/权限导致权限扩大 | `examples/ack-host-minimal` 仅依赖 `ack-server`/`ack-core`/`ack-api`/`ack-sdk`/`it-incident-pack`；架构门禁 R10 禁止指向 `applications/**` 与 `@relayforge/engineering-*`；权限不扩大（Host 不新增权限/角色） | `packages/ack-server/**`、`examples/ack-host-minimal/**`、`domain-packs/it-incident/**` | `examples/ack-host-minimal/test/ack-host-minimal.e2e.test.ts`（4 条）、`tests/unit/it-incident-pack.test.ts`、`tests/unit/ack-server-boundary.test.ts` | `test:arch`（10 规则含 R10）、`check:authz`（140 路由；E3/E4 基线 139 零变化，F3 新增为 human-only）、E2E 越权 403/401 断言；`security-regression-report.md` §2 已重签（共享单库属 ADR-0022 §3 已声明边界） |
| **T-15 多 Worker 竞争 / SIGKILL / DB 短断** | 旧租约持有者迟到写回；SIGKILL 遗留 PROCESSING 长期挂起；连接耗尽导致队列静默停滞 | `FOR UPDATE SKIP LOCKED` + 随机 `leaseToken` + 状态守卫；`WORKER_LEASE_SECONDS`（默认 15，5–300）界定最坏恢复；0 DLQ / 0 重复 Inbox / 0 残留 token | `delivery/delivery.service.ts`、`packages/ack-core`（`OUTBOX_DEFAULTS`） | `multi-worker-drill.mjs` 2/4/8 Worker 12/12 阶段；`worker-lease.test.ts` | `multi-worker-fencing.reliability.test.ts`（并发 claim、重投幂等、受众变化、DLQ replay 竞争） |
| **T-16 DLQ replay 运维权限** | 非运维/Agent 触发重放；跨项目 ID 注入；并发重放重复重置或漏审；重放后多 Worker 重复投递 | human-only `ack.ops.manage`；项目范围强制；`status='DEAD_LETTER'` 状态 fence + `Idempotency-Key`；逐行审计；重放后消费幂等 | `ops/ops.service.ts`、`common/idempotency.service.ts` | `ops-dlq.integration.test.ts`（5 条正/负向） | 同上 + `multi-worker-fencing.reliability.test.ts`（重放竞争仅 1 条 Inbox） |
| **T-17 Webhook 重放 / 乱序 / allowlist** | 同一 delivery 重复处理；旧 `synchronize` 晚到复活旧授权或促发错误合并；非白名单仓库触发 SSRF/GitHub 调用 | `deliveryId` 去重 + 事务内 `FOR UPDATE` 二次检查；乱序旧事件不得复活已 `EXPIRED` 授权，不得产生 `MERGED`；`GITHUB_ALLOWED_REPOSITORIES` 空默认拒绝全部、大小写不敏感 | `patches/github-webhook.service.ts`、`patches/github/github.config.ts`、`patches/github/github.service.ts` | `phase4-security.security.test.ts`、`github-allowlist.test.ts` | `patches.integration.test.ts`（新 C2 乱序负向用例）、`phase4-security.security.test.ts`（HMAC/SSRF） |

## 3. 当前未关闭的威胁面与边界

- **T-13 已复核（2027-01-02 重签）**：`docs/development/capability-schema.md` 记录最小版 Capability Schema、确定性过滤与审计；`check:authz` 140 路由（F3 新增 1 条人类专属选择端点，权限清单不变）、`check:api-surface` 276 导出；`security-regression-report.md` §2 以非实现方视角复核 `project-agents.controller.ts` / `agents.service.ts`：项目权限 `AGENT_READ` 前置、非 HUMAN 直接 `HUMAN_REQUIRED` 拒绝、所选 Agent 必须是过滤后的合格候选（否则 400）、每次选择写 `agent.capability.selected` 审计，且不产生任何权限授予。
- **T-14 已复核（2027-01-02 重签）**：`examples/ack-host-minimal`（E3）与 `docs/development/ack-host-validation-report.md`（E4）已落地；R10 门禁（`test:arch` 10 rules / 246 源文件）与 E3/E4 基线 139 路由零变化证明权限未扩大（F3 后 140 路由，新增能力选择端点为 human-only）；`security-regression-report.md` §2 已重签。阶段一仍与 Engineering Host 共享单一 PostgreSQL schema（E2-B 未执行），属 ADR-0022 §3 已声明边界；§12.1 Gate 的完整兼容矩阵与接入成本评估未全部满足，对外表述仍需按 `ack-host-validation-report.md` 口径限定。
- **T-17 乱序为 fail-closed 而非严格排序**：当前 Webhook 不解析事件序号/时间戳，旧事件晚到可能把 `headSha` 回退（可用性侧回退），但不会复活已失效授权或产生 `MERGED`（安全侧 fail-closed，已由 C2 负向用例证明）。严格顺序保证需 GitHub 侧顺序契约或后续引入单调时间戳，列为残余风险。
- **T-15 最坏恢复延迟**：受 `WORKER_LEASE_SECONDS` 约束（默认 15s），真实网络分区未用 `tc netem` 注入；见 `reliability-closure-report.md` §5。
