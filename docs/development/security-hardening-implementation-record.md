# 安全加固实施记录（架构师审视整改 · Phase 1 + Phase 2 核心）

> **日期**：2026-12-29
> **分支**：`security-hardening` → `main`
> **依据**：`docs/development/security-hardening-baseline.md`（Phase 0 基线与威胁模型 v1）及架构师《RelayForge：架构审视、风险判断与下一阶段实施路线图 v1.0》
> **原则**：每个 P0/P1 项都绑定可证伪的验收用例；未动态验证的能力不标完成。本轮完成 **Phase 0 + Phase 1 全部 P0 + Phase 2 核心**，Phase 3–7 未完成部分在 §5 明确列出。

---

## 1. 完成状态总览

| 优先级 | ID | 工作项 | 状态 | 关键实现 | 回归证据 |
|---|---|---|---|---|---|
| P0 | RF-001 | Artifact Staging / Immutable Promotion | ✅ | `staging_key` 一次性上传目标；Finalize 校验后服务端 `CopyObject` 到正式 Key（正式 Key 从不签发写 URL）；`storage_version_id`；并发 Finalize 行锁；失败补偿；Staging 清理 | `artifacts.integration.test.ts` 12 条（含旧 PUT 重放覆盖 Staging 不影响正式对象、并发 Finalize 仅 1 次 copy、copy 失败保持 PENDING 可重试、清理失败容错、遗留行迁移） |
| P0 | RF-002 | GitHub PR Snapshot 完整绑定 | ✅ | `GitHubPullRequest` 增加 `baseSha/draft`、校验 `number`；`create` 与每次 `sync` 校验 `state/merged/head/base`；base 变化不追认旧审批、不修改 `targetBranch`、审计 `patch.base_branch_changed` 并失效旧授权 | `patches.integration.test.ts`：Head 不变 Base 变化→`EXPIRED`+failure 状态；改回 base 不复活；新建授权 409 stale；`edited` Webhook 路径同理 |
| P0 | RF-003 | Unauthorized Merge 状态与审计 | ✅ | 新增状态 `MERGED_UNAUTHORIZED`；Webhook 合并事实区分授权/未授权：仅当最新 APPROVED 且未过期、非自批、快照哈希一致、repo/PR/head/base/author/artifact/verification/report 全部匹配时记 `MERGED`，否则记 `MERGED_UNAUTHORIZED` + `EXTERNAL_MERGE_DETECTED`（FAILURE 审计、含 deliveryId、候选 decisionId）；旧 commit 提案 WITHDRAWN；重放去重、晚到 synchronize 不回滚 | `patches.integration.test.ts`：无批准、Head 变化已过期、Base 不匹配、决策过期、重放、乱序、同 PR 多候选 7 类场景 |
| P0 | RF-004 | Test Report 通过规则 | ✅ | `test-report` Schema `1.1`：必填 `verificationRunId`、`suite`；PASSED 必须 `passed ≥ 1`、`failed = 0`、`skipped/total ≤ VERIFICATION_MAX_SKIPPED_RATIO`（默认 0）；FAILED 必须 `failed ≥ 1`；服务端强制核对 run id 与 `patchHeadSha`，报告 Artifact 哈希进入快照 | `patch.test.ts` 15 条；`patches.integration.test.ts` 全 skipped / 零 passed / 跳过比例 / 错 run 报告均 400 |
| P0 | RF-005 | Merge Status Fail-Closed | ✅ | `sync` 读取 GitHub PR 失败时记录 `merge.sync_blocked`（FAILURE），返回 502 且不发布任何 commit status；不销毁已有 APPROVED 以便恢复后重试 | 测试注入 GitHub 503：`sync` 502、无新 status POST、审计存在；恢复后 retry 可成功 |
| P1 | RF-006 | Delivery/Outbox Lease Token/Fencing | ✅ | `outbox_events`/`deliveries` 增加 `lease_token`；每次 Claim 生成随机 token；完成/失败/重试/死信条件更新必须匹配 `status + leaseToken + 未过期 lockedAt`；`lockedBy` 仅观测 | `delivery-fencing.integration.test.ts` 2 条：同 `workerId` 两次 Claim、旧 token 完成/失败均无效、过期未回收亦拒绝、`runOnce` 恢复成功 |
| P1 | RF-007 | Merge Approval Policy Enforcement | ✅ | 引入通用 `DecisionPolicyRegistry`（领域策略在 `PatchesModule` 注册）：合并审批需 HUMAN + `relayforge.engineering.merge.approve` + 当前项目成员 + 非请求人 + 非 Patch 作者（新拒绝码 `PATCH_AUTHOR_APPROVAL_FORBIDDEN`）+ 快照仍与当前状态一致（否则 409 并自动 EXPIRED + `merge.authorization_invalidated` 审计） | `patches.integration.test.ts`：作者审批 403、移除权限后 403、新 FAILED 验证后审批 409 且决策 EXPIRED |
| P1 | RF-008 | 副作用 API 幂等补齐 | 🟡 已覆盖关键命令 | `Idempotency-Key` 接入：Decision approve/reject、WorkItem PATCH、Execution renew/complete/fail/cancel、Artifact download-url（finalize 天然幂等：重复调用返回同一 AVAILABLE 且不重复 copy/审计） | `idempotency-side-effects.integration.test.ts` 4 条：重放返回原响应、审计/状态只一次、异体 409、无 key 重试仍 409 对照；**未覆盖**：Session participant add/remove 与 close、Workflow cancel（见 §5） |
| P1 | RF-009 | Inbox SQL Cursor Pagination | ✅ | `GET /agents/me/inbox` 改为 SQL 内过滤项目成员/会话成员+joinedAt 历史规则/频道可见性/状态，使用稳定 `(created_at,id)` 游标；响应新增 `nextCursor/hasMore`，保留 deprecated `offset`；`cursor` 非法 400；`total` 用相同 ACL 计数 | `inbox-pagination.integration.test.ts` 4 条：3 页无重无漏、offset 兼容、非法游标 400、状态过滤、撤权/重加历史不可见；`connector.test.ts` 适配游标轮询 |
| P1 | RF-010 | 分布式 Rate Limit | ✅ | `rate_limit_buckets` 表 + 单条原子 UPSERT 滑动窗口；键哈希脱敏；限流命中审计；**登录失败**按账号+IP、**Agent 认证**按凭证+IP、**公告发布**按 actor+channel；`TRUST_PROXY` 默认关闭防伪造；Worker 每轮清理过期桶 | `rate-limit.integration.test.ts` 6 条：双实例共享锁定、IP 跨账号锁定、未知账号同响应不泄露、公告限流 429+审计、Agent 认证限流、并发 10 次仅 5 次通过 |
| P1 | RF-011 | Engineering SDK / CLI | 🟡 CLI 完成 | CLI 新增 `patch create/get`、`verification start/submit`（上传结构化报告 Artifact）、`merge request/sync`、`work start/renew/complete/fail`，均支持幂等键与 JSON 输出 | `engineering-cli.integration.test.ts`：两个独立 Agent 进程（开发者/验证者，不同 Principal/凭证）经真实 HTTP + 真实 CLI 子进程完成 确认缺陷→补丁→独立验证（作者自验被拒）→合并申请→人类批准→门禁同步→执行生命周期；**未做**：独立 `packages/engineering-sdk` 包 |
| P1 | RF-012 | SQLite Connector Outbox | ⬜ | — | 未实施（SDK 现有内存离线缓冲仅覆盖单进程故障前） |
| P1 | RF-013 | Trusted Runner / Attestation | ⬜ | — | 未实施；当前 PASSED 仍为"结构合法 + 独立验证者"而非执行证明；建议下一轮接 GitHub Actions OIDC / Artifact Attestation |
| P1 | RF-014 | OTel 最小闭环 | ⬜ | — | 保留既有 OBS-01a（traceId→审计/Outbox）；未接入 OTel SDK/Collector/Metrics |
| P1 | RF-015 | 真实 S3 + 公网 Webhook Dogfood | ⬜ | — | 未实施（沙箱无 Docker，对象存储为内存驱动；Webhook 仍需公网入口） |
| P1 | RF-016 | 备份恢复与故障注入 | ⬜ | — | 未实施（已有测试侧 copy 失败/API 503 注入，非系统级恢复演练） |
| P1 | RF-017 | 独立安全审查 | ⬜ | — | 未实施；本轮为实现方自审 + 自动化反例测试，仍建议非实现方复核 |
| P2 | RF-018 | IT Incident Pack 验证 ACK 通用性 | ✅ | `domain-packs/it-incident/` + 5 条 Eval / 3 条单测；零 ACK/后端/迁移改动；`docs/development/rf-018-incident-pack.md` |
| P2 | RF-019 | ACK Runtime 抽取 + Domain Pack Registry + Q-08 分目录 | ✅ | `@relayforge/ack-runtime` + 2 个 Manifest + `scripts/migrate-all.mjs` + 单测 10 条；全量 86 文件 / 408 条；`docs/development/rf-019-ack-runtime-extraction.md` |
| P2 | RF-020 | 开源 v0.1 发布门禁 | ✅ | `docs/releases/v0.1.0-manifest.json` + `pnpm check:release` + release.yml cosign verify 自检 + 单测 2 条；`docs/development/rf-020-open-source-release-gate.md` |

