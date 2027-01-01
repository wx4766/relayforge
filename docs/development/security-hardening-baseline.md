# 安全加固基线报告与威胁模型 v1（架构师审视整改 · Phase 0）

> **日期**：2026-12-29
> **审视基线**：`main` `a334e4a5fe5955ace5aee627d6bf0b53583bff7f`（架构师源码审查提交）
> **实施分支**：`security-hardening`
> **依据**：`RelayForge：架构审视、风险判断与下一阶段实施路线图 v1.0`（2026-12-28 上传）
> **性质**：源码 + 文档静态审视结论落库为本仓库的整改基线；所有"已修复"项均须有自动化测试与可复现命令，未验证的能力不标 ✅。

---

## 1. 基线快照（Phase 0）

| 项目 | 基线值 |
|---|---|
| 基线提交 | `a334e4a`（`chore(merge): record M7 real GitHub dogfood results`） |
| 工作分支 | `security-hardening` |
| 迁移数 | 8（`20261226000000_init` → `20261228090000_m7_patch_verification_merge`） |
| 表 / 权限 / 角色 / 映射 | 41 / 50 / 5 / 103 |
| OpenAPI | 132 操作 / 97 path / 107 Schema；授权清单 5 公开 / 127 受保护 / 116 跨租户 |
| 测试基线 | 47 文件 / 263 条 / 0 skipped；lines 91.84% / stmts 90.16% / funcs 96.79% / branches 80.45% |
| 真实 GitHub dogfood | `wx4766/relayforge-dogfood` PR #1：审批前 merge 405 → 批准后 commit status success → merge `7060ba9b`（对象存储为内存驱动、Webhook 为签名手工投递） |
| 已知环境限制 | 沙箱无 Docker 守护进程；集成测试使用嵌入式 PostgreSQL 16；本地对象存储为 `InMemoryObjectStorage`；无公网 Webhook 入口 |
| 干净库迁移 | `TEST_DATABASE_URL=<fresh db> pnpm test:migration` 通过 |

**成熟度表述**：`Early Preview / Internal Pilot Candidate`。不宣称 Production Ready，也不宣称"生产级 GitHub 集成全面通过"。

---

## 2. 威胁模型 v1

### 2.1 资产

1. **证据字节与元数据**（Artifact 内容、SHA-256、大小、Provenance、ACL）。
2. **审批快照与决策**（Merge Authorization 的 `snapshotHash`、Decision 状态、审批人）。
3. **外部状态绑定**（GitHub PR 的 repo / number / state / head SHA / base branch / base SHA）。
4. **执行权**（Execution Lease 的 fencing token）。
5. **队列处理权**（Outbox / Delivery 的租约与完成权）。
6. **身份与凭证**（人类密码/刷新令牌、Agent 一次性密钥、GitHub Token、Webhook Secret）。
7. **审计事实**（谁在何时对什么资源做了什么、结果如何）。

### 2.2 信任边界与不可信输入

| 边界 | 不可信输入 | 平台立场 |
|---|---|---|
| Agent → API | 所有 Agent 请求、Artifact 字节、JSON 测试报告 | 不可信数据；只做闭合 Schema 校验与摘要校验，不解析/不执行；不因 Artifact 内容扩大权限 |
| GitHub → Webhook | PR 事件 JSON、响应体、Header | 仅 HMAC-SHA256 验签通过后处理；字段严格校验；delivery 去重；事件乱序不得回滚终态 |
| GitHub API → 平台 | PR 状态响应 | 读取失败 fail-closed：绝不发布 success 状态 |
| 浏览器 → 控制台 | 用户输入、文件上传 | 走同一 API 与服务端策略；前端隐藏按钮不作为授权 |
| 外部对象存储 | 已签发 Presigned PUT URL 的重放 | 只写一次性 Staging Key；正式对象 Key 不签发任何客户端写 URL |

### 2.3 威胁场景 → 整改项映射