---

## 2. 变更清单

### 2.1 数据模型与迁移

| 迁移 | 内容 |
|---|---|
| `20261229090000_p0_evidence_immutability` | `artifacts.staging_key` / `storage_version_id`（遗留行回填旧键为 staging、正式键追加 `/v{version}`）；`PatchProposalStatus` 增加 `MERGED_UNAUTHORIZED` |
| `20261229100000_p1_lease_tokens_and_rate_limit` | `outbox_events.lease_token`、`deliveries.lease_token`；新增 `rate_limit_buckets(key, window_started_at, count, expires_at)` |

累计：**10 迁移 / 42 表 / 50 权限 / 5 角色 / 103 映射**（无权限模型新增，仅新增拒绝码）。

### 2.2 领域与后端

- **领域**（`applications/relayforge-engineering/domain/src/patch.ts`）
  - `PATCH_PROPOSAL_STATUSES` + `MERGED_UNAUTHORIZED`；
  - 审计动作：`patch.merged_unauthorized`、`patch.base_branch_changed`、`merge.sync_blocked`、`github.external_merge_detected`；
  - 测试报告 Schema `1.1`：`verificationRunId`、`suite`、passed/skipped 策略（`TEST_REPORT_DEFAULT_MAX_SKIPPED_RATIO = 0`）。
- **Artifacts**（`backend/src/artifacts/**`）
  - `ObjectStorage.copyObject(src, dst)`（S3 `CopyObjectCommand` 返回 `VersionId`；内存实现返回模拟版本）；
  - `ArtifactsService.stagingKeyFor()`；`create` 只对 staging key 签发 PUT；`finalize` 验证 staging → 行锁 + 事务内 copy → 记录 `storageVersionId` → 清理 staging（失败仅告警）；copy 失败 502 保持 `PENDING_UPLOAD` 可重试；事务失败补偿删除孤儿正式对象；删除同时清理正式与 staging。
- **Patches**（`backend/src/patches/**`）
  - `github.service.ts`：PR 响应增加 `baseSha/draft` 并校验 `number`；
  - `merge-authorization.service.ts`：`create` 要求已链接 PR（GitHub 启用时）；`sync` 重新读取 PR（失败 fail-closed 502 + 审计）、检测 base 变化并审计/失效、APPROVED 发布 success 前逐个比对快照字段；
  - `github-webhook.service.ts`：重写合并处理，`validateAuthorizedMerge()` 逐项校验 APPROVED 决策/快照哈希/仓库/PR/head/base/作者/Patch Artifact 哈希/Verification 最新性/报告 Artifact 哈希；未授权合并写 `MERGED_UNAUTHORIZED` + 安全审计；多候选冲突处理；乱序不回滚；
  - `patches.module.ts`：`EngineeringPatchSchemaRegistrar` 注册合并审批策略。