| 威胁 | 场景 | 对应工作项 | 不变量 |
|---|---|---|---|
| T-01 证据替换 | Finalize 后重放旧 Presigned PUT 覆盖对象，使 DB 摘要与字节不一致 | RF-001（P0-A） | AVAILABLE Artifact 的字节内容不可变；正式对象无客户端写 URL |
| T-02 审批错配 | Head 不变但 Base Branch 改变 / PR 关闭 / 读取失败时仍发布 success | RF-002 / RF-005（P0-B） | GitHub success status 仅当远端 PR 快照与批准快照完全一致时发布 |
| T-03 未授权合并洗白 | 外部直接合并 PR 被记录成正常 `MERGED` | RF-003（P0-C） | 外部合并事实必记录；仅完整匹配的新鲜 APPROVED 快照记为 `MERGED` |
| T-04 空验证 | 全 skipped / 零 passed 报告被判 PASSED；报告挪用其他 run | RF-004（P0-D） | PASSED ⇒ passed ≥ 1 ∧ failed = 0 ∧ skipped 比例 ≤ 策略；报告绑定 run id |
| T-05 执行权竞态 | 同 `workerId` 双实例或旧 Worker 复活后写回队列状态 | RF-006（P1） | 旧 Lease Token 永远不能完成/失败新一轮 Claim |
| T-06 审批越权 | 仅凭通用 `ack.decision.decide` 审批合并；Patch 作者自批 | RF-007（P1） | 人类 + 项目成员 + 双权限 + 非请求人 + 非 Patch 作者 + 快照仍新鲜 |
| T-07 重试副作用 | 客户端重试审批/执行完成/工作项更新产生重复状态迁移或审计 | RF-008（P1） | 同 key 重放返回原响应；异体 409；状态迁移与审计只发生一次 |
| T-08 Inbox 越权/不稳定分页 | 内存过滤漏掉撤权成员；分页漂移；高基数数据全量载入 | RF-009（P1） | ACL 在 SQL 内过滤；`(created_at,id)` 稳定游标 |
| T-09 多实例绕过限流 | 进程内限流在多副本下失效；IP 伪造 | RF-010（P1） | PostgreSQL 原子共享计数；默认不信任 `X-Forwarded-For`；键脱敏 |
| T-10 不真实执行 | Agent 自行构造合法 JSON 谎称测试通过 | RF-013（P1，后续） | 需可信 Runner / Attestation（未实施，见实施记录残余） |

### 2.4 关键状态机

**Artifact**：

```text
PENDING_UPLOAD --(finalize 校验通过 + 服务端 copy 成功)--> AVAILABLE
PENDING_UPLOAD --(大小/摘要不匹配)--> REJECTED
AVAILABLE / REJECTED / PENDING_UPLOAD --(soft delete)--> DELETED
```

**PatchProposal**：

```text
PROPOSED --(新补丁 supersedes)--> SUPERSEDED
PROPOSED --(PR 关闭未合并 / 外部合并了不同提交)--> WITHDRAWN
PROPOSED --(合并 + 新鲜 APPROVED 快照完全匹配)--> MERGED
PROPOSED --(合并 + 无有效批准 / SHA / Base / 过期 / 证据失效)--> MERGED_UNAUTHORIZED
```

**Merge Authorization Decision**：`PENDING → APPROVED | REJECTED | EXPIRED`；`APPROVED → EXPIRED`（Head/Base 变化、过期、PR 关闭、被替代）。

**Execution Lease**：`ACTIVE → RELEASED`（complete/fail/cancel）或过期结算；单调 `fencingToken`，条件更新必须同时匹配 token 与未过期。

**Outbox / Delivery**：`PENDING → PROCESSING/DISPATCHING → DONE/DELIVERED`，失败 `RETRY → DEAD_LETTER`；每次 Claim 生成唯一 `leaseToken`，所有完成/失败更新须匹配 `status + leaseToken + 未过期 lockedAt`。

---

## 3. 不变量清单（评审与测试的判据）