- **通用决策与策略**
  - `common/decision-policy.ts`（`@Global DecisionPolicyModule`）：`DecisionResolutionPolicy` 注册表；`DecisionsService.resolveDecision` 在解析前调用领域策略；
  - `Decision resolveDecision` 包裹幂等执行；控制器接收 `Idempotency-Key`；
  - `PolicyService.invalidateRoleCache()`。
- **Delivery**（`backend/src/delivery/**`）
  - `DeliveryService` 全链路改用 `{id, leaseToken}`；`leaseCutoff()` 统一租约有效期判断；
  - `InboxService.list` 改为 SQL 过滤 + keyset 游标；DTO 增加 `cursor`。
- **Rate Limit**
  - `common/rate-limit.service.ts`（`@Global RateLimitModule`）：`consume/peek/reset/sweepExpired`；
  - `LoginThrottleService` 改为 DB 支撑的账号 + IP 失败计数（保留旧 `FailureTracker` 仅作算法单测）；
  - `AuthService.login/agentAuth` 接入；`MessagesService.publishAnnouncement` 接入；
  - `RequestContext.clientIp`；`app.setup` 支持 `TRUST_PROXY`（默认关闭）；Worker 每轮 sweep。
- **幂等**
  - `work/decisions.service.ts`、`work/work-items.service.ts`、`work/executions.service.ts`、`artifacts.service.ts`（download-url）；对应控制器读取 `Idempotency-Key`。
- **审计动作**（core）
  - `ANNOUNCEMENT_RATE_LIMITED`；拒绝码 `PATCH_AUTHOR_APPROVAL_FORBIDDEN`。
- **CLI**（`examples/connector-cli/relayforge-agent.mjs`）
  - 新增 `patch` / `verification` / `merge` / `work` 命令；`--flag value` 解析；报告 JSON 本地校验 `verificationRunId` 绑定。
- **SDK**（`packages/ack-sdk/src/connector.ts`）
  - `AckInboxPage` 增加 `nextCursor/hasMore`；`listInbox` 支持 `cursor`；`pollOnce` 改为游标分页。
- **测试基础设施**
  - `InMemoryObjectStorage` 支持 `RELAYFORGE_IN_MEMORY_STORAGE_ORIGIN` 覆盖（供真实子进程 CLI 上传测试）；
  - `tests/support/test-db.ts` 截断新增 `rate_limit_buckets`。

### 2.3 契约与文档

- OpenAPI：`PatchProposal.status` 与列表过滤支持 `MERGED_UNAUTHORIZED`；`InboxPage` 增加 `nextCursor/hasMore`（required），`listInboxEntries` 增加 `cursor` query；新增审计动作登记（sync/webhook/announcement）；
- 端点目录重新生成（132 操作不变）；OpenAPI 0 新增路由，授权清单不变（132 路由 / 5 公开 / 127 受保护 / 116 跨租户）；
- `.env.example`：`VERIFICATION_MAX_SKIPPED_RATIO`、`TRUST_PROXY`、`AUTH_LOGIN_IP_MAX_FAILURES`、`AGENT_AUTH_RATE_LIMIT_*`、`ANNOUNCEMENT_RATE_LIMIT_*`。

---

## 3. 验证结果（本机实跑）

| 门禁 | 命令 / 环境 | 结果 |
|---|---|---|
| 全量测试 + 覆盖率 + 防跳过 | `TEST_DATABASE_URL=postgresql://relayforge@127.0.0.1:5432/relayforge_ci pnpm test:ci`（嵌入式 PostgreSQL 16，已应用全部 10 条迁移） | **52 文件 / 289 条 / 0 skipped**；覆盖率 lines 91.67% / statements 90.19% / functions 97.24% / branches 80.68% |
| 迁移测试（干净库 + 幂等重跑） | `TEST_DATABASE_URL=<fresh db> pnpm test:migration` | PASSED：42 表 / 50 权限 / 5 角色 / 103 映射 / 10 迁移记录；重跑 `No pending migrations` |
| 静态门禁 | `pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test:arch`、`pnpm check:secrets`、`pnpm check:authz`、`pnpm check:api-docs` | 全部通过（132 路由 / 132 操作） |
| 构建 | `pnpm build` | 通过（含前端） |
| 新增/加固测试 | 见 §1 各行 | 全部通过 |
| 云端 CI | GitHub Actions（PR #4） | run `52339204373` **4/4 通过**：Quality gates / Migration test / Authorization & cross-tenant security / Dependency vulnerability scan |

### 3.1 本轮新增测试文件与数量

| 文件 | 条数 | 覆盖 |
|---|---|---|
| `tests/integration/artifacts.integration.test.ts` | 12（+4） | 不可变提升、旧 PUT 重放、并发 Finalize、copy 失败重试、清理失败容错、遗留行 |
| `tests/integration/patches.integration.test.ts` | 9（+3） | base 分支失效 / fail-closed / 未授权合并 / 合并审批双权限与作者排除 / 快照过期 |
| `tests/integration/delivery-fencing.integration.test.ts` | 2（新） | Outbox + Delivery 租约令牌围栏、同 workerId 双实例 |
| `tests/integration/inbox-pagination.integration.test.ts` | 4（新） | SQL 游标分页、ACL 下推、历史规则、错误游标 |
| `tests/integration/rate-limit.integration.test.ts` | 6（新） | 双实例登录锁定、IP 锁定、不泄露账号、公告/Agent 限流、并发原子性 |
| `tests/integration/idempotency-side-effects.integration.test.ts` | 4（新） | WorkItem PATCH / Decision / Execution / Artifact download-url 幂等 |
| `tests/integration/engineering-cli.integration.test.ts` | 1（新） | 双 Agent CLI 真实进程 + 真实 HTTP 工程闭环 |
| `tests/unit/m5-components.test.ts` | 17（+1） | S3 `CopyObjectCommand` 与版本号 |
| `applications/relayforge-engineering/domain/src/patch.test.ts` | 15（+1） | 报告 `1.1` 规则、run 绑定、跳过策略 |

---

## 4. 关键设计裁决与取舍