1. AVAILABLE Artifact 的字节内容不可变；正式 Key 不存在任何客户端可写 URL。
2. `Decision(APPROVED)` 只对应一个确定性快照；快照哈希变化即失效。
3. GitHub `success` commit status 仅当远端 PR `{repo, number, state=open, headSha, baseRef}` 与批准快照完全一致时发布；读取失败不发布 success。
4. 只有经完整验证的新鲜批准覆盖的外部合并才记为 `MERGED`；其他合并记录为 `MERGED_UNAUTHORIZED` 并产生安全审计，不改写外部合并事实。
5. 旧 Worker Lease Token 永远不能写入新一轮 Outbox / Delivery 状态。
6. 同一 WorkItem 同一时刻只有一个有效执行租约；旧 fencing token 写入被拒绝。
7. 越权读取在 API、对象存储与下载 URL 三层都被拒绝；下载统一 `Content-Disposition: attachment`。
8. 同一 Webhook Delivery 只产生一次业务效果；乱序旧事件不得回滚终态。
9. Agent 不能执行未获授权的高风险操作；合并审批必须由满足双重权限的人类完成。
10. 所有关键状态变更都有可追踪审计（含 `traceId`、`requestId`、`deliveryId`/`snapshotHash` 等关联字段）。

---

## 4. 风险登记表（RF-001 … RF-020，本报告时点状态）

> 本表在 Phase 0 冻结为"待整改"；实际落地结果与证据见 `security-hardening-implementation-record.md`。

| 优先级 | ID | 工作项 | Phase | 状态 |
|---|---|---|---|---|
| P0 | RF-001 | Artifact Staging / Immutable Promotion | 1 | ⬜ |
| P0 | RF-002 | GitHub PR Snapshot 完整绑定（Head/Base/State/Repo/PR） | 1 | ⬜ |
| P0 | RF-003 | Unauthorized Merge 状态与审计 | 1 | ⬜ |
| P0 | RF-004 | Test Report 通过规则（禁止全 skipped / 零 passed） | 1 | ⬜ |
| P0 | RF-005 | Merge Status Fail-Closed | 1 | ⬜ |
| P1 | RF-006 | Delivery/Outbox Lease Token/Fencing | 2 | ⬜ |
| P1 | RF-007 | Merge Approval Policy Enforcement（双权限 + 作者排除） | 2 | ⬜ |
| P1 | RF-008 | 副作用 API 幂等补齐 | 2 | ⬜ |
| P1 | RF-009 | Inbox SQL Cursor Pagination（ACL 下推） | 2 | ⬜ |
| P1 | RF-010 | 分布式 Rate Limit | 2 | ⬜ |
| P1 | RF-011 | Engineering SDK / CLI | 3 | ⬜ |
| P1 | RF-012 | SQLite Connector Outbox | 3 | ⬜ |
| P1 | RF-013 | Trusted Runner / Attestation | 3 | ⬜ |
| P1 | RF-014 | OTel 最小闭环 | 4 | ⬜ |
| P1 | RF-015 | 真实 S3 + 公网 Webhook Dogfood | 4 | ⬜ |
| P1 | RF-016 | 备份恢复与故障注入 | 4 | ⬜ |
| P1 | RF-017 | 独立安全审查 | 4 | ⬜ |
| P2 | RF-018 | Incident Pack 验证 ACK 通用性 | 5 | ✅ 见 `docs/development/rf-018-incident-pack.md` |
| P2 | RF-019 | ACK Runtime 抽取 | 6 | ✅ 见 `docs/development/rf-019-ack-runtime-extraction.md` |
| P2 | RF-020 | 开源 v0.1 发布门禁 | 6 | ✅ 见 `docs/development/rf-020-open-source-release-gate.md` |

---

## 5. 明确不做（本轮）

- 不做微服务化、Kafka、Kubernetes、复杂服务网格；
- 不在第二领域验证前做 ACK 运行时搬迁或 Domain Pack Manifest/Registry；
- 不引入 LLM 推理到 ACK Kernel；
- 不把 Agent 自报结果升级为可信事实（RF-013 需独立设计）；
- 不在安全问题关闭前开放真实企业仓库写权限。