1. **为什么不用"缩短 Presigned URL TTL"**：短 TTL 只缩小攻击窗口；staging→final 服务端 copy 让旧 URL 即使未过期也只能写 staging，正式对象无客户端写路径。S3 版本号作为额外证据；未开启桶版本时 `storageVersionId=null` 仍满足不可变（因无写 URL）。
2. **Finalize 并发**：先做 staging 读取校验，再在事务内 `SELECT ... FOR UPDATE` 并检查状态；只有持有行锁且仍为 `PENDING_UPLOAD` 的调用执行 copy。copy 在事务内完成以便事务失败时补偿删除孤儿正式对象。
3. **Base Branch 变化不修改 `targetBranch`**：避免"自动追认"——旧审批失效后必须重新验证/重新申请；补丁本身只描述它验证过的 base。
4. **未授权合并用独立状态而非沿用 `MERGED` + null 决策**：外部合并是事实，授权是治理结论；`MERGED_UNAUTHORIZED` + `EXTERNAL_MERGE_DETECTED` 审计使两者都可查询且告警可挂接。
5. **领域审批策略用注册表而非让 ACK Work 模块 import 领域包**：R7 架构边界保持（ACK 运行时仍不依赖 Engineering 领域包），领域策略在 `PatchesModule` 启动时注册。
6. **幂等包裹范围**：授权检查（`require*`）在幂等重放之前仍执行，重放不会绕过鉴权；状态相关检查（PENDING/租约有效/终态）移入幂等 handler 内，使重试可得到原响应而不是 409。
7. **限流表键哈希**：`RateLimitService.opaqueKey()` 对 email/credentialId 做 SHA-256 截断，桶表不保存 PII；审计 metadata 仅含原因/限额/重试秒数。
8. **Inbox SQL 时区**：PG 会话时区可能非 UTC，游标比较使用 `::timestamp`（UTC wall time）而非 `::timestamptz`，保证 keyset 稳定。
9. **报告 Schema 升到 `1.1`**：提前破坏性收紧（预发布阶段）优于继续接受语义不完整的旧报告；`TEST_REPORT_SCHEMA_VERSION` 为唯一事实源。

---

## 5. 未完成项与下一步（按架构师路线图）

| 阶段 | 剩余内容 | 建议顺序 |
|---|---|---|
| Phase 2 收尾 | RF-008 剩余：Session participant add/remove/close、Workflow cancel 幂等；RF-011 拆出独立 `packages/engineering-sdk`（当前为 CLI 直调 REST） | 下一轮优先 |
| Phase 3 | RF-012 Connector 本地持久化发送队列（SQLite）；RF-013 Trusted Runner/Attestation（优先 GitHub Actions OIDC / Artifact Attestation，或自托管 Runner 公钥验签）；更多固定 Agent Eval 场景（含 5 个攻击/失败场景） | Phase 3 |
| Phase 4 | RF-014 OTel traces/metrics/logs + 健康/就绪/Worker 健康；RF-015 真实 S3（Versioning/Copy 语义）+ 公网 Webhook；生产 Dockerfile/compose/TLS/Secret；RF-016 备份恢复演练与故障注入（Backend/Worker/DB/S3/GitHub）；RF-017 独立红队审查；S3 上传中断恢复 | M8 |
| Phase 5 | RF-018 轻量 IT Incident Pack 验证 ACK 通用性（不改 ACK 核心） | ✅ 已完成（2027-01-01，见 `docs/development/rf-018-incident-pack.md`） |
| Phase 6 | RF-019 ACK Runtime 抽取 + Domain Pack Manifest/Registry + 迁移分目录（Q-08） ✅ 已完成；RF-020 开源 v0.1 门禁（SBOM/License/SECURITY/示例/版本策略） ✅ 已完成 | 条件触发 |
| Phase 7 | 小范围真实试点（1 项目 / 2–5 人类 / 2–4 Agent / 1 缺陷类型 / 1 受控沙箱仓库）与价值度量 | 计划已定（`docs/development/phase7-pilot-plan.md`）；P7-0 就绪项完成（OBS-02 收口、KPI `--baseline`）；试点启动待 E1–E7 外部条件 |

**M7 状态口径修正**（路线图 §12）：
- M7 Core Implementation ✅；GitHub Branch Protection Sandbox ✅；Production S3 Verification ⬜；Public Webhook Delivery Verification ⬜；Real Heterogeneous Agent E2E：🟡（本轮已用两个独立 Agent CLI 进程经真实 HTTP 完成工程闭环，但对象存储为测试内存驱动、无公网 Webhook）。

**仍需人类/外部条件的项**：真实 S3 端点、GitHub App 或 fine-grained PAT + Webhook 公网入口、独立审查人、试点仓库与数据合规确认、部署目标。（上述条件已整理为 Phase 7 试点计划的 E1–E7 清单，见 `docs/development/phase7-pilot-plan.md` §3）
